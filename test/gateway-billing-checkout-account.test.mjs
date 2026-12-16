import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(new URL('../hub/gateway/package.json', import.meta.url));
const jwt = require('jsonwebtoken');
const express = require('express');

test('ordinary checkout binds the purchase to the account displayed by the billing summary', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kt-checkout-account-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = randomBytes(32).toString('hex');
  const storage = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/v1/vaults' ? { vaults: [{ id: 'default', label: 'Default' }] } : {}));
  }).listen(0, '127.0.0.1');
  await once(storage, 'listening');
  t.after(async () => {
    storage.closeAllConnections();
    await new Promise(resolve => storage.close(resolve));
  });
  Object.assign(process.env, {
    SESSION_SECRET: secret, NETLIFY: '1', KNOWTATION_CONFIG_ISOLATION: '1',
    KNOWTATION_GATEWAY_DATA_DIR: dir, KNOWTATION_BILLING_DB_PATH: path.join(dir, 'billing.json'),
    GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture',
    CANISTER_URL: 'http://127.0.0.1:' + storage.address().port, BRIDGE_URL: '',
    STRIPE_PRICE_PACK_10: 'price_pack_fixture', STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_PRICE_PLUS: 'price_fixture',
  });
  const { app } = await import('../hub/gateway/server.mjs');
  const { getStripe } = await import('../hub/gateway/billing-stripe.mjs');
  const stripe = await getStripe();
  const create = t.mock.method(stripe.checkout.sessions, 'create', async () => ({ url: '/checkout-fixture' }));
  const site = express();
  site.use('/hub', express.static(fileURLToPath(new URL('../web/hub/', import.meta.url))));
  site.use(app);
  const server = site.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  function session(account) {
    return jwt.sign({ sub: account, name: 'Same display name', type: 'session', role: 'member' }, secret, { expiresIn: '4h' });
  }
  const headers = account => ({ authorization: 'Bearer ' + session(account), 'content-type': 'application/json' });
  function checkout(account, body) {
    return fetch(base + '/api/v1/billing/checkout', {
      method: 'POST', headers: headers(account), body: JSON.stringify({ tier: 'plus', ...body }),
    });
  }
  const buyer = 'google:1000';
  const other = 'github:2000';

  const login = await fetch(base + '/auth/login?provider=google', { redirect: 'manual' });
  assert.equal(login.status, 302);
  const google = new URL(login.headers.get('location'));
  assert.equal(google.searchParams.get('prompt'), 'select_account');
  assert.equal(google.searchParams.get('scope'), 'profile');
  for (const account of [buyer, other]) {
    const res = await fetch(base + '/api/v1/billing/summary', { headers: headers(account) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).account_id, account);
  }
  const changed = await checkout(other, { expected_account_id: buyer });
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, 'BILLING_ACCOUNT_CHANGED');
  assert.equal(create.mock.callCount(), 0);
  for (const [account, body] of [[buyer, { expected_account_id: buyer }], [other, {}]]) {
    assert.equal((await checkout(account, body)).status, 200);
    const [params] = create.mock.calls.at(-1).arguments;
    assert.equal(params.client_reference_id, account);
    assert.equal(params.subscription_data.metadata.user_id, account);
    assert.ok(params.custom_text.submit.message.includes(account));
  }

  await t.test('Chrome shows the same destination before sending the checkout request', {
    skip: process.env.KNOWTATION_HOSTED_SETTINGS_BROWSER_TEST !== '1',
  }, async () => {
    const { chromium } = await import(pathToFileURL(path.join(process.env.KNOWTATION_BROWSER_DEPS, 'node_modules/playwright-core/index.mjs')));
    const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking', '--disable-sync',
      '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await context.addInitScript(value => localStorage.setItem('hub_token', value), session(buyer));
      const page = await context.newPage();
      await page.goto(base + '/hub/');
      await page.locator('#hub-rail-settings:visible, #btn-settings:visible').first().click();
      await page.getByRole('tab', { name: 'Billing', exact: true }).click();
      await page.locator('#billing-account:visible').waitFor();
      assert.equal(await page.locator('#billing-account-id').textContent(), buyer);
      const submitted = page.waitForRequest(req => req.url() === base + '/api/v1/billing/checkout');
      await page.getByRole('button', { name: 'Get Plus' }).click();
      assert.equal((await submitted).postDataJSON().expected_account_id, buyer);
      await page.waitForURL(base + '/checkout-fixture');

      // A failed lookup must not label a purchaser as Free or leave a previous account visible.
      await context.route('**/billing/summary', route => route.fulfill({ status: 503, json: { error: 'Fixture offline' } }));
      await page.goto(base + '/hub/');
      await page.locator('#hub-rail-settings:visible, #btn-settings:visible').first().click();
      await page.getByRole('tab', { name: 'Billing', exact: true }).click();
      await page.getByText('Fixture offline', { exact: false }).first().waitFor();
      assert.equal(await page.locator('#billing-plan-grid .billing-plan-current-badge').count(), 0);
      assert.equal(await page.locator('#billing-account-id').textContent(), '');

      // A cached HTML shell can lack both new billing-account elements.
      await page.locator('#billing-account').evaluate(row => row.remove());
      await context.unroute('**/billing/summary');
      await page.locator('#btn-billing-refresh').click();
      await page.getByText('Checkout is unavailable until Hub confirms your account.').waitFor();
      assert.equal(await page.locator('#billing-tier').textContent(), 'Beta');
      assert.equal(await page.locator('#billing-plan-grid button').count(), 0);
    } finally {
      await browser.close();
    }
  });

  await t.test('existing subscribers manage their plan and reuse their customer for packs', async t => {
    const { mutateBillingDb } = await import('../hub/gateway/billing-store.mjs');
    await mutateBillingDb(db => {
      Object.assign(db.users[buyer], { stripe_customer_id: 'cus_fixture', stripe_subscription_id: 'sub_fixture', tier: 'plus' });
    });
    const portal = t.mock.method(stripe.billingPortal.sessions, 'create', async () => ({ url: '/manage-fixture' }));
    const createsBefore = create.mock.callCount();
    assert.deepEqual(await (await checkout(buyer, { expected_account_id: buyer })).json(), { url: '/manage-fixture' });
    assert.equal(portal.mock.calls[0].arguments[0].customer, 'cus_fixture');
    assert.equal(create.mock.callCount(), createsBefore);
    assert.equal((await checkout(buyer, { tier: null, pack_size: 'small' })).status, 200);
    assert.equal(create.mock.calls.at(-1).arguments[0].customer, 'cus_fixture');
    // The provider may include private diagnostics in its error message.
    const logs = t.mock.method(console, 'error', () => {});
    const fail = () => {
      throw Object.assign(new Error('private provider diagnostic fixture'), { type: 'StripeAuthenticationError' });
    };
    create.mock.mockImplementationOnce(fail);
    portal.mock.mockImplementationOnce(fail);
    const attempts = [
      await checkout(buyer, { tier: null, pack_size: 'small' }),
      await fetch(base + '/api/v1/billing/portal', { method: 'POST', headers: headers(buyer) }),
    ];
    for (const response of attempts) {
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {
        code: 'STRIPE_ERROR', error: 'Billing is temporarily unavailable. Please try again later.',
      });
    }
    assert.deepEqual(logs.mock.calls.map(call => call.arguments), [
      ['[billing/checkout]', 'STRIPE_AUTHENTICATION_FAILED'],
      ['[billing/portal]', 'STRIPE_AUTHENTICATION_FAILED'],
    ]);
    logs.mock.restore();
    await mutateBillingDb(db => { db.users[other].stripe_customer_id = 'cus_fixture'; });
    for (const url of ['checkout', 'portal']) {
      const conflict = await fetch(base + '/api/v1/billing/' + url, {
        method: 'POST', headers: headers(other), body: JSON.stringify({ tier: 'plus' }),
      });
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).code, 'BILLING_BINDING_CONFLICT');
    }
    assert.equal(create.mock.callCount(), createsBefore + 2);
    assert.equal(portal.mock.callCount(), 2);
  });
});
