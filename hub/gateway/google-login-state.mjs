import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { verifyJwtWithSecretRotation } from '../lib/session-secret-rotation.mjs';

const AUDIENCE = 'knowtation-gateway-google-login';
const TTL_SECONDS = 600;

function stateDigest(state) {
  return createHash('sha256').update(state).digest('base64url');
}

function cookieName(nonce, secure) {
  return (secure ? '__Host-' : '') + 'kt_google_login_' + nonce;
}

export function startGoogleLogin(res, continuation, secret, secure) {
  // Each tab gets its own correlation cookie. The cookie stays small even when a
  // native client has a long continuation, and it contains no provider or billing data.
  const nonce = randomBytes(16).toString('hex');
  const state = nonce + '.' + (continuation || '');
  const proof = jwt.sign({ digest: stateDigest(state) }, secret, { audience: AUDIENCE, expiresIn: TTL_SECONDS });
  res.cookie(cookieName(nonce, secure), proof, {
    httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: TTL_SECONDS * 1000,
  });
  return state;
}

export function acceptGoogleLogin(req, res, secret, previousSecret, secure) {
  const state = req.query.state;
  if (typeof state !== 'string' || !/^[0-9a-f]{32}\./.test(state)) return null;
  const name = cookieName(state.slice(0, 32), secure);
  const proof = verifyJwtWithSecretRotation(req.cookies?.[name], secret, previousSecret);
  if (!proof || proof.aud !== AUDIENCE || proof.digest !== stateDigest(state)) return null;
  res.clearCookie(name, { httpOnly: true, sameSite: 'lax', secure, path: '/' });
  return state.slice(33);
}
