// Focused resolver semantics; deployment still requires the maintainer's real-schema dry run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(new URL('../../src/package.json', import.meta.url));
const { PGlite } = require('@electric-sql/pglite');

test('history includes check-ins only, covers courses, and combines families once', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table mem_messages (audience_type text constraint mem_messages_audience_type_check check (audience_type in ('offering')));
      create table mem_accounts(id uuid, name text);
      create table mem_participants(id uuid, name text);
      create table mem_bookings(id uuid, account_id uuid, participant_id uuid, occurrence_id uuid, course_run_id uuid, status text);
      create table mem_occurrences(id uuid, offering_id uuid, starts_at timestamptz, status text);
      create table mem_course_runs(id uuid, offering_id uuid);
      create table mem_course_attendance(booking_id uuid, session_date date);
      create table upcoming(account_id uuid, account_name text, participant_names text[]);
      create function mem_message_audience(text, uuid) returns table(account_id uuid, account_name text, participant_names text[])
        language sql as $$select * from public.upcoming$$;
    `);
    await db.exec(readFileSync(new URL('../sql/members-message-history.sql', import.meta.url), 'utf8'));
    const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    for (let n = 1; n <= 7; n++) {
      await db.query('insert into mem_accounts values ($1, $2)', [id(n), `Family ${n}`]);
      await db.query('insert into mem_participants values ($1, $2)', [id(n), n === 7 ? 'Deleted skater' : `Skater ${n}`]);
    }
    const offering = id(100);
    for (const [n, status, offeringId] of [[11, 'scheduled', offering], [12, 'cancelled', offering], [13, 'scheduled', id(101)]]) {
      await db.query("insert into mem_occurrences values ($1,$2,now()-interval '7 days',$3)", [id(n), offeringId, status]);
    }
    // Family 1 has repeat attendance; 2 has no check-in; 3 cancelled; 4 another offering.
    for (const [n, family, occurrence, status] of [[21,1,11,'attended'],[22,1,11,'attended'],[23,2,11,'confirmed'],[24,3,12,'attended'],[25,4,13,'attended'],[26,7,11,'attended']]) {
      await db.query('insert into mem_bookings values ($1,$2,$2,$3,null,$4)', [id(n),id(family),id(occurrence),status]);
    }
    await db.query('insert into mem_course_runs values ($1,$2)', [id(30),offering]);
    await db.query("insert into mem_bookings values ($1,$2,$2,null,$3,'confirmed')", [id(31),id(5),id(30)]);
    await db.query('insert into mem_course_attendance values ($1,current_date-1)', [id(31)]);
    await db.query("insert into upcoming values ($1,'Family 1',array['Skater 1']),($2,'Family 6',array['Skater 6'])",[id(1),id(6)]);
    await db.query('insert into mem_participants values ($1,$2)', [id(8),'Second skater']);
    await db.query("insert into mem_bookings values ($1,$2,$3,$4,null,'attended')",[id(28),id(1),id(8),id(11)]);
    await db.query("insert into mem_occurrences values ($1,$2,now()+interval '7 days','scheduled')", [id(14),offering]);
    await db.query("insert into mem_bookings values ($1,$2,$2,$3,null,'attended')",[id(29),id(2),id(14)]);
    const resolve = async both => (await db.query('select * from mem_message_offering_history($1,$2)', [offering,both])).rows;
    assert.deepEqual((await resolve(false)).map(r=>r.account_name), ['Family 1','Family 5']);
    const combined = await resolve(true);
    assert.deepEqual(combined.map(r=>r.account_name), ['Family 1','Family 5','Family 6']);
    assert.deepEqual(combined[0].participant_names, ['Second skater','Skater 1']);
    await db.exec('set role authenticated');
    await assert.rejects(resolve(true), /permission denied/);
  } finally { await db.close(); }
});
