import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";

let staffEmail: string | null = null;
const actor = randomUUID();
const skater = randomUUID();
const sibling = randomUUID();
const session = randomUUID();

const operations: unknown[][] = [];
let lastWrite: Record<string, unknown> | undefined;
const note = {
  id: randomUUID(), participant_id: skater, body: "Test note", important: true,
  no_photo_video: true, revision: 1, updated_at: "2026-10-04T10:00:00Z",
};
const records = [note, { ...note, id: randomUUID(), participant_id: sibling }];
mock.module("../../src/lib/admin.ts", { namedExports: {
  getAuthedCheckinStaff: async () => staffEmail ? { email: staffEmail } : null,
  isAdminEmail: (email: string) => email === "admin",
  getAuthedAdmin: async () => staffEmail === "admin" ? { id: actor } : null,
} });
mock.module("server-only", {});
mock.module("../../src/lib/supabase/service.ts", { namedExports: {
  createServiceClient: () => ({
    from: (table: string) => {
      operations.push([table]);
      const query = {
        select: () => query,
        eq: (...args: unknown[]) => { operations.push(args); return query; },
        is: (...args: unknown[]) => { operations.push(args); return query; },
        order: () => query,
        limit: async () => ({ data: records, error: null }),
      };
      return query;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      assert.equal(name, "mem_write_internal_booking_note");
      lastWrite = args;
      return { data: true, error: null };
    },
  }),
} });

const { courseNotesScope, loadInternalBookingNotes } = await import("../../src/lib/internal-booking-notes.ts");
const { saveInternalBookingNote } = await import("../../src/lib/internal-booking-note-actions.ts");

const date = "2026-10-04";
const scope = courseNotesScope(session, date);
const source = { kind: "course-run", id: session, date } as const;

test("direct reads require authorised staff or a validated coach source for this exact session and date", async () => {
  for (const coach of [undefined, { ...source, id: randomUUID() }, { ...source, date: "2026-10-11" }]) {
    assert.equal((await loadInternalBookingNotes(scope, [skater], coach)).byParticipant.size, 0);
  }
  assert.deepEqual(operations, []);

  const result = await loadInternalBookingNotes(scope, [skater], source);
  const { participant_id: _id, ...expectedNote } = note;
  assert.deepEqual(result.byParticipant.get(skater), [expectedNote]);
  assert.equal(result.byParticipant.has(sibling), false);
  assert.equal(result.canEdit, false);
  assert.deepEqual(operations, [
    ["mem_internal_booking_notes"], ["session_kind", "course-run"], ["session_id", session],
    ["session_at", scope.at], ["removed_at", null],
  ]);
});

test("door staff get read-only notes and admin writes use the authenticated actor", async () => {
  staffEmail = "door";
  const target = { scope, rosterId: randomUUID(), participantId: skater };
  const input = { target, noteId: note.id, change: { action: "create", body: "  Test text  ", important: true, noPhotoVideo: true } };
  assert.equal((await loadInternalBookingNotes(scope, [skater])).canEdit, false);
  assert.match((await saveInternalBookingNote(input)) ?? "", /only Members admins/i);
  assert.equal(lastWrite, undefined);
  staffEmail = "admin";
  assert.equal((await loadInternalBookingNotes(scope, [skater])).canEdit, true);
  assert.equal(await saveInternalBookingNote({ ...input, actor: randomUUID() }), null);
  assert.equal(lastWrite?.["p_actor"], actor);
  assert.equal(lastWrite?.["p_body"], "Test text");
  assert.equal(lastWrite?.["p_no_photo_video"], true);
});
