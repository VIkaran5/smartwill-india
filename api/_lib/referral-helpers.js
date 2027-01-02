'use strict';

/**
 * SmartWill India — Referral Helpers (shared module)
 *
 * This is the single source of truth for all referral financial logic.
 * Both verify-payment.js (primary path) and reconcileOrders.js (backstop)
 * use fetchCreditDocs() then applyCreditWrites() from here — no duplicate
 * implementations, and no Firestore read-after-write violations.
 *
 * ## Firestore transaction ordering rule
 * The Admin SDK requires ALL t.get() calls to complete before ANY t.update()
 * or t.set() is issued within a single runTransaction() callback.
 *
 * To enforce this, creditReferrer logic is split into two explicit phases:
 *
 *   Phase 1 — fetchCreditDocs(t, db, ...)   → reads only, no writes
 *   Phase 2 — applyCreditWrites(t, admin, ...) → writes only, no reads
 *
 * Call sites (verify-payment.js, reconcileOrders.js) must:
 *   1. Do ALL t.get() calls (order doc + credit docs via fetchCreditDocs)
 *   2. Then do ALL t.update()/t.set() calls (applyCreditWrites + their own writes)
 *
 * All pure functions are exported for direct unit testing so tests import
 * and execute the real shipped code, not hand-written reimplementations.
 */

// ─────────────────────────────────────────────────────────────
// 1. Pure predicates — safe to import in any context (tests, server)
// ─────────────────────────────────────────────────────────────

/**
 * Computes the credit discount and resulting expected amount.
 * Single source of truth — used by create-order.js and tests.
 *
 * @param {number} balance   User's current referralCredits balance
 * @param {number} basePrice Base will price (default 299)
 * @returns {{ creditRedeemed: number, expectedAmount: number }}
 */
function calculateReferralDiscount(balance = 0, basePrice = 299) {
  const creditRedeemed = balance >= 50 ? 50 : 0;
  const expectedAmount = basePrice - creditRedeemed;
  return { creditRedeemed, expectedAmount };
}

/**
 * Pure state transition for crediting a referrer.
 * Enforces deduplication via creditedOrderIds array.
 * Returns shouldCredit=false and the unchanged state if already credited.
 *
 * @param {object} existingData  Current referralCredits/{referrerUid} document data
 * @param {string} orderId       Order being credited
 * @returns {{ shouldCredit: boolean, state: object }}
 */
function processReferralRewardState(existingData = {}, orderId) {
  const credited = existingData.creditedOrderIds || [];
  if (credited.includes(orderId)) {
    return { shouldCredit: false, state: existingData };
  }
  // Option A: stop granting new ₹50 cash credits; preserve any grandfathered balance untouched.
  return {
    shouldCredit: true,
    state: {
      balance: existingData.balance || 0,
      totalEarned: existingData.totalEarned || 0,
      totalReferred: (existingData.totalReferred || 0) + 1,
      creditedOrderIds: [...credited, orderId]
    }
  };
}

/**
 * Validates referrer input for attribution.
 * Exported so attach-referral.js uses this and tests import the real logic.
 *
 * @param {string} authUid      The signed-in user's UID
 * @param {string} referrerUid  The candidate referrer UID
 * @returns {boolean}
 */
function validateReferrerInput(authUid, referrerUid) {
  if (!referrerUid || typeof referrerUid !== 'string' || !referrerUid.trim()) return false;
  if (referrerUid.trim() === authUid) return false; // self-referral forbidden
  return true;
}

/**
 * Checks whether a localStorage referral entry is valid and not expired.
 * Mirrors the expiry logic in js/services/referral.js getActiveReferral().
 * Exported for unit testing so tests call this, not a hand-written copy.
 *
 * @param {object|null} storedData  Parsed object from localStorage (or null)
 * @param {number} currentTime      Date.now() equivalent
 * @returns {boolean}
 */
function isReferralStorageActive(storedData, currentTime) {
  if (!storedData || !storedData.ref || !storedData.expiresAt) return false;
  return currentTime < storedData.expiresAt;
}

// ─────────────────────────────────────────────────────────────
// 2. Two-phase transaction helpers
//    Phase 1: reads only  — fetchCreditDocs()
//    Phase 2: writes only — applyCreditWrites()
//
// Call sites must call fetchCreditDocs() before any t.update()/t.set(),
// then pass the returned docs into applyCreditWrites() after all other reads.
// ─────────────────────────────────────────────────────────────

/**
 * PHASE 1 — READ ONLY. No writes issued.
 *
 * Fetches whichever referralCredits documents the write phase will need,
 * so the caller can complete all t.get() calls before issuing any writes.
 *
 * @param {object} t            Firestore transaction object
 * @param {object} db           Firestore admin instance
 * @param {string} payerUid     UID of the paying user
 * @param {string|null} referredBy  UID of the referrer (null if none)
 * @param {number} creditRedeemed   Amount payer is redeeming (0 if none)
 * @param {boolean} isPaid      Whether payment was confirmed PAID
 * @returns {Promise<{ payerCreditDoc, referrerCreditDoc }>}
 *   payerCreditDoc    — DocumentSnapshot or null (null when no read needed)
 *   referrerCreditDoc — DocumentSnapshot or null (null when no read needed)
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

function isValidSettledOrderForBonus(order, { expectedUid, orderId }) {
  if (!order || typeof order !== 'object') return false;
  if (!expectedUid || !orderId) return false;
  const expectedAmount = Number(order.expectedAmount);
  return Boolean(
    order.uid === expectedUid &&
    order.status === 'PAID' &&
    order.currency === 'INR' &&
    Number.isFinite(expectedAmount) && expectedAmount >= 0 &&
    Number(order.amount) === expectedAmount &&
    Number(order.amount_paid) === expectedAmount &&
    order.cashfreeOrderId === orderId &&
    order.cashfreeCustomerId === expectedUid &&
    order.paidAt &&
    order.verifiedAt
  );
}

async function fetchCreditDocs(t, db, { payerUid, referredBy, creditRedeemed, isPaid }) {
  let payerCreditDoc = null;
  let referrerCreditDoc = null;
  let referrerPaidOrdersSnap = null;
  let payerPriorReferredOrdersSnap = null;

  if (isPaid) {
    payerCreditDoc = await t.get(db.collection('referralCredits').doc(payerUid));
    if (referredBy && referredBy !== payerUid) {
      referrerCreditDoc = await t.get(db.collection('referralCredits').doc(referredBy));
      const ordersCol = db.collection('orders');
      if (ordersCol && typeof ordersCol.where === 'function') {
        referrerPaidOrdersSnap = await t.get(
          ordersCol.where('uid', '==', referredBy).where('status', '==', 'PAID')
        );
        payerPriorReferredOrdersSnap = await t.get(
          ordersCol
            .where('uid', '==', payerUid)
            .where('referredBy', '==', referredBy)
            .where('status', '==', 'PAID')
        );
      }
    }
  } else {
    // Failed/cancelled: only need payer doc to clear the pending intent marker
    if (creditRedeemed > 0) {
      payerCreditDoc = await t.get(db.collection('referralCredits').doc(payerUid));
    }
  }

  return {
    payerCreditDoc,
    referrerCreditDoc,
    referrerPaidOrdersSnap,
    payerPriorReferredOrdersSnap
  };
}

/**
 * PHASE 2 — WRITE ONLY. No t.get() calls. Must be called after all reads.
 *
 * Issues all referral-related t.update()/t.set() operations using the
 * pre-fetched document snapshots from fetchCreditDocs().
 *
 * @param {object} t                  Firestore transaction object
 * @param {object} db                 Firestore admin instance
 * @param {object} admin              firebase-admin module
 * @param {string} orderId            The order being processed
 * @param {string} payerUid           UID of the paying user
 * @param {string|null} referredBy    UID of the referrer (null if none)
 * @param {number} creditRedeemed     Amount payer is redeeming (0 if none)
 * @param {boolean} isPaid            Whether payment was confirmed PAID
 * @param {object|null} payerCreditDoc     Pre-fetched payer credit snapshot
 * @param {object|null} referrerCreditDoc  Pre-fetched referrer credit snapshot
 * @param {object|null} referrerPaidOrdersSnap       Pre-fetched referrer PAID orders snapshot
 * @param {object|null} payerPriorReferredOrdersSnap Pre-fetched payer prior referred PAID orders snapshot
 */
function applyCreditWrites(t, db, admin, {
  orderId, payerUid, referredBy, creditRedeemed, isPaid,
  payerCreditDoc, referrerCreditDoc,
  referrerPaidOrdersSnap = null,
  payerPriorReferredOrdersSnap = null
}) {
  if (isPaid) {
    // 1. Deduct redeemed credit only when this exact order owns the
    // reservation. Never clamp an insufficient balance to zero: that would
    // let multiple discounted orders settle against one credit balance.
    if (creditRedeemed > 0) {
      const payerData = payerCreditDoc && payerCreditDoc.exists
        ? (payerCreditDoc.data() || {})
        : null;
      const curBalance = payerData ? Number(payerData.balance) : NaN;
      if (!payerData ||
          payerData.creditPendingOrderId !== orderId ||
          !Number.isFinite(curBalance) ||
          curBalance < Number(creditRedeemed)) {
        const error = new Error('Referral credit reservation does not belong to this order or the balance is insufficient.');
        error.code = 'ERR_CREDIT_RESERVATION_MISMATCH';
        throw error;
      }
      t.update(db.collection('referralCredits').doc(payerUid), {
        balance: curBalance - Number(creditRedeemed),
        creditPendingOrderId: null,
        lastRedeemedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    // 2. Reward referrer (idempotent via processReferralRewardState)
    //    Option A: stops granting new ₹50 credits (never wipes grandfathered balances).
    //    Grants at most +1 version bonus per friend's FIRST paid order (no self-referral,
    //    no legacy repeat). Applies directly to referrer's latest valid PAID order lacking
    //    a bonus in the same transaction; banks at most 1 bonus only when no eligible PAID
    //    order exists. Always stores the friend's orderId so a manual refund can revoke it.
    if (referredBy && referredBy !== payerUid && referrerCreditDoc) {
      const refData = referrerCreditDoc.exists ? referrerCreditDoc.data() : {};
      const { shouldCredit } = processReferralRewardState(refData, orderId);
      if (shouldCredit) {
        const cleanRefUid = referredBy.trim();
        const cleanPayerUid = payerUid ? payerUid.trim() : '';
        const creditedFriends = Array.isArray(refData.creditedFriendUids) ? refData.creditedFriendUids : [];
        const hasLegacyPriorCreditedOrder = Boolean(
          payerPriorReferredOrdersSnap &&
          Array.isArray(payerPriorReferredOrdersSnap.docs) &&
          payerPriorReferredOrdersSnap.docs.some((doc) => {
            if (!doc || doc.id === orderId) return false;
            const d = typeof doc.data === 'function' ? (doc.data() || {}) : {};
            return d.status === 'PAID';
          })
        );
        const friendBonusEligible = Boolean(
          cleanRefUid &&
          cleanPayerUid &&
          cleanRefUid !== cleanPayerUid &&
          !creditedFriends.includes(cleanPayerUid) &&
          !hasLegacyPriorCreditedOrder
        );

        const refUpdate = {
          totalReferred: (refData.totalReferred || 0) + 1,
          creditedOrderIds: admin.firestore.FieldValue.arrayUnion(orderId),
          lastCreditedAt: admin.firestore.FieldValue.serverTimestamp()
        };

        if (friendBonusEligible) {
          refUpdate.creditedFriendUids = admin.firestore.FieldValue.arrayUnion(cleanPayerUid);

          // Find referrer's latest valid PAID order lacking a referral bonus yet.
          let targetOrder = null;
          if (referrerPaidOrdersSnap && Array.isArray(referrerPaidOrdersSnap.docs)) {
            const candidates = [];
            for (const doc of referrerPaidOrdersSnap.docs) {
              if (!doc) continue;
              const d = typeof doc.data === 'function' ? (doc.data() || {}) : {};
              const candidateId = (d.orderId && typeof d.orderId === 'string' && d.orderId.trim())
                ? d.orderId.trim()
                : (typeof doc.id === 'string' ? doc.id.trim() : '');
              if (!isValidSettledOrderForBonus(d, { expectedUid: cleanRefUid, orderId: candidateId })) continue;
              const va = (d.versionAllowance && typeof d.versionAllowance === 'object') ? d.versionAllowance : {};
              if (va.referralBonusGranted === true) continue;
              candidates.push({
                ref: doc.ref || db.collection('orders').doc(candidateId),
                data: d,
                paidAtMs: toComparableMs(d.paidAt)
              });
            }
            candidates.sort((a, b) => b.paidAtMs - a.paidAtMs);
            if (candidates.length > 0) targetOrder = candidates[0];
          }

          if (targetOrder) {
            const existingVa = (targetOrder.data.versionAllowance && typeof targetOrder.data.versionAllowance === 'object')
              ? targetOrder.data.versionAllowance
              : {};
            const nextBase = (Number.isFinite(Number(existingVa.baseVersions)) && Number(existingVa.baseVersions) > 0)
              ? Math.floor(Number(existingVa.baseVersions))
              : 3;
            const nextIssued = Array.isArray(existingVa.issuedSnapshotHashes)
              ? existingVa.issuedSnapshotHashes.filter((h) => typeof h === 'string' && h.length === 64)
              : [];
            const nextVersionKeys = Array.isArray(existingVa.issuedVersionKeys)
              ? existingVa.issuedVersionKeys.filter((h) => typeof h === 'string' && h.length === 64)
              : [];
            const nextDatePlaceHashes = Array.isArray(existingVa.datePlaceOnlySnapshotHashes)
              ? existingVa.datePlaceOnlySnapshotHashes.filter((h) => typeof h === 'string' && h.length === 64)
              : [];
            t.set(targetOrder.ref, {
              versionAllowance: {
                baseVersions: nextBase,
                referralBonusGranted: true,
                referralBonusOrderId: orderId,
                referralBonusRevoked: false,
                issuedSnapshotHashes: nextIssued,
                ...(nextVersionKeys.length > 0 ? { issuedVersionKeys: nextVersionKeys } : {}),
                ...(nextDatePlaceHashes.length > 0 ? { datePlaceOnlySnapshotHashes: nextDatePlaceHashes } : {})
              }
            }, { merge: true });
          } else {
            // No eligible PAID order: bank at most 1 bonus with the friend's orderId.
            const existingBanked = Number(refData.unusedReferralVersionBonus || 0);
            if (existingBanked < 1) {
              refUpdate.unusedReferralVersionBonus = 1;
              refUpdate.unusedReferralVersionBonusOrderId = orderId;
            }
          }
        }
        t.set(db.collection('referralCredits').doc(referredBy), refUpdate, { merge: true });
      }
    }
  } else {
    // Payment failed/cancelled: clear the intent marker so balance is not locked
    if (creditRedeemed > 0 && payerCreditDoc && payerCreditDoc.exists
        && payerCreditDoc.data().creditPendingOrderId === orderId) {
      t.update(db.collection('referralCredits').doc(payerUid), {
        creditPendingOrderId: null
      });
    }
  }
}

module.exports = {
  calculateReferralDiscount,
  processReferralRewardState,
  validateReferrerInput,
  isReferralStorageActive,
  fetchCreditDocs,
  applyCreditWrites
};
