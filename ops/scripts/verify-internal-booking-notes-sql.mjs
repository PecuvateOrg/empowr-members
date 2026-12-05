import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { PGlite } from "../../src/node_modules/@electric-sql/pglite/dist/index.js";

const db = new PGlite();
const actor = randomUUID();
const otherActor = randomUUID();
const skater = randomUUID();
const sibling = randomUUID();
const occurrence = randomUUID();
const nextOccurrence = randomUUID();
const run = randomUUID();
const party = randomUUID();
const ticket = randomUUID();
const otherTicket = randomUUID();
const courseTicket = randomUUID();
const partyPlace = randomUUID();
const start = "2026-10-04T13:00:00Z";
const nextStart = "2026-10-11T13:00:00Z";
const firstMeeting = "2026-10-04T00:00:00Z";
const secondMeeting = "2026-10-11T00:00:00Z";

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create table mem_participants (id uuid primary key, name text not null);
    create table mem_occurrences (id uuid primary key, starts_at timestamptz not null);
    create table mem_course_runs (id uuid primary key, starts_on date, ends_on date);
    create table mem_private_bookings (id uuid primary key, kind text, starts_at timestamptz);
    create table mem_private_booking_places (id uuid primary key, private_booking_id uuid, participant_id uuid);
    create table mem_bookings (id uuid primary key, participant_id uuid, occurrence_id uuid, course_run_id uuid);
    create table mem_booking_attendee_replacements (id uuid primary key, booking_id uuid, participant_id uuid, reversed_at timestamptz);
  `);
  await db.exec(await readFile(new URL("../sql/members-internal-booking-notes.sql", import.meta.url), "utf8"));
  await db.query("insert into auth.users values ($1), ($2)", [actor, otherActor]);
  await db.query("insert into mem_participants values ($1, 'Test skater A'), ($2, 'Test skater B')", [skater, sibling]);
  await db.query("insert into mem_occurrences values ($1, $2), ($3, $4)", [occurrence, start, nextOccurrence, nextStart]);
  await db.query("insert into mem_course_runs values ($1, '2026-10-04', '2026-10-18')", [run]);
  await db.query("insert into mem_bookings values ($1, $2, $3, null), ($4, $5, $3, null), ($6, $2, null, $7)", [
    ticket, skater, occurrence, otherTicket, sibling, courseTicket, run,
  ]);
  await db.query("insert into mem_private_bookings values ($1, 'birthday', $2)", [party, start]);
  await db.query("insert into mem_private_booking_places values ($1, $2, $3)", [partyPlace, party, skater]);
});

after(() => db.close());

const sql = "select mem_write_internal_booking_note($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as ok";
const writeArgs = ({
  who = actor, roster = ticket, participant = skater, kind = "occurrence", session = occurrence,
  at = start, id = randomUUID(), revision = null, action = "create",
  body = "Synthetic safeguarding note", important = false, restriction = false,
} = {}) => [who, roster, participant, kind, session, at, id, revision, action, body, important, restriction];
const write = async (opts) => (await db.query(sql, writeArgs(opts))).rows[0].ok;

test("only the service role can read or call the notes RPC, and it cannot write tables directly", async () => {
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    try {
      await assert.rejects(db.query("select * from mem_internal_booking_notes"), { code: "42501" });
      await assert.rejects(db.query("select * from mem_internal_booking_note_audit"), { code: "42501" });
      await assert.rejects(db.query(sql, writeArgs()), { code: "42501" });
    } finally {
      await db.exec("reset role");
    }
  }
  await db.exec("set role service_role");
  try {
    assert.equal(await write(), true);
    await assert.rejects(db.query("delete from mem_internal_booking_notes"), { code: "42501" });
  } finally {
    await db.exec("reset role");
  }
});

test("notes persist for one skater and one occurrence, including edit, replay, removal and audit", async () => {
  const id = randomUUID();
  assert.equal(await write({ id, important: true }), true);
  assert.equal(await write({ id, important: true }), true);
  assert.equal(await write({ roster: otherTicket, participant: sibling }), true);
  assert.equal(await write({ roster: ticket, participant: sibling }), false);
  assert.equal(await write({ id, action: "edit", revision: 1, roster: otherTicket, participant: sibling }), false);
  assert.equal(await write({ id, who: otherActor, revision: 1, action: "edit", restriction: true }), true);
  assert.equal(await write({ id, revision: 1, action: "remove" }), false);
  const saved = (await db.query("select * from mem_internal_booking_notes where id = $1", [id])).rows[0];
  assert.equal(saved.participant_id, skater);
  assert.equal(saved.session_id, occurrence);
  assert.equal(saved.no_photo_video, true);
  assert.equal(saved.created_by, actor);
  assert.equal(saved.updated_by, otherActor);
  assert.ok(saved.created_at && saved.updated_at >= saved.created_at);
  assert.equal(await write({ id, who: otherActor, revision: 2, action: "remove" }), true);
  const removed = (await db.query("select body, removed_at from mem_internal_booking_notes where id = $1", [id])).rows[0];
  assert.equal(removed.body, null);
  assert.ok(removed.removed_at);
  const audit = (await db.query("select action, actor_id from mem_internal_booking_note_audit where note_id = $1 order by revision", [id])).rows;
  assert.deepEqual(audit, [
    { action: "create", actor_id: actor }, { action: "edit", actor_id: otherActor }, { action: "remove", actor_id: otherActor },
  ]);
});

test("weekly course notes require an actual meeting date and edits cannot reach across dates", async () => {
  const id = randomUUID();
  const course = { roster: courseTicket, kind: "course-run", session: run };
  assert.equal(await write({ ...course, id, at: firstMeeting }), true);
  assert.equal(await write({ ...course, id, at: secondMeeting, action: "edit", revision: 1 }), false);
  assert.equal(await write({ ...course, at: secondMeeting }), true);
  assert.equal(await write({ ...course, at: "2026-10-05T00:00:00Z" }), false);
  assert.equal(await write({ ...course, at: "2026-10-25T00:00:00Z" }), false);
});

test("an attendee replacement, an occurrence transfer and a private reschedule invalidate stale targets", async () => {
  await db.query("insert into mem_booking_attendee_replacements values ($1, $2, $3, null)", [randomUUID(), ticket, sibling]);
  assert.equal(await write(), false);
  assert.equal(await write({ participant: sibling }), true);
  await db.exec("delete from mem_booking_attendee_replacements");
  await db.query("update mem_bookings set occurrence_id = $1 where id = $2", [nextOccurrence, ticket]);
  assert.equal(await write(), false);
  assert.equal(await write({ session: nextOccurrence, at: nextStart }), true);

  const privateSlot = { roster: partyPlace, kind: "private-booking", session: party };
  assert.equal(await write({ ...privateSlot, participant: sibling }), false);
  assert.equal(await write(privateSlot), true);
  await db.query("update mem_private_bookings set starts_at = $1 where id = $2", [nextStart, party]);
  assert.equal(await write(privateSlot), false);
  assert.equal(await write({ ...privateSlot, at: nextStart }), true);
});

test("account erasure removes note content even when the booking retains an anonymised skater", async () => {
  await db.query("update mem_participants set name = 'Deleted skater' where id = $1", [skater]);
  const { rows } = await db.query("select 1 from mem_internal_booking_notes where participant_id = $1", [skater]);
  assert.deepEqual(rows, []);
  assert.equal(await write({ session: nextOccurrence, at: nextStart }), false);
});
