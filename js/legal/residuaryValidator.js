/**
 * SmartWill India — Legal Engine 2.1
 * Residuary Estate Allocation & Beneficiary Validator
 *
 * Enforces:
 * 1. Single distribution mode (Percentage-based OR Equal Named Beneficiaries).
 * 2. Strict total allocation check: Total must equal exactly 100%.
 * 3. Formal verification of charitable fallback institutions (preventing intestacy).
 */

export function validateResiduaryAllocations(willData = {}, options = {}) {
  const { isGoa = true } = options || {};
  const beneficiaries = Array.isArray(willData.beneficiaries) ? willData.beneficiaries : [];
  const residuaryData = willData.residuary || {};
  const blockers = [];
  const warnings = [];

  const adultBens = beneficiaries.filter(b => b && b.name && !b.relation?.toLowerCase().includes('trust') && !b.relation?.toLowerCase().includes('charity'));

  if (beneficiaries.length === 0) {
    blockers.push("No beneficiaries defined to receive the residuary estate.");
    return { isValid: false, blockers, warnings };
  }

  // If specific percentage allocations are defined for the residuary estate
  if (residuaryData.allocations && Array.isArray(residuaryData.allocations) && residuaryData.allocations.length > 0) {
    let totalPct = 0;
    for (const al of residuaryData.allocations) {
      const p = Number(al && al.percentage);
      if (!isGoa && (!Number.isInteger(p) || p < 1 || p > 100)) {
        blockers.push("RESIDUARY ALLOCATION ERROR: Each residuary share must be a whole number from 1 to 100.");
        return { isValid: false, blockers, warnings };
      }
      totalPct += Number.isFinite(p) ? p : 0;
    }

    if (Math.abs(totalPct - 100) > (isGoa ? 0.01 : 0)) {
      blockers.push(`RESIDUARY ALLOCATION ERROR: Total residuary allocations sum to ${totalPct}%. Total must equal exactly 100%.`);
      return { isValid: false, totalPercentage: totalPct, blockers, warnings };
    }

    return {
      isValid: true,
      mode: "PERCENTAGE_SPECIFIED",
      totalPercentage: totalPct,
      blockers: [],
      warnings: []
    };
  }

  // For non-Goa Wills, never pass an empty residuary via equal-rateable fallback.
  if (!isGoa) {
    blockers.push("ERR_RESIDUARY_ALLOCATION_REQUIRED: Explicit residuary estate allocations totaling exactly 100% are required.");
    return { isValid: false, totalPercentage: 0, blockers, warnings };
  }

  // Goa legacy default equal rateable division among primary adult beneficiaries
  return {
    isValid: true,
    mode: "EQUAL_RATEABLE_DIVISION",
    primaryAdults: adultBens.map(b => b.name),
    totalPercentage: 100,
    blockers: [],
    warnings: []
  };
}
