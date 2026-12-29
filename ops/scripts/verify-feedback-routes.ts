// POST /api/feedback and GET/POST /api/checkin, end to end through the real route handlers and
// their database modules. Only the session, the database client, the email transport and the staff
// alert are faked.
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

type Row = Record<string, unknown>;
const account = { id: randomUUID(), name: "Sam Jones", created_at: "2020-01-01T00:00:00Z" };
const otherAccount = randomUUID();
let authed: { user: { id: string; email: string | undefined }; account: typeof account } | null;
let bookings: Row[];
let history: Row[];
let inserted: Row[];
let updates: Row[];
let rpcs: Row[];
let emails: Row[];
let alerts: Row[];
let emailOk: boolean;
let limited: boolean;
let failRead: string | null;
let insertError: { code: string; message: string } | null;

const past = new Date(Date.now() - 3 * 86_400_000);
const booking = (accountId: string, over: Row = {}): Row => ({
  id: randomUUID(),
  account_id: accountId,
  status: "confirmed",
  occurrence_id: randomUUID(),
  course_run_id: null,
  participant: { name: "Kid" },
  occurrence: {
    starts_at: past.toISOString(),
    ends_at: new Date(past.getTime() + 3_600_000).toISOString(),
    offering: { title: "Skate Jam" },
  },
  course_run: null,
  ...over,
});

mock.module("server-only", { namedExports: {} });
mock.module("next/server", {
  namedExports: { NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) } },
});
mock.module("@/lib/auth", { namedExports: { getAuthedAccount: async () => authed } });
mock.module("@/lib/admin", { namedExports: { isAdminEmail: (e: string) => e === "boss@example.test" } });
mock.module("@/lib/contact-inbox", { namedExports: { alertStaff: async (m: Row) => void alerts.push(m) } });
const shell = await import("../../src/lib/emails/shell.ts");
mock.module("@/lib/email", {
  namedExports: {
    detailRow: shell.detailRow,
    emailLayout: shell.emailLayout,
    esc: shell.esc,
    sendEmail: async (m: Row) => {
      emails.push(m);
      return emailOk;
    },
  },
});
mock.module("@/lib/supabase/service", {
  namedExports: {
    createServiceClient: () => ({
      rpc: async (name: string, args: Row) => {
        assert.equal(name, "mem_submit_feedback");
        rpcs.push(args);
        return { data: limited ? null : "new-id", error: null };
      },
      from: (table: string) => {
        const eq: Row = {};
        const within: Record<string, unknown[]> = {};
        const rows = () =>
          (table === "mem_bookings" ? bookings : history).filter(
            (r) =>
              Object.entries(eq).every(([k, v]) => r[k] === v) &&
              Object.entries(within).every(([k, v]) => v.includes(r[k]))
          );
        const result = () =>
          failRead === table
            ? { data: null, count: null, error: { message: "down" } }
            : { data: rows(), count: rows().length, error: null };
        const builder = {
          select: () => builder,
          order: () => builder,
          limit: () => builder,
          eq: (k: string, v: unknown) => ((eq[k] = v), builder),
          in: (k: string, v: unknown[]) => ((within[k] = v), builder),
          then: (resolve: (v: unknown) => unknown) => resolve(result()),
          insert: async (row: Row) => {
            if (!insertError) inserted.push({ table, ...row });
            return { error: insertError };
          },
          update: (patch: Row) => ({
            eq: async (_k: string, id: unknown) => {
              updates.push({ table, id, ...patch });
              return { error: null };
            },
          }),
        };
        return builder;
      },
    }),
  },
});

const feedback = await import("../../src/app/api/feedback/route.ts");
const checkin = await import("../../src/app/api/checkin/route.ts");

const post = (route: { POST: (r: Request) => Promise<Response> }, body: unknown) =>
  route.POST(
    new Request("http://test/api", {
      method: "POST",
      headers: { "user-agent": "Mozilla/5.0 (iPhone) Version/18 Safari/604.1" },
      body: JSON.stringify(body),
    })
  );
const send = (over: Row = {}) => post(feedback, { kind: "problem", message: "It broke", replyWanted: false, ...over });

beforeEach(() => {
  process.env.FEEDBACK_EMAIL = "tech-inbox@example.test";
  authed = { user: { id: randomUUID(), email: "member@example.test" }, account: { ...account } };
  bookings = [booking(account.id)];
  history = [];
  inserted = [];
  updates = [];
  rpcs = [];
  emails = [];
  alerts = [];
  emailOk = true;
  limited = false;
  failRead = null;
  insertError = null;
});

test("signed out is refused on all three handlers", async () => {
  authed = null;
  assert.equal((await send()).status, 401);
  assert.equal((await post(checkin, { action: "close" })).status, 401);
  assert.equal((await checkin.GET()).status, 401);
  assert.deepEqual([rpcs, inserted, emails, alerts], [[], [], [], []]);
});

test("a problem is saved from the session's account, emailed and alerted", async () => {
  const res = await send({
    from: "/private-bookings/join/abc123secret?x=1",
    name: "Someone Else",
    email: "other@example.test",
    accountId: otherAccount,
  });
  assert.equal(res.status, 200);
  const [saved] = rpcs;
  assert.equal(saved.p_account_id, account.id);
  assert.equal(saved.p_email, "member@example.test");
  assert.equal(saved.p_name, "Sam Jones");
  assert.equal(saved.p_kind, "problem");
  assert.equal(saved.p_topic, "Problem");
  assert.equal(saved.p_page_path, "/private-bookings/join/[hidden]");
  assert.equal(saved.p_device, "iPhone, Safari");
  assert.equal(saved.p_emailed, false);
  assert.equal(saved.p_hourly_limit, 5);
  assert.equal(emails[0].to, "tech-inbox@example.test");
  assert.equal(emails[0].replyTo, "member@example.test");
  assert.match(String(emails[0].subject), /^Members suggestion:/);
  assert.deepEqual(updates, [{ table: "mem_contact_messages", id: "new-id", emailed: true }]);
  assert.equal(alerts.length, 1);
});

test("an idea is emailed, and alerts staff only when a reply is wanted", async () => {
  await send({ kind: "idea" });
  assert.equal(emails.length, 1);
  assert.equal(alerts.length, 0);
  await send({ kind: "idea", replyWanted: true });
  assert.equal(alerts.length, 1);
});

test("session feedback stays in the Inbox, with the session named", async () => {
  const res = await send({ kind: "session", bookingId: bookings[0].id });
  assert.equal(res.status, 200);
  assert.equal(rpcs[0].p_occurrence_id, bookings[0].occurrence_id);
  assert.equal(rpcs[0].p_emailed, null);
  assert.match(String(rpcs[0].p_body), /^Session: Skate Jam, .*\(Kid\)\n\nIt broke$/);
  assert.deepEqual([emails, alerts], [[], []]);
  await send({ kind: "session", bookingId: bookings[0].id, replyWanted: true });
  assert.equal(alerts.length, 1);
  assert.equal(emails.length, 0);
});

test("someone else's booking, a future one or none is refused", async () => {
  const theirs = booking(otherAccount);
  const future = booking(account.id, {
    occurrence: {
      starts_at: new Date(Date.now() + 86_400_000).toISOString(),
      ends_at: new Date(Date.now() + 90_000_000).toISOString(),
      offering: { title: "Skate Jam" },
    },
  });
  const cancelled = booking(account.id, { status: "cancelled" });
  bookings.push(theirs, future, cancelled);
  for (const b of [theirs, future, cancelled]) {
    assert.equal((await send({ kind: "session", bookingId: b.id })).status, 403);
  }
  assert.equal((await send({ kind: "session" })).status, 400);
  assert.deepEqual(rpcs, []);
});

test("a session from more than 90 days ago is refused", async () => {
  const old = new Date(Date.now() - 91 * 86_400_000);
  bookings = [
    booking(account.id, {
      occurrence: { starts_at: old.toISOString(), ends_at: old.toISOString(), offering: { title: "Skate Jam" } },
    }),
  ];
  assert.equal((await send({ kind: "session", bookingId: bookings[0].id })).status, 403);
  assert.deepEqual(rpcs, []);
});

test("a course that is under way can be chosen", async () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const runId = randomUUID();
  bookings = [
    booking(account.id, {
      occurrence_id: null,
      occurrence: null,
      course_run_id: runId,
      course_run: {
        label: "Autumn course",
        starts_on: day(-14),
        ends_on: day(14),
        starts_at_local: null,
        ends_at_local: null,
        offering: { title: "Skate School" },
      },
    }),
  ];
  assert.equal((await send({ kind: "session", bookingId: bookings[0].id })).status, 200);
  assert.equal(rpcs[0].p_course_run_id, runId);
  assert.equal(rpcs[0].p_occurrence_id, null);
  assert.match(String(rpcs[0].p_body), /^Session: Skate School, .*Autumn course/);
});

test("bad input is refused", async () => {
  for (const over of [{ kind: "contact" }, { message: "   " }, { message: "x".repeat(4001) }, { replyWanted: "yes" }]) {
    assert.equal((await send(over)).status, 400);
  }
  assert.deepEqual(rpcs, []);
});

test("over the limit: 429, nothing emailed or alerted", async () => {
  limited = true;
  assert.equal((await send()).status, 429);
  assert.deepEqual([emails, alerts, updates], [[], [], []]);
});

test("a failed or unset email keeps the message, marked as not emailed", async () => {
  emailOk = false;
  assert.equal((await send()).status, 200);
  delete process.env.FEEDBACK_EMAIL;
  assert.equal((await send()).status, 200);
  assert.equal(rpcs.length, 2);
  assert.equal(emails.length, 1);
  assert.deepEqual(updates, []);
  assert.equal(alerts.length, 2);
});

test("an eligible member is asked, and an answer is stored for their own account", async () => {
  assert.deepEqual(await (await checkin.GET()).json(), { ask: true });
  const res = await post(checkin, { action: "answer", score: 4, comment: " good ", accountId: otherAccount });
  assert.equal(res.status, 200);
  assert.deepEqual(inserted, [
    { table: "mem_checkin_responses", account_id: account.id, outcome: "answered", score: 4, comment: "good" },
  ]);
});

test("closing is stored", async () => {
  assert.equal((await post(checkin, { action: "close" })).status, 200);
  assert.deepEqual(inserted, [{ table: "mem_checkin_responses", account_id: account.id, outcome: "closed" }]);
});

test("scores outside 1 to 5 are refused", async () => {
  for (const score of [0, 6, 2.5, "4"]) {
    assert.equal((await post(checkin, { action: "answer", score })).status, 400);
  }
  assert.deepEqual(inserted, []);
});

test("staff are never asked and cannot answer", async () => {
  for (const email of ["boss@example.test", "coach@empowrcic.org", undefined]) {
    authed!.user.email = email;
    assert.deepEqual(await (await checkin.GET()).json(), { ask: false });
    assert.equal((await post(checkin, { action: "answer", score: 5 })).status, 409);
  }
  assert.deepEqual(inserted, []);
});

test("no confirmed or attended booking of their own, or a recent answer, means no question", async () => {
  bookings = [booking(otherAccount), booking(account.id, { status: "cancelled" })];
  assert.deepEqual(await (await checkin.GET()).json(), { ask: false });
  bookings = [booking(account.id, { status: "attended" })];
  history = [{ account_id: account.id, outcome: "answered", created_at: past.toISOString() }];
  assert.deepEqual(await (await checkin.GET()).json(), { ask: false });
  assert.equal((await post(checkin, { action: "answer", score: 5 })).status, 409);
});

test("a failed read asks nobody and stores nothing", async () => {
  for (const table of ["mem_bookings", "mem_checkin_responses"]) {
    failRead = table;
    assert.equal((await checkin.GET()).status, 500);
    assert.equal((await post(checkin, { action: "close" })).status, 500);
  }
  assert.deepEqual(inserted, []);
});

test("a second answer the same day is accepted quietly; other save errors are not", async () => {
  insertError = { code: "23505", message: "duplicate" };
  assert.equal((await post(checkin, { action: "close" })).status, 200);
  insertError = { code: "42501", message: "denied" };
  assert.equal((await post(checkin, { action: "close" })).status, 500);
});
