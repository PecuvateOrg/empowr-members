import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { cleanEvent, cleanText } from "../../src/lib/analytics-clean.ts";

const SITE = "https://members.empowrcic.org";
const ID = "00000000-0000-4000-8000-000000000001";
const LONG = "ab".repeat(32);

test("record IDs are hidden in every kind of address", () => {
  for (const [given, expected] of [
    [`${SITE}/ticket/${ID}`, `${SITE}/ticket/[hidden]`],
    [`/checkin/${ID}`, "/checkin/[hidden]"],
    [`/private-bookings/join/${LONG}`, "/private-bookings/join/[hidden]"],
    [`/private-bookings/setup/${LONG.toUpperCase()}`, "/private-bookings/setup/[hidden]"],
    [`/some-future-page/${ID}/edit`, "/some-future-page/[hidden]/edit"],
    [`transfer-${ID}`, "transfer-[hidden]"],
  ]) assert.equal(cleanText(given), expected);
});

test("public session and plan IDs are kept", () => {
  for (const p of [`/book/${ID}`, `/book/run/${ID}`, `/membership/${ID}`, "/sessions/skate-jam", "/book/confirmation"])
    assert.equal(cleanText(p), p);
});

test("only campaign tags survive in the query, and fragments go", () => {
  assert.equal(cleanText(`${SITE}/login?next=%2Fprivate-bookings%2Fjoin%2F${LONG}`), `${SITE}/login`);
  assert.equal(cleanText(`${SITE}/?a=1&utm_source=ig&code=x&utm_medium=social#k=v`), `${SITE}/?utm_source=ig&utm_medium=social`);
  assert.equal(cleanText(`${SITE}/sessions#k=v`), `${SITE}/sessions`);
  assert.equal(cleanText("/account-deletion/keep?id=1&t=abc_DEF-1"), "/account-deletion/keep");
});

test("whole events are cleaned, including nested values and keys", () => {
  const url = `${SITE}/ticket/${ID}?session_id=cs_x`;
  const event = {
    uuid: ID,
    event: "$autocapture",
    timestamp: new Date(0),
    properties: {
      token: "phc_example",
      distinct_id: ID,
      $session_id: ID,
      $current_url: url,
      $prev_pageview_pathname: `/ticket/${ID}`,
      $session_entry_url: url,
      $elements: [{ tag_name: "a", attr__href: `/ticket/${ID}`, attr__value: ID, nth_child: 1 }],
      $elements_chain: `a:attr__href="/ticket/${ID}"href="/ticket/${ID}"nth-child="1"`,
      $heatmap_data: { [url]: [{ x: 1 }] },
    },
    $set_once: { $initial_current_url: url },
  };
  const cleaned = cleanEvent(event)!;
  assert.equal(cleaned.uuid, ID);
  assert.equal(cleaned.properties.distinct_id, ID);
  assert.equal(cleaned.properties.$session_id, ID);
  assert.equal(cleaned.properties.token, "phc_example");
  assert.ok(cleaned.timestamp instanceof Date);
  assert.equal(cleaned.properties.$elements[0].nth_child, 1);
  assert.equal(cleaned.properties.$elements[0].attr__value, "[hidden]");
  const rest = JSON.stringify({ ...cleaned, uuid: "", properties: { ...cleaned.properties, distinct_id: "", $session_id: "" } });
  assert.ok(!rest.includes(ID), rest);
  assert.ok(!rest.includes("cs_x"), rest);
});

test("an event that cannot be cleaned is dropped", () => {
  const event = { get properties() { throw new Error("unreadable"); } };
  assert.equal(cleanEvent(event), null);
  assert.equal(cleanEvent(null), null);
});

test("the provider uses the cleaner and makes no flag request", () => {
  const provider = readFileSync(path.resolve(import.meta.dirname, "../../src/components/PostHogProvider.tsx"), "utf8");
  assert.match(provider, /before_send: cleanEvent/);
  assert.match(provider, /advanced_disable_feature_flags: true/);
});
