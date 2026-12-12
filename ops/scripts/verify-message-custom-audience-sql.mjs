// Proves ops/sql/members-message-custom-audience.sql against the real schema of record: each filter of
// mem_message_custom_audience narrows who is told, and the API roles cannot run it.
import { test as nodeTest, before, after } from "node:test";
import assert from "node:assert/strict";
import { loadSchema, LEDGER_AVAILABLE } from "./pglite-schema.mjs";

if (!LEDGER_AVAILABLE && !process.env.CI) {
  throw new Error("schema ledger not found (set EMPOWR_LEDGER_DIR or run from the main checkout) - this suite must run locally");
}
const SKIP = LEDGER_AVAILABLE ? false : "schema ledger is in the private workspace repo; enforced locally by the pre-push hook";
const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const INPUTS = ["../sql/members-message-custom-audience.sql"];

let db, hall, park, jam, camp, occPast, occSoon, occPark, occLater;
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const scalar = async (sql, args = []) => Object.values(await one(sql, args))[0];

async function member(name) {
  const user = await scalar("insert into auth.users(id, email) values (gen_random_uuid(), 'tech@pecuvate.com') returning id");
  const account = await scalar("select id from mem_accounts where user_id=$1", [user]);
  await db.query("update mem_accounts set name=$2 where id=$1", [account, name]);
  return account;
}
const skater = (account, name, ec = "Parent") =>
  scalar(
    "insert into mem_participants(account_id, name, dob, emergency_contact_relationship) values ($1, $2, '2014-06-15', $3) returning id",
    [account, name, ec]
  );
const book = (account, participant, occurrence, status = "confirmed") =>
  scalar(
    `insert into mem_bookings(account_id, participant_id, occurrence_id, status, price_paid_pence)
     values ($1, $2, $3, $4, 1000) returning id`,
    [account, participant, occurrence, status]
  );
const reach = (filters) =>
  db.query("select * from mem_message_custom_audience($1::jsonb)", [JSON.stringify(filters)]).then((r) => r.rows);
const ids = async (filters) => new Set((await reach(filters)).map((r) => r.account_id));

let alice, bob, carol, dan;

before(async () => {
  if (SKIP) return;
  db = await loadSchema({ inputs: INPUTS });
  hall = await scalar("insert into mem_venues(name, default_capacity) values ('Hall', 50) returning id");
  park = await scalar("insert into mem_venues(name, default_capacity) values ('Park', 50) returning id");
  const offering = (slug, title, venue) =>
    scalar(
      `insert into mem_offerings(slug, title, type, price_pence, venue_id) values ($1, $2, 'drop_in', 1000, $3) returning id`,
      [slug, title, venue]
    );
  jam = await offering("jam", "Skate Jam", hall);
  camp = await offering("camp", "Camp", hall);
  const mk = (offeringId, offset, venue = null) =>
    scalar(
      `insert into mem_occurrences(offering_id, starts_at, ends_at, venue_id)
       values ($1, now() + $2::interval, now() + $2::interval + interval '1 hour', $3) returning id`,
      [offeringId, offset, venue]
    );
  occPast = await mk(jam, "-10 days");
  occSoon = await mk(jam, "3 days");
  occPark = await mk(jam, "4 days", park);
  occLater = await mk(camp, "20 days");

  alice = await member("Alice");
  await book(alice, await skater(alice, "A1"), occPast, "attended");
  bob = await member("Bob");
  await book(bob, await skater(bob, "B1", null), occSoon);
  carol = await member("Carol");
  await book(carol, await skater(carol, "C1"), occPark);
  await book(carol, await skater(carol, "C2"), occLater, "cancelled");
  dan = await member("Dan");
  const d1 = await skater(dan, "D1");
  await book(dan, d1, occPast, "attended");
  await book(dan, d1, occLater);
});
after(() => db?.close());

test("no filters: every family with a confirmed or attended booking, never one with only a cancelled one", async () => {
  const s = await ids({});
  for (const a of [alice, bob, carol, dan]) assert.ok(s.has(a));
  const rows = await reach({});
  assert.deepEqual(rows.find((r) => r.account_id === carol).participant_names, ["C1"], "cancelled booking's skater not named");
});

test("past sessions reachable: a date range in the past finds past attendees", async () => {
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const s = await ids({ from: day(-11), to: day(-9) });
  assert.deepEqual(s, new Set([alice, dan]));
});

test("offering and venue filters", async () => {
  assert.deepEqual(await ids({ offering_ids: [camp] }), new Set([dan]));
  assert.deepEqual(await ids({ venue_ids: [park] }), new Set([carol]), "session venue overrides the offering venue");
  assert.ok(!(await ids({ venue_ids: [hall] })).has(carol));
});

test("statuses: cancelled bookings only when asked for", async () => {
  assert.deepEqual(await ids({ offering_ids: [camp], statuses: ["cancelled"] }), new Set([carol]));
  await assert.rejects(reach({ statuses: [] }), /at least one booking status/);
});

test("lapsed: attended in the past, nothing booked since", async () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(await ids({ statuses: ["attended"], not_booked_since: today }), new Set([alice]));
});

test("emergency contact missing narrows to the skaters without one", async () => {
  assert.deepEqual(await ids({ emergency_contact_missing: true }), new Set([bob]));
});

test("membership and credit filters", async () => {
  const plan = await scalar("insert into mem_membership_plans(name, price_pence) values ('Member', 1000) returning id");
  await db.query("insert into mem_memberships(account_id, plan_id, status) values ($1, $2, 'active')", [bob, plan]);
  assert.ok((await ids({ membership: "active" })).has(bob));
  assert.ok(!(await ids({ membership: "none" })).has(bob));
  await db.query("insert into mem_credits(account_id, amount_pence) values ($1, 500)", [alice]);
  await db.query("insert into mem_credits(account_id, amount_pence, expires_at) values ($1, 500, now() - interval '1 day')", [dan]);
  assert.deepEqual(await ids({ has_credit: true }), new Set([alice]), "expired credit does not count");
  await assert.rejects(reach({ membership: "gold" }), /unknown membership/);
});

test("exclude families who already received a message", async () => {
  const msg = await scalar(
    `insert into mem_messages(sender_user_id, sender_role, sender_name, audience_type, audience_id, audience_filters, subject, body)
     values (gen_random_uuid(), 'admin', 'Empowr CIC', 'custom', gen_random_uuid(), '{}'::jsonb, 'Hi', 'Body') returning id`
  );
  await db.query("insert into mem_message_recipients(message_id, account_id) values ($1, $2)", [msg, alice]);
  assert.ok(!(await ids({ exclude_message_ids: [msg] })).has(alice));
});

test("API roles cannot run the resolver", async () => {
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    await assert.rejects(reach({}), /permission denied/);
    await db.exec("reset role");
  }
});
