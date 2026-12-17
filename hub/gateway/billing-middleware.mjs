/**
 * Billing gate: deduct credits + enforce storage caps before hosted operations.
 * BILLING_ENFORCE=false (default) → shadow logs only; no requests are blocked.
 * BILLING_ENFORCE=true → hard enforcement: 402 on quota/storage exceeded.
 */
import {
  billingEnforced,
  billingShadowLogEnabled,
  COST_CENTS,
  NOTE_CAP_BY_TIER,
} from './billing-constants.mjs';
import {
  tryDeduct,
  defaultUserRecord,
  effectiveProductTier,
  effectiveMonthlyConsolidationPassesIncluded,
} from './billing-logic.mjs';
import { loadBillingDb, mutateBillingDb } from './billing-store.mjs';
import { refreshUsagePeriodIfNeeded } from './billing-stripe.mjs';
import { effectiveRequestPath } from './request-path.mjs';

function operationFromRequest(method, req) {
  const path = effectiveRequestPath(req);
  if (method === 'POST' && path.endsWith('/search')) return 'search';
  if (method === 'POST' && path.endsWith('/index')) return 'index';
  if (method === 'POST' && /\/memory\/consolidate\/?$/.test(path)) return 'consolidation';
  if (method === 'POST' && /\/api\/v1\/notes\/?$/.test(path)) return 'note_write';
  if (method === 'POST' && /\/api\/v1\/notes\/copy\/?$/.test(path)) return 'note_write';
  if (method === 'POST' && /\/api\/v1\/notes\/delete-by-prefix\/?$/.test(path)) return 'note_write';
  if (method === 'POST' && /\/api\/v1\/notes\/delete-by-project\/?$/.test(path)) return 'note_write';
  if (method === 'POST' && /\/api\/v1\/notes\/rename-project\/?$/.test(path)) return 'note_write';
  if (method === 'PUT' && /\/api\/v1\/notes\//.test(path)) return 'note_write';
  if (
    method === 'DELETE' &&
    /^\/api\/v1\/notes\/.+/.test(path) &&
    path !== '/api/v1/notes/facets'
  ) {
    return 'note_write';
  }
  if (method === 'POST' && /\/api\/v1\/proposals\/?$/.test(path)) return 'proposal_write';
  return null;
}

/**
 * POST /api/v1/notes or POST /api/v1/notes/copy — storage cap uses target vault; getNoteCount reads to_vault_id from body for copy.
 */
function isNoteCreate(method, req) {
  const path = (effectiveRequestPath(req) || '/').replace(/\/+$/, '') || '/';
  if (method !== 'POST') return false;
  return path === '/api/v1/notes' || path === '/api/v1/notes/copy';
}

/**
 * Check note count against tier cap.
 * Returns { ok: true } if under cap, or { ok: false, code: 'STORAGE_QUOTA_EXCEEDED', cap, tier } if over.
 *
 * @param {object} u - Billing user record
 * @param {number} currentNoteCount - Current number of notes for this user
 * @returns {{ ok: boolean, code?: string, cap?: number, tier?: string }}
 */
function checkNoteStorageCap(u, currentNoteCount) {
  const tier = effectiveProductTier(u);
  const cap = NOTE_CAP_BY_TIER[tier] ?? null;
  if (cap === null) return { ok: true };
  if (currentNoteCount >= cap) {
    return { ok: false, code: 'STORAGE_QUOTA_EXCEEDED', cap, tier };
  }
  return { ok: true };
}

/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {(req: import('express').Request) => string|null} getUserId
 * @param {{ getNoteCount?: (userId: string, req: import('express').Request) => Promise<number> }} [opts]
 * @returns {Promise<boolean>} true if request may proceed
 */
export async function runBillingGate(req, res, getUserId, opts = {}) {
  const op = typeof opts.operation === 'string' && opts.operation ? opts.operation : operationFromRequest(req.method, req);
  if (!op) return true;

  const uid = getUserId(req);
  const cost = COST_CENTS[op];

  if (billingShadowLogEnabled() && uid && cost != null && cost > 0) {
    console.log(
      JSON.stringify({
        type: 'knowtation_billing_shadow',
        ts: new Date().toISOString(),
        user_id: uid,
        operation: op,
        cost_cents: cost,
        path: effectiveRequestPath(req),
        billing_enforced: billingEnforced(),
      })
    );
  }

  // Storage cap check — note CREATE, or ingest opts.operation === 'note_write' (D24).
  if ((isNoteCreate(req.method, req) || opts.operation === 'note_write') && uid) {
    if (billingEnforced() && typeof opts.getNoteCount === 'function') {
      try {
        await refreshUsagePeriodIfNeeded(uid);
        const db = await loadBillingDb();
        const u = db.users[uid] || defaultUserRecord(uid);

        const noteCount = await opts.getNoteCount(uid, req);
        const storageCheck = checkNoteStorageCap(u, noteCount);

        if (!storageCheck.ok) {
          res.status(402).json({
            error: `Note storage quota exceeded for tier '${storageCheck.tier}' (cap: ${storageCheck.cap} notes).`,
            code: 'STORAGE_QUOTA_EXCEEDED',
            note_cap: storageCheck.cap,
            tier: storageCheck.tier,
          });
          return false;
        }
      } catch (e) {
        // Never block a request due to a storage-check failure — fail open.
        console.error('[billing] storage cap check failed (non-fatal):', e?.message || String(e));
      }
    } else if (billingShadowLogEnabled() && uid) {
      // Shadow log: record that a note create happened (count enforcement deferred).
      console.log(
        JSON.stringify({
          type: 'knowtation_billing_shadow',
          ts: new Date().toISOString(),
          user_id: uid,
          operation: 'note_create_storage_cap_check',
          note_count_fetcher_available: typeof opts.getNoteCount === 'function',
          billing_enforced: billingEnforced(),
        })
      );
    }
  }

  // Always track usage when the user is authenticated, regardless of enforcement mode.
  // Enforcement (blocking) only fires when BILLING_ENFORCE=true.
  if (uid && cost != null && cost > 0) {
    try {
      await refreshUsagePeriodIfNeeded(uid);
      let rejection;
      await mutateBillingDb((db) => {
        rejection = null; // A conditional write retry evaluates the fresh store.
        const user = db.users[uid] ??= defaultUserRecord(uid);
        const passesUsed = user.monthly_consolidation_jobs_used || 0;
        const passCap = effectiveMonthlyConsolidationPassesIncluded(user);
        const needsPack = op === 'consolidation' && passCap !== null && passesUsed >= passCap;
        if (billingEnforced()) {
          if (op === 'consolidation' && passCap === 0) {
            rejection = {
              error: 'Hosted memory consolidation is not available on the free tier. Upgrade to a paid plan.',
              code: 'CONSOLIDATION_NOT_AVAILABLE', tier: effectiveProductTier(user),
            };
            return;
          }
          if (needsPack && !(user.pack_consolidation_passes_balance > 0)) {
            rejection = {
              error: 'Monthly consolidation passes exhausted. Purchase a token pack to add more.',
              code: 'CONSOLIDATION_QUOTA_EXHAUSTED', tier: effectiveProductTier(user),
              monthly_cap: passCap, pack_passes_remaining: 0,
            };
            return;
          }
          const result = tryDeduct(user, cost);
          if (!result.ok) {
            rejection = { error: 'Billing quota exceeded for this operation', code: result.code };
            return;
          }
          if (needsPack) user.pack_consolidation_passes_balance--;
        }
        // Index jobs and tokens are counted together after a successful bridge index.
        if (op === 'search') user.monthly_searches_used++;
        if (op === 'consolidation') {
          user.monthly_consolidation_jobs_used = passesUsed + 1;
          user.consolidation_last_pass_at = new Date().toISOString();
        }
      });
      if (rejection) {
        res.status(402).json(rejection);
        return false;
      }
    } catch (e) {
      // Never block a request due to a billing tracking failure — fail open.
      console.error('[billing] usage tracking failed (non-fatal):', e?.message || String(e));
    }
  }

  return true;
}

/**
 * Express middleware factory for the catch-all /api/v1 canister proxy.
 *
 * @param {(req: import('express').Request) => string|null} getUserId
 * @param {{ getNoteCount?: (userId: string, req: import('express').Request) => Promise<number> }} [opts]
 */
export function billingGatewayMiddleware(getUserId, opts = {}) {
  return async (req, res, next) => {
    const ok = await runBillingGate(req, res, getUserId, opts);
    if (ok) next();
  };
}
