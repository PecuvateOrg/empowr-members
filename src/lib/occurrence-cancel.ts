import { closureExposure, closureRefusal } from "@/lib/cancellation-closure";
import { refundBooking } from "@/lib/credits";
import { coverForOccurrence, plansForOccurrence } from "@/lib/membership";
import { subscriberCancellationCredit } from "@/lib/subscriber-cancellation-credit";
// Empowr cancels a session. Called by POST /api/admin/occurrences/[id]/cancel and the AI tools
// (lib/mcp/tools.ts); returns the HTTP response the screen has always had.
// Members have no self-serve cancellation path (bookings are final by
// default); this route is the only way a refund or credit gets issued,
// and it's always an explicit, human, per-occurrence admin decision — the
// discretionary exception the Terms & Conditions describe. The admin
// picks one outcome (refund, credit, or closure) applied to every confirmed booking
// on the occurrence; unpaid pending_payment holds are just released.
// Bookings that already settled (cancelled/credited/refunded/attended/
// no_show) are left alone. Confirmed bookings for the same account are
// folded into one notice email, mirroring the booking-confirmation email.
import "server-only";
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { revalidateCatalogue } from "@/lib/revalidate";
import { CREDIT_EXPIRY_MONTHS } from "@/lib/business-rules";
import { formatOccurrence } from "@/lib/format";
import type { CancelOccurrenceInput } from "@/lib/validation";
import { sendOccurrenceCancelledEmail, sendStaffCancellationAlert } from "@/lib/notifications";

type BookingRow = {
  id: string;
  account_id: string;
  participant_id: string;
  source: string;
  status: string;
  price_paid_pence: number | null;
  credit_applied_pence: number | null;
  subscriber_gift: boolean;
  discount_code_id: string | null;
  stripe_payment_intent_id: string | null;
  participant: { name: string } | null;
};

export async function cancelOccurrence(id: string, input: CancelOccurrenceInput, staffId: string): Promise<NextResponse> {
  const { outcome, reason, sessions_in_month } = input;

  const service = createServiceClient();
  const { data: occurrenceRow, error: occError } = await service
    .from("mem_occurrences")
    .select("id, offering_id, starts_at, ends_at, status, offering:mem_offerings(title)")
    .eq("id", id)
    .maybeSingle();
  const occurrence = occurrenceRow as unknown as {
    id: string;
    offering_id: string;
    starts_at: string;
    ends_at: string;
    status: string;
    offering: { title: string } | null;
  } | null;
  if (occError) {
    console.error("admin cancel-occurrence: read failed", id, occError);
    return NextResponse.json(
      { error: "Could not load this session — please try again." },
      { status: 500 }
    );
  }
  if (!occurrence) {
    return NextResponse.json({ error: "Occurrence not found" }, { status: 404 });
  }
  // A cancelled date with bookings still open is a cancellation that failed
  // part-way: running it again processes only what is left ("Finish cancelling").
  const retry = occurrence.status === "cancelled_by_empowr";

  const { data: bookingRows, error: bookingsError } = await service
    .from("mem_bookings")
    .select(
      "id, account_id, participant_id, source, status, price_paid_pence, credit_applied_pence, subscriber_gift, discount_code_id, stripe_payment_intent_id, participant:mem_participants(name)"
    )
    .eq("occurrence_id", id)
    .in("status", ["confirmed", "pending_payment"]);
  if (bookingsError) {
    console.error("admin cancel-occurrence: bookings read failed", id, bookingsError);
    return NextResponse.json(
      { error: "Could not load this session's bookings — please try again." },
      { status: 500 }
    );
  }
  const bookings = (bookingRows ?? []) as unknown as BookingRow[];
  let confirmed = bookings.filter((b) => b.status === "confirmed");
  let pending = bookings.filter((b) => b.status === "pending_payment");
  if (retry && bookings.length === 0) {
    return NextResponse.json(
      { error: "This session is already cancelled." },
      { status: 409 }
    );
  }
  const session = `${occurrence.offering?.title ?? "Session"}, ${formatOccurrence(occurrence.starts_at, occurrence.ends_at)}`;

  if (outcome === "closure") {
    const refusal = closureRefusal(closureExposure(bookings));
    if (refusal) return NextResponse.json({ error: refusal }, { status: 409 });
  }

  // Resolve every subscriber before claiming the date. Missing/ambiguous
  // entitlement must not silently turn a promised credit into £0.
  const subscriberCredits = new Map<string, ReturnType<typeof subscriberCancellationCredit>>();
  if (outcome === "credit") {
    // £0 is not enough to mean a subscription session: a free subscriber event
    // ticket and a booking made free by a discount code are also £0. No credit.
    const subscribers = confirmed.filter(b => b.source === "member" && !b.price_paid_pence && !b.credit_applied_pence && !b.subscriber_gift && !b.discount_code_id);
    if (subscribers.length) {
      try {
        const [covers, plans] = await Promise.all([
          coverForOccurrence(occurrence, { participantIds: subscribers.map(b => b.participant_id) }),
          plansForOccurrence(occurrence),
        ]);
        for (const booking of subscribers) {
          const matches = covers.filter(c => c.participant_id === booking.participant_id && c.account_id === booking.account_id);
          if (matches.length !== 1) throw new Error("Subscription cover is missing or ambiguous.");
          // The plan's CURRENT price, not what this member pays: memberships
          // don't store their own price today. Revisit if plan prices change
          // mid-subscription or memberships ever get discounts (#141).
          const plan = plans.find(p => p.id === matches[0].plan_id);
          if (!plan) throw new Error("Subscription price is missing.");
          subscriberCredits.set(booking.id, subscriberCancellationCredit(plan.price_pence, occurrence.starts_at, sessions_in_month));
        }
      } catch (error) {
        console.error("admin cancel-occurrence: subscription credit calculation failed", error);
        return NextResponse.json({ error: "Could not calculate every subscriber's credit. Check their active subscription and monthly plan price before cancelling." }, { status: 409 });
      }
    }
  }

  const { data: claimed, error: claimError } = retry ? { data: { id }, error: null } : await service
    .from("mem_occurrences")
    .update({ status: "cancelled_by_empowr" })
    .eq("id", id)
    .eq("status", occurrence.status).select("id").maybeSingle();
  if (claimError || !claimed) {
    console.error("admin cancel-occurrence: claim failed", id, claimError);
    return NextResponse.json(
      { error: "Could not cancel this session — please try again." },
      { status: 500 }
    );
  }

  if (outcome === "closure") {
    // Claiming the occurrence closes sales under the same row lock used by
    // booking holds. Re-read afterwards to catch holds created since preflight.
    const latest = await service.from("mem_bookings").select("id, account_id, participant_id, source, status, price_paid_pence, credit_applied_pence, subscriber_gift, discount_code_id, stripe_payment_intent_id, participant:mem_participants(name)")
      .eq("occurrence_id", id).in("status", ["confirmed", "pending_payment"]);
    const refusal = latest.error ? "Could not recheck bookings. Please try again."
      : closureRefusal(closureExposure(latest.data ?? []));
    if (refusal && retry) {
      // Already cancelled before this request: nothing to reopen.
      return NextResponse.json({ error: refusal }, { status: latest.error ? 500 : 409 });
    }
    if (refusal) {
      const restored = await service.from("mem_occurrences").update({ status: occurrence.status })
        .eq("id", id).eq("status", "cancelled_by_empowr").select("id").maybeSingle();
      if (restored.error || !restored.data) {
        console.error("admin closure: could not restore date after safety refusal", id, restored.error);
        await sendStaffCancellationAlert({ reason: "reopen_failed", occurrenceId: id, session, detail: refusal });
        return NextResponse.json({ error: "Cancellation stopped without changing bookings. The date could not be reopened; please check its status." }, { status: 500 });
      }
      return NextResponse.json({ error: refusal }, { status: latest.error ? 500 : 409 });
    }
    const refreshed = (latest.data ?? []) as unknown as BookingRow[];
    confirmed = refreshed.filter(b => b.status === "confirmed");
    pending = refreshed.filter(b => b.status === "pending_payment");
  }

  if (pending.length > 0) {
    await service
      .from("mem_bookings")
      .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
      .in(
        "id",
        pending.map((b) => b.id)
      ).eq("status", "pending_payment");
  }

  let expiresOn: string | null = null;
  if (outcome === "credit") {
    const expiry = new Date();
    expiry.setMonth(expiry.getMonth() + CREDIT_EXPIRY_MONTHS);
    expiresOn = expiry.toISOString();
  }

  const succeeded: { booking: BookingRow; amountPence: number; creditPence: number }[] = [];
  const failedIds: string[] = [];

  for (const booking of confirmed) {
    const amountPence = booking.price_paid_pence ?? 0;
    try {
      let cardPence = amountPence;
      let creditPence = 0;
      const subscriberCredit = outcome === "credit" ? subscriberCredits.get(booking.id) : undefined;
      if (subscriberCredit) {
        // A stable request id (the booking id) prevents duplicate compensation.
        // This is account credit: the £0 reservation is not a paid booking.
        // Credit and booking status change in one database call, so a member
        // can't keep the credit while the booking still reads `confirmed`.
        const issued = await service.rpc("mem_issue_subscription_credit", {
          p_account_id: booking.account_id, p_request_id: booking.id, p_staff_id: staffId,
          p_booking_id: booking.id, p_amount: subscriberCredit.amountPence,
          p_reason: [reason || "Session cancelled by Empowr", subscriberCredit.explanation].join(". "),
          p_expires_at: expiresOn,
        });
        if (issued.error) throw issued.error;
        cardPence = subscriberCredit.amountPence;
      } else if (outcome === "closure" || amountPence === 0) {
        const update = service.from("mem_bookings").update({status:"cancelled",cancelled_at:new Date().toISOString()})
          .eq("id",booking.id).eq("status","confirmed");
        if (outcome === "closure") {
          const cancelled = await update.select("id").maybeSingle();
          if (cancelled.error || !cancelled.data) throw cancelled.error ?? new Error("Booking status changed before closure; check booking.");
        } else {
          const cancelled = await update;
          if (cancelled.error) throw cancelled.error;
        }
        cardPence = 0;
      } else if (outcome === "refund") {
        const result = await refundBooking(booking.id,booking.account_id);
        cardPence = result.card_pence; creditPence = result.credit_pence;
      } else {
        const { error } = await service.rpc("mem_issue_credit",{
          // Stable request id: a retry after a lost response returns the same credit.
          p_account_id:booking.account_id,p_request_id:booking.id,p_staff_id:staffId,
          p_booking_id:booking.id,p_amount:null,p_platform:null,p_reference:null,p_session:null,
          p_session_date:null,p_reason:reason || "Session cancelled by Empowr",p_expires_at:expiresOn,
        });
        if (error) throw error;
      }
      succeeded.push({ booking, amountPence: cardPence, creditPence });
    } catch (err) {
      console.error(
        `admin cancel-occurrence: ${outcome} failed for booking`,
        booking.id,
        err
      );
      failedIds.push(booking.id);
    }
  }
  if (failedIds.length) {
    await sendStaffCancellationAlert({ reason: "bookings_failed", occurrenceId: id, session, outcome, failed: failedIds.length, bookingIds: failedIds });
  }

  // Fold same-account bookings into one notice email.
  const offeringTitle = occurrence.offering?.title ?? "";
  const when = formatOccurrence(occurrence.starts_at, occurrence.ends_at);
  const byAccount = new Map<string, { names: string[]; total: number; credit: number }>();
  for (const { booking, amountPence, creditPence } of succeeded) {
    const entry = byAccount.get(booking.account_id) ?? { names: [], total: 0, credit: 0 };
    if (booking.participant?.name) entry.names.push(booking.participant.name);
    entry.total += amountPence;
    entry.credit += creditPence;
    byAccount.set(booking.account_id, entry);
  }

  for (const [accountId, group] of byAccount) {
    const { data: accountRow } = await service
      .from("mem_accounts")
      .select("user_id")
      .eq("id", accountId)
      .maybeSingle();
    if (!accountRow) continue;
    const { data: userData } = await service.auth.admin.getUserById(
      accountRow.user_id
    );
    const to = userData?.user?.email;
    if (!to) continue;
    await sendOccurrenceCancelledEmail(to, {
      offeringTitle,
      when,
      participantNames: group.names,
      outcome:
        outcome === "refund"
          ? { kind: "refund", amountPence: group.total, creditPence: group.credit }
          : outcome === "closure"
            ? { kind: "closure" }
            : { kind: "credit", amountPence: group.total, expiresOn: expiresOn! },
      reason: reason ?? undefined,
      freePlaces: succeeded
        .filter(item => item.booking.account_id === accountId)
        // Free = cost nothing. A code can be on a part-discounted or unaffected booking.
        .every(item => !item.booking.price_paid_pence && !item.booking.credit_applied_pence && (item.booking.subscriber_gift || !!item.booking.discount_code_id)),
      creditExplanations: succeeded
        .filter(item => item.booking.account_id === accountId && subscriberCredits.has(item.booking.id))
        .map(item => `${item.booking.participant?.name ?? "Subscriber"}: ${subscriberCredits.get(item.booking.id)!.explanation}`),
    });
  }

  await revalidateCatalogue("occurrence cancelled");
  return NextResponse.json({
    ok: true,
    releasedPending: pending.length,
    processed: succeeded.length,
    failed: failedIds.length,
  });
}
