import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getStripe, refreshUsagePeriodIfNeeded, stripeWebhookHandler } from '../hub/gateway/billing-stripe.mjs';
import { loadBillingDb, mutateBillingDb, resetMonthlyTokensIfNeeded, saveBillingDb } from '../hub/gateway/billing-store.mjs';
import { handleBillingSummary } from '../hub/gateway/billing-http.mjs';

const owner = 'google:renewal-fixture';
const customer = 'cus_renewal_fixture';
const subscription = 'sub_renewal_fixture';
const secret = 'whsec_renewal_fixture';
const october = Date.UTC(2026, 9, 28) / 1000;
const november = Date.UTC(2026, 10, 28) / 1000;
const december = Date.UTC(2026, 11, 28) / 1000;
const iso = seconds => new Date(seconds * 1000).toISOString();

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kt-stripe-renewal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({
    KNOWTATION_BILLING_DB_PATH: path.join(dir, 'billing.json'),
    STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_SECRET_KEY: 'sk_test_renewal_fixture',
    STRIPE_PRICE_PLUS: 'price_plus_fixture',
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  await saveBillingDb({ processed_events: [], users: { [owner]: {
    tier: 'plus', stripe_customer_id: customer, stripe_subscription_id: subscription,
    period_start: iso(october), period_end: iso(november), monthly_used_cents: 123,
    monthly_searches_used: 3, pack_indexing_tokens_balance: 10,
  } } });
  const stripe = await getStripe();
  const sub = {
    id: subscription, customer, status: 'active',
    items: { data: [{ price: { id: 'price_plus_fixture' } }] },
  };
  const retrieve = t.mock.method(stripe.subscriptions, 'retrieve', async () => sub);
  const read = async () => (await loadBillingDb()).users[owner];
  async function deliver(type, object, id, expectedStatus = 200) {
    const payload = JSON.stringify({ id, type, data: { object } });
    const req = { headers: { 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret }) },
      body: Buffer.from(payload) };
    const res = { status(code) { this.code = code; return this; }, json(body) { return body; } };
    const result = await stripeWebhookHandler(req, res);
    assert.equal(res.code ?? 200, expectedStatus);
    if (expectedStatus === 200) assert.equal(result.received, true);
    return result;
  }
  return { sub, retrieve, read, deliver };
}

for (const shape of ['Acacia', 'Basil']) {
  test(shape + ' renewal advances the bound account once and preserves usage on retries', async t => {
    const { sub, retrieve, read, deliver } = await fixture(t);
    const period = { current_period_start: november, current_period_end: december };
    const invoice = { id: 'in_current', customer, lines: { data: [{ period: { start: 1, end: 2 } }] } };
    if (shape === 'Basil') {
      Object.assign(sub.items.data[0], period);
      invoice.parent = { type: 'subscription_details', subscription_details: { subscription } };
    } else {
      Object.assign(sub, period);
      invoice.subscription = subscription;
    }
    // Exercise opposite delivery orders across the two API versions.
    const events = [['invoice.paid', invoice], ['customer.subscription.updated', { id: subscription }]];
    if (shape === 'Acacia') events.reverse();
    await deliver(...events[0], 'evt_first');
    const first = await read();
    assert.equal(first.period_start, iso(november));
    assert.equal(first.period_end, iso(december));
    assert.equal(first.monthly_used_cents, 0);
    assert.equal(first.monthly_searches_used, 0);
    assert.equal(first.pack_indexing_tokens_balance, 10);
    await mutateBillingDb(db => { db.users[owner].monthly_used_cents = 15; });
    await deliver(...events[1], 'evt_second');
    assert.equal((await deliver(...events[1], 'evt_second')).duplicate, true);
    await deliver('invoice.paid', { ...invoice, id: 'in_older_paid_late' }, 'evt_older_paid_late');
    assert.equal((await read()).monthly_used_cents, 15);
    assert.equal((await read()).period_end, iso(december));
    assert.equal(retrieve.mock.callCount(), 3);
  });
}

test('invoices for another customer, a replaced subscription, or a one-time item leave usage intact', async t => {
  const { read, deliver, retrieve } = await fixture(t);
  for (const [id, billingCustomer, linked] of [
    ['other_customer', 'cus_other', subscription],
    ['replaced', customer, 'sub_previous'],
    ['standalone', customer, null],
  ]) {
    const parent = linked ? { type: 'subscription_details', subscription_details: { subscription: linked } } : null;
    await deliver('invoice.paid', { id, customer: billingCustomer, parent }, 'evt_' + id);
    await deliver('invoice.paid', { id, customer: billingCustomer, subscription: linked }, 'evt_legacy_' + id);
  }
  assert.equal(retrieve.mock.callCount(), 0);
  assert.equal((await read()).monthly_used_cents, 123);
  assert.equal((await read()).period_end, iso(november));
});

test('a legacy pack checkout credits its purchaser and preserves the subscription customer for renewals', async t => {
  const { sub, read, deliver } = await fixture(t);
  await deliver('checkout.session.completed', {
    id: 'cs_pack', mode: 'payment', customer: 'cus_created_by_pack_checkout',
    metadata: { user_id: owner, price_id: 'price_pack_fixture', credits_cents: '500' },
  }, 'evt_pack');
  assert.equal((await read()).addon_cents, 500);
  assert.equal((await read()).stripe_customer_id, customer);
  Object.assign(sub.items.data[0], { current_period_start: november, current_period_end: december });
  await deliver('invoice.paid', { id: 'in_renewal', customer, subscription }, 'evt_after_pack');
  assert.equal((await read()).period_end, iso(december));
});

async function expiredAccount(t) {
  const result = await fixture(t);
  const day = 86400;
  const now = Math.floor(Date.now() / 1000);
  const staleEnd = iso(now - 90 * day);
  const start = now - 3 * day;
  const end = now + 27 * day;
  result.sub.metadata = { user_id: owner };
  Object.assign(result.sub.items.data[0], { current_period_start: start, current_period_end: end });
  await mutateBillingDb(db => {
    Object.assign(db.users[owner], { period_start: iso(now - 120 * day), period_end: staleEnd });
  });
  return { ...result, start, end, staleEnd };
}

async function summary(uid = owner, query = {}) {
  return handleBillingSummary({ query }, { json: value => value }, () => uid);
}

test('opening Billing repairs a missed renewal once; other usage paths preserve the expired date', async t => {
  const { sub, retrieve, read, end, start, staleEnd } = await expiredAccount(t);
  // Older subscriptions with a unique binding can predate subject metadata.
  delete sub.metadata;
  await resetMonthlyTokensIfNeeded(owner);
  assert.equal((await read()).period_end, staleEnd);
  assert.equal((await read()).monthly_searches_used, 3);
  const first = await summary();
  assert.equal(first.tier, 'plus');
  assert.equal(first.period_start, iso(start));
  assert.equal(first.period_end, iso(end));
  assert.equal(first.renewal_unverified, false);
  assert.equal(first.monthly_used_cents, 0);
  assert.equal(first.pack_indexing_tokens_balance, 10);
  await mutateBillingDb(db => { db.users[owner].monthly_used_cents = 5; });
  assert.equal((await summary()).monthly_used_cents, 5);
  assert.equal((await summary('google:free')).has_active_subscription, false);
  assert.deepEqual(retrieve.mock.calls.map(call => call.arguments[0]), [subscription]);
});

test('missing and invalid stored paid periods are verified without resetting usage of uncertain age', async t => {
  const { retrieve, start, end } = await expiredAccount(t);
  for (const badEnd of [undefined, null, 'unreadable']) {
    await mutateBillingDb(db => {
      db.users[owner].period_end = badEnd;
      db.users[owner].period_start = iso(end + 86400);
    });
    const repaired = await summary();
    assert.equal(repaired.period_start, iso(start));
    assert.equal(repaired.period_end, iso(end));
    assert.equal(repaired.renewal_unverified, false);
    assert.equal(repaired.monthly_used_cents, 123);
  }
  await summary();
  assert.equal(retrieve.mock.callCount(), 3);
});

test('failure to verify a stale subscription preserves dates and usage, then a later good read repairs it', async t => {
  const { sub, retrieve, end, staleEnd } = await expiredAccount(t);
  for (const response of [
    async () => { throw Error('Stripe temporarily unavailable'); },
    async () => ({ ...sub, customer: 'cus_different' }),
    async () => ({ ...sub, id: 'sub_different' }),
    async () => ({ ...sub, metadata: { user_id: 'google:another' } }),
    async () => ({ ...sub, status: 'past_due' }),
    async () => ({ ...sub, items: { data: [] } }),
  ]) {
    retrieve.mock.mockImplementationOnce(response);
    const stored = await summary();
    assert.equal(stored.renewal_unverified, true);
    assert.equal(stored.tier, 'plus');
    assert.equal(stored.period_end, staleEnd);
    assert.equal(stored.monthly_used_cents, 123);
  }
  assert.equal((await summary()).period_end, iso(end));
});

test('a subscription change or conflicting owner during a Stripe read discards the stale repair', async t => {
  const { sub, retrieve, staleEnd } = await expiredAccount(t);
  retrieve.mock.mockImplementationOnce(async () => {
    await mutateBillingDb(db => { db.users['google:another'] = { stripe_customer_id: customer }; });
    return sub;
  });
  assert.equal((await summary()).renewal_unverified, true);
  await summary();
  assert.equal(retrieve.mock.callCount(), 1);
  await mutateBillingDb(db => { delete db.users['google:another']; });
  retrieve.mock.mockImplementationOnce(async () => {
    await mutateBillingDb(db => { db.users[owner].stripe_subscription_id = 'sub_replacement'; });
    return sub;
  });
  assert.equal((await summary()).period_end, staleEnd);
  const current = (await loadBillingDb()).users[owner];
  assert.equal(current.stripe_subscription_id, 'sub_replacement');
  assert.equal(current.monthly_used_cents, 123);
});

test('a subscription checkout grants access only to the consistent Hub owner and price', async t => {
  const { sub, deliver } = await fixture(t);
  const buyer = 'google:second-fixture';
  const session = {
    id: 'cs_owner', mode: 'subscription', subscription: 'sub_new', customer: 'cus_new',
    metadata: { user_id: buyer }, client_reference_id: buyer,
    customer_details: { email: 'billing-contact@example.test' },
  };
  const event = 'checkout.session.completed';
  Object.assign(sub, { id: session.subscription, customer: session.customer, metadata: { user_id: buyer } });
  Object.assign(sub.items.data[0], { current_period_start: november, current_period_end: december });
  const before = (await loadBillingDb()).users;
  for (const field of ['client_reference_id', 'customer']) {
    await deliver(event, { ...session, [field]: 'other' }, 'evt_mismatch', 500);
  }
  sub.metadata.user_id = owner;
  await deliver(event, session, 'evt_mismatch', 500);
  sub.metadata.user_id = buyer;
  sub.customer = customer;
  await deliver(event, { ...session, customer }, 'evt_mismatch', 500);
  sub.customer = session.customer;
  assert.deepEqual((await loadBillingDb()).users, before);
  assert.equal((await loadBillingDb()).processed_events.includes('evt_mismatch'), false);

  sub.items.data[0].price.id = 'price_other_project';
  await deliver(event, session, 'evt_other_project');
  assert.deepEqual((await loadBillingDb()).users, before);
  sub.items.data[0].price.id = 'price_plus_fixture';
  await deliver(event, session, 'evt_mismatch');
  assert.equal((await loadBillingDb()).users[buyer].tier, 'plus');
  assert.deepEqual((await loadBillingDb()).users[owner], before[owner]);
  assert.equal((await deliver(event, session, 'evt_mismatch')).duplicate, true);
});


test('Billing recovers a preexisting cancellation, keeps Plus, and verifies portal changes on Refresh', async t => {
  const { sub, retrieve, end, start } = await expiredAccount(t);
  Object.assign(sub, { cancel_at_period_end: true, cancel_at: null });
  await mutateBillingDb(db => {
    Object.assign(db.users[owner], { period_start: iso(start), period_end: iso(end) });
  });
  const scheduled = await summary();
  assert.equal(scheduled.tier, 'plus');
  assert.equal(scheduled.scheduled_end_at, iso(end));
  assert.equal(scheduled.renewal_unverified, false);
  assert.equal(scheduled.monthly_used_cents, 123);
  await summary();
  assert.equal(retrieve.mock.callCount(), 1);
  sub.cancel_at_period_end = false;
  retrieve.mock.mockImplementationOnce(async () => { throw Error('temporarily unavailable'); });
  assert.equal((await summary(owner, { refresh: '1' })).renewal_unverified, true);
  const resumed = await summary(owner, { refresh: '1' });
  assert.equal(resumed.scheduled_end_at, null);
  assert.equal(resumed.renewal_unverified, false);
  assert.equal(resumed.tier, 'plus');
});

test('verified subscription updates apply the current custom cancellation date and remove it on reactivation', async t => {
  const { sub, deliver, read, end } = await expiredAccount(t);
  sub.cancel_at = end - 86400;
  await deliver('customer.subscription.updated', { id: subscription }, 'evt_schedule');
  assert.equal((await read()).scheduled_end_at, iso(sub.cancel_at));
  sub.cancel_at = null;
  await deliver('customer.subscription.updated', { id: subscription, cancel_at_period_end: true }, 'evt_late_schedule');
  const active = await summary();
  assert.equal(active.scheduled_end_at, null);
  assert.equal(active.renewal_unverified, false);
});

test('first usage after a scheduled end recovers a missed deletion without erasing purchased balances', async t => {
  const { sub, retrieve, read } = await expiredAccount(t);
  sub.status = 'canceled';
  await mutateBillingDb(db => {
    Object.assign(db.users[owner], { scheduled_end_at: iso(Math.floor(Date.now() / 1000) - 1),
      addon_cents: 600, pack_consolidation_passes_balance: 3 });
  });
  await refreshUsagePeriodIfNeeded(owner);
  const ended = await read();
  assert.equal(ended.tier, 'free');
  assert.equal(ended.stripe_subscription_id, null);
  assert.equal(ended.stripe_customer_id, customer);
  assert.equal(ended.scheduled_end_at, null);
  assert.equal(ended.pack_indexing_tokens_balance, 10);
  assert.equal(ended.pack_consolidation_passes_balance, 3);
  assert.equal(ended.addon_cents, 600);
  assert.equal(ended.monthly_used_cents, 0);
  assert.equal(retrieve.mock.callCount(), 1);
});


test('a late paid read during deletion preserves the Free base plan and independent staff access', async t => {
  const { sub, retrieve, deliver, start, end } = await expiredAccount(t);
  await mutateBillingDb(db => {
    Object.assign(db.users[owner], { period_start: iso(start), period_end: iso(end),
      internal_pro: true, internal_pro_history: [{ action: 'grant', actor: 'admin' }] });
  });
  retrieve.mock.mockImplementationOnce(async () => {
    await deliver('customer.subscription.deleted', { id: subscription, customer }, 'evt_ended_during_read');
    return sub;
  });
  const result = await summary();
  assert.equal(result.billing_tier, 'free');
  assert.equal(result.tier, 'pro');
  assert.equal(result.monthly_included_effective_cents, 2500);
  assert.equal(result.has_active_subscription, false);
  assert.equal(result.scheduled_end_at, null);
  assert.equal(result.pack_indexing_tokens_balance, 10);
});
