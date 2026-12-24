'use strict';

/**
 * SmartWill India — Shared Will Version Limit Helper
 *
 * Lives under functions/ so it works identically in both Vercel API handlers
 * (generate-pdf.js, verify-download.js, evaluate-legal.js, verify-payment.js)
 * and Firebase Cloud Functions (reconcileOrders.js).
 *
 * Rules:
 *  - One ₹299 PAID order grants 3 unique snapshot hashes (1 initial + 2 free edits).
 *  - At most +1 bonus version per order from a referred friend's FIRST paid order
 *    (no self-referral, once per friend; existing ₹50 referral credit unchanged).
 *  - Re-downloading ANY snapshotHash already issued on ANY valid PAID order for
 *    this uid + willId is free and unlimited.
 *  - Legacy PAID orders with no versionAllowance map receive full base allowance (3).
 *  - Version counting runs atomically inside the Phase D / verify-download Firestore
 *    transaction AFTER PDF bytes are built, so failed downloads never consume a slot.
 */

const BASE_VERSION_ALLOWANCE = 3;

const INITIAL_VERSION_ALLOWANCE = Object.freeze({
  baseVersions: BASE_VERSION_ALLOWANCE,
  referralBonusGranted: false,
  referralBonusOrderId: null,
  referralBonusRevoked: false,
  issuedSnapshotHashes: []
});

function createInitialVersionAllowance({ referralBonusGranted = false, referralBonusOrderId = null } = {}) {
  return {
    baseVersions: BASE_VERSION_ALLOWANCE,
    referralBonusGranted: Boolean(referralBonusGranted),
    referralBonusOrderId: referralBonusGranted ? (referralBonusOrderId || null) : null,
    referralBonusRevoked: false,
    issuedSnapshotHashes: []
  };
}

function normalizeIssuedHashes(order) {
  const va = order && order.versionAllowance && typeof order.versionAllowance === 'object'
    ? order.versionAllowance
    : null;
  if (!va || !Array.isArray(va.issuedSnapshotHashes)) return [];
  return va.issuedSnapshotHashes.filter((h) => typeof h === 'string' && h.length === 64);
}

function computeVersionAllowance(order) {
  const va = order && order.versionAllowance && typeof order.versionAllowance === 'object'
    ? order.versionAllowance
    : {};
  const baseVersions = (Number.isFinite(Number(va.baseVersions)) && Number(va.baseVersions) > 0)
    ? Math.floor(Number(va.baseVersions))
    : BASE_VERSION_ALLOWANCE;
  const referralBonusGranted = va.referralBonusGranted === true;
  const referralBonusRevoked = va.referralBonusRevoked === true;
  const referralBonus = (referralBonusGranted && !referralBonusRevoked) ? 1 : 0;
  const totalAllowed = baseVersions + referralBonus;
  const issuedSnapshotHashes = normalizeIssuedHashes(order);
  const used = issuedSnapshotHashes.length;
  return {
    baseVersions,
    referralBonus,
    referralBonusGranted,
    referralBonusRevoked,
    totalAllowed,
    used,
    remaining: Math.max(0, totalAllowed - used),
    issuedSnapshotHashes
  };
}

function isSnapshotHashAlreadyIssued(snapshotHash, allValidOrdersForWill = []) {
  if (typeof snapshotHash !== 'string' || !snapshotHash) return false;
  for (const ord of allValidOrdersForWill) {
    if (!ord) continue;
    const hashes = normalizeIssuedHashes(ord);
    if (hashes.includes(snapshotHash)) return true;
  }
  return false;
}

/**
 * Pure check for whether a referred friend's FIRST paid order unlocks a referral
 * version bonus for the referrer. Never allows self-referral or repeat friend UIDs.
 */
function computeReferralVersionBonus({ referrerUid, payerUid, referrerCredits = {} }) {
  if (!referrerUid || typeof referrerUid !== 'string' || !referrerUid.trim()) {
    return { eligible: false, reason: 'NO_REFERRER' };
  }
  if (!payerUid || typeof payerUid !== 'string' || !payerUid.trim()) {
    return { eligible: false, reason: 'NO_PAYER' };
  }
  if (referrerUid.trim() === payerUid.trim()) {
    return { eligible: false, reason: 'SELF_REFERRAL' };
  }
  const creditedFriends = Array.isArray(referrerCredits.creditedFriendUids)
    ? referrerCredits.creditedFriendUids
    : [];
  if (creditedFriends.includes(payerUid.trim())) {
    return { eligible: false, reason: 'FRIEND_ALREADY_CREDITED' };
  }
  return { eligible: true, reason: null };
}

/**
 * Shared atomic version-limit check & recorder for BOTH generate-pdf.js Phase D
 * and verify-download.js. Must be called inside db.runTransaction() AFTER all reads.
 */
async function checkAndRecordVersionIssuanceInTx({
  tx,
  orderRef,
  orderData,
  allValidOrdersForWill = [],
  allValidOrderEntries = [],
  snapshotHash
}) {
  const entries = Array.isArray(allValidOrderEntries) && allValidOrderEntries.length > 0
    ? allValidOrderEntries
    : [];
  const candidates = entries.length > 0
    ? entries.map((e) => e && e.data).filter(Boolean)
    : (Array.isArray(allValidOrdersForWill) && allValidOrdersForWill.length > 0
        ? allValidOrdersForWill
        : (orderData ? [orderData] : []));

  const currentAllowance = computeVersionAllowance(orderData);
  if (isSnapshotHashAlreadyIssued(snapshotHash, candidates)) {
    return {
      allowed: true,
      isRedownload: true,
      countedOrderId: null,
      allowance: currentAllowance
    };
  }

  // Item 2: count a new version on the user's LATEST valid PAID order for this
  // Will that still has a free slot, even if the token names an older order.
  let targetRef = orderRef;
  let targetData = orderData;
  let targetOrderId = (orderData && orderData.orderId) || (orderRef && orderRef.id) || null;
  let targetAllowance = currentAllowance;

  if (entries.length > 0) {
    const withSlot = entries.find((e) => e && e.ref && e.data && computeVersionAllowance(e.data).remaining > 0);
    if (withSlot) {
      targetRef = withSlot.ref;
      targetData = withSlot.data;
      targetOrderId = withSlot.orderId || (withSlot.data && withSlot.data.orderId) || (withSlot.ref && withSlot.ref.id) || null;
      targetAllowance = computeVersionAllowance(withSlot.data);
    } else {
      const latestAllowance = computeVersionAllowance(entries[0].data);
      const err = new Error('ERR_VERSION_LIMIT_REACHED');
      err.versionAllowance = latestAllowance;
      throw err;
    }
  } else if (currentAllowance.used >= currentAllowance.totalAllowed) {
    const err = new Error('ERR_VERSION_LIMIT_REACHED');
    err.versionAllowance = currentAllowance;
    throw err;
  }

  const nextIssued = [...targetAllowance.issuedSnapshotHashes, snapshotHash];
  const existingVa = (targetData && targetData.versionAllowance && typeof targetData.versionAllowance === 'object')
    ? targetData.versionAllowance
    : {};
  const nextVa = {
    baseVersions: targetAllowance.baseVersions,
    referralBonusGranted: Boolean(existingVa.referralBonusGranted),
    referralBonusOrderId: existingVa.referralBonusOrderId || null,
    referralBonusRevoked: Boolean(existingVa.referralBonusRevoked),
    issuedSnapshotHashes: nextIssued
  };

  if (typeof tx.update === 'function') {
    await tx.update(targetRef, { versionAllowance: nextVa });
  } else {
    await tx.set(targetRef, { versionAllowance: nextVa }, { merge: true });
  }
  return {
    allowed: true,
    isRedownload: false,
    countedOrderId: targetOrderId,
    allowance: computeVersionAllowance({ ...targetData, versionAllowance: nextVa })
  };
}

module.exports = {
  BASE_VERSION_ALLOWANCE,
  INITIAL_VERSION_ALLOWANCE,
  createInitialVersionAllowance,
  computeVersionAllowance,
  isSnapshotHashAlreadyIssued,
  computeReferralVersionBonus,
  checkAndRecordVersionIssuanceInTx
};
