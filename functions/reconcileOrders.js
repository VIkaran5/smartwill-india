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
const { isCashfreeOrderPaymentValid, resolveCashfreeOrderStatus } = require('./cashfreePayment.cjs');

if (!admin.apps.length) { admin.initializeApp(); }
const db = admin.firestore();

const STALE_THRESHOLD_MS = 30 * 60 * 1000; // 30 minutes
const MAX_PER_RUN = 50; // cost + rate-limit protection

exports.reconcileOrders = functions.pubsub
  .schedule('every 60 minutes')
  .onRun(async (context) => {
    const runId = `reconcile_${Date.now()}`;
    console.log(`[Reconcile Start] runId=${runId}`);

    const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - STALE_THRESHOLD_MS);

    let staleSnap;
    try {
      staleSnap = await db.collection('orders')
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
      return null;
    }

    console.log(`[Reconcile] ${staleSnap.size} stale order(s). runId=${runId}`);

    // Use same env var names as middleware.js
    const appId = process.env.CASHFREE_CLIENT_ID || process.env.CASHFREE_APP_ID;
    const secretKey = process.env.CASHFREE_SECRET_KEY;
    if (!appId || !secretKey) {
      console.error('[Reconcile] Missing Cashfree credentials (CASHFREE_APP_ID / CASHFREE_SECRET_KEY)');
      return null;
    }

    const results = { reconciled: 0, failed: 0, skipped: 0 };

    for (const doc of staleSnap.docs) {
      const orderId = doc.id;
      const orderData = doc.data();

      try {
        const cfRes = await fetch(`https://api.cashfree.com/pg/orders/${orderId}`, {
          method: 'GET',
          headers: {
            'x-client-id': appId,
            'x-client-secret': secretKey,
            'x-api-version': '2023-08-01',
            'Content-Type': 'application/json'
          }
        });

        if (!cfRes.ok) {
          if (cfRes.status === 404) {
            // A confirmed Cashfree 404 means no gateway order exists. Mark
            // the stale local order terminal and release only its own credit
            // reservation in the same transaction.
            const orderRef = db.collection('orders').doc(orderId);
            const auditRef = db.collection('auditLogs').doc(`reconcile_${orderId}`);
            const creditParams = {
              payerUid: orderData.uid,
              referredBy: orderData.referredBy || null,
              creditRedeemed: orderData.creditRedeemed || 0,
              isPaid: false
            };
            const didReconcile = await db.runTransaction(async (t) => {
              const fresh = await t.get(orderRef);
              if (!fresh.exists || fresh.data().status !== 'PENDING') return false;
              const { payerCreditDoc, referrerCreditDoc } = await fetchCreditDocs(t, db, creditParams);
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
              applyCreditWrites(t, db, admin, {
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

        const orderRef = db.collection('orders').doc(orderId);
        const auditRef = db.collection('auditLogs').doc(`reconcile_${orderId}`);

        const creditParams = {
          payerUid: orderData.uid,
          referredBy: orderData.referredBy || null,
          creditRedeemed: orderData.creditRedeemed || 0,
          isPaid
        };

        // Single transaction: status update + referral credit are one atomic commit.
        // Transaction ordering strictly enforced: ALL reads first, then ALL writes.
        await db.runTransaction(async (t) => {
          // ── PHASE 1: ALL READS ──────────────────────────────────────────
          const fresh = await t.get(orderRef);
          // Guard: client-pull (verify-payment.js) may have resolved this
          // concurrently. If status is no longer PENDING, skip silently.
          if (!fresh.exists || fresh.data().status !== 'PENDING') return;

          // Pre-fetch whichever credit docs the write phase will need
          const { payerCreditDoc, referrerCreditDoc } = await fetchCreditDocs(t, db, creditParams);

          // ── PHASE 2: ALL WRITES ─────────────────────────────────────────
          t.update(orderRef, {
            status: finalStatus,
            amount_paid: Number(cfData.order_amount),
            currency: cfData.order_currency,
            cashfreeOrderId: cfData.order_id || null,
            cashfreeCustomerId: cfData.customer_details?.customer_id || null,
            verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
            reconciledAt: admin.firestore.FieldValue.serverTimestamp(),
            paidAt: isPaid ? admin.firestore.FieldValue.serverTimestamp() : null
          });

          t.set(auditRef, {
            event: `Reconciliation: ${finalStatus}`,
            orderId, runId, cashfreeStatus: cfStatus, isPaid,
            timestamp: admin.firestore.FieldValue.serverTimestamp()
          }, { merge: true });

          // Referral credit writes — same logic as verify-payment.js (primary path),
          // one implementation, two callers.
          applyCreditWrites(t, db, admin, {
            orderId, ...creditParams, payerCreditDoc, referrerCreditDoc
          });
        });

        console.log(`[Reconcile] ${orderId} -> ${finalStatus}. runId=${runId}`);
        results.reconciled++;

      } catch (err) {
        console.error(`[Reconcile] Error on ${orderId}: ${err.message}`);
        if (err.code === 'ERR_CREDIT_RESERVATION_MISMATCH') {
          await db.collection('auditLogs').doc(`credit_reservation_${orderId}`).set({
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
    return null;
  });
