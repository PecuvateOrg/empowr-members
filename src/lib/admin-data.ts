// Admin reads — service client (bypasses RLS) since admin needs inactive
// offerings, past/cancelled occurrences, and full venue detail that the
// public catalogue policies deliberately hide. Callers must already be
// past the (admin) layout's allowlist gate.
import "server-only";
import { applyAttendeeReplacements, replacedParticipantIds } from "@/lib/attendee-replacements";
import { createServiceClient } from "@/lib/supabase/service";
import type { OfferingType } from "@/lib/offering-types";
import type { BookingStatus, Participant } from "@/lib/types";
import { isRollerCamp, type RollerEquipment } from "@/lib/roller-equipment";
import { readRollerEquipment } from "@/lib/roller-equipment-read";
import { offersOccurrenceHire } from "@/lib/skate-jam-hire";
// Tally shape and its pure helpers live in lib/booking-tally so the "use
// client" admin managers can import them as VALUES — this file's `server-only`
// guard would otherwise follow them into the client bundle and break the
// build. Deliberately NOT re-exported from here: a re-export would compile
// fine and then invite a client component to reach for `occupied` on this
// module, dragging server-only in by the back door. Import from
// @/lib/booking-tally directly.
import {
  addToTally,
  occupied,
  EMPTY_TALLY,
  type BookingTally,
} from "@/lib/booking-tally";
import { formatOccurrence, courseRunWhen } from "@/lib/format";
import { ageOn, isAgeEligible } from "@/lib/age";
import { checkWaivers } from "@/lib/waivers";
import { coverForOccurrence, type OccurrenceCover } from "@/lib/membership";
import { localDateOf } from "@/lib/slot-matching";
import {
  resolveDeparture,
  type DepartureConsentRecord,
  type DepartureStatus,
} from "@/lib/register-departure";
import {
  resolveEmergencyContact,
  type EmergencyContactStatus,
} from "@/lib/register-emergency-contact";

export type AdminVenue = {
  id: string;
  name: string;
  address: string | null;
  postcode: string | null;
  default_capacity: number | null;
};

export async function listAdminVenues(): Promise<AdminVenue[]> {
  const { data, error } = await createServiceClient()
    .from("mem_venues")
    .select("id, name, address, postcode, default_capacity")
    .order("name");
  if (error) {
    console.error("listAdminVenues failed", error);
    return [];
  }
  return data ?? [];
}

export type AdminOffering = {
  id: string;
  slug: string;
  title: string;
  type: OfferingType;
  description: string | null;
  age_min: number | null;
  age_max: number | null;
  price_pence: number;
  walk_in_price_pence: number | null;
  early_bird_price_pence: number | null;
  refund_policy: "standard" | "non_refundable";
  transferable: boolean;
  enrolment_scope: "per_occurrence" | "per_run";
  venue_id: string | null;
  kit_list: string | null;
  active: boolean;
};

const OFFERING_COLUMNS =
  "id, slug, title, type, description, age_min, age_max, price_pence, walk_in_price_pence, early_bird_price_pence, refund_policy, transferable, enrolment_scope, venue_id, kit_list, active";

export async function listAdminOfferings(): Promise<AdminOffering[]> {
  const { data, error } = await createServiceClient()
    .from("mem_offerings")
    .select(OFFERING_COLUMNS)
    .order("title");
  if (error) {
    console.error("listAdminOfferings failed", error);
    return [];
  }
  return data ?? [];
}

export async function getAdminOffering(
  id: string
): Promise<AdminOffering | null> {
  const { data, error } = await createServiceClient()
    .from("mem_offerings")
    .select(OFFERING_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("getAdminOffering failed", id, error);
    return null;
  }
  return data;
}

/**
 * Live bookings per occurrence (or per course run), split paid vs subscribed.
 *
 * Replaces an embedded `bookings:mem_bookings(count)` aggregate. That count
 * had NO status filter, so cancelled, credited and refunded bookings were all
 * reported to staff as booked — a register could show more people than were
 * coming, and one cancelled booking was inflating a live number when this was
 * written. LIVE_BOOKING_STATUSES is now the same constant mem_hold_bookings()
 * and the public capacity RPCs count, so the three can no longer disagree.
 *
 * Rows are tallied in JS rather than grouped in SQL because PostgREST cannot
 * GROUP BY: the alternative was filtering an embedded aggregate, which is
 * subtle enough that it can silently keep counting everything. The row set is
 * bounded by one offering's occurrences, and admin-only, so the cost is fine —
 * revisit with an RPC if an offering ever carries thousands of bookings.
 *
 * Returns an empty map on failure rather than throwing: a missing counter must
 * degrade to "no number shown", never to a wrong number, and never to a
 * blank offerings screen. Same policy as every other read in this file.
 */
async function tallyBookings(
  column: "occurrence_id" | "course_run_id",
  ids: string[]
): Promise<Map<string, BookingTally>> {
  const tallies = new Map<string, BookingTally>();
  if (ids.length === 0) return tallies;

  // No status filter in SQL: non-live rows are counted too, into `inactive`,
  // because the delete gate needs to know they exist (see hasHistory). The
  // status split happens in JS so one query answers both questions.
  const { data, error } = await createServiceClient()
    .from("mem_bookings")
    .select(`${column}, source, status`)
    .in(column, ids);
  if (error) {
    console.error("tallyBookings failed", column, error);
    return tallies;
  }

  for (const row of (data ?? []) as unknown as Record<string, string>[]) {
    const id = row[column];
    if (!id) continue;
    const tally = tallies.get(id) ?? { ...EMPTY_TALLY };
    addToTally(tally, row.status, row.source);
    tallies.set(id, tally);
  }
  return tallies;
}

export type AdminOccurrence = {
  id: string;
  starts_at: string;
  ends_at: string;
  venue_id: string | null;
  capacity: number | null;
  /** Early-bird places, carved OUT OF `capacity` rather than added to it.
   *  null means no early bird is offered on this date at all - see
   *  earlyBirdOffer() in lib/catalogue.ts, which treats null, no offering
   *  price, and sold-out identically. */
  early_bird_capacity: number | null;
  free_for_subscribers?: boolean;
  public_visible: boolean;
  status: "scheduled" | "cancelled_by_empowr" | "completed";
  course_run_id: string | null;
  tally: BookingTally;
};

export async function listAdminOccurrences(
  offeringId: string
): Promise<AdminOccurrence[]> {
  const { data, error } = await createServiceClient()
    .from("mem_occurrences")
    .select(
      "id, starts_at, ends_at, venue_id, capacity, early_bird_capacity, free_for_subscribers, public_visible, status, course_run_id"
    )
    .eq("offering_id", offeringId)
    .order("starts_at", { ascending: false });
  if (error) {
    console.error("listAdminOccurrences failed", offeringId, error);
    return [];
  }
  const rows = data ?? [];
  const tallies = await tallyBookings(
    "occurrence_id",
    rows.map((row) => row.id)
  );
  return rows.map((row) => ({
    ...row,
    tally: tallies.get(row.id) ?? EMPTY_TALLY,
  }));
}

export type AdminCourseRun = {
  id: string;
  label: string;
  starts_on: string | null;
  ends_on: string | null;
  starts_at_local: string | null;
  ends_at_local: string | null;
  price_pence: number | null;
  capacity: number | null;
  venue_id: string | null;
  free_skate_hire: boolean;
  public_visible: boolean;
  tally: BookingTally;
};

/**
 * Course runs for the admin offerings screen, each with its enrolment count.
 *
 * The count is why this fetches more than the table's own columns. A `per_run`
 * offering — Beginners Foundation, Prep to Street Skate — renders through
 * CourseRunsManager, which showed `capacity 16` and nothing else: the ceiling,
 * never the fill. Staff could see how many places a run HAD and nothing about
 * whether anyone was in them, while the occurrence list next to it had carried
 * a head-count all along.
 *
 * `tally.subscribed` will be 0 for every run and that is correct, not a bug:
 * courses have no Subscription option by design (entitlement intake Q1, closed
 * from the KB 2026-08-26), and reconcileMemberBookings() only ever writes
 * occurrence_id rows, so a course run cannot accrue a source='member' booking
 * even in principle. CourseRunsManager therefore renders the total only. If
 * courses ever become subscribable, the tally is already carrying the split.
 */
export async function listAdminCourseRuns(
  offeringId: string
): Promise<AdminCourseRun[]> {
  const { data, error } = await createServiceClient()
    .from("mem_course_runs")
    .select(
      "id, label, starts_on, ends_on, starts_at_local, ends_at_local, price_pence, capacity, venue_id, free_skate_hire, public_visible"
    )
    .eq("offering_id", offeringId)
    .order("starts_on", { ascending: false, nullsFirst: true });
  if (error) {
    console.error("listAdminCourseRuns failed", offeringId, error);
    return [];
  }
  const rows = data ?? [];
  const tallies = await tallyBookings(
    "course_run_id",
    rows.map((row) => row.id)
  );
  return rows.map((row) => ({
    ...row,
    tally: tallies.get(row.id) ?? EMPTY_TALLY,
  }));
}

export type DashboardOccurrence = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: "scheduled" | "cancelled_by_empowr" | "completed";
  offering: { title: string } | null;
  booked_count: number;
  /** Places, resolved as registerCapacity()/mem_hold_bookings() do; null = unlimited. */
  places: number | null;
};

/** Scheduled occurrences in the next `days` days, soonest first — the
 *  admin dashboard's at-a-glance list.
 *
 *  `includeStarted` widens the lower bound back 24 hours so a session that
 *  has ALREADY STARTED is still returned. The check-in page needs that and
 *  says so in its own doc comment ("a rolling window would hide a session
 *  that began ten minutes ago — exactly when the register is most needed"),
 *  but the query contradicted it: `starts_at >= now()` dropped a session the
 *  moment it began, so staff lost the register mid-session and a walk-in
 *  could not be added at all. 24 hours is deliberately generous — callers
 *  filter to a London calendar day afterwards, which is the precise cut. */
export async function listUpcomingOccurrencesForDashboard(
  days = 7,
  includeStarted = false
): Promise<DashboardOccurrence[]> {
  const now = new Date();
  const from = includeStarted ? new Date(now.getTime() - 86_400_000) : now;
  const until = new Date(now.getTime() + days * 86_400_000);
  const { data, error } = await createServiceClient()
    .from("mem_occurrences")
    .select(
      "id, starts_at, ends_at, status, capacity, venue_id, venue:mem_venues(default_capacity), offering:mem_offerings(title, venue:mem_venues(default_capacity))"
    )
    .eq("status", "scheduled")
    .gte("starts_at", from.toISOString())
    .lte("starts_at", until.toISOString())
    .order("starts_at");
  if (error) {
    console.error("listUpcomingOccurrencesForDashboard failed", error);
    return [];
  }
  const rows = (data ?? []) as unknown as (Omit<
    DashboardOccurrence,
    "booked_count" | "places" | "offering"
  > & {
    capacity: number | null;
    venue_id: string | null;
    venue: { default_capacity: number | null } | null;
    offering: { title: string; venue: { default_capacity: number | null } | null } | null;
  })[];
  // Deliberately the TOTAL — paid and subscribed added together — where the
  // offerings screen splits them. This number answers "how many people are
  // turning up", which is the only question the dashboard and the check-in
  // page are asking, and a door count that separated payers from subscribers
  // would be answering a question nobody at a door has.
  //
  // It was an unfiltered mem_bookings(count) until 2026-09-02, so cancelled,
  // credited and refunded bookings were counted as attendees on the two
  // screens staff actually stand in front of.
  const tallies = await tallyBookings(
    "occurrence_id",
    rows.map((row) => row.id)
  );
  // Same rule as registerCapacity(): own capacity, else the venue default from
  // coalesce(occurrence venue, offering venue). Joined here, so no extra query.
  return rows.map(({ capacity, venue_id, venue, offering, ...row }) => ({
    ...row,
    offering: offering ? { title: offering.title } : null,
    booked_count: occupied(tallies.get(row.id) ?? EMPTY_TALLY),
    places:
      capacity ??
      (venue_id ? venue?.default_capacity : offering?.venue?.default_capacity) ??
      null,
  }));
}

export type RegisterRow = {
  attendeeReplaced?: boolean;
  attendeeReplacementId?: string;
  originalParticipantName?: string;
  jamHire?: { requested: boolean | null; size: number | null };
  /** Undefined for other offerings; null means a camp choice was not recorded. */
  equipment?: RollerEquipment | null;
  id: string;
  status: BookingStatus;
  price_paid_pence: number | null;
  /** 'walk_in' rows are shown as paid at the door, so staff can tell a
   *  door payment from an online one without opening Stripe. */
  source: "online" | "walk_in" | "member";
  /** Only meaningful while pending_payment — when the hold lapses. */
  expires_at: string | null;
  participant: { id: string; name: string; medical_notes: string | null } | null;
  /** How this person leaves, for THIS session — see lib/register-departure.ts.
   *  Read from Waivers' departure_consents, which every register in this app
   *  had ignored since the consent was first collected on 2026-08-10. */
  departure: DepartureStatus;
  /** Whole years, computed from DOB — never stored. Null only if no DOB is on
   *  file, which no current participant is. */
  age: number | null;
  /** Who to ring. A door needs the difference between a number and no number,
   *  so this is a status rather than a nullable string — see
   *  lib/register-emergency-contact.ts. */
  emergencyContact: EmergencyContactStatus;
  /** Always true for 'online'/'walk_in' — both gate on a signed waiver
   *  before the row can exist. 'member' rows are materialised (Phase 2 Step
   *  4) with no such gate — a Subscription reserves a place regardless of
   *  waiver status — so this is resolved LIVE via checkWaivers() for those,
   *  the same function every other booking path gates on. Without this, a
   *  materialised row would silently drop the "no waiver" warning that used
   *  to come from the separate live-only subscribers list. */
  waiverSigned: boolean;
};

/** A subscriber whose Subscription covers this occurrence. They hold no
 *  booking row — Phase 2 Step 4 (the Q5 auto-booking build) is what will
 *  create those. Until it ships this is how a subscriber becomes visible at
 *  the door, and it is resolved LIVE from mem_memberships, so a cancellation
 *  removes them from the register with no admin action at all. */
export type RegisterSubscriber = {
  participantId: string;
  name: string;
  planName: string;
  medicalNotes: string | null;
  /** As RegisterRow — a subscriber walks through the same door and needs the
   *  same answers. */
  departure: DepartureStatus;
  age: number | null;
  emergencyContact: EmergencyContactStatus;
  /** Resolved by calling checkWaivers() — the SAME function the booking and
   *  walk-in routes gate on, never a reimplementation. A subscriber never
   *  passes through the booking flow, so this register is the ONLY place an
   *  unsigned waiver surfaces for them. Fails closed to unsigned. */
  waiverSigned: boolean;
};

export type RegisterOccurrence = {
  isSkateJam?: boolean;
  jamHireUnavailable?: boolean;
  isRollerCamp?: boolean;
  equipmentUnavailable?: boolean;
  id: string;
  starts_at: string;
  ends_at: string;
  status: "scheduled" | "cancelled_by_empowr" | "completed";
  /** Everything the door walk-in panel needs to decide what it can offer:
   *  the door price (null means walk-ins are refused for this offering)
   *  and the age bounds it must enforce. */
  offering: {
    title: string;
    walk_in_price_pence: number | null;
    age_min: number | null;
    age_max: number | null;
  } | null;
  bookings: RegisterRow[];
  subscribers: RegisterSubscriber[];
  /** Places on this occurrence, resolved occurrence -> venue default, with
   *  null meaning unlimited — the same rule mem_hold_bookings() applies.
   *  Kept in step with that function deliberately: a register that computed
   *  capacity its own way would disagree with the thing actually enforcing
   *  it, which is worse than not showing it at all. */
  capacity: number | null;
};

/**
 * The departure consents submitted for one session date, for a given set of
 * signers. Returns [] on any failure rather than throwing.
 *
 * DEGRADES TO "collected in person", WHICH IS THE SAFE DIRECTION. If this read
 * fails, resolveDeparture() finds no match and reports collected-in-person for
 * every minor — staff hold the child until an adult arrives. The opposite
 * failure (claiming a child may walk home when we could not check) is the one
 * that must never happen, so this fails closed by construction rather than by
 * a flag someone can invert later. Same degradation contract as
 * registerSubscribers(), and the cost is named there too: a transient failure
 * makes staff detain a child whose parent did authorise them.
 *
 * `person_id` is the SIGNER's people.id, so this is scoped to the signers on
 * this register rather than reading the whole day.
 */
async function departureConsentsForSession(
  service: ReturnType<typeof createServiceClient>,
  startsAt: string,
  personIds: string[]
): Promise<DepartureConsentRecord[]> {
  if (personIds.length === 0) return [];
  const { data, error } = await service
    .from("departure_consents")
    .select("person_id, child_name, travel_method, travel_method_other")
    .eq("session_date", localDateOf(startsAt))
    .in("person_id", personIds);
  if (error) {
    console.error("register departure consents read failed", error);
    return [];
  }
  return (data ?? []).map((row) => ({
    personId: row.person_id as string,
    childName: row.child_name as string,
    travelMethod: row.travel_method as string,
    travelMethodOther: (row.travel_method_other as string | null) ?? null,
  }));
}

export async function getRegister(
  occurrenceId: string
): Promise<RegisterOccurrence | null> {
  const service = createServiceClient();
  const { data: occurrence, error: occError } = await service
    .from("mem_occurrences")
    .select(
      "id, starts_at, ends_at, status, offering_id, capacity, venue_id, offering:mem_offerings(title, slug, type, walk_in_price_pence, age_min, age_max, venue_id, venue:mem_venues(default_capacity))"
    )
    .eq("id", occurrenceId)
    .maybeSingle();
  if (occError || !occurrence) {
    if (occError) console.error("getRegister occurrence read failed", occurrenceId, occError);
    return null;
  }

  // A cancelled booking is a person who is NOT coming, so it must never
  // appear on a door register. This read had no status filter at all: the
  // page's confirmed/attended filters feed only the COUNTS, while the table
  // renders register.bookings unfiltered — so every cancelled row was listed
  // for staff working the door. Found 2026-09-02 on the 2026-09-03 Skate Jam
  // register, which was showing four cancelled test bookings.
  //
  // Newly urgent that day: member self-serve cancellation went live the same
  // afternoon, so from then on every real cancellation would have stayed on
  // the register it had just left.
  //
  // Excluded rather than included: a status not yet invented should default
  // to VISIBLE on a door list. Missing someone who turns up is worse than
  // showing a row staff can read and ignore. `no_show` stays for the same
  // reason — it is an attendance record for this session, not an absence
  // from it.
  const NOT_ATTENDING = ["cancelled", "credited", "refunded"];
  const { data: bookings, error: bookingsError } = await service
    .from("mem_bookings")
    .select(
      "id, status, price_paid_pence, source, expires_at, " +
        "participant:mem_participants(id, name, medical_notes, dob, default_travel_method, emergency_contact_name, emergency_contact_phone, person_id, account_id, account:mem_accounts(user_id))"
    )
    .eq("occurrence_id", occurrenceId)
    .not("status", "in", `(${NOT_ATTENDING.join(",")})`)
    .order("created_at");
  if (bookingsError) {
    console.error("getRegister bookings read failed", occurrenceId, bookingsError);
    return null;
  }
  type RawBookingRow = Omit<
    RegisterRow,
    "waiverSigned" | "participant" | "departure"
  > & {
    participant:
      | (WaiverCheckRow & {
          medical_notes: string | null;
          dob: string | null;
          default_travel_method: string | null;
          emergency_contact_name: string | null;
          emergency_contact_phone: string | null;
        })
      | null;
  };
  const bookingRows = await applyAttendeeReplacements((bookings ?? []) as unknown as RawBookingRow[]);

  const camp = isRollerCamp((occurrence as unknown as { offering: { title: string; slug: string; type: string } | null }).offering);
  const skateJam = offersOccurrenceHire((occurrence as unknown as { offering: { slug: string } | null }).offering);
  const { byBooking: jamHireByBooking, unavailable: jamHireUnavailable } =
    await readSkateHire(service, skateJam ? bookingRows.filter(row => row.source === "online").map(row => row.id) : []);
  const equipment = await readRollerEquipment(service, camp ? bookingRows.filter(b => b.source === "online").map(b => b.id) : []);

  // Subscribers and replacements need a live check of their own waiver.
  // Other paid rows were gated on a signed waiver when purchased.
  const memberRowParticipants = bookingRows
    .flatMap(b => (b.source === "member" || b.attendeeReplaced) && b.participant ? [b.participant] : []);
  const signedMemberParticipants = await resolveSignedParticipants(
    service,
    memberRowParticipants
  );

  const consents = await departureConsentsForSession(
    service,
    occurrence.starts_at as string,
    [
      ...new Set(
        bookingRows
          .map((b) => b.participant?.person_id)
          .filter((id): id is string => Boolean(id))
      ),
    ]
  );

  return {
    ...(occurrence as unknown as Omit<
      RegisterOccurrence,
      "bookings" | "subscribers"
    >),
    isRollerCamp: camp,
    isSkateJam: skateJam,
    jamHireUnavailable,
    equipmentUnavailable: equipment.unavailable,
    bookings: bookingRows.map((b) => ({
      ...b,
      ...(camp && b.source === "online" ? { equipment: equipment.byBooking.get(b.id) ?? null } : {}),
      ...(skateJam && b.source === "online" ? { jamHire: jamHireByBooking.get(b.id) ?? { requested: null, size: null } } : {}),
      participant: b.participant
        ? { id: b.participant.id, name: b.participant.name, medical_notes: b.participant.medical_notes }
        : null,
      departure: b.participant
        ? resolveDeparture(
            {
              name: b.participant.name,
              dob: b.participant.dob,
              personId: b.participant.person_id,
              defaultTravelMethod: b.participant.default_travel_method,
            },
            consents
          )
        : { kind: "not_applicable" as const },
      age: b.participant?.dob ? ageOn(b.participant.dob) : null,
      emergencyContact: b.participant
        ? resolveEmergencyContact({
            name: b.participant.name,
            emergencyContactName: b.participant.emergency_contact_name,
            emergencyContactPhone: b.participant.emergency_contact_phone,
          })
        : { kind: "missing" as const },
      waiverSigned:
        (b.source !== "member" && !b.attendeeReplaced) || signedMemberParticipants.has(b.participant?.id ?? ""),
    })),
    capacity: await registerCapacity(occurrence),
    subscribers: await registerSubscribers(
      occurrenceId,
      occurrence.offering_id as string,
      occurrence.starts_at as string
    ),
  };
}

export type RegisterCourseRun = {
  offersSkateHire?: boolean;
  skateHireUnavailable?: boolean;
  isRollerCamp?: boolean;
  equipmentUnavailable?: boolean;
  id: string;
  label: string;
  starts_on: string | null;
  ends_on: string | null;
  /** The run's own capacity, and ONLY that — see the note in
   *  getCourseRunRegister() on why there is no venue fallback here. */
  capacity: number | null;
  offeringId: string;
  offeringTitle: string;
  offeringSlug: string;
  /** Whole-block price at the door; null means walk-ins are refused. */
  walkInPricePence: number | null;
  starts_at_local: string | null;
  ends_at_local: string | null;
  venueName: string | null;
  bookings: RegisterRow[];
};

/**
 * Enrolment roll for a course run. When a meeting date is supplied, resolve
 * departure consent for that date so the weekly door register has the same
 * safeguarding information as an occurrence register. Attendance is stored
 * separately: a weekly arrival must never complete the paid course booking.
 *
 * Capacity is the run's own column with NO venue fallback, unlike
 * registerCapacity() for occurrences. That is not an oversight: the
 * course-run branch of mem_hold_bookings() reads `r.capacity` alone, so a run
 * with a null capacity is genuinely unlimited even when its venue has a
 * default. A register is only useful if it agrees with the function that
 * actually refuses bookings.
 */
/** Free-hire choices for these bookings. Fails soft: the register still
 *  loads, with a notice to confirm skates with each skater. */
async function readSkateHire(service: ReturnType<typeof createServiceClient>, ids: string[]) {
  const byBooking = new Map<string, { requested: boolean | null; size: number | null }>();
  if (!ids.length) return { byBooking, unavailable: false };
  try {
    const { data, error } = await service.from("mem_bookings").select("id, jam_hire_requested, jam_skate_size").in("id", ids);
    if (error) throw error;
    for (const row of data ?? []) byBooking.set(row.id, { requested: row.jam_hire_requested, size: row.jam_skate_size });
    return { byBooking, unavailable: false };
  } catch {
    return { byBooking, unavailable: true };
  }
}

export async function getCourseRunRegister(
  runId: string,
  sessionDate?: string,
): Promise<RegisterCourseRun | null> {
  const service = createServiceClient();
  const { data: runData, error: runError } = await service
    .from("mem_course_runs")
    .select(
      "id, label, starts_on, ends_on, starts_at_local, ends_at_local, capacity, offering_id, free_skate_hire, " +
        "offering:mem_offerings(title, slug, type, walk_in_price_pence), venue:mem_venues(name)",
    )
    .eq("id", runId)
    .maybeSingle();
  if (runError || !runData) {
    if (runError)
      console.error("getCourseRunRegister run read failed", runId, runError);
    return null;
  }
  // The generated types cannot resolve an embedded select, so the row comes
  // back as GenericStringError. Cast once, here, rather than at each field —
  // same treatment getRegister() gives its occurrence join.
  const run = runData as unknown as {
    id: string;
    label: string;
    starts_on: string | null;
    ends_on: string | null;
    starts_at_local: string | null;
    ends_at_local: string | null;
    capacity: number | null;
    offering_id: string;
    free_skate_hire: boolean;
    offering: { title: string; slug: string; type: string; walk_in_price_pence: number | null } | null;
    venue: { name: string } | null;
  };

  // Same exclusion as the occurrence register: a cancelled enrolment is a
  // person who is NOT on the course. Excluded by name rather than filtered to
  // a known-good list, so a status not yet invented defaults to VISIBLE —
  // missing someone who turns up is worse than showing a row staff can read
  // and ignore.
  const NOT_ATTENDING = ["cancelled", "credited", "refunded"];
  const { data: bookings, error: bookingsError } = await service
    .from("mem_bookings")
    .select(
      "id, status, price_paid_pence, source, expires_at, " +
        "participant:mem_participants(id, name, medical_notes, dob, default_travel_method, emergency_contact_name, emergency_contact_phone, person_id, account_id, account:mem_accounts(user_id))",
    )
    .eq("course_run_id", runId)
    .not("status", "in", `(${NOT_ATTENDING.join(",")})`)
    .order("created_at");
  if (bookingsError) {
    console.error(
      "getCourseRunRegister bookings read failed",
      runId,
      bookingsError,
    );
    return null;
  }

  type RawBookingRow = Omit<
    RegisterRow,
    "waiverSigned" | "participant" | "departure"
  > & {
    participant:
      | (WaiverCheckRow & {
          medical_notes: string | null;
          dob: string | null;
          default_travel_method: string | null;
          emergency_contact_name: string | null;
          emergency_contact_phone: string | null;
        })
      | null;
  };
  const bookingRows = (bookings ?? []) as unknown as RawBookingRow[];

  const skateHire = await readSkateHire(
    service,
    run.free_skate_hire ? bookingRows.filter((b) => b.source === "online").map((b) => b.id) : [],
  );
  const camp = isRollerCamp(run.offering);
  const equipment = await readRollerEquipment(
    service,
    camp
      ? bookingRows.filter((b) => b.source === "online").map((b) => b.id)
      : [],
  );

  // 'online' rows already gated on a signed waiver before they could exist,
  // so only 'member' rows need the live check. A course cannot currently
  // produce one — courses have no Subscription option (Q1) and
  // reconcileMemberBookings() only writes occurrence_id rows — but resolving
  // it the same way the occurrence register does costs nothing and means this
  // page does not quietly start lying if that ever changes.
  const memberRowParticipants = bookingRows
    .filter(
      (b): b is RawBookingRow & { participant: WaiverCheckRow } =>
        b.source === "member" && b.participant !== null,
    )
    .map((b) => b.participant);
  const signedMemberParticipants = await resolveSignedParticipants(
    service,
    memberRowParticipants,
  );

  const consents = sessionDate
    ? await departureConsentsForSession(service, `${sessionDate}T12:00:00Z`, [
        ...new Set(
          bookingRows
            .map((b) => b.participant?.person_id)
            .filter((id): id is string => Boolean(id)),
        ),
      ])
    : [];

  return {
    id: run.id,
    label: run.label,
    starts_on: run.starts_on,
    ends_on: run.ends_on,
    capacity: run.capacity,
    offeringId: run.offering_id,
    offeringTitle: run.offering?.title ?? "Course",
    offeringSlug: run.offering?.slug ?? "",
    walkInPricePence: run.offering?.walk_in_price_pence ?? null,
    starts_at_local: run.starts_at_local,
    ends_at_local: run.ends_at_local,
    venueName: run.venue?.name ?? null,
    isRollerCamp: camp,
    equipmentUnavailable: equipment.unavailable,
    offersSkateHire: run.free_skate_hire,
    skateHireUnavailable: skateHire.unavailable,
    bookings: bookingRows.map((b) => ({
      ...b,
      ...(run.free_skate_hire && b.source === "online"
        ? { jamHire: skateHire.byBooking.get(b.id) ?? { requested: null, size: null } }
        : {}),
      ...(camp && b.source === "online"
        ? { equipment: equipment.byBooking.get(b.id) ?? null }
        : {}),
      participant: b.participant
        ? {
            id: b.participant.id,
            name: b.participant.name,
            medical_notes: b.participant.medical_notes,
          }
        : null,
      departure:
        sessionDate && b.participant
          ? resolveDeparture(
              {
                name: b.participant.name,
                dob: b.participant.dob,
                personId: b.participant.person_id,
                defaultTravelMethod: b.participant.default_travel_method,
              },
              consents,
            )
          : { kind: "not_applicable" as const },
      age: b.participant?.dob ? ageOn(b.participant.dob) : null,
      emergencyContact: b.participant
        ? resolveEmergencyContact({
            name: b.participant.name,
            emergencyContactName: b.participant.emergency_contact_name,
            emergencyContactPhone: b.participant.emergency_contact_phone,
          })
        : { kind: "missing" as const },
      waiverSigned:
        b.source !== "member" ||
        signedMemberParticipants.has(b.participant?.id ?? ""),
    })),
  };
}

/**
 * Places on this occurrence: the occurrence's own capacity, else the venue
 * default, else unlimited.
 *
 * This mirrors mem_hold_bookings():
 *   coalesce(o.capacity, v.default_capacity)
 *   from venue coalesce(o.venue_id, f.venue_id)
 * and must keep mirroring it. The register is only useful here if it agrees
 * with the function that actually refuses bookings.
 *
 * The occurrence's own venue wins over the offering's, because an occurrence
 * can be moved to a different room without changing the offering.
 */
async function registerCapacity(occurrence: {
  capacity: number | null;
  venue_id: string | null;
  offering: unknown;
}): Promise<number | null> {
  if (occurrence.capacity !== null) return occurrence.capacity;

  const offering = occurrence.offering as {
    venue_id: string | null;
    venue: { default_capacity: number | null } | null;
  } | null;

  // The occurrence's own venue overrides the offering's. When it does, the
  // venue joined through the offering is the wrong row, so read the right one.
  if (occurrence.venue_id && occurrence.venue_id !== offering?.venue_id) {
    const service = createServiceClient();
    const { data } = await service
      .from("mem_venues")
      .select("default_capacity")
      .eq("id", occurrence.venue_id)
      .maybeSingle();
    return data?.default_capacity ?? null;
  }

  return offering?.venue?.default_capacity ?? null;
}

type WaiverCheckRow = Pick<Participant, "id" | "name" | "person_id"> & {
  account_id: string;
  account: { user_id: string } | null;
};

/**
 * Which of these participants have a signed waiver, resolved live via
 * checkWaivers() — the SAME function every booking path gates on, grouped
 * per account since checkWaivers() takes one account email at a time.
 * Shared by getRegister() (for materialised 'member' rows) and
 * registerSubscribers() (for not-yet-materialised ones) so there is exactly
 * one place this email-lookup-then-check dance happens.
 */
async function resolveSignedParticipants(
  service: ReturnType<typeof createServiceClient>,
  rows: WaiverCheckRow[]
): Promise<Set<string>> {
  if (rows.length === 0) return new Set();

  const byAccount = new Map<string, WaiverCheckRow[]>();
  for (const row of rows) {
    const group = byAccount.get(row.account_id);
    if (group) group.push(row);
    else byAccount.set(row.account_id, [row]);
  }

  const signed = new Set<string>();
  await Promise.all(
    [...byAccount.entries()].map(async ([accountId, group]) => {
      const userId = group[0].account?.user_id;
      if (!userId) return;
      const { data: authUser, error: authError } =
        await service.auth.admin.getUserById(userId);
      const email = authUser?.user?.email;
      if (authError || !email) {
        console.error("resolveSignedParticipants: email lookup failed", accountId, authError);
        return;
      }
      const statuses = await checkWaivers(email, group);
      for (const status of statuses) {
        if (status.signed) signed.add(status.participantId);
      }
    })
  );
  return signed;
}

/**
 * Subscribers entitled to this occurrence who hold no booking row.
 *
 * This exists because a Subscription reserves a place with no booking action
 * (Q5, Empowr 2026-08-31) while capacity, the waiver gate and this register
 * all key off mem_bookings. Until Step 4 materialises those rows, a
 * subscriber would simply not appear at check-in.
 *
 * Read LIVE rather than maintained: status comes from mem_memberships, which
 * the Stripe webhook keeps current, so cancelling a subscription removes the
 * person from every future register immediately and no one has to remember to
 * update anything. That is the whole point — the manual register it replaces
 * drifted every time somebody cancelled.
 *
 * Anyone who ALSO has a live booking row is omitted: they are already in
 * `bookings`, and listing them twice would have staff check one line and
 * leave the other showing as a no-show.
 */
async function registerSubscribers(
  occurrenceId: string,
  offeringId: string,
  startsAt: string
): Promise<RegisterSubscriber[]> {
  const service = createServiceClient();

  // Who is covered is resolved by coverForOccurrence() — the SAME function
  // the booking and walk-in routes use to refuse a double charge. Never
  // reimplement this read: if the two ever disagreed, a subscriber would be
  // charged for a place they already hold and still show here as unbooked.
  //
  // It throws on a read failure; the register deliberately degrades instead.
  // A door with a queue is the wrong place to fail the whole page, and the
  // bookings list above is the part staff cannot do without. The cost is
  // real and worth naming: a transient failure here shows a subscriber as
  // absent, so staff may turn away someone who has paid.
  let memberships: OccurrenceCover[];
  try {
    memberships = await coverForOccurrence({
      offering_id: offeringId,
      starts_at: startsAt,
    });
  } catch (error) {
    console.error("register subscribers read failed", occurrenceId, error);
    return [];
  }
  if (memberships.length === 0) return [];

  const participantIds = memberships.map((m) => m.participant_id);

  // Exclude anyone already holding a live booking on this occurrence.
  const { data: live } = await service
    .from("mem_bookings")
    .select("participant_id")
    .eq("occurrence_id", occurrenceId)
    .in("participant_id", participantIds)
    .in("status", ["pending_payment", "confirmed", "attended"]);
  const booked = new Set([
    ...(live ?? []).map(b => b.participant_id as string),
    ...await replacedParticipantIds(occurrenceId),
  ]);

  const pending = memberships.filter((m) => !booked.has(m.participant_id));
  if (pending.length === 0) return [];

  const { data: participants, error: participantsError } = await service
    .from("mem_participants")
    .select(
      "id, name, medical_notes, dob, default_travel_method, emergency_contact_name, emergency_contact_phone, person_id, account_id, account:mem_accounts(user_id)"
    )
    .in("id", pending.map((m) => m.participant_id));
  if (participantsError || !participants) {
    console.error("register subscribers participant read failed", participantsError);
    return [];
  }

  const signed = await resolveSignedParticipants(
    service,
    participants as unknown as WaiverCheckRow[]
  );

  const planNameFor = new Map(
    pending.map((m) => [m.participant_id, m.plan_name])
  );

  const consents = await departureConsentsForSession(
    service,
    startsAt,
    [
      ...new Set(
        participants
          .map((row) => row.person_id as string | null)
          .filter((id): id is string => Boolean(id))
      ),
    ]
  );

  return participants
    .map((row) => ({
      participantId: row.id as string,
      name: row.name as string,
      planName: planNameFor.get(row.id as string) ?? "Subscription",
      medicalNotes: (row.medical_notes as string | null) ?? null,
      departure: resolveDeparture(
        {
          name: row.name as string,
          dob: (row.dob as string | null) ?? null,
          personId: (row.person_id as string | null) ?? null,
          defaultTravelMethod:
            (row.default_travel_method as string | null) ?? null,
        },
        consents
      ),
      age: row.dob ? ageOn(row.dob as string) : null,
      emergencyContact: resolveEmergencyContact({
        name: row.name as string,
        emergencyContactName:
          (row.emergency_contact_name as string | null) ?? null,
        emergencyContactPhone:
          (row.emergency_contact_phone as string | null) ?? null,
      }),
      waiverSigned: signed.has(row.id as string),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// --- Door: participant lookup for walk-ins ---

export type WalkInCandidate = {
  id: string;
  name: string;
  dob: string;
  accountId: string;
  accountName: string;
  /** Age bounds for THIS session or course, evaluated on its start date. */
  ageEligible: boolean;
  /** A live booking (pending_payment/confirmed/attended) already exists on
   *  this session or course — adding a walk-in would duplicate it, and the unique
   *  index would reject the pending/confirmed cases anyway. */
  alreadyBooked: boolean;
  /** Resolved by calling checkWaivers() — the SAME function the walk-in
   *  route gates on, never a reimplementation. See the note below. */
  waiverSigned: boolean;
  /** Name of the plan already covering this occurrence for them, or null.
   *  Always null for a course: subscriptions never cover one.
   *  WARNS, it does not block — same call as the waiver status beside it,
   *  and for the same reason: this resolves once at search time, so a
   *  transient failure must never leave staff unable to take money at a
   *  door with a queue. Taking payment anyway is a double charge, so the
   *  UI has to make it loud. */
  coveredByPlan: string | null;
};

/**
 * Name search across participants for the door, scoped to one session or course so
 * every result can carry its own eligibility verdict.
 *
 * Waiver status IS returned, as of 2026-08-29 — but read the reason it did
 * not used to be, because the constraint still holds. The original note said
 * a "cheap advisory copy" of the waiver logic here would be a second gate
 * free to drift from the real one. That was right, and the fix is not to
 * skip the question but to call the same function: checkWaivers() is invoked
 * below exactly as POST /api/admin/walk-ins invokes it, so there is one
 * implementation and it cannot drift from itself. Do NOT replace this with a
 * direct mem_waiver_consents lookup for speed — that reintroduces the copy,
 * and it would silently miss everyone covered only by the legacy fallback
 * path (anyone who signed on the standalone waiver app).
 *
 * Why it is worth the queries: staff previously learned a member had no
 * waiver only after pressing Take payment and getting a 409, at a door with
 * a queue. Search is manual and capped at 10 rows, and the per-account work
 * runs in parallel, so the cost lands on a button press rather than a
 * keystroke.
 *
 * This stays ADVISORY. The authoritative gate remains in the route, before
 * any hold and long before any card is charged — a member who signs on their
 * phone thirty seconds after this search will pass there and be refused here
 * until staff search again, which is the correct way round.
 */
type WaiverCandidateRow = {
  id: string;
  name: string;
  dob: string;
  person_id: string | null;
  account_id: string;
  account: { name: string; user_id: string } | null;
};

/** Which of these participants a signed waiver covers, by the same
 *  checkWaivers() every gate uses. Shared by the walk-in search and the
 *  private-booking door search so the two cannot disagree. Fails toward
 *  "unsigned": staff are told, and the server re-checks before payment. */
async function signedParticipantIds(
  service: ReturnType<typeof createServiceClient>,
  rows: WaiverCandidateRow[]
): Promise<Set<string>> {
  // Waiver cover, per account — checkWaivers() takes one account email and
  // that account's participants, so results are grouped rather than checked
  // row by row. Accounts run in parallel: a door search is capped at 10 rows,
  // so this is a handful of concurrent lookups on a button press.
  const byAccount = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = byAccount.get(row.account_id);
    if (group) group.push(row);
    else byAccount.set(row.account_id, [row]);
  }

  const signed = new Set<string>();
  await Promise.all(
    [...byAccount.entries()].map(async ([accountId, group]) => {
      const userId = group[0].account?.user_id;
      if (!userId) return;
      // auth.users is not exposed through PostgREST, so the email comes from
      // the admin API. No email means checkWaivers() would fail every match
      // closed — leave the group unsigned rather than guessing, which is the
      // same direction the route fails.
      const { data: authUser, error: authError } =
        await service.auth.admin.getUserById(userId);
      const email = authUser?.user?.email;
      if (authError || !email) {
        console.error("walk-in search: account email lookup failed", accountId, authError);
        return;
      }
      const statuses = await checkWaivers(email, group);
      for (const status of statuses) {
        if (status.signed) signed.add(status.participantId);
      }
    })
  );

  return signed;
}

export type WalkInTarget = { occurrenceId: string } | { courseRunId: string };

export async function searchWalkInCandidates(
  query: string,
  walkInTarget: WalkInTarget
): Promise<WalkInCandidate[]> {
  const service = createServiceClient();
  const occurrenceId = "occurrenceId" in walkInTarget ? walkInTarget.occurrenceId : null;
  const [bookingColumn, targetId] = "occurrenceId" in walkInTarget
    ? (["occurrence_id", walkInTarget.occurrenceId] as const)
    : (["course_run_id", walkInTarget.courseRunId] as const);

  const { data: targetRow, error: targetError } = occurrenceId
    ? await service
        .from("mem_occurrences")
        .select("starts_at, offering:mem_offerings(id, age_min, age_max)")
        .eq("id", targetId)
        .maybeSingle()
    : await service
        .from("mem_course_runs")
        .select("starts_at:starts_on, offering:mem_offerings(id, age_min, age_max)")
        .eq("id", targetId)
        .maybeSingle();
  if (targetError || !targetRow) {
    if (targetError) console.error("searchWalkInCandidates target read failed", targetError);
    return [];
  }
  const target = targetRow as unknown as {
    starts_at: string;
    offering: { id: string; age_min: number | null; age_max: number | null } | null;
  };

  // escape PostgREST's ilike wildcards so a literal % or _ in a name can't
  // widen the search into "everyone".
  const pattern = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const { data, error } = await service
    .from("mem_participants")
    // person_id and account.user_id are here for the waiver check below:
    // checkWaivers() needs the participant's linked signer, and it matches
    // signers on the ACCOUNT'S auth email, which lives in auth.users.
    .select("id, name, dob, person_id, account_id, account:mem_accounts(name, user_id)")
    .ilike("name", pattern)
    .order("name")
    .limit(10);
  if (error) {
    console.error("searchWalkInCandidates failed", error);
    return [];
  }
  const rows = (data ?? []) as unknown as {
    id: string;
    name: string;
    dob: string;
    person_id: string | null;
    account_id: string;
    account: { name: string; user_id: string } | null;
  }[];
  if (rows.length === 0) return [];

  const { data: live } = await service
    .from("mem_bookings")
    .select("participant_id")
    .eq(bookingColumn, targetId)
    .in("participant_id", rows.map((r) => r.id))
    .in("status", ["pending_payment", "confirmed", "attended"]);
  const booked = new Set([
    ...(live ?? []).map(b => b.participant_id as string),
    ...(occurrenceId ? await replacedParticipantIds(occurrenceId) : []),
  ]);

  const signed = await signedParticipantIds(service, rows);

  // Subscription cover — coverForOccurrence(), the same function the member
  // booking route refuses on. Degrades to "not covered" on failure, which is
  // the direction that keeps the door working; the cost is that staff could
  // take a payment a subscriber did not owe, which is refundable. Failing the
  // whole search is not recoverable at a door.
  const covered = new Map<string, string>();
  if (occurrenceId && target.offering) {
    try {
      for (const c of await coverForOccurrence(
        { offering_id: target.offering.id, starts_at: target.starts_at },
        { participantIds: rows.map((r) => r.id) }
      )) {
        covered.set(c.participant_id, c.plan_name);
      }
    } catch (error) {
      console.error("walk-in search cover read failed", occurrenceId, error);
    }
  }

  const on = new Date(target.starts_at);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    dob: row.dob,
    accountId: row.account_id,
    accountName: row.account?.name ?? "—",
    ageEligible: isAgeEligible(
      row.dob,
      target.offering?.age_min ?? null,
      target.offering?.age_max ?? null,
      on
    ),
    alreadyBooked: booked.has(row.id),
    waiverSigned: signed.has(row.id),
    coveredByPlan: covered.get(row.id) ?? null,
  }));
}

// --- Check-in (QR scan landing page) ---
// Deliberately its own selector, not shared with lib/ticket.ts's public
// getTicket() — this one is only ever reached from an ADMIN_EMAILS-gated
// route, so it's fine to include medical_notes; ticket.ts must never gain
// that field, which is exactly why the two aren't merged into one.

export type BookingForCheckin = {
  id: string;
  status: BookingStatus;
  /** course_run bookings have no per-week attendance concept in the
   *  schema — the check-in page hides "Mark attended" when this is true
   *  rather than letting one week's scan mark the whole run done. */
  isCourseRun: boolean;
  courseRunId: string | null;
  offeringTitle: string;
  when: string;
  noteParticipantId: string | null;
  noteOccurrence: { id: string; startsAt: string } | null;
  noteCourse: { id: string; starts_on: string | null; ends_on: string | null } | null;
  participantName: string;
  medicalNotes: string | null;
  /** The same four answers the register gives, resolved the same way. This
   *  screen is reached by scanning a ticket at the door and used to be the
   *  ONLY thing some staff looked at — it showed a name, a session, medical
   *  notes and a button, so a scanned ticket could be waved through with no
   *  waiver, no idea how a child leaves and nobody to ring. Whatever the
   *  register says, this must say too. */
  waiverSigned: boolean;
  age: number | null;
  departure: DepartureStatus;
  emergencyContact: EmergencyContactStatus;
};

type CheckinRow = {
  id: string;
  status: BookingStatus;
  source: "online" | "walk_in" | "member";
  occurrence_id: string | null;
  course_run_id: string | null;
  participant:
    | (WaiverCheckRow & {
        medical_notes: string | null;
        dob: string | null;
        default_travel_method: string | null;
        emergency_contact_name: string | null;
        emergency_contact_phone: string | null;
      })
    | null;
  occurrence: {
    starts_at: string;
    ends_at: string;
    offering: { title: string; slug?: string } | null;
  } | null;
  course_run: {
    label: string;
    starts_on: string | null;
    ends_on: string | null;
    starts_at_local: string | null;
    ends_at_local: string | null;
    offering: { title: string; slug?: string } | null;
  } | null;
};

export async function getBookingForCheckin(
  bookingId: string,
): Promise<BookingForCheckin | null> {
  const { data, error } = await createServiceClient()
    .from("mem_bookings")
    .select(
      `id, status, source, occurrence_id, course_run_id,
       participant:mem_participants(id, name, medical_notes, dob, default_travel_method, emergency_contact_name, emergency_contact_phone, person_id, account_id, account:mem_accounts(user_id)),
       occurrence:mem_occurrences(starts_at, ends_at, offering:mem_offerings(title)),
       course_run:mem_course_runs(label, starts_on, ends_on, starts_at_local, ends_at_local, offering:mem_offerings(title, slug))`,
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (error) {
    console.error("getBookingForCheckin failed", bookingId, error);
    throw new Error("Could not load booking for check-in.");
  }
  if (!data) return null;
  const [row] = await applyAttendeeReplacements([data as unknown as CheckinRow]);

  const offering = row.occurrence?.offering ?? row.course_run?.offering;
  if (!offering) return null;

  const when = row.occurrence
    ? formatOccurrence(row.occurrence.starts_at, row.occurrence.ends_at)
    : row.course_run
      ? courseRunWhen(row.course_run)
      : "";

  // Resolved EXACTLY as getRegister() does, deliberately. Two screens at the
  // same door disagreeing about whether a waiver is signed is worse than
  // either being wrong on its own, so this reuses the same helper and the
  // same source rule ('online'/'walk_in' gated at booking time; 'member' rows
  // are materialised with no gate and must be checked live).
  const signed = row.participant
    ? await resolveSignedParticipants(createServiceClient(), [row.participant])
    : new Set<string>();

  // A course run has no session date to resolve a consent against — same
  // reasoning as the course-run roll.
  const consents = row.occurrence
    ? await departureConsentsForSession(
        createServiceClient(),
        row.occurrence.starts_at,
        row.participant?.person_id ? [row.participant.person_id] : [],
      )
    : [];

  return {
    id: row.id,
    status: row.status,
    isCourseRun: Boolean(row.course_run_id),
    courseRunId:
      row.course_run?.offering?.slug === "beginners-foundation"
        ? row.course_run_id
        : null,
    offeringTitle: offering.title,
    when,
    noteParticipantId: row.participant?.id ?? null,
    noteOccurrence: row.occurrence && row.occurrence_id ? { id: row.occurrence_id, startsAt: row.occurrence.starts_at } : null,
    noteCourse: row.course_run && row.course_run_id ? { id: row.course_run_id, starts_on: row.course_run.starts_on, ends_on: row.course_run.ends_on } : null,
    participantName: row.participant?.name ?? "—",
    medicalNotes: row.participant?.medical_notes ?? null,
    waiverSigned:
      (row.source !== "member" && !row.attendeeReplaced) || signed.has(row.participant?.id ?? ""),
    age: row.participant?.dob ? ageOn(row.participant.dob) : null,
    departure: row.participant
      ? resolveDeparture(
          {
            name: row.participant.name,
            dob: row.participant.dob,
            personId: row.participant.person_id,
            defaultTravelMethod: row.participant.default_travel_method,
          },
          consents,
        )
      : { kind: "not_applicable" },
    emergencyContact: row.participant
      ? resolveEmergencyContact({
          name: row.participant.name,
          emergencyContactName: row.participant.emergency_contact_name,
          emergencyContactPhone: row.participant.emergency_contact_phone,
        })
      : { kind: "missing" },
  };
}

// ---------------------------------------------------------------------------
// Private booking door: who can be added to a group coaching booking
// ---------------------------------------------------------------------------

export type PrivateDoorCandidate = {
  id: string;
  name: string;
  accountId: string;
  accountName: string;
  waiverSigned: boolean;
  alreadyOn: boolean;
};

/** Name search for adding a member's skater to a private booking at the
 *  door. Same shape and waiver rule as the walk-in search, scoped to one
 *  booking so each result says whether that skater is already on it. */
export async function searchPrivateDoorCandidates(
  query: string,
  bookingId: string
): Promise<PrivateDoorCandidate[]> {
  const service = createServiceClient();
  const pattern = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const { data, error } = await service
    .from("mem_participants")
    .select("id, name, dob, person_id, account_id, account:mem_accounts(name, user_id)")
    .ilike("name", pattern)
    .order("name")
    .limit(10);
  if (error) {
    console.error("searchPrivateDoorCandidates failed", error);
    return [];
  }
  const rows = (data ?? []) as unknown as WaiverCandidateRow[];
  if (rows.length === 0) return [];

  const { data: on, error: onError } = await service
    .from("mem_private_booking_places")
    .select("participant_id")
    .eq("private_booking_id", bookingId)
    .in("participant_id", rows.map((r) => r.id));
  if (onError) console.error("searchPrivateDoorCandidates places read failed", bookingId, onError);
  const already = new Set((on ?? []).map((p) => p.participant_id as string));
  const signed = await signedParticipantIds(service, rows);

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    accountId: row.account_id,
    accountName: row.account?.name ?? "—",
    waiverSigned: signed.has(row.id),
    alreadyOn: already.has(row.id),
  }));
}
