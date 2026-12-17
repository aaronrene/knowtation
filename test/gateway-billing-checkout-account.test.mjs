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
  const ui = express();
  ui.use('/hub', express.static(fileURLToPath(new URL('../web/hub/', import.meta.url))));
  const uiServer = ui.listen(0, '127.0.0.1');
  await once(uiServer, 'listening');
  t.after(async () => {
    uiServer.closeAllConnections();
    await new Promise(resolve => uiServer.close(resolve));
  });
  const uiBase = 'http://127.0.0.1:' + uiServer.address().port;
  Object.assign(process.env, {
    SESSION_SECRET: secret, NETLIFY: '1', KNOWTATION_CONFIG_ISOLATION: '1',
    KNOWTATION_GATEWAY_DATA_DIR: dir, KNOWTATION_BILLING_DB_PATH: path.join(dir, 'billing.json'),
    GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', HUB_CORS_ORIGIN: uiBase, HUB_UI_ORIGIN: uiBase,
    CANISTER_URL: 'http://127.0.0.1:' + storage.address().port, BRIDGE_URL: '',
    STRIPE_PRICE_PACK_10: 'price_pack_fixture', STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_PRICE_PLUS: 'price_fixture',
    STRIPE_WEBHOOK_SECRET: 'whsec_disposable_billing_fixture',
  });
  const { app } = await import('../hub/gateway/server.mjs');
  const { getStripe } = await import('../hub/gateway/billing-stripe.mjs');
  const stripe = await getStripe();
  const create = t.mock.method(stripe.checkout.sessions, 'create', async () => ({ url: '/checkout-fixture' }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  function session(account) {
    return jwt.sign({ sub: account, name: 'Same display name', type: 'session', role: 'member' }, secret, { expiresIn: '4h' });
  }
  const buyer = 'google:1000';
  const secondGoogle = 'google:3000';
  const other = 'github:2000';
  const buyerEmail = 'personal@example.test';
  const secondEmail = 'work@example.test';
  const profiles = {
    personal: { sub: '1000', email: buyerEmail, email_verified: true },
    workspace: { sub: '3000', email: secondEmail, email_verified: true },
    unverified: { sub: '4000', email: 'unverified@example.test', email_verified: false },
  };
  const oauth = require('passport')._strategy('google')._oauth2;
  // Replace Google's two upstream requests. Passport still parses userinfo and calls our real login callback.
  t.mock.method(oauth, 'getOAuthAccessToken', (code, _params, callback) => callback(null, code, null, {}));
  t.mock.method(oauth, 'get', (_url, code, callback) => callback(null, JSON.stringify({
    ...profiles[code], name: 'Same display name',
  })));
  const logins = new Map();
  async function googleLogin(code) {
    const start = await fetch(base + '/auth/login?provider=google', { redirect: 'manual' });
    assert.equal(start.status, 302);
    const providerUrl = new URL(start.headers.get('location'));
    assert.equal(providerUrl.searchParams.get('prompt'), 'select_account');
    assert.deepEqual(new Set(providerUrl.searchParams.get('scope').split(' ')), new Set(['profile', 'email']));
    const callbackUrl = new URL('/auth/callback/google', base);
    callbackUrl.searchParams.set('code', code);
    if (providerUrl.searchParams.has('state')) callbackUrl.searchParams.set('state', providerUrl.searchParams.get('state'));
    const response = await fetch(callbackUrl, {
      redirect: 'manual', headers: { cookie: start.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') },
    });
    assert.equal(response.status, 302);
    const token = new URLSearchParams(new URL(response.headers.get('location')).hash.slice(1)).get('token');
    const accountId = 'google:' + profiles[code].sub;
    assert.equal(jwt.verify(token, secret).sub, accountId);
    assert.ok(!JSON.stringify(jwt.decode(token)).includes(profiles[code].email));
    const recipientCookie = response.headers.getSetCookie().find(c => c.startsWith('kt_billing_recipient='));
    if (profiles[code].email_verified) {
      assert.ok(recipientCookie);
      assert.match(recipientCookie, /; HttpOnly/i);
      assert.match(recipientCookie, /; Path=\/api\/v1\/billing(?:;|$)/i);
    }
    logins.set(accountId, { token, cookie: recipientCookie?.split(';')[0] || '' });
  }
  await googleLogin('personal');
  await googleLogin('workspace');
  await googleLogin('unverified');
  function headers(account) {
    const login = logins.get(account);
    return { authorization: 'Bearer ' + (login?.token ?? session(account)), cookie: login?.cookie ?? '',
      'content-type': 'application/json' };
  }
  function checkout(account, body, requestHeaders = headers(account)) {
    return fetch(base + '/api/v1/billing/checkout', {
      method: 'POST', headers: requestHeaders, body: JSON.stringify({ tier: 'plus', ...body }),
    });
  }
  async function summary(account, requestHeaders = headers(account)) {
    const res = await fetch(base + '/api/v1/billing/summary', { headers: requestHeaders });
    assert.equal(res.status, 200);
    return res.json();
  }
  for (const [account, email] of [[buyer, buyerEmail], [secondGoogle, secondEmail], [other, null], ['google:4000', null]]) {
    const data = await summary(account);
    assert.equal(data.account_id, account);
    assert.equal(data.account_email ?? null, email);
  }
  const changed = await checkout(secondGoogle, { expected_account_id: buyer });
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, 'BILLING_ACCOUNT_CHANGED');
  const wrongCookie = { ...headers(buyer), cookie: logins.get(secondGoogle).cookie };
  const legacy = { ...headers(buyer), cookie: '' };
  const submittedFields = { expected_account_id: buyer, expected_account_email: buyerEmail, account_email: secondEmail, customer_email: secondEmail };
  for (const requestHeaders of [legacy, wrongCookie]) {
    assert.equal((await summary(buyer, requestHeaders)).account_email ?? null, null);
    assert.equal((await checkout(buyer, submittedFields, requestHeaders)).status, 409);
  }
  assert.equal((await checkout(buyer, {})).status, 409);
  assert.equal((await checkout(buyer, { expected_account_id: buyer })).status, 409);
  assert.equal((await checkout(buyer, { expected_account_id: buyer, expected_account_email: secondEmail })).status, 409);
  assert.equal((await checkout('google:4000', { expected_account_id: 'google:4000' })).status, 409);
  assert.equal(create.mock.callCount(), 0);
  let buyerSession;
  for (const [account, body] of [[buyer, submittedFields], [other, {}]]) {
    assert.equal((await checkout(account, body)).status, 200);
    const [params] = create.mock.calls.at(-1).arguments;
    assert.equal(params.client_reference_id, account);
    assert.equal(params.subscription_data.metadata.user_id, account);
    assert.ok(params.custom_text.submit.message.includes(account === buyer ? buyerEmail : account));
    if (account === buyer) {
      buyerSession = params;
      assert.equal(params.customer_email, buyerEmail);
    }
  }

  await t.test('Chrome shows the same destination before sending the checkout request', {
    skip: process.env.KNOWTATION_HOSTED_SETTINGS_BROWSER_TEST !== '1',
  }, async () => {
    const { chromium } = await import(pathToFileURL(path.join(process.env.KNOWTATION_BROWSER_DEPS, 'node_modules/playwright-core/index.mjs')));
    const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking', '--disable-sync',
      '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
    try {
      const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'America/Los_Angeles' });
      await context.route('**/*', route => [base, uiBase].includes(new URL(route.request().url()).origin)
        ? route.continue() : route.abort());
      // Follow the ordinary callback through the browser context's cookie jar. Only Google's
      // token and userinfo responses are substituted. Hub and gateway use different origins.
      async function browserGoogleLogin(code) {
        const start = await context.request.get(base + '/auth/login?provider=google', { maxRedirects: 0 });
        assert.equal(start.status(), 302);
        const provider = new URL(start.headers().location);
        const callback = new URL('/auth/callback/google', base);
        callback.searchParams.set('code', code);
        if (provider.searchParams.has('state')) callback.searchParams.set('state', provider.searchParams.get('state'));
        const response = await context.request.get(callback.toString(), { maxRedirects: 0 });
        assert.equal(response.status(), 302);
        return new URLSearchParams(new URL(response.headers().location).hash.slice(1)).get('token');
      }
      const initialToken = await browserGoogleLogin('personal');
      const hubUrl = new URL('/hub/', uiBase);
      // Exercise the dev override so localhost can use a distinct gateway origin.
      hubUrl.searchParams.set('api', base);
      await context.addInitScript(value => {
        if (!localStorage.getItem('hub_token')) localStorage.setItem('hub_token', value);
      }, initialToken);
      const page = await context.newPage();
      await page.goto(hubUrl.href);
      await page.locator('#hub-rail-settings:visible, #btn-settings:visible').first().click();
      await page.getByRole('tab', { name: 'Billing', exact: true }).click();
      await page.locator('#billing-account:visible').waitFor();
      assert.equal(await page.locator('#billing-account-id').textContent(), buyer);
      assert.equal(await page.locator('#billing-account-label:visible').textContent(), buyerEmail);
      assert.ok(await page.locator('#billing-switch-google').isVisible());
      const submitted = page.waitForRequest(req => req.url() === base + '/api/v1/billing/checkout');
      await page.getByRole('button', { name: 'Get Plus' }).click();
      const body = (await submitted).postDataJSON();
      assert.equal(body.expected_account_id, buyer);
      assert.equal(body.expected_account_email, buyerEmail);
      await page.waitForURL(uiBase + '/checkout-fixture');

      const returned = hubUrl.href + '&open=billing&checkout=success';
      await page.goto(returned);
      await page.locator('#billing-panel-msg').filter({ hasText: 'Hub has not confirmed that plan yet' }).waitFor();
      await page.getByRole('button', { name: 'Get Plus' }).click();
      await page.waitForURL(uiBase + '/checkout-fixture');
      const switchedToken = await browserGoogleLogin('workspace');
      await page.evaluate(value => localStorage.setItem('hub_token', value), switchedToken);
      await page.goto(returned);
      await page.locator('#billing-panel-msg').filter({ hasText: 'Checkout was started with a different Hub account' }).waitFor();
      assert.equal(await page.locator('#billing-account-label:visible').textContent(), secondEmail);

      // An older subscriber can still manage billing while a fresh sign-in is needed for a new purchase.
      await context.clearCookies();
      const paidSummary = { ...await summary(secondGoogle, { ...headers(secondGoogle), cookie: '' }),
        tier: 'plus', billing_tier: 'plus', has_active_subscription: true, scheduled_end_at: '2026-12-28T00:01:00Z',
        renewal_unverified: false, period_end: '2026-12-28T00:01:00Z' };
      await context.route('**/billing/summary', route => route.fulfill({ json: paidSummary }));
      await page.goto(hubUrl.href + '&open=billing');
      await page.locator('#btn-billing-manage:visible').waitFor();
      assert.ok(await page.locator('#billing-switch-google').isVisible());
      assert.equal(await page.locator('#billing-plan-grid .billing-plan-upgrade-btn:visible').count(), 0);
      assert.equal(await page.locator('#billing-renewal').textContent(), 'Canceled. Plus ends December 28, 2026.');
      assert.ok(await page.locator('#billing-grant-admin').isHidden());
      assert.ok(await page.locator('#billing-internal-access').isHidden());

      // Manual refresh must reconcile Stripe, including if the original cancellation or reversal was missed.
      let fresh = { ...paidSummary, renewal_unverified: true };
      await context.route('**/billing/summary?refresh=1', route => route.fulfill({ json: fresh }));
      const refresh = () => page.locator('#btn-billing-refresh').click();
      await refresh();
      await page.locator('#billing-renewal').filter({ hasText: 'Billing status unconfirmed' }).waitFor();
      fresh = { ...paidSummary, scheduled_end_at: null, tier: 'pro', internal_pro: true, can_manage_internal_pro: true };
      await refresh();
      await page.locator('#billing-internal-access:visible').waitFor();
      assert.equal(await page.locator('#billing-tier').textContent(), 'Plus');
      assert.equal(await page.locator('#billing-renewal').textContent(), 'Renews December 28, 2026.');

      const target = 'google:9000';
      const actions = [];
      await context.route('**/admin/billing/internal-pro', route => {
        const body = route.request().postDataJSON();
        actions.push(body);
        return route.fulfill({ json: { user_id: body.user_id, internal_pro: body.action === 'grant' } });
      });
      await page.locator('#billing-grant-target').fill('work@example.test');
      await page.getByRole('button', { name: 'Grant Pro', exact: true }).click();
      await page.locator('#billing-grant-msg').filter({ hasText: 'Enter the Google user ID' }).waitFor();
      assert.deepEqual(actions, []);
      await page.locator('#billing-grant-target').fill(target);
      for (const action of ['grant', 'revoke']) {
        let confirmation;
        page.once('dialog', async dialog => {
          confirmation = dialog.message();
          await dialog.accept();
        });
        await page.getByRole('button', { name: action === 'grant' ? 'Grant Pro' : 'Revoke Pro', exact: true }).click();
        await page.locator('#billing-grant-msg').filter({ hasText: action === 'grant' ? 'granted to' : 'revoked for' }).waitFor();
        assert.ok(confirmation.includes(target));
        assert.deepEqual(actions.at(-1), { action, user_id: target });
      }
      fresh = { ...paidSummary, tier: 'pro', billing_tier: 'free', has_active_subscription: false,
        scheduled_end_at: null, internal_pro: true, can_manage_internal_pro: false };
      await refresh();
      await page.locator('#billing-tier').filter({ hasText: 'Free' }).waitFor();
      assert.equal(await page.locator('#billing-renewal').textContent(), '');
      assert.ok(await page.locator('#billing-internal-access').isVisible());
      assert.ok(await page.locator('#billing-grant-admin').isHidden());
      assert.ok(await page.locator('#btn-billing-manage').isHidden());
      assert.equal(await page.locator('#billing-plan-grid .billing-plan-upgrade-btn:visible').count(), 0);
      fresh = paidSummary;
      await refresh();
      await page.locator('#btn-billing-manage:visible').waitFor();
      await context.unroute('**/billing/summary?refresh=1');
      await context.route('**/billing/portal', route => route.fulfill({ json: { url: '/manage-fixture' } }));
      const manage = page.waitForRequest(req => req.url() === base + '/api/v1/billing/portal');
      await page.locator('#btn-billing-manage').click();
      assert.equal((await manage).postDataJSON().expected_account_id, secondGoogle);
      await page.waitForURL(uiBase + '/manage-fixture');
      await context.unroute('**/billing/summary');

      // A failed lookup must not label a purchaser as Free or leave a previous account visible.
      await context.route('**/billing/summary', route => route.fulfill({ status: 503, json: { error: 'Fixture offline' } }));
      await page.goto(hubUrl.href);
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

  await t.test('checkout completion and its retry keep Plus with the selected login when the receipt email differs', async t => {
    const subscription = {
      id: 'sub_fixture', customer: 'cus_fixture', status: 'active', metadata: buyerSession.subscription_data.metadata,
      items: { data: [{ price: { id: 'price_fixture' }, current_period_start: Math.floor(Date.now() / 1000),
        current_period_end: Math.floor(Date.now() / 1000) + 2_592_000 }] },
    };
    const retrieve = t.mock.method(stripe.subscriptions, 'retrieve', async () => subscription);
    const payload = JSON.stringify({ id: 'evt_buyer_checkout', type: 'checkout.session.completed', data: { object: {
      id: 'cs_fixture', mode: 'subscription', payment_status: 'paid', client_reference_id: buyerSession.client_reference_id,
      customer: subscription.customer, subscription: subscription.id, metadata: buyerSession.metadata,
      customer_details: { email: secondEmail },
    } } });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
    async function deliver() {
      const response = await fetch(base + '/api/v1/billing/webhook', {
        method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signature }, body: payload,
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    assert.deepEqual(await deliver(), { received: true });
    assert.deepEqual(await deliver(), { received: true, duplicate: true });
    assert.equal(retrieve.mock.callCount(), 1);
    assert.equal((await summary(buyer)).tier, 'plus');
    assert.equal((await summary(secondGoogle)).has_active_subscription, false);
  });

  await t.test('existing subscribers manage their plan and reuse their customer for packs', async t => {
    const { mutateBillingDb } = await import('../hub/gateway/billing-store.mjs');
    await mutateBillingDb(db => {
      Object.assign(db.users[buyer], { stripe_customer_id: 'cus_fixture', stripe_subscription_id: 'sub_fixture', tier: 'plus' });
    });
    const portal = t.mock.method(stripe.billingPortal.sessions, 'create', async () => ({ url: '/manage-fixture' }));
    const createsBefore = create.mock.callCount();
    const switched = await fetch(base + '/api/v1/billing/portal', {
      method: 'POST', headers: headers(secondGoogle), body: JSON.stringify({ expected_account_id: buyer }),
    });
    assert.equal(switched.status, 409);
    assert.equal((await switched.json()).code, 'BILLING_ACCOUNT_CHANGED');
    assert.equal(portal.mock.callCount(), 0);
    const manage = await fetch(base + '/api/v1/billing/portal', {
      method: 'POST', headers: { ...headers(buyer), cookie: '' }, body: JSON.stringify({ expected_account_id: buyer }),
    });
    assert.equal(manage.status, 200);
    assert.equal(portal.mock.calls[0].arguments[0].customer, 'cus_fixture');
    assert.deepEqual(await (await checkout(buyer, { expected_account_id: buyer, expected_account_email: buyerEmail })).json(), { url: '/manage-fixture' });
    assert.equal(portal.mock.calls[0].arguments[0].customer, 'cus_fixture');
    assert.equal(create.mock.callCount(), createsBefore);
    assert.equal((await checkout(buyer, { tier: null, pack_size: 'small', expected_account_id: buyer, expected_account_email: buyerEmail })).status, 200);
    assert.equal(create.mock.calls.at(-1).arguments[0].customer, 'cus_fixture');
    // The provider may include private diagnostics in its error message.
    const logs = t.mock.method(console, 'error', () => {});
    const fail = () => {
      throw Object.assign(new Error('private provider diagnostic fixture'), { type: 'StripeAuthenticationError' });
    };
    create.mock.mockImplementationOnce(fail);
    portal.mock.mockImplementationOnce(fail);
    const attempts = [
      await checkout(buyer, { tier: null, pack_size: 'small', expected_account_id: buyer, expected_account_email: buyerEmail }),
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
    assert.equal(portal.mock.callCount(), 3);
  });
});
