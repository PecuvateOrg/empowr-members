// Notification/side-effect orchestrators — map booking rows to email
// template data, resolve the recipient's login email, and send. These
// sit between the pure builders in lib/emails/ and the DB. The webhook
// calls sendBookingConfirmationForSession; the admin occurrence-cancel
// route (Step 8) calls sendOccurrenceCancelledEmail; the member's own
// cancel route calls sendBookingCancellationEmail (restored 2026-09-02
// with Programme Policies v1.2 — the two cancellation senders are
// separate because Empowr-initiated and member-initiated cancellations
// say different things and one of them can issue credit).
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import { formatOccurrence, courseRunWhen } from "@/lib/format";
import { buildBookingConfirmationEmail } from "@/lib/emails/booking-confirmation";
import { buildStaffBookingAlertEmail } from "@/lib/emails/staff-booking-alert";
import { buildStaffSubscriptionAlertEmail } from "@/lib/emails/staff-subscription-alert";
import { buildStaffStrandedHoldAlertEmail } from "@/lib/emails/staff-stranded-hold-alert";
import { buildStaffRefundAlertEmail } from "@/lib/emails/staff-refund-alert";
import { buildStaffCancellationAlertEmail, type StaffCancellationAlertData } from "@/lib/emails/staff-cancellation-alert";
import {
  buildBookingCancellationEmail,
  type CancellationEmailData,
} from "@/lib/emails/booking-cancellation";
import {
  buildBookingTransferEmail,
  type TransferEmailData,
} from "@/lib/emails/booking-transfer";
import {
  buildOccurrenceCancelledEmail,
  type OccurrenceCancelledEmailData,
} from "@/lib/emails/occurrence-cancelled";
import type {
  BookingOrderEmailGroup,
  BookingOrderEmailSummary,
  EmailVenue,
  StaffStrandedHoldAlertData,
  StaffRefundAlertData,
} from "@/lib/emails/types";
import { links, membersUrl } from "@/lib/links";
import { cannotCancelOnline } from "@/lib/cancellation";

// The joined shape returned for a booking. Supabase types embeds as
// arrays or objects depending on the relationship; we normalise below.
type OfferingJoin = {
  title: string;
  kit_list: string | null;
  refund_policy: "standard" | "non_refundable";
  // Both are needed by the email's policy paragraph, which mirrors
  // PolicyNotice's three-way gate. Selected rather than assumed: the move
  // right is per-offering and two active offerings do not have it.
  transferable: boolean;
  enrolment_scope: "per_occurrence" | "per_run";
  venue: EmailVenue | null;
};
type BookingRow = {
  id: string;
  account_id: string;
  price_paid_pence: number | null;
  credit_applied_pence: number | null;
  stripe_payment_intent_id: string | null;
  subscriber_gift: boolean | null;
  source: "online" | "walk_in" | "member";
  participant: { name: string } | null;
  occurrence: {
    id: string;
    starts_at: string;
    ends_at: string;
    venue: EmailVenue | null;
    offering: OfferingJoin | null;
  } | null;
  course_run: {
    id: string;
    label: string;
    starts_on: string | null;
    ends_on: string | null;
    offering: OfferingJoin | null;
  } | null;
};

const BOOKING_EMAIL_SELECT = `
  id, account_id, price_paid_pence, credit_applied_pence, stripe_payment_intent_id, subscriber_gift, source,
  participant:mem_participants(name),
  occurrence:mem_occurrences(
    id, starts_at, ends_at,
    venue:mem_venues(name, address, postcode),
    offering:mem_offerings(title, kit_list, refund_policy, transferable, enrolment_scope, venue:mem_venues(name, address, postcode))
  ),
  course_run:mem_course_runs(
    id, label, starts_on, ends_on,
    offering:mem_offerings(title, kit_list, refund_policy, transferable, enrolment_scope, venue:mem_venues(name, address, postcode))
  )
`;

/** Resolve the account holder's name and login email via the auth admin
 *  API. Name comes from mem_accounts (join needed anyway to get user_id);
 *  email is only ever on the auth user, never duplicated onto the row. */
export async function accountContact(
  service: SupabaseClient,
  accountId: string
): Promise<{ name: string; email: string } | null> {
  // Callers log "no recipient email" when this returns null, which reads as
  // a data gap. Without `error` a broken read produced that same message,
  // so an email lost to a database fault looked identical to an account
  // that genuinely has no user — and the two want different responses.
  const { data: account, error: accountError } = await service
    .from("mem_accounts")
    .select("user_id, name")
    .eq("id", accountId)
    .maybeSingle();
  if (accountError) {
    console.error("recipient lookup failed", accountId, accountError);
    return null;
  }
  if (!account?.user_id) return null;
  const { data, error } = await service.auth.admin.getUserById(account.user_id);
  if (error || !data?.user?.email) return null;
  return { name: (account.name as string) || "", email: data.user.email };
}

/** Fold the booking rows of one Checkout session into a single email
 *  summary (one email covers a multi-child booking). Returns null if the
 *  rows carry no recognisable offering. */
function summariseRows(rows: BookingRow[]): BookingOrderEmailSummary | null {
  const grouped = new Map<string, BookingRow[]>();
  for (const row of rows) {
    const key = row.occurrence
      ? `occurrence:${row.occurrence.id}`
      : row.course_run
        ? `course:${row.course_run.id}`
        : null;
    if (!key) continue;
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }

  const groups: BookingOrderEmailGroup[] = [];
  for (const groupRows of grouped.values()) {
    const first = groupRows[0];
    const offering = first.occurrence?.offering ?? first.course_run?.offering;
    if (!offering) continue;
    const when = first.occurrence
      ? formatOccurrence(first.occurrence.starts_at, first.occurrence.ends_at)
      : first.course_run
        ? courseRunWhen(first.course_run)
        : "";
    const venue = first.occurrence
      ? (first.occurrence.venue ?? offering.venue)
      : offering.venue;
    groups.push({
      offeringTitle: offering.title,
      when,
      venue,
      kitList: offering.kit_list,
      participantNames: groupRows
        .map((row) => row.participant?.name)
        .filter((name): name is string => Boolean(name)),
      // Name and URL are taken from the SAME row in one pass, so a blank
      // name can never shift a ticket onto another child. Do not "tidy"
      // this by filtering — see the warning on EmailTicket.
      tickets: groupRows.map((row) => ({
        name: row.participant?.name ?? "",
        url: membersUrl(`/ticket/${row.id}`),
      })),
      amountPaidPence: groupRows.reduce(
        (sum, row) => sum + (row.price_paid_pence ?? 0),
        0
      ),
      refundPolicy: offering.refund_policy,
      transferable: offering.transferable,
      enrolmentScope: offering.enrolment_scope,
      subscriberGiftCount: groupRows.filter((row) => row.subscriber_gift).length,
      freePlaceCount: groupRows.filter((row) => (row.price_paid_pence ?? 0) === 0).length,
      // Paid places the cancel route still refuses (no payment intent).
      paidNoOnlineCancelCount: groupRows.filter(
        (row) => (row.price_paid_pence ?? 0) > 0 && cannotCancelOnline(row)
      ).length,
    });
  }
  if (groups.length === 0) return null;
  return {
    groups,
    amountPaidPence: groups.reduce((sum, group) => sum + group.amountPaidPence, 0),
  };
}

/** Send the booking-confirmation email for a paid Checkout session.
 *  Called from the Stripe webhook after holds flip to confirmed. Never
 *  throws — a failed email must not fail the webhook. Returns true if an
 *  email was sent. */
export async function sendBookingConfirmationForSession(
  service: SupabaseClient,
  checkoutSessionId: string
): Promise<boolean> {
  try {
    const { data, error } = await service
      .from("mem_bookings")
      .select(BOOKING_EMAIL_SELECT)
      .eq("stripe_checkout_session_id", checkoutSessionId)
      .eq("status", "confirmed");
    if (error) {
      console.error("confirmation email: booking read failed", checkoutSessionId, error);
      return false;
    }
    const rows = (data ?? []) as unknown as BookingRow[];
    const summary = summariseRows(rows);
    if (!summary) {
      console.error("confirmation email: no summarisable rows", checkoutSessionId);
      return false;
    }

    const contact = await accountContact(service, rows[0].account_id);
    if (!contact) {
      console.error("confirmation email: no recipient email", checkoutSessionId);
      return false;
    }

    const { subject, html } = buildBookingConfirmationEmail(summary);
    const sent = await sendEmail({ to: contact.email, subject, html });

    // Staff alert — best-effort, and deliberately does not affect this
    // function's return value. That return is "did the MEMBER get told",
    // which is what the webhook and its caller actually depend on; a
    // failed internal notification must never look like a failed booking.
    //
    // ⚠️ WALK-INS ARE EXCLUDED HERE, AND ONLY HERE. A walk-in is not a
    // separate pipeline — POST /api/admin/walk-ins creates its holds through
    // the same mem_hold_bookings() and the same Stripe Checkout, so the same
    // checkout.session.completed lands here and this function runs for it
    // exactly as it does for an online booking. Staff created that booking
    // themselves, standing at the door; mailing them one alert per door
    // payment is noise on the busiest sessions, which is what kills an
    // alert inbox. The member's own confirmation above still sends.
    if (rows.every((r) => r.source !== "walk_in")) {
      for (const group of summary.groups) {
        const { subject: staffSubject, html: staffHtml } =
          buildStaffBookingAlertEmail({
            offeringTitle: group.offeringTitle,
            when: group.when,
            venue: group.venue,
            participantNames: group.participantNames,
            amountPaidPence: group.amountPaidPence,
            accountName: contact.name,
            accountEmail: contact.email,
          });
        await sendEmail({
          to: links.staffBookingAlerts,
          subject: staffSubject,
          html: staffHtml,
        });
      }
    }

    return sent;
  } catch (err) {
    console.error("confirmation email threw", checkoutSessionId, err);
    return false;
  }
}

/** Send a member-initiated cancellation notice. The cancel route
 *  supplies the already-refunded amount — this never decides policy and
 *  never touches Stripe. Never throws: the money has already moved, so a
 *  mail failure must not fail the request. */
export async function sendBookingCancellationEmail(
  to: string,
  data: CancellationEmailData
): Promise<boolean> {
  const { subject, html } = buildBookingCancellationEmail(data);
  return sendEmail({ to, subject, html });
}

/** Send a member-initiated transfer notice. The transfer route supplies both
 *  dates and whether a fresh departure consent is needed — this never decides
 *  policy. Never throws: the booking has already moved, so a mail failure
 *  must not fail the request. */
export async function sendBookingTransferEmail(
  to: string,
  data: TransferEmailData
): Promise<boolean> {
  const { subject, html } = buildBookingTransferEmail(data);
  return sendEmail({ to, subject, html });
}

/** Send an Empowr-cancelled-the-session notice. Step 8 supplies the
 *  per-booking outcome. Never throws. */
export async function sendOccurrenceCancelledEmail(
  to: string,
  data: OccurrenceCancelledEmailData
): Promise<boolean> {
  const { subject, html } = buildOccurrenceCancelledEmail(data);
  return sendEmail({ to, subject, html });
}

/** Staff alert for a NEW subscription — one per subscribe event. Called
 *  from the webhook ONLY on a genuine first-seen `customer.subscription.
 *  created` (the caller checks no mem_memberships row existed for this
 *  Stripe subscription id before the upsert, so a webhook retry/replay
 *  never re-sends this). Never throws — an internal notification failing
 *  must not fail the webhook or look like a failed subscription. */
export async function sendStaffSubscriptionAlert(
  service: SupabaseClient,
  meta: { accountId: string; planId: string; participantId: string }
): Promise<boolean> {
  try {
    const [{ data: plan }, { data: participant }, contact] = await Promise.all([
      service
        .from("mem_membership_plans")
        .select("name, price_pence")
        .eq("id", meta.planId)
        .maybeSingle(),
      service
        .from("mem_participants")
        .select("name")
        .eq("id", meta.participantId)
        .maybeSingle(),
      accountContact(service, meta.accountId),
    ]);
    if (!plan || !participant || !contact) {
      console.error("staff subscription alert: missing data", meta);
      return false;
    }
    const { subject, html } = buildStaffSubscriptionAlertEmail({
      planName: plan.name as string,
      pricePence: plan.price_pence as number,
      participantName: participant.name as string,
      accountName: contact.name,
      accountEmail: contact.email,
    });
    return await sendEmail({ to: links.staffBookingAlerts, subject, html });
  } catch (err) {
    console.error("staff subscription alert threw", meta, err);
    return false;
  }
}

/** Staff alert for a checkout the app could not finish — see
 *  staff-stranded-hold-alert.ts for the three reasons and why a log was not
 *  enough. Called from the Stripe webhook only.
 *
 *  🔑 NEVER THROWS, AND THAT IS LOAD-BEARING HERE SPECIFICALLY. Every call
 *  site sits on a path where Stripe has already taken money. A non-2xx from
 *  the webhook makes Stripe retry, so letting a Resend outage escape would
 *  convert "one member needs a refund" into a retry loop against a paid
 *  session. `sendEmail` already swallows its own failures; this catch covers
 *  the builder and anything added later.
 *
 *  It also still logs. The log and the email are not alternatives: the log is
 *  the record, the email is the notification, and the whole reason this
 *  function exists is that the record was never read. */
export async function sendStaffStrandedHoldAlert(
  data: StaffStrandedHoldAlertData
): Promise<boolean> {
  try {
    const { subject, html } = buildStaffStrandedHoldAlertEmail(data);
    const sent = await sendEmail({
      to: links.staffBookingAlerts,
      subject,
      html,
    });
    if (!sent) {
      // The alert itself failed to go out, on a path where money has moved.
      // Nothing downstream can recover this, so say so at the loudest level
      // available rather than returning quietly.
      console.error(
        "STRANDED-HOLD ALERT COULD NOT BE EMAILED - a member may be owed a refund with nobody told",
        data.reason,
        data.checkoutSessionId
      );
    }
    return sent;
  } catch (err) {
    console.error(
      "staff stranded-hold alert threw",
      data.reason,
      data.checkoutSessionId,
      err
    );
    return false;
  }
}

/** Staff alert for a booking refund that did not complete — see
 *  staff-refund-alert.ts. Called from the member cancel route (503 path) and
 *  the Stripe webhook (refund.failed).
 *
 *  🔑 NEVER THROWS, for the same reason as sendStaffStrandedHoldAlert: the
 *  webhook caller must not turn a Resend outage into a Stripe retry loop, and
 *  the cancel caller must still return its 503. */
export async function sendStaffRefundAlert(
  data: StaffRefundAlertData
): Promise<boolean> {
  try {
    const { subject, html } = buildStaffRefundAlertEmail(data);
    const sent = await sendEmail({ to: links.staffBookingAlerts, subject, html });
    if (!sent) {
      console.error(
        "REFUND ALERT COULD NOT BE EMAILED - a member may be owed money with nobody told",
        data.reason,
        data.bookingId
      );
    }
    return sent;
  } catch (err) {
    console.error("staff refund alert threw", data.reason, data.bookingId, err);
    return false;
  }
}

/** Staff alert for an Empowr session cancellation that did not finish. NEVER
 *  THROWS: the admin request must still return its result. */
export async function sendStaffCancellationAlert(data: StaffCancellationAlertData): Promise<boolean> {
  try {
    const { subject, html } = buildStaffCancellationAlertEmail(data);
    const sent = await sendEmail({ to: links.staffBookingAlerts, subject, html });
    if (!sent) console.error("CANCELLATION ALERT COULD NOT BE EMAILED - a session cancellation is unfinished with nobody told", data.reason, data.occurrenceId);
    return sent;
  } catch (err) {
    console.error("staff cancellation alert threw", data.reason, data.occurrenceId, err);
    return false;
  }
}
