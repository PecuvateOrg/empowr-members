import { test, mock } from "node:test";
import assert from "node:assert/strict";
const id = "11111111-1111-4111-8111-111111111111";
let signed = true;
let authorised = true;
let fail = false;
let kind = "occurrence";
const calls: { name: string; args: Record<string, unknown> }[] = [];
mock.module("next/server", { namedExports: { NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) } } });
mock.module("@/lib/checkin-access", { namedExports: { getCheckinAccess: async () => authorised ? { kind: "eccp-coach", id, grant: { grantId: id, source: { kind, id } } } : null } });
mock.module("@/lib/admin-data", { namedExports: { getBookingForCheckin: async () => ({ waiverSigned: signed, isCourseRun: kind === "course-run" }) } });
mock.module("@/lib/private-booking-waivers", { namedExports: { privateBookingWaivers: async () => new Map([[id, signed]]) } });
mock.module("@/lib/supabase/service", { namedExports: { createServiceClient: () => ({
  rpc: async (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return { data: kind === "private-booking" ? "2026-12-02T17:00:00Z" : true, error: fail ? { message: "refused", code: "P0001" } : null }; },
  from: () => { const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { account_id: id, participant: { id, name: "Example", person_id: null } }, error: null }) }; return query; },
}) } });
const occurrence = (await import("@/app/api/admin/bookings/[id]/checkin/route")).POST;
const course = (await import("@/app/api/admin/bookings/[id]/course-checkin/route")).POST;
const privatePlace = (await import("@/app/api/admin/private-bookings/places/[placeId]/checkin/route")).POST;
const request = (body?: unknown) => new Request("https://members.example/action", { method: "POST", headers: { Origin: "https://members.empowrcic.org", "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test("ECCP occurrence and course writes use the scoped audited RPC and preserve waiver gates", async () => {
  signed = false;
  assert.equal((await occurrence(request(), { params: Promise.resolve({ id }) })).status, 409);
  assert.equal(calls.length, 0);
  signed = true;
  const result = await occurrence(request(), { params: Promise.resolve({ id }) });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(calls[0].name, "mem_eccp_record_checkin");
  assert.equal(calls[0].args.p_coach_id, id);
  assert.equal(calls[0].args.p_source_id, id);
  kind = "course-run";
  assert.equal((await course(request({ session_date: "2026-12-02" }), { params: Promise.resolve({ id }) })).status, 200);
  assert.equal(calls[1].args.p_session_date, "2026-12-02");
  fail = true;
  assert.notEqual((await course(request({ session_date: "2026-12-02" }), { params: Promise.resolve({ id }) })).status, 200);
  fail = false;
});
test("private check-in rechecks the live waiver and never writes an auth-user ID for the coach", async () => {
  kind = "private-booking";
  signed = false;
  const before = calls.length;
  assert.equal((await privatePlace(request({ checked_in: true }), { params: Promise.resolve({ placeId: id }) })).status, 409);
  assert.equal(calls.length, before);
  signed = true;
  assert.equal((await privatePlace(request({ checked_in: true }), { params: Promise.resolve({ placeId: id }) })).status, 200);
  const call = calls.at(-1)!;
  assert.equal(call.name, "mem_eccp_record_checkin");
  assert.equal("p_staff_user_id" in call.args, false);
  authorised = false;
  assert.equal((await privatePlace(request({ checked_in: false }), { params: Promise.resolve({ placeId: id }) })).status, 401);
});
