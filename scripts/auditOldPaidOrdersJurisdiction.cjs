'use strict';

/**
 * SmartWill India — Read-Only Audit of Legacy PAID Orders & Jurisdiction Status
 *
 * Strictly READ-ONLY: zero Firestore mutations. Redacts all personal data (names,
 * emails, phones, addresses, raw UIDs, raw order IDs) and reports only aggregate counts,
 * anonymized hashes, snapshot-hash integrity, and isValidPaidOrderRecord failures.
 *
 * IMPORTANT: Do NOT run against production (`smartwill-india`) during Preview testing.
 */

const crypto = require('node:crypto');
const { isValidPaidOrderRecord } = require('../api/_lib/payments/paidOrderLookup.js');
const { canonicalizeWillSnapshot } = require('../functions/willSnapshotSerializer.cjs');

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex').slice(0, 12);
}

function toComparableMs(value) {
  if (!value) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 0 : value.getTime();
  if (typeof value === 'object') {
    if (typeof value.toDate === 'function') {
      try {
        const d = value.toDate();
        if (d instanceof Date && !Number.isNaN(d.getTime())) return d.getTime();
      } catch (_) {}
    }
    const secs = value._seconds !== undefined ? Number(value._seconds) : Number(value.seconds);
    if (Number.isFinite(secs)) return secs * 1000;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function classifyInvalidPaidOrderReasons(order, { uid, willId, orderId }) {
  const reasons = [];
  if (!order || typeof order !== 'object') return ['ORDER_NOT_OBJECT'];
  if (!uid) reasons.push('MISSING_UID');
  if (!willId) reasons.push('MISSING_WILL_ID');
  if (!orderId) reasons.push('MISSING_ORDER_ID');
  if (order.status !== 'PAID') reasons.push('STATUS_NOT_PAID');
  if (order.currency !== 'INR') reasons.push('CURRENCY_NOT_INR');
  const expectedAmount = Number(order.expectedAmount);
  if (!Number.isFinite(expectedAmount) || expectedAmount < 0) reasons.push('INVALID_EXPECTED_AMOUNT');
  if (Number(order.amount) !== expectedAmount) reasons.push('AMOUNT_MISMATCH');
  if (Number(order.amount_paid) !== expectedAmount) reasons.push('AMOUNT_PAID_MISMATCH');
  if (order.cashfreeOrderId !== orderId) reasons.push('CASHFREE_ORDER_MISMATCH');
  if (order.cashfreeCustomerId !== uid) reasons.push('CASHFREE_CUSTOMER_MISMATCH');
  if (!order.paidAt) reasons.push('MISSING_PAID_AT');
  if (!order.verifiedAt) reasons.push('MISSING_VERIFIED_AT');
  return reasons;
}

async function auditOldPaidOrders(db) {
  if (!db || typeof db.collection !== 'function') {
    throw new Error('ERR_DB_REQUIRED: Firestore database instance is required.');
  }

  const snap = await db.collection('orders').where('status', '==', 'PAID').get();
  const docs = (snap && Array.isArray(snap.docs)) ? snap.docs : [];

  const summary = {
    readOnly: true,
    totalPaidOrders: docs.length,
    validPaidOrderCount: 0,
    invalidPaidOrders: [],
    jurisdictionBreakdown: {
      GOA_APPLICABLE: 0,
      GOA_NOT_APPLICABLE: 0,
      GOA_STATUS_UNDETERMINED: 0,
      OTHER_OR_MISSING_EVAL: 0
    },
    blockedByUndeterminedJurisdictionCount: 0,
    snapshotDriftCount: 0,
    legacyVersionCountingCount: 0,
    legacyVersionCountingOrderHashes: [],
    sampleBlockedOrderHashes: []
  };

  const willCache = new Map();

  for (const doc of docs) {
    const order = (typeof doc.data === 'function' ? doc.data() : {}) || {};
    const orderId = (typeof order.orderId === 'string' && order.orderId.trim()) ? order.orderId.trim() : String(doc.id || '').trim();
    const uid = typeof order.uid === 'string' ? order.uid.trim() : '';
    const willId = typeof order.willId === 'string' ? order.willId.trim() : '';

    const valid = isValidPaidOrderRecord(order, { uid, willId, orderId });
    if (valid) {
      summary.validPaidOrderCount += 1;
    } else {
      summary.invalidPaidOrders.push({
        orderHash: shortHash(orderId),
        uidHash: shortHash(uid),
        willHash: shortHash(willId),
        reasons: classifyInvalidPaidOrderReasons(order, { uid, willId, orderId })
      });
    }

    if (!Array.isArray(order.issuedVersionKeys)) {
      summary.legacyVersionCountingCount += 1;
      if (summary.legacyVersionCountingOrderHashes.length < 50) {
        summary.legacyVersionCountingOrderHashes.push(shortHash(orderId));
      }
    }

    if (!willId) {
      summary.jurisdictionBreakdown.OTHER_OR_MISSING_EVAL += 1;
      continue;
    }

    let cached = willCache.get(willId);
    if (!cached) {
      const willRef = db.collection('wills').doc(willId);
      const willSnap = await willRef.get();
      const willData = willSnap && willSnap.exists ? (willSnap.data() || null) : null;
      const evalSnap = await willRef.collection('evaluations').get();
      const evalDocs = (evalSnap && Array.isArray(evalSnap.docs)) ? evalSnap.docs.map((d) => d.data() || {}) : [];
      evalDocs.sort((a, b) => toComparableMs(b.createdAt) - toComparableMs(a.createdAt));
      cached = { willData, latestEval: evalDocs[0] || null };
      willCache.set(willId, cached);
    }

    const { willData, latestEval } = cached;
    const jStatus = latestEval && (latestEval.jurisdictionStatus || latestEval.jurisdiction?.status);
    if (jStatus === 'GOA_APPLICABLE') summary.jurisdictionBreakdown.GOA_APPLICABLE += 1;
    else if (jStatus === 'GOA_NOT_APPLICABLE') summary.jurisdictionBreakdown.GOA_NOT_APPLICABLE += 1;
    else if (jStatus === 'GOA_STATUS_UNDETERMINED') {
      summary.jurisdictionBreakdown.GOA_STATUS_UNDETERMINED += 1;
      summary.blockedByUndeterminedJurisdictionCount += 1;
      if (summary.sampleBlockedOrderHashes.length < 50) {
        summary.sampleBlockedOrderHashes.push({
          orderHash: shortHash(orderId),
          willHash: shortHash(willId),
          hasRoiEvidence: Boolean(willData?.personal?.parentsRestOfIndiaEvidence),
          hasRoiSelfDecl: Boolean(willData?.personal?.roiSelfDeclaration)
        });
      }
    } else {
      summary.jurisdictionBreakdown.OTHER_OR_MISSING_EVAL += 1;
    }

    if (willData && latestEval && typeof latestEval.snapshotHash === 'string' && willData.userId) {
      try {
        const canonical = canonicalizeWillSnapshot({ ...willData, willId, userId: willData.userId });
        const computed = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
        if (computed !== latestEval.snapshotHash) {
          summary.snapshotDriftCount += 1;
        }
      } catch (_) {
        summary.snapshotDriftCount += 1;
      }
    }
  }

  return summary;
}

if (require.main === module) {
  const { initializeFirebaseAdmin } = require('../functions/firebaseAdmin.internal.cjs');
  const { db, projectId, runtimeMode } = initializeFirebaseAdmin();
  if (projectId === 'smartwill-india' || runtimeMode === 'PRODUCTION') {
    console.error('[BLOCKED] Refusing to run auditOldPaidOrders against production (smartwill-india).');
    process.exit(2);
  }
  auditOldPaidOrders(db)
    .then((report) => {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Audit Failed]', err && err.message ? err.message : err);
      process.exit(1);
    });
}

module.exports = {
  auditOldPaidOrders,
  classifyInvalidPaidOrderReasons
};
