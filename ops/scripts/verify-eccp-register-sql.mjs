import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../src/package.json", import.meta.url));
const { PGlite } = require("@electric-sql/pglite");
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const migration = readFileSync(new URL("../sql/members-eccp-register-access.sql", import.meta.url), "utf8");

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table mem_offerings(id uuid primary key, enrolment_scope text);
    create table mem_occurrences(id uuid primary key, status text);
    create table mem_course_runs(id uuid primary key, offering_id uuid, starts_on date, ends_on date);
    create table mem_bookings(id uuid primary key, status text, occurrence_id uuid, course_run_id uuid);
    create table mem_course_attendance(booking_id uuid, session_date date, checked_in_at timestamptz default now(), checked_in_by uuid not null, primary key(booking_id,session_date));
    create table mem_private_bookings(id uuid primary key, status text, kind text);
    create table mem_private_booking_places(id uuid primary key, private_booking_id uuid, checked_in_at timestamptz, checked_in_by_user_id uuid);
    create table mem_private_booking_topups(id uuid primary key, created_by_user_id uuid, source text,
      constraint mem_private_topup_door_has_actor check (source='online' or created_by_user_id is not null));
    create function mem_hold_private_topup(uuid,uuid,integer,jsonb,text,uuid,integer) returns mem_private_booking_topups
    language plpgsql set search_path to public as $$ declare r mem_private_booking_topups; begin
      if $3>80 then raise exception 'capacity'; end if;
      insert into mem_private_booking_topups(id,created_by_user_id,source) values('${id(80)}',$6,$5) returning * into r; return r;
    end $$;
    create function mem_hold_bookings(
      p_account_id uuid, p_participant_ids uuid[], p_occurrence_id uuid,
      p_course_run_id uuid, p_expiry_minutes integer, p_walk_in boolean
    ) returns setof mem_bookings language plpgsql as $$ begin
      if not p_walk_in or p_course_run_id is not null then raise exception 'wrong booking flow'; end if;
      if cardinality(p_participant_ids) > 2 then raise exception 'mem_capacity_exceeded'; end if;
      return query insert into mem_bookings
        select participant, 'pending_payment', p_occurrence_id, null::uuid
        from unnest(p_participant_ids) as participant returning *;
    end $$;
    insert into mem_offerings values('${id(1)}','per_run');
    insert into mem_occurrences values('${id(2)}','scheduled'),('${id(3)}','scheduled');
    insert into mem_bookings values('${id(4)}','confirmed','${id(2)}',null),('${id(5)}','confirmed','${id(3)}',null);
    insert into mem_course_runs values('${id(6)}','${id(1)}','2026-01-07','2026-01-28');
    insert into mem_bookings values('${id(7)}','confirmed',null,'${id(6)}');
    insert into mem_private_bookings values('${id(8)}','confirmed','birthday'),('${id(9)}','cancelled','birthday');
    insert into mem_private_booking_places values('${id(10)}','${id(8)}',null,null);
  `);
  await db.exec(migration);
  return db;
}
const scalar = async (db, sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
const record = (db, kind, source, target, checked = true, date = null) => scalar(db, "select mem_eccp_record_checkin($1,$2,$3,$4,$5,$6,$7)", [kind, id(source), date, id(target), id(90), id(91), checked]);

test("occurrence check-in reuses the paid row, is idempotent and cannot change another session", async () => {
  const db = await fixture();
  try {
    assert.equal(await record(db, "occurrence", 2, 5), false);
    assert.equal(await scalar(db, "select status from mem_bookings where id=$1", [id(5)]), "confirmed");
    assert.equal(await record(db, "occurrence", 2, 4), true);
    assert.equal(await record(db, "occurrence", 2, 4), false);
    assert.equal(await scalar(db, "select count(*)::int from mem_eccp_register_audit"), 1);
    await db.exec(`update mem_occurrences set status='cancelled_by_empowr' where id='${id(2)}'`);
    await assert.rejects(record(db, "occurrence", 2, 4), /source_unavailable/);
  } finally { await db.close(); }
});
test("weekly course attendance keeps coach identity separate and records only the selected valid date", async () => {
  const db = await fixture();
  try {
    await assert.rejects(record(db, "course-run", 6, 7, true, "2026-01-08"), /course_checkin_invalid/);
    assert.equal(await record(db, "course-run", 6, 7, true, "2026-01-07"), true);
    assert.equal(await record(db, "course-run", 6, 7, true, "2026-01-07"), false);
    const row = (await db.query("select checked_in_by,checked_in_by_coach_id from mem_course_attendance")).rows[0];
    assert.deepEqual(row, { checked_in_by: null, checked_in_by_coach_id: id(90) });
    assert.equal(await scalar(db, "select status from mem_bookings where id=$1", [id(7)]), "confirmed");
  } finally { await db.close(); }
});
test("private check-in and undo are source-scoped, audited and never impersonate a Members user", async () => {
  const db = await fixture();
  try {
    await assert.rejects(record(db, "private-booking", 9, 10), /source_unavailable/);
    assert.ok(await record(db, "private-booking", 8, 10));
    assert.equal(await scalar(db, "select checked_in_by_user_id from mem_private_booking_places"), null);
    assert.equal(await record(db, "private-booking", 8, 10, false), null);
    assert.equal(await scalar(db, "select count(*)::int from mem_eccp_register_audit"), 2);
  } finally { await db.close(); }
});
test("door addition delegates to the existing hold function and atomically attributes its coach", async () => {
  const db = await fixture();
  try {
    await db.query("select mem_eccp_hold_private_topup($1,$2,1,'[]','door',$3,$4,30)", [id(8), id(20), id(90), id(91)]);
    const row = (await db.query("select created_by_user_id,created_by_coach_id from mem_private_booking_topups")).rows[0];
    assert.deepEqual(row, { created_by_user_id: null, created_by_coach_id: id(90) });
    await assert.rejects(db.query("select mem_eccp_hold_private_topup($1,$2,81,'[]','door',$3,$4,30)", [id(8), id(20), id(90), id(91)]), /capacity/);
    assert.equal(await scalar(db, "select count(*)::int from mem_eccp_register_audit"), 1);
    await db.exec("set role authenticated");
    await assert.rejects(record(db, "occurrence", 2, 4), /permission denied/);
  } finally { await db.close(); }
});

test("coach walk-in uses the existing door hold and attributes each held booking atomically", async () => {
  const db = await fixture();
  try {
    const hold = (participants, coach = id(90)) => db.query(
      "select id from mem_eccp_hold_walk_in($1,$2,$3,30,$4,$5)",
      [id(20), participants.map(id), id(2), coach, id(91)],
    );
    await assert.rejects(hold([21], null), /eccp_invalid_actor_or_source/);
    await assert.rejects(hold([21, 22, 23]), /mem_capacity_exceeded/);
    assert.equal(await scalar(db, "select count(*)::int from mem_eccp_register_audit"), 0);
    await db.exec("alter table mem_eccp_register_audit add constraint reject_walk_in check (operation <> 'walk_in')");
    await assert.rejects(hold([21, 22]), /check constraint/);
    assert.equal(await scalar(db, "select count(*)::int from mem_bookings where status='pending_payment'"), 0);
    await db.exec("alter table mem_eccp_register_audit drop constraint reject_walk_in");
    assert.deepEqual((await hold([21, 22])).rows, [{ id: id(21) }, { id: id(22) }]);
    assert.deepEqual((await db.query(
      "select coach_id,grant_id,source_key,target_id,operation from mem_eccp_register_audit order by target_id",
    )).rows, [21, 22].map(target => ({
      coach_id: id(90),
      grant_id: id(91),
      source_key: "occurrence:" + id(2),
      target_id: id(target),
      operation: "walk_in",
    })));
    await db.exec("set role authenticated");
    await assert.rejects(hold([23]), /permission denied/);
  } finally { await db.close(); }
});
