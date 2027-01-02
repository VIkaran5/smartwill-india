const { db } = require('./_lib/firebase');
const { handleCORS, enforcePost, getValidatedCashfreeConfig, verifyAuth, generateRequestId, checkRateLimit } = require('./_lib/middleware');
const { fetchCreditDocs, applyCreditWrites } = require('./_lib/referral-helpers');
const { createInitialVersionAllowance } = require('../functions/willVersionLimit.internal.cjs');
const { validateVerifyPaymentPayload } = require('./_lib/validation/verifyPaymentSchema');
const emailMailer = require('./email');
const {
  isCashfreeWebhookRequest,
  extractWebhookHeaders,
  readRawBodyUtf8,
  verifyCashfreeWebhookSignature,
  SUPPORTED_PAYMENT_WEBHOOK_TYPES
} = require('./_lib/payments/cashfreeWebhook');

function createPaymentTxError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}
const { isCashfreeOrderPaymentValid, resolveCashfreeOrderStatus } = require('../functions/cashfreePayment.cjs');

/**
 * Shared authoritative verification + atomic settlement path used by BOTH:
 *  - authenticated client-pull POST (/api/verify-payment)
 *  - signed Cashfree webhook POST (/api/verify-payment, sandbox/Preview only)
 */
async function verifyAndSettleOrder({
  req,
  res,
  effectiveDb,
  effectiveFetch,
  effectiveSendEmail,
  cashfree,
  orderId,
  uid,
  expectedAmount,
  authMeta = {},
  requestId,
  source = 'client_pull',
  eventType = ''
}) {
  const isWebhook = source === 'cashfree_webhook';

  // 6. Fetch authoritative Order Status from Cashfree API
  let response;
  let result;
  try {
    response = await effectiveFetch(`${cashfree.baseUrl}/pg/orders/${orderId}`, {
      method: 'GET',
      headers: {
        'x-client-id': cashfree.appId,
        'x-client-secret': cashfree.secretKey,
        'x-api-version': '2023-08-01',
        'Content-Type': 'application/json'
      }
    });
    result = await response.json();
  } catch (fetchErr) {
    if (isWebhook) {
      console.error(`[Cashfree Webhook Verify Fetch Error] requestId=${requestId}, orderId=${orderId}, error=${fetchErr.message}`);
      return res.status(503).json({
        error: 'Unable to reach Cashfree for authoritative verification. Please retry.',
        code: 'ERR_CASHFREE_RETRYABLE'
      });
    }
    throw fetchErr;
  }

  if (!response.ok) {
    console.error(`[Cashfree Verify Error] requestId=${requestId}, orderId=${orderId}, source=${source}, message=${(result && result.message) || 'Verification failed'}`);
    const retryableStatus = isWebhook && (response.status >= 500 || response.status === 429) ? 503 : (response.status || 400);
    return res.status(retryableStatus).json({ error: 'Payment verification failed. Please try again or contact support.' });
  }

  const cfOrderId = result && typeof result.order_id === 'string' ? result.order_id.trim() : '';
  if (!cfOrderId || cfOrderId !== orderId) {
    console.error(`[Cashfree Order Mismatch] requestId=${requestId}, expectedOrderId=${orderId}, cfOrderId=${cfOrderId || 'MISSING'}`);
    return res.status(409).json({
      error: 'Gateway order identifier does not match requested order.',
      code: 'ERR_CASHFREE_ORDER_MISMATCH'
    });
  }

  // Validate against immutable server-calculated order terms and Cashfree provenance.
  const isPaid = isCashfreeOrderPaymentValid(result, {
    expectedAmount,
    userId: uid,
    orderId
  });

  // A webhook only ever settles a paid order. Writing an unpaid status here would move the order
  // out of PENDING, so create-order would stop reusing it and the reconciler would stop checking it.
  // Already-PAID orders continue below, where the settled state is preserved.
  if (isWebhook && !isPaid) {
    const storedSnap = effectiveDb ? await effectiveDb.collection('orders').doc(orderId).get() : null;
    if (!storedSnap || !storedSnap.exists || storedSnap.data().status !== 'PAID') {
      // A success event the gateway has not confirmed yet is retried; failed or dropped events are done.
      return eventType === 'PAYMENT_SUCCESS_WEBHOOK'
        ? res.status(503).json({ error: 'Payment not yet confirmed. Please retry.', code: 'ERR_CASHFREE_RETRYABLE' })
        : res.status(200).json({ received: true, settled: false });
    }
  }

  // 7. Atomic Transaction in Firestore
  let txOutcome = null;
  if (effectiveDb) {
    const admin = require('firebase-admin');
    const orderRef = effectiveDb.collection('orders').doc(orderId);
    const auditLogRef = effectiveDb.collection('auditLogs').doc(orderId);

    try {
      txOutcome = await effectiveDb.runTransaction(async (t) => {
        // ── PHASE 1: ALL READS ──────────────────────────────────────────
        const doc = await t.get(orderRef);
        if (!doc.exists) throw new Error('ERR_ORDER_NOT_FOUND');
        const orderDocData = doc.data() || {};
        if (orderDocData.uid !== uid) {
          throw new Error('ERR_ORDER_TERMS_CHANGED');
        }

        const storedOrderId = typeof orderDocData.orderId === 'string' ? orderDocData.orderId.trim() : '';
        const storedCfOrderId = typeof orderDocData.cashfreeOrderId === 'string' ? orderDocData.cashfreeOrderId.trim() : '';
        const storedCustomerId = typeof orderDocData.cashfreeCustomerId === 'string' ? orderDocData.cashfreeCustomerId.trim() : '';
        if ((storedOrderId && storedOrderId !== orderId) ||
            (storedCfOrderId && storedCfOrderId !== orderId) ||
            (storedCustomerId && storedCustomerId !== uid)) {
          throw createPaymentTxError(
            'ERR_ORDER_IDENTITY_MISMATCH',
            `Stored order identity mismatch for order ${orderId}.`
          );
        }

        const isExistingPaid = orderDocData.status === 'PAID';
        const txExpectedAmount = Number(orderDocData.expectedAmount);

        if (isExistingPaid) {
          const hasValidSettledProof =
            Number.isFinite(txExpectedAmount) && txExpectedAmount >= 0 &&
            txExpectedAmount === expectedAmount &&
            Number(orderDocData.amount) === txExpectedAmount &&
            orderDocData.currency === 'INR' &&
            Number(orderDocData.amount_paid) === txExpectedAmount &&
            Boolean(orderDocData.paidAt);

          if (!hasValidSettledProof) {
            throw createPaymentTxError(
              'ERR_ORDER_SETTLEMENT_INCONSISTENT',
              `Existing PAID order ${orderId} lacks consistent settlement evidence.`
            );
          }

          if (!isPaid) {
            console.warn(`[Payment Warning] Preserving existing PAID status for settled order ${orderId} against invalid check.`);
          }
          return {
            orderId,
            status: 'PAID',
            is_paid: true,
            amount: Number(orderDocData.amount_paid),
            willId: orderDocData.willId || null,
            evaluationId: orderDocData.evaluationId || null,
            transitionedToPaid: false,
            preservedSettledPaid: !isPaid
          };
        }

        if (!Number.isFinite(txExpectedAmount) || txExpectedAmount < 0 ||
            txExpectedAmount !== expectedAmount ||
            Number(orderDocData.amount) !== expectedAmount ||
            orderDocData.currency !== 'INR') {
          throw new Error('ERR_ORDER_TERMS_CHANGED');
        }

        // Mirror reconcileOrders.js: while Cashfree still reports ACTIVE, the order remains
        // payable. Keep Firestore PENDING and keep any credit reservation locked so create-order
        // reuses this order and the reconciler keeps checking it.
        if (!isPaid && result && result.order_status === 'ACTIVE') {
          return {
            orderId,
            status: orderDocData.status || 'PENDING',
            is_paid: false,
            amount: Number(result.order_amount),
            willId: orderDocData.willId || null,
            evaluationId: orderDocData.evaluationId || null,
            transitionedToPaid: false,
            preservedSettledPaid: false
          };
        }

        const creditRedeemed = orderDocData.creditRedeemed || 0;
        const referredBy = orderDocData.referredBy || null;
        const shouldApplyCredits = Boolean(isPaid);
        const creditParams = { payerUid: uid, referredBy, creditRedeemed, isPaid: shouldApplyCredits };
        const creditDocs = await fetchCreditDocs(t, effectiveDb, creditParams);
        const { payerCreditDoc } = creditDocs;

        // ── PHASE 2: ALL WRITES ─────────────────────────────────────────
        const verifiedStatus = isPaid ? 'PAID' : resolveCashfreeOrderStatus(result, isPaid);
        const serverTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
          ? admin.firestore.FieldValue.serverTimestamp()
          : Date.now();

        const cfCustomerId = typeof result?.customer_details?.customer_id === 'string'
          ? result.customer_details.customer_id.trim()
          : '';
        const verifiedCustomerId = cfCustomerId === uid
          ? uid
          : (storedCustomerId || null);

        const orderUpdatePayload = {
          status: verifiedStatus,
          amount_paid: Number(result.order_amount),
          currency: result.order_currency,
          cashfreeOrderId: cfOrderId,
          cashfreeCustomerId: verifiedCustomerId,
          verifiedAt: serverTimestamp,
          paidAt: isPaid ? serverTimestamp : null
        };
        const payerCreditData = (payerCreditDoc && payerCreditDoc.exists) ? (payerCreditDoc.data() || {}) : {};
        const consumeBankedVersionBonus = Boolean(isPaid && Number(payerCreditData.unusedReferralVersionBonus || 0) >= 1);
        if (isPaid) {
          orderUpdatePayload.receiptEmail = { status: 'PENDING', attempts: 0 };
          orderUpdatePayload.versionAllowance = createInitialVersionAllowance({
            referralBonusGranted: consumeBankedVersionBonus,
            referralBonusOrderId: consumeBankedVersionBonus
              ? (payerCreditData.unusedReferralVersionBonusOrderId || null)
              : null
          });
        }
        t.update(orderRef, orderUpdatePayload);
        if (consumeBankedVersionBonus) {
          t.set(effectiveDb.collection('referralCredits').doc(uid), {
            unusedReferralVersionBonus: 0,
            unusedReferralVersionBonusOrderId: null
          }, { merge: true });
        }

        applyCreditWrites(t, effectiveDb, admin, {
          orderId, ...creditParams, ...creditDocs
        });

        t.set(auditLogRef, {
          event: isPaid ? 'Payment Success & Verified' : 'Payment Verification Failed',
          orderId: orderId,
          status: result.order_status,
          amount: result.order_amount,
          currency: result.order_currency,
          isPaidConfirmed: isPaid,
          verificationSource: source,
          timestamp: serverTimestamp
        }, { merge: true });

        return {
          orderId,
          status: verifiedStatus,
          is_paid: isPaid,
          amount: Number(result.order_amount),
          willId: orderDocData.willId || null,
          evaluationId: orderDocData.evaluationId || null,
          transitionedToPaid: Boolean(isPaid),
          preservedSettledPaid: false
        };
      });
    } catch (dbError) {
      console.error(`[Firestore Exception] requestId=${requestId}, orderId=${orderId}, source=${source}, error=${dbError.message}`);
      if (dbError.code === 'ERR_ORDER_SETTLEMENT_INCONSISTENT') {
        const auditTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
          ? admin.firestore.FieldValue.serverTimestamp()
          : Date.now();
        await effectiveDb.collection('auditLogs').doc(`settlement_inconsistent_${orderId}`).set({
          event: 'Inconsistent existing PAID settlement evidence rejected fail-closed',
          orderId,
          uid,
          code: dbError.code,
          timestamp: auditTimestamp
        }, { merge: true }).catch((auditError) => {
          console.error(`[Inconsistent Settlement Audit Failure] orderId=${orderId}, error=${auditError.message}`);
        });
        return res.status(409).json({
          error: 'Existing PAID order settlement evidence is inconsistent. Manual verification is required.',
          code: 'ERR_ORDER_SETTLEMENT_INCONSISTENT',
          is_paid: false
        });
      }
      if (dbError.code === 'ERR_ORDER_IDENTITY_MISMATCH') {
        return res.status(409).json({
          error: 'Stored order identity does not match requested order.',
          code: 'ERR_ORDER_IDENTITY_MISMATCH',
          is_paid: false
        });
      }
      if (dbError.code === 'ERR_CREDIT_RESERVATION_MISMATCH') {
        await effectiveDb.collection('auditLogs').doc(`credit_reservation_${orderId}`).set({
          event: 'Referral credit reservation mismatch; payment settlement rejected',
          orderId,
          uid,
          code: dbError.code,
          timestamp: require('firebase-admin').firestore.FieldValue.serverTimestamp()
        }, { merge: true }).catch((auditError) => {
          console.error(`[Credit Reservation Audit Failure] orderId=${orderId}, error=${auditError.message}`);
        });
        return res.status(409).json({
          error: 'Referral credit reservation could not be verified. Payment settlement is blocked pending review.',
          code: 'ERR_CREDIT_RESERVATION_MISMATCH'
        });
      }
      return res.status(503).json({
        error: 'Payment status could not be safely persisted. Please retry verification.',
        code: 'ERR_PAYMENT_PERSISTENCE_FAILED'
      });
    }
  }

  if (!txOutcome) {
    return res.status(503).json({
      error: 'Payment status could not be safely verified. Please retry verification.',
      code: 'ERR_PAYMENT_PERSISTENCE_FAILED'
    });
  }

  console.log(`[Order Verified] requestId=${requestId}, uid=${uid}, orderId=${orderId}, source=${source}, status=${txOutcome.status}, isPaid=${txOutcome.is_paid}, preservedSettled=${Boolean(txOutcome.preservedSettledPaid)}`);

  // 8. Shared Idempotent Receipt Email (awaited with timeout; never fails payment response)
  if (txOutcome.status === 'PAID' && typeof emailMailer.dispatchOrderReceiptEmail === 'function') {
    await emailMailer.dispatchOrderReceiptEmail({
      db: effectiveDb,
      orderId,
      recipientEmail: authMeta.email || null,
      recipientName: authMeta.name || null,
      sendEmail: effectiveSendEmail
    }).catch((emailErr) => {
      console.warn(`[Automated Mailer Warning] orderId=${orderId}, error=${emailErr.message}`);
    });
  }

  return res.status(200).json({
    order_id: txOutcome.orderId,
    status: txOutcome.status,
    is_paid: txOutcome.is_paid,
    amount: txOutcome.amount,
    willId: txOutcome.willId,
    evaluationId: txOutcome.evaluationId
  });
}

module.exports = async function handler(req, res, testDeps = {}) {
  const hasQueryInjection = Boolean(req && req.query && typeof req.query === 'object' && 'testDeps' in req.query);
  const hasHeaderInjection = Boolean(req && req.headers && Object.keys(req.headers).some((name) => ['x-test-deps', 'test-deps'].includes(name.toLowerCase())));
  if (hasQueryInjection || hasHeaderInjection) {
    return res.status(400).json({ success: false, code: 'ERR_TEST_INJECTION_REJECTED', error: 'Test dependency injection via HTTP is prohibited.' });
  }

  const webhookMode = isCashfreeWebhookRequest(req);
  if (!webhookMode) {
    const hasBodyInjection = Boolean(req && req.body && typeof req.body === 'object' && 'testDeps' in req.body);
    if (hasBodyInjection) {
      return res.status(400).json({ success: false, code: 'ERR_TEST_INJECTION_REJECTED', error: 'Test dependency injection via HTTP is prohibited.' });
    }
  }

  const effectiveTestDeps = process.env.NODE_ENV === 'test' && !process.env.VERCEL_ENV ? (testDeps || {}) : {};
  const effectiveDb = effectiveTestDeps.db !== undefined ? effectiveTestDeps.db : db;
  const effectiveFetch = effectiveTestDeps.fetch || fetch;
  const effectiveSendEmail = effectiveTestDeps.sendTransactionEmail || emailMailer.sendTransactionEmail;

  // ── SANDBOX/PREVIEW-ONLY CASHFREE WEBHOOK BRANCH ──────────────────────────
  if (webhookMode) {
    if (enforcePost(req, res)) return;

    const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
    if (vercelEnv === 'production') {
      return res.status(503).json({
        error: 'Cashfree webhook handler is enabled for Sandbox/Preview verification only.',
        code: 'ERR_WEBHOOK_PREVIEW_ONLY'
      });
    }

    const cashfree = getValidatedCashfreeConfig(res, effectiveTestDeps.cashfree);
    if (!cashfree) return;
    if (String(cashfree.baseUrl || '').includes('api.cashfree.com')) {
      return res.status(503).json({
        error: 'Cashfree webhook handler is enabled for Sandbox/Preview verification only.',
        code: 'ERR_WEBHOOK_PREVIEW_ONLY'
      });
    }

    const whHeaders = extractWebhookHeaders(req);
    if (!whHeaders.ok) {
      return res.status(401).json({ error: whHeaders.error, code: whHeaders.code });
    }

    let rawBodyUtf8;
    try {
      rawBodyUtf8 = await readRawBodyUtf8(req);
    } catch (streamErr) {
      const statusCode = streamErr.code === 'ERR_WEBHOOK_PAYLOAD_TOO_LARGE' ? 413 : 400;
      return res.status(statusCode).json({ error: streamErr.message, code: streamErr.code || 'ERR_WEBHOOK_STREAM_ERROR' });
    }

    const sigValid = verifyCashfreeWebhookSignature({
      rawBodyUtf8,
      timestamp: whHeaders.timestamp,
      signature: whHeaders.signature,
      secretKey: cashfree.secretKey
    });
    if (!sigValid) {
      console.warn(`[Cashfree Webhook Rejected] Invalid signature; attempt=${whHeaders.attempt || 'none'}, ts=${whHeaders.timestamp}`);
      return res.status(401).json({ error: 'Invalid webhook signature.', code: 'ERR_WEBHOOK_SIGNATURE_INVALID' });
    }

    let payload;
    try {
      payload = JSON.parse(rawBodyUtf8);
    } catch {
      return res.status(400).json({ error: 'Malformed webhook JSON payload.', code: 'ERR_WEBHOOK_INVALID_JSON' });
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ error: 'Webhook payload must be a JSON object.', code: 'ERR_WEBHOOK_INVALID_JSON' });
    }
    if ('testDeps' in payload) {
      return res.status(400).json({ success: false, code: 'ERR_TEST_INJECTION_REJECTED', error: 'Test dependency injection via HTTP is prohibited.' });
    }

    const eventType = typeof payload.type === 'string' ? payload.type.trim() : '';
    if (!SUPPORTED_PAYMENT_WEBHOOK_TYPES.has(eventType)) {
      return res.status(200).json({ received: true, ignored: true, type: eventType || null });
    }

    const rawOrderId = payload.data && payload.data.order && typeof payload.data.order === 'object'
      ? payload.data.order.order_id
      : undefined;
    const validation = validateVerifyPaymentPayload({ order_id: rawOrderId });
    if (!validation.success) {
      return res.status(400).json({ error: 'Invalid webhook payload: data.order.order_id is required.', code: 'ERR_WEBHOOK_ORDER_ID_MISSING' });
    }
    const { orderId } = validation.data;
    const cfPaymentId = payload.data && payload.data.payment && payload.data.payment.cf_payment_id !== undefined
      ? String(payload.data.payment.cf_payment_id)
      : 'none';
    const requestId = generateRequestId();
    // Log retry metadata (non-PII) so sandbox retry timestamp behavior can be observed directly.
    console.log(`[Cashfree Webhook Received] requestId=${requestId}, orderId=${orderId}, type=${eventType}, attempt=${whHeaders.attempt || 'none'}, ts=${whHeaders.timestamp}, version=${whHeaders.version || 'none'}, cfPaymentId=${cfPaymentId}`);

    try {
      if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
        return res.status(503).json({ error: 'Payment verification service unavailable.', code: 'ERR_DB_UNAVAILABLE' });
      }
      const orderRef = effectiveDb.collection('orders').doc(orderId);
      const existingDoc = await orderRef.get();
      if (!existingDoc.exists) {
        return res.status(404).json({ error: 'Original order record not found.', code: 'ERR_ORDER_NOT_FOUND' });
      }
      const existingData = existingDoc.data() || {};
      const ownerUid = typeof existingData.uid === 'string' ? existingData.uid.trim() : '';
      if (!ownerUid) {
        return res.status(409).json({ error: 'Original order owner is invalid.', code: 'ERR_ORDER_IDENTITY_MISMATCH' });
      }
      const isExistingOrderPaid = existingData.status === 'PAID';
      const expectedAmount = Number(existingData.expectedAmount);
      if (!isExistingOrderPaid && (!Number.isFinite(expectedAmount) || expectedAmount < 0 ||
          Number(existingData.amount) !== expectedAmount || existingData.currency !== 'INR')) {
        return res.status(409).json({ error: 'Original order payment terms are invalid.', code: 'ERR_ORDER_TERMS_INVALID' });
      }

      return await verifyAndSettleOrder({
        req,
        res,
        effectiveDb,
        effectiveFetch,
        effectiveSendEmail,
        cashfree,
        orderId,
        uid: ownerUid,
        expectedAmount,
        authMeta: { email: existingData.email || null, name: null },
        requestId,
        source: 'cashfree_webhook',
        eventType
      });
    } catch (error) {
      console.error(`[Webhook Exception] requestId=${requestId}, orderId=${orderId}, error=${error.message}`);
      return res.status(500).json({ error: 'Internal server error processing payment webhook.' });
    }
  }

  // ── AUTHENTICATED CLIENT-PULL POST PATH (UNCHANGED BEHAVIOR) ──────────────

  // 1. CORS
  if (handleCORS(req, res)) return res.status(200).end();
  if (enforcePost(req, res)) return;

  // 2. Cashfree credentials check — always validate, even when testDeps.cashfree is supplied
  const cashfree = getValidatedCashfreeConfig(res, effectiveTestDeps.cashfree);
  if (!cashfree) return;

  // 3. Zod Payload Validation
  const validation = validateVerifyPaymentPayload(req.body || {});
  if (!validation.success) {
    return res.status(400).json({ error: 'Invalid payload: order_id is required.' });
  }
  const { orderId } = validation.data;

  // 4. Firebase Authentication
  const auth = await (effectiveTestDeps.verifyAuth ? effectiveTestDeps.verifyAuth(req, res) : verifyAuth(req, res));
  if (!auth) return;

  // 4b. Rate Limiting — Max 15 verification polls per 60s per user
  if (!effectiveTestDeps.skipRateLimit && checkRateLimit(req, res, {
    windowMs: 60000,
    max: 15,
    keyPrefix: 'verify-payment',
    identifier: auth.uid,
    message: 'Too many payment verification attempts. Please wait a moment before trying again.'
  })) return;

  const requestId = generateRequestId();

  try {
    // 5. Fail closed: only a server-created Firestore order can be verified.
    // NEVER reconstruct an order from Cashfree gateway data.
    if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
      return res.status(503).json({ error: 'Payment verification service unavailable.', code: 'ERR_DB_UNAVAILABLE' });
    }
    const orderRef = effectiveDb.collection('orders').doc(orderId);
    const existingDoc = await orderRef.get();
    if (!existingDoc.exists) {
      return res.status(404).json({ error: 'Original order record not found. Please contact support.', code: 'ERR_ORDER_NOT_FOUND' });
    }
    const existingData = existingDoc.data() || {};
    if (existingData.uid !== auth.uid) {
      console.warn(`[Forbidden Access] User ${auth.uid} attempted to access order belonging to ${existingData.uid}`);
      return res.status(403).json({ error: 'Unauthorized: Order belongs to a different user session.' });
    }
    const isExistingOrderPaid = existingData.status === 'PAID';
    const expectedAmount = Number(existingData.expectedAmount);
    if (!isExistingOrderPaid && (!Number.isFinite(expectedAmount) || expectedAmount < 0 ||
        Number(existingData.amount) !== expectedAmount || existingData.currency !== 'INR')) {
      return res.status(409).json({ error: 'Original order payment terms are invalid.', code: 'ERR_ORDER_TERMS_INVALID' });
    }

    return await verifyAndSettleOrder({
      req,
      res,
      effectiveDb,
      effectiveFetch,
      effectiveSendEmail,
      cashfree,
      orderId,
      uid: auth.uid,
      expectedAmount,
      authMeta: {
        email: (auth && auth.email) || null,
        name: (auth && (auth.name || auth.displayName)) || null
      },
      requestId,
      source: 'client_pull'
    });

  } catch (error) {
    console.error(`[Serverless Exception] requestId=${requestId}, orderId=${orderId}, error=${error.message}`);
    return res.status(500).json({ error: 'Internal server error processing payment verification.' });
  }
};

/**
 * Pure payment validity predicate — exported for direct unit testing.
 * No Firebase, no network calls. Tests import this function directly so
 * tests cover the actual shipped code, not a reimplementation of it.
 */
function checkPaymentValid(cfStatus, cfAmount, cfCurrency, expectedAmount) {
  return cfStatus === 'PAID'
    && Number(cfAmount) === expectedAmount
    && cfCurrency === 'INR';
}

module.exports.checkPaymentValid = checkPaymentValid;
