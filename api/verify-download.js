const { db } = require('./_lib/firebase');
const { handleCORS, enforcePost, verifyAuth, generateRequestId, checkRateLimit } = require('./_lib/middleware');
const { verifyCryptographicContextToken } = require('../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot } = require('../functions/willSnapshotSerializer.cjs');
const crypto = require('crypto');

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
      claims = verifyCryptographicContextToken(token, 'PDF_ISSUANCE');
    } catch (tokenError) {
      return res.status(403).json({ authorized: false, code: 'ERR_INVALID_PDF_ISSUANCE_TOKEN', error: 'PDF issuance authorization is invalid or expired.' });
    }

    // Validate claims binding
    if (claims.userId !== auth.uid || claims.willId !== willId ||
        claims.orderId !== orderId ||
        claims.snapshotHash !== snapshotHash || claims.canGenerateWill !== true) {
      return res.status(403).json({ authorized: false, code: 'ERR_ISSUANCE_CLAIM_MISMATCH', error: 'Issuance authorization does not match this user, Will or snapshot.' });
    }

    const admin = require('firebase-admin');
    const orderRef = effectiveDb.collection('orders').doc(orderId);
    const willRef = effectiveDb.collection('wills').doc(willId);
    const issuanceRef = willRef.collection('issuances').doc(claims.jti);

    const result = await effectiveDb.runTransaction(async (transaction) => {
      // All reads occur before any writes
      const [orderDoc, willDoc, issuanceDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(willRef),
        transaction.get(issuanceRef)
      ]);

      // Requirement 1.3: If order document does not exist, reject with HTTP 403
      if (!orderDoc.exists) throw new Error('ERR_ORDER_NOT_FOUND');
      if (!willDoc.exists) throw new Error('ERR_WILL_NOT_FOUND');

      const order = orderDoc.data() || {};
      const will = willDoc.data() || {};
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

      const serverTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
        ? admin.firestore.FieldValue.serverTimestamp()
        : Date.now();

      if (issuanceDoc.exists) {
        const existing = issuanceDoc.data() || {};
        if (existing.userId !== auth.uid || existing.willId !== willId ||
            existing.orderId !== orderId || existing.snapshotHash !== claims.snapshotHash) {
          throw new Error('ERR_TOKEN_REPLAY_ATTACK');
        }
        transaction.update(issuanceRef, {
          lastAuthorizedAt: serverTimestamp,
          authorizationCount: (existing.authorizationCount || 1) + 1
        });
        return { retry: true };
      }

      transaction.set(issuanceRef, {
        jti: claims.jti,
        userId: auth.uid,
        willId,
        orderId,
        snapshotHash: claims.snapshotHash,
        status: 'AUTHORIZED_FOR_CLIENT_RENDER',
        authorizedAt: serverTimestamp,
        lastAuthorizedAt: serverTimestamp,
        authorizationCount: 1
      });
      return { retry: false };
    });

    const auditServerTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
      ? admin.firestore.FieldValue.serverTimestamp()
      : Date.now();

    effectiveDb.collection('auditLogs').add({
      event: 'Will PDF Issuance Authorized',
      orderId,
      willId,
      jti: claims.jti,
      uid: auth.uid,
      requestId,
      status: 'AUTHORIZED_FOR_CLIENT_RENDER',
      timestamp: auditServerTimestamp
    }).catch(err => console.warn('[Audit Log Note] Non-blocking write exception:', err.message));

    // Requirement 1.10: Return the exact verified order ID in the response
    return res.status(200).json({
      authorized: true,
      orderId,
      willId,
      jti: claims.jti,
      snapshotHash: claims.snapshotHash,
      authorizationStatus: 'AUTHORIZED_FOR_CLIENT_RENDER',
      isRetry: result.retry,
      verifiedAt: Date.now()
    });
  } catch (error) {
    const known = new Set([
      'ERR_ORDER_NOT_FOUND', 'ERR_WILL_NOT_FOUND', 'ERR_ORDER_OWNER_MISMATCH',
      'ERR_PAYMENT_NOT_VERIFIED', 'ERR_ORDER_WILL_MISMATCH', 'ERR_FORBIDDEN_WILL_ACCESS',
      'ERR_STALE_EVALUATION_SNAPSHOT', 'ERR_TOKEN_REPLAY_ATTACK', 'ERR_UNBOUND_LEGACY_ORDER'
    ]);
    const code = known.has(error.message) ? error.message : 'ERR_ISSUANCE_AUTHORIZATION_FAILED';
    
    // Status mapping:
    // ERR_ORDER_NOT_FOUND -> 403 (per Prompt rule 3: "If the document does not exist, reject with HTTP 403")
    // ERR_WILL_NOT_FOUND -> 404
    // ERR_STALE_EVALUATION_SNAPSHOT -> 409
    // ERR_ISSUANCE_AUTHORIZATION_FAILED -> 500
    // all other authorization failures -> 403
    const status = code === 'ERR_STALE_EVALUATION_SNAPSHOT' ? 409
      : (code === 'ERR_ISSUANCE_AUTHORIZATION_FAILED' ? 500
        : (code === 'ERR_WILL_NOT_FOUND' ? 404 : 403));

    console.error(`[Download Verify Error] requestId=${requestId}, uid=${auth.uid}, code=${code}, error=${error.message}`);
    return res.status(status).json({ authorized: false, code, error: 'PDF issuance authorization failed.' });
  }
};
