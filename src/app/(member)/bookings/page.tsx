// My Bookings — upcoming/past, with self-serve cancellation and transfer.
// Read is RLS-scoped (own rows only); BOTH policies shown here are
// render-time ESTIMATES — the POST routes re-check them at the moment of
// action and are the source of truth.
//
// The transfer estimate decides only whether the "Move to another date"
// action is offered. The dates themselves are NOT loaded here: that needs a
// capacity read per booking, and this page renders every booking a member
// has. They are fetched from GET /api/bookings/[id]/transfer when the member
// opens the picker.
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAuthedAccount } from "@/lib/auth";
import { ContactRelationshipBanner } from "@/components/account/ContactRelationshipBanner";
import { formatOccurrence, courseRunWhen } from "@/lib/format";
import { evaluateCancellationPolicy } from "@/lib/cancellation";
import { evaluateTransferPolicy } from "@/lib/transfer";
import { BookingsList, type BookingView } from "@/components/bookings/BookingsList";
import Link from "next/link";
import { KIND_LABELS, formatPrivateSlot, type PrivateKind } from "@/lib/private-bookings";
import { bookAgainSuggestions } from "@/lib/book-again";
import { BookAgain } from "@/components/bookings/BookAgain";
import { CheckinCard } from "@/components/feedback/CheckinCard";

export const metadata: Metadata = { title: "Your bookings — Empowr Members" };
export const dynamic = "force-dynamic";

type OfferingJoin = {
  slug: string;
  title: string;
  refund_policy: "standard" | "non_refundable";
  transferable: boolean;
  enrolment_scope: "per_occurrence" | "per_run";
};

type BookingRow = {
  id: string;
  status: string;
  price_paid_pence: number | null;
  created_at: string;
  transferred_at: string | null;
  participant: { name: string } | null;
  occurrence: {
    id: string;
    starts_at: string;
    ends_at: string;
    offering: OfferingJoin | null;
  } | null;
  course_run: {
    label: string;
    starts_on: string | null;
    ends_on: string | null;
    starts_at_local: string | null;
    ends_at_local: string | null;
    offering: OfferingJoin | null;
  } | null;
};

export default async function BookingsPage() {
  const authed = await getAuthedAccount();
  if (!authed) redirect("/login");

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mem_bookings")
    .select(
      `id, status, price_paid_pence, created_at, transferred_at,
       participant:mem_participants(name),
       occurrence:mem_occurrences(id, starts_at, ends_at, offering:mem_offerings(slug, title, refund_policy, transferable, enrolment_scope)),
       course_run:mem_course_runs(label, starts_on, ends_on, starts_at_local, ends_at_local, offering:mem_offerings(slug, title, refund_policy, transferable, enrolment_scope))`
    )
    .order("created_at", { ascending: false });

  // ⚠️ NEVER go back to `const { data } = await ...` here. The Supabase
  // client RETURNS errors rather than throwing, so a destructure that drops
  // `error` turns any failed query into `data = null` — which this page then
  // renders as "No upcoming bookings yet". A member with bookings is told,
  // calmly and wrongly, that they have none.
  //
  // That is not hypothetical. On 2026-09-17 the transfer migration added a
  // second foreign key from mem_bookings to mem_occurrences, which made the
  // `occurrence:mem_occurrences(...)` embed below ambiguous to PostgREST
  // (PGRST201, HTTP 300). Every booking vanished from this page and nothing
  // anywhere reported a fault. Throwing puts it in the logs and on the error
  // boundary, where a broken read belongs.
  //
  // That boundary is app/(member)/error.tsx, added 2026-09-17. When this
  // comment was first written there was none anywhere in the app, so a throw
  // here landed on Next's unstyled 500. The same change swept the sibling
  // reads that still dropped `error`; verify:read-error-handling now fails
  // CI if one comes back.
  if (error) {
    console.error("bookings read failed", authed.account.id, error);
    throw new Error("bookings_read_failed");
  }

  const rows = (data ?? []) as unknown as BookingRow[];
  const now = Date.now();

  const bookings: BookingView[] = rows
    .map((row) => {
      const offering = row.occurrence?.offering ?? row.course_run?.offering;
      const startsAt = row.occurrence?.starts_at ?? row.course_run?.starts_on;
      if (!offering || !startsAt) return null;

      const when = row.occurrence
        ? formatOccurrence(row.occurrence.starts_at, row.occurrence.ends_at)
        : row.course_run
          ? courseRunWhen(row.course_run)
          : "";

      return {
        id: row.id,
        status: row.status as BookingView["status"],
        cancellation:
          row.status === "confirmed"
            ? evaluateCancellationPolicy(offering.refund_policy, startsAt)
            : null,
        // Only occurrence bookings can move. A course run has no
        // occurrence_id for the RPC to repoint, which is decision #4.
        transfer:
          row.status === "confirmed" && row.occurrence
            ? evaluateTransferPolicy({
                transferable: offering.transferable,
                enrolmentScope: offering.enrolment_scope,
                startsAt,
                transferredAt: row.transferred_at,
              })
            : null,
        offeringTitle: offering.title,
        when,
        participantName: row.participant?.name ?? "",
        pricePaidPence: row.price_paid_pence,
        startsAtMs: new Date(startsAt).getTime(),
      };
    })
    .filter((b): b is BookingView => b !== null);

  // Private bookings the member hosts, via their own-rows RLS policy.
  // PGRST205 = the private-bookings schema is not applied yet, which means
  // there are none; any other failure throws, for the reason given above.
  const { data: privateData, error: privateError } = await supabase
    .from("mem_private_bookings")
    .select("id, kind, status, starts_at, ends_at")
    .in("status", ["pending_payment", "confirmed"])
    .gte("ends_at", new Date(now).toISOString())
    .order("starts_at");
  if (privateError && privateError.code !== "PGRST205") {
    console.error("private bookings read failed", authed.account.id, privateError);
    throw new Error("bookings_read_failed");
  }
  const privateBookings = (privateData ?? []) as {
    id: string;
    kind: PrivateKind;
    status: string;
    starts_at: string;
    ends_at: string;
  }[];

  // Parties this household is a guest at. The member's own RLS shows their
  // places but not the host's booking, so the party is read with the service
  // client, narrowed to this account's places.
  const { data: guestData, error: guestError } = await createServiceClient()
    .from("mem_private_booking_places")
    .select(
      "id, participant:mem_participants(name), party:mem_private_bookings!inner(status, starts_at, ends_at, host_account_id, invite_token)"
    )
    .eq("account_id", authed.account.id)
    .eq("party.status", "confirmed")
    .gte("party.ends_at", new Date(now).toISOString());
  if (guestError) {
    console.error("party guest places read failed", authed.account.id, guestError);
    throw new Error("bookings_read_failed");
  }
  const guestPlaces = (
    (guestData ?? []) as unknown as {
      id: string;
      participant: { name: string } | null;
      party: { starts_at: string; ends_at: string; host_account_id: string | null; invite_token: string | null };
    }[]
  )
    .filter((p) => p.party.host_account_id !== authed.account.id)
    .sort((a, b) => a.party.starts_at.localeCompare(b.party.starts_at));

  const bookAgain = await bookAgainSuggestions(
    rows.flatMap((row) => {
      const slug = (row.occurrence?.offering ?? row.course_run?.offering)?.slug;
      return slug
        ? [{
            status: row.status,
            createdAtMs: new Date(row.created_at).getTime(),
            offeringSlug: slug,
            occurrenceId: row.occurrence?.id ?? null,
            participantName: row.participant?.name ?? "",
          }]
        : [];
    })
  );

  // Whether to say "See your subscriptions" or "Explore subscriptions".
  // Same read as /membership (service client, scoped to this account).
  const { count: subscriptionCount, error: subscriptionError } = await createServiceClient()
    .from("mem_memberships")
    .select("id", { count: "exact", head: true })
    .eq("account_id", authed.account.id)
    .in("status", ["active", "past_due"]);
  if (subscriptionError) {
    console.error("subscriptions read failed", authed.account.id, subscriptionError);
    throw new Error("bookings_read_failed");
  }

  const upcoming = bookings
    .filter((b) => b.startsAtMs >= now)
    .sort((a, b) => a.startsAtMs - b.startsAtMs);
  const past = bookings
    .filter((b) => b.startsAtMs < now)
    .sort((a, b) => b.startsAtMs - a.startsAtMs);

  return (
    <main className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
      <ContactRelationshipBanner />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-black">
            Your bookings
          </h1>
          <p className="mt-1 text-mid">
            Sessions you&apos;ve booked. You can move or cancel an eligible
            booking up to 48 hours before it starts.
          </p>
        </div>
        {/* The member's way into the catalogue. Sessions left the nav
            (2026-11-02): it sent signed-in members off-site to EELA. */}
        <div className="flex flex-wrap gap-2">
          <Link
            href="/sessions"
            className="inline-flex rounded-full bg-blue px-5 py-3 text-sm font-extrabold text-white shadow-blue transition-colors hover:bg-blue-dark"
          >
            Book a session
          </Link>
          <Link
            href="/membership"
            className="inline-flex rounded-full border border-line bg-card px-5 py-3 text-sm font-extrabold text-black transition-colors hover:text-blue"
          >
            {subscriptionCount ? "See your subscriptions" : "Explore subscriptions"}
          </Link>
        </div>
      </div>

      <CheckinCard />

      <section aria-labelledby="book-private-heading" className="rounded-2xl bg-card p-6 shadow-sm">
        <h2 id="book-private-heading" className="text-xl font-extrabold text-black">
          Book a private session
        </h2>
        <p className="mt-1 text-sm text-mid">
          Choose one-to-one coaching, a private group session or a birthday party.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href="/private-bookings?type=one"
            className="inline-flex rounded-full border border-line px-5 py-3 text-sm font-extrabold text-black transition-colors hover:text-blue"
          >
            One-to-one coaching
          </Link>
          <Link
            href="/private-bookings?type=group"
            className="inline-flex rounded-full border border-line px-5 py-3 text-sm font-extrabold text-black transition-colors hover:text-blue"
          >
            Private group booking
          </Link>
          <Link
            href="/private-bookings?type=party"
            className="inline-flex rounded-full border border-line px-5 py-3 text-sm font-extrabold text-black transition-colors hover:text-blue"
          >
            Private birthday party
          </Link>
        </div>
      </section>

      <BookAgain items={bookAgain} />

      {privateBookings.length > 0 && (
        <section className="rounded-2xl bg-card p-6 shadow-sm">
          <h2 className="text-xl font-extrabold text-black">Private bookings</h2>
          <ul className="mt-3 divide-y divide-line">
            {privateBookings.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  <span className="font-bold text-black">{KIND_LABELS[b.kind]}</span>{" "}
                  <span className="text-mid">{formatPrivateSlot(b.starts_at, b.ends_at)}</span>
                  {b.status === "pending_payment" && (
                    <span className="ml-2 text-sm text-mid">(awaiting payment)</span>
                  )}
                </span>
                <Link href={`/private-bookings/${b.id}`} className="text-sm font-bold text-blue underline">
                  View
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {guestPlaces.length > 0 && (
        <section className="rounded-2xl bg-card p-6 shadow-sm">
          <h2 className="text-xl font-extrabold text-black">Party invitations</h2>
          <ul className="mt-3 divide-y divide-line">
            {guestPlaces.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  <span className="font-bold text-black">{p.participant?.name}</span>{" "}
                  <span className="text-mid">{formatPrivateSlot(p.party.starts_at, p.party.ends_at)}</span>
                </span>
                {p.party.invite_token && (
                  <Link href={`/private-bookings/join/${p.party.invite_token}`} className="text-sm font-bold text-blue underline">
                    View
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <BookingsList upcoming={upcoming} past={past} />
    </main>
  );
}
