import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultUserRecord, effectiveProductTier } from '../hub/gateway/billing-logic.mjs';
import { runBillingGate } from '../hub/gateway/billing-middleware.mjs';
import { loadBillingDb, mutateBillingDb, resetMonthlyTokensIfNeeded } from '../hub/gateway/billing-store.mjs';

const require = createRequire(new URL('../hub/gateway/package.json', import.meta.url));
const jwt = require('jsonwebtoken');
const owner = 'google:101';
const staff = 'google:202';

test('gateway owner can grant and revoke internal product access independently of billing', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kt-internal-pro-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = randomBytes(32).toString('hex');
  Object.assign(process.env, {
    SESSION_SECRET: secret, NETLIFY: '1', KNOWTATION_CONFIG_ISOLATION: '1', BILLING_ENFORCE: 'true',
    KNOWTATION_GATEWAY_DATA_DIR: dir, KNOWTATION_BILLING_DB_PATH: path.join(dir, 'billing.json'),
    HUB_ADMIN_USER_IDS: owner, STRIPE_SECRET_KEY: '',
  });
  const { app } = await import('../hub/gateway/server.mjs');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  function headers(sub, type = 'session') {
    const token = jwt.sign({ sub, type, role: 'admin' }, secret, { expiresIn: '4h' });
    return { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  }
  function update(action, actorHeaders = headers(owner), target = staff) {
    return fetch(base + '/api/v1/admin/billing/internal-pro', {
      method: 'POST', headers: actorHeaders, body: JSON.stringify({ action, user_id: target }),
    });
  }
  async function summary(sub) {
    const response = await fetch(base + '/api/v1/billing/summary', { headers: headers(sub) });
    assert.equal(response.status, 200);
    return response.json();
  }
  assert.equal((await update('grant', {})).status, 401);
  assert.equal((await update('grant', headers(staff))).status, 403);
  for (const type of ['agent_access', 'mcp_access', 'other']) {
    assert.ok([401, 403].includes((await update('grant', headers(owner, type))).status));
  }
  assert.equal((await update('grant', headers(owner), 'name@example.test')).status, 400);
  assert.equal((await update('grant')).status, 404);
  assert.equal((await summary(owner)).can_manage_internal_pro, true);
  assert.equal((await summary(staff)).can_manage_internal_pro, false);
  assert.equal((await update('upgrade')).status, 400);

  await mutateBillingDb(db => Object.assign(db.users[staff], {
    tier: 'plus', stripe_customer_id: 'cus_fixture', stripe_subscription_id: 'sub_fixture',
    period_start: new Date().toISOString(), period_end: new Date(Date.now() + 86400000).toISOString(),
    addon_cents: 77, pack_indexing_tokens_balance: 1000, pack_consolidation_passes_balance: 7,
    monthly_included_cents: 900, monthly_used_cents: 100, monthly_searches_used: 11,
  }));
  const before = (await loadBillingDb()).users[staff];
  const responses = await Promise.all([update('grant'), update('grant')]);
  for (const res of responses) {
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { user_id: staff, internal_pro: true });
  }
  const granted = (await loadBillingDb()).users[staff];
  for (const [key, value] of Object.entries(before)) assert.deepEqual(granted[key], value, key);
  assert.equal(granted.internal_pro_history.length, 1);
  assert.equal(granted.internal_pro_history[0].actor, owner);
  assert.ok(Number.isFinite(Date.parse(granted.internal_pro_history[0].at)));
  const paid = await summary(staff);
  assert.equal(paid.tier, 'pro');
  assert.equal(paid.billing_tier, 'plus');
  assert.equal(paid.has_active_subscription, true);
  assert.equal(paid.monthly_included_effective_cents, 2500);
  assert.equal(paid.monthly_searches_included, null);
  assert.equal(paid.note_cap, null);
  assert.equal(paid.monthly_consolidation_jobs_included, 300);

  // A base-plan change during a grant takes effect when the grant is revoked.
  await mutateBillingDb(db => Object.assign(db.users[staff], {
    tier: 'free', stripe_subscription_id: null, period_start: null, period_end: null,
    monthly_used_cents: 301, monthly_included_cents: 300,
  }));
  const accessOnly = await summary(staff);
  assert.equal(accessOnly.billing_tier, 'free');
  assert.equal(accessOnly.has_active_subscription, false);
  const req = { method: 'POST', path: '/api/v1/notes' };
  let denied;
  const res = { status(code) { assert.equal(code, 402); return this; }, json(result) { denied = result; } };
  const noteCount = { getNoteCount: async () => 220 };
  assert.equal(await runBillingGate(req, res, () => staff, noteCount), true);
  assert.equal((await loadBillingDb()).users[staff].addon_cents, 77);
  assert.equal((await update('revoke')).status, 200);
  assert.equal((await update('revoke')).status, 200);
  const revoked = await summary(staff);
  assert.equal(revoked.tier, 'free');
  assert.equal(revoked.note_cap, 200);
  assert.equal(revoked.has_active_subscription, false);
  assert.equal(await runBillingGate(req, res, () => staff, noteCount), false);
  assert.equal(denied.code, 'STORAGE_QUOTA_EXCEEDED');
  const record = (await loadBillingDb()).users[staff];
  assert.deepEqual(record.internal_pro_history.map(row => row.action), ['grant', 'revoke']);
  assert.equal(record.pack_consolidation_passes_balance, 7);
  assert.equal(record.pack_indexing_tokens_balance, 1000);

  // A grant without Stripe dates receives a fresh usage allowance each calendar month.
  await update('grant');
  await mutateBillingDb(db => Object.assign(db.users[staff], {
    internal_pro_usage_month: '2000-01', monthly_consolidation_jobs_used: 300,
  }));
  await resetMonthlyTokensIfNeeded(staff);
  const reset = (await loadBillingDb()).users[staff];
  assert.equal(reset.monthly_consolidation_jobs_used, 0);
  assert.equal(reset.period_end, null);
  assert.equal(reset.addon_cents, 77);
  await mutateBillingDb(db => Object.assign(db.users[staff], {
    period_end: '2001-01-31T00:00:00.000Z', monthly_searches_used: 10,
  }));
  await resetMonthlyTokensIfNeeded(staff);
  const current = (await loadBillingDb()).users[staff];
  assert.ok(Date.parse(current.period_start) <= Date.now());
  assert.ok(Date.parse(current.period_end) > Date.now());
  await mutateBillingDb(db => { db.users[staff].monthly_searches_used = 1; });
  await resetMonthlyTokensIfNeeded(staff);
  assert.equal((await loadBillingDb()).users[staff].monthly_searches_used, 1);
  assert.equal(effectiveProductTier(defaultUserRecord('google:303')), 'beta');
});
