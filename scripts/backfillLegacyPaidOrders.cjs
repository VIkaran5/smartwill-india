'use strict';

/**
 * SmartWill India — Backfill Script for Legacy PAID Orders Missing willId
 *
 * SAFETY CONTRACT:
 *  - DRY RUN BY DEFAULT: zero Firestore writes unless --apply is explicitly passed.
 *  - Only targets orders where status == 'PAID' AND willId is missing/empty/non-string.
 *    Newer orders that already have a valid willId are NEVER modified and NEVER receive
 *    legacyUnlimitedEdits.
 *  - Verifies every candidate against Cashfree GET /pg/orders/{orderId} (read-only).
 *    Skips on ANY mismatch (status, currency, order_id, amount, customer_id, paidAt, verifiedAt).
 *    Never invents missing Cashfree fields.
 *  - Strict willId resolution by default (allowCanonicalWillId = false):
 *      - Exactly 1 top-level wills doc with userId == uid -> use it.
 *      - >1 -> SKIP (AMBIGUOUS_MULTIPLE_WILL_DOCS).
 *      - 0  -> SKIP (NO_TOP_LEVEL_WILL_DOC) unless --allow-canonical-will-id is explicitly
 *              approved and users/{uid}/drafts/latest exists without a conflicting willId.
 *  - Writes a full pre-change local JSON backup strictly OUTSIDE the git repo BEFORE
 *    executing any Firestore write. If backup write fails, aborts with 0 writes.
 *  - Production (smartwill-india) --apply requires BOTH --allow-production-backfill AND
 *    SMARTWILL_BACKFILL_CONFIRM=BACKFILL_LEGACY_PAID_SMARTWILL_INDIA.
 *  - Console / return report contains aggregate counts & reason codes ONLY (zero PII).
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const PROD_CONFIRM_VALUE = 'BACKFILL_LEGACY_PAID_SMARTWILL_INDIA';

function fail(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  throw err;
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function isInsideRepo(filePath, repoRoot = REPO_ROOT) {
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(filePath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function bumpReason(reasons, code) {
  reasons[code] = (reasons[code] || 0) + 1;
}

async function verifyOrderWithCashfree({ orderId, order, cashfreeConfig, fetchFn }) {
  const uid = isNonEmptyString(order.uid) ? order.uid.trim() : '';
  if (!uid) return { ok: false, reason: 'MISSING_UID' };
  if (!isNonEmptyString(order.orderId) && !isNonEmptyString(orderId)) {
    return { ok: false, reason: 'MISSING_ORDER_ID' };
  }
  if (order.status !== 'PAID') return { ok: false, reason: 'ORDER_NOT_PAID' };
  if (order.currency !== 'INR') return { ok: false, reason: 'ORDER_CURRENCY_NOT_INR' };

  const expectedAmount = Number(order.expectedAmount);
  if (!Number.isFinite(expectedAmount) || expectedAmount < 0) {
    return { ok: false, reason: 'INVALID_EXPECTED_AMOUNT' };
  }
  if (Number(order.amount) !== expectedAmount || Number(order.amount_paid) !== expectedAmount) {
    return { ok: false, reason: 'FIRESTORE_AMOUNT_MISMATCH' };
  }
  if (!order.paidAt || !order.verifiedAt) {
    return { ok: false, reason: 'MISSING_SETTLEMENT_TIMESTAMPS' };
  }

  let res;
  try {
    res = await fetchFn(`${cashfreeConfig.baseUrl}/pg/orders/${encodeURIComponent(orderId)}`, {
      method: 'GET',
      headers: {
        'x-client-id': cashfreeConfig.appId,
        'x-client-secret': cashfreeConfig.secretKey,
        'x-api-version': '2023-08-01',
        'Content-Type': 'application/json'
      }
    });
  } catch {
    return { ok: false, reason: 'CASHFREE_FETCH_ERROR' };
  }
  if (!res || !res.ok) {
    return { ok: false, reason: 'CASHFREE_HTTP_ERROR' };
  }
  let cf;
  try {
    cf = await res.json();
  } catch {
    return { ok: false, reason: 'CASHFREE_BAD_JSON' };
  }
  if (!cf || typeof cf !== 'object') {
    return { ok: false, reason: 'CASHFREE_EMPTY_RESPONSE' };
  }

  const cfOrderId = isNonEmptyString(cf.order_id) ? cf.order_id.trim() : '';
  if (cfOrderId !== orderId) return { ok: false, reason: 'CASHFREE_ORDER_ID_MISMATCH' };
  if (cf.order_status !== 'PAID') return { ok: false, reason: 'CASHFREE_NOT_PAID' };
  if (cf.order_currency !== 'INR') return { ok: false, reason: 'CASHFREE_CURRENCY_MISMATCH' };
  if (Number(cf.order_amount) !== expectedAmount) return { ok: false, reason: 'CASHFREE_AMOUNT_MISMATCH' };

  const cfCustomerId = isNonEmptyString(cf.customer_details && cf.customer_details.customer_id)
    ? cf.customer_details.customer_id.trim()
    : '';
  if (cfCustomerId !== uid) return { ok: false, reason: 'CASHFREE_CUSTOMER_MISMATCH' };

  return {
    ok: true,
    cashfreeOrderId: cfOrderId,
    cashfreeCustomerId: cfCustomerId
  };
}

async function resolveTargetWillId(db, uid, { allowCanonicalWillId = false } = {}) {
  const snap = await db.collection('wills').where('userId', '==', uid).get();
  const docs = (snap && Array.isArray(snap.docs)) ? snap.docs : [];
  if (docs.length === 1) {
    const d = docs[0];
    const data = (typeof d.data === 'function' ? d.data() : {}) || {};
    if (data.userId === uid && isNonEmptyString(d.id)) {
      return { ok: true, willId: d.id.trim(), source: 'EXISTING_WILL_DOC' };
    }
    return { ok: false, reason: 'WILL_DOC_OWNER_MISMATCH' };
  }
  if (docs.length > 1) {
    return { ok: false, reason: 'AMBIGUOUS_MULTIPLE_WILL_DOCS' };
  }
  if (!allowCanonicalWillId) {
    return { ok: false, reason: 'NO_TOP_LEVEL_WILL_DOC' };
  }

  // Opt-in canonical fallback (requires explicit approval): only when the user's
  // legacy draft exists at users/{uid}/drafts/latest without a conflicting willId,
  // and wills/will-${uid} does not belong to another user.
  const canonicalWillId = `will-${uid}`;
  const draftSnap = await db.collection('users').doc(uid).collection('drafts').doc('latest').get();
  if (!draftSnap || !draftSnap.exists) {
    return { ok: false, reason: 'NO_LEGACY_DRAFT' };
  }
  const draftData = (typeof draftSnap.data === 'function' ? draftSnap.data() : {}) || {};
  if (isNonEmptyString(draftData.willId) && draftData.willId.trim() !== canonicalWillId) {
    return { ok: false, reason: 'LEGACY_DRAFT_WILL_ID_CONFLICT' };
  }
  const existingCanonical = await db.collection('wills').doc(canonicalWillId).get();
  if (existingCanonical && existingCanonical.exists) {
    const existingData = (typeof existingCanonical.data === 'function' ? existingCanonical.data() : {}) || {};
    if (existingData.userId !== uid) {
      return { ok: false, reason: 'CANONICAL_WILL_OWNER_CONFLICT' };
    }
  }
  return { ok: true, willId: canonicalWillId, source: 'CANONICAL_FROM_LEGACY_DRAFT' };
}

async function runLegacyBackfill({
  db,
  fetchFn = fetch,
  cashfreeConfig,
  projectId,
  apply = false,
  allowProductionBackfill = false,
  allowCanonicalWillId = false,
  backupFile = null,
  repoRoot = REPO_ROOT,
  env = process.env
} = {}) {
  if (!db || typeof db.collection !== 'function') {
    fail('ERR_DB_REQUIRED', 'Firestore database instance is required.');
  }
  if (!cashfreeConfig || !isNonEmptyString(cashfreeConfig.baseUrl) ||
      !isNonEmptyString(cashfreeConfig.appId) || !isNonEmptyString(cashfreeConfig.secretKey)) {
    fail('ERR_CASHFREE_CONFIG_REQUIRED', 'Valid cashfreeConfig (baseUrl, appId, secretKey) is required.');
  }
  if (!isNonEmptyString(projectId)) {
    fail('ERR_PROJECT_ID_REQUIRED', 'Explicit projectId is required.');
  }

  const isProd = projectId === 'smartwill-india';
  if (apply && isProd) {
    if (!allowProductionBackfill || env.SMARTWILL_BACKFILL_CONFIRM !== PROD_CONFIRM_VALUE) {
      fail(
        'ERR_PRODUCTION_BACKFILL_REFUSED',
        `Production apply requires --allow-production-backfill and SMARTWILL_BACKFILL_CONFIRM=${PROD_CONFIRM_VALUE}.`
      );
    }
  }

  let resolvedBackupPath = null;
  if (apply) {
    if (!isNonEmptyString(backupFile)) {
      fail('ERR_BACKUP_FILE_REQUIRED', 'Refusing to apply without --backup-file=<path outside repo>.');
    }
    resolvedBackupPath = path.resolve(backupFile);
    if (isInsideRepo(resolvedBackupPath, repoRoot)) {
      fail('ERR_BACKUP_PATH_INSIDE_REPO', 'Backup file must be strictly outside the git repository.');
    }
  }

  const snap = await db.collection('orders').where('status', '==', 'PAID').get();
  const docs = (snap && Array.isArray(snap.docs)) ? snap.docs : [];

  const report = {
    dryRun: !apply,
    projectId,
    allowCanonicalWillId: Boolean(allowCanonicalWillId),
    scanned: docs.length,
    eligible: 0,
    applied: 0,
    skippedAlreadyHasWillId: 0,
    skippedReasons: {},
    willIdSources: {},
    backupWritten: false
  };

  const planned = [];

  for (const doc of docs) {
    const order = (typeof doc.data === 'function' ? doc.data() : {}) || {};
    const orderId = isNonEmptyString(order.orderId) ? order.orderId.trim() : String(doc.id || '').trim();
    const hasWillId = isNonEmptyString(order.willId);
    if (hasWillId) {
      report.skippedAlreadyHasWillId += 1;
      continue;
    }

    // The stored orderId must be this document's own ID, or Cashfree would verify a different order.
    if (isNonEmptyString(order.orderId) && order.orderId.trim() !== String(doc.id)) {
      bumpReason(report.skippedReasons, 'ORDER_ID_DOC_ID_MISMATCH');
      continue;
    }

    const cfCheck = await verifyOrderWithCashfree({ orderId, order, cashfreeConfig, fetchFn });
    if (!cfCheck.ok) {
      bumpReason(report.skippedReasons, cfCheck.reason);
      continue;
    }

    const willRes = await resolveTargetWillId(db, order.uid.trim(), { allowCanonicalWillId });
    if (!willRes.ok) {
      bumpReason(report.skippedReasons, willRes.reason);
      continue;
    }

    const patch = {
      willId: willRes.willId,
      cashfreeOrderId: cfCheck.cashfreeOrderId,
      cashfreeCustomerId: cfCheck.cashfreeCustomerId,
      legacyUnlimitedEdits: true
    };
    report.eligible += 1;
    report.willIdSources[willRes.source] = (report.willIdSources[willRes.source] || 0) + 1;
    planned.push({ orderId, ref: doc.ref, beforeData: order, patch });
  }

  if (!apply || planned.length === 0) {
    return report;
  }

  // Write and verify local pre-change backup strictly before the very first Firestore write.
  const backupPayload = {
    createdAt: new Date().toISOString(),
    projectId,
    orders: planned.map((p) => ({ orderId: p.orderId, data: p.beforeData, plannedPatch: p.patch }))
  };
  fs.mkdirSync(path.dirname(resolvedBackupPath), { recursive: true });
  fs.writeFileSync(resolvedBackupPath, JSON.stringify(backupPayload, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' }); // never overwrite an earlier backup
  const stat = fs.statSync(resolvedBackupPath);
  if (!stat || stat.size === 0) {
    fail('ERR_BACKUP_WRITE_FAILED', 'Pre-change backup file was empty; aborting with zero writes.');
  }
  report.backupWritten = true;

  for (const item of planned) {
    if (item.ref && typeof item.ref.update === 'function') {
      await item.ref.update(item.patch);
    } else if (item.ref && typeof item.ref.set === 'function') {
      await item.ref.set(item.patch, { merge: true });
    } else {
      await db.collection('orders').doc(item.orderId).set(item.patch, { merge: true });
    }
    report.applied += 1;
  }

  return report;
}

function parseArgs(argv = []) {
  const opts = {
    apply: false,
    allowProductionBackfill: false,
    allowCanonicalWillId: false,
    projectId: null,
    backupFile: null
  };
  for (const arg of argv) {
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--allow-production-backfill') opts.allowProductionBackfill = true;
    else if (arg === '--allow-canonical-will-id') opts.allowCanonicalWillId = true;
    else if (arg.startsWith('--project=')) opts.projectId = arg.slice('--project='.length).trim();
    else if (arg.startsWith('--backup-file=')) opts.backupFile = arg.slice('--backup-file='.length).trim();
  }
  return opts;
}

if (require.main === module) {
  const admin = require('firebase-admin');
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.projectId) {
    console.error('Usage: node scripts/backfillLegacyPaidOrders.cjs --project=<id> [--apply --backup-file=<outside-repo>] [--allow-canonical-will-id] [--allow-production-backfill]');
    process.exit(2);
  }
  const appName = 'legacy-paid-backfill';
  const app = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: opts.projectId
  }, appName);
  const db = admin.firestore(app);
  const isProd = opts.projectId === 'smartwill-india';
  const cashfreeConfig = {
    baseUrl: isProd ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com',
    appId: process.env.CASHFREE_APP_ID || '',
    secretKey: process.env.CASHFREE_SECRET_KEY || ''
  };
  runLegacyBackfill({
    db,
    cashfreeConfig,
    projectId: opts.projectId,
    apply: opts.apply,
    allowProductionBackfill: opts.allowProductionBackfill,
    allowCanonicalWillId: opts.allowCanonicalWillId,
    backupFile: opts.backupFile,
    env: process.env
  })
    .then((report) => {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Backfill Failed]', err && err.code ? err.code : 'ERR_BACKFILL', err && err.message ? err.message : '');
      process.exit(1);
    });
}

module.exports = {
  runLegacyBackfill,
  parseArgs,
  isInsideRepo,
  verifyOrderWithCashfree,
  resolveTargetWillId
};
