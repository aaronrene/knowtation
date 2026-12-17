import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  GOOGLE_BILLING_TTL_SECONDS,
  issueGoogleBillingRecipient,
  readGoogleBillingRecipient,
  verifiedGoogleProfileEmail,
} from '../hub/gateway/google-billing-recipient.mjs';

const require = createRequire(new URL('../hub/gateway/package.json', import.meta.url));
const jwt = require('jsonwebtoken');
const googleId = 'google:101';
const email = 'buyer@example.test';

test('Google must verify the address on the same profile that supplies the account ID', () => {
  const entry = { value: email, verified: true };
  assert.equal(verifiedGoogleProfileEmail({ id: '101', emails: [entry] }), email);
  assert.equal(verifiedGoogleProfileEmail({ emails: [entry] }), null);
  assert.equal(verifiedGoogleProfileEmail({ id: '101' }), null);
  for (const verified of [false, 'true', undefined]) {
    assert.equal(verifiedGoogleProfileEmail({ id: '101', emails: [{ value: email, verified }] }), null);
  }
  assert.equal(verifiedGoogleProfileEmail({ id: '101', emails: [
    { value: 'receipt@example.test', verified: false }, entry,
  ] }), email);
});

test('the billing cookie only labels its own account and cannot authenticate as the bearer', () => {
  const primary = randomBytes(32).toString('hex');
  const rotated = randomBytes(32).toString('hex');
  const cookie = issueGoogleBillingRecipient(googleId, email, primary);
  assert.equal(readGoogleBillingRecipient(cookie, googleId, primary), email);
  assert.equal(readGoogleBillingRecipient(cookie, googleId, rotated, primary), email);
  assert.equal(readGoogleBillingRecipient(cookie, googleId, rotated), null);
  assert.equal(readGoogleBillingRecipient(cookie, 'google:202', primary), null);
  assert.equal(readGoogleBillingRecipient(cookie, 'github:101', primary), null);
  assert.equal(issueGoogleBillingRecipient('github:101', email, primary), null);
  assert.equal(issueGoogleBillingRecipient(googleId, null, primary), null);
  const { iat, exp } = jwt.decode(cookie);
  assert.equal(exp - iat, GOOGLE_BILLING_TTL_SECONDS);
  assert.throws(() => jwt.verify(cookie, primary));
  assert.equal(readGoogleBillingRecipient(jwt.sign({ accountId: googleId, email }, primary), googleId, primary), null);
});
