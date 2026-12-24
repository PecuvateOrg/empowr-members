import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

const RUN = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
// Second week of a four-week block: joined late, so the block's start date is in the past.
const run = { label: "Part 1", starts_on: day(-6), ends_on: day(15), starts_at_local: "19:30:00", ends_at_local: "21:30:00" };
const WEEK_1 = day(-6), WEEK_2 = day(1);

let kind: "members-user" | "eccp-coach" = "members-user";
let doorPrice: number | null = 6000;
let signed = true;
let dob = "1990-01-01";
let target: unknown;
const rpcs: { name: string; args: Record<string, unknown> }[] = [];
let checkout: { line_items: { price_data: { unit_amount: number; product_data: { description: string } } }[] } | null = null;
let consents: { sessionDate: string }[] = [];
let searched: unknown = null;

mock.module("server-only", { namedExports: {} });
mock.module("next/server", { namedExports: { NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) } } });
mock.module("@/lib/checkin-access", { namedExports: { getCheckinAccess: async (_r: Request, t: unknown) => { target = t; return { kind, id: "staff" }; } } });
mock.module("@/lib/admin-data", { namedExports: { searchWalkInCandidates: async (_q: string, t: unknown) => { searched = t; return []; } } });
mock.module("@/lib/waivers", { namedExports: {
  checkWaivers: async () => [{ participantId: PERSON, signed, matchedPersonId: "signer" }],
  persistWaiverMatches: async () => {},
} });
mock.module("@/lib/departure-consent", { namedExports: { recordDepartureConsents: async (rows: { sessionDate: string }[]) => { consents = rows; } } });
mock.module("@/lib/qr", { namedExports: { qrDataUrl: async () => null } });
mock.module("@/lib/stripe", { namedExports: {
  HOLD_GRACE_MINUTES: 10,
  getOrCreateStripeCustomer: async () => "cus_test",
  getStripe: () => ({ checkout: { sessions: { create: async (args: typeof checkout) => { checkout = args; return { id: "cs", url: "https://pay.example", expires_at: 1 }; } } } }),
} });
mock.module("@/lib/supabase/service", { namedExports: { createServiceClient: () => ({
  auth: { admin: { getUserById: async () => ({ data: { user: { email: "member@example.com" } }, error: null }) } },
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcs.push({ name, args });
    return { data: [{ id: "booking", participant_id: PERSON, price_paid_pence: 6000 }], error: null };
  },
  from: (table: string) => {
    const one = async () => ({ error: null, data: table === "mem_accounts"
      ? { id: "account", user_id: "user", name: "Example", stripe_customer_id: null }
      : table === "mem_course_runs"
        ? { ...run, offering: { title: "Beginners Foundation", age_min: 15, age_max: null, walk_in_price_pence: doorPrice } }
        : null });
    const query = {
      select: () => query, eq: () => query, update: () => query, maybeSingle: one,
      in: async () => ({ error: null, data: [{ id: PERSON, name: "Example Skater", dob, person_id: null, account_id: "account" }] }),
    };
    return query;
  },
}) } });

const { POST } = await import("@/app/api/admin/walk-ins/route");
const { GET } = await import("@/app/api/admin/participants/search/route");
const send = (body: object) => POST(new Request("https://members.example/api", { method: "POST", body: JSON.stringify(body) }));
const walkIn = (extra: object = {}) => send({ course_run_id: RUN, session_date: WEEK_2, participant_ids: [PERSON], ...extra });

beforeEach(() => {
  kind = "members-user"; doorPrice = 6000; signed = true; dob = "1990-01-01";
  rpcs.length = 0; checkout = null; consents = []; searched = null;
});

test("a course walk-in holds the whole block and hands over the door price", async () => {
  const res = await walkIn();
  assert.equal(res.status, 201);
  assert.equal((await res.json()).total_pence, 6000);
  assert.equal(rpcs[0].name, "mem_hold_bookings");
  assert.deepEqual([rpcs[0].args.p_course_run_id, rpcs[0].args.p_occurrence_id, rpcs[0].args.p_walk_in], [RUN, null, true]);
  assert.match(checkout!.line_items[0].price_data.product_data.description, /Part 1 .* at the door/);
  assert.deepEqual(target, { courseRunId: RUN, date: WEEK_2 });
});

test("nothing is held without a door price, a waiver, the right age or a remaining course date", async () => {
  doorPrice = null;
  assert.equal((await walkIn()).status, 409);
  doorPrice = 6000; signed = false;
  assert.equal((await walkIn()).status, 409);
  signed = true; dob = day(-365 * 10);
  assert.equal((await walkIn()).status, 422);
  dob = "1990-01-01";
  assert.equal((await walkIn({ session_date: WEEK_1 })).status, 409, "a week that has gone");
  assert.equal((await walkIn({ session_date: day(2) })).status, 409, "not a course date");
  assert.equal(rpcs.length, 0);
});

test("a request names exactly one target, and a course names its date", async () => {
  assert.equal((await walkIn({ occurrence_id: RUN })).status, 400);
  assert.equal((await walkIn({ session_date: undefined })).status, 400);
  assert.equal((await send({ participant_ids: [PERSON] })).status, 400);
});

test("departure consent is recorded for the week attended, not the week the block began", async () => {
  dob = day(-365 * 16);
  const res = await walkIn({ departure_consents: [{
    participant_id: PERSON, travel_method: "walk_alone", travel_method_other: null,
    confirm_mature: true, confirm_knows_route: true, confirm_will_inform_staff: true,
    confirm_accepts_responsibility: true, confirm_understands_staff_override: true,
  }] });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(consents[0]?.sessionDate, WEEK_2);
});

test("coaches can neither search members nor take a course walk-in", async () => {
  kind = "eccp-coach";
  assert.equal((await walkIn()).status, 403);
  const url = `https://members.example/api?q=exam&course_run_id=${RUN}&session_date=${WEEK_2}`;
  assert.equal((await GET(new Request(url))).status, 403);
  assert.equal(searched, null);
  kind = "members-user";
  assert.equal((await GET(new Request(url))).status, 200);
  assert.deepEqual(searched, { courseRunId: RUN });
});
