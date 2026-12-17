/**
 * Stripe webhook handler + optional session helpers.
 * Stripe SDK (~220 KB) is lazy-loaded on first webhook call to reduce Lambda cold-start time.
 */
import {
  MONTHLY_INCLUDED_CENTS_BY_TIER,
  tierFromEnvPriceId,
  addonCentsFromPackPriceId,
  addonTokensFromPackPriceId,
  addonConsolidationsFromPackPriceId,
} from './billing-constants.mjs';
import { defaultUserRecord } from './billing-logic.mjs';
import {
  loadBillingDb,
  resetMonthlyTokensIfNeeded,
  mutateBillingDb,
  eventAlreadyProcessed,
  markEventProcessed,
  findUserIdByCustomerId,
} from './billing-store.mjs';

let stripeSingleton = null;

export async function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (!stripeSingleton) {
    const { default: Stripe } = await import('stripe');
    stripeSingleton = new Stripe(key);
  }
  return stripeSingleton;
}

function stripeId(value) {
  return typeof value === 'string' ? value : value?.id;
}

// Hub checkout creates one recurring item. Basil moved the period to that
// item. Existing Stripe integrations can still retrieve the Acacia shape.
function subscriptionPeriod(subscription) {
  const item = subscription.items?.data?.[0];
  const start = item?.current_period_start ?? subscription.current_period_start;
  const end = item?.current_period_end ?? subscription.current_period_end;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start) {
    throw new Error('Stripe subscription has no valid billing period');
  }
  return { start, end };
}

const terminalSubscriptionStatuses = new Set(['canceled', 'unpaid', 'incomplete_expired']);
const statusFreshnessMs = 5 * 60 * 1000;

function scheduledEnd(sub, period) {
  const seconds = sub.cancel_at ?? (sub.cancel_at_period_end ? period.end : null);
  if (seconds === null) return null;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new Error('Invalid Stripe cancellation date');
  return new Date(seconds * 1000).toISOString();
}

function applySubscriptionPeriod(user, { start, end }) {
  const previousEnd = Date.parse(user.period_end);
  if (Number.isFinite(previousEnd) && end * 1000 <= Date.parse(user.period_start)) return;
  if (start * 1000 >= previousEnd) {
    // Whichever event first advances this account into a new month resets
    // its usage. Other events for the same month preserve usage since then.
    user.monthly_indexing_tokens_used = 0;
    user.monthly_used_cents = 0;
    user.monthly_searches_used = 0;
    user.monthly_index_jobs_used = 0;
    user.monthly_consolidation_jobs_used = 0;
  }
  user.period_start = new Date(start * 1000).toISOString();
  user.period_end = new Date(end * 1000).toISOString();
}

function clearEndedSubscription(db, customerId, subscriptionId, status = 'canceled') {
  if (!customerId || !subscriptionId) return;
  const uid = findUserIdByCustomerId(db, customerId);
  const user = db.users[uid];
  // An older subscription can end after checkout has already bound its replacement.
  if (!uid || user?.stripe_subscription_id !== subscriptionId) return;
  if (sharedBinding(db.users, uid, customerId, subscriptionId)) {
    throw new Error('Canceled subscription ownership needs reconciliation');
  }
  user.tier = 'free';
  user.stripe_subscription_id = null;
  user.monthly_included_cents = MONTHLY_INCLUDED_CENTS_BY_TIER.free;
  user.scheduled_end_at = null;
  user.stripe_status_checked_at = null;
  if (status !== 'unpaid') user.last_ended_subscription_id = subscriptionId;
}

/**
 * Build a synchronous db mutator for a subscription object.
 * Returns (db: BillingDb) => void — called inside a single mutateBillingDb.
 */
function buildSubscriptionMutator(sub, explicitUserId, checkedAt) {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
  const priceId = stripeId(sub.items?.data?.[0]?.price);
  const tier = tierFromEnvPriceId(priceId);

  return (db) => {
    if (!customerId || !sub.id) return;
    const uid = explicitUserId || findUserIdByCustomerId(db, customerId);
    if (!uid) return;
    const u = db.users[uid] || defaultUserRecord(uid);
    const bound = u.stripe_subscription_id === sub.id && u.stripe_customer_id === customerId;
    const ended = terminalSubscriptionStatuses.has(sub.status);
    // The Stripe account also serves other products. Only a known price can
    // establish a Hub subscription. An old bound subscription can still end.
    if (!tier && !bound) return;
    if (sharedBinding(db.users, uid, customerId, sub.id) ||
        (sub.metadata?.user_id && sub.metadata.user_id !== uid)) {
      throw new Error('Stripe subscription ownership needs reconciliation');
    }
    if (bound && u.stripe_status_checked_at > checkedAt && sub.status !== 'canceled') return;
    if (ended) {
      clearEndedSubscription(db, customerId, sub.id, sub.status);
      return;
    }
    if (u.last_ended_subscription_id === sub.id) return;
    if (!tier) throw new Error('Bound subscription price needs reconciliation');
    if (u.stripe_subscription_id && u.stripe_subscription_id !== sub.id) {
      if (!explicitUserId) return;
      throw new Error('Another subscription is already bound to this account');
    }
    if (u.stripe_customer_id && u.stripe_customer_id !== customerId) {
      throw new Error('Stripe customer does not match the stored billing account');
    }
    db.users[uid] = u;
    u.stripe_customer_id = customerId;
    u.stripe_subscription_id = sub.id;
    if (sub.status === 'active' || sub.status === 'trialing') {
      u.tier = tier;
      u.monthly_included_cents = MONTHLY_INCLUDED_CENTS_BY_TIER[tier];
      const period = subscriptionPeriod(sub);
      applySubscriptionPeriod(u, period);
      u.scheduled_end_at = scheduledEnd(sub, period);
      u.stripe_status_checked_at = checkedAt;
    } else {
      u.stripe_status_checked_at = null;
    }
  };
}

/**
 * Prepare all async work for a checkout.session.completed event and return a
 * synchronous db mutator.  Returns null if the event requires no db change.
 */
async function prepareCheckoutMutator(stripe, session) {
  const uidMeta = session.metadata?.user_id?.trim() || null;

  if (session.mode === 'subscription') {
    const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
    if (!subId) return null;
    const checkedAt = Date.now();
    const sub = await stripe.subscriptions.retrieve(subId, { expand: ['items.data.price'] });
    if (tierFromEnvPriceId(stripeId(sub.items?.data?.[0]?.price)) &&
        ((session.client_reference_id && (uidMeta || sub.metadata?.user_id) &&
          session.client_reference_id !== (uidMeta || sub.metadata.user_id)) ||
         (session.customer && stripeId(session.customer) !== stripeId(sub.customer)))) {
      throw new Error('Stripe Checkout details disagree with the subscription');
    }
    return buildSubscriptionMutator(sub, uidMeta, checkedAt);
  }

  if (session.mode === 'payment') {
    let creditsCents = parseInt(session.metadata?.credits_cents || '0', 10);
    let packTokens = parseInt(session.metadata?.indexing_tokens || '0', 10);
    let packConsolidations = parseInt(session.metadata?.consolidation_passes || '0', 10);

    // Primary source: price_id stored in checkout session metadata at creation time.
    let resolvedPriceId = session.metadata?.price_id?.trim() || null;

    // Fallback: fetch line items for sessions created before the metadata field was added.
    if (!resolvedPriceId && stripe) {
      try {
        const lineItems = await stripe.checkout.sessions.listLineItems(session.id, {
          expand: ['data.price'],
          limit: 1,
        });
        resolvedPriceId = lineItems.data?.[0]?.price?.id ?? null;
      } catch (e) {
        console.error('[billing] Stripe checkout line item lookup failed');
      }
    }

    if (!creditsCents && resolvedPriceId) {
      const mapped = addonCentsFromPackPriceId(resolvedPriceId);
      if (mapped) creditsCents = mapped;
    }
    if (!packTokens && resolvedPriceId) {
      const mapped = addonTokensFromPackPriceId(resolvedPriceId);
      if (mapped) packTokens = mapped;
    }
    if (!packConsolidations && resolvedPriceId) {
      const mapped = addonConsolidationsFromPackPriceId(resolvedPriceId);
      if (mapped) packConsolidations = mapped;
    }

    if (!creditsCents && !packTokens) {
      console.error('[billing] pack payment: could not resolve credits/tokens for session', session.id, 'price_id:', resolvedPriceId);
      return null;
    }

    const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
    return (db) => {
      let uid = uidMeta || findUserIdByCustomerId(db, customerId);
      if (!uid) return;
      const u = db.users[uid] || defaultUserRecord(uid);
      db.users[uid] = u;
      // Legacy pack checkouts could create a second customer. Credit the
      // signed-in purchaser while preserving the original billing binding.
      if (customerId && !u.stripe_customer_id && !u.stripe_subscription_id
          && !findUserIdByCustomerId(db, customerId)) {
        u.stripe_customer_id = customerId;
      }
      if (creditsCents > 0) u.addon_cents = (Number(u.addon_cents) || 0) + creditsCents;
      if (packTokens > 0) {
        u.pack_indexing_tokens_balance =
          (Math.max(0, Math.floor(Number(u.pack_indexing_tokens_balance) || 0))) + packTokens;
      }
      if (packConsolidations > 0) {
        u.pack_consolidation_passes_balance =
          (Math.max(0, Math.floor(Number(u.pack_consolidation_passes_balance) || 0))) + packConsolidations;
      }
    };
  }

  return null;
}

/**
 * Refresh the bound subscription from Stripe. An invoice may be paid late or
 * have unrelated line items, so its first line cannot establish the current month.
 */
async function prepareInvoicePaidMutator(stripe, invoice, snapshot) {
  const subscriptionId = stripeId(invoice.parent?.type === 'subscription_details'
    ? invoice.parent.subscription_details?.subscription : invoice.subscription);
  const customerId = stripeId(invoice.customer);
  const uid = findUserIdByCustomerId(snapshot, customerId);
  if (!subscriptionId || !uid || snapshot.users[uid].stripe_subscription_id !== subscriptionId) return null;
  if (sharedBinding(snapshot.users, uid, customerId, subscriptionId)) {
    throw new Error('Invoice ownership needs reconciliation');
  }
  const checkedAt = Date.now();
  const sub = await readBoundSubscription(stripe, uid, customerId, subscriptionId);
  const apply = buildSubscriptionMutator(sub, uid, checkedAt);
  return (db) => {
    const user = db.users[uid];
    if (user?.stripe_customer_id === customerId && user.stripe_subscription_id === subscriptionId) apply(db);
  };
}

async function readBoundSubscription(stripe, userId, customer, subscription) {
  const sub = await stripe.subscriptions.retrieve(subscription, {}, { timeout: 4500, maxNetworkRetries: 0 });
  if (sub.id !== subscription || stripeId(sub.customer) !== customer ||
      (sub.metadata?.user_id != null && sub.metadata.user_id !== userId)) {
    throw new Error('Stripe subscription does not match this billing account');
  }
  return sub;
}

function sharedBinding(users, userId, customer, subscription) {
  return Object.entries(users).some(([otherId, other]) => otherId !== userId &&
    ((customer && other.stripe_customer_id === customer) ||
     (subscription && other.stripe_subscription_id === subscription)));
}

function billingBindingIn(users, userId) {
  const user = users[userId];
  const customer = user?.stripe_customer_id || null;
  const subscription = user?.stripe_subscription_id || null;
  if ((subscription && !customer) || sharedBinding(users, userId, customer, subscription)) {
    throw Object.assign(new Error('Your billing account needs review before checkout or billing changes.'), {
      code: 'BILLING_BINDING_CONFLICT',
    });
  }
  return { customer, subscription };
}

async function billingBindingFor(userId) {
  const snapshot = await loadBillingDb();
  if (Date.parse(snapshot.users[userId]?.scheduled_end_at) <= Date.now()) {
    await refreshPaidPeriodIfNeeded(userId, snapshot.users);
    return billingBindingIn((await loadBillingDb()).users, userId);
  }
  return billingBindingIn(snapshot.users, userId);
}

export async function refreshUsagePeriodIfNeeded(userId) {
  const snapshot = await loadBillingDb();
  if (snapshot.users[userId]?.stripe_subscription_id) {
    // A missed deletion must also be repaired when a customer uses the product.
    if (Date.parse(snapshot.users[userId].scheduled_end_at) <= Date.now()) {
      await refreshPaidPeriodIfNeeded(userId, snapshot.users);
    }
    return;
  }
  await resetMonthlyTokensIfNeeded(userId, snapshot);
}

export function paidPeriodNeedsRefresh(user) {
  if (!user?.stripe_subscription_id || !['plus', 'starter', 'growth', 'pro', 'team'].includes(user.tier)) return false;
  const end = Date.parse(user.period_end);
  return !Number.isFinite(end) || end <= Date.now() || Date.parse(user.scheduled_end_at) <= Date.now() ||
    !user.stripe_status_checked_at || Date.now() - user.stripe_status_checked_at >= statusFreshnessMs;
}

export async function refreshPaidPeriodIfNeeded(userId, users, force = false) {
  const stored = users[userId];
  if (!stored?.stripe_subscription_id || (!force && !paidPeriodNeedsRefresh(stored))) return true;
  const checkedAt = Date.now();
  let apply;
  let ended;
  try {
    const binding = billingBindingIn(users, userId);
    const stripe = await getStripe();
    if (!stripe) return false;
    const sub = await readBoundSubscription(stripe, userId, binding.customer, binding.subscription);
    ended = terminalSubscriptionStatuses.has(sub.status);
    if (!ended) {
      if (sub.status !== 'active' && sub.status !== 'trialing') return false;
      if (!tierFromEnvPriceId(stripeId(sub.items?.data?.[0]?.price))) return false;
      const period = subscriptionPeriod(sub);
      scheduledEnd(sub, period);
      if (period.start * 1000 > checkedAt || period.end * 1000 <= checkedAt) return false;
    }
    apply = buildSubscriptionMutator(sub, userId, checkedAt);
  } catch {
    // Preserve the last plan and dates; let the next summary retry.
    return false;
  }
  await mutateBillingDb(db => {
    const current = db.users[userId];
    if (!current || current.tier !== stored.tier || current.period_end !== stored.period_end ||
        current.period_start !== stored.period_start || current.scheduled_end_at !== stored.scheduled_end_at ||
        current.stripe_status_checked_at !== stored.stripe_status_checked_at) return;
    if (current.stripe_customer_id !== stored.stripe_customer_id ||
        current.stripe_subscription_id !== stored.stripe_subscription_id ||
        sharedBinding(db.users, userId, current.stripe_customer_id, current.stripe_subscription_id)) return;
    apply(db);
  });
  if (ended) await resetMonthlyTokensIfNeeded(userId);
  return true;
}

/**
 * Create a Stripe Checkout Session for a subscription or one-time pack purchase.
 *
 * @param {{ priceId: string, userId: string, successUrl: string, cancelUrl: string, mode: 'subscription'|'payment', customerEmail?: string|null, accountEmail?: string|null }} opts
 * @returns {Promise<{ url: string }>}
 */
export async function createCheckoutSession({ priceId, userId, successUrl, cancelUrl, mode, customerEmail, accountEmail }) {
  const stripe = await getStripe();
  if (!stripe) throw Object.assign(new Error('Stripe is not configured (STRIPE_SECRET_KEY missing)'), { code: 'NOT_CONFIGURED' });

  const { customer, subscription } = await billingBindingFor(userId);
  if (mode === 'subscription' && subscription) {
    const portal = await stripe.billingPortal.sessions.create({ customer, return_url: cancelUrl });
    return { url: portal.url };
  }

  const sessionParams = {
    mode,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: successUrl,
    cancel_url: cancelUrl,
    client_reference_id: userId,
    custom_text: { submit: { message: 'This purchase applies to Knowtation account ' + (accountEmail || userId) + '.' } },
    // Include price_id so the webhook handler can resolve tokens without a line-item expand.
    metadata: { user_id: userId, price_id: priceId },
  };

  if (customer) {
    sessionParams.customer = customer;
  } else if (customerEmail || accountEmail) {
    sessionParams.customer_email = customerEmail || accountEmail;
  }

  if (mode === 'subscription') {
    sessionParams.subscription_data = { metadata: { user_id: userId } };
  }

  const session = await stripe.checkout.sessions.create(sessionParams);
  return { url: session.url };
}

/**
 * Look up or create a Stripe Customer for a user, then create a Billing Portal session.
 *
 * @param {{ userId: string, returnUrl: string }} opts
 * @returns {Promise<{ url: string }>}
 */
export async function createPortalSession({ userId, returnUrl }) {
  const stripe = await getStripe();
  if (!stripe) throw Object.assign(new Error('Stripe is not configured (STRIPE_SECRET_KEY missing)'), { code: 'NOT_CONFIGURED' });

  let { customer: customerId } = await billingBindingFor(userId);

  if (!customerId) {
    const customer = await stripe.customers.create({
      metadata: { user_id: userId },
    });
    customerId = customer.id;
    await mutateBillingDb((dbMut) => {
      if (!dbMut.users[userId]) dbMut.users[userId] = defaultUserRecord(userId);
      dbMut.users[userId].stripe_customer_id = customerId;
    });
  }

  const portalSession = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: returnUrl,
  });

  return { url: portalSession.url };
}

/**
 * Express handler: req.body must be raw Buffer (express.raw).
 */
export async function stripeWebhookHandler(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const stripe = await getStripe();
  if (!secret || !stripe) {
    return res.status(503).json({ error: 'Stripe webhook not configured', code: 'NOT_CONFIGURED' });
  }

  const sig = req.headers['stripe-signature'];
  if (!sig) {
    return res.status(400).json({ error: 'Missing stripe-signature', code: 'BAD_REQUEST' });
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, secret);
  } catch (err) {
    return res.status(400).json({ error: 'Invalid webhook signature', code: 'BAD_REQUEST' });
  }

  try {
    const dbPre = await loadBillingDb();
    if (eventAlreadyProcessed(dbPre, event.id)) {
      return res.json({ received: true, duplicate: true });
    }

    // --- Phase 1: async preparation (Stripe API calls, token resolution) ---
    // All Stripe network calls happen here, BEFORE any blob writes.
    let mutate = null;
    switch (event.type) {
      case 'checkout.session.completed':
        mutate = await prepareCheckoutMutator(stripe, event.data.object);
        break;
      case 'invoice.paid':
        mutate = await prepareInvoicePaidMutator(stripe, event.data.object, dbPre);
        break;
      case 'customer.subscription.updated': {
        const subId = event.data.object?.id;
        if (subId) {
          const checkedAt = Date.now();
          const sub = await stripe.subscriptions.retrieve(subId, { expand: ['items.data.price'] });
          mutate = buildSubscriptionMutator(sub, null, checkedAt);
        }
        break;
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
        mutate = (db) => clearEndedSubscription(db, customerId, sub.id);
        break;
      }
      default:
        break;
    }

    // --- Phase 2: single atomic read-modify-write ---
    // Applying the event mutation AND marking it processed in ONE mutateBillingDb call
    // prevents a second load from reading stale data and overwriting the first write.
    await mutateBillingDb((db) => {
      if (eventAlreadyProcessed(db, event.id)) return;
      if (mutate) mutate(db);
      markEventProcessed(db, event.id);
    });

    return res.json({ received: true });
  } catch (e) {
    console.error('[billing] webhook processing failed');
    return res.status(500).json({ error: 'Webhook processing failed', code: 'SERVER_ERROR' });
  }
}
