// Proves ops/sql/members-feedback-checkin.sql against the real schema of record, the same way
// verify-account-deletion-sql.mjs does: the hourly limit, the Inbox columns, the check-in table's
// rules, the staff-free summary, service-role only access and account erasure.
import { test as nodeTest, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadSchema, LEDGER_AVAILABLE } from "./pglite-schema.mjs";

if (!LEDGER_AVAILABLE && !process.env.CI) {
  throw new Error("schema ledger not found (set EMPOWR_LEDGER_DIR or run from the main checkout) - this suite must run locally");
}
const SKIP = LEDGER_AVAILABLE
  ? false
  : "schema ledger is in the private workspace repo; enforced locally by the pre-push hook";
const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

/** Once the file has been applied live it is in the ledger, and must not be replayed on top. */
function inLedger() {
  const dir =
    process.env.EMPOWR_LEDGER_DIR ?? fileURLToPath(new URL("../../../projects/supabase/migrations/", import.meta.url));
  return existsSync(dir) && readdirSync(dir).some((f) => readFileSync(`${dir}/${f}`, "utf8").includes("mem_checkin_responses"));
}

let db;
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const scalar = async (sql, args = []) => Object.values(await one(sql, args))[0];

async function member(email = `${crypto.randomUUID()}@example.test`) {
  const user = await scalar("insert into auth.users(id, email) values (gen_random_uuid(), $1) returning id", [email]);
  return scalar("select id from mem_accounts where user_id=$1", [user]);
}
const submit = (account, limit = 5) =>
  scalar(
    "select mem_submit_feedback($1, 'Sam', 'sam@example.test', 'Problem', 'It broke', 'problem', true, '/bookings', 'iPhone, Safari', null, null, false, $2)",
    [account, limit]
  );
const respond = (account, score, comment = null, daysAgo = 0) =>
  db.query(
    `insert into mem_checkin_responses(account_id, outcome, score, comment, created_at)
     values ($1, $2, $3, $4, now() - make_interval(days => $5))`,
    [account, score === null ? "closed" : "answered", score, comment, daysAgo]
  );

before(async () => {
  if (SKIP) return;
  db = await loadSchema({ inputs: inLedger() ? [] : ["../sql/members-feedback-checkin.sql"] });
});
after(() => db?.close());

test("feedback lands in the Inbox with its details, up to the hourly limit per account", async () => {
  const account = await member();
  for (let i = 0; i < 3; i++) assert.ok(await submit(account, 3));
  assert.equal(await submit(account, 3), null);
  assert.ok(await submit(await member(), 3), "another account is not affected");
  const row = await one("select * from mem_contact_messages where account_id=$1 limit 1", [account]);
  assert.equal(row.kind, "problem");
  assert.equal(row.reply_wanted, true);
  assert.equal(row.page_path, "/bookings");
  assert.equal(row.emailed, false);
  await db.query("update mem_contact_messages set created_at = now() - interval '2 hours' where account_id=$1", [account]);
  assert.ok(await submit(account, 3), "the limit is per hour");
});

test("contact-form messages default to their own kind and do not count against the limit", async () => {
  const account = await member();
  await db.query(
    "insert into mem_contact_messages(account_id, name, email, topic, body) values ($1, 'Sam', 'sam@example.test', 'Other', 'Hi')",
    [account]
  );
  assert.equal(await scalar("select kind from mem_contact_messages where account_id=$1", [account]), "contact");
  assert.ok(await submit(account, 1));
});

test("a check-in is a score or a close, once a day", async () => {
  const account = await member();
  await assert.rejects(db.query("insert into mem_checkin_responses(account_id, outcome) values ($1, 'answered')", [account]));
  await assert.rejects(respond(account, 6));
  await assert.rejects(respond(account, null, "a comment on a close"));
  await respond(account, 4);
  await assert.rejects(respond(account, 5), /duplicate|unique/);
});

test("the summary counts answers only and leaves staff out", async () => {
  await db.query("delete from mem_checkin_responses");
  await respond(await member(), 5, "Lovely");
  await respond(await member(), 2);
  await respond(await member(), null);
  await respond(await member("coach@empowrcic.org"), 1, "staff domain");
  await respond(await member("Boss@example.test"), 1, "admin list");
  const s = await scalar("select mem_checkin_summary($1)", [["boss@example.test"]]);
  assert.equal(s.count, 2);
  assert.equal(Number(s.average), 3.5);
  assert.deepEqual(s.faces.map((f) => f.count), [0, 1, 0, 0, 1]);
  assert.equal(s.months.reduce((n, m) => n + m.count, 0), 2);
  assert.deepEqual(s.comments.map((c) => c.comment), ["Lovely"]);
});

test("an empty summary is zero answers, not an error", async () => {
  await db.query("delete from mem_checkin_responses");
  const s = await scalar("select mem_checkin_summary('{}')");
  assert.equal(s.count, 0);
  assert.equal(s.average, null);
  assert.deepEqual([s.months, s.comments], [[], []]);
});

test("the API roles cannot read, write or run any of it", async () => {
  for (const role of ["anon", "authenticated"]) {
    for (const priv of ["select", "insert", "update", "delete"]) {
      assert.equal(await scalar("select has_table_privilege($1, 'public.mem_checkin_responses', $2)", [role, priv]), false, `${role} ${priv}`);
    }
    for (const fn of [
      "public.mem_submit_feedback(uuid,text,text,text,text,text,boolean,text,text,uuid,uuid,boolean,integer)",
      "public.mem_checkin_summary(text[])",
      "public.mem_erase_account(uuid)",
    ]) {
      assert.equal(await scalar("select has_function_privilege($1, $2, 'execute')", [role, fn]), false, `${role} ${fn}`);
    }
  }
  assert.equal(await scalar("select relrowsecurity from pg_class where oid = 'public.mem_checkin_responses'::regclass"), true);
});

test("account erasure removes feedback and check-in answers", async () => {
  const account = await member();
  const other = await member();
  for (const a of [account, other]) {
    await submit(a);
    await respond(a, 3, "Fine");
  }
  await db.query("select mem_erase_account($1)", [account]);
  const left = (table, a) => scalar(`select count(*)::int from ${table} where account_id=$1`, [a]);
  assert.equal(await left("mem_contact_messages", account), 0);
  assert.equal(await left("mem_checkin_responses", account), 0);
  assert.equal(await left("mem_contact_messages", other), 1);
  assert.equal(await left("mem_checkin_responses", other), 1);
});

test("the nightly job deletes feedback and check-ins after 2 years, and nothing else", async () => {
  const job = await one("select schedule, command from cron.job where jobname='members-purge-feedback'");
  assert.equal(job.schedule, "45 2 * * *");
  const account = await member();
  const add = async (kind, age) =>
    db.query(
      `insert into mem_contact_messages(account_id, name, email, topic, body, kind, created_at)
       values ($1, 'A', 'a@example.test', 't', $3::text, $2, now() - ($3::text)::interval)`,
      [account, kind, age]
    );
  for (const kind of ["contact", "problem", "idea", "session"]) {
    await add(kind, "2 years 1 day");
    await add(kind, "1 year 11 months");
  }
  for (const age of ["2 years 1 day", "1 year 11 months"]) {
    await db.query(
      "insert into mem_checkin_responses(account_id, outcome, score, created_at) values ($1, 'answered', 4, now() - $2::interval)",
      [account, age]
    );
  }
  await db.exec(job.command);
  const { rows } = await db.query("select kind, body from mem_contact_messages where account_id=$1 order by kind, body", [account]);
  assert.deepEqual(rows.map((r) => `${r.kind} ${r.body}`), [
    "contact 1 year 11 months", "contact 2 years 1 day", "idea 1 year 11 months", "problem 1 year 11 months", "session 1 year 11 months",
  ]);
  assert.equal(await scalar("select count(*)::int from mem_checkin_responses where account_id=$1", [account]), 1);
});
