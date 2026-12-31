'use strict';

const {
  computeVersionAllowance,
  computeTotalVersionAllowance
} = require('../../../functions/willVersionLimit.internal.cjs');

/**
 * SmartWill India — Shared Authoritative Paid-Order Lookup & Single Repayment Gate
 *
 * Centralizes two server-side invariants:
 *  1. `resolveAuthoritativePaidOrderForEvaluation`: recovers a user's own valid PAID
 *     order for a given Will when a new device has no local sw_last_paid_order_id,
 *     and strictly ignores any client-supplied orderId that does not belong to the
 *     authenticated user + Will (never leaking another order).
 *  2. `evaluateRepaymentEligibility`: THE single server function deciding whether a
 *     user may create a new payable order for a Will. Any future version-limit policy
 *     should be enforced exclusively here.
 */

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

function isValidPaidOrderRecord(order, { uid, willId, orderId }) {
  if (!order || typeof order !== 'object') return false;
  if (!uid || !willId || !orderId) return false;
  const expectedAmount = Number(order.expectedAmount);
  return Boolean(
    order.uid === uid &&
    order.willId === willId &&
    order.status === 'PAID' &&
    order.currency === 'INR' &&
    Number.isFinite(expectedAmount) && expectedAmount >= 0 &&
    Number(order.amount) === expectedAmount &&
    Number(order.amount_paid) === expectedAmount &&
    order.cashfreeOrderId === orderId &&
    order.cashfreeCustomerId === uid &&
    order.paidAt &&
    order.verifiedAt
  );
}

async function findPaidOrdersForWill(db, { uid, willId, tx = null }) {
  if (!db || !uid || !willId) {
    return { validOrders: [], invalidOrders: [] };
  }
  const ordersCol = db.collection('orders');
  const query = ordersCol
    .where('uid', '==', uid)
    .where('willId', '==', willId)
    .where('status', '==', 'PAID');

  const snap = tx ? await tx.get(query) : await query.get();
  if (!snap || snap.empty || !Array.isArray(snap.docs)) {
    return { validOrders: [], invalidOrders: [] };
  }

  const validOrders = [];
  const invalidOrders = [];

  for (const doc of snap.docs) {
    const order = (doc && typeof doc.data === 'function' ? doc.data() : null) || {};
    const orderId = (order.orderId && typeof order.orderId === 'string' && order.orderId.trim())
      ? order.orderId.trim()
      : (doc && typeof doc.id === 'string' ? doc.id.trim() : '');
    if (isValidPaidOrderRecord(order, { uid, willId, orderId })) {
      validOrders.push({ orderId, order, ref: doc && doc.ref ? doc.ref : null, paidAtMs: toComparableMs(order.paidAt) });
    } else {
      invalidOrders.push({ orderId: orderId || null });
    }
  }

  validOrders.sort((a, b) => b.paidAtMs - a.paidAtMs);
  return { validOrders, invalidOrders };
}

async function findUnlinkedPaidOrdersForUser(db, { uid, tx = null }) {
  if (!db || !uid) return [];
  const ordersCol = db.collection('orders');
  if (!ordersCol || typeof ordersCol.where !== 'function') return [];
  const query = ordersCol
    .where('uid', '==', uid)
    .where('status', '==', 'PAID');
  const snap = tx ? await tx.get(query) : await query.get();
  if (!snap || snap.empty || !Array.isArray(snap.docs)) return [];
  const unlinked = [];
  for (const doc of snap.docs) {
    const order = (doc && typeof doc.data === 'function' ? doc.data() : null) || {};
    const hasWillId = typeof order.willId === 'string' && order.willId.trim().length > 0;
    if (!hasWillId) {
      const orderId = (typeof order.orderId === 'string' && order.orderId.trim())
        ? order.orderId.trim()
        : (doc && typeof doc.id === 'string' ? doc.id.trim() : null);
      unlinked.push({ orderId: orderId || null });
    }
  }
  return unlinked;
}

/**
 * Single server function deciding: "may this user pay again for this Will?"
 * Fail closed if the user has ANY PAID order missing a valid willId (legacy unlinked order),
 * or ANY invalid/inconsistent PAID order for this Will. Never loosen isValidPaidOrderRecord.
 */
async function evaluateRepaymentEligibility(db, { uid, willId, tx = null }) {
  const unlinkedOrders = await findUnlinkedPaidOrdersForUser(db, { uid, tx });
  if (unlinkedOrders.length > 0) {
    return {
      allowed: false,
      code: 'ERR_PAID_ORDER_NEEDS_REVIEW',
      httpStatus: 409,
      orderId: null,
      message: 'An existing payment record for this Will could not be verified automatically. Please contact support before paying again.'
    };
  }

  const { validOrders, invalidOrders } = await findPaidOrdersForWill(db, { uid, willId, tx });

  if (invalidOrders.length > 0) {
    return {
      allowed: false,
      code: 'ERR_PAID_ORDER_NEEDS_REVIEW',
      httpStatus: 409,
      orderId: null,
      message: 'An existing payment record for this Will could not be verified automatically. Please contact support before paying again.'
    };
  }

  if (validOrders.length > 0) {
    const allowance = computeTotalVersionAllowance(validOrders.map((v) => v.order));
    if (allowance.unlimited === true || allowance.remaining > 0) {
      const orderWithSlot = validOrders.find((v) => {
        const va = computeVersionAllowance(v.order);
        return va.unlimited === true || va.remaining > 0;
      }) || validOrders[0];
      return {
        allowed: false,
        code: 'ERR_WILL_ALREADY_PAID',
        httpStatus: 409,
        orderId: orderWithSlot.orderId,
        versionAllowance: allowance,
        message: allowance.unlimited === true
          ? 'This Will is already paid (unlimited edits included). You can download it without paying again.'
          : `This Will is already paid (${allowance.remaining} edit${allowance.remaining === 1 ? '' : 's'} remaining). You can download it without paying again.`
      };
    }
    // Total allowance exhausted across ALL valid PAID orders: allow a fresh ₹299 payment.
    return {
      allowed: true,
      code: null,
      httpStatus: 200,
      orderId: null,
      exhaustedValidPaidOrderIds: validOrders.map((v) => v.orderId),
      versionAllowance: allowance,
      message: null
    };
  }

  return {
    allowed: true,
    code: null,
    httpStatus: 200,
    orderId: null,
    exhaustedValidPaidOrderIds: [],
    message: null
  };
}

/**
 * Resolves the authoritative PAID order for /api/evaluate-legal (Option A).
 * - If requestedOrderId is explicitly supplied: strictly validates ownership, Will binding,
 *   and settlement. If invalid, returns null/false (NO fallback) so Stage 1 test 33b.2 stays intact.
 * - If requestedOrderId is omitted (null): recovers this user's own latest valid PAID order
 *   for this Will. Invalid/broken PAID records never block download when a valid PAID order exists
 *   (invalid records block only create-order via evaluateRepaymentEligibility).
 */
async function resolveAuthoritativePaidOrderForEvaluation(db, { uid, willId, requestedOrderId = null }) {
  if (!db || !uid || !willId) {
    return { orderId: null, order: null, allValidOrders: [], isVerifiedPaid: false };
  }

  if (requestedOrderId) {
    const orderDoc = await db.collection('orders').doc(requestedOrderId).get();
    const order = orderDoc && orderDoc.exists ? (orderDoc.data() || {}) : null;
    if (isValidPaidOrderRecord(order, { uid, willId, orderId: requestedOrderId })) {
      let allValidOrders = [order];
      const ordersCol = db.collection('orders');
      if (ordersCol && typeof ordersCol.where === 'function') {
        const found = await findPaidOrdersForWill(db, { uid, willId });
        if (found.validOrders.length > 0) {
          allValidOrders = found.validOrders.map((v) => v.order);
        }
      }
      return { orderId: requestedOrderId, order, allValidOrders, isVerifiedPaid: true };
    }
    return { orderId: null, order: null, allValidOrders: [], isVerifiedPaid: false };
  }

  const { validOrders } = await findPaidOrdersForWill(db, { uid, willId });
  if (validOrders.length === 0) {
    return { orderId: null, order: null, allValidOrders: [], isVerifiedPaid: false };
  }
  return {
    orderId: validOrders[0].orderId,
    order: validOrders[0].order,
    allValidOrders: validOrders.map((v) => v.order),
    isVerifiedPaid: true
  };
}

module.exports = {
  isValidPaidOrderRecord,
  findPaidOrdersForWill,
  evaluateRepaymentEligibility,
  resolveAuthoritativePaidOrderForEvaluation
};
