/**
 * Persistent billing DB: local file data/hosted_billing.json or Netlify Blob (gateway-billing).
 */
import { normalizeBillingUser } from './billing-logic.mjs';
import fs from 'fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'path';
import { fileURLToPath } from 'url';

let projectRoot;
try {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  projectRoot = path.resolve(__dirname, '..', '..');
} catch (_) {
  projectRoot = process.cwd();
}

const BLOB_KEY = 'billing-db-v1';
const MAX_EVENTS = 8000;

/**
 * Resolve the local billing DB path at call time so tests can isolate via
 * KNOWTATION_BILLING_DB_PATH or KNOWTATION_GATEWAY_DATA_DIR without sharing
 * (or hanging on) a corrupt repo-local data/hosted_billing.json.
 * @returns {string}
 */
function billingFilePath() {
  if (process.env.KNOWTATION_BILLING_DB_PATH) {
    return path.resolve(process.env.KNOWTATION_BILLING_DB_PATH);
  }
  const dataDir = process.env.KNOWTATION_GATEWAY_DATA_DIR || path.join(projectRoot, 'data');
  return path.join(dataDir, 'hosted_billing.json');
}

function emptyDb() {
  return { users: {}, processed_events: [] };
}

function getBlobStore() {
  return globalThis.__knowtation_gateway_blob;
}

async function readFromBlob() {
  const store = getBlobStore();
  if (!store) return null;
  const raw = await store.get(BLOB_KEY, { type: 'json' });
  if (!raw) return emptyDb();
  return normalizeDb(raw);
}

async function readFromFile() {
  const billingFile = billingFilePath();
  try {
    const raw = await fs.readFile(billingFile, 'utf8');
    return normalizeDb(JSON.parse(raw));
  } catch (e) {
    if (e.code === 'ENOENT') return emptyDb();
    throw e;
  }
}

async function writeToFile(db) {
  const billingFile = billingFilePath();
  await fs.mkdir(path.dirname(billingFile), { recursive: true });
  await fs.writeFile(billingFile, JSON.stringify(db, null, 2), 'utf8');
}

function normalizeDb(raw) {
  const db = raw && typeof raw === 'object' ? raw : emptyDb();
  if (!db.users || typeof db.users !== 'object') db.users = {};
  if (!Array.isArray(db.processed_events)) db.processed_events = [];
  for (const uid of Object.keys(db.users)) {
    normalizeBillingUser(db.users[uid]);
  }
  return db;
}

export async function loadBillingDb() {
  if (getBlobStore()) {
    return readFromBlob();
  }
  return readFromFile();
}

export async function saveBillingDb(db) {
  const store = getBlobStore();
  if (store) {
    // A caller supplying a whole database may initialize an empty store only.
    const result = await store.setJSON(BLOB_KEY, db, { onlyIfNew:true });
    if (!result.modified) throw Error('Existing hosted billing records require a conditional mutation');
    return;
  }
  await writeToFile(db);
}

let mutationQueue = Promise.resolve();

async function mutateHostedBilling(store, fn) {
  for (let attempt = 0; attempt < 4; attempt++) {
    // The Lambda-compatible gateway reads through the edge. A stale ETag
    // loses the conditional write and the caller can retry on contention.
    const record = await store.getWithMetadata(BLOB_KEY, { type: 'json' });
    if (record && (!record.etag || !record.data?.users)) throw Error('Invalid hosted billing snapshot');
    const db = record ? normalizeDb(record.data) : emptyDb();
    fn(db);
    trimEvents(db);
    const condition = record ? { onlyIfMatch:record.etag } : { onlyIfNew:true };
    const result = await store.setJSON(BLOB_KEY, db, condition);
    if (result.modified === true) return;
    if (result.modified !== false) throw Error('Hosted billing write acknowledgement missing');
    if (attempt < 3) await delay(25 * 2 ** attempt);
  }
  throw Error('Hosted billing changed concurrently; retry with a fresh record');
}

// Mutators may run again after a version conflict. Keep network calls and response
// writes outside the callback. Each instance serializes local updates as well.
export function mutateBillingDb(fn) {
  const store = getBlobStore();
  const run = mutationQueue.then(async () => {
    if (store) return mutateHostedBilling(store, fn);
    const db = await readFromFile();
    fn(db);
    trimEvents(db);
    await writeToFile(db);
  });
  mutationQueue = run.catch(() => {});
  return run;
}

function trimEvents(db) {
  while (db.processed_events.length > MAX_EVENTS) {
    db.processed_events.shift();
  }
}

export function eventAlreadyProcessed(db, eventId) {
  return db.processed_events.includes(eventId);
}

export function markEventProcessed(db, eventId) {
  if (!db.processed_events.includes(eventId)) db.processed_events.push(eventId);
}

export function findUserIdByCustomerId(db, customerId) {
  if (!customerId) return null;
  for (const uid of Object.keys(db.users)) {
    if (db.users[uid].stripe_customer_id === customerId) return uid;
  }
  return null;
}

/** Shift a UTC billing boundary, clamping the day to the end of shorter months. */
function monthBoundary(anchor, offset) {
  const date = new Date(anchor);
  date.setUTCMonth(anchor.getUTCMonth() + offset + 1, 0);
  date.setUTCDate(Math.min(anchor.getUTCDate(), date.getUTCDate()));
  return date;
}

/** Reset elapsed local usage windows. Bound subscriptions use Stripe's period. */
export async function resetMonthlyTokensIfNeeded(userId, snapshot) {
  if (!userId) return;
  const db = snapshot ?? await loadBillingDb();
  const u = db.users[userId];
  // Stripe supplies the billing period for a bound subscription. Rolling a
  // local calendar month here could hide a missed renewal from reconciliation.
  if (!u || u.stripe_subscription_id) return;

  const now = new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  function needsReset(user) {
    if (!user || user.stripe_subscription_id) return false;
    if (user.period_end) return now.getTime() > Date.parse(user.period_end);
    return user.internal_pro === true && user.internal_pro_usage_month !== currentMonth;
  }
  if (!needsReset(u)) return;

  await mutateBillingDb((dbMut) => {
    const user = dbMut.users[userId];
    if (!needsReset(user)) return;

    // Grant-only accounts use calendar months for usage, independent of Stripe dates.
    if (!user.period_end) {
      const previousMonth = user.internal_pro_usage_month;
      user.internal_pro_usage_month = currentMonth;
      if (!previousMonth) return;
    }
    user.monthly_indexing_tokens_used = 0;
    user.monthly_used_cents = 0;
    user.monthly_searches_used = 0;
    user.monthly_index_jobs_used = 0;
    user.monthly_consolidation_jobs_used = 0;
    if (!user.period_end) return;
    const anchor = new Date(user.period_end);
    let elapsed = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12
      + now.getUTCMonth() - anchor.getUTCMonth();
    if (monthBoundary(anchor, elapsed) > now) elapsed--;
    user.period_start = monthBoundary(anchor, elapsed).toISOString();
    user.period_end = monthBoundary(anchor, elapsed + 1).toISOString();
  });
}
