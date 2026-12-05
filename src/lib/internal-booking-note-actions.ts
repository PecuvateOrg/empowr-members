"use server";

import { z } from "zod";
import { getAuthedAdmin } from "@/lib/admin";
import { createServiceClient } from "@/lib/supabase/service";

const fields = z.object({
  body: z.string().trim().min(1).max(2000),
  important: z.boolean(),
  noPhotoVideo: z.boolean(),
});

const inputSchema = z.object({
  target: z.object({
    scope: z.object({
      kind: z.enum(["occurrence", "course-run", "private-booking"]),
      id: z.uuid(),
      at: z.iso.datetime({ offset: true }),
    }),
    rosterId: z.uuid(),
    participantId: z.uuid(),
  }),
  noteId: z.uuid(),
  change: z.discriminatedUnion("action", [
    fields.extend({ action: z.literal("create") }),
    fields.extend({ action: z.literal("edit"), revision: z.int().min(1).max(2147483647) }),
    z.object({ action: z.literal("remove"), revision: z.int().min(1).max(2147483647) }),
  ]),
});

export async function saveInternalBookingNote(input: unknown): Promise<string | null> {
  const admin = await getAuthedAdmin();
  if (!admin) return "Only Members admins can change internal notes.";
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return "Enter a note of up to 2,000 characters and try again.";

  const { target, noteId, change } = parsed.data;
  const { data, error } = await createServiceClient().rpc("mem_write_internal_booking_note", {
    p_actor: admin.id,
    p_roster_id: target.rosterId,
    p_participant: target.participantId,
    p_kind: target.scope.kind,
    p_session: target.scope.id,
    p_session_at: target.scope.at,
    p_note: noteId,
    p_revision: change.action === "create" ? null : change.revision,
    p_action: change.action,
    p_body: change.action === "remove" ? null : change.body,
    p_important: change.action === "remove" ? null : change.important,
    p_no_photo_video: change.action === "remove" ? null : change.noPhotoVideo,
  });
  if (error) {
    console.error("Internal booking note write failed", error.code);
    return "Could not save the change. Try again.";
  }
  return data ? null : "The note or booking changed. Refresh the page and try again.";
}
