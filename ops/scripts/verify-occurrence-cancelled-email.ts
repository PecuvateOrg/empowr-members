// Pins what the Empowr-cancelled-the-date email says for free places
// (subscriber gifts, 100% codes): never "£0 of account credit".
import { test, mock } from "node:test";
import assert from "node:assert/strict";
const base = { offeringTitle: "MoveWell", when: "Sat 3 Oct, 10:00", participantNames: ["Sam"] };

mock.module("server-only", { namedExports: {} });
const { buildOccurrenceCancelledEmail } = await import("@/lib/emails/occurrence-cancelled");

test("Empowr cancelling a free place says nothing was charged, never £0 credit", () => {
  for (const outcome of [
    { kind: "credit" as const, amountPence: 0, expiresOn: "2027-11-28" },
    { kind: "refund" as const, amountPence: 0 },
  ]) {
    const { html } = buildOccurrenceCancelledEmail({ ...base, outcome, freePlaces: true });
    assert.match(html, /Nothing was charged for this place/);
    assert.doesNotMatch(html, /£0/);
    assert.doesNotMatch(html, /Credited|Refunded|expires on/);
  }
});

test("Empowr cancelling a paid place still states the credit and its expiry", () => {
  const { html } = buildOccurrenceCancelledEmail({ ...base, outcome: { kind: "credit", amountPence: 500, expiresOn: "2027-11-28" } });
  assert.match(html, /£5/);
  assert.match(html, /Credited/);
  assert.match(html, /expires on/);
});

test("a £0 subscription session is not called free (no flag, no 'nothing was charged')", () => {
  const { html } = buildOccurrenceCancelledEmail({ ...base, outcome: { kind: "refund", amountPence: 0 } });
  assert.doesNotMatch(html, /Nothing was charged/);
});

test("a part-discounted paid place keeps its refund row (freePlaces false)", () => {
  const { html } = buildOccurrenceCancelledEmail({ ...base, outcome: { kind: "refund", amountPence: 800 }, freePlaces: false });
  assert.match(html, /Refunded/);
  assert.match(html, /£8/);
  assert.doesNotMatch(html, /Nothing was charged/);
});
