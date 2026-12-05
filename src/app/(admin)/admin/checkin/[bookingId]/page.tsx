// Staff check-in lookup — reached by scanning a ticket's QR code (see
// src/app/(public)/ticket/[bookingId]/page.tsx). A read-only lookup, not
// an auto-mark: a GET must never mutate attendance (bots, link previews,
// back-button reloads), and staff need the visual-confirm step anyway
// for safeguarding. Inherits the (admin) group's session + ADMIN_EMAILS
// gate — no separate kiosk auth, since this is a device logged in once
// before doors open, not a walk-up public kiosk.
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AlertTriangle, User } from "lucide-react";
import { getBookingForCheckin } from "@/lib/admin-data";
import { BOOKING_STATUS_LABELS } from "@/lib/booking-status-labels";
import { MarkAttendedButton } from "@/components/admin/MarkAttendedButton";

import { foundationSessionDates } from "@/lib/course-attendance";
import { londonToday } from "@/lib/catalogue-filters";
import { courseNotesScope, loadInternalBookingNotes, type NotesScope } from "@/lib/internal-booking-notes";
import { CourseMeetingLinks } from "@/components/admin/CourseMeetingLinks";
import { InternalBookingNotes, InternalNotesUnavailable } from "@/components/admin/InternalBookingNotes";

export const metadata: Metadata = { title: "Check in — Members Admin" };
export const dynamic = "force-dynamic";

export default async function CheckinPage({
  params,
  searchParams,
}: {
  params: Promise<{ bookingId: string }>;
  searchParams: Promise<{ date?: string }>;
}) {
  const { bookingId } = await params;
  const booking = await getBookingForCheckin(bookingId);
  if (!booking) notFound();

  const dates = booking.noteCourse ? foundationSessionDates(booking.noteCourse) : [];
  const { date } = await searchParams;
  if (booking.noteCourse && date && !dates.includes(date)) notFound();
  const meeting = date ?? dates.find((day) => day >= londonToday()) ?? dates.at(-1);
  let scope: NotesScope | undefined;
  if (booking.noteOccurrence) {
    scope = { kind: "occurrence", id: booking.noteOccurrence.id, at: booking.noteOccurrence.startsAt };
  } else if (booking.noteCourse && meeting) {
    scope = courseNotesScope(booking.noteCourse.id, meeting);
  }
  const participantId = booking.noteParticipantId;
  const internal = scope && participantId ? await loadInternalBookingNotes(scope, [participantId]) : null;

  return (
    <main className="mx-auto max-w-md px-4 py-10 sm:px-6">
      <div className="rounded-2xl bg-card p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-pale">
            <User className="h-5 w-5 text-blue" aria-hidden />
          </span>
          <div>
            <p className="text-lg font-extrabold text-black">
              {booking.participantName}
            </p>
            <p className="text-sm font-semibold text-mid">
              {booking.offeringTitle} · {booking.when}
            </p>
          </div>
        </div>

        {booking.medicalNotes && (
          <p className="mt-4 flex items-start gap-1.5 rounded-lg bg-red-soft px-3 py-2.5 text-sm font-semibold text-red-dark">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 flex-shrink-0"
              aria-hidden
            />
            {booking.medicalNotes}
          </p>
        )}

        <p className="mt-4 text-sm font-bold text-mid">
          Status: {BOOKING_STATUS_LABELS[booking.status]}
        </p>

        {scope && participantId && internal && (
          <div className="mt-4 space-y-2">
            {booking.noteCourse && meeting && <CourseMeetingLinks dates={dates} selected={meeting} />}
            {internal.unavailable && <InternalNotesUnavailable />}
            <InternalBookingNotes
              key={scope.at}
              notes={internal.byParticipant.get(participantId) ?? []}
              target={internal.canEdit ? { scope, rosterId: booking.id, participantId } : undefined}
            />
          </div>
        )}

        <div className="mt-5 border-t border-line pt-5">
          {!booking.waiverSigned ? (
            <p className="text-sm font-bold text-red-dark">No signed waiver — do not let them take part.</p>
          ) : booking.isCourseRun ? (
            <p className="text-sm font-semibold text-muted">
              This is a multi-week course booking — open its register to check
              in for an individual session.
              {booking.courseRunId && (
                <Link
                  href={`/admin/registers/run/${booking.courseRunId}`}
                  className="ml-1 font-bold text-blue underline"
                >
                  Open course register
                </Link>
              )}
            </p>
          ) : booking.status === "confirmed" ||
            booking.status === "attended" ? (
            <MarkAttendedButton
              bookingId={booking.id}
              alreadyAttended={booking.status === "attended"}
            />
          ) : (
            <p className="text-sm font-semibold text-muted">
              This booking isn&apos;t confirmed (
              {BOOKING_STATUS_LABELS[booking.status].toLowerCase()}) — nothing
              to check in.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
