import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../src/package.json", import.meta.url));
// Existing src devDependency @electric-sql/pglite ^0.5.8 (also used by verify:subscriber-gifts).
const { PGlite } = require("@electric-sql/pglite");
const sql = name => readFileSync(new URL(`../sql/${name}.sql`, import.meta.url), "utf8");
const id = n => `'00000000-0000-4000-8000-${String(n).padStart(12, "0")}'`;

// .github/workflows/verify.yml discovers every verify:* script in src/package.json.
test("checkout applies selected dates before credits and rejects stale or expired quotes", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table mem_accounts(id uuid primary key);
      create table mem_offerings(id uuid primary key);
      create table mem_occurrences(id uuid primary key, offering_id uuid);
      create table mem_course_runs(like mem_occurrences);
      create table mem_bookings(
        id uuid primary key, account_id uuid, status text, expires_at timestamptz,
        stripe_checkout_session_id text, credit_applied_pence int, price_paid_pence int,
        occurrence_id uuid, course_run_id uuid
      );
    `);
    // The release gate applies the new file before the application switches to it.
    await db.exec(sql("members-discount-codes"));
    await db.exec(sql("discount-dates"));
    // A full baseline replay must stop at CREATE TABLE, before the old RPC.
    await assert.rejects(db.exec(sql("members-discount-codes")), { code: "42P07" });
    await db.exec("rollback");
    await db.exec(`
      insert into mem_accounts values (${id(1)});
      insert into mem_offerings values (${id(2)});
      insert into mem_occurrences values
        (${id(3)},${id(2)}), (${id(4)},${id(2)}), (${id(5)},${id(2)});
      insert into mem_discount_codes(code, kind, value, offering_id, occurrence_ids)
        values ('DATES', 'fixed', 200, ${id(2)}, array[${id(3)},${id(4)}]::uuid[]);
      insert into mem_occurrences values (${id(6)},${id(2)});
      insert into mem_course_runs values (${id(7)},${id(2)});
    `);
    const apply = (saving, total) => db.query(`
      select price_paid_pence, discount_code_id is not null as tagged
      from public.mem_apply_booking_discount(
        ${id(1)}, array(select id from mem_bookings), 'DATES', ${saving}, ${total}
      ) order by id
    `);
    for (const [kind, value, first, second] of [
      ["fixed", 200, 1300, 600],
      ["percentage", 10, 1350, 720],
      ["set_price", 1000, 1000, 800],
    ]) {
      await db.exec(`
        truncate mem_bookings;
        update mem_discount_codes set kind='${kind}', value=${value};
        insert into mem_bookings (id, account_id, status, expires_at, credit_applied_pence,
                                  price_paid_pence, occurrence_id, course_run_id)
          select id, ${id(1)}::uuid, 'pending_payment', now()+interval '1 hour', 0,
                 case when id=${id(4)} then 800 else 1500 end, id, null::uuid from mem_occurrences
          union all
          select id, ${id(1)}::uuid, 'pending_payment', now()+interval '1 hour', 0, 2000, null::uuid, id from mem_course_runs;
      `);
      const total = first + second + 5000;
      const saving = 7300 - total;
      await assert.rejects(apply(saving, total + 1), /mem_discount_changed/);
      const { rows } = await apply(saving, total);
      assert.deepEqual(rows.map(row => row.price_paid_pence), [first, second, 1500, 1500, 2000]);
      assert.deepEqual(rows.map(row => row.tagged), [true, second < 800, false, false, false]);
    }
    await db.exec("update mem_discount_codes set expires_at=now()");
    await assert.rejects(apply(500, 6800), /mem_discount_unavailable/);
  } finally {
    await db.close();
  }
});
