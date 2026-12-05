import { test } from "node:test";
import assert from "node:assert/strict";
import { registerSource, registerGrant, registerAccessEnabled, opaqueCode, ECCP_ORIGIN } from "../../src/lib/eccp-register-rules.ts";
import { openRegister } from "../../src/lib/eccp-register-open.ts";

const id = "11111111-1111-4111-8111-111111111111";
const code = "x".repeat(43);
const grant = () => ({ schemaVersion: 1, grantId: id, coachId: id, sourceKey: `occurrence:${id}`, expiresAt: new Date(Date.now() + 60000).toISOString(), token: "y".repeat(43) });
const request = (body: string, origin = ECCP_ORIGIN, contentType = "application/x-www-form-urlencoded") => new Request("https://members.example/open", { method: "POST", headers: { Origin: origin, "Content-Type": contentType }, body });

test("feature is disabled unless explicitly enabled", () => {
  assert.equal(registerAccessEnabled({}), false);
  assert.equal(registerAccessEnabled({ MEMBERS_ECCP_REGISTERS_ENABLED: "true" }), true);
});
test("source keys support occurrence, private booking and one valid course date only", () => {
  assert.deepEqual(registerSource(`occurrence:${id}`), { kind: "occurrence", id });
  assert.deepEqual(registerSource(`private-booking:${id}`), { kind: "private-booking", id });
  assert.deepEqual(registerSource(`course-run:${id}:2026-12-02`), { kind: "course-run", id, date: "2026-12-02" });
  for (const source of [`course-run:${id}:2026-02-30`, `course-run:${id}`, `occurrence:${id}:2026-12-02`, `school:${id}`, `private-booking:${id}:extra`, "../../admin", `occurrence:not-a-uuid`]) assert.equal(registerSource(source), null);
});
test("grants require a valid identity, scope, schema and bounded expiry", () => {
  assert.ok(registerGrant(grant()));
  for (const data of [{}, { ...grant(), schemaVersion: 2 }, { ...grant(), coachId: "not-a-coach" }, { ...grant(), sourceKey: "all-registers" },
    { ...grant(), expiresAt: new Date(Date.now() - 1).toISOString() }, { ...grant(), expiresAt: new Date(Date.now() + 13 * 3600000).toISOString() }]) assert.equal(registerGrant(data), null);
  assert.equal(opaqueCode("short"), false);
  assert.equal(opaqueCode("https://example.test?credential=secret"), false);
});
test("disabled, wrong origin, duplicate fields, wrong content type and malformed codes never exchange", async () => {
  let calls = 0;
  const exchange = async () => { calls++; return grant(); };
  assert.equal((await openRegister(request(`code=${code}`), { enabled: () => false, exchange })).status, 404);
  for (const req of [request(`code=${code}`, "https://evil.example"), request(`code=${code}&code=${code}`), request(`code=${code}&sourceKey=anything`), request("code=short"), request(`code=${code}`, ECCP_ORIGIN, "application/json")])
    assert.notEqual((await openRegister(req, { enabled: () => true, exchange })).status, 303);
  assert.equal(calls, 0);
});
test("valid handoff returns a clean fixed destination and a bounded cookie lifetime", async () => {
  const data = grant();
  const result = await openRegister(request(`code=${code}`), { enabled: () => true, exchange: async supplied => { assert.equal(supplied, code); return data; } });
  assert.equal(result.status, 303);
  if (result.status === 303) {
    assert.equal(result.location, "https://members.empowrcic.org/coach-register");
    assert.equal(result.token, data.token);
    assert.ok(result.maxAge > 0 && result.maxAge <= 60);
    assert.equal(result.location.includes(code), false);
  }
});
test("replayed/refused/expired or malformed exchanges never establish access", async () => {
  for (const data of [null, {}, { ...grant(), token: "short" }, { ...grant(), expiresAt: "2020-01-01T00:00:00Z" }])
    assert.equal((await openRegister(request(`code=${code}`), { enabled: () => true, exchange: async () => data })).status, 403);
});
