// Door view of one private booking: who is registered, whether each is
// covered by a waiver, the safety information the session register shows,
// hire totals, and check-in. Door staff and admins (the (checkin) layout).
//
// Waiver status is resolved LIVE (privateBookingWaivers): a guest's waiver
// can lapse between registering and arriving.
import { notFound } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/service";
import { privateBookingWaivers } from "@/lib/private-booking-waivers";
import { ageOn } from "@/lib/age";
import { resolveEmergencyContact } from "@/lib/register-emergency-contact";
import { HIRE_SIZES, KIND_LABELS, formatPrivateSlot } from "@/lib/private-bookings";
import type { PrivateBookingRow } from "@/lib/private-bookings";
import { PrivateCheckinList, type CheckinAttendee } from "@/components/admin/PrivateCheckinList";
import { PrivateDoorAddPanel } from "@/components/admin/PrivateDoorAddPanel";
import { PartyGuestReconcilePanel } from "@/components/admin/PartyGuestReconcilePanel";
import { getAuthedAdmin } from "@/lib/admin";
import { listPrivateTypes } from "@/lib/private-bookings-server";
import { JoinQrPanel } from "@/components/admin/JoinQrPanel";
import { membersUrl } from "@/lib/links";
import { qrDataUrl } from "@/lib/qr";

import { loadInternalBookingNotes, type CoachNotesSource, type NotesScope } from "@/lib/internal-booking-notes";
import { InternalNotesUnavailable } from "@/components/admin/InternalBookingNotes";

type PlaceRow = {
  id: string;
  account_id: string;
  equipment: "own" | "hire" | "gear";
  hire_size: string | null;
  is_birthday_person: boolean;
  checked_in_at: string | null;
  participant: {
    id: string;
    name: string;
    dob: string;
    person_id: string | null;
    medical_notes: string | null;
    emergency_contact_name: string | null;
    emergency_contact_phone: string | null;
  } | null;
};

export async function PrivateRegisterView({
  id,
  allowAdminActions = true,
  notesCoachSource,
}: {
  id: string;
  allowAdminActions?: boolean;
  notesCoachSource?: CoachNotesSource;
}) {
  const service = createServiceClient();

  const { data, error } = await service
    .from("mem_private_bookings")
    .select(
      `*, host:mem_accounts(name),
       places:mem_private_booking_places(id, account_id, equipment, hire_size, is_birthday_person, checked_in_at,
         participant:mem_participants(id, name, dob, person_id, medical_notes, emergency_contact_name, emergency_contact_phone))`
    )
    .eq("id", id)
    .neq("kind", "block")
    .maybeSingle();
  if (error) {
    console.error("private check-in page read failed", id, error);
    throw new Error("private_checkin_read_failed");
  }
  if (!data) notFound();
  const booking = data as PrivateBookingRow & { host: { name: string } | null; places: PlaceRow[] };
  const startDate = new Date(booking.starts_at);

  const scope: NotesScope = { kind: "private-booking", id, at: booking.starts_at };
  const [signed, notes] = await Promise.all([
    privateBookingWaivers(service, booking.places),
    loadInternalBookingNotes(scope, booking.places.map((place) => place.participant?.id), notesCoachSource),
  ]);

  const attendees: CheckinAttendee[] = booking.places
    .filter((p) => p.participant)
    .map((p) => ({
      placeId: p.id,
      notes: notes.byParticipant.get(p.participant!.id) ?? [],
      noteTarget: notes.canEdit ? { scope, rosterId: p.id, participantId: p.participant!.id } : undefined,
      name: p.participant!.name,
      age: ageOn(p.participant!.dob, startDate),
      isBirthdayPerson: p.is_birthday_person,
      equipment:
        p.equipment === "hire" ? `Hire ${p.hire_size}` : p.equipment === "gear" ? "Gear only (own skates)" : "Own skates",
      waiverSigned: signed.get(p.participant!.id) ?? false,
      medicalNotes: p.participant!.medical_notes,
      emergencyContact: resolveEmergencyContact({
        name: p.participant!.name,
        emergencyContactName: p.participant!.emergency_contact_name,
        emergencyContactPhone: p.participant!.emergency_contact_phone,
      }),
      checkedInAt: p.checked_in_at,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const cancelled = booking.status !== "confirmed";
  // Door additions: birthday and group coaching, confirmed, until the end.
  // mem_hold_private_topup enforces the same window and the 80 cap.
  const doorAdd =
    !cancelled &&
    (booking.kind === "birthday" || booking.kind === "coaching_group") &&
    Date.now() < Date.parse(booking.ends_at);
  const maxPlaces = doorAdd
    ? ((await listPrivateTypes()) ?? []).find((t) => t.kind === booking.kind)?.max_places ?? 80
    : 0;

  // Staff reconciliation of a guest who never finished registering (#194):
  // admins only, birthday parties, until the start (mem_join_private_booking's
  // own cutoff).
  const reconcile =
    !cancelled &&
    booking.kind === "birthday" &&
    Date.now() < Date.parse(booking.starts_at) &&
    allowAdminActions && !!(await getAuthedAdmin());

  // Join QR for guests who arrive unregistered: confirmed, until the end.
  const joinUrl =
    !cancelled && booking.invite_token && Date.now() < Date.parse(booking.ends_at)
      ? membersUrl(`/private-bookings/join/${booking.invite_token}`)
      : null;
  const joinQr = joinUrl ? await qrDataUrl(joinUrl) : null;

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
      <div>
        <h1 className="text-2xl font-black tracking-tight text-black">
          {KIND_LABELS[booking.kind]} — {booking.host?.name || "(no name)"}
        </h1>
        <p className="mt-1 font-bold text-mid">{formatPrivateSlot(booking.starts_at, booking.ends_at)}</p>
        {cancelled && (
          <p className="mt-2 rounded-xl bg-red-soft p-3 text-sm font-bold text-red-dark">
            This booking is {booking.status === "pending_payment" ? "awaiting payment" : "cancelled"} — it is not confirmed.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div className="rounded-xl bg-card p-3 shadow-sm">
          <p className="text-mid">Registered</p>
          <p className="text-xl font-black text-black">{attendees.length} / {booking.total_places}</p>
        </div>
        {HIRE_SIZES.map((size) => (
          <div key={size} className="rounded-xl bg-card p-3 shadow-sm">
            <p className="text-mid">Hire {size}</p>
            <p className="text-xl font-black text-black">
              {booking.places.filter((p) => p.hire_size === size).length}
            </p>
          </div>
        ))}
      </div>

      {booking.note && (
        <p className="rounded-xl bg-blue-pale/40 p-3 text-sm text-black">
          <span className="font-bold">Staff note:</span> {booking.note}
        </p>
      )}

      {joinUrl && <JoinQrPanel url={joinUrl} qrDataUrl={joinQr} />}

      {notes.unavailable && <InternalNotesUnavailable />}
      <PrivateCheckinList attendees={attendees} />

      {reconcile && (
        <PartyGuestReconcilePanel
          bookingId={booking.id}
          registeredIds={booking.places.flatMap((p) => (p.participant ? [p.participant.id] : []))}
        />
      )}

      {doorAdd && (
        <PrivateDoorAddPanel
          bookingId={booking.id}
          isBirthday={booking.kind === "birthday"}
          maxMore={Math.max(0, maxPlaces - booking.paid_places)}
        />
      )}
    </main>
  );
}
