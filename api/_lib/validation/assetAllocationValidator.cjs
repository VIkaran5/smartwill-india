'use strict';

const ALLOWED_ALLOCATION_FIELDS = new Set([
  'beneficiaryId',
  'percentage',
  'isExemptFromReduction',
  'reductionPriorityOrder'
]);

function normalizeBeneficiaryId(value) {
  if (typeof value === 'string') {
    const normalized = value.trim();
    return normalized ? normalized : null;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return String(value);
  }
  return null;
}

/**
 * Server-authoritative Step 4 invariant. Every declared asset must have an
 * explicit, complete 100% allocation to distinct active beneficiaries.
 * This is a SmartWill product workflow rule, not a statement of statutory law.
 */
function validateAssetAllocations(willData) {
  const beneficiaries = willData && willData.beneficiaries;
  const assets = willData && willData.assets;

  if (!Array.isArray(beneficiaries) || beneficiaries.length === 0) {
    return { ok: false, code: 'ERR_ALLOCATION_BENEFICIARIES_REQUIRED', message: 'At least one beneficiary is required for asset allocation.' };
  }
  if (beneficiaries.length > 100) {
    return { ok: false, code: 'ERR_MAX_BENEFICIARIES_EXCEEDED', message: 'SmartWill supports at most 100 beneficiary records.' };
  }
  if (!Array.isArray(assets) || assets.length === 0) {
    return { ok: false, code: 'ERR_ALLOCATION_ASSETS_REQUIRED', message: 'At least one declared asset is required.' };
  }

  const activeIds = new Set();
  for (let index = 0; index < beneficiaries.length; index += 1) {
    const beneficiary = beneficiaries[index];
    const rawId = beneficiary && beneficiary.id;
    const id = normalizeBeneficiaryId(rawId);
    if (!id) {
      return { ok: false, code: 'ERR_INVALID_BENEFICIARY_ID', message: 'A beneficiary has a missing or invalid ID.', meta: { beneficiaryIndex: index } };
    }
    if (activeIds.has(id)) {
      return { ok: false, code: 'ERR_DUPLICATE_BENEFICIARY_ID', message: 'Two beneficiary records resolve to the same ID.', meta: { beneficiaryIndex: index, beneficiaryId: id } };
    }
    activeIds.add(id);
  }

  for (let assetIndex = 0; assetIndex < assets.length; assetIndex += 1) {
    const asset = assets[assetIndex];
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
      return { ok: false, code: 'ERR_INVALID_ASSET_ALLOCATION', message: 'An asset record is malformed.', meta: { assetIndex } };
    }
    if (!Array.isArray(asset.allocations) || asset.allocations.length === 0) {
      return { ok: false, code: 'ERR_ASSET_ALLOCATION_INCOMPLETE', message: 'Every declared asset requires explicit allocations totaling 100%.', meta: { assetId: asset.id, assetIndex, totalPercentage: 0 } };
    }

    const seen = new Set();
    let total = 0;
    for (let rowIndex = 0; rowIndex < asset.allocations.length; rowIndex += 1) {
      const allocation = asset.allocations[rowIndex];
      if (!allocation || typeof allocation !== 'object' || Array.isArray(allocation) ||
          Object.keys(allocation).some(key => !ALLOWED_ALLOCATION_FIELDS.has(key))) {
        return { ok: false, code: 'ERR_INVALID_ASSET_ALLOCATION', message: 'An asset allocation record is malformed or contains unsupported fields.', meta: { assetId: asset.id, assetIndex, rowIndex } };
      }

      const beneficiaryId = normalizeBeneficiaryId(allocation.beneficiaryId);
      if (!beneficiaryId || !activeIds.has(beneficiaryId)) {
        return { ok: false, code: 'ERR_ALLOCATION_BENEFICIARY_NOT_FOUND', message: 'An asset allocation refers to a missing or invalid beneficiary.', meta: { assetId: asset.id, assetIndex, rowIndex } };
      }
      if (seen.has(beneficiaryId)) {
        return { ok: false, code: 'ERR_DUPLICATE_ASSET_ALLOCATION', message: 'A beneficiary appears more than once in an asset allocation.', meta: { assetId: asset.id, assetIndex, rowIndex, beneficiaryId } };
      }
      seen.add(beneficiaryId);

      if (typeof allocation.percentage !== 'number' || !Number.isInteger(allocation.percentage) ||
          allocation.percentage < 1 || allocation.percentage > 100) {
        return { ok: false, code: 'ERR_INVALID_ALLOCATION_PERCENTAGE', message: 'Allocation percentages must be whole numbers from 1 to 100.', meta: { assetId: asset.id, assetIndex, rowIndex } };
      }
      if (Object.prototype.hasOwnProperty.call(allocation, 'isExemptFromReduction') &&
          typeof allocation.isExemptFromReduction !== 'boolean') {
        return { ok: false, code: 'ERR_INVALID_ALLOCATION_METADATA', message: 'isExemptFromReduction must be a boolean.', meta: { assetId: asset.id, assetIndex, rowIndex } };
      }
      if (Object.prototype.hasOwnProperty.call(allocation, 'reductionPriorityOrder') &&
          (!Number.isInteger(allocation.reductionPriorityOrder) || allocation.reductionPriorityOrder <= 0)) {
        return { ok: false, code: 'ERR_INVALID_ALLOCATION_METADATA', message: 'reductionPriorityOrder must be a positive integer.', meta: { assetId: asset.id, assetIndex, rowIndex } };
      }
      total += allocation.percentage;
    }

    if (total !== 100) {
      return { ok: false, code: 'ERR_ASSET_ALLOCATION_INCOMPLETE', message: 'Every declared asset requires explicit allocations totaling 100%.', meta: { assetId: asset.id, assetIndex, totalPercentage: total } };
    }
  }

  return { ok: true };
}

module.exports = { normalizeBeneficiaryId, validateAssetAllocations };
