import { test, mock } from "node:test";
import assert from "node:assert/strict";

const occurrenceId = "00000000-0000-4000-8000-000000000001";
const bookingId = "00000000-0000-4000-8000-000000000002";
const accountId = "00000000-0000-4000-8000-000000000003";
const participantId = "00000000-0000-4000-8000-000000000004";
const planId = "00000000-0000-4000-8000-000000000005";
const occurrence = { id: occurrenceId, offering_id: "offering", starts_at: "2030-12-07T14:00:00Z", ends_at: "2030-12-07T15:00:00Z", status: "scheduled", offering: { title: "Example session" } };
const subscriber = { id: bookingId, account_id: accountId, participant_id: participantId, source: "member", status: "confirmed", price_paid_pence: 0, credit_applied_pence: 0, stripe_payment_intent_id: null, participant: { name: "Example skater" } };
let rows: Record<string, unknown>[] = [], racedRows: Record<string, unknown>[] | null = null;
let skipBookingUpdate = false, restoreFails = false;
let alerts: Record<string, unknown>[] = [];
let claimed = false, readFailure = false, secondReadFailure = false, authorised = true;
let events: string[] = [], notices: Record<string, unknown>[] = [], occurrenceStatus = "scheduled";
let creditCalls = 0, refundCalls = 0, coverCalls = 0;

const service = {
  from(table: string) {
    const filters: Record<string, unknown> = {};
    let update: Record<string, unknown> | null = null;
    const q = {
      select: () => q,
      eq: (key: string, value: unknown) => { filters[key] = value; return q; },
      in: () => q,
      update: (value: Record<string, unknown>) => { update = value; return q; },
      maybeSingle: () => finish(),
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => finish().then(resolve, reject),
    };
    async function finish() {
      if (table === "mem_occurrences") {
        if (update && restoreFails && update.status !== "cancelled_by_empowr") return { data: null, error: { message: "restore failed" } };
        if (update) { occurrenceStatus = String(update.status); claimed = update.status === "cancelled_by_empowr"; events.push(`date:${update.status}`); return { data: { id: occurrenceId }, error: null }; }
        return { data: { ...occurrence, status: occurrenceStatus }, error: null };
      }
      if (table === "mem_bookings") {
        if (update) { if (skipBookingUpdate) return { data: null, error: null }; events.push("booking:cancelled"); return { data: { id: filters.id }, error: null }; }
        if (readFailure || (claimed && secondReadFailure)) return { data: null, error: { message: "read failed" } };
        return { data: claimed && racedRows ? racedRows : rows, error: null };
      }
      if (table === "mem_accounts") return { data: { user_id: "user" }, error: null };
      throw new Error(`Unexpected table ${table}`);
    }
    return q;
  },
  auth: { admin: { getUserById: async () => ({ data: { user: { email: "fixture@example.test" } } }) } },
  rpc: async () => { creditCalls++; return { data: null, error: null }; },
};
mock.module("server-only", { namedExports: {} });
mock.module("next/server", { namedExports: { NextResponse: { json: (body: unknown, options?: ResponseInit) => Response.json(body, options) } } });
mock.module("@/lib/supabase/service", { namedExports: { createServiceClient: () => service } });
mock.module("@/lib/admin", { namedExports: { getAuthedAdmin: async () => authorised ? { id: "staff" } : null } });
mock.module("@/lib/credits", { namedExports: { refundBooking: async () => { refundCalls++; return { card_pence: 1500, credit_pence: 0 }; } } });
mock.module("@/lib/membership", { namedExports: {
  coverForOccurrence: async () => { coverCalls++; return [{ participant_id: participantId, account_id: accountId, plan_id: planId }]; },
  plansForOccurrence: async () => [{ id: planId, price_pence: 4000 }],
} });
mock.module("@/lib/revalidate", { namedExports: { revalidateCatalogue: async () => {} } });
mock.module("@/lib/notifications", { namedExports: { sendOccurrenceCancelledEmail: async (_to: string, data: Record<string, unknown>) => { notices.push(data); }, sendStaffCancellationAlert: async (data: Record<string, unknown>) => { alerts.push(data); return true; } } });
const { cancelOccurrence } = await import("@/lib/occurrence-cancel");
const { GET } = await import("@/app/api/admin/occurrences/[id]/cancel/route");
function reset() { skipBookingUpdate = false; restoreFails = false; alerts = []; rows = []; racedRows = null; claimed = false; readFailure = false; secondReadFailure = false; authorised = true; events = []; notices = []; occurrenceStatus = "scheduled"; creditCalls = 0; refundCalls = 0; coverCalls = 0; }
const cancel = (outcome: "closure" | "credit" | "refund" = "closure") => cancelOccurrence(occurrenceId, { outcome, reason: null, sessions_in_month: 4 }, "staff");

for (const [label, values] of [
  ["card payment", { price_paid_pence: 1500, stripe_payment_intent_id: "pi_fixture" }],
  ["credit-note payment", { price_paid_pence: 1500, credit_applied_pence: 1500 }],
  ["credit-only tender even with a zero price", { credit_applied_pence: 1500 }],
  ["payment pending", { price_paid_pence: 1500, status: "pending_payment" }],
  ["payment pending without tender metadata", { status: "pending_payment" }],
  ["payment intent even with a zero price", { stripe_payment_intent_id: "pi_fixture" }],
] as const) {
  test(`closure refuses ${label} before changing the date or bookings`, async () => {
    reset(); rows = [{ ...subscriber, source: "online", ...values }];
    const response = await cancel();
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /Transfer paid bookings/);
    assert.deepEqual(events, []);
    assert.equal(notices.length + refundCalls + creditCalls, 0);
  });
}

test("closure cancels subscriber and free places without resolving cover or issuing credit", async () => {
  reset(); rows = [subscriber, { ...subscriber, id: "free", source: "online" }];
  const response = await cancel();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).processed, 2);
  assert.equal(creditCalls + refundCalls + coverCalls, 0);
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].outcome, { kind: "closure" });
  assert.equal(events.filter(e => e === "booking:cancelled").length, 2);
});

test("a paid hold arriving during cancellation is protected and the date is reopened", async () => {
  reset(); rows = [subscriber]; racedRows = [subscriber, { ...subscriber, source: "online", price_paid_pence: 1500, status: "pending_payment" }];
  assert.equal((await cancel()).status, 409);
  assert.deepEqual(events, ["date:cancelled_by_empowr", "date:scheduled"]);
  assert.equal(occurrenceStatus, "scheduled");
  assert.equal(notices.length + creditCalls + refundCalls, 0);
});

test("a failed safety recheck reopens the date without touching bookings", async () => {
  reset(); rows = [subscriber]; secondReadFailure = true;
  assert.equal((await cancel()).status, 500);
  assert.deepEqual(events, ["date:cancelled_by_empowr", "date:scheduled"]);
});

test("only the credit outcome issues subscriber compensation", async () => {
  reset(); rows = [subscriber]; assert.equal((await cancel("credit")).status, 200);
  assert.equal(creditCalls, 1); assert.equal(coverCalls, 1);
  assert.equal((notices[0].outcome as { amountPence: number }).amountPence, 1000);
  reset(); rows = [subscriber]; assert.equal((await cancel("refund")).status, 200);
  assert.equal(creditCalls + coverCalls + refundCalls, 0);
});

test("normal card refunds and booking credit remain available", async () => {
  reset(); rows = [{ ...subscriber, source: "online", price_paid_pence: 1500 }];
  assert.equal((await cancel("refund")).status, 200); assert.equal(refundCalls, 1);
  reset(); rows = [{ ...subscriber, source: "online", price_paid_pence: 1500 }];
  assert.equal((await cancel("credit")).status, 200); assert.equal(creditCalls, 1);
});

test("the read-only screen preview is admin-only, uncached and reports tender at risk", async () => {
  reset(); const params = { params: Promise.resolve({ id: occurrenceId }) };
  authorised = false; assert.equal((await GET(new Request("https://example.test"), params)).status, 401);
  authorised = true; rows = [{ ...subscriber, source: "online", price_paid_pence: 1500, credit_applied_pence: 1500 }];
  const response = await GET(new Request("https://example.test"), params);
  assert.equal(response.status, 200); assert.equal(response.headers.get("Cache-Control"), "no-store");
  const body = await response.json(); assert.equal(body.protected_bookings, 1); assert.equal(body.protected_value_pence, 1500);
  assert.deepEqual(events, []);
});

test("gift and fully discounted tickets never become monthly subscription credit", async () => {
  for (const flags of [{ subscriber_gift: true }, { discount_code_id: "discount" }]) {
    reset(); rows = [{ ...subscriber, ...flags }];
    assert.equal((await cancel("credit")).status, 200);
    assert.equal(creditCalls + refundCalls + coverCalls, 0);
    assert.equal(notices[0].freePlaces, true);
  }
});

test("a closure of a free gift keeps the closure outcome without credit", async () => {
  reset(); rows = [{ ...subscriber, subscriber_gift: true }];
  assert.equal((await cancel()).status, 200);
  assert.equal(notices[0].freePlaces, true);
  assert.deepEqual(notices[0].outcome, { kind: "closure" });
  assert.equal(creditCalls + refundCalls + coverCalls, 0);
});

 test("closure processes free bookings confirmed during the claim", async () => {
  reset(); rows = [subscriber]; racedRows = [subscriber, { ...subscriber, id: "raced-free", source: "online" }];
  const response = await cancel(); assert.equal(response.status, 200);
  assert.equal((await response.json()).processed, 2);
  assert.equal(events.filter(e => e === "booking:cancelled").length, 2);
 });

 test("closure does not email a booking whose status update changed no rows", async () => {
  reset(); rows = [subscriber]; skipBookingUpdate = true;
  const response = await cancel(); const body = await response.json();
  assert.equal(body.processed, 0); assert.equal(body.failed, 1); assert.equal(notices.length, 0);
 });

test("a failed booking alerts staff once with the booking ids", async () => {
  reset(); rows = [subscriber]; skipBookingUpdate = true;
  await cancel();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].reason, "bookings_failed");
  assert.deepEqual(alerts[0].bookingIds, [bookingId]);
});

test("a date that cannot be reopened after a refused closure alerts staff", async () => {
  reset(); rows = [subscriber]; racedRows = [{ ...subscriber, source: "online", price_paid_pence: 1500 }]; restoreFails = true;
  assert.equal((await cancel()).status, 500);
  assert.equal(alerts.length, 1); assert.equal(alerts[0].reason, "reopen_failed");
});

test("finish cancelling: an already-cancelled date retries only open bookings without re-claiming", async () => {
  reset(); occurrenceStatus = "cancelled_by_empowr"; claimed = true; rows = [subscriber];
  const response = await cancel(); assert.equal(response.status, 200);
  assert.equal((await response.json()).processed, 1);
  assert.deepEqual(events, ["booking:cancelled"]);
  assert.equal(alerts.length, 0);
});

test("finish cancelling refuses paid bookings for closure and never reopens the date", async () => {
  reset(); occurrenceStatus = "cancelled_by_empowr"; claimed = true; rows = [{ ...subscriber, source: "online", price_paid_pence: 1500, stripe_payment_intent_id: "pi_fixture" }];
  assert.equal((await cancel()).status, 409);
  assert.deepEqual(events, []); assert.equal(occurrenceStatus, "cancelled_by_empowr");
});

test("an already-cancelled date with nothing open is still refused", async () => {
  reset(); occurrenceStatus = "cancelled_by_empowr"; rows = [];
  assert.equal((await cancel()).status, 409);
});
