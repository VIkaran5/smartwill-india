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
  issuedSnapshotHashes: [],
  issuedVersionKeys: [],
  datePlaceOnlySnapshotHashes: []
});

function createInitialVersionAllowance({ referralBonusGranted = false, referralBonusOrderId = null } = {}) {
  return {
    baseVersions: BASE_VERSION_ALLOWANCE,
    referralBonusGranted: Boolean(referralBonusGranted),
    referralBonusOrderId: referralBonusGranted ? (referralBonusOrderId || null) : null,
    referralBonusRevoked: false,
    issuedSnapshotHashes: [],
    issuedVersionKeys: [],
    datePlaceOnlySnapshotHashes: []
  };
}

function normalizeIssuedHashes(order) {
  const va = order && order.versionAllowance && typeof order.versionAllowance === 'object'
    ? order.versionAllowance
    : null;
  if (!va || !Array.isArray(va.issuedSnapshotHashes)) return [];
  return va.issuedSnapshotHashes.filter((h) => typeof h === 'string' && h.length === 64);
}

function normalizeVersionKeys(order) {
  const va = order && order.versionAllowance && typeof order.versionAllowance === 'object'
    ? order.versionAllowance
    : null;
  if (!va || !Array.isArray(va.issuedVersionKeys)) return [];
  return va.issuedVersionKeys.filter((h) => typeof h === 'string' && h.length === 64);
}

function normalizeDatePlaceHashes(order) {
  const va = order && order.versionAllowance && typeof order.versionAllowance === 'object'
    ? order.versionAllowance
    : null;
  if (!va || !Array.isArray(va.datePlaceOnlySnapshotHashes)) return [];
  return va.datePlaceOnlySnapshotHashes.filter((h) => typeof h === 'string' && h.length === 64);
}

function isLegacyUnlimitedOrder(order) {
  return Boolean(order && typeof order === 'object' && order.legacyUnlimitedEdits === true);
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
  const issuedSnapshotHashes = normalizeIssuedHashes(order);
  const used = issuedSnapshotHashes.length;
  if (isLegacyUnlimitedOrder(order)) {
    return {
      baseVersions,
      referralBonus,
      referralBonusGranted,
      referralBonusRevoked,
      unlimited: true,
      legacyUnlimitedEdits: true,
      totalAllowed: null,
      used,
      remaining: null,
      issuedSnapshotHashes
    };
  }
  const totalAllowed = baseVersions + referralBonus;
  return {
    baseVersions,
    referralBonus,
    referralBonusGranted,
    referralBonusRevoked,
    unlimited: false,
    legacyUnlimitedEdits: false,
    totalAllowed,
    used,
    remaining: Math.max(0, totalAllowed - used),
    issuedSnapshotHashes
  };
}

/**
 * Single source of truth for total version allowance across ALL valid PAID orders
 * belonging to a user + Will. A new ₹299 payment is allowed ONLY when `!unlimited && remaining === 0`.
 */
function computeTotalVersionAllowance(allValidOrders = []) {
  const orders = Array.isArray(allValidOrders) ? allValidOrders.filter(Boolean) : [];
  if (orders.length === 0) {
    return {
      baseVersions: 0,
      referralBonus: 0,
      unlimited: false,
      legacyUnlimitedEdits: false,
      totalAllowed: 0,
      used: 0,
      remaining: 0,
      orderCount: 0,
      issuedSnapshotHashes: []
    };
  }
  let baseVersions = 0;
  let referralBonus = 0;
  let totalAllowed = 0;
  let used = 0;
  let remaining = 0;
  let hasUnlimited = false;
  const hashSet = new Set();
  for (const ord of orders) {
    const va = computeVersionAllowance(ord);
    baseVersions += va.baseVersions;
    referralBonus += va.referralBonus;
    if (va.unlimited) {
      hasUnlimited = true;
    } else {
      totalAllowed += va.totalAllowed;
      remaining += va.remaining;
    }
    used += va.used;
    for (const h of va.issuedSnapshotHashes) hashSet.add(h);
  }
  if (hasUnlimited) {
    return {
      baseVersions,
      referralBonus,
      unlimited: true,
      legacyUnlimitedEdits: true,
      totalAllowed: null,
      used,
      remaining: null,
      orderCount: orders.length,
      issuedSnapshotHashes: Array.from(hashSet)
    };
  }
  return {
    baseVersions,
    referralBonus,
    unlimited: false,
    legacyUnlimitedEdits: false,
    totalAllowed,
    used,
    remaining,
    orderCount: orders.length,
    issuedSnapshotHashes: Array.from(hashSet)
  };
}

function isSnapshotHashAlreadyIssued(snapshotHash, allValidOrdersForWill = []) {
  if (typeof snapshotHash !== 'string' || !snapshotHash) return false;
  for (const ord of allValidOrdersForWill) {
    if (!ord) continue;
    const hashes = normalizeIssuedHashes(ord);
    if (hashes.includes(snapshotHash)) return true;
    const datePlaceHashes = normalizeDatePlaceHashes(ord);
    if (datePlaceHashes.includes(snapshotHash)) return true;
  }
  return false;
}

function isVersionKeyAlreadyIssued(versionKey, allValidOrdersForWill = []) {
  if (typeof versionKey !== 'string' || !versionKey) return false;
  for (const ord of allValidOrdersForWill) {
    if (!ord) continue;
    const keys = normalizeVersionKeys(ord);
    if (keys.includes(versionKey)) return true;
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
  snapshotHash,
  versionKey = null
}) {
  const effectiveVersionKey = (typeof versionKey === 'string' && versionKey.length === 64)
    ? versionKey
    : snapshotHash;
  const entries = Array.isArray(allValidOrderEntries) && allValidOrderEntries.length > 0
    ? allValidOrderEntries
    : [];
  const candidates = entries.length > 0
    ? entries.map((e) => e && e.data).filter(Boolean)
    : (Array.isArray(allValidOrdersForWill) && allValidOrdersForWill.length > 0
        ? allValidOrdersForWill
        : (orderData ? [orderData] : []));

  const currentAllowance = computeTotalVersionAllowance(candidates);
  if (isSnapshotHashAlreadyIssued(snapshotHash, candidates)) {
    return {
      allowed: true,
      isRedownload: true,
      isDatePlaceOnlyChange: false,
      countedOrderId: null,
      allowance: currentAllowance
    };
  }

  // Date/place-only changes keep a distinct audit snapshotHash while sharing the
  // same versionKey — do not consume a paid version slot.
  const matchedVersionEntryIdx = entries.length > 0
    ? entries.findIndex((e) => e && e.ref && e.data && normalizeVersionKeys(e.data).includes(effectiveVersionKey))
    : -1;
  if (isVersionKeyAlreadyIssued(effectiveVersionKey, candidates)) {
    if (matchedVersionEntryIdx >= 0) {
      const mEntry = entries[matchedVersionEntryIdx];
      const existingVa = (mEntry.data && mEntry.data.versionAllowance && typeof mEntry.data.versionAllowance === 'object')
        ? mEntry.data.versionAllowance
        : {};
      const existingDatePlace = normalizeDatePlaceHashes(mEntry.data);
      const nextDatePlace = existingDatePlace.includes(snapshotHash)
        ? existingDatePlace
        : [...existingDatePlace, snapshotHash];
      const preservedVa = {
        baseVersions: computeVersionAllowance(mEntry.data).baseVersions,
        referralBonusGranted: Boolean(existingVa.referralBonusGranted),
        referralBonusOrderId: existingVa.referralBonusOrderId || null,
        referralBonusRevoked: Boolean(existingVa.referralBonusRevoked),
        issuedSnapshotHashes: normalizeIssuedHashes(mEntry.data),
        issuedVersionKeys: normalizeVersionKeys(mEntry.data),
        datePlaceOnlySnapshotHashes: nextDatePlace
      };
      if (typeof tx.update === 'function') {
        await tx.update(mEntry.ref, { versionAllowance: preservedVa });
      } else {
        await tx.set(mEntry.ref, { versionAllowance: preservedVa }, { merge: true });
      }
    }
    return {
      allowed: true,
      isRedownload: true,
      isDatePlaceOnlyChange: true,
      countedOrderId: null,
      allowance: currentAllowance
    };
  }

  // Item 2: count a new version on the user's LATEST valid PAID order for this
  // Will that still has a free slot, even if the token names an older order.
  let targetRef = orderRef;
  let targetData = orderData;
  let targetOrderId = (orderData && orderData.orderId) || (orderRef && orderRef.id) || null;
  let targetIdx = -1;
  let targetAllowance = computeVersionAllowance(orderData);

  if (entries.length > 0) {
    const idx = entries.findIndex((e) => {
      if (!e || !e.ref || !e.data) return false;
      const ea = computeVersionAllowance(e.data);
      return ea.unlimited || ea.remaining > 0;
    });
    if (idx >= 0) {
      const withSlot = entries[idx];
      targetIdx = idx;
      targetRef = withSlot.ref;
      targetData = withSlot.data;
      targetOrderId = withSlot.orderId || (withSlot.data && withSlot.data.orderId) || (withSlot.ref && withSlot.ref.id) || null;
      targetAllowance = computeVersionAllowance(withSlot.data);
    } else {
      const err = new Error('ERR_VERSION_LIMIT_REACHED');
      err.versionAllowance = currentAllowance;
      throw err;
    }
  } else if (!targetAllowance.unlimited && targetAllowance.used >= targetAllowance.totalAllowed) {
    const err = new Error('ERR_VERSION_LIMIT_REACHED');
    err.versionAllowance = currentAllowance;
    throw err;
  }

  const nextIssued = [...targetAllowance.issuedSnapshotHashes, snapshotHash];
  const existingKeys = normalizeVersionKeys(targetData);
  const nextKeys = (typeof effectiveVersionKey === 'string' && effectiveVersionKey.length === 64 && !existingKeys.includes(effectiveVersionKey))
    ? [...existingKeys, effectiveVersionKey]
    : existingKeys;
  const existingVa = (targetData && targetData.versionAllowance && typeof targetData.versionAllowance === 'object')
    ? targetData.versionAllowance
    : {};
  const nextVa = {
    baseVersions: targetAllowance.baseVersions,
    referralBonusGranted: Boolean(existingVa.referralBonusGranted),
    referralBonusOrderId: existingVa.referralBonusOrderId || null,
    referralBonusRevoked: Boolean(existingVa.referralBonusRevoked),
    issuedSnapshotHashes: nextIssued,
    issuedVersionKeys: nextKeys,
    datePlaceOnlySnapshotHashes: normalizeDatePlaceHashes(targetData)
  };

  if (typeof tx.update === 'function') {
    await tx.update(targetRef, { versionAllowance: nextVa });
  } else {
    await tx.set(targetRef, { versionAllowance: nextVa }, { merge: true });
  }
  const updatedOrderData = { ...targetData, versionAllowance: nextVa };
  const updatedCandidates = targetIdx >= 0
    ? candidates.map((c, i) => (i === targetIdx ? updatedOrderData : c))
    : [updatedOrderData];
  return {
    allowed: true,
    isRedownload: false,
    isDatePlaceOnlyChange: false,
    countedOrderId: targetOrderId,
    allowance: computeTotalVersionAllowance(updatedCandidates)
  };
}

module.exports = {
  BASE_VERSION_ALLOWANCE,
  INITIAL_VERSION_ALLOWANCE,
  createInitialVersionAllowance,
  computeVersionAllowance,
  computeTotalVersionAllowance,
  isSnapshotHashAlreadyIssued,
  isVersionKeyAlreadyIssued,
  computeReferralVersionBonus,
  checkAndRecordVersionIssuanceInTx
};
