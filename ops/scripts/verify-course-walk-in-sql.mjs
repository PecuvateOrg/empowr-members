// Course door walk-ins: the real ops/sql file against real PostgreSQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../src/package.json', import.meta.url));
const { PGlite } = require('@electric-sql/pglite');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ACC, COURSE, NO_DOOR, SESSION] = [1, 2, 3, 4].map(id);
const [RUN, RUN_NO_DOOR, RUN_FULL, RUN_OVER, OCC] = [10, 11, 12, 13, 14].map(id);
const people = [20, 21, 22].map(id);

test('a course walk-in buys the block at the door price and nothing else changes', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role service_role;
      create type mem_booking_source as enum ('online','walk_in','member');
      create table mem_venues(id uuid primary key, default_capacity int);
      create table mem_offerings(id uuid primary key, price_pence int, walk_in_price_pence int,
        early_bird_price_pence int, active boolean default true, enrolment_scope text, venue_id uuid);
      create table mem_occurrences(id uuid primary key, offering_id uuid, capacity int, venue_id uuid,
        early_bird_capacity int, status text default 'scheduled', starts_at timestamptz, ends_at timestamptz);
      create table mem_course_runs(id uuid primary key, offering_id uuid, capacity int, price_pence int, ends_on date);
      create table mem_participants(id uuid primary key, account_id uuid);
      create table mem_bookings(id uuid primary key default gen_random_uuid(), account_id uuid, participant_id uuid,
        occurrence_id uuid, course_run_id uuid, price_paid_pence int, expires_at timestamptz, cancelled_at timestamptz,
        source mem_booking_source, early_bird boolean default false, status text default 'pending_payment');
      create unique index on mem_bookings(participant_id, course_run_id) where status in ('pending_payment','confirmed');
      create function mem_hold_bookings(uuid,uuid[],uuid default null,uuid default null,integer default 30,boolean default false,boolean default false)
        returns setof mem_bookings language sql as 'select * from mem_bookings where false';
      revoke all on function mem_hold_bookings from public;
      grant execute on function mem_hold_bookings to service_role;
      insert into mem_offerings(id,price_pence,walk_in_price_pence,enrolment_scope) values
        ('${COURSE}',5500,6000,'per_run'),('${NO_DOOR}',5500,null,'per_run'),('${SESSION}',1000,1300,'per_occurrence');
      insert into mem_course_runs values
        ('${RUN}','${COURSE}',16,5500,current_date),('${RUN_NO_DOOR}','${NO_DOOR}',16,5500,current_date),
        ('${RUN_FULL}','${COURSE}',1,5500,current_date),('${RUN_OVER}','${COURSE}',16,5500,current_date - 1);
      insert into mem_occurrences(id,offering_id,starts_at,ends_at) values
        ('${OCC}','${SESSION}',now() - interval '1 hour',now() + interval '1 hour');
      insert into mem_participants values ${people.map(p => `('${p}','${ACC}')`).join(',')};`);
    await db.exec(readFileSync(new URL('../sql/course-door-walk-in.sql', import.meta.url), 'utf8'));

    const hold = async (person, { occ = null, run = null, door = true, early = false }) =>
      (await db.query('select * from mem_hold_bookings($1,$2::uuid[],$3,$4,30,$5,$6)',
        [ACC, [person], occ, run, door, early])).rows[0];

    const door = await hold(people[0], { run: RUN });
    assert.deepEqual([door.price_paid_pence, door.source, door.course_run_id, door.occurrence_id, door.status],
      [6000, 'walk_in', RUN, null, 'pending_payment']);
    const online = await hold(people[1], { run: RUN, door: false });
    assert.deepEqual([online.price_paid_pence, online.source], [5500, 'online']);

    await assert.rejects(hold(people[0], { run: RUN }), /mem_duplicate_booking/);
    await assert.rejects(hold(people[0], { run: RUN_NO_DOOR }), /mem_no_walk_in_price/);
    assert.equal((await hold(people[0], { run: RUN_NO_DOOR, door: false })).price_paid_pence, 5500);
    await assert.rejects(hold(people[0], { run: RUN_OVER }), /mem_not_bookable/);
    await assert.rejects(hold(people[2], { run: RUN, early: true }), /mem_early_bird_not_at_door/);

    await hold(people[0], { run: RUN_FULL });
    await assert.rejects(hold(people[1], { run: RUN_FULL }), /mem_capacity_exceeded/);
    await db.query("update mem_bookings set expires_at = now() - interval '1 minute' where course_run_id = $1", [RUN_FULL]);
    assert.equal((await hold(people[1], { run: RUN_FULL })).price_paid_pence, 6000, 'an unpaid hold frees its place');

    const session = await hold(people[2], { occ: OCC });
    assert.deepEqual([session.price_paid_pence, session.source], [1300, 'walk_in'], 'session walk-ins are unchanged');

    const { rows } = await db.query(`select count(*)::int n, bool_and(has_function_privilege('service_role', oid, 'execute')) service,
      bool_or(proacl::text ~ '[{,]=X') public from pg_proc where proname = 'mem_hold_bookings'`);
    assert.deepEqual(rows[0], { n: 1, service: true, public: false }, 'replaced in place: no overload, grants kept');
  } finally { await db.close(); }
});
