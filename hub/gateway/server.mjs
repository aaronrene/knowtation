/**
 * Knowtation Hub Gateway — OAuth (Google/GitHub) + proxy to ICP canister with X-User-Id.
 * For hosted product: user logs in here; all /api/* requests are proxied to canister with proof.
 * Run: node server.mjs
 * Env: SESSION_SECRET, CANISTER_URL, HUB_BASE_URL; optional GOOGLE_*, GITHUB_*, HUB_UI_ORIGIN, GATEWAY_PORT.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express from 'express';
import cookieParser from 'cookie-parser';
import { startGoogleLogin, acceptGoogleLogin } from './google-login-state.mjs';
import {
  GOOGLE_BILLING_COOKIE,
  GOOGLE_BILLING_COOKIE_PATH,
  GOOGLE_BILLING_TTL_SECONDS,
  verifiedGoogleProfileEmail,
  issueGoogleBillingRecipient,
  readGoogleBillingRecipient,
} from './google-billing-recipient.mjs';
import jwt from 'jsonwebtoken';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { Strategy as GitHubStrategy } from 'passport-github2';
import { stripeWebhookHandler, createCheckoutSession, createPortalSession } from './billing-stripe.mjs';
import { handleBillingSummary } from './billing-http.mjs';
import { isSubscriptionPriceId, isPackPriceId, priceIdFromTierShorthand, billingEnforced, MONTHLY_INCLUDED_CENTS_BY_TIER } from './billing-constants.mjs';
import { recordIndexingTokensAfterBridgeIndex } from './billing-index-usage.mjs';
import { runBillingGate } from './billing-middleware.mjs';
import { mergeHostedNoteBodyForCanister, isPostApiV1Notes, isNoteWriteRequest } from './apply-note-provenance.mjs';
import { deriveFacetsFromCanisterNotes, materializeListFrontmatter } from './note-facets.mjs';
import {
  assertNoRefusedPictureInputs,
  isHostedNoteMapPath,
  ONE_VAULT_ERROR_BODY,
  pictureFromCanisterNotes,
  unavailableVaultPicture,
  VaultBoundaryError,
} from './hosted-note-map.mjs';
import { applyGatewayCors, isWwwApexPair } from './cors-middleware.mjs';
import {
  parseHostedHubJwtExpirySeconds,
  verifyHumanSessionAccessToken,
  isEstablishRefreshBrowserOriginAllowed,
  acceptIncludesRefreshTokenCli,
} from '../lib/human-session-admission.mjs';
import { upstreamPathAndQuery, pathPartNoQuery, effectiveRequestPath } from './request-path.mjs';
import { applyScopeFilterToNotes } from '../lib/scope-filter.mjs';
import { verifyJwtWithSecretRotation, resolveSessionSecretPrevious } from '../lib/session-secret-rotation.mjs';
import { createMetadataBulkHandlers } from './metadata-bulk-canister.mjs';
import { filterUpstreamResponseHeadersForDecodedBody } from './upstream-response-headers.mjs';
import { loadProposalRubric } from '../../lib/hub-proposal-rubric.mjs';
import { commitImageToRepo, validateImageExtension, validateMagicBytes } from '../../lib/github-commit-image.mjs';
import { parseMultipartFile } from './parse-multipart.mjs';
import { proposalPolicyEnvLocked } from '../../lib/hub-proposal-policy.mjs';
import {
  loadHostedProposalLlmPrefs,
  mergeHostedProposalLlmPrefs,
  effectiveHostedEvaluationRequired,
  effectiveHostedReviewHints,
  effectiveHostedEnrich,
} from './proposal-llm-store.mjs';
import { augmentProposalEvaluationBodyForCanister } from './proposal-evaluation-canister-body.mjs';
import { augmentProposalCreateForHosted } from './proposal-create-hosted-body.mjs';
import {
  personalSelfApplyRefusalReason,
  isHttpVisibleSelfApplySeamCode,
  SELF_APPLY_SEAM_ERROR_MESSAGES,
} from '../../lib/hub-proposal-personal-self-apply.mjs';
import { parseCanisterProposalGetBody } from '../../lib/canister-proposal-response-parse.mjs';
import { maybeScheduleHostedProposalReviewHints } from './proposal-review-hints-async.mjs';
import { proposalDataForHostedReviewHintsFromCreate } from './proposal-hints-create-context.mjs';
import { runHostedProposalEnrichAndPost } from './proposal-enrich-hosted.mjs';
import { isAttestationConfigured, createAttestation, verifyAttestation, verifyWithIcp, anchorPendingAttestations } from './attest-store.mjs';
import { loadBillingDb, mutateBillingDb } from './billing-store.mjs';
import { normalizeBillingUser, defaultUserRecord } from './billing-logic.mjs';
import {
  mergeConsolidateRequestBodyWithBillingDefaults,
  validateHostedSettingsConsolidationAdvanced,
} from '../../lib/hosted-consolidation-advanced.mjs';
import {
  parseMuseConfigFromEnv,
  resolveExternalRefForApprove,
  proposalIdFromApprovePath,
  fetchMuseProxiedGet,
} from '../../lib/muse-thin-bridge.mjs';
import {
  maybeApplyHostedDelegationAfterApprove,
  mergeDelegationApplyIntoApproveResponse,
} from './delegation-approve-hosted.mjs';
import {
  maybeApplyHostedTaskAfterApprove,
  mergeTaskApplyIntoApproveResponse,
} from './task-approve-hosted.mjs';
import {
  maybeApplyHostedCaptureAfterApprove,
  mergeCaptureApplyIntoApproveResponse,
} from './capture-approve-hosted.mjs';
import {
  maybeApplyHostedMediaAfterApprove,
  mergeMediaApplyIntoApproveResponse,
} from './media-approve-hosted.mjs';
import {
  maybeApplyHostedPathAfterApprove,
  mergePathApplyIntoApproveResponse,
} from './path-approve-hosted.mjs';
import { exportNoteRecordToContent } from '../../lib/export.mjs';
import { canisterAuthHeaders as canisterAuthHeadersFromEnv } from './canister-auth-headers.mjs';
import {
  issueRefreshCookie,
  createRefreshHandler,
  createEstablishRefreshHandler,
  createLogoutHandler,
  refreshCookieOptions,
  clearCookieOptions,
} from '../auth-session.mjs';
import {
  createGatewayRefreshStore,
  pruneRefreshTokens as pruneGatewayRefreshTokens,
} from './refresh-token-store.mjs';
import {
  subFromVerifiedPayload,
  shouldMountDurableAgentAuth,
  roleFromVerifiedAccessPayload,
  mayApplyAdminAllowlistOverride,
  isMcpAccessPayload,
  isAgentAccessPayload,
  isSessionBoundActor,
  assertAgentVaultAllowed,
  resolveActorTokenClass,
} from './access-token-authz.mjs';
import { createAgentCredentialRouter } from './agent-credential-routes.mjs';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { KnowtationOAuthProvider } from './mcp-oauth-provider.mjs';
import { createNativeOAuthRouter } from './native-oauth-provider.mjs';
import { pruneExpiredCodes } from './native-as-store.mjs';
import { createDeviceOAuthRouter } from './device-oauth-provider.mjs';
import { pruneExpiredDeviceCodes } from './device-oauth-store.mjs';
import { createMcpProxyRouter } from './mcp-proxy.mjs';
import { loadReviewTriggers } from '../../lib/hub-proposal-review-triggers.mjs';
import { appendAudit } from '../audit-log.mjs';
import {
  processAutomationIngest,
  sendIngestError,
  isIngestContractBody,
  normalizeRuleForSave,
  mintRuleId,
  MAX_USER_RULES,
  listPackTemplates,
} from '../../lib/automation-ingest-policy.mjs';
import {
  loadIngestRulesForSub,
  saveIngestRulesForSub,
  getIngestIdempotency,
  putIngestIdempotency,
} from './automation-ingest-store.mjs';
import { createScoolingNoteOutlineSmokeRouter } from './scooling-note-outline-smoke.mjs';
import { createScoolingWriteBackSmokeRouter } from './scooling-write-back-smoke.mjs';
import { buildNoteOutline } from '../../lib/note-outline.mjs';
import { buildDocumentTree } from '../../lib/document-tree.mjs';
import { buildSectionSource } from '../../lib/section-source.mjs';
import { normalizeMetadataFacets } from '../../lib/vault.mjs';
import { resolveOfflineLockedAuthPosture } from '../lib/local-auth-gate.mjs';
import { oauthDisabledGuard, logBootstrapInstructionOnce } from '../lib/local-auth-oauth-guard.mjs';
import { registerLocalAuthRoutes, credentialStoreHasAdmin } from '../lib/local-auth-routes.mjs';
import { pruneExpiredBootstrapRecord } from '../lib/local-auth-bootstrap.mjs';
import { resolveLocalAuthRole } from '../lib/local-auth-role.mjs';
import {
  appleProviderAdvertised,
  defaultAppleIdentityVerifier,
  parseAppleExchangeBody,
} from './apple-identity-token.mjs';

// Safe when bundled (e.g. Netlify Functions CJS) where import.meta may be undefined
let projectRoot;
try {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  projectRoot = path.resolve(__dirname, '..', '..');
} catch (_) {
  projectRoot = process.cwd();
}
const envPath = path.join(projectRoot, '.env');
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });

const PORT = parseInt(process.env.GATEWAY_PORT || process.env.PORT || '3340', 10);
const BASE_URL = process.env.HUB_BASE_URL || `http://localhost:${PORT}`;

// AIR Improvement D: when ATTESTATION_SECRET is set and no explicit AIR endpoint
// is provided, point AIR at this gateway's own /api/v1/attest route.
if (
  process.env.ATTESTATION_SECRET &&
  process.env.ATTESTATION_SECRET.length >= 32 &&
  !process.env.KNOWTATION_AIR_ENDPOINT
) {
  process.env.KNOWTATION_AIR_ENDPOINT = `${BASE_URL}/api/v1/attest`;
  console.log('[gateway] AIR auto-configured: KNOWTATION_AIR_ENDPOINT =', process.env.KNOWTATION_AIR_ENDPOINT);
}
const CANISTER_URL = (process.env.CANISTER_URL || '').replace(/\/$/, '');
const CANISTER_AUTH_SECRET = process.env.CANISTER_AUTH_SECRET || '';
const BRIDGE_URL = (process.env.BRIDGE_URL || '').replace(/\/$/, '');
if (BRIDGE_URL) {
  try {
    const u = new URL(BRIDGE_URL);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error('BRIDGE_URL must use http: or https:');
    }
  } catch (e) {
    console.error(
      '[gateway] BRIDGE_URL must be an absolute URL with scheme (no path after host), e.g. https://your-bridge.netlify.app. Got:',
      JSON.stringify(BRIDGE_URL),
      e.message || e,
    );
    process.exit(1);
  }
}
const HUB_UI_ORIGIN = (process.env.HUB_UI_ORIGIN || BASE_URL).replace(/\/$/, '');
const SESSION_SECRET = process.env.SESSION_SECRET || process.env.HUB_JWT_SECRET;
// SEC-KN-P6-ROTATE: verify-only previous secret for zero-downtime rotation.
// Never used to sign (jwt.sign / HMAC / encrypt stay on SESSION_SECRET only).
const SESSION_SECRET_PREVIOUS = resolveSessionSecretPrevious();
// Hosted human JWT lifetime: integer seconds in [3h, 24h]. Fail closed before listen / cold start.
const _hostedJwtExpiry = parseHostedHubJwtExpirySeconds(process.env.HUB_JWT_EXPIRY);
if (!_hostedJwtExpiry.ok) {
  console.error('[gateway] ' + _hostedJwtExpiry.error);
  throw new Error(_hostedJwtExpiry.error);
}
/** @type {number} integer seconds — used for jwt.sign expiresIn and public expires_in */
const JWT_EXPIRY_SECONDS = _hostedJwtExpiry.seconds;
/** @deprecated prefer JWT_EXPIRY_SECONDS; kept as alias for local-auth route injection */
const JWT_EXPIRY = JWT_EXPIRY_SECONDS;
/** Apple SIWA audience (Bundle ID or Services ID). Read once at boot — never commit real values. */
const APPLE_CLIENT_ID =
  typeof process.env.APPLE_CLIENT_ID === 'string' ? process.env.APPLE_CLIENT_ID.trim() : '';
const GATEWAY_DATA_DIR =
  process.env.KNOWTATION_GATEWAY_DATA_DIR || path.join(projectRoot, 'data');

/** Phase 8 P1b-b: offline-locked auth posture (read once at boot). */
const offlineLockedPosture = resolveOfflineLockedAuthPosture();
const offlineLockedActive = offlineLockedPosture.active;
pruneExpiredBootstrapRecord(GATEWAY_DATA_DIR);
logBootstrapInstructionOnce(offlineLockedActive, credentialStoreHasAdmin(GATEWAY_DATA_DIR));

// Optional: comma-separated list of user IDs (e.g. google:123,github:456) who get role admin on hosted. Others get member.
const HUB_ADMIN_USER_IDS = (process.env.HUB_ADMIN_USER_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const adminUserIdsSet = new Set(HUB_ADMIN_USER_IDS);

function roleForSub(sub) {
  if (offlineLockedActive) {
    return resolveLocalAuthRole(GATEWAY_DATA_DIR, sub, {
      offlineLockedActive: true,
      adminUserIdsSet,
    });
  }
  return sub && adminUserIdsSet.has(sub) ? 'admin' : 'member';
}

function canisterAuthHeaders() {
  return canisterAuthHeadersFromEnv();
}

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

if (!offlineLockedActive && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: `${BASE_URL}/auth/callback/google`,
      },
      (_accessToken, _refreshToken, profile, done) => {
        return done(null, {
          provider: 'google',
          id: profile.id,
          displayName: profile.displayName ?? '',
          billingEmail: verifiedGoogleProfileEmail(profile),
        });
      }
    )
  );
}
if (!offlineLockedActive && process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
  passport.use(
    new GitHubStrategy(
      {
        clientID: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
        callbackURL: `${BASE_URL}/auth/callback/github`,
      },
      (_accessToken, _refreshToken, profile, done) => {
        return done(null, { provider: 'github', id: profile.id, displayName: profile.displayName ?? profile.username ?? '' });
      }
    )
  );
}

function userId(user) {
  if (!user || !user.provider || !user.id) return null;
  return `${user.provider}:${user.id}`;
}

function issueToken(user) {
  const sub = userId(user);
  if (!sub) return null;
  const role = roleForSub(sub);
  return jwt.sign(
    {
      sub,
      provider: user.provider,
      id: user.id,
      name: user.displayName ?? '',
      role,
      type: 'session',
    },
    SESSION_SECRET,
    { expiresIn: JWT_EXPIRY_SECONDS }
  );
}

function verifyToken(token) {
  const payload = verifyJwtWithSecretRotation(token, SESSION_SECRET, SESSION_SECRET_PREVIOUS);
  // Identity-only: does not enforce MCP scopes. Mutating REST must go through getUserId
  // (scope-aware for type:mcp_access — DURABLE-AGENT-AUTH-SPEC §8).
  return payload ? payload.sub ?? null : null;
}

/**
 * Verify token and return the decoded payload, or null if invalid/expired.
 * Used by session introspection and scope-aware REST auth.
 * @param {string} token
 * @returns {object|null}
 */
function decodeVerifiedToken(token) {
  return verifyJwtWithSecretRotation(token, SESSION_SECRET, SESSION_SECRET_PREVIOUS);
}

/**
 * Derive the set of API scopes from a role string.
 * This is the C7 → C4 bridge: Scooling can read `scopes` today; when explicit per-user
 * scope management (C4) is wired in, this function will be replaced with a real lookup
 * without changing the C7 response shape.
 * @param {string} role - 'admin' | 'member'
 * @returns {string[]}
 */
function scopesForRole(role) {
  if (role === 'admin') return ['vault:read', 'vault:write', 'admin'];
  return ['vault:read', 'vault:write'];
}

/**
 * Re-mint a short-lived access token from a `sub` alone (used by POST /api/v1/auth/refresh,
 * which only knows the user id carried by the refresh-token record). The `sub` is the canonical
 * `provider:id`, so provider/id are reconstructed from it and the role is re-derived from the
 * current admin allowlist — a refreshed token always reflects the latest role, exactly like
 * login. Display name is omitted (cosmetic; the UI reads it from /settings).
 * @param {string} sub
 * @returns {string|null} signed JWT, or null when sub is missing
 */
function issueAccessTokenForSub(sub) {
  if (!sub || typeof sub !== 'string') return null;
  const idx = sub.indexOf(':');
  const provider = idx > 0 ? sub.slice(0, idx) : '';
  const id = idx > 0 ? sub.slice(idx + 1) : sub;
  return jwt.sign(
    { sub, provider, id, name: '', role: roleForSub(sub), type: 'session' },
    SESSION_SECRET,
    { expiresIn: JWT_EXPIRY_SECONDS }
  );
}

const IMAGE_PROXY_TOKEN_TTL_SECONDS = 300;

function signImageProxyToken(secret, uid) {
  const exp = Math.floor(Date.now() / 1000) + IMAGE_PROXY_TOKEN_TTL_SECONDS;
  const payload = `img\0${uid}\0${exp}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${exp}.${Buffer.from(uid).toString('base64url')}.${sig}`;
}

function verifyImageProxyToken(secret, token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [expStr, uidB64, sig] = parts;
  const exp = parseInt(expStr, 10);
  if (!exp || Math.floor(Date.now() / 1000) > exp) return null;
  let uid;
  try { uid = Buffer.from(uidB64, 'base64url').toString(); } catch (_) { return null; }
  if (!uid) return null;
  const payload = `img\0${uid}\0${exp}`;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;
  return uid;
}

const app = express();
// Trust the first downstream proxy so express-rate-limit (and any future IP-based middleware)
// reads the real client IP from X-Forwarded-For instead of the CDN/load-balancer address.
app.set('trust proxy', 1);

// Remove X-Powered-By: Express — leaking server technology is unnecessary attack surface.
app.disable('x-powered-by');

// Netlify rewrites /* -> /.netlify/functions/gateway/:splat, so the function may receive
// a path like /.netlify/functions/gateway/api/v1/notes. Express would not match /api/v1/* routes.
const NETLIFY_GW_PREFIX = '/.netlify/functions/gateway';
app.use((req, _res, next) => {
  const raw = req.url || '/';
  const q = raw.indexOf('?');
  const pathPart = q >= 0 ? raw.slice(0, q) : raw;
  const queryPart = q >= 0 ? raw.slice(q) : '';
  if (pathPart === NETLIFY_GW_PREFIX || pathPart.startsWith(`${NETLIFY_GW_PREFIX}/`)) {
    const rest =
      pathPart === NETLIFY_GW_PREFIX ? '/' : pathPart.slice(NETLIFY_GW_PREFIX.length) || '/';
    const nextUrl = rest + queryPart;
    req.url = nextUrl;
    // Express may set originalUrl to the internal function path; keep it aligned with req.path.
    req.originalUrl = nextUrl;
    delete req._parsedUrl;
    delete req._parsedOriginalUrl;
  }
  next();
});

app.use(cookieParser());
app.post('/api/v1/billing/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  stripeWebhookHandler(req, res);
});
app.use(express.json({ limit: '10mb' }));
app.use(passport.initialize());

// CORS: production MUST set HUB_CORS_ORIGIN (apex + www) for credentialed-style responses.
// If unset, we use * and omit Allow-Credentials — otherwise browsers block (* + credentials = Failed to fetch).
// See hub/gateway/cors-middleware.mjs.
const corsOrigins = process.env.HUB_CORS_ORIGIN
  ? process.env.HUB_CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean)
  : [];
app.use((req, res, next) => {
  applyGatewayCors(res, req.get('Origin'), corsOrigins);
  next();
});

// Persistent sessions (refresh-token rotation), hosted edition. On the persistent MCP host
// (non-Netlify) use strong-consistency file backend — required for MCP OAuth refresh and shared
// with native OAuth. Netlify web cookies keep the eventual blob path via createGatewayRefreshStore().
// Detect Lambda runtime too: Netlify Functions often omit NETLIFY=true at runtime (see bridge.mjs);
// wrong strong/file choice caused mkdir '/var/task/data' ENOENT while auth blob was provisioned.
const refreshStore = createGatewayRefreshStore(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME ? {} : { consistency: 'strong' }
);

/**
 * Cookie policy for the hosted refresh token.
 *   - When the UI and gateway share an origin (HUB_CORS_ORIGIN unset), the cookie is first-party
 *     and SameSite=Lax is correct and most robust.
 *   - When HUB_CORS_ORIGIN is set the UI is on another origin, so the credentialed cross-site
 *     request requires SameSite=None (which forces Secure). NOTE: a cross-site cookie is only
 *     delivered reliably when the gateway is a subdomain of the UI's registrable domain (e.g.
 *     UI knowtation.store + gateway api.knowtation.store); browsers increasingly block
 *     unrelated third-party cookies. Same-origin (single origin for UI + API) is recommended.
 * Scoped to the auth path so the cookie is only ever sent to /api/v1/auth endpoints.
 */
function refreshCookiePolicy() {
  const crossOrigin = corsOrigins.length > 0;
  return refreshCookieOptions({
    secure: crossOrigin || BASE_URL.startsWith('https://'),
    sameSite: crossOrigin ? 'none' : 'lax',
    maxAgeMs: 90 * 24 * 60 * 60 * 1000,
  });
}

function billingCookiePolicy() {
  return { ...refreshCookiePolicy(), path: GOOGLE_BILLING_COOKIE_PATH, maxAge: GOOGLE_BILLING_TTL_SECONDS * 1000 };
}

function clearBillingCookie(res) {
  res.clearCookie(GOOGLE_BILLING_COOKIE, clearCookieOptions(billingCookiePolicy()));
}

function billingEmailFor(req, uid) {
  if (!uid.startsWith('google:') || getBearerPayload(req)?.type !== 'session') return null;
  const cookie = req.cookies?.[GOOGLE_BILLING_COOKIE];
  return readGoogleBillingRecipient(cookie, uid, SESSION_SECRET, SESSION_SECRET_PREVIOUS);
}

/**
 * Issue the HttpOnly refresh cookie at the end of a successful OAuth login. Best-effort: a
 * refresh-store write failure must never block login (the access token still works).
 * @param {import('express').Response} res
 * @param {import('express').Request} req
 * @param {string|null} sub
 */
async function issueRefreshCookieSafe(res, req, sub) {
  if (!sub) {
    console.warn('[gateway] refresh cookie skipped: no sub resolved from req.user');
    return;
  }
  try {
    await issueRefreshCookie(res, {
      store: refreshStore,
      sub,
      cookieOptions: refreshCookiePolicy,
      meta: { ua: String(req.headers['user-agent'] || '').slice(0, 256) },
    });
    console.info('[gateway] refresh cookie issued for sub=%s', sub);
  } catch (err) {
    // Login still proceeds with the access token even if the refresh store is unavailable, but
    // the failure MUST be surfaced — swallowing it silently made a persistent-login outage
    // undiagnosable. `authBlobPresent` distinguishes the two failure modes:
    //   false → the Netlify Blob was not provisioned for this invocation, so the store fell back
    //           to a file write that fails on the read-only function FS;
    //   true  → the blob was provisioned but the read/write itself was rejected.
    const authBlobPresent = Boolean(globalThis.__knowtation_gateway_auth_blob);
    console.error(
      '[gateway] refresh cookie FAILED for sub=%s authBlobPresent=%s: %s',
      sub,
      authBlobPresent,
      err && err.stack ? err.stack : (err && err.message) || String(err),
    );
  }
}

// Authenticated Hub JSON must not be cached (browser 304 / CDN reuse shows stale frontmatter).
app.use('/api/v1', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store, must-revalidate');
  next();
});

// Phase C — vault binding for agent_access JWTs (freeze §7.4).
app.use('/api/v1', (req, res, next) => {
  const payload = getBearerPayload(req);
  if (isAgentAccessPayload(payload)) {
    const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
    if (!assertAgentVaultAllowed(payload, vaultId)) {
      if (req.method === 'GET' && isHostedNoteMapPath(effectiveRequestPath(req))) {
        res.set('Cache-Control', 'private, no-store');
        return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
      }
      return res.status(403).json({ error: 'vault forbidden for agent credential', code: 'AGENT_VAULT_FORBIDDEN' });
    }
  }
  return next();
});

// Health (no auth) — returns { ok: true }. If a CDN or host wrapper returns usage_exceeded, that is outside this app (check Netlify site / account limits and which commit is deployed).
app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/api/v1/health', (_req, res) => res.json({ ok: true }));
app.use(createScoolingNoteOutlineSmokeRouter());
app.use(createScoolingWriteBackSmokeRouter());

// Which OAuth providers are configured (no auth)
app.get('/api/v1/auth/providers', (_req, res) => {
  if (offlineLockedActive) {
    return res.json({ google: false, github: false, apple: false, local: true });
  }
  res.json({
    google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    github: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
    apple: appleProviderAdvertised({
      appleClientId: APPLE_CLIENT_ID,
      offlineLocked: false,
    }),
  });
});

// KN-APPLE-NATIVE-HOSTED-EXCHANGE — Apple identity assertion → hosted session (T15).
// Not Passport Google/GitHub. Not api/v1/auth/native PKCE. No refresh cookie on this route.
// Layer-2 scooling_uid stays Scooling-server HMAC after C7 — never minted here.
const appleIdentityVerifier =
  typeof globalThis.__knowtation_apple_identity_verifier === 'object' &&
  globalThis.__knowtation_apple_identity_verifier != null
    ? globalThis.__knowtation_apple_identity_verifier
    : defaultAppleIdentityVerifier;

app.options('/api/v1/auth/native-apple-exchange', (_req, res) => res.status(204).end());
app.post('/api/v1/auth/native-apple-exchange', async (req, res) => {
  if (offlineLockedActive) {
    return res.status(403).json({
      error: 'OAuth disabled in offline-locked mode',
      code: 'OAUTH_DISABLED',
    });
  }
  if (!APPLE_CLIENT_ID || !SESSION_SECRET) {
    return res.status(503).json({
      error: 'Apple native exchange is not configured',
      code: 'NOT_CONFIGURED',
    });
  }

  const parsed = parseAppleExchangeBody(req.body);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, code: 'BAD_REQUEST' });
  }

  const verified = await appleIdentityVerifier.verifyIdentityToken(parsed.identityToken, {
    audience: APPLE_CLIENT_ID,
    nonce: parsed.nonce,
  });
  if (!verified.ok) {
    const status = verified.code === 'APPLE_JWKS_UNAVAILABLE' ? 503 : 401;
    return res.status(status).json({ error: verified.error, code: verified.code });
  }

  const user = {
    provider: 'apple',
    id: verified.claims.appleSub,
    displayName: parsed.fullName || '',
  };
  const accessToken = issueToken(user);
  if (!accessToken) {
    return res.status(401).json({
      error: 'Unable to mint session',
      code: 'APPLE_ASSERTION_INVALID',
    });
  }

  return res.status(200).json({
    schema_version: 1,
    token_type: 'Bearer',
    access_token: accessToken,
    expires_in: JWT_EXPIRY_SECONDS,
  });
});

// C7 Session introspection — returns the verified identity and derived scopes for the bearer.
// Designed for Scooling (cross-origin, Bearer auth) and the Hub UI alike.
// GET /api/v1/auth/session → { type, sub, provider, id, name, role, iat, exp, scopes }
// Hosted admission: exact type:session + integer iat/exp + 3h–24h lifetime + unexpired.
app.options('/api/v1/auth/session', (_req, res) => res.status(204).end());
app.get('/api/v1/auth/session', (req, res) => {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  }
  const token = auth.slice(7);
  const verified = verifyHumanSessionAccessToken(token, SESSION_SECRET, SESSION_SECRET_PREVIOUS);
  if (!verified.ok) {
    const code = verified.code === 'SESSION_EXPIRED' ? 'SESSION_EXPIRED' : 'SESSION_INVALID';
    const error = code === 'SESSION_EXPIRED' ? 'Session expired' : 'Invalid session';
    return res.status(401).json({ error, code });
  }
  const payload = verified.payload;
  return res.json({
    type: 'session',
    sub: payload.sub,
    provider: payload.provider ?? '',
    id: payload.id ?? '',
    name: payload.name ?? '',
    role: payload.role ?? 'member',
    iat: payload.iat,
    exp: payload.exp,
    scopes: scopesForRole(payload.role ?? 'member'),
  });
});

// Persistent sessions: exchange the HttpOnly refresh cookie for a fresh access token, and real
// server-side logout (revokes the refresh token, not just the client cookie). Mounted BEFORE the
// bridge/canister proxies so these are handled locally and never forwarded upstream.
//
// Rate limiting note: an in-memory express-rate-limit is ineffective on Netlify (each function
// invocation is isolated, no shared counter) and trips ERR_ERL_* under serverless proxies. Brute
// force is bounded instead by edge limits (see hub/gateway/README.md) and, more fundamentally, by
// the opaque high-entropy token + rotation/reuse detection in refresh-token-core.mjs.
app.options(
  ['/api/v1/auth/refresh', '/api/v1/auth/logout', '/api/v1/auth/establish-refresh'],
  (_req, res) => res.status(204).end()
);
app.post(
  '/api/v1/auth/refresh',
  createRefreshHandler({
    store: refreshStore,
    issueAccessToken: issueAccessTokenForSub,
    cookieOptions: refreshCookiePolicy,
    meta: (req) => ({ ua: String(req.headers['user-agent'] || '').slice(0, 256) }),
  })
);
app.post(
  '/api/v1/auth/establish-refresh',
  createEstablishRefreshHandler({
    store: refreshStore,
    verifyHumanSession: (token) =>
      verifyHumanSessionAccessToken(token, SESSION_SECRET, SESSION_SECRET_PREVIOUS),
    cookieOptions: refreshCookiePolicy,
    isBrowserOriginAllowed: (originHeader) =>
      isEstablishRefreshBrowserOriginAllowed(originHeader, corsOrigins, BASE_URL, isWwwApexPair),
    acceptIncludesCliMediaType: acceptIncludesRefreshTokenCli,
    meta: (req) => ({ ua: String(req.headers['user-agent'] || '').slice(0, 256) }),
  })
);
app.post(
  '/api/v1/auth/logout',
  (_req, res, next) => {
    clearBillingCookie(res);
    next();
  },
  createLogoutHandler({ store: refreshStore, cookieOptions: refreshCookiePolicy })
);
// On a persistent gateway (local/Docker/VPS) opportunistically prune dead refresh records at
// startup. Skipped on Netlify, where the blob store is provisioned per-invocation and a cold-start
// prune would add latency to the first request; rely on rotation/expiry to keep the store small.
if (!process.env.NETLIFY) {
  Promise.resolve()
    .then(() => pruneGatewayRefreshTokens())
    .catch(() => { /* best effort; never fatal */ });
}

const gatewayOauthBlocked = oauthDisabledGuard(offlineLockedActive, GATEWAY_DATA_DIR);

registerLocalAuthRoutes(app, {
  dataDir: GATEWAY_DATA_DIR,
  sessionSecret: SESSION_SECRET,
  jwtExpiry: JWT_EXPIRY,
  offlineLockedActive,
  adminUserIdsSet,
  issueRefreshCookie: async (res, req, sub) => issueRefreshCookieSafe(res, req, sub),
});

// Auth: login redirect — plan routes GET /auth/login, GET /auth/callback/google|github. Preserve invite in state for post-login redirect.
// Phase D3: mcp_state query param is passed through OAuth state for MCP authorization flow.
// C1/C3 (COMPANION-APP-OAUTH-SERVERSIDE-GATE §6): native_state query param is passed
// through OAuth state for the native client authorization flow (prefix "native:").
app.get('/auth/login', gatewayOauthBlocked, (req, res, next) => {
  // Google returns to the API domain. Start there before setting its host-only login cookie.
  const host = req.get('host')?.toLowerCase();
  if (req.method === 'GET' && (host === 'knowtation-gateway.netlify.app' || host === 'knowtation-gateway.netlify.app:443')) {
    return res.set('Cache-Control', 'no-store').redirect(302, 'https://api.knowtation.store' + req.url);
  }
  const provider = (req.query.provider || 'google').toLowerCase();
  const invite = typeof req.query.invite === 'string' ? req.query.invite.trim() : '';
  const mcpState = typeof req.query.mcp_state === 'string' ? req.query.mcp_state.trim() : '';
  const nativeState = typeof req.query.native_state === 'string' ? req.query.native_state.trim() : '';
  let state;
  if (mcpState) {
    state = `mcp:${mcpState}`;
  } else if (nativeState) {
    // Prefix distinguishes native auth round-trips from MCP round-trips in the IDP callback.
    state = `native:${nativeState}`;
  } else {
    state = invite || undefined;
  }
  if (provider === 'google' && process.env.GOOGLE_CLIENT_ID) {
    const ordinaryHub = !state || !/^(mcp|native|scooling):/.test(state);
    const options = {
      scope: ordinaryHub ? ['profile', 'email'] : ['profile'],
      state: startGoogleLogin(res, state, SESSION_SECRET, BASE_URL.startsWith('https://')),
    };
    if (ordinaryHub) options.prompt = 'select_account';
    return passport.authenticate('google', options)(req, res, next);
  }
  if (provider === 'github' && process.env.GITHUB_CLIENT_ID) {
    return passport.authenticate('github', { scope: ['user:email'], state })(req, res, next);
  }
  return res.status(400).json({ error: `Unknown or disabled provider: ${provider}`, code: 'BAD_REQUEST' });
});

function postLoginRedirect(token, continuation) {
  if (!token) return HUB_UI_ORIGIN + '/hub/?auth_error=1';
  const state = typeof continuation === 'string' ? continuation.trim() : '';
  // H-5: Scooling hosted sign-in — return JWT to allowlisted Scooling /auth/callback via fragment.
  if (state.startsWith('scooling:')) {
    const callbackUrl = state.slice('scooling:'.length);
    try {
      const parsed = new URL(callbackUrl);
      const allowlist = String(process.env.SCOOLING_HOSTED_AUTH_ORIGIN_ALLOWLIST || '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      const originAllowed = allowlist.some((entry) => {
        try {
          return new URL(entry).origin === parsed.origin;
        } catch {
          return false;
        }
      });
      if (
        parsed.protocol === 'https:' &&
        parsed.pathname === '/auth/callback' &&
        originAllowed
      ) {
        return `${parsed.origin}${parsed.pathname}${parsed.search}#token=${encodeURIComponent(token)}`;
      }
    } catch {
      /* fall through to auth_error */
    }
    return HUB_UI_ORIGIN + '/hub/?auth_error=1';
  }
  let fragment = `token=${encodeURIComponent(token)}`;
  if (state.length > 0) fragment += '&invite=' + encodeURIComponent(state);
  return `${HUB_UI_ORIGIN}/hub/#${fragment}`;
}

app.get(
  '/auth/callback/google',
  gatewayOauthBlocked,
  (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const continuation = acceptGoogleLogin(req, res, SESSION_SECRET, SESSION_SECRET_PREVIOUS, BASE_URL.startsWith('https://'));
    if (continuation === null) {
      return res.status(400).type('text').send('This sign-in could not be confirmed. Return to Knowtation and sign in again.');
    }
    res.locals.googleLoginContinuation = continuation;
    return next();
  },
  passport.authenticate('google', { session: false }),
  async (req, res) => {
    const state = res.locals.googleLoginContinuation;
    if (state.startsWith('mcp:') && app._mcpOAuthProvider) {
      const sub = userId(req.user);
      if (!sub) return res.status(401).json({ error: 'auth_failed' });
      return app._mcpOAuthProvider.completeMcpAuthorization(state.slice(4), sub, res);
    }
    // C1/C3: native client authorization flow (COMPANION-APP-OAUTH-SERVERSIDE-GATE §6).
    if (state.startsWith('native:') && app._nativeOAuthProvider) {
      const sub = userId(req.user);
      if (!sub) return res.status(401).json({ error: 'auth_failed' });
      return app._nativeOAuthProvider.completeNativeAuthorization(state.slice(7), sub, res);
    }
    const token = issueToken(req.user);
    if (!/^(mcp|native|scooling):/.test(state)) {
      const recipient = issueGoogleBillingRecipient(userId(req.user), req.user.billingEmail, SESSION_SECRET);
      if (recipient) res.cookie(GOOGLE_BILLING_COOKIE, recipient, billingCookiePolicy());
      else clearBillingCookie(res);
    }
    await issueRefreshCookieSafe(res, req, userId(req.user));
    res.redirect(postLoginRedirect(token, state));
  }
);
app.get(
  '/auth/callback/github',
  gatewayOauthBlocked,
  passport.authenticate('github', { session: false }),
  async (req, res) => {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (state.startsWith('mcp:') && app._mcpOAuthProvider) {
      const sub = userId(req.user);
      if (!sub) return res.status(401).json({ error: 'auth_failed' });
      return app._mcpOAuthProvider.completeMcpAuthorization(state.slice(4), sub, res);
    }
    // C1/C3: native client authorization flow (COMPANION-APP-OAUTH-SERVERSIDE-GATE §6).
    if (state.startsWith('native:') && app._nativeOAuthProvider) {
      const sub = userId(req.user);
      if (!sub) return res.status(401).json({ error: 'auth_failed' });
      return app._nativeOAuthProvider.completeNativeAuthorization(state.slice(7), sub, res);
    }
    const token = issueToken(req.user);
    await issueRefreshCookieSafe(res, req, userId(req.user));
    res.redirect(postLoginRedirect(token, state));
  }
);

// Hub UI may call login under /api/v1/auth for consistency — redirect to /auth (preserve invite for post-login consume)
app.get('/api/v1/auth/login', gatewayOauthBlocked, (req, res) => {
  const provider = (req.query.provider || 'google').toLowerCase();
  let url = `${BASE_URL}/auth/login?provider=${encodeURIComponent(provider)}`;
  const invite = typeof req.query.invite === 'string' ? req.query.invite.trim() : '';
  if (invite) url += '&invite=' + encodeURIComponent(invite);
  res.redirect(url);
});

// Phase D2/D3 + Phase A durable MCP OAuth: MCP gateway + OAuth 2.1.
// MCP requires stateful sessions (SSE, session pool) that are incompatible with Netlify's
// serverless function model (26s timeout, no shared memory between invocations).
// On Netlify, these stateful OAuth providers and the MCP session router stay unmounted.
// The full /mcp session endpoint requires a persistent Express server (local dev, Docker, VPS,
// or a dedicated MCP host like Railway/Fly.io). See docs/AGENT-INTEGRATION.md §2 (hosted MCP).
// Offline-locked mode: durable agent auth is unsupported — MCP + native OAuth stay unmounted
// (docs/DURABLE-AGENT-AUTH-SPEC.md §14).
// Register required routers synchronously, before the /api/v1 catch-all and listen.
// Import or construction failures must abort startup, never serve a partial gateway.
if (shouldMountDurableAgentAuth({
  sessionSecret: SESSION_SECRET,
  netlify: Boolean(process.env.NETLIFY),
  offlineLockedActive,
})) {
  const oauthProvider = new KnowtationOAuthProvider({
    sessionSecret: SESSION_SECRET,
    sessionSecretPrevious: SESSION_SECRET_PREVIOUS,
    baseUrl: BASE_URL,
    // Phase A: reuse the same durable refresh store as native OAuth (strong file backend).
    refreshStore,
  });
  app._mcpOAuthProvider = oauthProvider;
  // @modelcontextprotocol/sdk OAuth routes use express-rate-limit behind Nginx. The limiter's
  // default validations (X-Forwarded-For vs Express trust proxy) still throw ERR_ERL_* on some
  // Express/SDK mount combinations. Disable express-rate-limit validations for these routes only;
  // limits stay on; edge limits remain in Nginx (gateway deploy notes in hub/gateway/README.md).
  const mcpOAuthSdkRateLimitOpts = {
    rateLimit: { validate: false },
  };
  app.use(mcpAuthRouter({
    provider: oauthProvider,
    issuerUrl: new URL(BASE_URL),
    scopesSupported: ['vault:read', 'vault:write', 'vault:admin'],
    authorizationOptions: mcpOAuthSdkRateLimitOpts,
    tokenOptions: mcpOAuthSdkRateLimitOpts,
    clientRegistrationOptions: mcpOAuthSdkRateLimitOpts,
    revocationOptions: mcpOAuthSdkRateLimitOpts,
  }));
  console.log('[gateway] MCP OAuth 2.1 endpoints mounted (durable refresh store)');

  // C1–C6 (COMPANION-APP-OAUTH-SERVERSIDE-GATE §6): native client OAuth 2.1 endpoints.
  // The native path issues web-session JWTs (issueToken shape) instead of mcp_access
  // tokens, uses refresh-token-core for durable rotation, enforces loopback-only
  // redirect URIs, validates redirect_uri at exchange, and applies a scope ceiling.
  // Mounted only on the persistent gateway host — same guard as the MCP router.
  const { router: nativeRouter, completeNativeAuthorization } = createNativeOAuthRouter({
    baseUrl: BASE_URL,
    loginUrl: `${BASE_URL}/auth/login`,
    issueAccessToken: issueAccessTokenForSub,
    // C6: grantedScopes resolves the scope ceiling via roleForSub; unknown sub → member.
    grantedScopes: (sub) => scopesForRole(roleForSub(sub)),
    // C2/C4: reuse the same durable refresh store as the web session so rotation +
    // reuse-detection use the same family records. Store is file-backed on this host.
    refreshStore,
  });
  // Bind completeNativeAuthorization so IDP callbacks can reach it (see /auth/callback/*).
  app._nativeOAuthProvider = { completeNativeAuthorization };
  app.use('/api/v1/auth/native', nativeRouter);
  console.log('[gateway] Native OAuth 2.1 endpoints mounted at /api/v1/auth/native');

  // C4: opportunistically prune expired native auth codes at startup.
  pruneExpiredCodes().catch(() => { /* best effort; never fatal */ });

  // Phase B: RFC 8628 device authorization — Hub “Connect cloud agent”.
  const { router: deviceRouter } = createDeviceOAuthRouter({
    baseUrl: BASE_URL,
    sessionSecret: SESSION_SECRET,
    refreshStore,
    getUserId,
    grantedScopes: (sub) => scopesForRole(roleForSub(sub)),
    hubVerificationPath: '/hub/#settings/integrations',
  });
  app.use('/api/v1/auth/device', deviceRouter);
  console.log('[gateway] Device OAuth (RFC 8628) mounted at /api/v1/auth/device');
  pruneExpiredDeviceCodes().catch(() => { /* best effort; never fatal */ });
} else if (SESSION_SECRET && process.env.NETLIFY) {
  console.log('[gateway] MCP OAuth/session endpoints skipped on Netlify (stateful sessions require persistent server)');
} else if (SESSION_SECRET && offlineLockedActive) {
  console.log('[gateway] MCP/native OAuth skipped: offline-locked mode (durable agent auth unsupported)');
}

// Phase C — scoped REST agent credentials. Mounted on Netlify REST (unlike MCP OAuth).
if (SESSION_SECRET) {
  const { router: agentCredRouter } = createAgentCredentialRouter({
    sessionSecret: SESSION_SECRET,
    getSessionSub: getUserId,
    getSessionPayload: getBearerPayload,
    grantedScopes: (sub) => scopesForRole(roleForSub(sub)),
    offlineLockedActive,
  });
  app.use('/api/v1/auth/agent', agentCredRouter);
  console.log('[gateway] Phase C agent credentials mounted at /api/v1/auth/agent');
}

if (BRIDGE_URL && CANISTER_URL && !process.env.NETLIFY) {
  const mcpRouter = createMcpProxyRouter({
    getUserId,
    getHostedAccessContext,
    canisterUrl: CANISTER_URL,
    canisterAuthSecret: CANISTER_AUTH_SECRET,
    bridgeUrl: BRIDGE_URL,
    gatewayApiBaseUrl: BASE_URL.replace(/\/$/, ''),
    sessionSecret: SESSION_SECRET || '',
  });
  app.use('/mcp', mcpRouter);
  console.log('[gateway] MCP endpoint mounted at /mcp');
  if (!CANISTER_AUTH_SECRET) {
    console.warn(
      '[gateway] MCP /mcp: CANISTER_AUTH_SECRET is empty. Direct canister HTTP calls from hosted MCP (list_notes, get_note, write, enrich; summarize note fetches) send no X-Gateway-Auth and the canister returns GATEWAY_AUTH_REQUIRED. Set the same CANISTER_AUTH_SECRET as the Netlify gateway and as configured on the canister (admin_set_gateway_auth_secret), then pm2 restart with --update-env.'
    );
  }
} else if (process.env.NETLIFY) {
  app.all('/mcp', (_req, res) => {
    res.status(503).json({
      error: 'MCP endpoint requires a persistent server. Connect to the dedicated MCP host or use self-hosted deployment.',
      code: 'MCP_NETLIFY_UNSUPPORTED',
      docs: 'https://github.com/aaronrene/knowtation/blob/main/docs/AGENT-INTEGRATION.md',
    });
  });
}

// Connect GitHub + Back up now: proxy to bridge when BRIDGE_URL is set (single origin for UI)
if (BRIDGE_URL) {
  app.get('/api/v1/auth/github-connect', (req, res) => {
    const q = new URLSearchParams(req.query).toString();
    res.redirect(`${BRIDGE_URL}/auth/github-connect${q ? '?' + q : ''}`);
  });
  // Browsers send OPTIONS preflight before POST with Authorization + JSON body. The bridge only
  // registers POST /api/v1/vault/sync, so proxying OPTIONS returns 404 and surfaces as "Failed to fetch".
  app.all('/api/v1/vault/sync', async (req, res) => {
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    const url = BRIDGE_URL + '/api/v1/vault/sync' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    await proxyTo(BRIDGE_URL, url, req, res);
  });
  app.all('/api/v1/vaults/:vaultId', async (req, res) => {
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    if (req.method !== 'DELETE') {
      return res.status(405).json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' });
    }
    if (!(await runBillingGate(req, res, getUserId))) return;
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const url =
      BRIDGE_URL + '/api/v1/vaults/' + encodeURIComponent(req.params.vaultId) + q;
    await proxyTo(BRIDGE_URL, url, req, res);
  });
  app.get('/api/v1/vault/github-status', async (req, res) => {
    const url = BRIDGE_URL + '/api/v1/vault/github-status' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    await proxyTo(BRIDGE_URL, url, req, res);
  });
  app.post('/api/v1/search', async (req, res) => {
    if (!(await runBillingGate(req, res, getUserId))) return;
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/search', req, res);
  });
  app.post('/api/v1/index', async (req, res) => {
    if (!(await runBillingGate(req, res, getUserId))) return;
    const uid = getUserId(req);
    const headers = { ...req.headers, host: new URL(BRIDGE_URL).host };
    delete headers.origin;
    delete headers.referer;
    const opts = { method: 'POST', headers };
    const payload =
      req.body === undefined ? undefined : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (payload !== undefined) {
      opts.body = payload;
      stripStaleOutboundBodyHeaders(headers);
    }
    try {
      const upstream = await fetch(BRIDGE_URL + '/api/v1/index', opts);
      const body = await upstream.text();
      if (uid) await recordIndexingTokensAfterBridgeIndex(uid, upstream.status, body);
      const hop = filterUpstreamResponseHeadersForDecodedBody(upstream.headers.entries());
      res.status(upstream.status).set(Object.fromEntries(hop));
      res.send(body);
    } catch (e) {
      console.error('Gateway proxy (bridge) error:', e.message);
      res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
    }
  });
  // GET /api/v1/index/status — read-only sidecar describing the last successful
  // index + whether a background job is currently in flight. Added in May 2026
  // alongside the auto-routing index path (PR #205) so the Hub UI can render
  // `Last indexed: N minutes ago` next to the Re-index button.
  //
  // Auth scoping happens at the bridge (`requireBridgeAuth` + vault-scoping).
  // We deliberately DO NOT run `runBillingGate` here — this is a passive read,
  // not a billable index operation, and the Hub UI calls this on every page
  // load (so charging would be both incorrect and abusive).
  //
  // See `test/gateway-index-status-proxy.test.mjs` for the contract test that
  // prevents this handler from being silently removed.
  app.get('/api/v1/index/status', async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/index/status', req, res);
  });
  // Roles & invites: proxy to bridge (bridge has persistent storage)
  app.get('/api/v1/roles', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + req.originalUrl, req, res);
  });
  app.post('/api/v1/roles', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/roles', req, res);
  });
  app.post('/api/v1/roles/evaluator-may-approve', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/roles/evaluator-may-approve', req, res);
  });
  app.get('/api/v1/invites', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + req.originalUrl, req, res);
  });
  app.post('/api/v1/invites', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/invites', req, res);
  });
  app.delete('/api/v1/invites/:token', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/invites/' + encodeURIComponent(req.params.token), req, res);
  });
  app.post('/api/v1/invites/consume', (req, res, next) => {
    const uid = getUserId(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    next();
  }, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/invites/consume', req, res);
  });
  app.get('/api/v1/workspace', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/workspace', req, res);
  });
  app.post('/api/v1/workspace', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/workspace', req, res);
  });
  app.get('/api/v1/vault-access', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/vault-access', req, res);
  });
  app.post('/api/v1/vault-access', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/vault-access', req, res);
  });
  app.get('/api/v1/scope', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/scope', req, res);
  });
  app.post('/api/v1/scope', requireAdmin, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/scope', req, res);
  });
  app.get('/api/v1/hosted-context', async (req, res, next) => {
    const uid = getUserId(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    next();
  }, async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/hosted-context', req, res);
  });

  // Memory routes: proxy to bridge (per-user/vault isolation handled by bridge)
  app.get('/api/v1/memory/:key', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory/' + encodeURIComponent(req.params.key) + q, req, res);
  });
  app.post('/api/v1/memory/store', async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory/store', req, res);
  });
  app.get('/api/v1/memory', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory' + q, req, res);
  });
  app.post('/api/v1/memory/search', async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory/search', req, res);
  });
  app.delete('/api/v1/memory/clear', async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory/clear', req, res);
  });
  app.get('/api/v1/memory-stats', async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory-stats', req, res);
  });
  // Consolidation routes: proxy to bridge with billing gate on POST
  app.post('/api/v1/memory/consolidate', async (req, res) => {
    if (!(await runBillingGate(req, res, getUserId))) return;
    const uid = getUserId(req);
    try {
      const db = await loadBillingDb();
      const raw = db.users?.[uid] || defaultUserRecord(uid);
      const u = normalizeBillingUser(raw);
      req.body = mergeConsolidateRequestBodyWithBillingDefaults(
        req.body && typeof req.body === 'object' ? req.body : {},
        u,
      );
    } catch (_) {
      /* fail open: bridge merges with billing file / defaults */
    }
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory/consolidate', req, res);
  });
  app.get('/api/v1/memory/consolidate/status', async (req, res) => {
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/memory/consolidate/status', req, res);
  });

  // Calendar routes (hosted parity — step 12): proxy read + toggle PATCH to bridge event store.
  app.get('/api/v1/calendar/timeline', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/calendar/timeline' + q, req, res);
  });
  app.get('/api/v1/calendar/agent-context', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/calendar/agent-context' + q, req, res);
  });
  app.get('/api/v1/calendar/source-calendars', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/calendar/source-calendars' + q, req, res);
  });
  app.patch('/api/v1/calendar/source-calendars/:id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/calendar/source-calendars/' + encodeURIComponent(req.params.id) + q,
      req,
      res,
    );
  });
  app.post('/api/v1/calendar/events/import', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/calendar/events/import' + q, req, res);
  });

  // Calendar OAuth connectors (Phase 1D hosted parity — INF-KN-1): proxy to bridge event store.
  app.get('/api/v1/calendar/connectors/callback', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/calendar/connectors/callback' + q, req, res);
  });
  app.post('/api/v1/calendar/connectors', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/calendar/connectors' + q, req, res);
  });
  app.get('/api/v1/calendar/connectors', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/calendar/connectors' + q, req, res);
  });
  app.post('/api/v1/calendar/connectors/:id/sync', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/calendar/connectors/' + encodeURIComponent(req.params.id) + '/sync' + q,
      req,
      res,
    );
  });
  app.delete('/api/v1/calendar/connectors/:id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/calendar/connectors/' + encodeURIComponent(req.params.id) + q,
      req,
      res,
    );
  });

  // Docs connectors (KN-DOCS-SYNC-b) — proxy to bridge; gates hard-coded false in lib.
  app.get('/api/v1/docs/connectors/callback', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/docs/connectors/callback' + q, req, res);
  });
  app.post('/api/v1/docs/connectors', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/docs/connectors' + q, req, res);
  });
  app.get('/api/v1/docs/connectors', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/docs/connectors' + q, req, res);
  });
  app.get('/api/v1/docs/connectors/:id/files', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/docs/connectors/' + encodeURIComponent(req.params.id) + '/files' + q,
      req,
      res,
    );
  });
  app.post('/api/v1/docs/connectors/:id/import', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/docs/connectors/' + encodeURIComponent(req.params.id) + '/import' + q,
      req,
      res,
    );
  });
  app.post('/api/v1/docs/connectors/:id/sync', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/docs/connectors/' + encodeURIComponent(req.params.id) + '/sync' + q,
      req,
      res,
    );
  });
  app.delete('/api/v1/docs/connectors/:id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/docs/connectors/' + encodeURIComponent(req.params.id) + q,
      req,
      res,
    );
  });

  // Flow routes (hosted parity — 7A-L2b): proxy read projections (+ grants when gate on).
  const isFlowHostedProjectionEnabled = () => {
    const v = process.env.FLOW_HOSTED_PROJECTION_ENABLED;
    return v === '1' || v === 'true';
  };
  app.get('/api/v1/flows/:id/projection', async (req, res) => {
    const harness = typeof req.query.harness === 'string' ? req.query.harness.trim() : '';
    if (harness === 'agent_bundle' && !isFlowHostedProjectionEnabled()) {
      return res.status(403).json({
        error: 'Hosted agent_bundle projection disabled',
        code: 'FLOW_HOSTED_PROJECTION_DISABLED',
      });
    }
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/flows/' + encodeURIComponent(req.params.id) + '/projection' + q,
      req,
      res,
    );
  });
  app.get('/api/v1/flows/external-grants', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/flows/external-grants' + q, req, res);
  });
  app.post('/api/v1/flows/:id/external-grants', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/flows/' + encodeURIComponent(req.params.id) + '/external-grants' + q,
      req,
      res,
    );
  });
  app.delete('/api/v1/flows/external-grants/:grant_id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/flows/external-grants/' + encodeURIComponent(req.params.grant_id) + q,
      req,
      res,
    );
  });

  // Flow authoring write-back (hosted parity — FLOW-WRITE-LIVE-GATEWAY-PROXY).
  // Must register BEFORE the /api/v1 canister catch-all.
  // Static /import before /:id/proposals so "import" is never treated as a flow id.
  app.post('/api/v1/flows/import', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/flows/import' + q, req, res);
  });
  app.post('/api/v1/flows', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/flows' + q, req, res);
  });
  app.post('/api/v1/flows/:id/proposals', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/proposals' +
        q,
      req,
      res,
    );
  });

  // Flow capture flywheel (hosted parity — FLOW-CAPTURE-LIVE-KN-b / FCL-C10).
  // Static capture/candidates before catch-all so hosted observe/propose is not canister limbo.
  // KN capture envs stay default OFF (handlers refuse); Wave 2 never admits T5 self-apply.
  app.post('/api/v1/flows/capture/observe', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/flows/capture/observe' + q, req, res);
  });
  app.get('/api/v1/flows/candidates', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/flows/candidates' + q, req, res);
  });
  app.post('/api/v1/flows/candidates/:id/propose', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/candidates/' +
        encodeURIComponent(req.params.id) +
        '/propose' +
        q,
      req,
      res,
    );
  });
  app.post('/api/v1/flows/candidates/:id/dismiss', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/candidates/' +
        encodeURIComponent(req.params.id) +
        '/dismiss' +
        q,
      req,
      res,
    );
  });

  // Capture Hub-complete apply + Flow list/get (CAPTURE-HOSTED-APPLY-KN-b).
  // apply-approved is the ops recovery surface (CHA-C11); the mandatory path is the
  // gateway post-approve hook (maybeApplyHostedCaptureAfterApprove).
  app.post('/api/v1/flows/capture/proposals/:proposal_id/apply-approved', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/capture/proposals/' +
        encodeURIComponent(req.params.proposal_id) +
        '/apply-approved' +
        q,
      req,
      res,
    );
  });

  // Flow run / consent (hosted parity — SITE-FINISH-FLOW-RUN-KN-b / §FR.0.4).
  // Register BEFORE GET /api/v1/flows/:id so "runs" paths are not stolen as flow ids.
  // Static GET /api/v1/flow-runs/:run_id before flows/:id/runs for hosted read parity.
  // KN FLOW_RUN_WRITES_ENABLED / FLOW_AUTOMATABLE_EXECUTION_ENABLED stay default OFF.
  app.get('/api/v1/flow-runs/:run_id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/flow-runs/' + encodeURIComponent(req.params.run_id) + q,
      req,
      res,
    );
  });
  app.get('/api/v1/flows/:id/runs', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/runs' +
        q,
      req,
      res,
    );
  });
  app.post('/api/v1/flows/:id/runs', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/runs' +
        q,
      req,
      res,
    );
  });
  app.post('/api/v1/flows/:id/runs/:run_id/advance', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/runs/' +
        encodeURIComponent(req.params.run_id) +
        '/advance' +
        q,
      req,
      res,
    );
  });
  app.post('/api/v1/flows/:id/runs/:run_id/evidence', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/runs/' +
        encodeURIComponent(req.params.run_id) +
        '/evidence' +
        q,
      req,
      res,
    );
  });
  app.post('/api/v1/flows/:id/runs/:run_id/execute-automatable', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/runs/' +
        encodeURIComponent(req.params.run_id) +
        '/execute-automatable' +
        q,
      req,
      res,
    );
  });
  app.post('/api/v1/flows/:id/runs/:run_id/submit-review', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/runs/' +
        encodeURIComponent(req.params.run_id) +
        '/submit-review' +
        q,
      req,
      res,
    );
  });
  app.post('/api/v1/flows/:id/runs/:run_id/consent', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/flows/' +
        encodeURIComponent(req.params.id) +
        '/runs/' +
        encodeURIComponent(req.params.run_id) +
        '/consent' +
        q,
      req,
      res,
    );
  });

  // CHA-C5 ordering: these two GETs are registered AFTER flows/:id/projection,
  // flows/external-grants, flows/candidates, and flows/:id/runs above, so those
  // static/deeper routes always win; both still register before the /api/v1 catch-all.
  app.get('/api/v1/flows', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/flows' + q, req, res);
  });
  app.get('/api/v1/flows/:id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/flows/' + encodeURIComponent(req.params.id) + q,
      req,
      res,
    );
  });

  // Agent delegation (hosted parity — 7C-L1): proxy to bridge when DELEGATION_ENABLED on bridge.
  app.post('/api/v1/agents/identities', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/agents/identities' + q, req, res);
  });
  app.get('/api/v1/agents/identities', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/agents/identities' + q, req, res);
  });
  app.post('/api/v1/delegation/consents', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/delegation/consents' + q, req, res);
  });
  app.post('/api/v1/delegation/proposals/:proposal_id/apply-approved', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/delegation/proposals/' +
        encodeURIComponent(req.params.proposal_id) +
        '/apply-approved' +
        q,
      req,
      res,
    );
  });
  app.delete('/api/v1/delegation/consents/:consent_id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/delegation/consents/' + encodeURIComponent(req.params.consent_id) + q,
      req,
      res,
    );
  });
  app.post('/api/v1/delegation/grants', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/delegation/grants' + q, req, res);
  });
  app.post('/api/v1/delegation/grants/renew-personal', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/delegation/grants/renew-personal' + q, req, res);
  });
  app.post('/api/v1/delegation/grants/validate', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/delegation/grants/validate' + q, req, res);
  });
  app.get('/api/v1/delegation/helper-access', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/delegation/helper-access' + q, req, res);
  });
  app.get('/api/v1/delegation/grants', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/delegation/grants' + q, req, res);
  });
  app.delete('/api/v1/delegation/grants/:grant_id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/delegation/grants/' + encodeURIComponent(req.params.grant_id) + q,
      req,
      res,
    );
  });
  app.post('/api/v1/delegation/audit', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/delegation/audit' + q, req, res);
  });

  // External Agent Protocol routes (7D-b-b)
  app.get('/api/v1/agent-protocol/tasks', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/agent-protocol/tasks' + q, req, res);
  });
  app.post('/api/v1/agent-protocol/tasks/:id/claim', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/agent-protocol/tasks/' + encodeURIComponent(req.params.id) + '/claim' + q, req, res);
  });
  app.post('/api/v1/agent-protocol/tasks/:id/complete', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/agent-protocol/tasks/' + encodeURIComponent(req.params.id) + '/complete' + q, req, res);
  });
  app.post('/api/v1/agent-protocol/tasks/:id/needs-input', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/agent-protocol/tasks/' + encodeURIComponent(req.params.id) + '/needs-input' + q, req, res);
  });
  app.post('/api/v1/agent-protocol/tasks/:id/heartbeat', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/agent-protocol/tasks/' + encodeURIComponent(req.params.id) + '/heartbeat' + q, req, res);
  });

  // Task routes (hosted parity — 2G): proxy read + write propose to bridge event/flow store.
  app.get('/api/v1/tasks', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/tasks' + q, req, res);
  });
  app.get('/api/v1/tasks/:id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/tasks/' + encodeURIComponent(req.params.id) + q,
      req,
      res,
    );
  });
  app.get('/api/v1/task-loops', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/task-loops' + q, req, res);
  });
  app.get('/api/v1/task-loops/:loop_id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/task-loops/' + encodeURIComponent(req.params.loop_id) + q,
      req,
      res,
    );
  });
  app.post('/api/v1/loop-pass-audit', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/loop-pass-audit' + q, req, res);
  });
  app.post('/api/v1/tasks/proposals', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/tasks/proposals' + q, req, res);
  });
  app.post('/api/v1/task-loops/proposals', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/task-loops/proposals' + q, req, res);
  });
  app.post('/api/v1/task-loops/:loop_id/instances/proposals', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/task-loops/' +
        encodeURIComponent(req.params.loop_id) +
        '/instances/proposals' +
        q,
      req,
      res,
    );
  });

  app.get('/api/v1/learning-paths', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/learning-paths' + q, req, res);
  });
  app.get('/api/v1/learning-paths/:path_id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/learning-paths/' + encodeURIComponent(req.params.path_id) + q,
      req,
      res,
    );
  });
  app.post('/api/v1/learning-paths/proposals', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/learning-paths/proposals' + q, req, res);
  });
  app.post('/api/v1/learning-paths/proposals/:proposal_id/apply-approved', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/learning-paths/proposals/' +
        encodeURIComponent(req.params.proposal_id) +
        '/apply-approved' +
        q,
      req,
      res,
    );
  });

  // Media write surfaces (SEC-SEAM-MEDIA-b / SM-C7): proxy to bridge BEFORE the
  // /api/v1 canister catch-all. Static import-consents routes register before
  // GET /api/v1/attachments/:id so the consent path is never read as an id.
  app.post('/api/v1/attachments/link-proposals', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/attachments/link-proposals' + q, req, res);
  });
  app.post('/api/v1/attachments/attach-proposals', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/attachments/attach-proposals' + q, req, res);
  });
  app.post('/api/v1/attachments/import-consents', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/attachments/import-consents' + q, req, res);
  });
  app.get('/api/v1/attachments/import-consents', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/attachments/import-consents' + q, req, res);
  });
  app.delete('/api/v1/attachments/import-consents/:id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/attachments/import-consents/' + encodeURIComponent(req.params.id) + q,
      req,
      res,
    );
  });
  // Ops recovery surface (SM-C12); the mandatory path is the gateway post-approve
  // hook (maybeApplyHostedMediaAfterApprove).
  app.post('/api/v1/attachments/proposals/:proposal_id/apply-approved', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL +
        '/api/v1/attachments/proposals/' +
        encodeURIComponent(req.params.proposal_id) +
        '/apply-approved' +
        q,
      req,
      res,
    );
  });
  app.get('/api/v1/attachments', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/attachments' + q, req, res);
  });
  app.get('/api/v1/attachments/:id', async (req, res) => {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    await proxyTo(
      BRIDGE_URL,
      BRIDGE_URL + '/api/v1/attachments/' + encodeURIComponent(req.params.id) + q,
      req,
      res,
    );
  });

  // Phase 18: image upload — gateway buffers the file, fetches GitHub token from bridge,
  // then commits directly to GitHub (avoids forwarding a multipart body to another Lambda).
  app.post(/^\/api\/v1\/notes\/(.+)\/upload-image$/, async (req, res) => {
    const uid = getUserId(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });

    // 1. Get GitHub connection (token + repo) from bridge.
    let ghToken, ghRepo;
    try {
      const tokenRes = await fetch(`${BRIDGE_URL}/api/v1/vault/github-token`, {
        headers: { authorization: req.headers.authorization || '' },
      });
      if (!tokenRes.ok) {
        const errData = await tokenRes.json().catch(() => ({}));
        return res.status(tokenRes.status).json({
          error: errData.error || 'GitHub not connected',
          code: errData.code || 'GITHUB_NOT_CONNECTED',
        });
      }
      const data = await tokenRes.json();
      ghToken = data.token;
      ghRepo = data.repo;
    } catch (e) {
      return res.status(502).json({ error: 'Could not reach bridge', code: 'BAD_GATEWAY' });
    }
    if (!ghToken) return res.status(400).json({ error: 'GitHub not connected', code: 'GITHUB_NOT_CONNECTED' });
    if (!ghRepo) return res.status(400).json({ error: 'GitHub repo not set. Back up once first to set the remote.', code: 'GITHUB_NOT_CONFIGURED' });

    // 2. Buffer the uploaded file from the multipart body.
    let fileBuffer, originalName, mimeType;
    try {
      const raw = await bufferImportRequestBody(req);
      const ct = req.headers['content-type'] || '';
      const boundaryMatch = ct.match(/boundary=([^\s;]+)/i);
      if (!boundaryMatch) return res.status(400).json({ error: 'Content-Type boundary missing', code: 'BAD_REQUEST' });
      const boundary = boundaryMatch[1];
      // Parse the first file part from the multipart body manually (avoids multer dependency).
      const parsed = parseMultipartFile(raw, boundary);
      if (!parsed) return res.status(400).json({ error: 'image file required', code: 'BAD_REQUEST' });
      fileBuffer = parsed.data;
      originalName = parsed.filename || 'image.jpg';
      mimeType = parsed.contentType || 'application/octet-stream';
    } catch (e) {
      return res.status(500).json({ error: 'Could not read upload body', code: 'INTERNAL_ERROR' });
    }

    // 3. Validate extension, content-type, and magic bytes.
    try { validateImageExtension(originalName); } catch (e) {
      return res.status(400).json({ error: e.message, code: 'BAD_REQUEST' });
    }
    if (!mimeType.toLowerCase().startsWith('image/')) {
      return res.status(400).json({ error: 'File content-type must be image/*', code: 'BAD_REQUEST' });
    }
    const ext = originalName.split('.').pop().toLowerCase();
    const magicOk = validateMagicBytes(fileBuffer, ext);
    if (!magicOk) {
      return res.status(400).json({ error: 'File content does not match declared image type', code: 'BAD_REQUEST' });
    }

    // 4. Commit to GitHub directly from the gateway.
    try {
      const now = new Date();
      const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
      const uniqueName = `${Date.now()}-${safeName}`;
      const repoFilePath = `media/images/${yearMonth}/${uniqueName}`;
      const result = await commitImageToRepo({
        accessToken: ghToken,
        repoUrl: ghRepo,
        filePath: repoFilePath,
        fileBuffer,
        commitMessage: `Add image: ${safeName}`,
      });
      return res.json({
        url: result.url,
        inserted_markdown: `![${safeName}](${result.url})`,
        sha: result.sha,
        repo_path: repoFilePath,
        repo_private: result.isPrivate === true,
      });
    } catch (e) {
      const msg = e.message || String(e);
      const clientErr = /not found|not connected|lacks permission|lacks repo|Reconnect|scope|remote/i.test(msg);
      return res.status(clientErr ? 400 : 500).json({ error: msg, code: clientErr ? 'BAD_REQUEST' : 'RUNTIME_ERROR' });
    }
  });

  app.get('/api/v1/vault/image-proxy-token', (req, res) => {
    const uid = getUserId(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    if (!SESSION_SECRET) return res.status(503).json({ error: 'Not configured', code: 'NOT_CONFIGURED' });
    const token = signImageProxyToken(SESSION_SECRET, uid);
    res.json({ token, expires_in: IMAGE_PROXY_TOKEN_TTL_SECONDS });
  });

  app.get('/api/v1/vault/image-proxy', async (req, res) => {
    const auth = req.headers.authorization || '';
    const headerToken = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    const queryToken = typeof req.query.token === 'string' ? req.query.token : null;
    let uid = headerToken ? getUserId({ headers: { authorization: `Bearer ${headerToken}` } }) : null;
    let jwtTokenForBridge = headerToken || '';
    if (!uid && queryToken && SESSION_SECRET) {
      uid = verifyImageProxyToken(SESSION_SECRET, queryToken);
    }
    // Backward compat: old hub.js sends full JWT as ?token= (pre-signed-token change).
    if (!uid && queryToken) {
      const fromJwt = getUserId({ headers: { authorization: `Bearer ${queryToken}` } });
      if (fromJwt) { uid = fromJwt; jwtTokenForBridge = queryToken; }
    }
    if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });

    // When uid is known but no JWT to forward (HMAC token auth path), mint a
    // short-lived gateway JWT so the bridge can identify the user.
    if (!jwtTokenForBridge && SESSION_SECRET) {
      try { jwtTokenForBridge = jwt.sign({ sub: uid }, SESSION_SECRET, { expiresIn: '5m' }); } catch (_) {}
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    if (!rawUrl) return res.status(400).json({ error: 'url parameter required', code: 'BAD_REQUEST' });

    // Only proxy raw.githubusercontent.com URLs to prevent SSRF.
    const rawMatch = rawUrl.match(
      /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i,
    );
    if (!rawMatch) {
      return res.status(400).json({ error: 'Only raw.githubusercontent.com URLs are supported', code: 'BAD_REQUEST' });
    }
    const [, owner, repo, ref, filePath] = rawMatch;

    let ghToken = null;
    if (jwtTokenForBridge) {
      try {
        const tokenRes = await fetch(`${BRIDGE_URL}/api/v1/vault/github-token`, {
          headers: { authorization: `Bearer ${jwtTokenForBridge}` },
        });
        if (tokenRes.ok) {
          const data = await tokenRes.json();
          ghToken = data.token || null;
        }
      } catch (_) { /* bridge unreachable — fall through, public repos still work */ }
    }

    if (!ghToken) {
      // No stored GitHub token — assume the repo is public and redirect directly.
      return res.redirect(302, rawUrl);
    }

    // Use the GitHub Contents API to get a signed, short-lived download_url for the file.
    // This avoids sending the PAT in the redirect URL while still letting private-repo images load.
    const apiUrl =
      `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}` +
      `?ref=${encodeURIComponent(ref)}`;
    try {
      const apiRes = await fetch(apiUrl, {
        headers: {
          Authorization: `token ${ghToken}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'Knowtation-Hub/1.0',
        },
      });
      if (apiRes.ok) {
        const data = await apiRes.json();
        const dlUrl = data.download_url || rawUrl;
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.redirect(302, dlUrl);
      }
      // GitHub returned an error (e.g. 404 file missing, 403 large-file).
      const errBody = await apiRes.json().catch(() => ({}));
      return res.status(apiRes.status).json({
        error: errBody.message || 'Image not found on GitHub',
        code: 'UPSTREAM_ERROR',
      });
    } catch (e) {
      return res.status(502).json({ error: 'Failed to fetch image metadata from GitHub', code: 'BAD_GATEWAY' });
    }
  });
}

/**
 * Safe client request headers that may be forwarded to upstream services.
 * Using an explicit allowlist prevents host-header injection, internal proxy header leakage,
 * and forwarding of security-sensitive headers (cookies, x-forwarded-for, etc.) to upstreams.
 */
const PROXY_HEADER_ALLOWLIST = new Set([
  'content-type',
  'accept',
  'accept-language',
  'accept-encoding',
]);

/**
 * Incoming headers describe the *client* body. We often re-serialize JSON (provenance merge), so
 * length and transfer-related headers must not be forwarded: Undici can hang or mis-send if
 * Content-Length still matches the old, shorter body.
 */
function stripStaleOutboundBodyHeaders(headers) {
  for (const k of Object.keys(headers)) {
    const l = k.toLowerCase();
    if (
      l === 'content-length' ||
      l === 'transfer-encoding' ||
      l === 'content-encoding'
    ) {
      delete headers[k];
    }
  }
}

async function proxyTo(baseUrl, url, req, res) {
  const headers = { host: new URL(baseUrl).host };
  // Allowlist: only forward safe headers; also forward authorization for bridge JWT auth
  // and x-vault-id for vault routing. Never forward origin, referer, cookies, or proxy headers.
  for (const k of PROXY_HEADER_ALLOWLIST) {
    if (req.headers[k] !== undefined) headers[k] = req.headers[k];
  }
  if (req.headers.authorization) headers.authorization = req.headers.authorization;
  if (req.headers['x-vault-id']) headers['x-vault-id'] = req.headers['x-vault-id'];
  if (req.headers['x-delegation-bearer']) {
    headers['x-delegation-bearer'] = req.headers['x-delegation-bearer'];
  }
  if (req.headers['x-delegation-actor']) {
    headers['x-delegation-actor'] = req.headers['x-delegation-actor'];
  }
  if (req.headers['x-retail-visit']) {
    headers['x-retail-visit'] = req.headers['x-retail-visit'];
  }
  const opts = { method: req.method, headers };
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined) {
    opts.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    stripStaleOutboundBodyHeaders(headers);
  }
  try {
    const upstream = await fetch(url, { ...opts, redirect: 'manual' });
    if (upstream.status >= 300 && upstream.status < 400) {
      const hop = filterUpstreamResponseHeadersForDecodedBody(upstream.headers.entries());
      res.status(upstream.status).set(Object.fromEntries(hop));
      return res.end();
    }
    const body = await upstream.text();
    const hop = filterUpstreamResponseHeadersForDecodedBody(upstream.headers.entries());
    res.status(upstream.status).set(Object.fromEntries(hop));
    res.send(body);
  } catch (e) {
    console.error('Gateway proxy (bridge) error:', e.message);
    res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
  }
}

/**
 * Read multipart/raw POST body for import proxy.
 * Netlify (serverless-http) attaches the Lambda body as Buffer on `req.body` and uses a synthetic stream;
 * `fetch(req, { duplex })` is unreliable there — always buffer then POST bytes.
 * @param {import('express').Request} req
 * @returns {Promise<Buffer>}
 */
async function bufferImportRequestBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (req.body instanceof Uint8Array) return Buffer.from(req.body);
  if (typeof req.body === 'string') return Buffer.from(req.body, 'latin1');
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}


/**
 * Multipart import: forward body bytes to bridge (do not use proxyTo — body is not JSON in req.body).
 * @param {string} _baseUrl - bridge origin (reserved for diagnostics; fetch URL is `url`)
 * @param {string} url - full URL to bridge /api/v1/import
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function proxyImportToBridge(_baseUrl, url, req, res) {
  let raw;
  try {
    raw = await bufferImportRequestBody(req);
  } catch (e) {
    console.error('Gateway import proxy (read body):', e.message || e);
    return res.status(500).json({ error: 'Could not read upload body', code: 'INTERNAL_ERROR' });
  }
  if (!raw.length) {
    return res.status(400).json({ error: 'Empty upload body', code: 'BAD_REQUEST' });
  }
  // Do not set `Host` manually — undici derives it from the request URL; a wrong Host breaks some upstreams.
  const headers = {
    authorization: req.headers.authorization || '',
    'x-vault-id': String(req.headers['x-vault-id'] || 'default'),
  };
  const ct = req.headers['content-type'];
  if (ct) headers['content-type'] = ct;
  headers['content-length'] = String(raw.length);
  let upstream;
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers,
      body: raw,
    });
  } catch (e) {
    console.error('Gateway import proxy error:', e.message, e.cause);
    const detail = e.cause?.message || e.message || String(e);
    return res.status(502).json({
      error: 'Bad Gateway',
      code: 'BAD_GATEWAY',
      detail,
    });
  }
  const body = await upstream.text();
  const upstreamCt = upstream.headers.get('content-type') || '';
  if (
    upstream.status >= 400 &&
    !/application\/json/i.test(upstreamCt) &&
    body.trimStart().startsWith('<')
  ) {
    return res.status(upstream.status).json({
      error: 'Import service returned a non-JSON error (check bridge Netlify function logs).',
      code: 'BAD_GATEWAY',
      detail: `HTTP ${upstream.status}`,
    });
  }
  const hop = filterUpstreamResponseHeadersForDecodedBody(upstream.headers.entries());
  res.status(upstream.status).set(Object.fromEntries(hop));
  res.send(body);
}

// Proxy /api/* to canister with X-User-Id from JWT
function getUserId(req) {
  const auth = req.headers.authorization;
  const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return null;
  const payload = decodeVerifiedToken(token);
  // Must match effectiveRequestPath: under app.use('/api/v1', …) Express sets req.path to the
  // suffix (/proposals). agentScopesPermitMethod allowlists api/v1/proposals — suffix-only → 401.
  const pathOnly = effectiveRequestPath(req);
  return subFromVerifiedPayload(payload, { method: req.method, path: pathOnly });
}

/**
 * Verified JWT payload for the request Bearer, or null.
 * @param {import('express').Request} req
 * @returns {object|null}
 */
function getBearerPayload(req) {
  const auth = req.headers.authorization;
  const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return null;
  return decodeVerifiedToken(token);
}

/**
 * Validate a hosted SectionSource note path before any upstream fetch.
 * @param {unknown} rawPath
 * @returns {string}
 */
function normalizeGatewaySectionSourcePath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new Error('Invalid path');
  }
  const forward = rawPath.trim().replace(/\\/g, '/');
  if (forward.startsWith('/') || /^[A-Za-z]:\//.test(forward)) {
    throw new Error('Invalid path');
  }
  const parts = forward.split('/').filter(Boolean);
  if (parts.includes('..')) {
    throw new Error('Invalid path');
  }
  return parts.join('/');
}

/**
 * Validate a hosted NoteOutline note path before any upstream fetch.
 * @param {unknown} rawPath
 * @returns {string}
 */
function normalizeGatewayNoteOutlinePath(rawPath) {
  return normalizeGatewaySectionSourcePath(rawPath);
}

/**
 * Validate a hosted DocumentTree note path before any upstream fetch.
 * @param {unknown} rawPath
 * @returns {string}
 */
function normalizeGatewayDocumentTreePath(rawPath) {
  return normalizeGatewaySectionSourcePath(rawPath);
}

/**
 * Validate a hosted MetadataFacets note path before any upstream fetch.
 * @param {unknown} rawPath
 * @returns {string}
 */
function normalizeGatewayMetadataFacetsPath(rawPath) {
  return normalizeGatewaySectionSourcePath(rawPath);
}

/**
 * @param {unknown} error
 */
function sanitizedSectionSourceGatewayError(error) {
  const msg = error?.message || String(error ?? '');
  if (/^Invalid path\b/.test(msg)) return { status: 400, error: 'Invalid path', code: 'INVALID_PATH' };
  return { status: 502, error: 'Bad Gateway', code: 'BAD_GATEWAY' };
}

/**
 * @param {unknown} error
 */
function sanitizedNoteOutlineGatewayError(error) {
  return sanitizedSectionSourceGatewayError(error);
}

/**
 * @param {unknown} error
 */
function sanitizedDocumentTreeGatewayError(error) {
  return sanitizedSectionSourceGatewayError(error);
}

/**
 * @param {unknown} error
 */
function sanitizedMetadataFacetsGatewayError(error) {
  return sanitizedSectionSourceGatewayError(error);
}

const hostedCtxCache = new Map();
const HOSTED_CTX_TTL_MS = 60_000;
const HOSTED_CONTEXT_FETCH_TIMEOUT_MS = (() => {
  const n = parseInt(String(process.env.HOSTED_CONTEXT_FETCH_TIMEOUT_MS || ''), 10);
  if (!Number.isFinite(n)) return 3000;
  return Math.min(10_000, Math.max(250, n));
})();

function hostedContextAbortSignal() {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(HOSTED_CONTEXT_FETCH_TIMEOUT_MS)
    : undefined;
}

/**
 * Bridge-hosted team context (vault allowlist + scope + effective canister user). Cached briefly per (sub, vaultId).
 * @param {import('express').Request} req
 * @returns {Promise<Record<string, unknown>|null>}
 */
async function getHostedAccessContext(req) {
  if (!BRIDGE_URL) return null;
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const sub = getUserId(req);
  if (!sub) return null;
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  // Phase C freeze §7.4 — vault choke point before bridge/canister forwarding.
  const agentPayload = getBearerPayload(req);
  if (isAgentAccessPayload(agentPayload) && !assertAgentVaultAllowed(agentPayload, vaultId)) {
    return null;
  }
  const cacheKey = `${sub}\0${vaultId}`;
  const now = Date.now();
  const hit = hostedCtxCache.get(cacheKey);
  if (hit && hit.expires > now) return hit.data;
  try {
    const signal = hostedContextAbortSignal();
    const r = await fetch(BRIDGE_URL + '/api/v1/hosted-context', {
      method: 'GET',
      headers: {
        Authorization: auth,
        Accept: 'application/json',
        'X-Vault-Id': vaultId,
      },
      ...(signal ? { signal } : {}),
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (data && data.error && !data.effective_canister_user_id) return null;
    hostedCtxCache.set(cacheKey, { expires: now + HOSTED_CTX_TTL_MS, data });
    return data;
  } catch (_) {
    return null;
  }
}

/**
 * Hosted team context for an explicit vault (e.g. cross-vault copy source/target checks).
 * @param {string} authorization Bearer JWT
 * @param {string} vaultId
 * @returns {Promise<Record<string, unknown>|null>}
 */
async function fetchHostedAccessContextForVault(authorization, vaultId) {
  if (!BRIDGE_URL || !authorization || !authorization.startsWith('Bearer ')) return null;
  const token = authorization.slice(7);
  const sub = verifyToken(token);
  if (!sub) return null;
  const vid = String(vaultId || 'default').trim() || 'default';
  const cacheKey = `${sub}\0${vid}`;
  const now = Date.now();
  const hit = hostedCtxCache.get(cacheKey);
  if (hit && hit.expires > now) return hit.data;
  try {
    const signal = hostedContextAbortSignal();
    const r = await fetch(BRIDGE_URL + '/api/v1/hosted-context', {
      method: 'GET',
      headers: {
        Authorization: authorization,
        Accept: 'application/json',
        'X-Vault-Id': vid,
      },
      ...(signal ? { signal } : {}),
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (data && data.error && !data.effective_canister_user_id) return null;
    hostedCtxCache.set(cacheKey, { expires: now + HOSTED_CTX_TTL_MS, data });
    return data;
  } catch (_) {
    return null;
  }
}

const metadataBulkHandlers = createMetadataBulkHandlers({
  CANISTER_URL,
  CANISTER_AUTH_SECRET,
  BRIDGE_URL,
  SESSION_SECRET: SESSION_SECRET || '',
  SESSION_SECRET_PREVIOUS: SESSION_SECRET_PREVIOUS || '',
  getUserId,
  getHostedAccessContext,
});

app.get('/api/v1/billing/summary', (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  return handleBillingSummary(req, res, getUserId, billingEmailFor, canManageInternalPro);
});

function canManageInternalPro(req, uid) {
  if (!uid || !adminUserIdsSet.has(uid)) return false;
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return false;
  const verified = verifyHumanSessionAccessToken(auth.slice(7), SESSION_SECRET, SESSION_SECRET_PREVIOUS);
  return verified.ok && verified.payload.sub === uid;
}

app.post('/api/v1/admin/billing/internal-pro', async (req, res) => {
  const actor = getUserId(req);
  if (!actor) return res.status(401).json({ error: 'Sign in to manage internal access.' });
  if (!canManageInternalPro(req, actor)) {
    return res.status(403).json({ error: 'Only a signed-in gateway administrator can manage internal access.' });
  }

  const { user_id: target, action } = req.body || {};
  if (typeof target !== 'string' || !/^[a-z][a-z0-9_-]{0,30}:[A-Za-z0-9._-]{1,255}$/.test(target)
      || (action !== 'grant' && action !== 'revoke')) {
    return res.status(400).json({ error: 'Enter the exact Hub user ID and select grant or revoke.' });
  }

  const enabled = action === 'grant';
  const at = new Date().toISOString();
  try {
    await mutateBillingDb((db) => {
      if (!Object.hasOwn(db.users, target)) {
        throw Object.assign(new Error('Unknown Hub user ID'), { code: 'UNKNOWN_BILLING_USER' });
      }
      const user = db.users[target];
      if ((user.internal_pro === true) === enabled) return;
      user.internal_pro = enabled;
      user.internal_pro_history ??= [];
      user.internal_pro_history.push({ action, actor, at });
      if (enabled && !user.stripe_subscription_id && !user.period_end && !user.internal_pro_usage_month) {
        user.internal_pro_usage_month = at.slice(0, 7);
      }
    });
  } catch (err) {
    if (err.code === 'UNKNOWN_BILLING_USER') {
      return res.status(404).json({ error: 'Unknown Hub user ID. Ask the recipient to open Settings → Billing first.' });
    }
    console.error('[admin/billing/internal-pro] billing update failed');
    return res.status(503).json({ error: 'Could not save internal access. Please retry.' });
  }
  return res.json({ user_id: target, internal_pro: enabled });
});

/**
 * POST /api/v1/admin/billing/repair
 *
 * Admin-only endpoint to directly write billing tier and Stripe linkage fields for a user.
 * Used to recover from missed or unprocessable Stripe webhook deliveries (e.g. webhook pointed
 * at old URL, checkout session never had user_id metadata, billing DB was empty on a new deploy).
 *
 * Auth: Bearer JWT with admin role (sub must be in HUB_ADMIN_USER_IDS env var).
 * Body: { uid?, tier, stripe_subscription_id?, stripe_customer_id?, has_active_subscription? }
 *   - uid: target Knowtation user ID (defaults to the calling admin's own uid)
 *   - tier: required — one of: free | beta | plus | growth | pro | starter | team
 *   - stripe_subscription_id: if provided (non-null), also sets has_active_subscription = true
 *   - has_active_subscription: optional boolean override; when omitted, defaults to true
 *       whenever a non-null stripe_subscription_id is supplied, and no-op otherwise
 *   - stripe_customer_id: if provided, links the user to their Stripe customer so future
 *       webhook events (subscription.updated, etc.) can find them
 *
 * All mutations are logged. This endpoint does NOT create a Stripe subscription — it only
 * repairs the local billing DB record.
 */
const VALID_REPAIR_TIERS = new Set(['free', 'beta', 'plus', 'growth', 'pro', 'starter', 'team']);

app.post('/api/v1/admin/billing/repair', async (req, res) => {
  const callerUid = getUserId(req);
  if (!callerUid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (roleForSub(callerUid) !== 'admin') return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const targetUid = typeof body.uid === 'string' && body.uid.trim() ? body.uid.trim() : callerUid;
  const tier = typeof body.tier === 'string' ? body.tier.trim() : '';

  if (!VALID_REPAIR_TIERS.has(tier)) {
    return res.status(400).json({
      error: 'Invalid or missing tier',
      code: 'BAD_REQUEST',
      valid_tiers: [...VALID_REPAIR_TIERS],
    });
  }

  const stripeSubId =
    typeof body.stripe_subscription_id === 'string' ? body.stripe_subscription_id.trim() || null : undefined;
  const stripeCustomerId =
    typeof body.stripe_customer_id === 'string' ? body.stripe_customer_id.trim() || null : undefined;
  // Explicit override: caller may pass has_active_subscription=false to deactivate.
  // When stripe_subscription_id is provided: truthy value → true, null (cleared) → false.
  // When stripe_subscription_id is omitted entirely: no-op (undefined).
  const hasActiveSub =
    typeof body.has_active_subscription === 'boolean'
      ? body.has_active_subscription
      : stripeSubId !== undefined
        ? (stripeSubId !== null)
        : undefined;

  let before;
  try {
    await mutateBillingDb((db) => {
      if (!db.users[targetUid]) db.users[targetUid] = defaultUserRecord(targetUid);
      const u = db.users[targetUid];
      before = {
        tier: u.tier,
        has_active_subscription: u.has_active_subscription,
        stripe_subscription_id: u.stripe_subscription_id,
        stripe_customer_id: u.stripe_customer_id,
      };
      u.tier = tier;
      if (MONTHLY_INCLUDED_CENTS_BY_TIER[tier] !== undefined) {
        u.monthly_included_cents = MONTHLY_INCLUDED_CENTS_BY_TIER[tier];
      }
      if (stripeSubId !== undefined) u.stripe_subscription_id = stripeSubId;
      if (stripeCustomerId !== undefined) u.stripe_customer_id = stripeCustomerId;
      if (hasActiveSub !== undefined) u.has_active_subscription = hasActiveSub;
    });
  } catch (e) {
    console.error('[admin/billing/repair] mutateBillingDb failed:', e?.message);
    return res.status(500).json({ error: 'Internal Server Error', code: 'INTERNAL' });
  }

  console.log(
    `[admin/billing/repair] caller=${callerUid} target=${targetUid}` +
    ` tier: ${before?.tier} → ${tier}` +
    (hasActiveSub !== undefined ? ` has_active_subscription: ${before?.has_active_subscription} → ${hasActiveSub}` : '') +
    (stripeSubId !== undefined ? ` sub: ${before?.stripe_subscription_id} → ${stripeSubId}` : '') +
    (stripeCustomerId !== undefined ? ` cus: ${before?.stripe_customer_id} → ${stripeCustomerId}` : ''),
  );

  return res.json({
    ok: true,
    uid: targetUid,
    tier,
    has_active_subscription: hasActiveSub !== undefined ? hasActiveSub : '(unchanged)',
    stripe_subscription_id: stripeSubId !== undefined ? stripeSubId : '(unchanged)',
    stripe_customer_id: stripeCustomerId !== undefined ? stripeCustomerId : '(unchanged)',
    before,
  });
});

function billingSessionError(res, operation, err) {
  if (err?.code === 'BILLING_BINDING_CONFLICT') {
    return res.status(409).json({
      code: 'BILLING_BINDING_CONFLICT',
      error: 'Your billing account needs review before checkout or billing changes.',
    });
  }
  const credentialFailure = err?.type === 'StripeAuthenticationError' || err?.code === 'api_key_expired';
  const configurationMissing = err?.code === 'NOT_CONFIGURED';
  const category = configurationMissing ? 'NOT_CONFIGURED' : credentialFailure ? 'STRIPE_AUTHENTICATION_FAILED' : 'STRIPE_ERROR';
  console.error('[billing/' + operation + ']', category);
  return res.status(configurationMissing || credentialFailure ? 503 : 502).json({
    code: configurationMissing ? 'NOT_CONFIGURED' : 'STRIPE_ERROR',
    error: 'Billing is temporarily unavailable. Please try again later.',
  });
}

/**
 * POST /api/v1/billing/checkout
 * Body: { price_id, success_url, cancel_url } OR { tier, success_url, cancel_url }
 * Returns: { url } — Stripe Checkout Session URL.
 * mode is automatically determined: subscription for tiers, payment for token packs.
 */
app.post('/api/v1/billing/checkout', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const googleAccount = uid.startsWith('google:');
  const accountEmail = billingEmailFor(req, uid);
  const accountChanged = (googleAccount || body.expected_account_id !== undefined) && body.expected_account_id !== uid;
  const emailChanged = accountEmail && body.expected_account_email !== accountEmail;
  if (accountChanged || emailChanged) {
    return res.status(409).json({
      code: 'BILLING_ACCOUNT_CHANGED',
      error: 'Refresh Billing to confirm which account will receive this purchase.',
    });
  }
  if (googleAccount && !accountEmail) {
    return res.status(409).json({
      code: 'BILLING_GOOGLE_REAUTH_REQUIRED',
      error: 'Sign in with Google again to confirm which account will receive this purchase.',
    });
  }
  let priceId = typeof body.price_id === 'string' ? body.price_id.trim() : null;

  if (!priceId && typeof body.tier === 'string') {
    priceId = priceIdFromTierShorthand(body.tier.trim());
    if (!priceId) {
      return res.status(400).json({
        error: `Unknown tier '${body.tier}' or Stripe price env var not configured.`,
        code: 'BAD_REQUEST',
      });
    }
  }

  if (!priceId && typeof body.pack_size === 'string') {
    const packSizeMap = {
      small: process.env.STRIPE_PRICE_PACK_10 || null,
      medium: process.env.STRIPE_PRICE_PACK_25 || null,
      large: process.env.STRIPE_PRICE_PACK_50 || null,
    };
    priceId = packSizeMap[body.pack_size.toLowerCase()] || null;
    if (!priceId) {
      return res.status(400).json({
        error: `Unknown pack_size '${body.pack_size}' or Stripe pack price env var not configured.`,
        code: 'BAD_REQUEST',
      });
    }
  }

  if (!priceId) {
    return res.status(400).json({ error: 'price_id, tier, or pack_size is required', code: 'BAD_REQUEST' });
  }

  const isSub = isSubscriptionPriceId(priceId);
  const isPack = isPackPriceId(priceId);

  if (!isSub && !isPack) {
    return res.status(400).json({
      error: 'price_id is not a recognised Knowtation subscription or token pack price.',
      code: 'BAD_REQUEST',
    });
  }

  const mode = isSub ? 'subscription' : 'payment';

  const rawSuccessUrl = typeof body.success_url === 'string' ? body.success_url.trim() : '';
  const rawCancelUrl = typeof body.cancel_url === 'string' ? body.cancel_url.trim() : '';

  const fallbackBase = HUB_UI_ORIGIN || BASE_URL;
  const successUrl = rawSuccessUrl || `${fallbackBase}/hub/#settings`;
  const cancelUrl = rawCancelUrl || `${fallbackBase}/hub/#settings`;

  try {
    const { url } = await createCheckoutSession({
      priceId,
      userId: uid,
      accountEmail,
      successUrl,
      cancelUrl,
      mode,
    });
    return res.json({ url });
  } catch (e) {
    return billingSessionError(res, 'checkout', e);
  }
});

/**
 * POST /api/v1/billing/portal
 * Body: { return_url? }
 * Returns: { url } — Stripe Billing Portal session URL.
 */
app.post('/api/v1/billing/portal', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.expected_account_id !== undefined && body.expected_account_id !== uid) {
    return res.status(409).json({
      code: 'BILLING_ACCOUNT_CHANGED',
      error: 'Refresh Billing to confirm which account you want to manage.',
    });
  }
  const rawReturnUrl = typeof body.return_url === 'string' ? body.return_url.trim() : '';
  const fallbackBase = HUB_UI_ORIGIN || BASE_URL;
  const returnUrl = rawReturnUrl || `${fallbackBase}/hub/#settings`;

  try {
    const { url } = await createPortalSession({ userId: uid, returnUrl });
    return res.json({ url });
  } catch (e) {
    return billingSessionError(res, 'portal', e);
  }
});

// GET /api/v1/settings and GET /api/v1/setup — hosted: vault_list from canister; bridge fields when BRIDGE_URL set
app.get('/api/v1/settings', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  let vault_list = [{ id: 'default', label: 'Default' }];
  let allowed_vault_ids = ['default'];
  let canisterVaultUserId = uid;
  /** @type {string|null} */
  let workspace_owner_id = null;
  let hosted_delegating = false;
  /** @type {string[]|null} */
  let allowedFromBridge = null;
  if (BRIDGE_URL && req.headers.authorization) {
    try {
      const signal = hostedContextAbortSignal();
      const hRes = await fetch(BRIDGE_URL + '/api/v1/hosted-context/settings', {
        method: 'GET',
        headers: {
          Authorization: req.headers.authorization,
          Accept: 'application/json',
        },
        ...(signal ? { signal } : {}),
      });
      if (hRes.ok) {
        const hc = await hRes.json();
        if (hc.effective_canister_user_id && typeof hc.effective_canister_user_id === 'string') {
          canisterVaultUserId = hc.effective_canister_user_id;
        }
        if (Array.isArray(hc.allowed_vault_ids) && hc.allowed_vault_ids.length > 0) {
          allowedFromBridge = hc.allowed_vault_ids.map((x) => String(x));
        }
        if (hc.workspace_owner_id != null && String(hc.workspace_owner_id).trim() !== '') {
          workspace_owner_id = String(hc.workspace_owner_id).trim();
        }
        if (hc.delegating === true) hosted_delegating = true;
      } else if (hRes.status === 403) {
        allowedFromBridge = [];
      }
    } catch (_) {
      /* use uid-only fallback */
    }
  }
  if (CANISTER_URL) {
    try {
      const signal = hostedContextAbortSignal();
      const vRes = await fetch(CANISTER_URL + '/api/v1/vaults', {
        method: 'GET',
        headers: { 'X-User-Id': canisterVaultUserId, Accept: 'application/json', ...canisterAuthHeaders() },
        ...(signal ? { signal } : {}),
      });
      if (vRes.ok) {
        const data = await vRes.json();
        const vaults = Array.isArray(data.vaults) ? data.vaults : [];
        if (vaults.length > 0) {
          const mapped = vaults.map((v) => ({
            id: String(v.id || 'default'),
            label: String(v.label != null && v.label !== '' ? v.label : v.id || 'default'),
          }));
          if (allowedFromBridge !== null) {
            allowed_vault_ids = allowedFromBridge.filter((id) => mapped.some((m) => m.id === id));
            vault_list = allowed_vault_ids.map((id) => {
              const m = mapped.find((x) => x.id === id);
              return m || { id, label: id };
            });
          } else {
            vault_list = mapped;
            allowed_vault_ids = vault_list.map((v) => v.id);
          }
        } else if (allowedFromBridge && allowedFromBridge.length > 0) {
          allowed_vault_ids = [...allowedFromBridge];
          vault_list = allowedFromBridge.map((id) => ({ id, label: id }));
        }
      } else {
        console.warn('[gateway] canister vaults non-ok', vRes.status);
      }
    } catch (e) {
      console.warn('[gateway] canister vaults unreachable', e?.message || String(e));
    }
  }
  let github_connected = false;
  let github_repo = null;
  let role = roleForSub(uid);
  let hub_evaluator_may_approve = process.env.HUB_EVALUATOR_MAY_APPROVE === '1';
  if (BRIDGE_URL && req.headers.authorization) {
    try {
      const ghRes = await fetch(BRIDGE_URL + '/api/v1/vault/github-status', {
        method: 'GET',
        headers: { Authorization: req.headers.authorization, Accept: 'application/json' },
      });
      if (ghRes.ok) {
        const data = await ghRes.json();
        github_connected = Boolean(data.github_connected);
        github_repo = data.repo || null;
      } else {
        console.warn('[gateway] bridge github-status non-ok', ghRes.status);
      }
      const roleRes = await fetch(BRIDGE_URL + '/api/v1/role', {
        method: 'GET',
        headers: { Authorization: req.headers.authorization, Accept: 'application/json' },
      });
      if (roleRes.ok) {
        const data = await roleRes.json();
        if (data.role) role = data.role;
        if (typeof data.may_approve_proposals === 'boolean') hub_evaluator_may_approve = data.may_approve_proposals;
      }
    } catch (e) {
      console.warn('[gateway] bridge unreachable', e?.message || String(e));
    }
  }
  const vault_git = {
    enabled: github_connected,
    has_remote: Boolean(github_repo),
    auto_commit: false,
    auto_push: false,
  };
  const dataDir = path.join(projectRoot, 'data');
  const llmPrefs = await loadHostedProposalLlmPrefs();
  res.json({
    role,
    user_id: uid,
    vault_id: 'default',
    vault_list,
    allowed_vault_ids,
    vault_path_display: 'Canister',
    vault_git,
    github_connect_available: Boolean(BRIDGE_URL),
    github_connected,
    repo: github_repo,
    workspace_owner_id,
    hosted_delegating,
    embedding_display: { provider: '—', model: '—', ollama_url: '—' },
    proposal_enrich_enabled: effectiveHostedEnrich(llmPrefs),
    proposal_evaluation_required: effectiveHostedEvaluationRequired(llmPrefs, dataDir),
    proposal_review_hints_enabled: effectiveHostedReviewHints(llmPrefs),
    proposal_policy_stored: {
      proposal_evaluation_required: llmPrefs.proposal_evaluation_required,
      review_hints_enabled: llmPrefs.review_hints_enabled,
      enrich_enabled: llmPrefs.enrich_enabled,
    },
    proposal_policy_env_locked: proposalPolicyEnvLocked(),
    hub_evaluator_may_approve,
    proposal_rubric: loadProposalRubric(path.join(projectRoot, 'data')),
    daemon: await (async () => {
      try {
        const db = await loadBillingDb();
        const raw = db.users?.[uid] || defaultUserRecord(uid);
        const u = normalizeBillingUser(raw);
        return {
          enabled: false,
          interval_minutes: u.consolidation_interval_minutes || 120,
          idle_only: true,
          idle_threshold_minutes: 15,
          run_on_start: false,
          max_cost_per_day_usd: null,
          passes: u.consolidation_passes,
          lookback_hours: u.consolidation_lookback_hours,
          max_events_per_pass: u.consolidation_max_events_per_pass,
          max_topics_per_pass: u.consolidation_max_topics_per_pass,
          llm: {
            provider: '',
            model: '',
            base_url: '',
            max_tokens: u.consolidation_llm_max_tokens,
          },
          hosted_enabled: u.consolidation_enabled,
        };
      } catch (_) {
        return {
          enabled: false,
          interval_minutes: 120,
          idle_only: true,
          idle_threshold_minutes: 15,
          run_on_start: false,
          max_cost_per_day_usd: null,
          passes: { consolidate: true, verify: true, discover: false },
          lookback_hours: 24,
          max_events_per_pass: 200,
          max_topics_per_pass: 10,
          llm: { provider: '', model: '', base_url: '', max_tokens: 1024 },
          hosted_enabled: false,
        };
      }
    })(),
    muse_bridge: (() => {
      const envOverride = process.env.MUSE_URL != null && String(process.env.MUSE_URL).trim() !== '';
      const mc = parseMuseConfigFromEnv();
      let origin = null;
      if (mc) {
        try {
          origin = new URL(mc.baseUrl).origin;
        } catch (_) {
          /* ignore */
        }
      }
      return {
        enabled: Boolean(mc),
        origin,
        source: envOverride ? 'env' : 'none',
        env_override_active: envOverride,
        url_editable: false,
        yaml_url_for_edit: '',
      };
    })(),
  });
});

/** Hosted: Muse base URL is operator env only (not writable from Hub Settings). */
app.post('/api/v1/settings/muse', express.json(), (req, res) => {
  res.status(501).json({
    error: 'Knowtation Cloud configures the optional Muse link on the server; it cannot be set from this screen.',
    code: 'NOT_IMPLEMENTED',
  });
});

/**
 * POST /api/v1/settings/consolidation
 * Hosted mode: save consolidation schedule + pass preferences to the billing store.
 * Self-hosted daemon settings are not writable here; respond with an appropriate note.
 */
app.post('/api/v1/settings/consolidation', express.json(), async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const mode = typeof body.mode === 'string' ? body.mode : (body.enabled ? 'daemon' : 'hosted');
  const advCheck = validateHostedSettingsConsolidationAdvanced(body);
  if (!advCheck.ok) {
    return res.status(400).json({ error: advCheck.error, code: advCheck.code });
  }
  try {
    let saved = {};
    await mutateBillingDb((db) => {
      if (!db.users) db.users = {};
      if (!db.users[uid]) db.users[uid] = defaultUserRecord(uid);
      const u = normalizeBillingUser(db.users[uid]);
      if (mode === 'off') {
        u.consolidation_enabled = false;
      } else {
        u.consolidation_enabled = true;
        const iv = Math.floor(Number(body.interval_minutes) || 120);
        if (iv >= 1 && iv <= 43200) u.consolidation_interval_minutes = iv;
      }
      if (body.passes && typeof body.passes === 'object') {
        u.consolidation_passes = {
          consolidate: body.passes.consolidate !== false,
          verify: body.passes.verify !== false,
          discover: Boolean(body.passes.discover),
        };
      }
      if (body.lookback_hours !== undefined) {
        u.consolidation_lookback_hours = Math.floor(Number(body.lookback_hours));
      }
      if (body.max_events_per_pass !== undefined) {
        u.consolidation_max_events_per_pass = Math.floor(Number(body.max_events_per_pass));
      }
      if (body.max_topics_per_pass !== undefined) {
        u.consolidation_max_topics_per_pass = Math.floor(Number(body.max_topics_per_pass));
      }
      if (body.llm !== undefined && typeof body.llm === 'object' && body.llm.max_tokens !== undefined) {
        u.consolidation_llm_max_tokens = Math.floor(Number(body.llm.max_tokens));
      }
      normalizeBillingUser(u);
      saved = {
        hosted_enabled: u.consolidation_enabled,
        interval_minutes: u.consolidation_interval_minutes,
        passes: u.consolidation_passes,
        lookback_hours: u.consolidation_lookback_hours,
        max_events_per_pass: u.consolidation_max_events_per_pass,
        max_topics_per_pass: u.consolidation_max_topics_per_pass,
        llm: {
          provider: '',
          model: '',
          base_url: '',
          max_tokens: u.consolidation_llm_max_tokens,
        },
      };
    });
    res.json({ ok: true, hosted: true, daemon: { enabled: false, ...saved } });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Failed to save', code: 'RUNTIME_ERROR' });
  }
});

app.post('/api/v1/settings/proposal-policy', requireAdmin, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    await mergeHostedProposalLlmPrefs({
      proposal_evaluation_required: body.proposal_evaluation_required,
      review_hints_enabled: body.review_hints_enabled,
      enrich_enabled: body.enrich_enabled,
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message, code: 'RUNTIME_ERROR' });
  }
});

app.get('/api/v1/setup', (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  res.json({
    vault_path: '',
    vault_git: { enabled: false, remote: '' },
  });
});

// --- Admin routes: HUB_ADMIN_USER_IDS, or bridge GET /api/v1/role → role "admin" (Team tab) ---
function requireAdmin(req, res, next) {
  const uid = getUserId(req);
  if (!uid) {
    res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    return;
  }
  if (roleForSub(uid) === 'admin') {
    next();
    return;
  }
  if (!BRIDGE_URL || !req.headers.authorization) {
    res.status(403).json({ error: 'Admin only', code: 'FORBIDDEN' });
    return;
  }
  void (async () => {
    try {
      const roleRes = await fetch(BRIDGE_URL + '/api/v1/role', {
        method: 'GET',
        headers: { Authorization: req.headers.authorization, Accept: 'application/json' },
      });
      if (!roleRes.ok) {
        if (!res.headersSent) res.status(403).json({ error: 'Admin only', code: 'FORBIDDEN' });
        return;
      }
      const data = await roleRes.json();
      if (data && data.role === 'admin') {
        next();
        return;
      }
      if (!res.headersSent) res.status(403).json({ error: 'Admin only', code: 'FORBIDDEN' });
    } catch (e) {
      console.warn('[gateway] requireAdmin bridge /role', e?.message || String(e));
      if (!res.headersSent) res.status(403).json({ error: 'Admin only', code: 'FORBIDDEN' });
    }
  })();
}

if (!BRIDGE_URL) {
  app.get('/api/v1/workspace', requireAdmin, (_req, res) => {
    res.json({ owner_user_id: null });
  });
  app.post('/api/v1/workspace', requireAdmin, (_req, res) => {
    res.status(503).json({ error: 'Workspace owner requires bridge (BRIDGE_URL).', code: 'NOT_AVAILABLE' });
  });
  app.get('/api/v1/vault-access', requireAdmin, (_req, res) => {
    res.json({ access: {} });
  });
  app.post('/api/v1/vault-access', requireAdmin, (_req, res) => {
    res.status(503).json({ error: 'Vault access requires bridge (BRIDGE_URL).', code: 'NOT_AVAILABLE' });
  });
  app.get('/api/v1/scope', requireAdmin, (_req, res) => {
    res.json({ scope: {} });
  });
  app.post('/api/v1/scope', requireAdmin, (_req, res) => {
    res.status(503).json({ error: 'Scope requires bridge (BRIDGE_URL).', code: 'NOT_AVAILABLE' });
  });
  app.get('/api/v1/hosted-context', (req, res) => {
    const uid = getUserId(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    res.status(503).json({ error: 'Hosted context requires bridge (BRIDGE_URL).', code: 'NOT_AVAILABLE' });
  });
}

// Hosted: vault list is derived from the canister; YAML vault editor is self-hosted only
app.post('/api/v1/vaults', requireAdmin, (_req, res) => {
  res.status(501).json({
    error:
      'Editing the vault list in Settings is not available on hosted. Vaults appear when you add notes; use the vault switcher or API with X-Vault-Id.',
    code: 'NOT_AVAILABLE',
  });
});

// GET /api/v1/roles — hosted stub: no role store; admin sees empty list (parity: only admins can open Team)
app.get('/api/v1/roles', requireAdmin, (_req, res) => {
  res.json({ roles: [] });
});

// POST /api/v1/roles — no-op on hosted (no persistent role store yet)
app.post('/api/v1/roles', requireAdmin, (_req, res) => {
  res.json({ ok: true });
});

// GET /api/v1/invites — hosted stub: no invite store
app.get('/api/v1/invites', requireAdmin, (_req, res) => {
  res.json({ invites: [] });
});

// POST /api/v1/invites — not supported on hosted (no invite store; full parity in Phase 2)
app.post('/api/v1/invites', requireAdmin, (_req, res) => {
  res.status(400).json({
    error: 'Invites are not supported on hosted yet. Use self-hosted Hub for team invites, or wait for Phase 2.',
    code: 'NOT_SUPPORTED',
  });
});

// Optional Muse read-only proxy (admin; Option C). 404 when MUSE_URL unset.
app.get(
  '/api/v1/operator/muse/proxy',
  (req, res, next) => {
    if (!parseMuseConfigFromEnv()) {
      return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    }
    requireAdmin(req, res, next);
  },
  async (req, res) => {
    const cfg = parseMuseConfigFromEnv();
    if (!cfg) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    const rel = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    if (!rel) return res.status(400).json({ error: 'path query required', code: 'BAD_REQUEST' });
    const result = await fetchMuseProxiedGet({ config: cfg, relativePath: rel });
    if (!result.ok && result.code === 'BAD_REQUEST') {
      return res.status(400).json({ error: 'Invalid path', code: 'BAD_REQUEST' });
    }
    if (!result.ok && !result.body) {
      return res.status(result.status).json({ error: 'Bad gateway', code: result.code });
    }
    if (!result.ok && result.body && result.contentType) {
      res.status(result.status).set('Content-Type', result.contentType);
      res.set('X-Content-Type-Options', 'nosniff');
      return res.send(result.body);
    }
    if (result.ok && result.body) {
      res.status(200).set('Content-Type', result.contentType);
      res.set('X-Content-Type-Options', 'nosniff');
      return res.send(result.body);
    }
    return res.status(502).json({ error: 'Bad gateway', code: 'BAD_GATEWAY' });
  },
);

// DELETE /api/v1/invites/:token — no-op on hosted
app.delete('/api/v1/invites/:token', requireAdmin, (_req, res) => {
  res.json({ ok: true });
});

// POST /api/v1/setup — no-op on hosted (vault is canister; nothing to persist)
app.post('/api/v1/setup', (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  res.json({ ok: true });
});

// POST /api/v1/import — bridge runs importers and writes notes to canister when BRIDGE_URL is set
app.post('/api/v1/import', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (BRIDGE_URL) {
    if (!(await runBillingGate(req, res, getUserId))) return;
    const q = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    await proxyImportToBridge(BRIDGE_URL, BRIDGE_URL + '/api/v1/import' + q, req, res);
    return;
  }
  res.status(501).json({
    error: 'Import is not yet available on hosted (set BRIDGE_URL for bridge-backed import).',
    code: 'NOT_AVAILABLE',
  });
});

// POST /api/v1/import-url — JSON body; bridge runs URL importer (same auth as import).
app.post('/api/v1/import-url', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (BRIDGE_URL) {
    if (!(await runBillingGate(req, res, getUserId))) return;
    await proxyTo(BRIDGE_URL, BRIDGE_URL + '/api/v1/import-url', req, res);
    return;
  }
  res.status(501).json({
    error: 'Import URL is not available on hosted (set BRIDGE_URL for bridge-backed import).',
    code: 'NOT_AVAILABLE',
  });
});

/**
 * GET /api/v1/notes/map — build the hosted vault picture from the caller's
 * canister note list (docs/HOSTED-MAP-FREEZE.md). Never proxies to the
 * single-note canister URL and never reads a local vault path.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function handleHostedNoteMap(req, res) {
  res.set('Cache-Control', 'private, no-store');
  const uid = getUserId(req);
  if (!uid) {
    return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  }
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const bearerPayload = getBearerPayload(req);
  if (isAgentAccessPayload(bearerPayload) && !assertAgentVaultAllowed(bearerPayload, vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  try {
    assertNoRefusedPictureInputs(req.query, req.body, vaultId);
  } catch (e) {
    if (e instanceof VaultBoundaryError || e?.code === 'one_vault') {
      return res.status(400).json(ONE_VAULT_ERROR_BODY);
    }
    throw e;
  }
  const hctx = await getHostedAccessContext(req);
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;

  if (!CANISTER_URL) {
    return res.status(200).json(unavailableVaultPicture(vaultId, req.query));
  }

  const url = `${CANISTER_URL}/api/v1/notes`;
  let upstream;
  try {
    upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
  } catch (e) {
    console.warn('[gateway] note map canister list fetch error', e?.code || 'NETWORK_ERROR');
    return res.status(200).json(unavailableVaultPicture(vaultId, req.query));
  }

  if (!upstream.ok) {
    console.warn('[gateway] note map canister list non-ok', upstream.status);
    return res.status(200).json(unavailableVaultPicture(vaultId, req.query));
  }

  let data;
  try {
    const text = await upstream.text();
    data = text ? JSON.parse(text) : null;
  } catch {
    console.warn('[gateway] note map canister list invalid JSON', upstream.status);
    return res.status(200).json(unavailableVaultPicture(vaultId, req.query));
  }

  if (!data || !Array.isArray(data.notes)) {
    console.warn('[gateway] note map canister list missing notes array', upstream.status);
    return res.status(200).json(unavailableVaultPicture(vaultId, req.query));
  }

  const picture = pictureFromCanisterNotes(vaultId, data.notes, req.query, scope);
  return res.status(200).json(picture);
}

app.get('/api/v1/notes/map', (req, res, next) => {
  if (req.method !== 'GET' || !isHostedNoteMapPath(effectiveRequestPath(req))) {
    return next();
  }
  return handleHostedNoteMap(req, res);
});

// GET /api/v1/notes/facets — aggregate from canister list (Hub filter dropdowns / overview parity)
app.get('/api/v1/notes/facets', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (!CANISTER_URL) {
    return res.json({ projects: [], tags: [], folders: [] });
  }
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  const effective = (hctx && hctx.effective_canister_user_id) || uid;
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  try {
    const url = `${CANISTER_URL}/api/v1/notes`;
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
      },
    });
    const text = await upstream.text();
    if (!upstream.ok) {
      console.warn('[gateway] facets canister list non-ok', upstream.status);
      return res.json({ projects: [], tags: [], folders: [] });
    }
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch (e) {
      console.warn('[gateway] facets canister list JSON parse', e?.message || String(e));
      return res.json({ projects: [], tags: [], folders: [] });
    }
    const rows = Array.isArray(data.notes) ? data.notes : [];
    let notesForFacets = rows;
    const scope = hctx && hctx.scope && typeof hctx.scope === 'object' ? hctx.scope : null;
    if (scope && (scope.projects?.length || scope.folders?.length)) {
      const withProj = rows.map((n) => ({
        path: n.path,
        project: materializeListFrontmatter(n.frontmatter).project ?? null,
      }));
      const scoped = applyScopeFilterToNotes(withProj, scope);
      const pathSet = new Set(scoped.map((n) => n.path).filter(Boolean));
      notesForFacets = rows.filter((n) => pathSet.has(n.path));
    }
    const facets = deriveFacetsFromCanisterNotes(notesForFacets);
    res.json(facets);
  } catch (e) {
    console.warn('[gateway] facets error', e?.message || String(e));
    res.json({ projects: [], tags: [], folders: [] });
  }
});

// GET /api/v1/vault/folders — no canister filesystem; UI falls back to inbox + custom path
app.get('/api/v1/vault/folders', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (!CANISTER_URL) {
    return res.json({ folders: ['inbox'] });
  }
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  res.json({ folders: ['inbox'] });
});

app.get('/api/v1/note-outline', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (!CANISTER_URL) {
    return res.status(503).json({ error: 'Hosted NoteOutline is not configured', code: 'SERVICE_UNAVAILABLE' });
  }

  let requestedPath;
  try {
    requestedPath = normalizeGatewayNoteOutlinePath(req.query.path);
  } catch (e) {
    const err = sanitizedNoteOutlineGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }

  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  const url = `${CANISTER_URL}/api/v1/notes/${encodeURIComponent(requestedPath)}`;

  try {
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
    const text = await upstream.text();
    if (upstream.status === 401 || upstream.status === 403) {
      return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    }
    if (upstream.status === 404) {
      return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    }
    if (!upstream.ok) {
      return res.status(502).json({ error: `Upstream ${upstream.status}`, code: 'BAD_GATEWAY' });
    }

    let note;
    try {
      note = text ? JSON.parse(text) : {};
    } catch {
      return res.status(502).json({ error: 'Invalid note response', code: 'BAD_GATEWAY' });
    }

    const frontmatter = materializeListFrontmatter(note.frontmatter);
    const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;
    if (scope) {
      const scoped = applyScopeFilterToNotes(
        [
          {
            path: requestedPath,
            project: frontmatter.project ?? null,
          },
        ],
        scope
      );
      if (scoped.length === 0) {
        return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      }
    }

    return res.json(
      buildNoteOutline({
        path: requestedPath,
        frontmatter,
        body: note.body != null ? String(note.body) : '',
      })
    );
  } catch (e) {
    const err = sanitizedNoteOutlineGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }
});

app.get('/api/v1/document-tree', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (!CANISTER_URL) {
    return res.status(503).json({ error: 'Hosted DocumentTree is not configured', code: 'SERVICE_UNAVAILABLE' });
  }

  let requestedPath;
  try {
    requestedPath = normalizeGatewayDocumentTreePath(req.query.path);
  } catch (e) {
    const err = sanitizedDocumentTreeGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }

  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  const url = `${CANISTER_URL}/api/v1/notes/${encodeURIComponent(requestedPath)}`;

  try {
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
    const text = await upstream.text();
    if (upstream.status === 401 || upstream.status === 403) {
      return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    }
    if (upstream.status === 404) {
      return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    }
    if (!upstream.ok) {
      return res.status(502).json({ error: `Upstream ${upstream.status}`, code: 'BAD_GATEWAY' });
    }

    let note;
    try {
      note = text ? JSON.parse(text) : {};
    } catch {
      return res.status(502).json({ error: 'Invalid note response', code: 'BAD_GATEWAY' });
    }

    const frontmatter = materializeListFrontmatter(note.frontmatter);
    const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;
    if (scope) {
      const scoped = applyScopeFilterToNotes(
        [
          {
            path: requestedPath,
            project: frontmatter.project ?? null,
          },
        ],
        scope
      );
      if (scoped.length === 0) {
        return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      }
    }

    return res.json(
      buildDocumentTree({
        path: requestedPath,
        frontmatter,
        body: note.body != null ? String(note.body) : '',
      })
    );
  } catch (e) {
    const err = sanitizedDocumentTreeGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }
});

app.get('/api/v1/metadata-facets', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (!CANISTER_URL) {
    return res.status(503).json({ error: 'Hosted MetadataFacets is not configured', code: 'SERVICE_UNAVAILABLE' });
  }

  let requestedPath;
  try {
    requestedPath = normalizeGatewayMetadataFacetsPath(req.query.path);
  } catch (e) {
    const err = sanitizedMetadataFacetsGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }

  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  const url = `${CANISTER_URL}/api/v1/notes/${encodeURIComponent(requestedPath)}`;

  try {
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
    const text = await upstream.text();
    if (upstream.status === 401 || upstream.status === 403) {
      return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    }
    if (upstream.status === 404) {
      return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    }
    if (!upstream.ok) {
      return res.status(502).json({ error: `Upstream ${upstream.status}`, code: 'BAD_GATEWAY' });
    }

    let note;
    try {
      note = text ? JSON.parse(text) : {};
    } catch {
      return res.status(502).json({ error: 'Invalid note response', code: 'BAD_GATEWAY' });
    }

    const frontmatter = materializeListFrontmatter(note.frontmatter);
    const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;
    if (scope) {
      const scoped = applyScopeFilterToNotes(
        [
          {
            path: requestedPath,
            project: frontmatter.project ?? null,
          },
        ],
        scope
      );
      if (scoped.length === 0) {
        return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      }
    }

    return res.json(normalizeMetadataFacets(requestedPath, frontmatter));
  } catch (e) {
    const err = sanitizedMetadataFacetsGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }
});

app.get('/api/v1/section-source', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  if (!CANISTER_URL) {
    return res.status(503).json({ error: 'Hosted SectionSource is not configured', code: 'SERVICE_UNAVAILABLE' });
  }

  let requestedPath;
  try {
    requestedPath = normalizeGatewaySectionSourcePath(req.query.path);
  } catch (e) {
    const err = sanitizedSectionSourceGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }

  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  const url = `${CANISTER_URL}/api/v1/notes/${encodeURIComponent(requestedPath)}`;

  try {
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
    const text = await upstream.text();
    if (upstream.status === 401 || upstream.status === 403) {
      return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    }
    if (upstream.status === 404) {
      return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    }
    if (!upstream.ok) {
      return res.status(502).json({ error: `Upstream ${upstream.status}`, code: 'BAD_GATEWAY' });
    }

    let note;
    try {
      note = text ? JSON.parse(text) : {};
    } catch {
      return res.status(502).json({ error: 'Invalid note response', code: 'BAD_GATEWAY' });
    }

    const frontmatter = materializeListFrontmatter(note.frontmatter);
    const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;
    if (scope) {
      const scoped = applyScopeFilterToNotes(
        [
          {
            path: requestedPath,
            project: frontmatter.project ?? null,
          },
        ],
        scope
      );
      if (scoped.length === 0) {
        return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      }
    }

    return res.json(
      buildSectionSource({
        path: requestedPath,
        frontmatter,
        body: note.body != null ? String(note.body) : '',
      })
    );
  } catch (e) {
    const err = sanitizedSectionSourceGatewayError(e);
    return res.status(err.status).json({ error: err.error, code: err.code });
  }
});

/**
 * @param {Record<string, unknown>|null} hctx
 */
function scopeActiveForGateway(hctx) {
  const s = hctx && hctx.scope && typeof hctx.scope === 'object' ? hctx.scope : null;
  return Boolean(s && (s.projects?.length || s.folders?.length));
}

/**
 * Normalize hosted canister note records before returning them to Hub clients.
 * The canister wire shape may store frontmatter as object JSON text; clients
 * should always receive the direct-read/list API contract object.
 * @param {unknown} note
 * @returns {unknown}
 */
function normalizeGatewayNoteFrontmatter(note) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return note;
  return {
    ...note,
    frontmatter: materializeListFrontmatter(note.frontmatter),
  };
}

async function gatewayProxyGetNotesList(req, res, uid, effective, hctx) {
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const raw = upstreamPathAndQuery(req);
  const qIdx = raw.indexOf('?');
  const searchPart = qIdx >= 0 ? raw.slice(qIdx + 1) : '';
  const params = new URLSearchParams(searchPart);
  const limit = Math.min(100, Math.max(0, parseInt(params.get('limit') || '20', 10) || 20));
  const offset = Math.max(0, parseInt(params.get('offset') || '0', 10) || 0);
  const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;
  // Phase 12 — blockchain filters applied client-side (canister stores frontmatter as opaque JSON)
  const filterNetwork = (params.get('network') || '').trim().toLowerCase();
  const filterWallet = (params.get('wallet_address') || '').trim().toLowerCase();
  const filterPaymentStatus = (params.get('payment_status') || '').trim().toLowerCase();
  const needsClientFilter = Boolean(scope || filterNetwork || filterWallet || filterPaymentStatus);
  if (needsClientFilter) {
    params.set('limit', '10000');
    params.set('offset', '0');
  }
  // Remove Phase 12 params before forwarding to canister (canister ignores them, but keep URL clean)
  params.delete('network');
  params.delete('wallet_address');
  params.delete('payment_status');
  const fetchUrl = `${CANISTER_URL}/api/v1/notes${params.toString() ? `?${params.toString()}` : ''}`;
  try {
    const upstream = await fetch(fetchUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
    const text = await upstream.text();
    const hop = filterUpstreamResponseHeadersForDecodedBody(upstream.headers.entries()).filter(
      ([k]) => !['cache-control', 'etag', 'last-modified'].includes(k.toLowerCase()),
    );
    res.status(upstream.status).set(Object.fromEntries(hop));
    res.set('Cache-Control', 'private, no-store, must-revalidate');
    if (!upstream.ok || !text) {
      res.send(text);
      return;
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      res.send(text);
      return;
    }
    if (Array.isArray(data.notes)) {
      data = { ...data, notes: data.notes.map(normalizeGatewayNoteFrontmatter) };
    }
    if (needsClientFilter && Array.isArray(data.notes)) {
      let filtered = data.notes;
      // Scope filter (project/folder access control)
      if (scope) {
        const withProj = filtered.map((n) => ({
          path: n.path,
          project: materializeListFrontmatter(n.frontmatter).project ?? null,
        }));
        const kept = applyScopeFilterToNotes(withProj, scope);
        const keptPaths = new Set(kept.map((r) => r.path).filter(Boolean));
        filtered = filtered.filter((n) => n.path && keptPaths.has(n.path));
      }
      // Phase 12 blockchain filters
      if (filterNetwork || filterWallet || filterPaymentStatus) {
        filtered = filtered.filter((n) => {
          const fm = materializeListFrontmatter(n.frontmatter);
          if (filterNetwork && String(fm.network ?? '').trim().toLowerCase() !== filterNetwork) return false;
          if (filterWallet && String(fm.wallet_address ?? '').trim().toLowerCase() !== filterWallet) return false;
          if (filterPaymentStatus && String(fm.payment_status ?? '').trim().toLowerCase() !== filterPaymentStatus) return false;
          return true;
        });
      }
      const total = filtered.length;
      const page = filtered.slice(offset, offset + limit);
      res.json({ notes: page, total });
      return;
    }
    if (Array.isArray(data.notes)) {
      res.json(data);
      return;
    }
    res.send(text);
  } catch (e) {
    console.error('Gateway GET notes list error:', e.message);
    res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
  }
}

async function gatewayProxyGetNoteOne(req, res, uid, effective, hctx) {
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const url = CANISTER_URL + upstreamPathAndQuery(req);
  const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;
  try {
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
    const body = await upstream.text();
    if (upstream.status >= 400) {
      console.warn('[gateway] canister GET note:', upstream.status, 'url:', url.slice(0, 120));
    }
    const hop = filterUpstreamResponseHeadersForDecodedBody(upstream.headers.entries()).filter(
      ([k]) => !['cache-control', 'etag', 'last-modified'].includes(k.toLowerCase()),
    );
    res.status(upstream.status).set(Object.fromEntries(hop));
    res.set('Cache-Control', 'private, no-store, must-revalidate');
    if (!scope || upstream.status !== 200 || !body) {
      if (upstream.status === 200 && body) {
        try {
          const note = JSON.parse(body);
          res.json(normalizeGatewayNoteFrontmatter(note));
          return;
        } catch (_) {
          // Preserve the upstream response when it is not valid JSON.
        }
      }
      res.send(body);
      return;
    }
    let note;
    try {
      note = normalizeGatewayNoteFrontmatter(JSON.parse(body));
      const withProj = {
        path: note.path,
        project: materializeListFrontmatter(note.frontmatter).project ?? null,
      };
      const filtered = applyScopeFilterToNotes([withProj], scope);
      if (filtered.length === 0) {
        res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
        return;
      }
    } catch (_) {
      res.send(body);
      return;
    }
    res.json(note);
  } catch (e) {
    console.error('Gateway GET note error:', e.message);
    res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
  }
}

const PROPOSAL_APPROVE_OR_DISCARD_RE = /^\/api\/v1\/proposals\/[^/]+\/(approve|discard)\/?$/;

/**
 * Bridge / JWT actor role for proposal RBAC (canister only sees effective X-User-Id).
 *
 * SEC-KN-3 / Pass 2 P6: when the bearer is `type: mcp_access`, role is capped by the
 * token's own scopes and the HUB_ADMIN_USER_IDS allowlist override is never applied.
 *
 * @param {import('express').Request} req
 * @param {Record<string, unknown>|null} hctx
 * @returns {Promise<{ role: string, mayApproveProposals: boolean, isMcpAccess: boolean, payload: object|null }>}
 */
async function resolveHostedActorRole(req, hctx) {
  const envFallback = process.env.HUB_EVALUATOR_MAY_APPROVE === '1';
  let role = 'member';
  let mayApproveProposals = false;
  let bearerPayload = null;
  try {
    const auth = req.headers.authorization;
    const token = auth && auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (token && SESSION_SECRET) {
      bearerPayload = verifyJwtWithSecretRotation(token, SESSION_SECRET, SESSION_SECRET_PREVIOUS);
    }
  } catch (_) {
    bearerPayload = null;
  }

  // Agent tokens: scope-capped only — skip bridge/hctx elevation and allowlist override.
  // mcp_access and agent_access are separate returns so SEC-KN-3 / SEC-SEAM source-scan
  // shapes stay exact (isMcpAccess: true|false + payload) while Phase C adds agent_access.
  if (isMcpAccessPayload(bearerPayload)) {
    const capped = roleFromVerifiedAccessPayload(bearerPayload, roleForSub);
    role = capped.role;
    mayApproveProposals = role === 'admin';
    return { role, mayApproveProposals, isMcpAccess: true, payload: bearerPayload };
  }
  if (isAgentAccessPayload(bearerPayload)) {
    const capped = roleFromVerifiedAccessPayload(bearerPayload, roleForSub);
    role = capped.role;
    mayApproveProposals = role === 'admin';
    return { role, mayApproveProposals, isMcpAccess: false, payload: bearerPayload };
  }

  if (hctx && typeof hctx.role === 'string') {
    role = hctx.role;
    if (typeof hctx.may_approve_proposals === 'boolean') {
      mayApproveProposals = hctx.may_approve_proposals;
    } else if (role === 'evaluator') {
      mayApproveProposals = envFallback;
    }
  } else if (BRIDGE_URL && req.headers.authorization) {
    let bridgeResolved = false;
    try {
      const roleRes = await fetch(BRIDGE_URL + '/api/v1/role', {
        method: 'GET',
        headers: { Authorization: req.headers.authorization, Accept: 'application/json' },
      });
      if (roleRes.ok) {
        const data = await roleRes.json();
        if (data.role) {
          role = data.role;
          bridgeResolved = true;
        }
        if (typeof data.may_approve_proposals === 'boolean') {
          mayApproveProposals = data.may_approve_proposals;
        } else if (role === 'evaluator') {
          mayApproveProposals = envFallback;
        }
      }
    } catch (_) {}
    // Bridge unreachable or rejected the JWT (e.g. SESSION_SECRET mismatch after a redeploy).
    // Fall back to the JWT payload role so the gateway owner is never locked out by bridge state.
    if (!bridgeResolved && bearerPayload) {
      const resolved = roleFromVerifiedAccessPayload(bearerPayload, roleForSub);
      role = resolved.role;
      mayApproveProposals = role === 'admin' || (role === 'evaluator' && envFallback);
    }
  } else if (bearerPayload) {
    const resolved = roleFromVerifiedAccessPayload(bearerPayload, roleForSub);
    role = resolved.role;
    mayApproveProposals = role === 'admin' || (role === 'evaluator' && envFallback);
  }
  // Gateway-level admin override: HUB_ADMIN_USER_IDS is the authoritative owner list.
  // A sub in that list is always admin — the gateway owner must never be locked out by a
  // bridge state reset, role-store loss, or SESSION_SECRET mismatch between gateway and bridge.
  // Never applied to mcp_access (handled above / mayApplyAdminAllowlistOverride).
  const actorSub = getUserId(req);
  if (
    mayApplyAdminAllowlistOverride(bearerPayload) &&
    actorSub &&
    role !== 'admin' &&
    roleForSub(actorSub) === 'admin'
  ) {
    role = 'admin';
    mayApproveProposals = true;
  }
  return { role, mayApproveProposals, isMcpAccess: false, payload: bearerPayload };
}

/**
 * Fetch one proposal from the actor's canister partition (IDOR-safe: wrong partition → not found).
 * @param {string} proposalId
 * @param {string} effectiveUserId
 * @param {string} actorUserId
 * @param {string} vaultId
 * @returns {Promise<Record<string, unknown>|null>}
 */
async function fetchHostedProposalForSelfApply(proposalId, effectiveUserId, actorUserId, vaultId) {
  if (!CANISTER_URL || !proposalId) return null;
  try {
    const url = `${CANISTER_URL.replace(/\/$/, '')}/api/v1/proposals/${encodeURIComponent(proposalId)}`;
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effectiveUserId,
        'x-actor-id': actorUserId,
        'x-vault-id': vaultId || 'default',
        ...canisterAuthHeaders(),
      },
    });
    if (!upstream.ok) return null;
    const text = await upstream.text();
    const parsed = parseCanisterProposalGetBody(proposalId, text, {});
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Approve/discard: enforce actor role on gateway (canister only sees effective X-User-Id).
 * HOSTED-WRITE-EVAL: members may approve when personal self-apply predicate holds; discard stays admin-only.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {string} pathNoQuery
 * @param {string} method
 * @param {Record<string, unknown>|null} hctx from getHostedAccessContext (null if no bridge / not delegated)
 */
async function assertHostedProposalApproveDiscard(req, res, pathNoQuery, method, hctx) {
  if (method !== 'POST' || !PROPOSAL_APPROVE_OR_DISCARD_RE.test(pathNoQuery)) return true;

  const uid = getUserId(req);
  if (!uid) {
    res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    return false;
  }

  const { role, mayApproveProposals, isMcpAccess, payload } = await resolveHostedActorRole(req, hctx);
  const isAgentAccess = isAgentAccessPayload(payload);

  if (/\/discard\/?$/.test(pathNoQuery)) {
    if (role !== 'admin') {
      res.status(403).json({ error: 'Discard requires admin.', code: 'FORBIDDEN' });
      return false;
    }
    return true;
  }

  const canApprove = role === 'admin' || (role === 'evaluator' && mayApproveProposals);
  if (canApprove) return true;

  // Personal self-apply (Scooling review-tray fingerprint) — scoped member approve only.
  // SEC-KN-3: agent tokens are never human-review eligible.
  // SEC-SEAM-1 / S2.1 + S6.2: author/session inputs + named seam refusal codes.
  // Phase C: agent_access is also non-human (same bar as mcp_access).
  const approveId = proposalIdFromApprovePath(pathNoQuery);
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  const proposal = approveId
    ? await fetchHostedProposalForSelfApply(approveId, effective, uid, vaultId)
    : null;
  const hasVaultWrite = scopesForRole(role).includes('vault:write');
  const authorActorId =
    proposal && typeof proposal.created_by === 'string' ? proposal.created_by : '';
  const reason = personalSelfApplyRefusalReason({
    proposal,
    hasVaultWrite,
    partitionOwned: Boolean(proposal),
    role,
    humanActor: !isMcpAccess && !isAgentAccess,
    // Keep mcp ternary form for SEC-KN-3 source-scan; agent_access is the third arm.
    tokenType: isMcpAccess ? 'mcp_access' : isAgentAccess ? 'agent_access' : null,
    actorKind: isMcpAccess || isAgentAccess ? 'agent' : 'human',
    authorActorId,
    approverActorId: uid,
    sessionBound: isSessionBoundActor(payload),
  });
  if (reason === null) {
    return true;
  }

  if (isHttpVisibleSelfApplySeamCode(reason)) {
    res.status(403).json({
      error: SELF_APPLY_SEAM_ERROR_MESSAGES[reason] || reason,
      code: reason,
    });
    return false;
  }

  res.status(403).json({
    error:
      'Approve requires admin, or an evaluator with approve permission (per-user in Team, or HUB_EVALUATOR_MAY_APPROVE=1 when no per-user value).',
    code: 'FORBIDDEN',
  });
  return false;
}

/**
 * Fetch the current note count for a user from the canister.
 * Used by the billing storage cap gate before note CREATE.
 * Fails open — returns 0 on any error so the gate never blocks due to a canister outage.
 *
 * @param {string} userId
 * @param {import('express').Request} req
 * @returns {Promise<number>}
 */
async function getNoteCountForUser(userId, req) {
  if (!CANISTER_URL) return 0;
  try {
    let vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
    const pathOnly = effectiveRequestPath(req).replace(/\/+$/, '') || '/';
    if (req.method === 'POST' && pathOnly === '/api/v1/notes/copy') {
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      const toV = typeof b.to_vault_id === 'string' ? b.to_vault_id.replace(/\\/g, '/').trim() : '';
      if (toV) vaultId = toV;
    }
    const hctx = await getHostedAccessContext(req);
    const effective =
      hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
        ? hctx.effective_canister_user_id
        : userId;
    const url = `${CANISTER_URL}/api/v1/notes?limit=1&offset=0`;
    const upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': userId,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
    if (!upstream.ok) return 0;
    const data = await upstream.json();
    const total = typeof data.total === 'number' ? data.total : (Array.isArray(data.notes) ? data.notes.length : 0);
    return Math.max(0, Math.floor(total));
  } catch (_) {
    return 0;
  }
}

async function proxyToCanister(req, res) {
  const uid = getUserId(req);
  if (!uid) {
    return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  }
  const pathOnly = effectiveRequestPath(req);
  const pathNoQuery = pathPartNoQuery(req);
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  if (!(await assertHostedProposalApproveDiscard(req, res, pathNoQuery, req.method, hctx))) return;
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }

  if (req.method === 'GET' && pathOnly === '/api/v1/notes') {
    return gatewayProxyGetNotesList(req, res, uid, effective, hctx);
  }
  if (req.method === 'GET' && isHostedNoteMapPath(pathOnly)) {
    return handleHostedNoteMap(req, res);
  }
  const noteSubPrefix = '/api/v1/notes/';
  if (
    req.method === 'GET' &&
    pathOnly.startsWith(noteSubPrefix) &&
    pathOnly !== '/api/v1/notes/facets' &&
    !isHostedNoteMapPath(pathOnly)
  ) {
    const rest = pathOnly.slice(noteSubPrefix.length);
    if (rest) {
      return gatewayProxyGetNoteOne(req, res, uid, effective, hctx);
    }
  }

  const url = CANISTER_URL + upstreamPathAndQuery(req);
  const headers = {
    host: new URL(CANISTER_URL).host,
    'x-user-id': effective,
    'x-actor-id': uid,
    'x-vault-id': req.headers['x-vault-id'] || 'default',
    ...canisterAuthHeaders(),
  };
  // Allowlist: only forward safe body/content headers; canister auth is via x-user-id + x-gateway-auth.
  // Never forward origin, referer, cookies, authorization, or other proxy headers to the canister.
  for (const k of PROXY_HEADER_ALLOWLIST) {
    if (req.headers[k] !== undefined) headers[k] = req.headers[k];
  }
  const opts = { method: req.method, headers };
  let bodyOut = req.body;
  const pathOnlyForBody = pathPartNoQuery(req);
  const dataDir = path.join(projectRoot, 'data');
  let hostedLlmPrefs = null;
  if (
    req.method === 'POST' &&
    (pathOnlyForBody === '/api/v1/proposals' || pathOnlyForBody === '/api/v1/proposals/')
  ) {
    hostedLlmPrefs = await loadHostedProposalLlmPrefs();
  }
  // Improvement B: AIR attestation for hosted gateway note writes.
  // Guarded by KNOWTATION_AIR_ENDPOINT being set; always non-blocking (gateway has no air.required config).
  let gatewayAirId = null;
  if (
    process.env.KNOWTATION_AIR_ENDPOINT &&
    bodyOut !== undefined &&
    typeof bodyOut === 'object' &&
    !Buffer.isBuffer(bodyOut) &&
    isNoteWriteRequest(req.method, pathOnlyForBody)
  ) {
    try {
      const notePath =
        req.method === 'POST'
          ? (typeof bodyOut.path === 'string' ? bodyOut.path.replace(/\\/g, '/') : '')
          : pathOnlyForBody
              .slice('/api/v1/notes/'.length)
              .split('/')
              .map(decodeURIComponent)
              .join('/');
      const { attestBeforeWrite: gwAttest } = await import('../../lib/air.mjs');
      const airId = await gwAttest(
        { air: { enabled: true, required: false, endpoint: process.env.KNOWTATION_AIR_ENDPOINT } },
        notePath
      );
      if (airId && airId !== 'air-placeholder-write') {
        gatewayAirId = airId;
      }
    } catch (e) {
      // Never let an AIR failure block a hosted write; log and continue.
      console.error('[gateway] AIR attestation error (non-fatal):', e?.message || String(e));
    }
  }

  if (
    bodyOut !== undefined &&
    typeof bodyOut === 'object' &&
    !Buffer.isBuffer(bodyOut) &&
    isPostApiV1Notes(req.method, pathOnlyForBody)
  ) {
    bodyOut = mergeHostedNoteBodyForCanister(bodyOut, uid, gatewayAirId);
  } else if (
    gatewayAirId &&
    bodyOut !== undefined &&
    typeof bodyOut === 'object' &&
    !Buffer.isBuffer(bodyOut) &&
    req.method === 'PUT' &&
    pathOnlyForBody.startsWith('/api/v1/notes/')
  ) {
    // PUT note write: inject air_id into frontmatter alongside existing fields
    bodyOut = mergeHostedNoteBodyForCanister(bodyOut, uid, gatewayAirId);
  }
  if (bodyOut !== undefined && typeof bodyOut === 'object' && !Buffer.isBuffer(bodyOut)) {
    bodyOut = augmentProposalEvaluationBodyForCanister(req.method, pathOnlyForBody, bodyOut);
    const authHdr = req.headers.authorization;
    const bearerTok = authHdr && authHdr.startsWith('Bearer ') ? authHdr.slice(7) : null;
    const createPayload = bearerTok ? decodeVerifiedToken(bearerTok) : null;
    const policyOpts =
      hostedLlmPrefs != null
        ? {
            evaluationRequired: effectiveHostedEvaluationRequired(hostedLlmPrefs, dataDir),
            evaluatedBy: uid,
            sessionBound: isSessionBoundActor(createPayload),
            authorActorId: uid,
          }
        : {
            evaluatedBy: uid,
            sessionBound: isSessionBoundActor(createPayload),
            authorActorId: uid,
          };
    bodyOut = augmentProposalCreateForHosted(req.method, pathOnlyForBody, bodyOut, dataDir, policyOpts);
    if (req.method === 'POST') {
      const approveId = proposalIdFromApprovePath(pathOnlyForBody);
      if (approveId) {
        try {
          const museCfg = parseMuseConfigFromEnv();
          const resolved = await resolveExternalRefForApprove({
            clientRef: bodyOut.external_ref,
            proposalId: approveId,
            vaultId,
            config: museCfg,
            logWarn: (msg, extra) => console.warn(msg, extra != null ? JSON.stringify(extra) : ''),
          });
          if (resolved) {
            bodyOut = { ...bodyOut, external_ref: resolved };
          }
        } catch (e) {
          console.warn('[gateway] muse approve merge (non-fatal):', e?.message || String(e));
        }
      }
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && bodyOut !== undefined) {
    opts.body = typeof bodyOut === 'string' ? bodyOut : JSON.stringify(bodyOut);
    stripStaleOutboundBodyHeaders(headers);
  }
  try {
    const upstream = await fetch(url, opts);
    const body = await upstream.text();
    // For a successful proposal CREATE, extract path+body so the hints job can skip
    // its own canister GET (saves one ICP round trip, ~1–3 s, from the hints path).
    let parsedProposalData = null;
    if (
      req.method === 'POST' &&
      (pathOnlyForBody === '/api/v1/proposals' || pathOnlyForBody === '/api/v1/proposals/') &&
      upstream.status >= 200 && upstream.status < 300
    ) {
      try {
        const j = JSON.parse(body);
        const merged = proposalDataForHostedReviewHintsFromCreate(j, bodyOut);
        if (merged) parsedProposalData = merged;
      } catch (_) {}
    }
    try {
      // Inline budget capped (see HOSTED_PROPOSAL_REVIEW_HINTS_INLINE_BUDGET_MS). Scooling
      // personal self-apply creates skip via createBody intent — one-click must not wait on LLM.
      await maybeScheduleHostedProposalReviewHints({
        method: req.method,
        pathOnly: pathOnlyForBody,
        upstreamStatus: upstream.status,
        responseText: body,
        canisterUrl: CANISTER_URL,
        effectiveUserId: effective,
        actorUserId: uid,
        vaultId,
        hintsEnabled: hostedLlmPrefs ? effectiveHostedReviewHints(hostedLlmPrefs) : false,
        proposalData: parsedProposalData,
        createBody: bodyOut,
      });
    } catch (e) {
      // Never let a hints failure affect the primary proxy response.
      console.error('[gateway] hints exception (non-fatal):', e?.message || String(e));
    }
    if (upstream.status >= 400 && req.method === 'GET' && url.includes('/api/v1/notes/')) {
      console.warn('[gateway] canister GET note:', upstream.status, 'url:', url.slice(0, 120));
    }
    if (
      upstream.status === 404 &&
      req.method === 'POST' &&
      /\/api\/v1\/proposals\/[^/]+\/evaluation\/?(\?|$)/.test(pathOnlyForBody)
    ) {
      console.warn(
        '[gateway] canister returned 404 for POST …/evaluation. If the body is {"error":"Not found","code":"NOT_FOUND"}, the hub canister on mainnet likely predates the evaluation route or HTTP upgrade for it — redeploy `hub` from this repo (`hub/icp/README.md` §ICP HTTP gateway behavior).',
      );
    }
    let responseBody = body;
    if (
      BRIDGE_URL &&
      req.method === 'POST' &&
      PROPOSAL_APPROVE_OR_DISCARD_RE.test(pathOnlyForBody) &&
      /\/approve\/?$/.test(pathOnlyForBody) &&
      upstream.status >= 200 &&
      upstream.status < 300
    ) {
      try {
        const delegationApplyOutcome = await maybeApplyHostedDelegationAfterApprove({
          method: req.method,
          pathOnly: pathOnlyForBody,
          upstreamStatus: upstream.status,
          canisterUrl: CANISTER_URL,
          bridgeUrl: BRIDGE_URL,
          authorization: req.headers.authorization,
          vaultId,
          effectiveUserId: effective,
          actorUserId: uid,
          canisterAuthHeaders,
        });
        responseBody = mergeDelegationApplyIntoApproveResponse(body, delegationApplyOutcome);
        if (delegationApplyOutcome && !delegationApplyOutcome.applied) {
          console.error('[gateway] delegation index apply after approve failed:', delegationApplyOutcome.error);
        }
        const taskApplyOutcome = await maybeApplyHostedTaskAfterApprove({
          method: req.method,
          pathOnly: pathOnlyForBody,
          upstreamStatus: upstream.status,
          canisterUrl: CANISTER_URL,
          bridgeUrl: BRIDGE_URL,
          authorization: req.headers.authorization,
          vaultId,
          effectiveUserId: effective,
          actorUserId: uid,
          canisterAuthHeaders,
        });
        responseBody = mergeTaskApplyIntoApproveResponse(responseBody, taskApplyOutcome);
        if (taskApplyOutcome && !taskApplyOutcome.applied) {
          console.error('[gateway] task index apply after approve failed:', taskApplyOutcome.error);
        }
        // CAPTURE-HOSTED-APPLY-KN-b / CHA-C1: Hub-complete capture apply after approve.
        // Non-fatal to the approve HTTP status (CHA-C11) — failure surfaces as
        // capture_index_applied: false in the merged body.
        const captureApplyOutcome = await maybeApplyHostedCaptureAfterApprove({
          method: req.method,
          pathOnly: pathOnlyForBody,
          upstreamStatus: upstream.status,
          canisterUrl: CANISTER_URL,
          bridgeUrl: BRIDGE_URL,
          authorization: req.headers.authorization,
          vaultId,
          effectiveUserId: effective,
          actorUserId: uid,
          canisterAuthHeaders,
        });
        responseBody = mergeCaptureApplyIntoApproveResponse(responseBody, captureApplyOutcome);
        if (captureApplyOutcome && !captureApplyOutcome.applied) {
          console.error('[gateway] capture apply after approve failed:', captureApplyOutcome.error);
        }
        // SEC-SEAM-MEDIA-b / SM-C1: Hub-complete media apply after approve.
        // Non-fatal to the approve HTTP status (SM-C12) — failure surfaces as
        // media_index_applied: false in the merged body.
        const mediaApplyOutcome = await maybeApplyHostedMediaAfterApprove({
          method: req.method,
          pathOnly: pathOnlyForBody,
          upstreamStatus: upstream.status,
          canisterUrl: CANISTER_URL,
          bridgeUrl: BRIDGE_URL,
          authorization: req.headers.authorization,
          vaultId,
          effectiveUserId: effective,
          actorUserId: uid,
          canisterAuthHeaders,
        });
        responseBody = mergeMediaApplyIntoApproveResponse(responseBody, mediaApplyOutcome);
        if (mediaApplyOutcome && !mediaApplyOutcome.applied) {
          console.error('[gateway] media apply after approve failed:', mediaApplyOutcome.error);
        }
        const pathApplyOutcome = await maybeApplyHostedPathAfterApprove({
          method: req.method,
          pathOnly: pathOnlyForBody,
          upstreamStatus: upstream.status,
          canisterUrl: CANISTER_URL,
          bridgeUrl: BRIDGE_URL,
          authorization: req.headers.authorization,
          vaultId,
          effectiveUserId: effective,
          actorUserId: uid,
          canisterAuthHeaders,
        });
        responseBody = mergePathApplyIntoApproveResponse(responseBody, pathApplyOutcome);
        if (pathApplyOutcome && !pathApplyOutcome.applied) {
          console.error('[gateway] path index apply after approve failed:', pathApplyOutcome.error);
        }
      } catch (e) {
        console.error('[gateway] delegation apply after approve (non-fatal):', e?.message || String(e));
      }
    }
    const hop = filterUpstreamResponseHeadersForDecodedBody(upstream.headers.entries()).filter(
      ([k]) => !['cache-control', 'etag', 'last-modified'].includes(k.toLowerCase()),
    );
    res.status(upstream.status).set(Object.fromEntries(hop));
    res.set('Cache-Control', 'private, no-store, must-revalidate');
    res.send(responseBody);
  } catch (e) {
    console.error('Gateway proxy error:', e.message);
    res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
  }
}

// Bulk metadata by effective project slug (canister orchestration; not a canister route)
app.post('/api/v1/notes/delete-by-project', async (req, res) => {
  if (!(await runBillingGate(req, res, getUserId))) return;
  return metadataBulkHandlers.deleteByProject(req, res);
});
app.post('/api/v1/notes/rename-project', async (req, res) => {
  if (!(await runBillingGate(req, res, getUserId))) return;
  return metadataBulkHandlers.renameProject(req, res);
});

/** Hosted Enrich: gateway runs LLM and POSTs to canister (not proxied as opaque POST). */
app.post('/api/v1/proposals/:proposalId/enrich', async (req, res) => {
  // Express 4 does not auto-catch async route handler exceptions; wrap everything so a
  // rejected promise never leaves the request hanging until Netlify's Lambda timeout.
  try {
    if (!(await runBillingGate(req, res, getUserId))) return;
    const uid = getUserId(req);
    if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    const proposalId = req.params.proposalId;
    const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
    const hctx = await getHostedAccessContext(req);
    if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
      return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
    }
    const { role } = await resolveHostedActorRole(req, hctx);
    if (role === 'viewer') {
      return res.status(403).json({ error: 'This action requires a different role.', code: 'FORBIDDEN' });
    }
    const effective =
      hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
        ? hctx.effective_canister_user_id
        : uid;
    const llmPrefs = await loadHostedProposalLlmPrefs();
    const enrichEnabled = effectiveHostedEnrich(llmPrefs);
    // Diagnostic: log which LLM provider will be used (visible in Netlify function logs).
    console.log(
      '[gateway/enrich] proposalId=%s enrichEnabled=%s provider=%s',
      proposalId,
      enrichEnabled,
      process.env.OPENAI_API_KEY ? 'openai' : process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'ollama(NO KEY)',
    );
    const out = await runHostedProposalEnrichAndPost({
      canisterUrl: CANISTER_URL,
      effectiveUserId: effective,
      actorUserId: uid,
      vaultId,
      proposalId,
      enrichEnabled,
    });
    if (!out.ok) {
      if (out.status === 404 && out.code === 'NOT_FOUND') {
        return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      }
      if (out.status === 404) {
        return res.status(404).json({ error: 'Proposal not found', code: 'NOT_FOUND' });
      }
      if (out.status === 400) {
        return res.status(400).json({ error: out.detail || 'Bad request', code: out.code || 'BAD_REQUEST' });
      }
      return res.status(out.status || 500).json({
        error: out.detail || out.code || 'Enrich failed',
        code: out.code || 'RUNTIME_ERROR',
      });
    }
    // Return immediately — the frontend calls openProposal() + loadProposals() after this
    // which re-fetches the updated proposal. Eliminating the extra canister GET here removes
    // one full ICP round trip (~1–3 s) from the critical path and prevents Netlify timeout.
    return res.set('Cache-Control', 'private, no-store, must-revalidate').json({ ok: true });
  } catch (e) {
    console.error('[gateway/enrich] unhandled exception:', e?.stack || e?.message || e);
    if (!res.headersSent) {
      res.status(500).json({ error: e?.message || 'Internal error', code: 'INTERNAL_ERROR' });
    }
  }
});

// ---------------------------------------------------------------------------
// AIR Improvement D — built-in attestation endpoint
// ---------------------------------------------------------------------------

app.post('/api/v1/attest', async (req, res) => {
  const uid = getUserId(req);
  if (!uid) {
    return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  }
  if (!isAttestationConfigured()) {
    return res.status(503).json({
      error: 'Attestation service not configured (ATTESTATION_SECRET missing or too short).',
      code: 'NOT_CONFIGURED',
    });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (!action) {
    return res.status(400).json({ error: 'action is required', code: 'BAD_REQUEST' });
  }
  const notePath = typeof body.path === 'string' ? body.path : '';
  const contentHash = typeof body.content_hash === 'string' ? body.content_hash : null;
  try {
    const result = await createAttestation(action, notePath, contentHash);
    return res.json(result);
  } catch (e) {
    console.error('[gateway] POST /api/v1/attest error:', e?.message || e);
    return res.status(500).json({ error: 'Attestation failed', code: 'INTERNAL_ERROR' });
  }
});

app.get('/api/v1/attest/:id', async (req, res) => {
  if (!isAttestationConfigured()) {
    return res.status(503).json({
      error: 'Attestation service not configured (ATTESTATION_SECRET missing or too short).',
      code: 'NOT_CONFIGURED',
    });
  }
  const id = req.params.id;
  if (!id || !id.startsWith('air-')) {
    return res.status(400).json({ error: 'Invalid attestation id format', code: 'BAD_REQUEST' });
  }
  try {
    const result = await verifyAttestation(id);
    if (!result.record) {
      return res.status(404).json({ error: 'Attestation not found', code: 'NOT_FOUND' });
    }
    return res.json(result);
  } catch (e) {
    console.error('[gateway] GET /api/v1/attest/:id error:', e?.message || e);
    return res.status(500).json({ error: 'Verification failed', code: 'INTERNAL_ERROR' });
  }
});

// ---------------------------------------------------------------------------
// AIR Improvement E — ICP blockchain anchor verification + reconciliation
// ---------------------------------------------------------------------------

app.get('/api/v1/attest/:id/verify', async (req, res) => {
  if (!isAttestationConfigured()) {
    return res.status(503).json({
      error: 'Attestation service not configured (ATTESTATION_SECRET missing or too short).',
      code: 'NOT_CONFIGURED',
    });
  }
  const id = req.params.id;
  if (!id || !id.startsWith('air-')) {
    return res.status(400).json({ error: 'Invalid attestation id format', code: 'BAD_REQUEST' });
  }
  try {
    const result = await verifyWithIcp(id);
    if (!result.sources.blobs.found && !result.sources.icp.found) {
      return res.status(404).json({ error: 'Attestation not found', code: 'NOT_FOUND', ...result });
    }
    return res.json(result);
  } catch (e) {
    console.error('[gateway] GET /api/v1/attest/:id/verify error:', e?.message || e);
    return res.status(500).json({ error: 'Verification failed', code: 'INTERNAL_ERROR' });
  }
});

app.post('/api/v1/attest/anchor-pending', requireAdmin, async (req, res) => {
  if (!isAttestationConfigured()) {
    return res.status(503).json({
      error: 'Attestation service not configured (ATTESTATION_SECRET missing or too short).',
      code: 'NOT_CONFIGURED',
    });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === 'string' && x.startsWith('air-')) : [];
  if (ids.length === 0) {
    return res.status(400).json({ error: 'ids array with air-* entries is required', code: 'BAD_REQUEST' });
  }
  if (ids.length > 100) {
    return res.status(400).json({ error: 'Maximum 100 IDs per batch', code: 'BAD_REQUEST' });
  }
  try {
    const result = await anchorPendingAttestations(ids);
    return res.json(result);
  } catch (e) {
    console.error('[gateway] POST /api/v1/attest/anchor-pending error:', e?.message || e);
    return res.status(500).json({ error: 'Anchor failed', code: 'INTERNAL_ERROR' });
  }
});

/**
 * Hosted: single-note export for Hub UI (POST /api/v1/export). Self-hosted Node Hub implements
 * this with filesystem; the ICP canister only supports GET /api/v1/export (full vault JSON), so
 * POST was returning 404 from the canister. We fetch the note and build the same download payload
 * as lib/export.mjs.
 */
app.post('/api/v1/export', async (req, res) => {
  if (!CANISTER_URL) {
    return res.status(503).json({ error: 'Hosted export not configured', code: 'SERVICE_UNAVAILABLE' });
  }
  if (!(await runBillingGate(req, res, getUserId, { getNoteCount: getNoteCountForUser }))) return;
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const notePath = typeof body.path === 'string' ? body.path.replace(/\\/g, '/').trim() : '';
  const fmt = body.format === 'html' ? 'html' : 'md';
  if (!notePath || notePath.includes('..') || notePath.startsWith('/')) {
    return res.status(400).json({ error: 'path required', code: 'BAD_REQUEST' });
  }
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  if (hctx && Array.isArray(hctx.allowed_vault_ids) && !hctx.allowed_vault_ids.includes(vaultId)) {
    return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
  }
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  const enc = notePath.split('/').map(encodeURIComponent).join('/');
  const url = `${CANISTER_URL}/api/v1/notes/${enc}`;
  let upstream;
  try {
    upstream = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': vaultId,
        ...canisterAuthHeaders(),
      },
    });
  } catch (e) {
    console.error('[gateway] export fetch note:', e?.message || e);
    return res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
  }
  const text = await upstream.text();
  if (upstream.status === 404) {
    return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
  }
  if (!upstream.ok) {
    return res.status(upstream.status).type('application/json').send(text);
  }
  let note;
  try {
    note = JSON.parse(text);
  } catch {
    return res.status(502).json({ error: 'Invalid note response', code: 'BAD_GATEWAY' });
  }
  const scope = scopeActiveForGateway(hctx) ? hctx.scope : null;
  if (scope) {
    const withProj = {
      path: note.path,
      project: materializeListFrontmatter(note.frontmatter).project ?? null,
    };
    const filtered = applyScopeFilterToNotes([withProj], scope);
    if (filtered.length === 0) {
      return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    }
  }
  const fm = materializeListFrontmatter(note.frontmatter);
  const { content, filename } = exportNoteRecordToContent(
    { body: note.body != null ? String(note.body) : '', frontmatter: fm },
    note.path || notePath,
    { format: fmt },
  );
  res.set('Cache-Control', 'private, no-store, must-revalidate');
  return res.json({ content, filename });
});

/**
 * Cross-vault copy/move (hosted gateway): GET note from canister vault A, POST to vault B, optional DELETE on A.
 * Conflicts: if `path` already exists in the target vault, the write **overwrites** (same as POST /notes).
 * After success, triggers bridge **Re-index** for the target vault and, when moving, the source vault (fire-and-forget).
 */
app.post('/api/v1/notes/copy', async (req, res) => {
  if (!CANISTER_URL) {
    return res.status(503).json({ error: 'Hosted copy not configured', code: 'SERVICE_UNAVAILABLE' });
  }
  if (!(await runBillingGate(req, res, getUserId, { getNoteCount: getNoteCountForUser }))) return;
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  const authHeader = req.headers.authorization || '';
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const fromVault = typeof body.from_vault_id === 'string' ? body.from_vault_id.replace(/\\/g, '/').trim() : '';
  const toVault = typeof body.to_vault_id === 'string' ? body.to_vault_id.replace(/\\/g, '/').trim() : '';
  const notePath = typeof body.path === 'string' ? body.path.replace(/\\/g, '/').trim() : '';
  const deleteSource = body.delete_source === true;
  if (!fromVault || !toVault || !notePath || notePath.includes('..') || notePath.startsWith('/')) {
    return res.status(400).json({
      error: 'from_vault_id, to_vault_id, and path are required (vault-relative path)',
      code: 'BAD_REQUEST',
    });
  }
  if (fromVault === toVault) {
    return res.status(400).json({ error: 'from_vault_id and to_vault_id must differ', code: 'BAD_REQUEST' });
  }
  /** @type {Record<string, unknown>|null} */
  let hctxFrom = null;
  if (BRIDGE_URL) {
    hctxFrom = await fetchHostedAccessContextForVault(authHeader, fromVault);
    if (!hctxFrom) {
      return res.status(403).json({ error: 'Hosted workspace context unavailable.', code: 'FORBIDDEN' });
    }
    if (Array.isArray(hctxFrom.allowed_vault_ids)) {
      if (!hctxFrom.allowed_vault_ids.includes(fromVault) || !hctxFrom.allowed_vault_ids.includes(toVault)) {
        return res.status(403).json({ error: 'Access to this vault is not allowed.', code: 'FORBIDDEN' });
      }
    }
  }
  const { role } = await resolveHostedActorRole(req, hctxFrom);
  if (role === 'viewer') {
    return res.status(403).json({ error: 'This action requires editor or admin.', code: 'FORBIDDEN' });
  }
  const effective =
    hctxFrom && typeof hctxFrom.effective_canister_user_id === 'string' && hctxFrom.effective_canister_user_id
      ? hctxFrom.effective_canister_user_id
      : uid;
  const enc = notePath.split('/').map(encodeURIComponent).join('/');
  const getUrl = `${CANISTER_URL}/api/v1/notes/${enc}`;
  let upstream;
  try {
    upstream = await fetch(getUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-user-id': effective,
        'x-actor-id': uid,
        'x-vault-id': fromVault,
        ...canisterAuthHeaders(),
      },
    });
  } catch (e) {
    console.error('[gateway] notes/copy fetch source:', e?.message || e);
    return res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
  }
  const getText = await upstream.text();
  if (upstream.status === 404) {
    return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
  }
  if (!upstream.ok) {
    return res.status(upstream.status).type('application/json').send(getText);
  }
  let note;
  try {
    note = JSON.parse(getText);
  } catch {
    return res.status(502).json({ error: 'Invalid note response', code: 'BAD_GATEWAY' });
  }
  const scope = scopeActiveForGateway(hctxFrom) ? hctxFrom.scope : null;
  if (scope) {
    const withProj = {
      path: note.path,
      project: materializeListFrontmatter(note.frontmatter).project ?? null,
    };
    const filtered = applyScopeFilterToNotes([withProj], scope);
    if (filtered.length === 0) {
      return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    }
  }
  const outPath = note.path || notePath;
  let fmRaw = note.frontmatter;
  if (typeof fmRaw === 'string') {
    try {
      fmRaw = fmRaw.trim() ? JSON.parse(fmRaw) : {};
    } catch {
      fmRaw = {};
    }
  }
  if (!fmRaw || typeof fmRaw !== 'object' || Array.isArray(fmRaw)) {
    fmRaw = {};
  }
  let gatewayAirId = null;
  if (process.env.KNOWTATION_AIR_ENDPOINT) {
    try {
      const { attestBeforeWrite: gwAttest } = await import('../../lib/air.mjs');
      const airId = await gwAttest(
        { air: { enabled: true, required: false, endpoint: process.env.KNOWTATION_AIR_ENDPOINT } },
        outPath,
      );
      if (airId && airId !== 'air-placeholder-write') {
        gatewayAirId = airId;
      }
    } catch (e) {
      console.error('[gateway] AIR attestation (copy, non-fatal):', e?.message || String(e));
    }
  }
  const postBody = mergeHostedNoteBodyForCanister(
    {
      path: outPath,
      body: note.body != null ? String(note.body) : '',
      frontmatter: fmRaw,
    },
    uid,
    gatewayAirId,
  );
  const postHeaders = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    host: new URL(CANISTER_URL).host,
    'x-user-id': effective,
    'x-actor-id': uid,
    'x-vault-id': toVault,
    ...canisterAuthHeaders(),
  };
  const postOpts = { method: 'POST', headers: postHeaders, body: JSON.stringify(postBody) };
  stripStaleOutboundBodyHeaders(postHeaders);
  let postUpstream;
  try {
    postUpstream = await fetch(`${CANISTER_URL}/api/v1/notes`, postOpts);
  } catch (e) {
    console.error('[gateway] notes/copy post target:', e?.message || e);
    return res.status(502).json({ error: 'Bad Gateway', code: 'BAD_GATEWAY' });
  }
  const postText = await postUpstream.text();
  if (!postUpstream.ok) {
    return res.status(postUpstream.status).type('application/json').send(postText);
  }
  if (deleteSource) {
    let delUpstream;
    try {
      delUpstream = await fetch(getUrl, {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          'x-user-id': effective,
          'x-actor-id': uid,
          'x-vault-id': fromVault,
          ...canisterAuthHeaders(),
        },
      });
    } catch (e) {
      console.error('[gateway] notes/copy delete source:', e?.message || e);
      return res.status(502).json({
        error:
          'Note was copied to the target vault but deleting the source failed. Remove the duplicate from the target vault if you retry.',
        code: 'DELETE_FAILED',
      });
    }
    const delText = await delUpstream.text();
    if (!delUpstream.ok && delUpstream.status !== 404) {
      return res.status(delUpstream.status).json({
        error: 'Note was copied to the target vault but deleting the source failed.',
        code: 'DELETE_FAILED',
        detail: typeof delText === 'string' ? delText.slice(0, 500) : '',
      });
    }
  }
  const reindexVaults = deleteSource ? [toVault, fromVault] : [toVault];
  void (async () => {
    if (!BRIDGE_URL) return;
    for (const vid of reindexVaults) {
      try {
        const idxRes = await fetch(BRIDGE_URL + '/api/v1/index', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-Vault-Id': String(vid || 'default').trim() || 'default',
          },
          body: '{}',
        });
        const idxText = await idxRes.text();
        await recordIndexingTokensAfterBridgeIndex(uid, idxRes.status, idxText);
      } catch (e) {
        console.warn('[gateway] notes/copy reindex:', e?.message || e);
      }
    }
  })();
  res.set('Cache-Control', 'private, no-store, must-revalidate');
  return res.json({
    ok: true,
    path: outPath,
    from_vault_id: fromVault,
    to_vault_id: toVault,
    moved: deleteSource,
  });
});

function ingestSessionWriteRole(role) {
  return role === 'editor' || role === 'admin' || role === 'member';
}

async function hostedIngestCanisterHeaders(req, uid) {
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  const hctx = await getHostedAccessContext(req);
  const effective =
    hctx && typeof hctx.effective_canister_user_id === 'string' && hctx.effective_canister_user_id
      ? hctx.effective_canister_user_id
      : uid;
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'x-user-id': effective,
    'x-actor-id': uid,
    'x-vault-id': vaultId,
    ...canisterAuthHeaders(),
  };
}

function makeHostedIngestIo(req, res, uid) {
  const dataDir = GATEWAY_DATA_DIR;
  return {
    async getIdempotency(storeKey) {
      return getIngestIdempotency(storeKey, dataDir);
    },
    async putIdempotency(storeKey, entry) {
      return putIngestIdempotency(storeKey, entry, dataDir);
    },
    async appendAudit(action, detail, proposalId) {
      appendAudit(dataDir, {
        userId: uid,
        action,
        proposalId: proposalId || '',
        detail,
      });
    },
    async runBilling(operation) {
      return runBillingGate(req, res, getUserId, {
        operation,
        getNoteCount: getNoteCountForUser,
      });
    },
    async readExistingNote(notePath) {
      if (!CANISTER_URL) return null;
      const headers = await hostedIngestCanisterHeaders(req, uid);
      const url = `${CANISTER_URL}/api/v1/notes/${notePath}`;
      const r = await fetch(url, { method: 'GET', headers });
      if (r.status === 404) return null;
      if (!r.ok) return null;
      return r.json();
    },
    async writeNote(notePath, payload) {
      if (!CANISTER_URL) {
        const err = new Error('canister unavailable');
        err.status = 503;
        err.code = 'AGENT_CREDENTIAL_STORE_UNAVAILABLE';
        throw err;
      }
      const headers = await hostedIngestCanisterHeaders(req, uid);
      const r = await fetch(`${CANISTER_URL}/api/v1/notes`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: notePath, body: payload.body, frontmatter: payload.frontmatter }),
      });
      if (!r.ok) {
        const err = new Error('hosted note write failed');
        err.status = r.status >= 400 && r.status < 600 ? r.status : 502;
        err.code = 'INGEST_PATH_INVALID';
        throw err;
      }
    },
    async createProposal(payload) {
      if (!CANISTER_URL) {
        const err = new Error('canister unavailable');
        err.status = 503;
        err.code = 'AGENT_CREDENTIAL_STORE_UNAVAILABLE';
        throw err;
      }
      const bearer = getBearerPayload(req);
      const policyOpts = {
        evaluationRequired: effectiveHostedEvaluationRequired(
          await loadHostedProposalLlmPrefs().catch(() => null),
          dataDir
        ),
        evaluatedBy: uid,
        sessionBound: isSessionBoundActor(bearer),
        authorActorId: uid,
      };
      const augmented = augmentProposalCreateForHosted(
        'POST',
        '/api/v1/proposals',
        payload,
        dataDir,
        policyOpts
      );
      const headers = await hostedIngestCanisterHeaders(req, uid);
      const r = await fetch(`${CANISTER_URL}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify(augmented),
      });
      if (!r.ok) {
        const err = new Error('hosted proposal create failed');
        err.status = r.status >= 400 && r.status < 600 ? r.status : 502;
        err.code = 'INGEST_BODY_REQUIRED';
        throw err;
      }
      const json = await r.json();
      return { proposal_id: json.proposal_id || json.id || json.proposalId };
    },
    async markProposalApproved(proposalId) {
      if (!CANISTER_URL || !proposalId) return { ok: false };
      const headers = await hostedIngestCanisterHeaders(req, uid);
      try {
        const r = await fetch(`${CANISTER_URL}/api/v1/proposals/${proposalId}/approve`, {
          method: 'POST',
          headers,
          body: '{}',
        });
        return { ok: r.ok };
      } catch {
        return { ok: false };
      }
    },
  };
}

async function handleHostedAutomationIngest(req, res, { requireContract = false } = {}) {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  const payload = getBearerPayload(req);
  const actorClass = resolveActorTokenClass(payload);
  if (actorClass !== 'agent_access' && actorClass !== 'session' && actorClass !== 'legacy_session') {
    return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  }
  if (actorClass !== 'agent_access') {
    const { role } = await resolveHostedActorRole(req, await getHostedAccessContext(req));
    if (!ingestSessionWriteRole(role)) {
      return res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    }
  }
  const vaultId = String(req.headers['x-vault-id'] || 'default').trim() || 'default';
  try {
    const loaded = await loadIngestRulesForSub(uid, GATEWAY_DATA_DIR);
    const llmPrefs = await loadHostedProposalLlmPrefs().catch(() => null);
    const out = await processAutomationIngest({
      rawBody: req.body,
      idempotencyHeader: req.headers['x-ingest-idempotency-key'],
      actor: {
        sub: uid,
        vaultId,
        credentialId: payload && payload.cid != null ? String(payload.cid) : null,
        credentialName: payload && payload.agent != null ? String(payload.agent) : null,
        evaluationRequired: effectiveHostedEvaluationRequired(llmPrefs, GATEWAY_DATA_DIR),
        sessionBound: isSessionBoundActor(payload),
      },
      rules: loaded.rules,
      triggers: loadReviewTriggers(GATEWAY_DATA_DIR),
      io: makeHostedIngestIo(req, res, uid),
      requireContract,
    });
    if (out && out.billed === false) return;
    return res.status(out.status).json(out.body);
  } catch (e) {
    if (e && e.code === 'AGENT_CREDENTIAL_STORE_UNAVAILABLE') {
      return res.status(503).json({ error: e.message || 'store unavailable', code: e.code });
    }
    return sendIngestError(res, e);
  }
}

async function requireHostedSessionIngestCrud(req, res) {
  const uid = getUserId(req);
  if (!uid) {
    res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    return null;
  }
  const payload = getBearerPayload(req);
  const actorClass = resolveActorTokenClass(payload);
  if (actorClass !== 'session' && actorClass !== 'legacy_session') {
    res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
    return null;
  }
  const { role } = await resolveHostedActorRole(req, await getHostedAccessContext(req));
  if (!ingestSessionWriteRole(role)) {
    res.status(403).json({ error: 'Forbidden', code: 'FORBIDDEN' });
    return null;
  }
  return uid;
}

app.post('/api/v1/automation/ingest', async (req, res) => {
  return handleHostedAutomationIngest(req, res, { requireContract: false });
});

app.get('/api/v1/automation/ingest-rules', async (req, res) => {
  const uid = await requireHostedSessionIngestCrud(req, res);
  if (!uid) return;
  try {
    const loaded = await loadIngestRulesForSub(uid, GATEWAY_DATA_DIR);
    return res.json({ rules: loaded.rules, templates: loaded.templates });
  } catch (e) {
    return res.status(503).json({
      error: e.message || 'store unavailable',
      code: e.code || 'AGENT_CREDENTIAL_STORE_UNAVAILABLE',
    });
  }
});

app.put('/api/v1/automation/ingest-rules', async (req, res) => {
  const uid = await requireHostedSessionIngestCrud(req, res);
  if (!uid) return;
  try {
    const incoming = Array.isArray(req.body && req.body.rules) ? req.body.rules : req.body;
    const list = Array.isArray(incoming) ? incoming : [];
    if (list.length > MAX_USER_RULES) {
      return res.status(400).json({ error: 'max 32 rules', code: 'BAD_REQUEST' });
    }
    const rules = list.map((row) => normalizeRuleForSave(row, { mintMissingId: true }));
    await saveIngestRulesForSub(uid, rules, GATEWAY_DATA_DIR);
    return res.json({ rules, templates: listPackTemplates() });
  } catch (e) {
    if (e && e.status) return sendIngestError(res, e);
    return res.status(503).json({
      error: e.message || 'store unavailable',
      code: e.code || 'AGENT_CREDENTIAL_STORE_UNAVAILABLE',
    });
  }
});

app.post('/api/v1/automation/ingest-rules', async (req, res) => {
  const uid = await requireHostedSessionIngestCrud(req, res);
  if (!uid) return;
  try {
    const loaded = await loadIngestRulesForSub(uid, GATEWAY_DATA_DIR);
    if (loaded.rules.length >= MAX_USER_RULES) {
      return res.status(400).json({ error: 'max 32 rules', code: 'BAD_REQUEST' });
    }
    const rule = normalizeRuleForSave({ ...req.body, rule_id: undefined }, { mintMissingId: true });
    const rules = [...loaded.rules, rule];
    await saveIngestRulesForSub(uid, rules, GATEWAY_DATA_DIR);
    return res.status(201).json({ rule, rules, templates: listPackTemplates() });
  } catch (e) {
    if (e && e.status) return sendIngestError(res, e);
    return res.status(503).json({
      error: e.message || 'store unavailable',
      code: e.code || 'AGENT_CREDENTIAL_STORE_UNAVAILABLE',
    });
  }
});

app.post('/api/v1/automation/ingest-rules/from-template', async (req, res) => {
  const uid = await requireHostedSessionIngestCrud(req, res);
  if (!uid) return;
  try {
    const templateId = String((req.body && req.body.template_id) || '').trim();
    const templates = listPackTemplates();
    const tmpl = templates.find((t) => t.rule_id === templateId);
    if (!tmpl) return res.status(400).json({ error: 'unknown template', code: 'BAD_REQUEST' });
    const loaded = await loadIngestRulesForSub(uid, GATEWAY_DATA_DIR);
    if (loaded.rules.length >= MAX_USER_RULES) {
      return res.status(400).json({ error: 'max 32 rules', code: 'BAD_REQUEST' });
    }
    const enable = req.body && req.body.enable === true;
    const rule = normalizeRuleForSave(
      { ...tmpl, rule_id: mintRuleId(), enabled: enable === true },
      { mintMissingId: false }
    );
    const rules = [...loaded.rules, rule];
    await saveIngestRulesForSub(uid, rules, GATEWAY_DATA_DIR);
    return res.status(201).json({ rule, rules, templates });
  } catch (e) {
    if (e && e.status) return sendIngestError(res, e);
    return res.status(503).json({
      error: e.message || 'store unavailable',
      code: e.code || 'AGENT_CREDENTIAL_STORE_UNAVAILABLE',
    });
  }
});

app.delete('/api/v1/automation/ingest-rules/:rule_id', async (req, res) => {
  const uid = await requireHostedSessionIngestCrud(req, res);
  if (!uid) return;
  try {
    const loaded = await loadIngestRulesForSub(uid, GATEWAY_DATA_DIR);
    const rules = loaded.rules.filter((r) => r.rule_id !== String(req.params.rule_id || ''));
    await saveIngestRulesForSub(uid, rules, GATEWAY_DATA_DIR);
    return res.json({ rules, templates: loaded.templates });
  } catch (e) {
    return res.status(503).json({
      error: e.message || 'store unavailable',
      code: e.code || 'AGENT_CREDENTIAL_STORE_UNAVAILABLE',
    });
  }
});

app.post('/api/v1/proposals', async (req, res) => {
  const payload = getBearerPayload(req);
  if (isAgentAccessPayload(payload) && isIngestContractBody(req.body)) {
    return handleHostedAutomationIngest(req, res, { requireContract: true });
  }
  if (!(await runBillingGate(req, res, getUserId, { getNoteCount: getNoteCountForUser }))) return;
  return proxyToCanister(req, res);
});

// Health from canister if UI calls /health via same origin
app.get('/api/v1/health-canister', async (_req, res) => {
  try {
    const r = await fetch(CANISTER_URL + '/health');
    const body = await r.text();
    res.status(r.status).set('Content-Type', 'application/json').send(body);
  } catch (e) {
    res.status(502).json({ ok: false, error: e.message });
  }
});

// Keep the authenticated fallback after every specific /api/v1 route.
app.use('/api/v1', async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!(await runBillingGate(req, res, getUserId, { getNoteCount: getNoteCountForUser }))) return;
  return proxyToCanister(req, res);
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error('[gateway] unhandled error:', err?.stack || err?.message || err);
  const status =
    typeof err.status === 'number' && err.status >= 400 && err.status < 600
      ? err.status
      : typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
  res.status(status).json({
    error: err.message || 'Internal error',
    code: err.code || 'INTERNAL_ERROR',
  });
});

// When running on Netlify, the app is imported by netlify/functions/gateway.mjs and not started here.
if (!process.env.NETLIFY) {
  if (!CANISTER_URL) {
    console.error('Gateway: CANISTER_URL is required (e.g. https://<canister-id>.ic0.app)');
    process.exit(1);
  }
  if (!SESSION_SECRET) {
    console.error('Gateway: SESSION_SECRET or HUB_JWT_SECRET is required');
    process.exit(1);
  }
  if (!CANISTER_AUTH_SECRET && CANISTER_URL) {
    console.warn(
      '\x1b[33m[SECURITY] CANISTER_AUTH_SECRET is not set. ' +
      'The canister will not verify gateway identity. ' +
      'Set CANISTER_AUTH_SECRET and call admin_set_gateway_auth_secret on the canister before public launch.\x1b[0m'
    );
  }
  if (CANISTER_URL && !billingEnforced()) {
    console.warn(
      '\x1b[33m[SECURITY] BILLING_ENFORCE is not set to true. ' +
      'Billing limits (storage cap, usage gates) are not enforced. ' +
      'Set BILLING_ENFORCE=true before public launch on hosted deployment.\x1b[0m'
    );
  }
  app.listen(PORT, () => {
    console.log(`Knowtation Hub Gateway listening on http://localhost:${PORT}`);
    console.log('  Canister: ' + CANISTER_URL);
    console.log('  UI origin: ' + HUB_UI_ORIGIN);
    console.log('  Login: GET /auth/login?provider=google|github');
  });
}

export { app };
