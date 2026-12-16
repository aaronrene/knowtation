import assert from 'node:assert/strict';
import test from 'node:test';
import { mutateBillingDb, saveBillingDb } from '../hub/gateway/billing-store.mjs';

test('conditional billing writes preserve a concurrent subscription change and reject blind replacement', async t => {
  // Another function instance updates the subscription between the first read and write.
  let stored = { users:{}, processed_events:[] };
  let revision = 0;
  let calls = 0;
  const key = 'billing-db-v1';
  const store = {
    async getWithMetadata(requested) {
      assert.equal(requested, key);
      return { data:structuredClone(stored), etag:String(revision) };
    },
    async setJSON(requested, data, condition) {
      assert.equal(requested, key);
      if (++calls === 1) {
        stored.users.customer = { stripe_subscription_id:'sub_new' };
        revision++;
      }
      if (condition.onlyIfMatch !== String(revision)) return { modified:false };
      stored = structuredClone(data);
      revision++;
      return { modified:true };
    },
  };
  globalThis.__knowtation_gateway_blob = store;
  t.after(() => { delete globalThis.__knowtation_gateway_blob; });
  await mutateBillingDb(db => db.processed_events.push('evt_fixture'));
  assert.equal(calls, 2);
  assert.equal(stored.users.customer.stripe_subscription_id, 'sub_new');
  assert.deepEqual(stored.processed_events, ['evt_fixture']);
  await assert.rejects(saveBillingDb({ users:{}, processed_events:[] }), /conditional mutation/);
  assert.equal(stored.users.customer.stripe_subscription_id, 'sub_new');
});

test('the same paid checkout delivered to two gateway instances credits the account once', async t => {
  const { getStripe, stripeWebhookHandler } = await import('../hub/gateway/billing-stripe.mjs');
  const secret = 'whsec_local_concurrent_fixture';
  const savedKey = process.env.STRIPE_SECRET_KEY;
  const savedSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_SECRET_KEY = 'sk_test_local_concurrent_fixture';
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  t.after(() => {
    if (savedKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = savedKey;
    if (savedSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = savedSecret;
    delete globalThis.__knowtation_gateway_blob;
  });

  const fixture = { users: {}, processed_events: [] };
  let stored = fixture;
  let writes = 0;
  globalThis.__knowtation_gateway_blob = {
    async get() { return structuredClone(fixture); },
    async getWithMetadata() { return { data: structuredClone(stored), etag: String(writes) }; },
    async setJSON(_key, data, condition) {
      assert.equal(condition.onlyIfMatch, String(writes));
      if (writes++ === 0) {
        // The other instance wins the write with this same event.
        stored = structuredClone(data);
        return { modified: false };
      }
      stored = structuredClone(data);
      return { modified: true };
    },
  };
  const payload = JSON.stringify({ type: 'checkout.session.completed', id: 'evt_fixture',
    data: { object: { id: 'cs_fixture', mode: 'payment', customer: 'cus_fixture',
      metadata: { user_id: 'google:fixture', price_id: 'price_fixture', credits_cents: '500' } } } });
  const stripe = await getStripe();
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const req = { headers: { 'stripe-signature': signature }, body: Buffer.from(payload) };
  assert.deepEqual(await stripeWebhookHandler(req, { json: body => body }), { received: true });
  assert.deepEqual(stored.processed_events, ['evt_fixture']);
  assert.equal(stored.users['google:fixture'].addon_cents, 500);
  assert.equal(writes, 2);
});
