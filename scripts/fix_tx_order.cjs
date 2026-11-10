const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '../api/verify-download.js');
let content = fs.readFileSync(filePath, 'utf8');

const isCrlf = content.includes('\r\n');
const normalize = (str) => str.replace(/\r?\n/g, '\n');

// Find the block in runTransaction
const targetTxBlock = `      // Requirement 1.3: If order document does not exist, reject with HTTP 403
      if (!orderDoc.exists) throw new Error('ERR_ORDER_NOT_FOUND');
      if (!willDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');
      // Blocker 2: Verify immutable evaluation document exists in Firestore
      if (!evalDoc.exists) throw new Error('ERR_EVALUATION_NOT_FOUND');

      const order = orderDoc.data() || {};
      const will = willDoc.data() || {};
      const evaluation = evalDoc.data() || {};

      // Blocker 2: Enforce all statutory evaluation integrity conditions
      if (evaluation.evaluationId !== cleanEvaluationId ||
          evaluation.userId !== auth.uid ||
          evaluation.willId !== willId) {
        throw new Error('ERR_EVALUATION_OWNER_MISMATCH');
      }

      if (evaluation.snapshotHash !== claims.snapshotHash) {
        throw new Error('ERR_EVALUATION_SNAPSHOT_MISMATCH');
      }

      if (evaluation.canGenerateWill !== true) {
        throw new Error('ERR_EVALUATION_CANNOT_GENERATE');
      }

      if (evaluation.isProvisional !== false) {
        throw new Error('ERR_EVALUATION_PROVISIONAL');
      }

      if (evaluation.orderId !== orderId) {
        throw new Error('ERR_EVALUATION_ORDER_MISMATCH');
      }

      const expectedAmount = Number(order.expectedAmount);
      const paidAmount = Number(order.amount_paid);

      // Requirement 1.4: Verify order.uid === auth.uid
      if (order.uid !== auth.uid) throw new Error('ERR_ORDER_OWNER_MISMATCH');

      // Requirement 1.5: Verify order.status === 'PAID'
      if (order.status !== 'PAID' || order.currency !== 'INR' ||
          !Number.isFinite(expectedAmount) || expectedAmount < 0 ||
          Number(order.amount) !== expectedAmount || paidAmount !== expectedAmount ||
          order.cashfreeOrderId !== orderId || order.cashfreeCustomerId !== auth.uid ||
          !order.paidAt || !order.verifiedAt) {
        throw new Error('ERR_PAYMENT_NOT_VERIFIED');
      }

      // Requirement 2: Strict Will-to-order binding and legacy policy
      // 1. If the order has no willId (unbound legacy order), fail closed.
      // Do NOT silently bind historical paid orders to new Wills!
      if (!order.willId) {
        throw new Error('ERR_UNBOUND_LEGACY_ORDER');
      }

      // 2. An order bound to a Will cannot be reused for a different Will
      if (order.willId !== willId) {
        throw new Error('ERR_ORDER_WILL_MISMATCH');
      }

      if (will.userId !== auth.uid) throw new Error('ERR_FORBIDDEN_WILL_ACCESS');

      const persistedCanonical = canonicalizeWillSnapshot({ ...will, willId, userId: auth.uid });
      const persistedHash = crypto.createHash('sha256').update(persistedCanonical, 'utf8').digest('hex');
      if (persistedHash !== claims.snapshotHash) throw new Error('ERR_STALE_EVALUATION_SNAPSHOT');`;

const replaceTxBlock = `      // Requirement 1.3: If order document does not exist, reject with HTTP 403
      if (!orderDoc.exists) throw new Error('ERR_ORDER_NOT_FOUND');
      if (!willDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');
      // Blocker 2: Verify immutable evaluation document exists in Firestore
      if (!evalDoc.exists) throw new Error('ERR_EVALUATION_NOT_FOUND');

      const order = orderDoc.data() || {};
      const will = willDoc.data() || {};
      const evaluation = evalDoc.data() || {};
      const expectedAmount = Number(order.expectedAmount);
      const paidAmount = Number(order.amount_paid);

      // Requirement 1.4: Verify order.uid === auth.uid
      if (order.uid !== auth.uid) throw new Error('ERR_ORDER_OWNER_MISMATCH');

      // Requirement 1.5: Verify order.status === 'PAID'
      if (order.status !== 'PAID' || order.currency !== 'INR' ||
          !Number.isFinite(expectedAmount) || expectedAmount < 0 ||
          Number(order.amount) !== expectedAmount || paidAmount !== expectedAmount ||
          order.cashfreeOrderId !== orderId || order.cashfreeCustomerId !== auth.uid ||
          !order.paidAt || !order.verifiedAt) {
        throw new Error('ERR_PAYMENT_NOT_VERIFIED');
      }

      // Requirement 2: Strict Will-to-order binding and legacy policy
      // 1. If the order has no willId (unbound legacy order), fail closed.
      // Do NOT silently bind historical paid orders to new Wills!
      if (!order.willId) {
        throw new Error('ERR_UNBOUND_LEGACY_ORDER');
      }

      // 2. An order bound to a Will cannot be reused for a different Will
      if (order.willId !== willId) {
        throw new Error('ERR_ORDER_WILL_MISMATCH');
      }

      if (will.userId !== auth.uid) throw new Error('ERR_FORBIDDEN_WILL_ACCESS');

      const persistedCanonical = canonicalizeWillSnapshot({ ...will, willId, userId: auth.uid });
      const persistedHash = crypto.createHash('sha256').update(persistedCanonical, 'utf8').digest('hex');
      if (persistedHash !== claims.snapshotHash) throw new Error('ERR_STALE_EVALUATION_SNAPSHOT');

      // Blocker 2: Enforce all statutory evaluation integrity conditions
      if (evaluation.evaluationId !== cleanEvaluationId ||
          evaluation.userId !== auth.uid ||
          evaluation.willId !== willId) {
        throw new Error('ERR_EVALUATION_OWNER_MISMATCH');
      }

      if (evaluation.snapshotHash !== claims.snapshotHash || evaluation.snapshotHash !== persistedHash) {
        throw new Error('ERR_EVALUATION_SNAPSHOT_MISMATCH');
      }

      if (evaluation.canGenerateWill !== true) {
        throw new Error('ERR_EVALUATION_CANNOT_GENERATE');
      }

      if (evaluation.isProvisional !== false) {
        throw new Error('ERR_EVALUATION_PROVISIONAL');
      }

      if (evaluation.orderId !== orderId) {
        throw new Error('ERR_EVALUATION_ORDER_MISMATCH');
      }`;

let norm = normalize(content);
if (norm.includes(normalize(targetTxBlock))) {
  norm = norm.replace(normalize(targetTxBlock), normalize(replaceTxBlock));
  fs.writeFileSync(filePath, isCrlf ? norm.replace(/\n/g, '\r\n') : norm, 'utf8');
  console.log('Successfully re-ordered transaction checks in api/verify-download.js');
} else {
  console.error('Failed to match targetTxBlock');
}
