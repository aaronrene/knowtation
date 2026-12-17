import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getStripe, stripeWebhookHandler } from '../hub/gateway/billing-stripe.mjs';
import { loadBillingDb, saveBillingDb } from '../hub/gateway/billing-store.mjs';

test('terminal Stripe deliveries affect only the subscription still bound to the customer', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kt-billing-replacement-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = 'whsec_local_fixture';
  const fixtureEnv = { KNOWTATION_BILLING_DB_PATH: path.join(dir, 'billing.json'),
    STRIPE_WEBHOOK_SECRET: secret, STRIPE_SECRET_KEY: 'sk_test_local_fixture' };
  for (const [key, value] of Object.entries(fixtureEnv)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const stripe = await getStripe();
  const userId = 'google:fixture';
  const customer = 'cus_fixture';
  const activeId = 'sub_replacement';
  await saveBillingDb({ users: { [userId]: { stripe_customer_id: customer,
    stripe_subscription_id: activeId, tier: 'pro', monthly_included_cents: 2500 } }, processed_events: [] });
  t.mock.method(stripe.subscriptions, 'retrieve', async id => ({ id, customer, status: 'canceled' }));

  async function deliver(type, id, eventId) {
    const payload = JSON.stringify({ id: eventId, type, data: { object: { id, customer } } });
    const sig = stripe.webhooks.generateTestHeaderString({ payload, secret });
    const req = { headers: { 'stripe-signature': sig }, body: Buffer.from(payload) };
    const res = { json: body => body };
    assert.deepEqual(await stripeWebhookHandler(req, res), { received: true });
    return (await loadBillingDb()).users[userId];
  }

  for (const type of ['customer.subscription.deleted', 'customer.subscription.updated']) {
    const user = await deliver(type, 'sub_old', 'evt_old_' + type);
    assert.equal(user.stripe_subscription_id, activeId);
    assert.equal(user.tier, 'pro');
    assert.equal(user.monthly_included_cents, 2500);
  }
  const ended = await deliver('customer.subscription.deleted', activeId, 'evt_current');
  assert.equal(ended.stripe_subscription_id, null);
  assert.equal(ended.tier, 'free');
  assert.equal(ended.monthly_included_cents, 300);
});
