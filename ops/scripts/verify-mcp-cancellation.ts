import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, next) {
    return next(/^next\\/[a-z-]+$/.test(specifier) && specifier !== 'next/server' ? specifier + '.js' : specifier, context);
  }
`), import.meta.url);
const session = '00000000-0000-4000-8000-000000000001';
const previewId = '00000000-0000-4000-8000-000000000002';
let bookings: Record<string, unknown>[] = [];
let preview: { input: Record<string, unknown>; result: Record<string, unknown> } | null = null;
let executions: Record<string, unknown>[] = [];
const subscriber = { account_id: 'household', status: 'confirmed', source: 'member', price_paid_pence: 0, credit_applied_pence: 0, stripe_payment_intent_id: null };
mock.module('server-only', { namedExports: {} });
mock.module('next/server', { namedExports: { NextResponse: { json: (body: unknown, options?: ResponseInit) => Response.json(body, options) } } });
mock.module('@/lib/mcp/actions', { namedExports: {
  PREVIEW_TTL_MINUTES: 10, SENDS_PER_HOUR: 5, MAX_RECIPIENTS_PER_SEND: 300, CREDITS_PER_HOUR: 10, CANCELS_PER_HOUR: 3,
  RESCHEDULES_PER_HOUR: 5, MAX_REFUND_PENCE: 50000, MAX_CREDIT_PENCE: 20000, messageFingerprint: () => 'x',
  logAction: async (_c: unknown, tool: string, input: Record<string, unknown>, result: Record<string, unknown>) => {
    if (tool === 'preview_cancel_session') preview = { input, result };
    return previewId;
  },
  findPreview: async (_c: unknown, id: string) => id === previewId ? preview : null,
  actionsInLastHour: async () => 0,
} });
mock.module('@/lib/occurrence-cancel', { namedExports: { cancelOccurrence: async (_id: string, input: Record<string, unknown>) => {
  executions.push(input); return Response.json({ ok: true });
} } });
mock.module('@/lib/supabase/service', { namedExports: { createServiceClient: () => ({ from: (table: string) => {
  let head = false;
  const q = {
    select: (_s: string, opts?: { head?: boolean }) => { head = !!opts?.head; return q; },
    eq: () => q, in: () => q,
    maybeSingle: async () => ({ data: { offering_id: 'offering', starts_at: '2030-12-07T14:00:00Z', ends_at: '2030-12-07T15:00:00Z', status: 'scheduled', offering: { title: 'Example session' } }, error: null }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(table === 'mem_bookings'
      ? { data: head ? null : bookings, count: bookings.filter(b => b.status === 'confirmed').length, error: null }
      : { data: [], error: null }).then(resolve),
  };
  return q;
} }) } });
const { TOOLS } = await import('@/lib/mcp/tools') as unknown as {
  TOOLS: Record<string, { input: { parse: (args: unknown) => unknown }; run: (args: unknown, caller: unknown) => Promise<Record<string, unknown>> }>;
};
const caller = { user: { id: 'staff', email: 'staff@example.test' }, role: 'admin', clientId: null };
const run = (name: string, args: unknown) => TOOLS[name].run(TOOLS[name].input.parse(args), caller);
function reset() { bookings = []; preview = null; executions = []; }

test('closure preview refuses paid, credit-note and payment-pending bookings without approving a cancellation', async () => {
  for (const values of [
    { price_paid_pence: 1500 }, { credit_applied_pence: 1500 },
    { status: 'pending_payment', price_paid_pence: 1500 }, { stripe_payment_intent_id: 'pi_fixture' },
  ]) {
    reset(); bookings = [{ ...subscriber, ...values }];
    await assert.rejects(run('preview_cancel_session', { session_id: session, outcome: 'closure' }), /Refund everyone or Credit everyone/);
    assert.equal(preview, null); assert.deepEqual(executions, []);
  }
});

test('a free/subscriber preview reports no tender at risk and execution uses its stored outcome', async () => {
  reset(); bookings = [subscriber];
  const result = await run('preview_cancel_session', { session_id: session, outcome: 'closure', reason: 'Planned break' });
  assert.equal(result.protected_bookings, 0); assert.equal(result.protected_value_pence, 0);
  assert.equal(result.subscriber_bookings, 1); assert.equal(result.compensation, 'No refund or credit note');
  assert.equal(result.sessions_in_month, null);
  await run('cancel_session', { preview_id: previewId, expected_bookings: 1, outcome: 'refund' });
  assert.equal(executions.length, 1); assert.equal(executions[0].outcome, 'closure');
  assert.equal(executions[0].reason, 'Planned break');
});

test('cancellation requires the previewed count and refuses a changed booking count', async () => {
  reset(); bookings = [subscriber];
  await assert.rejects(run('cancel_session', { preview_id: previewId, expected_bookings: 1 }), /No cancellation preview/);
  await run('preview_cancel_session', { session_id: session, outcome: 'closure' });
  await assert.rejects(run('cancel_session', { preview_id: previewId, expected_bookings: 2 }), /preview showed/);
  bookings.push({ ...subscriber, account_id: 'other' });
  await assert.rejects(run('cancel_session', { preview_id: previewId, expected_bookings: 1 }), /Bookings changed/);
  assert.equal(executions.length, 0);
});

test('gift and code tickets remain free places rather than subscription reservations', async () => {
  reset(); bookings = [{ ...subscriber, subscriber_gift: true }, { ...subscriber, discount_code_id: 'discount' }];
  const result = await run('preview_cancel_session', { session_id: session, outcome: 'credit' });
  assert.equal(result.subscriber_bookings, 0); assert.equal(result.free_bookings, 2);
  assert.equal(result.sessions_in_month, null); assert.equal(result.credit_for_paid_pence, 0);
});
