// Who is asked "How are you finding Empowr Members?", and when (src/lib/checkin-rules.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CHECKIN_FACES, hasStaffDomain, shouldAsk, type CheckinFacts } from "../../src/lib/checkin-rules.ts";

const now = new Date("2027-03-01T12:00:00Z");
const daysAgo = (days: number, extraMs = 0) => new Date(now.getTime() - days * 86_400_000 + extraMs).toISOString();
const facts = (over: Partial<CheckinFacts> = {}): CheckinFacts => ({
  now,
  accountCreatedAt: daysAgo(100),
  hasQualifyingBooking: true,
  isStaff: false,
  lastAnsweredAt: null,
  lastClosedAt: null,
  ...over,
});

test("an established member with a booking is asked", () => {
  assert.equal(shouldAsk(facts()), true);
});

test("the account must be at least 14 days old", () => {
  assert.equal(shouldAsk(facts({ accountCreatedAt: daysAgo(14) })), true);
  assert.equal(shouldAsk(facts({ accountCreatedAt: daysAgo(14, 1000) })), false);
});

test("no booking and staff are never asked", () => {
  assert.equal(shouldAsk(facts({ hasQualifyingBooking: false })), false);
  assert.equal(shouldAsk(facts({ isStaff: true })), false);
});

test("after an answer, 90 days", () => {
  assert.equal(shouldAsk(facts({ lastAnsweredAt: daysAgo(90) })), true);
  assert.equal(shouldAsk(facts({ lastAnsweredAt: daysAgo(90, 1000) })), false);
});

test("after closing, 30 days", () => {
  assert.equal(shouldAsk(facts({ lastClosedAt: daysAgo(30) })), true);
  assert.equal(shouldAsk(facts({ lastClosedAt: daysAgo(30, 1000) })), false);
});

test("an older close does not cut an answer's wait short", () => {
  assert.equal(shouldAsk(facts({ lastAnsweredAt: daysAgo(40), lastClosedAt: daysAgo(60) })), false);
});

test("an unreadable date never prompts", () => {
  assert.equal(shouldAsk(facts({ accountCreatedAt: "" })), false);
  assert.equal(shouldAsk(facts({ lastClosedAt: "soon" })), false);
});

test("staff domains match the whole domain only", () => {
  assert.equal(hasStaffDomain("Someone@EmpowrCIC.org"), true);
  assert.equal(hasStaffDomain("someone@empowrcic.org.example"), false);
  assert.equal(hasStaffDomain("someone@example.test"), false);
});

test("five labelled faces scored 1 to 5", () => {
  assert.deepEqual(CHECKIN_FACES.map((f) => [f.score, f.label]), [
    [1, "Very unhappy"], [2, "Unhappy"], [3, "Okay"], [4, "Happy"], [5, "Very happy"],
  ]);
});

test("the rules import only the shared engine, nothing from the app", () => {
  const source = readFileSync(new URL("../../src/lib/checkin-rules.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\brequire\(|\bimport\s*(?:\(|["'])/);
  const from = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(from)], ["@pecuvate/analytics-engine"]);
});

const source = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");

test("the card hides while a waiver is being signed", () => {
  assert.match(source("components/account/HouseholdManager.tsx"), /<div data-signing-waiver[^>]*>\s*<WaiverForm/);
  assert.match(source("components/feedback/CheckinCard.tsx"), /\[body:has\(\[data-signing-waiver\]\)_&\]:hidden/);
});
