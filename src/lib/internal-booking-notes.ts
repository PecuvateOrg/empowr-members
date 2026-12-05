import "server-only";
import { getAuthedCheckinStaff, isAdminEmail } from "@/lib/admin";
import { createServiceClient } from "@/lib/supabase/service";

export type NotesScope = {
  kind: "occurrence" | "course-run" | "private-booking";
  id: string;
  at: string;
};

export type CoachNotesSource =
  | { kind: "occurrence" | "private-booking"; id: string }
  | { kind: "course-run"; id: string; date: string };

export type NoteTarget = {
  scope: NotesScope;
  rosterId: string;
  participantId: string;
};

export type InternalBookingNote = {
  id: string;
  body: string;
  important: boolean;
  no_photo_video: boolean;
  revision: number;
  updated_at: string;
};

export function courseNotesScope(id: string, date: string): NotesScope {
  return { kind: "course-run", id, at: `${date}T00:00:00Z` };
}

/** Pass coachSource only from the server after validating an active ECCP grant. */
export async function loadInternalBookingNotes(
  scope: NotesScope,
  participantIds: (string | null | undefined)[],
  coachSource?: CoachNotesSource,
) {
  const byParticipant = new Map<string, InternalBookingNote[]>();
  const empty = { byParticipant, canEdit: false, unavailable: false };
  const ids = new Set(participantIds.filter(Boolean));
  if (ids.size === 0) return empty;

  let canEdit = false;
  if (coachSource) {
    if (
      coachSource.kind !== scope.kind || coachSource.id !== scope.id ||
      (coachSource.kind === "course-run" && courseNotesScope(coachSource.id, coachSource.date).at !== scope.at)
    ) return empty;
  } else {
    const staff = await getAuthedCheckinStaff();
    if (!staff) return empty;
    canEdit = isAdminEmail(staff.email);
  }

  const service = createServiceClient();
  const pageSize = 500;
  let afterId: string | undefined;
  for (;;) {
    let query = service.from("mem_internal_booking_notes")
      .select("id, participant_id, body, important, no_photo_video, revision, updated_at")
      .eq("session_kind", scope.kind)
      .eq("session_id", scope.id)
      .eq("session_at", scope.at)
      .is("removed_at", null)
      .order("id")
      .limit(pageSize);
    if (afterId) query = query.gt("id", afterId);
    const { data, error } = await query;
    if (error) {
      console.error("Internal booking notes read failed", error.code);
      byParticipant.clear();
      return { ...empty, unavailable: true };
    }
    for (const { participant_id, ...note } of data) {
      if (!ids.has(participant_id)) continue;
      const notes = byParticipant.get(participant_id) ?? [];
      notes.push(note);
      byParticipant.set(participant_id, notes);
    }
    if (data.length < pageSize) break;
    afterId = data.at(-1)?.id;
  }
  return { ...empty, canEdit };
}
