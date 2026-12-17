/**
 * GET /api/v1/billing/summary
 */
import {
  billingEnforced,
  COST_BREAKDOWN,
  INDEXING_TOKENS_POLICY,
  NOTE_CAP_BY_TIER,
} from './billing-constants.mjs';
import {
  defaultUserRecord,
  effectiveProductTier,
  effectiveMonthlyIncludedCents,
  effectiveMonthlyIndexingTokensIncluded,
  effectiveMonthlySearchesIncluded,
  effectiveMonthlyIndexJobsIncluded,
  effectiveMonthlyConsolidationPassesIncluded,
  inferPackConsolidationPassesFromIndexingTokenBalance,
  normalizeBillingUser,
} from './billing-logic.mjs';
import { loadBillingDb, resetMonthlyTokensIfNeeded, mutateBillingDb } from './billing-store.mjs';
import { paidPeriodNeedsRefresh, refreshPaidPeriodIfNeeded } from './billing-stripe.mjs';

export async function handleBillingSummary(req, res, getUserId, getBillingEmail, canManageInternalPro) {
  const uid = getUserId(req);
  if (!uid) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });

  const snapshot = await loadBillingDb();
  let statusReadOk = true;
  if (snapshot.users[uid]?.stripe_subscription_id) {
    statusReadOk = await refreshPaidPeriodIfNeeded(uid, snapshot.users, req.query?.refresh === '1');
  } else {
    await resetMonthlyTokensIfNeeded(uid, snapshot);
  }

  // One-time backfill: purchases before pack consolidation passes were stored in the ledger
  // left pack_indexing_tokens_balance > 0 with pack_consolidation_passes_balance === 0.
  await mutateBillingDb((dbMut) => {
    const user = dbMut.users[uid] || defaultUserRecord(uid);
    normalizeBillingUser(user);
    dbMut.users[uid] = user;
    if (user.pack_consolidation_legacy_inferred === true) return;
    const packTok = Math.max(0, Math.floor(Number(user.pack_indexing_tokens_balance) || 0));
    const packPass = Math.max(0, Math.floor(Number(user.pack_consolidation_passes_balance) || 0));
    if (packPass > 0 || packTok <= 0) return;
    const inferred = inferPackConsolidationPassesFromIndexingTokenBalance(packTok);
    if (inferred > 0) {
      user.pack_consolidation_passes_balance = inferred;
      user.pack_consolidation_legacy_inferred = true;
    }
  });

  const db = await loadBillingDb();
  const u = normalizeBillingUser(db.users[uid] || defaultUserRecord(uid));

  const tier = effectiveProductTier(u);
  const noteCapRaw = NOTE_CAP_BY_TIER[tier];
  const noteCap = noteCapRaw === undefined ? null : noteCapRaw;

  return res.json({
    account_id: uid,
    billing_tier: u.tier || 'beta',
    internal_pro: u.internal_pro === true,
    can_manage_internal_pro: canManageInternalPro?.(req, uid) === true,
    account_email: getBillingEmail?.(req, uid) ?? null,
    tier,
    period_start: u.period_start,
    period_end: u.period_end,
    scheduled_end_at: u.stripe_subscription_id ? u.scheduled_end_at ?? null : null,
    renewal_unverified: Boolean(u.stripe_subscription_id) && (!statusReadOk || paidPeriodNeedsRefresh(u)),
    monthly_included_cents: u.monthly_included_cents,
    monthly_included_effective_cents: effectiveMonthlyIncludedCents(u),
    monthly_used_cents: u.monthly_used_cents,
    addon_cents: u.addon_cents,
    billing_enforced: billingEnforced(),
    stripe_configured: Boolean(process.env.STRIPE_SECRET_KEY),
    has_active_subscription: Boolean(u.stripe_subscription_id),
    credit_policy:
      '1 credit = $1 of platform metered usage. Credits are prepaid balance for Knowtation hosted only; not tradable, not a security.',
    monthly_indexing_tokens_included: effectiveMonthlyIndexingTokensIncluded(u),
    monthly_indexing_tokens_used: Math.max(0, Math.floor(Number(u.monthly_indexing_tokens_used) || 0)),
    pack_indexing_tokens_balance: Math.max(0, Math.floor(Number(u.pack_indexing_tokens_balance) || 0)),
    pack_consolidation_passes_balance: Math.max(0, Math.floor(Number(u.pack_consolidation_passes_balance) || 0)),
    monthly_searches_used: Math.max(0, Math.floor(Number(u.monthly_searches_used) || 0)),
    monthly_searches_included: effectiveMonthlySearchesIncluded(u),
    monthly_index_jobs_used: Math.max(0, Math.floor(Number(u.monthly_index_jobs_used) || 0)),
    monthly_index_jobs_included: effectiveMonthlyIndexJobsIncluded(u),
    monthly_consolidation_jobs_used: Math.max(0, Math.floor(Number(u.monthly_consolidation_jobs_used) || 0)),
    monthly_consolidation_jobs_included: effectiveMonthlyConsolidationPassesIncluded(u),
    consolidation_last_pass_at: u.consolidation_last_pass_at ?? null,
    note_cap: noteCap,
    indexing_tokens_policy: INDEXING_TOKENS_POLICY,
    cost_breakdown: COST_BREAKDOWN,
    usage_chart_status:
      'planned: time-series usage + chart in Hub (not required for launch); shadow logs via BILLING_SHADOW_LOG for research.',
  });
}
