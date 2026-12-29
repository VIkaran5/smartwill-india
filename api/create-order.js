const { db } = require('./_lib/firebase');
const { handleCORS, enforcePost, getValidatedCashfreeConfig, verifyAuth, generateRequestId, checkRateLimit } = require('./_lib/middleware');
const { validateCreateOrderPayload } = require('./_lib/validation/createOrderSchema');
const { verifyCheckoutEligibility } = require('./_lib/validation/checkoutEligibilityValidator');
const { evaluateRepaymentEligibility } = require('./_lib/payments/paidOrderLookup');
const { calculateReferralDiscount } = require('./_lib/referral-helpers');

const WILL_PRICE_INR = 299;
const TERMINAL_ORDER_STATUSES = new Set(['PAID', 'FAILED', 'CANCELLED', 'PAYMENT_MISMATCH', 'EXPIRED']);
const TRUSTED_PREVIEW_HOST_RE = /^smartwill-india-[a-z0-9]+(?:-[a-z0-9]+)*-smartwillindia\.vercel\.app$/i;
const PLACEHOLDER_EMAIL = 'customer@smartwill.in';

function normalizeVerifiedAuthEmail(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.includes('@')) return null;
  if (trimmed.toLowerCase() === PLACEHOLDER_EMAIL) return null;
  return trimmed;
}

async function resolveOrderEmailFromAuth(auth, authAdminClient = null) {
  const tokenEmail = normalizeVerifiedAuthEmail(auth && auth.email);
  if (tokenEmail) return tokenEmail;
  if (!auth || !auth.uid || !authAdminClient || typeof authAdminClient.getUser !== 'function') {
    return null;
  }
  try {
    const userRecord = await authAdminClient.getUser(auth.uid);
    return normalizeVerifiedAuthEmail(userRecord && userRecord.email);
  } catch (err) {
    console.warn(`[Order Auth Email Lookup Warning] uid=${auth.uid}, error=${err && err.message ? err.message : 'unknown'}`);
    return null;
  }
}

function isTrustedPreviewHost(candidate) {
  return typeof candidate === 'string' &&
    candidate.length > 0 &&
    candidate === candidate.trim() &&
    !/[\\/:?#@\s]/.test(candidate) &&
    TRUSTED_PREVIEW_HOST_RE.test(candidate);
}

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

  // 1. CORS
  if (handleCORS(req, res)) return res.status(200).end();
  if (enforcePost(req, res)) return;

  // 2. Cashfree credentials check — always validate, even when testDeps.cashfree is supplied
  const cashfree = getValidatedCashfreeConfig(res, effectiveTestDeps.cashfree);
  if (!cashfree) return;

  // Resolve the browser SDK mode only from a validated gateway configuration.
  // Reject unknown values and environment/base-URL mismatches; never default.
  const cfMode = resolveCashfreeCheckoutMode(cashfree);
  if (!cfMode) {
    return res.status(503).json({
      success: false,
      code: 'ERR_CASHFREE_ENVIRONMENT_UNCLASSIFIED',
      error: 'Payment gateway environment is not configured safely.'
    });
  }

  // 3. Firebase Authentication
  const auth = await (effectiveTestDeps.verifyAuth ? effectiveTestDeps.verifyAuth(req, res) : verifyAuth(req, res));
  if (!auth) return;

  // 3b. Rate Limiting — Max 5 order creation attempts per 60s per user
  if (!effectiveTestDeps.skipRateLimit && checkRateLimit(req, res, {
    windowMs: 60000,
    max: 5,
    keyPrefix: 'create-order',
    identifier: auth.uid,
    message: 'Too many order creation attempts. Please wait a minute before trying again.'
  })) return;

  // 4. Schema Validation with Zod
  const validation = validateCreateOrderPayload(req.body || {});
  if (!validation.success) {
    const fieldErrors = validation.error.flatten().fieldErrors;
    const missingEvaluation = Boolean(fieldErrors && fieldErrors.evaluationId);
    return res.status(400).json({
      error: missingEvaluation
        ? 'Authoritative legal verification is required before checkout.'
        : 'Validation Error: Invalid payload attributes.',
      ...(missingEvaluation ? {
        code: 'ERR_MISSING_LEGAL_EVALUATION',
        blockerCode: 'ERR_MISSING_LEGAL_EVALUATION',
        canGenerateWill: false,
        nonGoaReleaseApproved: false,
        eligibleForCheckout: false
      } : {}),
      details: fieldErrors
    });
  }

  if (!effectiveDb || typeof effectiveDb.collection !== 'function') {
    return res.status(503).json({ error: 'Order service temporarily unavailable. Please try again.', code: 'ERR_DB_UNAVAILABLE' });
  }

  // Never trust req.body.email for order storage, Cashfree customer_email, or receipts.
  const { name: customerName, phone: customerPhone, plan, willId, evaluationId } = validation.data;
  const targetBasePrice = WILL_PRICE_INR; // Growth-first: flat ₹299 for all users (Domestic & NRI)
  const requestId = generateRequestId();
  const cleanWillId = willId; // Required and trimmed by createOrderSchema.

  // 5. Resolve server-side referral attribution before creating the order.
  const requestOrigin = (req.headers && req.headers.origin) || '';
  const isAndroid = requestOrigin === 'https://localhost' || requestOrigin === 'capacitor://localhost';

  // Preview web checkout must return to the same deployment or branch alias that
  // created the Staging order. Only platform-provided VERCEL_URL and optional
  // VERCEL_BRANCH_URL metadata matching the strict preview host pattern are trusted.
  let previewWebBaseUrl = null;
  const testEnv = (effectiveTestDeps.cashfree && effectiveTestDeps.cashfree.env) || {};
  const runtimeVercelEnv = String(
    (Object.prototype.hasOwnProperty.call(testEnv, 'VERCEL_ENV') ? testEnv.VERCEL_ENV : process.env.VERCEL_ENV) || ''
  ).trim().toLowerCase();
  if (!isAndroid && runtimeVercelEnv === 'preview') {
    const rawVercelUrl = Object.prototype.hasOwnProperty.call(testEnv, 'VERCEL_URL')
      ? testEnv.VERCEL_URL
      : process.env.VERCEL_URL;
    if (!isTrustedPreviewHost(rawVercelUrl)) {
      return res.status(503).json({
        error: 'Preview checkout is unavailable because its deployment URL is not configured safely.',
        code: 'ERR_PREVIEW_RETURN_URL_INVALID'
      });
    }
    const rawBranchUrl = Object.prototype.hasOwnProperty.call(testEnv, 'VERCEL_BRANCH_URL')
      ? testEnv.VERCEL_BRANCH_URL
      : process.env.VERCEL_BRANCH_URL;
    const hasBranchUrl = rawBranchUrl !== undefined && rawBranchUrl !== null && String(rawBranchUrl).trim() !== '';
    if (hasBranchUrl && !isTrustedPreviewHost(rawBranchUrl)) {
      return res.status(503).json({
        error: 'Preview checkout is unavailable because its branch URL is not configured safely.',
        code: 'ERR_PREVIEW_RETURN_URL_INVALID'
      });
    }
    const deploymentOrigin = `https://${rawVercelUrl.toLowerCase()}`;
    const branchOrigin = hasBranchUrl ? `https://${rawBranchUrl.toLowerCase()}` : null;
    let normalizedRequestOrigin = '';
    try {
      normalizedRequestOrigin = requestOrigin ? new URL(requestOrigin).origin.toLowerCase() : '';
    } catch {
      normalizedRequestOrigin = '';
    }
    previewWebBaseUrl = (branchOrigin && normalizedRequestOrigin === branchOrigin)
      ? branchOrigin
      : deploymentOrigin;
  }

  // 5b. Fail-closed Authoritative Legal & Release Eligibility Gate (Work Package A).
  // Never reuse pending orders, touch referral credits, or contact Cashfree unless
  // current persisted Will + Evaluation + Gate B release governance all pass.
  const effectiveEligibilityEnv = Object.keys(testEnv).length > 0 ? { ...process.env, ...testEnv } : process.env;
  const eligibility = await verifyCheckoutEligibility({
    db: effectiveDb,
    auth,
    willId: cleanWillId,
    evaluationId,
    env: effectiveEligibilityEnv,
    releaseGovernanceConfig: effectiveTestDeps.releaseGovernanceConfig
  });
  if (!eligibility || eligibility.eligible !== true) {
    console.warn(`[Checkout Eligibility Blocked] requestId=${requestId}, uid=${auth.uid}, willId=${cleanWillId}, evaluationId=${evaluationId}, code=${eligibility?.code}`);
    return res.status(eligibility?.httpStatus || 403).json({
      error: eligibility?.error || 'Will is not eligible for checkout.',
      code: eligibility?.code || 'ERR_CANNOT_GENERATE_WILL',
      blockerCode: eligibility?.blockerCode || eligibility?.code || 'ERR_CANNOT_GENERATE_WILL',
      reasonCode: eligibility?.reasonCode || null,
      canGenerateWill: eligibility?.canGenerateWill === true,
      nonGoaReleaseApproved: eligibility?.nonGoaReleaseApproved === true,
      eligibleForCheckout: false,
      jurisdictionStatus: eligibility?.jurisdictionStatus || null,
      ...(eligibility?.alreadyPaid === true ? { alreadyPaid: true } : {}),
      ...(eligibility?.orderId ? { orderId: eligibility.orderId } : {}),
      ...(eligibility?.details !== undefined ? { details: eligibility.details } : {})
    });
  }

  // 6. Create New Order & Bind to Will
  let createdOrderId = null;
  let cashfreeRequestStarted = false;
  let cashfreeOrderCreated = false;
  try {
    const orderId = 'SW_' + require('crypto').randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
    createdOrderId = orderId;
    const productionAppBaseUrl = 'https://www.smartwillindia.in';
    const webAppBaseUrl = previewWebBaseUrl || productionAppBaseUrl;
    const returnUrl = isAndroid
      ? `${productionAppBaseUrl}/pay.html?order_id={order_id}`
      : `${webAppBaseUrl}/app.html?order_id={order_id}`;

    let referredBy = null;

    try {
      const userDoc = await effectiveDb.collection('users').doc(auth.uid).get();
      if (userDoc.exists) {
        const userData = userDoc.data() || {};
        if (userData.referredBy && userData.referredBy !== auth.uid) {
          referredBy = userData.referredBy;
        }
      }
    } catch (err) {
      console.error(`[Referral Attribution Failure] requestId=${requestId}, error=${err.message}`);
      return res.status(503).json({ error: 'Unable to verify payment terms. Please retry.', code: 'ERR_ORDER_TERMS_LOOKUP_FAILED' });
    }

    // Reuse any active pending order for this exact user + Will, regardless
    // of whether it was created at full price or with a referral discount.
    if (!isAndroid) {
      try {
        const ordersCollection = effectiveDb.collection('orders');
        // Preserve the existing composite-index shape while checking both
        // supported payable prices before the reservation transaction.
        const [discountedOrdersSnap, fullPriceOrdersSnap] = await Promise.all([
          ordersCollection.where('uid', '==', auth.uid)
            .where('status', '==', 'PENDING')
            .where('willId', '==', cleanWillId)
            .where('amount', '==', targetBasePrice - 50)
            .where('currency', '==', 'INR')
            .limit(3).get(),
          ordersCollection.where('uid', '==', auth.uid)
            .where('status', '==', 'PENDING')
            .where('willId', '==', cleanWillId)
            .where('amount', '==', targetBasePrice)
            .where('currency', '==', 'INR')
            .limit(3).get()
        ]);
        const existingOrderDocs = [
          ...(discountedOrdersSnap.docs || []),
          ...(fullPriceOrdersSnap.docs || [])
        ];

        for (const doc of existingOrderDocs) {
          const order = doc.data() || {};
          // A PENDING Cashfree order remains potentially payable until a
          // server-side verification/reconciliation marks it terminal. Do not
          // use elapsed time alone to authorize a second checkout.
          if (order.cashfreeSessionId) {
            console.log(`[Idempotency Match] Reusing active pending order. requestId=${requestId}, uid=${auth.uid}, orderId=${doc.id}`);
            return res.status(200).json({
              payment_session_id: order.cashfreeSessionId,
              order_id: doc.id,
              reused: true,
              cfMode,
              eligibleForCheckout: true,
              evaluationId: order.evaluationId || eligibility.evaluationId
            });
          }
          return res.status(409).json({
            error: 'An order for this Will is still being initialized. Please retry shortly.',
            code: 'ERR_ORDER_INITIALIZATION_IN_PROGRESS'
          });
        }
      } catch (idempotencyErr) {
        console.error(`[Idempotency Failure] requestId=${requestId}, error=${idempotencyErr.message}`);
        return res.status(503).json({ error: 'Order service temporarily unavailable. Please retry.', code: 'ERR_ORDER_LOOKUP_FAILED' });
      }
    }

    const admin = require('firebase-admin');
    const canQueryAdminAuth = Boolean(effectiveTestDeps.authAdmin) ||
      (admin.apps.length > 0 && typeof admin.auth === 'function' &&
        (Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST) ||
          runtimeVercelEnv === 'preview' ||
          runtimeVercelEnv === 'production'));
    const authAdminClient = effectiveTestDeps.authAdmin || (canQueryAdminAuth ? admin.auth() : null);
    const finalEmail = await resolveOrderEmailFromAuth(auth, authAdminClient);

    const serverTimestamp = (admin.firestore && admin.firestore.FieldValue && admin.firestore.FieldValue.serverTimestamp)
      ? admin.firestore.FieldValue.serverTimestamp()
      : Date.now();
    const orderRef = effectiveDb.collection('orders').doc(orderId);
    const creditRef = effectiveDb.collection('referralCredits').doc(auth.uid);
    const evalRef = effectiveDb.collection('wills').doc(cleanWillId).collection('evaluations').doc(eligibility.evaluationId);
    // Web checkout idempotency is independent of referral-credit availability.
    // A SHA-256 key avoids unsafe Firestore document-ID characters and keeps
    // the reservation deterministic for this authenticated user + Will.
    const orderReservationId = require('crypto').createHash('sha256')
      .update(`${auth.uid}\0${cleanWillId}`)
      .digest('hex');
    const orderReservationRef = !isAndroid
      ? effectiveDb.collection('orderReservations').doc(orderReservationId)
      : null;

    let creditRedeemed = 0;
    let expectedAmount = targetBasePrice;

    // Atomically reserve the one available referral-credit redemption, bind the
    // authoritative evaluation to this orderId, and persist the order. Firestore
    // retries this callback on conflicting concurrent reservations, so only one
    // order can own creditPendingOrderId or bind a given evaluationId.
    try {
      const reservationResult = await effectiveDb.runTransaction(async (t) => {
        const creditDoc = await t.get(creditRef);
        const evalDoc = await t.get(evalRef);
        const creditData = creditDoc.exists ? (creditDoc.data() || {}) : {};

        if (!evalDoc || !evalDoc.exists) {
          return { kind: 'evaluation_not_found' };
        }
        const txEvalData = evalDoc.data() || {};
        if (txEvalData.evaluationId !== eligibility.evaluationId ||
            txEvalData.userId !== auth.uid ||
            txEvalData.willId !== cleanWillId) {
          return { kind: 'evaluation_owner_mismatch' };
        }
        // Single server repayment gate: run BEFORE evaluation_already_bound so
        // paid users with remaining slots receive ERR_WILL_ALREADY_PAID (unlocking
        // Download instead of Checkout Paused) and broken PAID records fail closed.
        const repaymentCheck = await evaluateRepaymentEligibility(effectiveDb, {
          uid: auth.uid,
          willId: cleanWillId,
          tx: t
        });
        if (!repaymentCheck.allowed) {
          return { kind: 'repayment_blocked', repaymentCheck };
        }

        const boundOrderId = (txEvalData.orderId !== undefined && txEvalData.orderId !== null)
          ? String(txEvalData.orderId).trim()
          : '';
        const boundCheckoutOrderId = (txEvalData.checkoutOrderId !== undefined && txEvalData.checkoutOrderId !== null)
          ? String(txEvalData.checkoutOrderId).trim()
          : '';
        if (boundCheckoutOrderId) {
          return { kind: 'evaluation_already_bound', boundOrderId: boundCheckoutOrderId };
        }
        const exhaustedPaidIds = Array.isArray(repaymentCheck.exhaustedValidPaidOrderIds)
          ? repaymentCheck.exhaustedValidPaidOrderIds
          : [];
        const isExhaustedPaidRebind = Boolean(boundOrderId && exhaustedPaidIds.includes(boundOrderId));
        if (boundOrderId && !isExhaustedPaidRebind) {
          return { kind: 'evaluation_already_bound', boundOrderId };
        }

        // First serialize web checkouts for the exact user + Will. This lock
        // exists even when referral credit is zero or below the redemption
        // threshold, unlike creditPendingOrderId.
        if (orderReservationRef) {
          const orderReservationDoc = await t.get(orderReservationRef);
          if (orderReservationDoc.exists) {
            const orderReservation = orderReservationDoc.data() || {};
            const pendingOrderId = orderReservation.pendingOrderId;
            if (typeof pendingOrderId !== 'string' || !pendingOrderId) {
              return { kind: 'conflict', orderId: null };
            }

            const pendingOrderDoc = await t.get(effectiveDb.collection('orders').doc(pendingOrderId));
            if (pendingOrderDoc.exists) {
              const pendingOrder = pendingOrderDoc.data() || {};
              if (pendingOrder.uid !== auth.uid || pendingOrder.willId !== cleanWillId) {
                return { kind: 'conflict', orderId: pendingOrderId };
              }
              if (pendingOrder.status === 'PENDING') {
                if (Number(pendingOrder.creditRedeemed) > 0 && creditData.creditPendingOrderId !== pendingOrderId) {
                  return { kind: 'conflict', orderId: pendingOrderId };
                }
                if (pendingOrder.cashfreeSessionId) {
                  return {
                    kind: 'reused',
                    orderId: pendingOrderId,
                    paymentSessionId: pendingOrder.cashfreeSessionId,
                    evaluationId: pendingOrder.evaluationId || null
                  };
                }
                return { kind: 'initializing', orderId: pendingOrderId };
              }
              if (!TERMINAL_ORDER_STATUSES.has(pendingOrder.status)) {
                // Unknown/nonterminal states fail closed: never create a
                // second payable checkout while the old order is unresolved.
                return { kind: 'conflict', orderId: pendingOrderId };
              }
            }
            // Missing order or a known terminal order: this reservation is
            // no longer payable and may be replaced by the new transaction.
          }
        }

        const currentReservationId = creditData.creditPendingOrderId || null;

        let reservedOrderDoc = null;
        if (currentReservationId) {
          reservedOrderDoc = await t.get(effectiveDb.collection('orders').doc(currentReservationId));
        }

        let reservationActive = false;
        let clearStaleReservation = false;
        if (currentReservationId && reservedOrderDoc && reservedOrderDoc.exists) {
          const reservedOrder = reservedOrderDoc.data() || {};
          if (reservedOrder.status === 'PENDING') {
            reservationActive = true;
            if (reservedOrder.willId === cleanWillId && reservedOrder.uid === auth.uid) {
              if (orderReservationRef) {
                t.set(orderReservationRef, {
                  uid: auth.uid,
                  willId: cleanWillId,
                  pendingOrderId: currentReservationId,
                  updatedAt: serverTimestamp
                }, { merge: true });
              }
              if (reservedOrder.cashfreeSessionId) {
                return {
                  kind: 'reused',
                  orderId: currentReservationId,
                  paymentSessionId: reservedOrder.cashfreeSessionId,
                  evaluationId: reservedOrder.evaluationId || null
                };
              }
              return { kind: 'initializing', orderId: currentReservationId };
            }
          } else if (TERMINAL_ORDER_STATUSES.has(reservedOrder.status)) {
            clearStaleReservation = true;
          } else {
            // Unknown states are treated as active to avoid releasing credit
            // while an order may still be payable.
            reservationActive = true;
          }
        } else if (currentReservationId) {
          // A pointer to a missing order cannot represent a payable order.
          clearStaleReservation = true;
        }

        // These values MUST be initialized inside every transaction attempt.
        // Firestore may rerun this callback after contention.
        let attemptCreditRedeemed = 0;
        let attemptExpectedAmount = targetBasePrice;

        if (!reservationActive || clearStaleReservation) {
          ({
            creditRedeemed: attemptCreditRedeemed,
            expectedAmount: attemptExpectedAmount
          } = calculateReferralDiscount(
            Number(creditData.balance) || 0,
            targetBasePrice
          ));
        }

        t.set(orderRef, {
          orderId,
          uid: auth.uid,
          willId: cleanWillId,
          evaluationId: eligibility.evaluationId,
          jurisdictionStatus: eligibility.jurisdictionStatus,
          email: finalEmail,
          amount: attemptExpectedAmount,
          expectedAmount: attemptExpectedAmount,
          plan: plan || 'standard',
          creditRedeemed: attemptCreditRedeemed,
          referredBy,
          currency: 'INR',
          status: 'PENDING',
          createdAt: serverTimestamp,
          cashfreeSessionId: null
        });

        if (isExhaustedPaidRebind) {
          // Preserve evalRef.orderId pointing to the settled exhausted order for old PDF
          // re-downloads while atomically locking checkoutOrderId to prevent replay/races.
          t.update(evalRef, {
            checkoutOrderId: orderId,
            checkoutOrderBoundAt: serverTimestamp
          });
        } else {
          t.update(evalRef, {
            orderId,
            orderBoundAt: serverTimestamp
          });
        }

        if (attemptCreditRedeemed > 0 || clearStaleReservation) {
          t.set(creditRef, {
            creditPendingOrderId:
              attemptCreditRedeemed > 0 ? orderId : null
          }, { merge: true });
        }

        if (orderReservationRef) {
          t.set(orderReservationRef, {
            uid: auth.uid,
            willId: cleanWillId,
            pendingOrderId: orderId,
            updatedAt: serverTimestamp
          }, { merge: true });
        }

        return {
          kind: 'created',
          orderId,
          creditRedeemed: attemptCreditRedeemed,
          expectedAmount: attemptExpectedAmount
        };
      });

      if (reservationResult.kind === 'repayment_blocked') {
        createdOrderId = null;
        const rc = reservationResult.repaymentCheck;
        return res.status(rc.httpStatus || 409).json({
          error: rc.message,
          code: rc.code,
          blockerCode: rc.code,
          ...(rc.orderId ? { alreadyPaid: true, orderId: rc.orderId } : {}),
          canGenerateWill: true,
          eligibleForCheckout: false
        });
      }
      if (reservationResult.kind === 'evaluation_already_bound') {
        createdOrderId = null;
        return res.status(409).json({
          error: 'This legal evaluation is already bound to another order. Please re-verify your Will before starting a new payment.',
          code: 'ERR_EVALUATION_ALREADY_BOUND_TO_ORDER',
          blockerCode: 'ERR_EVALUATION_ALREADY_BOUND_TO_ORDER',
          canGenerateWill: false,
          nonGoaReleaseApproved: false,
          eligibleForCheckout: false
        });
      }
      if (reservationResult.kind === 'evaluation_owner_mismatch') {
        createdOrderId = null;
        return res.status(403).json({
          error: 'Legal evaluation record does not match your account or target Will.',
          code: 'ERR_EVALUATION_OWNER_MISMATCH',
          blockerCode: 'ERR_EVALUATION_OWNER_MISMATCH',
          canGenerateWill: false,
          nonGoaReleaseApproved: false,
          eligibleForCheckout: false
        });
      }
      if (reservationResult.kind === 'evaluation_not_found') {
        createdOrderId = null;
        return res.status(409).json({
          error: 'Authoritative legal evaluation record was not found. Please re-verify your Will before payment.',
          code: 'ERR_EVALUATION_NOT_FOUND',
          blockerCode: 'ERR_EVALUATION_NOT_FOUND',
          canGenerateWill: false,
          nonGoaReleaseApproved: false,
          eligibleForCheckout: false
        });
      }
      if (reservationResult.kind === 'reused') {
        createdOrderId = null;
        return res.status(200).json({
          payment_session_id: reservationResult.paymentSessionId,
          order_id: reservationResult.orderId,
          reused: true,
          cfMode,
          eligibleForCheckout: true,
          evaluationId: reservationResult.evaluationId || eligibility.evaluationId
        });
      }
      if (reservationResult.kind === 'initializing') {
        createdOrderId = null;
        return res.status(409).json({
          error: 'An order for this Will is still being initialized. Please retry shortly.',
          code: 'ERR_ORDER_INITIALIZATION_IN_PROGRESS'
        });
      }
      if (reservationResult.kind === 'conflict') {
        createdOrderId = null;
        console.error(`[Order Reservation Conflict] requestId=${requestId}, uid=${auth.uid}, willId=${cleanWillId}, orderId=${reservationResult.orderId || 'unknown'}`);
        return res.status(409).json({
          error: 'An existing checkout for this Will could not be safely verified. Please contact support before creating another payment.',
          code: 'ERR_ORDER_RESERVATION_CONFLICT'
        });
      }
      creditRedeemed = reservationResult.creditRedeemed;
      expectedAmount = reservationResult.expectedAmount;
    } catch (persistErr) {
      console.error(`[Order Persistence Failure] requestId=${requestId}, uid=${auth.uid}, error=${persistErr.message}`);
      return res.status(503).json({ error: 'Order could not be initialized in database. Please retry.', code: 'ERR_ORDER_PERSISTENCE_FAILED' });
    }

    // Call Cashfree API with confirmed persisted order
    const payload = {
      order_id: orderId,
      order_amount: expectedAmount,
      order_currency: 'INR',
      customer_details: {
        customer_id: auth.uid,
        customer_name: customerName,
        ...(finalEmail ? { customer_email: finalEmail } : {}),
        customer_phone: customerPhone
      },
      order_meta: {
        return_url: returnUrl
      }
    };

    cashfreeRequestStarted = true;
    const cfResponse = await effectiveFetch(`${cashfree.baseUrl}/pg/orders`, {
      method: 'POST',
      headers: {
        'x-client-id': cashfree.appId,
        'x-client-secret': cashfree.secretKey,
        'x-api-version': '2023-08-01',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!cfResponse.ok) {
      const cfResult = await cfResponse.json().catch(() => ({}));
      const failureReason = cfResult.message || 'Payment gateway initialization failed';
      console.error(`[Cashfree Error] requestId=${requestId}, uid=${auth.uid}, status=${cfResponse.status}, message=${failureReason}`);

      // A 4xx response is a definitive rejection. A 5xx response may be
      // ambiguous (Cashfree could have created the order before failing), so
      // retain the PENDING order and credit reservation for reconciliation.
      if (Number(cfResponse.status) < 500) {
        await releaseFailedOrderReservation(effectiveDb, admin, orderId, auth.uid, failureReason);
      } else {
        console.error(`[Cashfree Outcome Unknown] Retaining order and referral reservation for reconciliation. orderId=${orderId}`);
      }
      createdOrderId = null;
      return res.status(cfResponse.status || 400).json({ error: 'Payment gateway initialization failed. Please try again or contact support.' });
    }

    // Once Cashfree has accepted the request, any response parsing or
    // Firestore session-update failure must not release the credit: the
    // external order may already be payable.
    cashfreeOrderCreated = true;
    const cfResult = await cfResponse.json();

    console.log(`[Order Created] requestId=${requestId}, uid=${auth.uid}, orderId=${orderId}, willId=${cleanWillId}, evaluationId=${eligibility.evaluationId}, expectedAmount=${expectedAmount}, creditRedeemed=${creditRedeemed}, referredBy=${referredBy}`);

    // Update pending order with confirmed Cashfree session ID
    await effectiveDb.collection('orders').doc(orderId).update({
      cashfreeSessionId: cfResult.payment_session_id
    });

    return res.status(200).json({
      payment_session_id: cfResult.payment_session_id,
      order_id: cfResult.order_id,
      cfMode,
      eligibleForCheckout: true,
      evaluationId: eligibility.evaluationId
    });
  } catch (error) {
    if (createdOrderId && !cashfreeRequestStarted) {
      try {
        const admin = require('firebase-admin');
        await releaseFailedOrderReservation(effectiveDb, admin, createdOrderId, auth.uid, error.message || 'Payment gateway initialization failed');
      } catch (cleanupError) {
        console.error(`[Order Reservation Cleanup Failure] requestId=${requestId}, orderId=${createdOrderId}, error=${cleanupError.message}`);
      }
    }
    if (createdOrderId && cashfreeRequestStarted && !cashfreeOrderCreated) {
      console.error(`[Cashfree Outcome Unknown] Retaining pending order and referral reservation. requestId=${requestId}, orderId=${createdOrderId}`);
    }
    console.error(`[Serverless Exception] requestId=${requestId}, uid=${auth.uid}, error=${error.message}`);
    return res.status(500).json({ error: 'Internal server error processing payment request.' });
  }
};

async function releaseFailedOrderReservation(db, admin, orderId, payerUid, reason) {
  const orderRef = db.collection('orders').doc(orderId);
  const creditRef = db.collection('referralCredits').doc(payerUid);
  await db.runTransaction(async (t) => {
    const orderDoc = await t.get(orderRef);
    if (!orderDoc.exists) return;
    const order = orderDoc.data() || {};
    let creditDoc = null;
    if (Number(order.creditRedeemed) > 0) {
      creditDoc = await t.get(creditRef);
    }
    let orderReservationDoc = null;
    if (order.willId) {
      const reservationId = require('crypto').createHash('sha256')
        .update(`${payerUid}\0${order.willId}`)
        .digest('hex');
      orderReservationDoc = await t.get(db.collection('orderReservations').doc(reservationId));
    }
    let evalRef = null;
    let evalDoc = null;
    if (order.willId && order.evaluationId) {
      evalRef = db.collection('wills').doc(order.willId).collection('evaluations').doc(order.evaluationId);
      evalDoc = await t.get(evalRef);
    }
    if (order.status !== 'PENDING') return;
    t.update(orderRef, {
      status: 'FAILED',
      failureReason: reason || 'Payment gateway initialization failed',
      failedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    if (creditDoc && creditDoc.exists && (creditDoc.data() || {}).creditPendingOrderId === orderId) {
      t.update(creditRef, { creditPendingOrderId: null });
    }
    if (orderReservationDoc && orderReservationDoc.exists &&
        (orderReservationDoc.data() || {}).pendingOrderId === orderId) {
      t.delete(db.collection('orderReservations').doc(
        require('crypto').createHash('sha256').update(`${payerUid}\0${order.willId}`).digest('hex')
      ));
    }
    if (evalRef && evalDoc && evalDoc.exists) {
      const evData = evalDoc.data() || {};
      if (evData.orderId === orderId) {
        t.update(evalRef, {
          orderId: null,
          lastFailedOrderId: orderId,
          orderReleasedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      } else if (evData.checkoutOrderId === orderId) {
        t.update(evalRef, {
          checkoutOrderId: null,
          lastFailedOrderId: orderId,
          orderReleasedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }
  });
}

/**
 * Resolve the Cashfree browser SDK mode from the validated server configuration.
 * Local/test development intentionally uses the Sandbox SDK.
 */
function resolveCashfreeCheckoutMode(config) {
  if (!config || typeof config !== 'object') return null;

  if (config.environment === 'production' &&
      config.baseUrl === 'https://api.cashfree.com') {
    return 'production';
  }

  if ((config.environment === 'sandbox' || config.environment === 'development') &&
      config.baseUrl === 'https://sandbox.cashfree.com') {
    return 'sandbox';
  }

  return null;
}

module.exports.resolveCashfreeCheckoutMode = resolveCashfreeCheckoutMode;