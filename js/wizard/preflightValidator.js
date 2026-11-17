import { STEP_GUARDS } from './guards.js';

/**
 * Client-side issuance pre-flight for the wizard's Step 2–4 data contract.
 * The server independently repeats the allocation invariant before issuance.
 */
export function validateDraftForPdfIssuance(willData) {
  if (!willData || typeof willData !== 'object' || Array.isArray(willData)) {
    return { ok: false, code: 'INVALID_WILL_DRAFT', error: 'The Will draft is missing or invalid.' };
  }

  const checks = [
    STEP_GUARDS.ASSETS(willData),
    STEP_GUARDS.BENEFICIARIES(willData),
    STEP_GUARDS.ALLOCATION(willData)
  ];
  const failure = checks.find(result => !result.ok);
  if (failure) {
    const labels = {
      ASSET_REQUIRED: 'Add and complete at least one asset.',
      BENEFICIARY_REQUIRED: 'Add at least one beneficiary.',
      ALLOCATION_INCOMPLETE: 'Every asset must have allocations totaling exactly 100%.',
      INVALID_ALLOCATION_PERCENTAGE: 'Allocation percentages must be whole numbers from 1 to 100.',
      INVALID_ALLOCATION_RECORD: 'An allocation record is invalid.',
      ALLOCATION_BENEFICIARY_NOT_FOUND: 'An allocation refers to a beneficiary that does not exist.',
      DUPLICATE_ASSET_ALLOCATION: 'A beneficiary is listed more than once for an asset.',
      DUPLICATE_BENEFICIARY_ID: 'Duplicate beneficiary IDs must be corrected.',
      EXCEEDS_MAX_BENEFICIARIES: 'SmartWill supports a maximum of 100 beneficiary records.'
    };
    return {
      ...failure,
      error: labels[failure.code] || 'The Will draft did not pass pre-flight validation.'
    };
  }
  return { ok: true };
}
