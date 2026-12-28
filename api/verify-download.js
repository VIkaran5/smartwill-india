const { db } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth, generateRequestId, checkRateLimit } = require('./_lib/middleware');
const { verifyCryptographicContextToken, verifyCryptographicContextTokenDistributed } = require('../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot, canonicalizeVersionLimitKey } = require('../functions/willSnapshotSerializer.cjs');
const crypto = require('crypto');
const { validateAssetAllocations } = require('./_lib/validation/assetAllocationValidator.cjs');
const { checkAndRecordVersionIssuanceInTx } = require('../functions/willVersionLimit.internal.cjs');
const { findPaidOrdersForWill } = require('./_lib/payments/paidOrderLookup');

module.exports = async function handler(req, res, testDeps = {}) {
  const effectiveDb = testDeps.db !== undefined ? testDeps.db : db;

  if (handleCORS(req, res)) return res.status(200).end();
  if (enforcePost(req, res)) return;

  const auth = await (testDeps.verifyAuth ? testDeps.verifyAuth(req, res) : verifyAuth(req, res));
  if (!auth) return;

  if (!testDeps.skipRateLimit && checkRateLimit(req, res, {
    windowMs: 60000,
    max: 20,
    keyPrefix: 'verify-download',
    identifier: auth.uid,
    message: 'Too many PDF download verification requests. Please wait a moment.'
  })) return;

  const requestId = generateRequestId();
  try {
    if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
      return res.status(503).json({ authorized: false, code: 'ERR_DB_UNAVAILABLE', error: 'Payment verification service temporarily unavailable.' });
    }

    const body = req.body || {};
    const orderId = String(body.orderId || body.order_id || '').trim();
    const willId = String(body.willId || '').trim();
    const snapshotHash = String(body.snapshotHash || '').trim();
    const token = body.pdfIssuanceToken;

    // Requirement 1.1: Reject missing, null, empty, or malformed IDs with HTTP 400
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(orderId) || !/^[A-Za-z0-9_-]{1,128}$/.test(willId) ||
        !/^[a-f0-9]{64}$/.test(snapshotHash) || !token) {
      return res.status(400).json({ authorized: false, code: 'ERR_INVALID_ISSUANCE_REQUEST', error: 'A valid order, Will, snapshot hash and issuance token are required.' });
    }

    let claims;
    try {
      claims = await verifyCryptographicContextTokenDistributed(token, 'PDF_ISSUANCE', { db: effectiveDb });
    } catch (tokenError) {
      const msg = String((tokenError && tokenError.message) || '');
      if (msg.includes('ERR_SIGNING_KEY_REVOKED')) {
        return res.status(403).json({ authorized: false, code: 'ERR_SIGNING_KEY_REVOKED', error: 'PDF issuance signing key has been revoked.' });
      }
      if (msg.includes('ERR_KEY_REVOCATION_STORE_UNAVAILABLE')) {
        return res.status(503).json({ authorized: false, code: 'ERR_KEY_REVOCATION_STORE_UNAVAILABLE', error: 'Signing-key revocation store temporarily unavailable.' });
      }
      return res.status(403).json({ authorized: false, code: 'ERR_INVALID_PDF_ISSUANCE_TOKEN', error: 'PDF issuance authorization is invalid or expired.' });
    }

    // Validate claims binding
    if (claims.userId !== auth.uid || claims.willId !== willId ||
        claims.orderId !== orderId ||
        claims.snapshotHash !== snapshotHash || claims.canGenerateWill !== true) {
      return res.status(403).json({ authorized: false, code: 'ERR_ISSUANCE_CLAIM_MISMATCH', error: 'Issuance authorization does not match this user, Will or snapshot.' });
    }

    // Blocker 3: Reject legacy PDF issuance tokens without a valid evaluationId
    if (!claims.evaluationId || typeof claims.evaluationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(claims.evaluationId.trim())) {
      return res.status(403).json({
        authorized: false,
        code: 'ERR_MISSING_EVALUATION_ID',
        error: 'PDF issuance authorization requires a valid authoritative evaluation ID.'
      });
    }
    const cleanEvaluationId = claims.evaluationId.trim();

    const admin = require('firebase-admin');
    const orderRef = effectiveDb.collection('orders').doc(orderId);
    const willRef = effectiveDb.collection('wills').doc(willId);
    const evalRef = willRef.collection('evaluations').doc(cleanEvaluationId);
    const issuanceRef = willRef.collection('issuances').doc(claims.jti);
    const auditRef = effectiveDb.collection('auditLogs').doc();

    const result = await effectiveDb.runTransaction(async (transaction) => {
      // All reads occur before any writes
      const [orderDoc, willDoc, evalDoc, issuanceDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(willRef),
        transaction.get(evalRef),
        transaction.get(issuanceRef)
      ]);
      const hasOrdersWhere = typeof effectiveDb.collection('orders').where === 'function';
      const txValidOrderRecords = hasOrdersWhere
        ? (await findPaidOrdersForWill(effectiveDb, { uid: auth.uid, willId, tx: transaction })).validOrders
        : [];
      const txAllValidOrders = txValidOrderRecords.map(v => v.order);
      const txAllValidOrderEntries = txValidOrderRecords
        .filter(v => v && v.ref)
        .map(v => ({ orderId: v.orderId, ref: v.ref, data: v.order, paidAtMs: v.paidAtMs }));

      // Requirement 1.3: If order document does not exist, reject with HTTP 403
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
      }

      const allocationValidation = validateAssetAllocations(will);
      if (!allocationValidation.ok) throw new Error('ERR_INVALID_ASSET_ALLOCATIONS');

      const serverTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
        ? admin.firestore.FieldValue.serverTimestamp()
        : Date.now();

      // A JTI is a one-time issuance authorization. Never turn a replay
      // into another successful authorization, even when every claim matches.
      if (issuanceDoc.exists) {
        throw new Error('ERR_TOKEN_ALREADY_CONSUMED');
      }

      const issuanceRecord = {
        jti: claims.jti,
        userId: auth.uid,
        willId,
        orderId,
        evaluationId: cleanEvaluationId,
        snapshotHash: claims.snapshotHash,
        status: 'AUTHORIZED_FOR_CLIENT_RENDER',
        authorizedAt: serverTimestamp,
        consumedAt: serverTimestamp
      };

      const auditRecord = {
        event: 'Will PDF Issuance Authorized',
        orderId,
        willId,
        evaluationId: cleanEvaluationId,
        jti: claims.jti,
        uid: auth.uid,
        requestId,
        status: 'AUTHORIZED_FOR_CLIENT_RENDER',
        timestamp: serverTimestamp
      };

      // Shared atomic version-limit check & recorder (keeps Goa verify-download in parity with generate-pdf).
      const versionKey = crypto
        .createHash('sha256')
        .update(canonicalizeVersionLimitKey({ ...will, willId, userId: auth.uid }), 'utf8')
        .digest('hex');
      const versionResult = await checkAndRecordVersionIssuanceInTx({
        tx: transaction,
        orderRef,
        orderData: order,
        allValidOrdersForWill: txAllValidOrders.length > 0 ? txAllValidOrders : [order],
        allValidOrderEntries: txAllValidOrderEntries,
        snapshotHash: claims.snapshotHash,
        versionKey
      });

      // Use create semantics so Firestore rejects an already-existing JTI.
      // The transaction has already read issuanceRef; contention causes a
      // transaction retry, which then observes exists and fails closed.
      transaction.create(issuanceRef, issuanceRecord);
      transaction.create(auditRef, auditRecord);
      return { retry: false, evaluationId: cleanEvaluationId, versionAllowance: versionResult.allowance };
    });

    // Requirement 1.10: Return the exact verified order ID in the response
    return res.status(200).json({
      authorized: true,
      orderId,
      willId,
      jti: claims.jti,
      evaluationId: cleanEvaluationId,
      snapshotHash: claims.snapshotHash,
      authorizationStatus: 'AUTHORIZED_FOR_CLIENT_RENDER',
      ...(result && result.versionAllowance ? { versionAllowance: result.versionAllowance } : {}),
      verifiedAt: Date.now()
    });
  } catch (error) {
    const known = new Set([
      'ERR_ORDER_NOT_FOUND', 'ERR_WILL_NOT_FOUND', 'ERR_ORDER_OWNER_MISMATCH',
      'ERR_PAYMENT_NOT_VERIFIED', 'ERR_ORDER_WILL_MISMATCH', 'ERR_FORBIDDEN_WILL_ACCESS',
      'ERR_STALE_EVALUATION_SNAPSHOT', 'ERR_TOKEN_REPLAY_ATTACK', 'ERR_UNBOUND_LEGACY_ORDER',
      'ERR_EVALUATION_NOT_FOUND', 'ERR_EVALUATION_OWNER_MISMATCH', 'ERR_EVALUATION_SNAPSHOT_MISMATCH',
      'ERR_EVALUATION_CANNOT_GENERATE', 'ERR_EVALUATION_PROVISIONAL', 'ERR_EVALUATION_ORDER_MISMATCH',
      'ERR_TOKEN_ALREADY_CONSUMED', 'ERR_INVALID_ASSET_ALLOCATIONS', 'ERR_VERSION_LIMIT_REACHED'
    ]);
    const code = known.has(error.message) ? error.message : 'ERR_ISSUANCE_AUTHORIZATION_FAILED';

    // Status mapping:
    // ERR_ORDER_NOT_FOUND -> 403 (per Prompt rule 3: "If the document does not exist, reject with HTTP 403")
    // ERR_WILL_NOT_FOUND -> 404
    // ERR_EVALUATION_NOT_FOUND -> 404
    // ERR_STALE_EVALUATION_SNAPSHOT -> 409
    // ERR_EVALUATION_SNAPSHOT_MISMATCH -> 409
    // ERR_TOKEN_ALREADY_CONSUMED -> 409 (Conflict on token replay)
    // ERR_ISSUANCE_AUTHORIZATION_FAILED -> 500
    // all other authorization failures -> 403
    const status = (code === 'ERR_STALE_EVALUATION_SNAPSHOT' || code === 'ERR_EVALUATION_SNAPSHOT_MISMATCH' || code === 'ERR_TOKEN_ALREADY_CONSUMED') ? 409
      : (code === 'ERR_ISSUANCE_AUTHORIZATION_FAILED' ? 500
        : (code === 'ERR_WILL_NOT_FOUND' || code === 'ERR_EVALUATION_NOT_FOUND' ? 404 : 403));

    console.error(`[Download Verify Error] requestId=${requestId}, uid=${auth.uid}, code=${code}, error=${error.message}`);
    return res.status(status).json({
      authorized: false,
      code,
      ...(error && error.versionAllowance ? { versionAllowance: error.versionAllowance } : {}),
      error: code === 'ERR_VERSION_LIMIT_REACHED'
        ? 'All changed Will versions on this order have been used. Re-downloads of existing versions remain free.'
        : 'PDF issuance authorization failed.'
    });
  }
};
