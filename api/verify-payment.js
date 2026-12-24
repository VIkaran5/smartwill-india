const { db } = require('./_lib/firebase');
const { handleCORS, enforcePost, getValidatedCashfreeConfig, verifyAuth, generateRequestId, checkRateLimit } = require('./_lib/middleware');
const { fetchCreditDocs, applyCreditWrites } = require('./_lib/referral-helpers');
const { createInitialVersionAllowance } = require('../functions/willVersionLimit.internal.cjs');
const { validateVerifyPaymentPayload } = require('./_lib/validation/verifyPaymentSchema');
const emailMailer = require('./email');

function createPaymentTxError(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}
const { isCashfreeOrderPaymentValid, resolveCashfreeOrderStatus } = require('../functions/cashfreePayment.cjs');

module.exports = async function handler(req, res, testDeps = {}) {
  const hasBodyInjection = Boolean(req && req.body && typeof req.body === 'object' && 'testDeps' in req.body);
  const hasQueryInjection = Boolean(req && req.query && typeof req.query === 'object' && 'testDeps' in req.query);
  const hasHeaderInjection = Boolean(req && req.headers && Object.keys(req.headers).some((name) => ['x-test-deps', 'test-deps'].includes(name.toLowerCase())));
  if (hasBodyInjection || hasQueryInjection || hasHeaderInjection) {
    return res.status(400).json({ success: false, code: 'ERR_TEST_INJECTION_REJECTED', error: 'Test dependency injection via HTTP is prohibited.' });
  }

  const effectiveTestDeps = process.env.NODE_ENV === 'test' && !process.env.VERCEL_ENV ? (testDeps || {}) : {};
  const effectiveDb = effectiveTestDeps.db !== undefined ? effectiveTestDeps.db : db;
  const effectiveFetch = effectiveTestDeps.fetch || fetch;
  const effectiveSendEmail = effectiveTestDeps.sendTransactionEmail || emailMailer.sendTransactionEmail;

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

    // 6. Fetch Order Status from Cashfree API
    const response = await effectiveFetch(`${cashfree.baseUrl}/pg/orders/${orderId}`, {
      method: 'GET',
      headers: {
        'x-client-id': cashfree.appId,
        'x-client-secret': cashfree.secretKey,
        'x-api-version': '2023-08-01',
        'Content-Type': 'application/json'
      }
    });

    const result = await response.json();

    if (!response.ok) {
      console.error(`[Cashfree Verify Error] requestId=${requestId}, orderId=${orderId}, message=${result.message || 'Verification failed'}`);
      return res.status(response.status || 400).json({ error: 'Payment verification failed. Please try again or contact support.' });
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
      userId: auth.uid,
      orderId
    });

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
          if (orderDocData.uid !== auth.uid) {
            throw new Error('ERR_ORDER_TERMS_CHANGED');
          }

          const storedOrderId = typeof orderDocData.orderId === 'string' ? orderDocData.orderId.trim() : '';
          const storedCfOrderId = typeof orderDocData.cashfreeOrderId === 'string' ? orderDocData.cashfreeOrderId.trim() : '';
          const storedCustomerId = typeof orderDocData.cashfreeCustomerId === 'string' ? orderDocData.cashfreeCustomerId.trim() : '';
          if ((storedOrderId && storedOrderId !== orderId) ||
              (storedCfOrderId && storedCfOrderId !== orderId) ||
              (storedCustomerId && storedCustomerId !== auth.uid)) {
            throw createPaymentTxError(
              'ERR_ORDER_IDENTITY_MISMATCH',
              `Stored order identity mismatch for order ${orderId}.`
            );
          }

          const isExistingPaid = orderDocData.status === 'PAID';
          const txExpectedAmount = Number(orderDocData.expectedAmount);

          // Validate existing PAID records BEFORE non-PAID term checks so any
          // invalid currency, missing paidAt, or mismatched amount_paid fails
          // consistently with ERR_ORDER_SETTLEMENT_INCONSISTENT.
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

          // Preserve exact existing term protection for non-PAID orders
          if (!Number.isFinite(txExpectedAmount) || txExpectedAmount < 0 ||
              txExpectedAmount !== expectedAmount ||
              Number(orderDocData.amount) !== expectedAmount ||
              orderDocData.currency !== 'INR') {
            throw new Error('ERR_ORDER_TERMS_CHANGED');
          }

          const creditRedeemed = orderDocData.creditRedeemed || 0;
          const referredBy = orderDocData.referredBy || null;
          const shouldApplyCredits = Boolean(isPaid);
          const creditParams = { payerUid: auth.uid, referredBy, creditRedeemed, isPaid: shouldApplyCredits };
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
          const verifiedCustomerId = cfCustomerId === auth.uid
            ? auth.uid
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
            t.set(effectiveDb.collection('referralCredits').doc(auth.uid), {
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
        console.error(`[Firestore Exception] requestId=${requestId}, orderId=${orderId}, error=${dbError.message}`);
        if (dbError.code === 'ERR_ORDER_SETTLEMENT_INCONSISTENT') {
          const auditTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
            ? admin.firestore.FieldValue.serverTimestamp()
            : Date.now();
          await effectiveDb.collection('auditLogs').doc(`settlement_inconsistent_${orderId}`).set({
            event: 'Inconsistent existing PAID settlement evidence rejected fail-closed',
            orderId,
            uid: auth.uid,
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
            uid: auth.uid,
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

    console.log(`[Order Verified] requestId=${requestId}, uid=${auth.uid}, orderId=${orderId}, status=${txOutcome.status}, isPaid=${txOutcome.is_paid}, preservedSettled=${Boolean(txOutcome.preservedSettledPaid)}`);

    // 8. Shared Idempotent Receipt Email (awaited with timeout; never fails payment response)
    if (txOutcome.status === 'PAID' && typeof emailMailer.dispatchOrderReceiptEmail === 'function') {
      await emailMailer.dispatchOrderReceiptEmail({
        db: effectiveDb,
        orderId,
        recipientEmail: (auth && auth.email) || null,
        recipientName: (auth && (auth.name || auth.displayName)) || null,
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
