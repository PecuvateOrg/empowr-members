import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../src/package.json', import.meta.url));
const { PGlite } = require('@electric-sql/pglite');
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('subscriber gifts: real PostgreSQL pricing, stale quotes, ownership and confirmation', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table mem_accounts(id uuid primary key);
      create table mem_offerings(id uuid primary key,type text);
      create table mem_occurrences(id uuid primary key,offering_id uuid);
      create table mem_memberships(account_id uuid,participant_id uuid,status text);
      create table mem_bookings(id uuid primary key,account_id uuid,participant_id uuid,occurrence_id uuid,
        status text,expires_at timestamptz,stripe_checkout_session_id text,
        credit_applied_pence integer default 0,discount_code_id uuid,price_paid_pence integer,early_bird boolean default false);
    `);
    await db.exec(readFileSync(new URL('../sql/subscriber-event-gifts.sql', import.meta.url), 'utf8'));
    await db.exec(readFileSync(new URL('../sql/subscriber-event-gifts-early-bird.sql', import.meta.url), 'utf8'));
    await db.exec(readFileSync(new URL('../sql/subscriber-event-gifts-expired-holds.sql', import.meta.url), 'utf8'));
    await db.query('insert into mem_accounts values ($1),($2)', [uuid(1),uuid(2)]);
    await db.query("insert into mem_offerings values ($1,'event'),($2,'lesson')", [uuid(3),uuid(4)]);
    await db.query('insert into mem_occurrences values ($1,$2,true),($3,$2,false),($4,$5,true)', [uuid(5),uuid(3),uuid(6),uuid(7),uuid(4)]);
    await db.query("insert into mem_memberships values ($1,$2,'active'),($1,$3,'past_due'),($4,$5,'active')", [uuid(1),uuid(10),uuid(11),uuid(2),uuid(12)]);
    const add = async (id, participant, occurrence=5) => db.query(`insert into mem_bookings(id,account_id,participant_id,occurrence_id,status,expires_at,price_paid_pence)
      values ($1,$2,$3,$4,'pending_payment',now()+interval '30 minutes',1500)`, [uuid(id),uuid(1),uuid(participant),uuid(occurrence)]);
    for (const [id,p,o] of [[20,10,5],[21,11,5],[22,12,5],[23,13,5],[24,10,6],[25,10,7]]) await add(id,p,o);
    const ids = [20,21,22,23,24,25].map(uuid);
    const apply = expected => db.query('select * from mem_apply_subscriber_gifts($1,$2::uuid[],$3::uuid[])',[uuid(1),ids,expected.map(uuid)]);
    await assert.rejects(apply([]), /mem_gift_changed/);
    assert.equal((await db.query('select sum(price_paid_pence)::int total from mem_bookings')).rows[0].total, 9000, 'stale quote rolls back every price');
    await assert.rejects(db.query('select * from mem_apply_subscriber_gifts($1,$2::uuid[],$3::uuid[])',[uuid(2),ids,[uuid(20)]]), /mem_gift_hold_invalid/);
    await db.query('update mem_bookings set early_bird=true where id=$1',[uuid(20)]);
    await assert.rejects(apply([20]), /mem_gift_early_bird/, 'early-bird stock is never silently re-priced');
    await db.query('update mem_bookings set early_bird=false where id=$1',[uuid(20)]);
    await db.query(`insert into mem_bookings(id,account_id,participant_id,occurrence_id,status,price_paid_pence,subscriber_gift)
      values ($1,$2,$3,$4,'confirmed',0,true)`,[uuid(30),uuid(1),uuid(10),uuid(5)]);
    await assert.rejects(apply([20]), /mem_gift_changed/, 'one free place per skater per date');
    await db.query("update mem_bookings set status='pending_payment',expires_at=now()-interval '1 minute' where id=$1",[uuid(30)]);
    await assert.rejects(apply([]), /mem_gift_changed/, 'an expired hold does not use up the free place');
    await db.query('delete from mem_bookings where id=$1',[uuid(30)]);
    const result = (await apply([20])).rows;
    assert.equal(result.find(b=>b.id===uuid(20)).price_paid_pence,0);
    assert.equal(result.filter(b=>b.subscriber_gift).length,1,'past-due, relatives, other accounts, ordinary dates and lessons stay paid');
    assert.equal(result.filter(b=>!b.subscriber_gift).every(b=>b.price_paid_pence===1500),true);
    const token = 'memgift_10000000-0000-4000-8000-000000000000';
    await assert.rejects(db.query('select mem_confirm_subscriber_gifts($1,$2::uuid[],$3)',[uuid(1),ids,token]),/mem_gift_hold_invalid/);
    await db.query('select mem_confirm_subscriber_gifts($1,$2::uuid[],$3)',[uuid(1),[uuid(20)],token]);
    const confirmed=(await db.query('select status,expires_at,stripe_checkout_session_id from mem_bookings where id=$1',[uuid(20)])).rows[0];
    assert.deepEqual(confirmed,{status:'confirmed',expires_at:null,stripe_checkout_session_id:token});
    await assert.rejects(db.query('select mem_confirm_subscriber_gifts($1,$2::uuid[],$3)',[uuid(1),[uuid(20)],token]),/mem_gift_hold_invalid/);
    const privileges=await db.query("select has_function_privilege('authenticated','mem_apply_subscriber_gifts(uuid,uuid[],uuid[])','execute') allowed");
    assert.equal(privileges.rows[0].allowed,false,'clients cannot give themselves free tickets');
  } finally { await db.close(); }
});
