import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { verifyJwtWithSecretRotation } from '../lib/session-secret-rotation.mjs';

export const GOOGLE_BILLING_COOKIE = 'kt_billing_recipient';
export const GOOGLE_BILLING_COOKIE_PATH = '/api/v1/billing';
export const GOOGLE_BILLING_TTL_SECONDS = 24 * 60 * 60;

function usableEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+$/u.test(value);
}

// Passport obtains these fields together from Google's userinfo response.
export function verifiedGoogleProfileEmail(profile) {
  const entry = profile.emails?.find(item => item?.verified === true && usableEmail(item.value));
  return profile.id && entry ? entry.value : null;
}

// The gateway also issues bearer credentials. Give the billing cookie its own signing key
// so a cookie can never authenticate a request, even to older gateway deployments.
function billingSigningKey(secret) {
  if (!secret) return null;
  return createHmac('sha256', secret).update('knowtation/google-billing-recipient/v1').digest('hex');
}

export function issueGoogleBillingRecipient(accountId, email, secret) {
  if (!accountId?.startsWith('google:') || !usableEmail(email)) return null;
  return jwt.sign({ accountId, email }, billingSigningKey(secret), { expiresIn: GOOGLE_BILLING_TTL_SECONDS });
}

export function readGoogleBillingRecipient(cookie, accountId, secret, previousSecret) {
  const payload = verifyJwtWithSecretRotation(cookie, billingSigningKey(secret), billingSigningKey(previousSecret));
  return payload && payload.accountId === accountId && usableEmail(payload.email) ? payload.email : null;
}
