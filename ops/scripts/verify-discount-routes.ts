import { test, mock } from "node:test";
import assert from "node:assert/strict";

const offeringA = "00000000-0000-4000-8000-000000000001";
const offeringB = "00000000-0000-4000-8000-000000000002";
const occurrence = "00000000-0000-4000-8000-000000000003";
const courseRun = "00000000-0000-4000-8000-000000000004";
const participant = "00000000-0000-4000-8000-000000000005";
let authorised = true;
let serviceCalls = 0;
let duplicate = false;
let discount = { occurrence_ids: null as string[] | null, id: offeringA, code: "SQUAD20", kind: "percentage", value: 20, offering_id: offeringA as string | null, expires_at: null as string | null, active: true };
let inserted: unknown;
const offerings = [
  { id: offeringA, active: true, enrolment_scope: "per_occurrence" },
  { id: offeringB, active: true, enrolment_scope: "per_run" },
];
const scheduled = { id: occurrence, offering_id: offeringA, status: "scheduled", starts_at: "2099-01-01T12:00:00Z" };
const dates = [
  scheduled,
  { ...scheduled, id: participant, offering_id: offeringB },
  { ...scheduled, id: offeringA, status: "cancelled" },
  { ...scheduled, id: offeringB, starts_at: "2000-01-01T12:00:00Z" },
];
const service = {
  from(table: string) {
    let operation = "read";
    let update: unknown;
    let single = false;
    let rows: Record<string, string | boolean>[] = table === "mem_offerings" ? offerings : dates;
    const chain = {
      select() { return chain; }, order() { return chain; },
      eq(key: string, value: unknown) { rows = rows.filter(row => row[key] === value); return chain; },
      gt(key: string, value: string) { rows = rows.filter(row => String(row[key]) > value); return chain; },
      in(key: string, values: string[]) { rows = rows.filter(row => values.includes(String(row[key]))); return chain; },
      insert(value: unknown) { operation = "insert"; inserted = value; return chain; },
      update(value: unknown) { operation = "update"; update = value; return chain; },
      single() { single = true; return finish(); },
      maybeSingle() { single = true; return finish(); },
      then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) { return finish().then(resolve, reject); },
    };
    async function finish() {
      if (table === "mem_discount_codes") {
        if (operation === "insert") return duplicate ? { data: null, error: { code: "23505" } } : { data: { ...discount, ...inserted as object }, error: null };
        if (operation === "update") return { data: { ...discount, ...update as object }, error: null };
        return { data: single ? discount : [discount], error: null };
      }
      if (table === "mem_offerings" || (table === "mem_occurrences" && !single)) {
        return { data: single ? rows[0] ?? null : rows, error: null };
      }
      return { data: { price_pence: table === "mem_course_runs" ? 2000 : undefined, offering: {
        id: table === "mem_occurrences" ? offeringA : offeringB,
        price_pence: 1000, early_bird_price_pence: 800, active: true,
      } }, error: null };
    }
    return chain;
  },
};
mock.module("next/server", { namedExports: { NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) } } });
mock.module("server-only", { namedExports: {} });
mock.module("@/lib/admin", { namedExports: { getAuthedAdmin: async () => authorised ? { id: participant } : null } });
mock.module("@/lib/auth", { namedExports: { getAuthedAccount: async () => authorised ? { account: { id: participant } } : null } });
mock.module("@/lib/supabase/service", { namedExports: { createServiceClient: () => { serviceCalls++; return service; } } });
const admin = await import("@/app/api/admin/discounts/route");
const quote = await import("@/app/api/discounts/quote/route");
const request = (body: unknown) => new Request("https://example.test/api", { method: "POST", body: JSON.stringify(body) });
const createInput = () => ({ code: " squad20 ", kind: "percentage", value: 20, offering_id: offeringA, expires_at: null });
const quoteInput = () => ({ discount_code: " squad20 ", items: [
  { occurrence_id: occurrence, participant_ids: [participant] },
  { course_run_id: courseRun, participant_ids: [participant] },
] });
test("all admin methods and quotes refuse unauthenticated access before service reads", async () => {
  authorised = false; serviceCalls = 0;
  for (const response of [await admin.GET(new Request("https://example.test/api/admin/discounts")), await admin.POST(request(createInput())), await admin.PATCH(request({ id: offeringA, active: false })), await quote.POST(request(quoteInput()))]) assert.equal(response.status, 401);
  assert.equal(serviceCalls, 0); authorised = true;
});
test("admin creates a normalised scoped code and reports duplicates", async () => {
  let response = await admin.POST(request(createInput()));
  assert.equal(response.status, 201);
  assert.deepEqual(inserted, { ...createInput(), code: "SQUAD20" });
  duplicate = true; response = await admin.POST(request(createInput()));
  assert.equal(response.status, 409); duplicate = false;
});
test("admin rejects invalid percentages and prevents modifying terms through PATCH", async () => {
  assert.equal((await admin.POST(request({ ...createInput(), value: 101 }))).status, 400);
  assert.equal((await admin.PATCH(request({ id: offeringA, active: false, value: 100 }))).status, 400);
  const response = await admin.PATCH(request({ id: offeringA, active: false }));
  assert.equal(response.status, 200); assert.equal((await response.json()).discount.active, false);
});
test("mixed basket quotes discount only the selected session type", async () => {
  const response = await quote.POST(request(quoteInput()));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { code: "SQUAD20", subtotal_pence: 3000, discount_pence: 200, total_pence: 2800 });
});
test("global fixed discount applies to each place using server prices", async () => {
  discount = { ...discount, kind: "fixed", value: 500, offering_id: null };
  const response = await quote.POST(request({ ...quoteInput(), price_pence: 1 }));
  assert.deepEqual(await response.json(), { code: "SQUAD20", subtotal_pence: 3000, discount_pence: 1000, total_pence: 2000 });
});
test("paused and expired codes cannot be quoted", async () => {
  discount.active = false;
  assert.equal((await quote.POST(request(quoteInput()))).status, 400);
  discount.active = true; discount.expires_at = "2000-01-01T00:00:00Z";
  assert.equal((await quote.POST(request(quoteInput()))).status, 400);
});

test("admin rejects empty, duplicate, missing and unscoped dates", async () => {
  const input = { ...createInput(), kind: "set_price", value: 900, occurrence_ids: [occurrence] };
  for (const changes of [{ occurrence_ids: [] }, { occurrence_ids: [occurrence, occurrence] },
    { occurrence_ids: [occurrence, courseRun] }, { offering_id: null }]) {
    assert.equal((await admin.POST(request({ ...input, ...changes }))).status, 400);
  }
  assert.equal((await admin.POST(request(input))).status, 201);
  assert.deepEqual(inserted, { ...input, code: "SQUAD20" });
});

test("Sk8 Skool for Adults: 7 and 14 January only, excluding 21 January and later additions", async () => {
  const jan7 = occurrence;
  const jan14 = "00000000-0000-4000-8000-000000000014";
  const jan21 = "00000000-0000-4000-8000-000000000021";
  const jan28 = "00000000-0000-4000-8000-000000000028";
  discount = { ...discount, active: true, expires_at: null, kind: "set_price", value: 900,
    offering_id: offeringA, occurrence_ids: [jan7, jan14] };
  const items = [jan7, jan14, jan21, jan28].map(occurrence_id => ({
    occurrence_id, participant_ids: [participant], early_bird: false,
  }));
  items[0].participant_ids.push(offeringB);
  const price = () => quote.POST(request({ discount_code: discount.code, items }));
  assert.deepEqual(await (await price()).json(), { code: discount.code, subtotal_pence: 5000, discount_pence: 300, total_pence: 4700 });
  items[1].early_bird = true;
  assert.deepEqual(await (await price()).json(), { code: discount.code, subtotal_pence: 4800, discount_pence: 200, total_pence: 4600 });
  discount.expires_at = "2000-01-01T00:00:00Z";
  assert.equal((await price()).status, 400);
});

test("date picker and creation exclude past, cancelled, unrelated and course dates", async () => {
  const list = (id: string) => admin.GET(new Request("https://example.test/api/admin/discounts?offering=" + id));
  assert.deepEqual((await (await list(offeringA)).json()).dates.map((d: { id: string }) => d.id), [occurrence]);
  assert.equal((await list(offeringB)).status, 400);
  for (const date of dates.slice(1)) {
    assert.equal((await admin.POST(request({ ...createInput(), occurrence_ids: [date.id] }))).status, 400);
  }
  const course = { ...createInput(), offering_id: offeringB };
  assert.equal((await admin.POST(request({ ...course, occurrence_ids: [participant] }))).status, 400);
  assert.equal((await admin.POST(request(course))).status, 201);
});

test("set prices require a session type even without date restrictions", async () => {
  const input = { ...createInput(), kind: "set_price", value: 1000 };
  assert.equal((await admin.POST(request({ ...input, offering_id: null }))).status, 400);
  assert.equal((await admin.POST(request(input))).status, 201);
});

test("member and staff transfer POSTs reject a forged date before calling either RPC", async () => {
  const load = async () => ({ status: "confirmed", discountDates: [occurrence] });
  const unexpected = () => assert.fail("An excluded date should be rejected immediately");
  mock.module("@/lib/notifications", { namedExports: { accountContact: unexpected, sendBookingTransferEmail: unexpected } });
  mock.module("@/lib/transfer", { namedExports: { evaluateTransferPolicy: () => ({ allowed: true }) } });
  mock.module("@/lib/booking-transfer", { namedExports: { loadTransferBooking: load, listTransferTargets: unexpected } });
  mock.module("@/lib/admin-booking-transfer", { namedExports: { loadAdminTransferBooking: load, listAdminTransferTargets: unexpected } });
  const before = serviceCalls;
  for (const route of [await import("@/app/api/bookings/[id]/transfer/route"), await import("@/app/api/admin/bookings/[id]/transfer/route")]) {
    const result = await route.POST(request({ occurrence_id: courseRun, reason: "Change date" }), { params: Promise.resolve({ id: participant }) });
    assert.equal(result.status, 409);
    assert.match((await result.json()).error, /discount/);
  }
  assert.equal(serviceCalls, before);
});
