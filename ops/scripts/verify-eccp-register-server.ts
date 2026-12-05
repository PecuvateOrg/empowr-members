import { test, mock } from "node:test";
import assert from "node:assert/strict";

const sourceId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
let key = `occurrence:${sourceId}`;
let allowed = true;
let cancelled = false;
let legacyStaff = false;
let validations = 0;
mock.module("server-only", { namedExports: {} });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "t".repeat(43) }) }) } });
mock.module("@/lib/admin", { namedExports: { getAuthedCheckinStaff: async () => legacyStaff ? { id: "members-staff" } : null } });
mock.module("@/lib/supabase/service", { namedExports: { createServiceClient: () => ({ from: (table: string) => {
  let id = "";
  const query = { select: () => query, eq: (_field: string, value: string) => { id = value; return query; }, maybeSingle: async () => ({ error: null, data:
    table === "mem_occurrences" ? { status: cancelled ? "cancelled_by_empowr" : "scheduled" }
      : table === "mem_private_bookings" ? { status: cancelled ? "cancelled" : "confirmed", kind: "birthday" }
        : table === "mem_course_runs" ? { starts_on: "2026-12-02", ends_on: "2026-12-23" }
          : table === "mem_private_booking_places" ? { private_booking_id: id === "right-place" ? sourceId : otherId }
            : { occurrence_id: id === "right-booking" ? sourceId : otherId, course_run_id: id === "right-booking" ? sourceId : otherId },
  }) };
  return query;
} }) } });
const { getCheckinAccess } = await import("@/lib/checkin-access");
process.env.MEMBERS_ECCP_REGISTERS_ENABLED = "true";
process.env.MEMBERS_EFN_REGISTER_SECRET = "s".repeat(32);
mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
  assert.equal(url, "https://efn-dashboard.empowrcic.org/api/members/v1/register-grants/validate");
  assert.equal(options.cache, "no-store");
  assert.equal(options.redirect, "error");
  assert.deepEqual(JSON.parse(String(options.body)), { token: "t".repeat(43), audience: "members-register" });
  validations++;
  return Response.json(allowed ? { schemaVersion: 1, grantId: sourceId, coachId: otherId, sourceKey: key, expiresAt: new Date(Date.now() + 60000).toISOString() } : {}, { status: allowed ? 200 : 403 });
});
const write = () => new Request("https://members.example/checkin", { method: "POST", headers: { Origin: "https://members.empowrcic.org" } });

test("coach access revalidates every request and cannot select another booking", async () => {
  const a = await getCheckinAccess(write(), { bookingId: "right-booking" });
  assert.equal(a?.kind, "eccp-coach");
  assert.equal(a?.id, otherId);
  assert.equal(await getCheckinAccess(write(), { bookingId: "wrong-booking" }), null);
  assert.equal(validations, 2);
  allowed = false;
  assert.equal(await getCheckinAccess(write(), { bookingId: "right-booking" }), null);
  allowed = true;
});
test("cancellation and cross-origin writes refuse the same previously authorised coach", async () => {
  cancelled = true;
  assert.equal(await getCheckinAccess(write(), { occurrenceId: sourceId }), null);
  cancelled = false;
  const before = validations;
  assert.equal(await getCheckinAccess(new Request("https://members.example/checkin", { method: "POST", headers: { Origin: "https://evil.example" } }), { occurrenceId: sourceId }), null);
  assert.equal(validations, before);
});
test("private place IDs and course dates remain inside their exact source", async () => {
  key = `private-booking:${sourceId}`;
  assert.ok(await getCheckinAccess(write(), { placeId: "right-place" }));
  assert.equal(await getCheckinAccess(write(), { placeId: "wrong-place" }), null);
  assert.equal(await getCheckinAccess(write(), { occurrenceId: sourceId }), null);
  key = `course-run:${sourceId}:2026-12-02`;
  assert.ok(await getCheckinAccess(write(), { bookingId: "right-booking", date: "2026-12-02" }));
  assert.equal(await getCheckinAccess(write(), { bookingId: "right-booking", date: "2026-12-09" }), null);
  assert.equal(await getCheckinAccess(write(), { bookingId: "wrong-booking", date: "2026-12-02" }), null);
});
test("feature off refuses coach access while existing Members staff retain their capability", async () => {
  process.env.MEMBERS_ECCP_REGISTERS_ENABLED = "false";
  assert.equal(await getCheckinAccess(write(), { occurrenceId: sourceId }), null);
  legacyStaff = true;
  assert.deepEqual(await getCheckinAccess(write(), { occurrenceId: sourceId }), { kind: "members-user", id: "members-staff" });
});
