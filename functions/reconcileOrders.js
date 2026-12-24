/**
 * SmartWill India - Payment Reconciliation Cloud Function
 *
 * Runs hourly to reconcile orders stuck in PENDING because the user never
 * returned to trigger client-side verification (tab closed, app crash,
 * redirect failure). This is the server-side safety net alongside the
 * client-pull primary path in verify-payment.js.
 *
 * Design notes:
 * - Status update and referral credit are in ONE transaction. If the process
 *   crashes mid-function the order stays PENDING and the next run retries both.
 * - fetchCreditDocs/applyCreditWrites are imported from api/referral-helpers.js
 *   — the single source of truth shared with verify-payment.js.
 * - Transaction ordering: ALL t.get() calls (order doc + credit docs) happen
 *   before ANY t.update()/t.set(). This satisfies the Firestore Admin SDK
 *   constraint that reads must precede writes within a transaction.
 *
 * Deploy: firebase deploy --only functions:reconcileOrders
 *
 * NOTE: The composite Firestore query (status==PENDING + createdAt<cutoff)
 * requires a composite index. On first deploy, Firestore will throw an error
 * with a direct link to create it in the Firebase console - click it once.
 */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { fetchCreditDocs, applyCreditWrites } = require('./referral-helpers');
const { dispatchOrderReceiptEmail } = require('./receiptEmail.internal.cjs');
const { createInitialVersionAllowance } = require('./willVersionLimit.internal.cjs');
const { isCashfreeOrderPaymentValid, resolveCashfreeOrderStatus } = require('./cashfreePayment.cjs');
const { getValidatedReconcileCashfreeConfig } = require('./cashfreeEnvironment.cjs');

function getReconciliationDb(overrides = {}) {
  if (overrides.db) {
    return overrides.db;
  }
  const env = overrides.env || process.env;
  const nodeEnv = String(overrides.NODE_ENV !== undefined ? overrides.NODE_ENV : (env.NODE_ENV || '')).trim().toLowerCase();
  const vercelEnv = String(overrides.VERCEL_ENV !== undefined ? overrides.VERCEL_ENV : (env.VERCEL_ENV || '')).trim().toLowerCase();
  const emulatorHost = String(overrides.FIRESTORE_EMULATOR_HOST !== undefined ? overrides.FIRESTORE_EMULATOR_HOST : (env.FIRESTORE_EMULATOR_HOST || '')).trim();
  const sdk = overrides.adminSdk || admin;

  // 1. Validate every non-empty FIRESTORE_EMULATOR_HOST before runtime-mode branches
  if (emulatorHost) {
    // Reject non-loopback hosts in every runtime mode (production, test, development, unset, etc.)
    const isLoopbackEmulator = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(emulatorHost);
    if (!isLoopbackEmulator) {
      const err = new Error('ERR_UNSAFE_EMULATOR_HOST: Local Firestore Emulator must use a loopback host.');
      err.code = 'ERR_UNSAFE_EMULATOR_HOST';
      throw err;
    }

    // Reject emulator configuration entirely in production mode
    const isProduction = nodeEnv === 'production' || vercelEnv === 'production';
    if (isProduction) {
      const err = new Error('ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION: FIRESTORE_EMULATOR_HOST is strictly forbidden in production mode.');
      err.code = 'ERR_EMULATOR_FORBIDDEN_IN_PRODUCTION';
      throw err;
    }
  }

  // 2. Test mode isolation: do NOT silently initialize real Admin SDK
  if (nodeEnv === 'test') {
    if (emulatorHost) {
      if (!sdk.apps.length) {
        sdk.initializeApp({ projectId: env.GCLOUD_PROJECT || 'smartwill-india-staging-65a7f' });
      }
      return sdk.firestore();
    }
    const err = new Error('ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE: Reconcile in test mode requires FIRESTORE_EMULATOR_HOST or an injected test double.');
    err.code = 'ERR_TEST_MODE_REQUIRES_EMULATOR_OR_DOUBLE';
    throw err;
  }

  // 3. Production / Runtime Cloud Functions invocation
  if (!sdk.apps.length) {
    sdk.initializeApp();
  }
  return sdk.firestore();
}

const STALE_THRESHOLD_MS = 30 * 60 * 1000; // 30 minutes
const MAX_PER_RUN = 50; // cost + rate-limit protection

async function runReconciliation(context = {}, overrides = {}) {
  const runId = `reconcile_${Date.now()}`;
  console.log(`[Reconcile Start] runId=${runId}`);

  // 1. Validate Cashfree environment and credentials before querying or fetching
  let cashfreeConfig;
  try {
    cashfreeConfig = getValidatedReconcileCashfreeConfig(
      overrides.env || process.env,
      overrides.cashfree || {}
    );
  } catch (configErr) {
    console.error(`[Reconcile] Cashfree configuration invalid: ${configErr.message}`);
    return {
      error: configErr.message,
      code: configErr.code || 'ERR_CASHFREE_CONFIG_INVALID',
      runId,
      results: { reconciled: 0, failed: 0, skipped: 0 }
    };
  }

  let effectiveDb;
  try {
    effectiveDb = getReconciliationDb(overrides);
  } catch (dbErr) {
    console.error(`[Reconcile] Database resolution failed: ${dbErr.message}`);
    return {
      error: dbErr.message,
      code: dbErr.code || 'ERR_DB_INIT_FAILED',
      runId,
      results: { reconciled: 0, failed: 0, skipped: 0 }
    };
  }
  const effectiveFetch = overrides.fetch || global.fetch || fetch;

  const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - STALE_THRESHOLD_MS);

  let staleSnap;
  try {
    staleSnap = await effectiveDb.collection('orders')
      .where('status', '==', 'PENDING')
      .where('createdAt', '<', cutoff)
      .limit(MAX_PER_RUN)
      .get();
  } catch (err) {
    console.error(`[Reconcile] Query failed: ${err.message}`);
    return null;
  }

  if (staleSnap.empty) {
    console.log(`[Reconcile] No stale orders. runId=${runId}`);
    return { runId, results: { reconciled: 0, failed: 0, skipped: 0 } };
  }

  console.log(`[Reconcile] ${staleSnap.size} stale order(s). runId=${runId}`);

  const results = { reconciled: 0, failed: 0, skipped: 0 };

  for (const doc of staleSnap.docs) {
    const orderId = doc.id;
    const orderData = doc.data();

    try {
      const orderUrl = `${cashfreeConfig.baseUrl}/pg/orders/${encodeURIComponent(orderId)}`;
      const cfRes = await effectiveFetch(orderUrl, {
        method: 'GET',
        headers: {
          'x-client-id': cashfreeConfig.appId,
          'x-client-secret': cashfreeConfig.secretKey,
          'x-api-version': '2023-08-01',
          'Content-Type': 'application/json'
        }
      });

      if (!cfRes.ok) {
        if (cfRes.status === 404) {
          // A confirmed Cashfree 404 means no gateway order exists. Mark
          // the stale local order terminal and release only its own credit
          // reservation in the same transaction.
          const orderRef = effectiveDb.collection('orders').doc(orderId);
          const auditRef = effectiveDb.collection('auditLogs').doc(`reconcile_${orderId}`);
          const creditParams = {
            payerUid: orderData.uid,
            referredBy: orderData.referredBy || null,
            creditRedeemed: orderData.creditRedeemed || 0,
            isPaid: false
          };

          const didReconcile = await effectiveDb.runTransaction(async (t) => {
            const fresh = await t.get(orderRef);
            if (!fresh.exists || fresh.data().status !== 'PENDING') return false;
            const { payerCreditDoc, referrerCreditDoc } = await fetchCreditDocs(t, effectiveDb, creditParams);
            t.update(orderRef, {
              status: 'FAILED',
              failureReason: 'Cashfree order not found during reconciliation',
              verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
              reconciledAt: admin.firestore.FieldValue.serverTimestamp()
            });
            t.set(auditRef, {
              event: 'Reconciliation: FAILED (Cashfree order not found)',
              orderId, runId, cashfreeStatus: 'NOT_FOUND', isPaid: false,
              timestamp: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            applyCreditWrites(t, effectiveDb, admin, {
              orderId, ...creditParams, payerCreditDoc, referrerCreditDoc
            });
            return true;
          });
          if (didReconcile) {
            results.reconciled++;
            console.warn(`[Reconcile] ${orderId} -> FAILED (Cashfree 404). runId=${runId}`);
          } else {
            results.skipped++;
          }
          continue;
        }
        console.warn(`[Reconcile] Cashfree ${cfRes.status} for ${orderId} - skipping`);
        results.skipped++;
        continue;
      }

      const cfData = await cfRes.json();
      const cfStatus = cfData.order_status;

      // Cashfree still processing - not ready to close yet
      if (cfStatus === 'ACTIVE') { results.skipped++; continue; }

      // Validate Cashfree response against immutable server-created order provenance.
      const expectedAmount = Number(orderData.expectedAmount);
      const hasValidOrderTerms = Number.isFinite(expectedAmount) && expectedAmount >= 0 &&
        Number(orderData.amount) === expectedAmount && orderData.currency === 'INR';
      const isPaid = hasValidOrderTerms && isCashfreeOrderPaymentValid(cfData, {
        expectedAmount,
        userId: orderData.uid,
        orderId
      });

      const finalStatus = resolveCashfreeOrderStatus(cfData, isPaid);

      const orderRef = effectiveDb.collection('orders').doc(orderId);
      const auditRef = effectiveDb.collection('auditLogs').doc(`reconcile_${orderId}`);

      const creditParams = {
        payerUid: orderData.uid,
        referredBy: orderData.referredBy || null,
        creditRedeemed: orderData.creditRedeemed || 0,
        isPaid
      };

      // Single transaction: status update + referral credit are one atomic commit.
      // Transaction ordering strictly enforced: ALL reads first, then ALL writes.
      await effectiveDb.runTransaction(async (t) => {
        // ── PHASE 1: ALL READS ──────────────────────────────────────────
        const fresh = await t.get(orderRef);
        // Guard: client-pull (verify-payment.js) may have resolved this
        // concurrently. If status is no longer PENDING, skip silently.
        if (!fresh.exists || fresh.data().status !== 'PENDING') return;

        // Pre-fetch whichever credit docs the write phase will need
        const creditDocs = await fetchCreditDocs(t, effectiveDb, creditParams);
        const { payerCreditDoc } = creditDocs;

        // ── PHASE 2: ALL WRITES ─────────────────────────────────────────
        const reconcileOrderUpdate = {
          status: finalStatus,
          amount_paid: Number(cfData.order_amount),
          currency: cfData.order_currency,
          cashfreeOrderId: cfData.order_id || null,
          cashfreeCustomerId: cfData.customer_details?.customer_id || null,
          verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
          reconciledAt: admin.firestore.FieldValue.serverTimestamp(),
          paidAt: isPaid ? admin.firestore.FieldValue.serverTimestamp() : null
        };
        const payerCreditData = (payerCreditDoc && payerCreditDoc.exists) ? (payerCreditDoc.data() || {}) : {};
        const consumeBankedVersionBonus = Boolean(isPaid && Number(payerCreditData.unusedReferralVersionBonus || 0) >= 1);
        if (isPaid) {
          reconcileOrderUpdate.receiptEmail = { status: 'PENDING', attempts: 0 };
          reconcileOrderUpdate.versionAllowance = createInitialVersionAllowance({
            referralBonusGranted: consumeBankedVersionBonus,
            referralBonusOrderId: consumeBankedVersionBonus
              ? (payerCreditData.unusedReferralVersionBonusOrderId || null)
              : null
          });
        }
        t.update(orderRef, reconcileOrderUpdate);
        if (consumeBankedVersionBonus) {
          t.set(effectiveDb.collection('referralCredits').doc(orderData.uid), {
            unusedReferralVersionBonus: 0,
            unusedReferralVersionBonusOrderId: null
          }, { merge: true });
        }

        t.set(auditRef, {
          event: `Reconciliation: ${finalStatus}`,
          orderId, runId, cashfreeStatus: cfStatus, isPaid,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

        // Referral credit writes — same logic as verify-payment.js (primary path),
        // one implementation, two callers.
        applyCreditWrites(t, effectiveDb, admin, {
          orderId, ...creditParams, ...creditDocs
        });
      });

      if (isPaid) {
        let recipientEmail = orderData.customerEmail || orderData.email || null;
        let recipientName = orderData.customerName || orderData.name || null;
        const isMissingOrPlaceholder = !recipientEmail ||
          typeof recipientEmail !== 'string' ||
          !recipientEmail.includes('@') ||
          recipientEmail.trim().toLowerCase() === 'customer@smartwill.in';
        if (isMissingOrPlaceholder && orderData.uid) {
          try {
            const authClient = overrides.authAdmin || (typeof admin.auth === 'function' ? admin.auth() : null);
            if (authClient && typeof authClient.getUser === 'function') {
              const userRecord = await authClient.getUser(orderData.uid);
              if (userRecord && typeof userRecord.email === 'string' && userRecord.email.includes('@')) {
                recipientEmail = userRecord.email;
              }
              if (!recipientName && userRecord && userRecord.displayName) {
                recipientName = userRecord.displayName;
              }
            }
          } catch (authErr) {
            console.warn(`[Reconcile Auth Lookup Warning] orderId=${orderId}, error=${authErr.message}`);
          }
        }
        await dispatchOrderReceiptEmail({
          db: effectiveDb,
          orderId,
          recipientEmail,
          recipientName,
          ...(overrides.sendEmail ? { sendEmail: overrides.sendEmail } : {})
        }).catch((emailErr) => {
          console.warn(`[Reconcile Mailer Warning] orderId=${orderId}, error=${emailErr.message}`);
        });
      }

      console.log(`[Reconcile] ${orderId} -> ${finalStatus}. runId=${runId}`);
      results.reconciled++;

    } catch (err) {
      console.error(`[Reconcile] Error on ${orderId}: ${err.message}`);
      if (err.code === 'ERR_CREDIT_RESERVATION_MISMATCH') {
        await effectiveDb.collection('auditLogs').doc(`credit_reservation_${orderId}`).set({
          event: 'Reconciliation blocked by referral credit reservation mismatch',
          orderId,
          uid: orderData.uid || null,
          code: err.code,
          runId,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true }).catch((auditError) => {
          console.error(`[Reconcile Credit Audit Failure] orderId=${orderId}, error=${auditError.message}`);
        });
      }
      results.failed++;
    }
  }

  console.log(`[Reconcile Done] runId=${runId}`, results);
  return { runId, results };
}

const scheduledFunction = functions
  .runWith({ secrets: ['RESEND_API_KEY', 'SENDER_EMAIL'] })
  .pubsub
  .schedule('every 60 minutes')
  .onRun((context) => runReconciliation(context));

// Support both Cloud Function schedule invocation and direct test invocation
scheduledFunction.run = (context = {}, overrides = {}) => runReconciliation(context, overrides);

module.exports = {
  reconcileOrders: scheduledFunction,
  runReconciliation,
  getReconciliationDb
};
