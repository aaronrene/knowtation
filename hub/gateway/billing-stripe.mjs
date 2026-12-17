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

function clearEndedSubscription(db, customerId, subscriptionId) {
  if (!customerId || !subscriptionId) return;
  const uid = findUserIdByCustomerId(db, customerId);
  const user = db.users[uid];
  // An older subscription can end after checkout has already bound its replacement.
  if (!uid || user?.stripe_subscription_id !== subscriptionId) return;
  if (sharedBinding(db.users, uid, customerId, subscriptionId)) {
    throw new Error('Canceled subscription ownership needs reconciliation');
  }
  user.tier = 'beta';
  user.stripe_subscription_id = null;
  user.monthly_included_cents = 0;
}

/**
 * Build a synchronous db mutator for a subscription object.
 * Returns (db: BillingDb) => void — called inside a single mutateBillingDb.
 */
function buildSubscriptionMutator(sub, explicitUserId) {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
  const priceId = stripeId(sub.items?.data?.[0]?.price);
  const tier = tierFromEnvPriceId(priceId);

  return (db) => {
    if (!customerId || !sub.id) return;
    const uid = explicitUserId || findUserIdByCustomerId(db, customerId);
    if (!uid) return;
    const u = db.users[uid] || defaultUserRecord(uid);
    const bound = u.stripe_subscription_id === sub.id && u.stripe_customer_id === customerId;
    const ended = ['canceled', 'unpaid', 'incomplete_expired'].includes(sub.status);
    // The Stripe account also serves other products. Only a known price can
    // establish a Hub subscription. An old bound subscription can still end.
    if (!tier && !bound) return;
    if (sharedBinding(db.users, uid, customerId, sub.id) ||
        (sub.metadata?.user_id && sub.metadata.user_id !== uid)) {
      throw new Error('Stripe subscription ownership needs reconciliation');
    }
    if (ended) {
      clearEndedSubscription(db, customerId, sub.id);
      return;
    }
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
      applySubscriptionPeriod(u, subscriptionPeriod(sub));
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
    const sub = await stripe.subscriptions.retrieve(subId, { expand: ['items.data.price'] });
    if (tierFromEnvPriceId(stripeId(sub.items?.data?.[0]?.price)) &&
        ((session.client_reference_id && (uidMeta || sub.metadata?.user_id) &&
          session.client_reference_id !== (uidMeta || sub.metadata.user_id)) ||
         (session.customer && stripeId(session.customer) !== stripeId(sub.customer)))) {
      throw new Error('Stripe Checkout details disagree with the subscription');
    }
    return buildSubscriptionMutator(sub, uidMeta);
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
  const period = await readBoundPeriod(stripe, uid, customerId, subscriptionId);
  if (!period) return null;
  return (db) => {
    const user = db.users[uid];
    if (sharedBinding(db.users, uid, customerId, subscriptionId)) {
      throw new Error('Invoice ownership needs reconciliation');
    }
    if (user?.stripe_customer_id === customerId && user.stripe_subscription_id === subscriptionId) {
      applySubscriptionPeriod(user, period);
    }
  };
}

async function readBoundPeriod(stripe, userId, customer, subscription) {
  const sub = await stripe.subscriptions.retrieve(subscription, {}, { timeout: 4500, maxNetworkRetries: 0 });
  if (sub.id !== subscription || stripeId(sub.customer) !== customer ||
      (sub.metadata?.user_id != null && sub.metadata.user_id !== userId)) {
    throw new Error('Stripe subscription does not match this billing account');
  }
  if (sub.status !== 'active' && sub.status !== 'trialing') return null;
  if (!tierFromEnvPriceId(stripeId(sub.items?.data?.[0]?.price))) {
    throw new Error('Bound subscription price needs reconciliation');
  }
  return subscriptionPeriod(sub);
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
  return billingBindingIn((await loadBillingDb()).users, userId);
}

export function paidPeriodNeedsRefresh(user) {
  if (!user?.stripe_subscription_id || !['plus', 'starter', 'growth', 'pro', 'team'].includes(user.tier)) return false;
  const end = Date.parse(user.period_end);
  return !Number.isFinite(end) || end <= Date.now();
}

export async function refreshPaidPeriodIfNeeded(userId, users) {
  const stored = users[userId];
  if (!paidPeriodNeedsRefresh(stored)) return;
  let period;
  try {
    const binding = billingBindingIn(users, userId);
    const stripe = await getStripe();
    if (!stripe) return;
    period = await readBoundPeriod(stripe, userId, binding.customer, binding.subscription);
  } catch {
    // Keep the last stored plan and dates. The next summary request can retry.
    return;
  }
  const now = Date.now();
  if (!period || period.start * 1000 > now || period.end * 1000 <= now) return;
  await mutateBillingDb(db => {
    const current = db.users[userId];
    if (!current || current.tier !== stored.tier || current.period_end !== stored.period_end ||
        current.period_start !== stored.period_start) return;
    if (current.stripe_customer_id !== stored.stripe_customer_id ||
        current.stripe_subscription_id !== stored.stripe_subscription_id ||
        sharedBinding(db.users, userId, current.stripe_customer_id, current.stripe_subscription_id)) return;
    applySubscriptionPeriod(current, period);
  });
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
          const sub = await stripe.subscriptions.retrieve(subId, { expand: ['items.data.price'] });
          mutate = buildSubscriptionMutator(sub, null);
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
