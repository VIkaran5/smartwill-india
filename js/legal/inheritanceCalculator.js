/**
 * SmartWill India — Legal Engine 2.1
 * Section 83 & Section 89 Estate Valuation, Collation & Legitime Calculator
 *
 * Implements strict statutory calculation under:
 * - Section 89(1) & (2): Calculation base includes net assets at death (assets - debts)
 *   PLUS the value of ALL assets gifted during the testator's lifetime.
 * - Sections 90 to 109: Collation (Colação) of advancements by descendants into the legitime pool.
 * - Sections 110 to 121: Reduction of inofficious testamentary bequests and lifetime gifts (Redução das Liberalidades Inoficiosas).
 * - Substituted Section 83 under Goa Amendment Act 35 of 2023:
 *   - Descendants survive: 50% Legitime (Quota Legítima), 50% Disposable Quota (Quota Disponível).
 *   - Spouse only: 100% Legitime.
 *   - Parents only: 100% Legitime.
 *   - Other ascendants: 1/3rd Legitime, 2/3rds Disposable Quota.
 */

import { evaluateAssetMatrimonialOwnership } from './matrimonialRegime.js';

export const CALCULATION_STATUS = {
  COMPLIANT: "COMPLIANT",
  INOFFICIOUS_BREACH: "INOFFICIOUS_BREACH",
  ESTATE_INSOLVENT: "ESTATE_INSOLVENT",
  INCOMPLETE: "INCOMPLETE",
  PROVISIONAL_ADVISORY_PENDING_COUNSEL: "PROVISIONAL_ADVISORY_PENDING_COUNSEL"
};

const SECTION_97_COLLATION_CATEGORIES = new Set([
  'HIGHER_STUDIES',
  'SETTLEMENT_IN_LIFE',
  'PAYMENT_OF_DEBTS'
]);

const SECTION_97_EXCLUDED_CATEGORIES = new Set([
  'ORDINARY_MAINTENANCE_EDUCATION',
  'REMUNERATORY',
  'PARENTAL_EMBEZZLEMENT_COMPENSATION'
]);

function isValidDateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function getGiftDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value)) return null;
  const dateKey = value.slice(0, 10);
  return isValidDateValue(dateKey) ? dateKey : null;
}

function reduceProRata(items, amount, valueKey = 'bequestValue') {
  const total = items.reduce((sum, item) => sum + item[valueKey], 0);
  const target = Math.min(total, Math.max(0, amount));
  if (total <= 0 || target <= 0) return items.map(item => ({ ...item, reductionAmount: 0 }));

  let remaining = target;
  return items.map((item, index) => {
    const reductionAmount = index === items.length - 1
      ? remaining
      : Math.min(item[valueKey], target * (item[valueKey] / total));
    remaining = Math.max(0, remaining - reductionAmount);
    return { ...item, reductionAmount };
  });
}

/**
 * Build the descendant branches used to divide the collective legitime.
 * A deceased child is represented only by grandchildren explicitly linked
 * through representsChildId; missing links are never inferred from names.
 */
function buildDescendantBranches(children, beneficiaries) {
  const branches = [];
  const unresolved = [];
  const childIds = new Set();
  const directChildCodes = new Set(['SON', 'DAUGHTER']);
  const isDirectChild = beneficiary => directChildCodes.has(beneficiary?.relationshipCode) ||
    /^(son|daughter|child)$/i.test(String(beneficiary?.relation || beneficiary?.relationship || '').trim());

  const addBranch = (id, name, members, represented = false) => {
    branches.push({
      branchId: String(id),
      branchName: name || `Descendant branch ${branches.length + 1}`,
      represented,
      members: members.map(member => {
        const memberId = member.id ?? member.beneficiaryId;
        return {
          beneficiaryId: memberId === undefined || memberId === null ? null : String(memberId),
          name: member.name || 'Unnamed descendant'
        };
      })
    });
  };

  if (children.length > 0) {
    for (const child of children) {
      if (!child || child.id === undefined || child.id === null || String(child.id).trim() === '') {
        unresolved.push('A child record has no stable id.');
        continue;
      }
      const childId = String(child.id);
      if (childIds.has(childId)) {
        unresolved.push(`Duplicate child id ${childId} prevents branch allocation.`);
        continue;
      }
      childIds.add(childId);
      const representatives = beneficiaries.filter(beneficiary =>
        beneficiary && String(beneficiary.representsChildId ?? '') === childId &&
        beneficiary.relationshipCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD' &&
        (beneficiary.id ?? beneficiary.beneficiaryId) !== undefined &&
        (beneficiary.id ?? beneficiary.beneficiaryId) !== null
      );

      if (child.isDeceased === true) {
        if (representatives.length === 0) {
          unresolved.push(`Deceased child ${childId} has no verified representative beneficiary.`);
          continue;
        }
        addBranch(childId, child.name, representatives, true);
      } else {
        if (representatives.length > 0) {
          unresolved.push(`Child ${childId} is marked living but has representative grandchildren linked to it.`);
          continue;
        }
        const directBeneficiary = beneficiaries.find(item => item && String(item.id ?? item.beneficiaryId ?? '') === childId);
        addBranch(childId, child.name || directBeneficiary?.name, [
          { id: childId, name: child.name || directBeneficiary?.name }
        ], false);
      }
    }

    for (const beneficiary of beneficiaries) {
      if (beneficiary?.representsChildId !== undefined && beneficiary?.representsChildId !== null &&
          !childIds.has(String(beneficiary.representsChildId))) {
        unresolved.push(`Representative ${beneficiary.id ?? beneficiary.name ?? 'unknown'} points to missing child ${beneficiary.representsChildId}.`);
      }
      const relation = String(beneficiary?.relation || beneficiary?.relationship || '').toLowerCase();
      const isUnlinkedGrandchild = (beneficiary?.relationshipCode === 'GRANDCHILD' || /grandchild|grandson|granddaughter/i.test(relation)) &&
        beneficiary?.relationshipCode !== 'GRANDCHILD_REPRESENTING_DECEASED_CHILD';
      if (isUnlinkedGrandchild) {
        unresolved.push(`Grandchild ${beneficiary.id ?? beneficiary.name ?? 'unknown'} has no verified representation link.`);
      }
    }
  } else {
    const directChildren = beneficiaries.filter(isDirectChild);
    const seen = new Set();
    for (const beneficiary of directChildren) {
      if (beneficiary.id === undefined || beneficiary.id === null) {
        unresolved.push(`Direct descendant ${beneficiary.name || 'unknown'} has no stable beneficiary id.`);
        continue;
      }
      const id = String(beneficiary.id);
      if (seen.has(id)) continue;
      seen.add(id);
      addBranch(id, beneficiary.name, [{ id, name: beneficiary.name }], false);
    }
    if (beneficiaries.some(item => item?.relationshipCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD')) {
      unresolved.push('Representative grandchildren cannot be validated without the represented child record.');
    }
    if (beneficiaries.some(item => item?.relationshipCode === 'GRANDCHILD' && !item?.representsChildId)) {
      unresolved.push('A grandchild has no verified representation branch.');
    }
  }

  const hasDescendants = children.length > 0 || beneficiaries.some(isDirectChild) ||
    beneficiaries.some(item => item && (item.relationshipCode === 'GRANDCHILD' ||
      item.relationshipCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD' ||
      /grandchild/i.test(String(item.relation || item.relationship || ''))));
  const hasRepresentation = branches.some(branch => branch.represented);

  return {
    branches,
    hasDescendants,
    hasRepresentation,
    isResolved: unresolved.length === 0 && branches.length > 0,
    mode: unresolved.length > 0 ? 'UNRESOLVED' : (hasRepresentation ? 'PER_STIRPES' : 'PER_CAPITA'),
    unresolved
  };
}

function allocateLatestFirstByDate(items, amount, valueKey = 'amount') {
  const groups = new Map();
  for (const item of items) {
    const date = getGiftDateKey(item.date);
    if (!date) return { resolved: false, allocations: [], unallocated: amount };
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(item);
  }

  let remaining = Math.max(0, amount);
  const allocations = [];
  for (const date of [...groups.keys()].sort((a, b) => b.localeCompare(a))) {
    const group = groups.get(date);
    const groupTotal = group.reduce((sum, item) => sum + item[valueKey], 0);
    const groupTarget = Math.min(groupTotal, remaining);
    const allocated = reduceProRata(group.map(item => ({ ...item, bequestValue: item[valueKey] })), groupTarget);
    allocated.forEach(item => allocations.push({ ...item, date, allocatedAmount: item.reductionAmount }));
    remaining = Math.max(0, remaining - groupTarget);
    if (remaining <= 0) break;
  }
  return { resolved: true, allocations, unallocated: remaining };
}

function allocateOldestFirstByDate(items, amount, valueKey = 'amount') {
  const groups = new Map();
  for (const item of items) {
    const date = getGiftDateKey(item.date);
    if (!date) return { resolved: false, allocations: [], unallocated: amount };
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(item);
  }

  let remaining = Math.max(0, amount);
  const allocations = [];
  for (const date of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
    const group = groups.get(date);
    const groupTotal = group.reduce((sum, item) => sum + item[valueKey], 0);
    const groupTarget = Math.min(groupTotal, remaining);
    const allocated = reduceProRata(group.map(item => ({ ...item, bequestValue: item[valueKey] })), groupTarget);
    allocated.forEach(item => allocations.push({ ...item, date, allocatedAmount: item.reductionAmount }));
    remaining = Math.max(0, remaining - groupTarget);
    if (remaining <= 0) break;
  }
  return { resolved: true, allocations, unallocated: remaining };
}

/**
 * Section 105 accounting for collatable lifetime gifts to descendant branches.
 * Excess over a donee-branch legitime is first charged to the donor's remaining
 * disposable portion; any balance is shown as restitution due to the estate.
 * Section 106's reference to Sections 113–114 is reflected by latest-date-first
 * allocation and pro-rata treatment of gifts made on the same date.
 */
function calculateSection105Restitution({ gifts, legitimeDistribution, statutoryDisposableQuota, otherDispositions }) {
  const descendantGiftRecords = gifts.filter(gift => gift.isSubjectToCollation && gift.branchId);
  const unresolvedDescendantRecords = gifts.filter(gift => gift.isDescendant && !gift.isSubjectToCollation &&
    ['UNRESOLVED_DESCENDANT_BRANCH', 'SECTION94_CHRONOLOGY_REVIEW'].includes(gift.classification));

  if (unresolvedDescendantRecords.length > 0) {
    return {
      status: 'UNRESOLVED_COUNSEL_REVIEW',
      statutoryBasis: 'SECTIONS_93_94_105_106_113_114',
      reason: 'One or more descendant gifts cannot be assigned to a verified representative branch or resolved under Section 94.',
      unresolvedGiftIds: unresolvedDescendantRecords.map(gift => gift.id),
      totalCollatableDescendantGifts: null,
      totalExcessOverBranchLegitime: null,
      availableDisposablePortion: null,
      requiredRestitutionToEstate: null
    };
  }

  if (descendantGiftRecords.length === 0) {
    return {
      status: 'NO_COLLATABLE_DESCENDANT_GIFTS',
      statutoryBasis: 'SECTIONS_90_93_105',
      totalCollatableDescendantGifts: 0,
      totalExcessOverBranchLegitime: 0,
      availableDisposablePortion: Math.max(0, statutoryDisposableQuota - otherDispositions),
      disposablePortionApplied: 0,
      requiredRestitutionToEstate: 0,
      branches: [],
      gifts: []
    };
  }

  if (!legitimeDistribution || legitimeDistribution.status !== 'CALCULATED') {
    return {
      status: 'UNRESOLVED_COUNSEL_REVIEW',
      statutoryBasis: 'SECTIONS_71_93_105',
      reason: 'A verified Section 70/71 branch distribution is required before comparing gifts with each donee branch legitime.',
      totalCollatableDescendantGifts: descendantGiftRecords.reduce((sum, gift) => sum + gift.value, 0),
      totalExcessOverBranchLegitime: null,
      availableDisposablePortion: null,
      requiredRestitutionToEstate: null
    };
  }

  const branchAssessments = legitimeDistribution.branches.map(branch => {
    const branchGifts = descendantGiftRecords.filter(gift => gift.branchId === branch.branchId);
    const totalGiftValue = branchGifts.reduce((sum, gift) => sum + gift.value, 0);
    return {
      branchId: branch.branchId,
      branchName: branch.branchName,
      represented: branch.represented,
      branchLegitime: branch.branchShare,
      collatableGiftValue: totalGiftValue,
      excessOverLegitime: Math.max(0, totalGiftValue - branch.branchShare)
    };
  });

  const totalExcessOverBranchLegitime = branchAssessments.reduce((sum, branch) => sum + branch.excessOverLegitime, 0);
  const totalCollatableDescendantGifts = descendantGiftRecords.reduce((sum, gift) => sum + gift.value, 0);
  const availableDisposablePortion = Math.max(0, statutoryDisposableQuota - otherDispositions);
  const assumptions = [
    'The donee legitime is treated as the relevant Section 70/71 branch share.',
    'Available disposable portion is provisionally measured using the existing engine totalDispositionsSubjectToQuota; its testamentary-allocation classification remains subject to counsel review.',
    'The output is an accounting estimate, not an order for transfer or recovery.'
  ];

  if (totalExcessOverBranchLegitime <= availableDisposablePortion) {
    return {
      status: 'PROVISIONAL_CALCULATED',
      statutoryBasis: 'SECTIONS_105_106_113_114',
      assumptions,
      totalCollatableDescendantGifts,
      totalExcessOverBranchLegitime,
      otherDispositionsChargedToDisposablePortion: otherDispositions,
      availableDisposablePortion,
      disposablePortionApplied: totalExcessOverBranchLegitime,
      requiredRestitutionToEstate: 0,
      branchOrderingRequired: false,
      branches: branchAssessments,
      gifts: []
    };
  }

  const branchesWithExcess = branchAssessments.filter(branch => branch.excessOverLegitime > 0);
  if (branchesWithExcess.length <= 1) {
    return {
      status: 'PROVISIONAL_CALCULATED',
      statutoryBasis: 'SECTION_105',
      assumptions,
      totalCollatableDescendantGifts,
      totalExcessOverBranchLegitime,
      otherDispositionsChargedToDisposablePortion: otherDispositions,
      availableDisposablePortion,
      disposablePortionApplied: availableDisposablePortion,
      requiredRestitutionToEstate: totalExcessOverBranchLegitime - availableDisposablePortion,
      branchOrderingRequired: false,
      branchOrderingNote: 'Only one donee branch has excess; Section 106 multi-donee ordering is not applied. Gift-level allocation is deferred for counsel review.',
      branches: branchAssessments,
      gifts: []
    };
  }

  // Section 106 makes Sections 113–114 relevant when several donees compete
  // for an insufficient disposable portion. In that event, the last gifts are
  // accounted for first and gifts on the same date are handled pro rata.
  const giftLots = [];
  for (const branch of branchAssessments) {
    if (branch.excessOverLegitime <= 0) continue;
    const branchGifts = descendantGiftRecords.filter(gift => gift.branchId === branch.branchId);
    const branchAllocation = allocateLatestFirstByDate(branchGifts, branch.excessOverLegitime, 'value');
    if (!branchAllocation.resolved) {
      return {
        status: 'UNRESOLVED_COUNSEL_REVIEW',
        statutoryBasis: 'SECTIONS_105_106_113_114',
        reason: `A valid date is required to apply the statutory gift-order rules for branch ${branch.branchId}.`,
        branches: branchAssessments,
        totalCollatableDescendantGifts,
        totalExcessOverBranchLegitime,
        availableDisposablePortion,
        requiredRestitutionToEstate: null
      };
    }
    branchAllocation.allocations.forEach((item, allocationIndex) => {
      if (item.allocatedAmount > 0) {
        giftLots.push({
          allocationKey: `${branch.branchId}:${item.id}:${item.date}:${giftLots.length + allocationIndex}`,
          giftId: item.id,
          branchId: branch.branchId,
          date: item.date,
          excessAboveBranchLegitime: item.allocatedAmount
        });
      }
    });
  }

  // Earlier gifts occupy the disposable portion first so that, where it is
  // insufficient, the latest gifts remain exposed to reduction/restoration.
  const disposableAllocation = allocateOldestFirstByDate(
    giftLots.map(item => ({ ...item, amount: item.excessAboveBranchLegitime })),
    availableDisposablePortion,
    'amount'
  );
  if (!disposableAllocation.resolved) {
    return {
      status: 'UNRESOLVED_COUNSEL_REVIEW',
      statutoryBasis: 'SECTIONS_105_106_113_114',
      reason: 'Gift dates are required to apply the statutory multi-donee reduction order.',
      branches: branchAssessments,
      totalCollatableDescendantGifts,
      totalExcessOverBranchLegitime,
      availableDisposablePortion,
      requiredRestitutionToEstate: null
    };
  }

  const disposableUsedByGift = new Map(disposableAllocation.allocations.map(item => [item.allocationKey, item.allocatedAmount]));
  const giftAssessments = giftLots.map(item => {
    const disposablePortionApplied = disposableUsedByGift.get(item.allocationKey) || 0;
    return {
      giftId: item.giftId,
      branchId: item.branchId,
      date: item.date,
      excessAboveBranchLegitime: item.excessAboveBranchLegitime,
      disposablePortionApplied,
      restitutionRequired: Math.max(0, item.excessAboveBranchLegitime - disposablePortionApplied)
    };
  });
  const disposablePortionApplied = giftAssessments.reduce((sum, item) => sum + item.disposablePortionApplied, 0);
  const requiredRestitutionToEstate = giftAssessments.reduce((sum, item) => sum + item.restitutionRequired, 0);

  return {
    status: 'PROVISIONAL_CALCULATED',
    statutoryBasis: 'SECTIONS_105_106_113_114',
    allocationRule: 'LATEST_GIFT_FIRST_FOR_RESTITUTION; SAME_DATE_PRO_RATA',
    assumptions,
    totalCollatableDescendantGifts,
    totalExcessOverBranchLegitime,
    otherDispositionsChargedToDisposablePortion: otherDispositions,
    availableDisposablePortion,
    disposablePortionApplied,
    requiredRestitutionToEstate,
    branchOrderingRequired: true,
    branches: branchAssessments,
    gifts: giftAssessments
  };
}


/**
 * Calculates Section 89 computation base and tests compliance with Substituted Section 83.
 * @param {Object} willData - Complete will dataset
 * @returns {Object} Comprehensive calculation audit report
 */
export function calculateGoaInheritance(willData = {}) {
  const assets = Array.isArray(willData.assets) ? willData.assets : [];
  const debts = Array.isArray(willData.debts) ? willData.debts : [];
  const lifetimeGifts = Array.isArray(willData.lifetimeGifts) ? willData.lifetimeGifts : [];
  const invalidCollationContainer = willData.collations !== undefined && !Array.isArray(willData.collations);
  const collations = Array.isArray(willData.collations) ? willData.collations : [];
  const beneficiaries = Array.isArray(willData.beneficiaries) ? willData.beneficiaries : [];
  const family = willData.familyStructure || {};
  const familyChildren = Array.isArray(family.children) ? family.children : [];
  const matrimonialInfo = willData.matrimonial || {};

  const blockers = [];
  const warnings = [];

  // Check data completeness
  if (assets.length === 0) {
    return {
      status: CALCULATION_STATUS.INCOMPLETE,
      statusMessage: "INHERITANCE CALCULATION INCOMPLETE: No assets recorded for estate valuation.",
      blockers: ["No assets provided to compute estate base."]
    };
  }

  if (invalidCollationContainer ||
      (willData.hasNoCollationsDeclared === true && collations.length > 0) ||
      (willData.hasNoCollationsDeclared === false && collations.length === 0)) {
    return {
      status: CALCULATION_STATUS.INCOMPLETE,
      statusMessage: 'INHERITANCE CALCULATION INCOMPLETE: Collation declaration and records are inconsistent.',
      blockers: ['ERR_INVALID_COLLATION_DECLARATION: Provide a collation array consistent with hasNoCollationsDeclared.']
    };
  }

  // 1. Calculate Assets at Death with Matrimonial Ownership Adjustments
  let grossAssetValue = 0;
  let testatorMoietyAssetValue = 0;
  let hasUnvaluedAsset = false;

  const itemizedAssets = assets.map((a, idx) => {
    const rawVal = Number(a.value);
    if (isNaN(rawVal) || rawVal <= 0) {
      hasUnvaluedAsset = true;
    }
    const assetVal = isNaN(rawVal) ? 0 : rawVal;
    grossAssetValue += assetVal;

    const ownership = evaluateAssetMatrimonialOwnership(a, matrimonialInfo);
    const testatorShareFraction = ownership.disposablePercentage / 100;
    const testatorVal = assetVal * testatorShareFraction;
    testatorMoietyAssetValue += testatorVal;

    return {
      id: a.id || idx,
      desc: a.desc || a.type || 'Asset',
      grossValue: assetVal,
      testatorPercentage: ownership.disposablePercentage,
      testatorValue: testatorVal,
      legalClass: ownership.legalClass,
      restrictions: ownership.restrictions
    };
  });

  if (hasUnvaluedAsset) {
    blockers.push("INHERITANCE CALCULATION INCOMPLETE: Every asset must have an estimated market valuation to compute Section 89 estate base and Section 83 legitime.");
    return {
      status: CALCULATION_STATUS.INCOMPLETE,
      statusMessage: "INHERITANCE CALCULATION INCOMPLETE",
      blockers,
      itemizedAssets
    };
  }

  // 2. Calculate Enforceable Debts of the Estate (Section 45(3) of Goa Act 23 of 2016)
  let totalDebts = 0;
  const debtsDeclared = Array.isArray(debts) && debts.length > 0;
  const noDebtsExplicitlyDeclared = Boolean(willData.hasNoEnforceableDebtsDeclared || willData.noDebtsDeclared || willData.hasNoEnforceableDebts);

  if (!debtsDeclared && !noDebtsExplicitlyDeclared) {
    blockers.push("MANDATORY STATUTORY DECLARATION REQUIRED: Under Section 45 & Section 89 of Goa Act 23 of 2016, the estate base cannot be computed without an affirmative debt declaration (either specify enforceable debts or explicitly declare zero enforceable debts).");
  }

  debts.forEach(d => {
    const val = Number(d.amount);
    if (!isNaN(val) && val > 0) {
      totalDebts += val;
    }
  });

  // 3. Section 89(1) & (2): Value of ALL Assets Gifted during Lifetime
  // Evaluated at the time of opening of inheritance (Section 89(2)).
  // Statutory Exception: Gifted property that perished without the fault of the donee is excluded.
  let totalAllLifetimeGifts = 0;
  let descendantCollationAdvancements = 0; // Collation under Sections 90-109
  let thirdPartyLifetimeGifts = 0;         // Subject to reduction under Sections 110-121
  let totalSection97Collations = 0;
  let dispensedCollationExpenses = 0;
  let excludedCollationExpenses = 0;
  let potentialSection97_3Credits = 0;
  let requiresCounselVerification = false;
  const processedCollations = [];
  const collationIds = new Set();
  let invalidCollationRecord = false;
  const beneficiaryById = new Map(beneficiaries
    .filter(beneficiary => beneficiary && (beneficiary.id ?? beneficiary.beneficiaryId) !== undefined)
    .map(beneficiary => [String(beneficiary.id ?? beneficiary.beneficiaryId), beneficiary]));
  const descendantBranchModel = buildDescendantBranches(familyChildren, beneficiaries);
  const branchByChildId = new Map(descendantBranchModel.branches.map(branch => [branch.branchId, branch]));
  const branchByRepresentativeId = new Map();
  descendantBranchModel.branches.filter(branch => branch.represented).forEach(branch => {
    branch.members.forEach(member => {
      if (member.beneficiaryId) branchByRepresentativeId.set(member.beneficiaryId, branch);
    });
  });
  const resolveDescendantBranch = id => {
    if (id === undefined || id === null || String(id).trim() === '') return null;
    const key = String(id);
    return branchByChildId.get(key) || branchByRepresentativeId.get(key) || null;
  };
  const giftsDeclared = Array.isArray(lifetimeGifts) && lifetimeGifts.length > 0;
  const noGiftsExplicitlyDeclared = Boolean(willData.hasNoLifetimeGiftsDeclared || willData.noGiftsDeclared || willData.hasNoLifetimeGifts);

  if (!giftsDeclared && !noGiftsExplicitlyDeclared) {
    blockers.push("MANDATORY STATUTORY DECLARATION REQUIRED: Under Section 89 of Goa Act 23 of 2016, the computation base includes all assets gifted during the testator's lifetime. An affirmative gift declaration (either specify lifetime gifts or explicitly declare zero lifetime gifts) is mandatory.");
  }

  const processedLifetimeGifts = [];

  lifetimeGifts.forEach((g, idx) => {
    // Section 89(2) Exception: Property perished without fault of the donee is excluded.
    if (g.hasPerishedWithoutFault || g.perishedFortuitously) {
      warnings.push(`Section 89(2) Exemption: Gift of ${g.desc || 'property'} excluded from computation base because it perished fortuitously without donee's fault.`);
      return;
    }

    const rawVal = Number(g.valueAtOpeningOfInheritance || g.value);
    if (!Number.isFinite(rawVal) || rawVal <= 0) return;
    totalAllLifetimeGifts += rawVal;

    const relation = String(g.recipientRelation || '').trim();
    const recipientId = g.beneficiaryId ?? g.recipientId ?? g.recipientBeneficiaryId;
    const branch = resolveDescendantBranch(recipientId);
    const isGrandchildGift = /grandchild|grandson|granddaughter/i.test(relation) ||
      beneficiaryById.get(String(recipientId ?? ''))?.relationshipCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD';
    const isDescendantGift = Boolean(g.isForcedHeir || /child|son|daughter/i.test(relation) || branch || isGrandchildGift);
    const isExemptFromCollation = Boolean(g.dispensationFromCollation || g.isExemptFromCollation);

    if (isDescendantGift && !branch) {
      requiresCounselVerification = true;
      warnings.push(`WARN_SECTION105_DESCENDANT_GIFT_BRANCH_UNRESOLVED: ${g.id || `gift_${idx + 1}`} is a descendant gift but has no verified child/representation branch. It is included in the Section 89 base but excluded from automatic collation and Section 105 arithmetic.`);
      processedLifetimeGifts.push({
        id: g.id || `gift_${idx + 1}`,
        desc: g.desc || 'Lifetime Gift',
        date: g.date || 'Unspecified Date',
        value: rawVal,
        recipientId: recipientId === undefined || recipientId === null ? null : String(recipientId),
        isDescendant: true,
        isSubjectToCollation: false,
        isSubjectToReduction: false,
        classification: 'UNRESOLVED_DESCENDANT_BRANCH'
      });
      return;
    }

    // Section 94 prevents automatic collation of a gift made to a grandchild
    // during the lifetime of that grandchild's parent. The current data contract
    // does not record the parent-at-gift chronology, so do not infer a duty.
    const isGiftDirectlyToRepresentative = Boolean(branch?.represented && recipientId !== undefined &&
      branchByRepresentativeId.has(String(recipientId)));
    if (isGiftDirectlyToRepresentative) {
      requiresCounselVerification = true;
      warnings.push(`WARN_SECTION94_GRANDCHILD_GIFT_CHRONOLOGY_UNVERIFIED: ${g.id || `gift_${idx + 1}`} is recorded against a representative grandchild, but the data does not establish whether the gift was made during the parent's lifetime.`);
      processedLifetimeGifts.push({
        id: g.id || `gift_${idx + 1}`,
        desc: g.desc || 'Lifetime Gift',
        date: g.date || 'Unspecified Date',
        value: rawVal,
        recipientId: String(recipientId),
        branchId: branch.branchId,
        isDescendant: true,
        isSubjectToCollation: false,
        isSubjectToReduction: false,
        classification: 'SECTION94_CHRONOLOGY_REVIEW'
      });
      return;
    }

    if (branch && !isExemptFromCollation) {
      descendantCollationAdvancements += rawVal;
    } else {
      thirdPartyLifetimeGifts += rawVal;
    }

    processedLifetimeGifts.push({
      id: g.id || `gift_${idx + 1}`,
      desc: g.desc || 'Lifetime Gift',
      date: g.date || 'Unspecified Date',
      value: rawVal,
      recipientId: recipientId === undefined || recipientId === null ? null : String(recipientId),
      branchId: branch?.branchId || null,
      isDescendant: Boolean(branch),
      isSubjectToCollation: Boolean(branch && !isExemptFromCollation),
      isSubjectToReduction: !branch || isExemptFromCollation,
      classification: branch ? (isExemptFromCollation ? 'EXEMPT_DESCENDANT_GIFT' : 'DESCENDANT_COLLATION_GIFT') : 'THIRD_PARTY_GIFT'
    });
  });

  // 3B. WP2.1B Section 97 collation records.
  // Section 89/97 interaction remains counsel-dependent. The engine exposes
  // the arithmetic under an explicit provisional status rather than presenting
  // this mass-addition assumption as an authoritative legal conclusion.
  for (let index = 0; index < collations.length; index += 1) {
    const collation = collations[index] || {};
    const id = collation.collationId;
    const beneficiaryId = collation.beneficiaryId;
    const amount = collation.amount;
    const category = collation.expenseCategory;

    if (typeof id !== 'string' || id.length < 1 || id.length > 100 || collationIds.has(id) ||
        typeof beneficiaryId !== 'string' || beneficiaryId.length < 1 || beneficiaryId.length > 100 ||
        collation.entryType !== 'EXPENSE_ADVANCEMENT' ||
        typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 ||
        (collation.currency !== undefined && collation.currency !== 'INR') ||
        (collation.dispensationDeclared !== undefined && typeof collation.dispensationDeclared !== 'boolean') ||
        !isValidDateValue(collation.incurredDate)) {
      invalidCollationRecord = true;
      blockers.push(`ERR_INVALID_COLLATION_RECORD: Collation record at index ${index} failed strict runtime validation.`);
      continue;
    }
    collationIds.add(id);

    const beneficiary = beneficiaryById.get(beneficiaryId);
    const child = familyChildren.find(record => String(record.id) === beneficiaryId);
    const representedChild = beneficiary && beneficiary.relationshipCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD'
      ? familyChildren.find(record => String(record.id) === String(beneficiary.representsChildId))
      : null;
    const isRepresentativeGrandchild = Boolean(representedChild && beneficiary?.relationshipCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD');
    const branch = resolveDescendantBranch(beneficiaryId);

    // Section 93 carries the deceased parent's collation duty to grandchildren
    // who represent that parent. A record made directly in a grandchild's name
    // is not silently treated as an advancement received by the parent.
    if (isRepresentativeGrandchild) {
      requiresCounselVerification = true;
      warnings.push(`WARN_SECTION93_PARENT_ADVANCEMENT_NOT_LINKED: ${id} is recorded directly against a representative grandchild, not the represented parent. It cannot be assumed to be an advancement the parent was bound to collate.`);
      processedCollations.push({
        collationId: id, beneficiaryId, representedChildId: String(representedChild.id), amount,
        expenseCategory: category, classification: 'SECTION93_PARENT_RECORD_NOT_LINKED',
        includedInSection89Assumption: false, section93Applied: false
      });
      continue;
    }

    const isDescendant = Boolean(branch && (child || beneficiary && (
      ['SON', 'DAUGHTER'].includes(beneficiary.relationshipCode) ||
      /^(son|daughter|child)$/i.test(String(beneficiary.relationship || beneficiary.relation || '').trim())
    )));

    if (!isDescendant) {
      requiresCounselVerification = true;
      warnings.push(`WARN_COLLATION_BENEFICIARY_NOT_VERIFIED_DESCENDANT: ${id} is not linked to a verified child/descendant branch and was excluded from automatic collation arithmetic.`);
      processedCollations.push({ collationId: id, beneficiaryId, amount, expenseCategory: category, classification: 'UNRESOLVED_BENEFICIARY', includedInSection89Assumption: false });
      continue;
    }

    if (child?.isDeceased === true && !branch?.represented) {
      requiresCounselVerification = true;
      warnings.push(`WARN_SECTION93_REPRESENTATION_BRANCH_MISSING: ${id} belongs to deceased child ${beneficiaryId}, but no verified grandchild representative is recorded. The expense was not automatically attributed to a branch.`);
      processedCollations.push({ collationId: id, beneficiaryId, amount, expenseCategory: category, classification: 'SECTION93_BRANCH_UNRESOLVED', includedInSection89Assumption: false });
      continue;
    }

    if (SECTION_97_COLLATION_CATEGORIES.has(category)) {
      totalSection97Collations += amount;
      descendantCollationAdvancements += amount;
      const possibleDuplicate = lifetimeGifts.some(gift =>
        Number(gift.valueAtOpeningOfInheritance || gift.value) === amount && gift.date === collation.incurredDate
      );
      if (possibleDuplicate) {
        requiresCounselVerification = true;
        warnings.push(`WARN_POSSIBLE_DUPLICATE_COLLATION_GIFT: ${id} matches a legacy lifetimeGift by amount and date. Both records remain visible in provisional arithmetic; reconcile source records before relying on the result.`);
      }
      const dispensed = collation.dispensationDeclared === true;
      if (dispensed) dispensedCollationExpenses += amount;
      processedCollations.push({
        collationId: id,
        beneficiaryId,
        branchId: branch.branchId,
        representedChildId: child?.isDeceased === true ? String(child.id) : null,
        section93Applied: child?.isDeceased === true && branch.represented,
        representedByBeneficiaryIds: child?.isDeceased === true && branch.represented
          ? branch.members.map(member => member.beneficiaryId).filter(Boolean)
          : [],
        amount,
        expenseCategory: category,
        classification: dispensed ? 'DISPENSED_ADVANCEMENT' : (child?.isDeceased === true ? 'COLLATION_ADVANCEMENT_SECTION93' : 'COLLATION_ADVANCEMENT'),
        includedInSection89Assumption: true,
        imputedToDisposableQuota: dispensed,
        adjustedAmount: null
      });
      requiresCounselVerification = true;
      warnings.push(`ADV_SECTION89_SECTION97_MASS_ADDITION: ${id} is included in the provisional Section 89 base; qualified Goa succession counsel must confirm this interpretation.`);
      if (['SETTLEMENT_IN_LIFE', 'PAYMENT_OF_DEBTS'].includes(category)) {
        warnings.push(`WARN_SECTION97_4_INDEXATION_NOT_APPLIED: ${id} requires a legally confirmed index source and valuation inputs; nominal amount retained for provisional arithmetic only.`);
      }
    } else if (category === 'EXPENSE_FOR_PARENT') {
      // The category alone cannot establish that the child actually paid an
      // eligible expense for the parent. Do not silently grant a Section 97(3) credit.
      potentialSection97_3Credits += amount;
      requiresCounselVerification = true;
      warnings.push(`WARN_SECTION97_3_EVIDENCE_UNVERIFIED: ${id} is recorded as EXPENSE_FOR_PARENT but no verified payment/benefit evidence is established by this data contract; no deduction was applied.`);
      processedCollations.push({ collationId: id, beneficiaryId, amount, expenseCategory: category, classification: 'POTENTIAL_PARENT_EXPENSE_CREDIT_NOT_APPLIED', includedInSection89Assumption: false });
    } else if (SECTION_97_EXCLUDED_CATEGORIES.has(category)) {
      excludedCollationExpenses += amount;
      processedCollations.push({ collationId: id, beneficiaryId, amount, expenseCategory: category, classification: 'STATUTORILY_EXCLUDED_CATEGORY', includedInSection89Assumption: false });
    } else {
      requiresCounselVerification = true;
      warnings.push(`WARN_COLLATION_CATEGORY_UNRESOLVED: ${id} uses category ${String(category)} and was excluded from automatic collation arithmetic pending legal classification.`);
      processedCollations.push({ collationId: id, beneficiaryId, amount, expenseCategory: category, classification: 'UNRESOLVED_CATEGORY', includedInSection89Assumption: false });
    }
  }

  if (invalidCollationRecord) {
    return {
      status: CALCULATION_STATUS.INCOMPLETE,
      statusMessage: 'INHERITANCE CALCULATION INCOMPLETE: Invalid collation record.',
      blockers,
      warnings,
      totalSection97Collations,
      processedCollations
    };
  }

  // 4. Section 89 Statutory Base Formula:
  // Base = (Assets at Death - Enforceable Debts) + legacy lifetime gifts +
  // qualifying Section 97 expenses (provisional mass-addition assumption).
  const netAssetsAtDeath = testatorMoietyAssetValue - totalDebts;
  const isEstateInsolvent = netAssetsAtDeath < 0;

  if (isEstateInsolvent) {
    blockers.push(`ESTATE DEFICIENCY DETECTED: Enforceable estate debts (₹${totalDebts.toLocaleString('en-IN')}) exceed the testator's moiety asset value (₹${testatorMoietyAssetValue.toLocaleString('en-IN')}) by ₹${Math.abs(netAssetsAtDeath).toLocaleString('en-IN')}. Under Section 45, estate is insolvent.`);
    return {
      status: CALCULATION_STATUS.ESTATE_INSOLVENT,
      statusMessage: "ESTATE INSOLVENT: Debts exceed asset value",
      section89ComputationBase: 0,
      statutoryLegitimeValue: 0,
      statutoryDisposableQuota: 0,
      totalDebts,
      testatorMoietyAssetValue,
      netAssetsAtDeath,
      totalAllLifetimeGifts,
      blockers,
      warnings
    };
  }

  const section89ComputationBase = Math.max(0, netAssetsAtDeath) + totalAllLifetimeGifts + totalSection97Collations;

  // 5. Section 83 Forced Share Hierarchy (Substituted by Goa Amendment Act 35 of 2023)
  // CRITICAL: Determine forced heirs from complete family structure (independent of Will beneficiaries)
  // to prevent intentionally omitted heirs from escaping forced legitime.
  const familyDescendants = Array.isArray(family.descendants) ? family.descendants : [];
  const familyParents = Array.isArray(family.parents) ? family.parents : [];
  const familyOtherAscendants = Array.isArray(family.otherAscendants) ? family.otherAscendants : [];

  const beneficiaryDescendants = beneficiaries.filter(b => b && (
    ['SON', 'DAUGHTER', 'GRANDCHILD', 'GRANDCHILD_REPRESENTING_DECEASED_CHILD'].includes(b.relationshipCode) ||
    String(b.relation || b.relationship || '').toLowerCase().match(/son|daughter|child|grandchild/)
  ));

  const hasDescendants = descendantBranchModel.hasDescendants || familyDescendants.length > 0 || beneficiaryDescendants.length > 0;
  const hasSpouse = Boolean(family.hasSurvivingSpouse || family.spouse || beneficiaries.some(b => b && b.relation && b.relation.toLowerCase().includes('spouse')));
  const hasParents = (familyParents.length > 0) || beneficiaries.some(b => {
    if (!b || !b.relation) return false;
    const r = b.relation.toLowerCase();
    return (r === 'father' || r === 'mother') ||
      (r.includes('father') && !r.includes('grandfather') && !r.includes('forefather')) ||
      (r.includes('mother') && !r.includes('grandmother'));
  });
  const hasOtherAscendants = (familyOtherAscendants.length > 0) ||
    Boolean(family.hasOtherAscendants) ||
    beneficiaries.some(b => b && b.relation && (b.relation.toLowerCase().includes('grandparent') || b.relation.toLowerCase().includes('grandfather') || b.relation.toLowerCase().includes('grandmother') || b.relation.toLowerCase().includes('ascendant')));

  let legitimeRatio = 0.50;
  let legitimeDescription = "Descendants survive: Statutory legitime is 50% of the Section 89 computation base.";
  let disposableRatio = 0.50;

  if (hasDescendants) {
    legitimeRatio = 0.50;
    disposableRatio = 0.50;
    legitimeDescription = "Descendants survive: Collective forced legitime is 50% of the Section 89 computation base under substituted Section 83. Disposable quota is 50%.";
  } else if (hasSpouse) {
    legitimeRatio = 1.00;
    disposableRatio = 0.00;
    legitimeDescription = "No descendants; Spouse survives: Legitime constitutes the entire inheritance (100%) under substituted Section 83. Disposable quota is 0%.";
  } else if (hasParents) {
    legitimeRatio = 1.00;
    disposableRatio = 0.00;
    legitimeDescription = "No descendants or spouse; Parents survive: Legitime constitutes the entire inheritance (100%) under substituted Section 83. Disposable quota is 0%.";
  } else if (hasOtherAscendants) {
    // Section 83(d): Other ascendants survive
    legitimeRatio = 1 / 3;
    disposableRatio = 2 / 3;
    legitimeDescription = "No descendants, spouse, or parents; Other ascendants survive: Legitime is one-third (1/3) of the Section 89 computation base under substituted Section 83(d). Disposable quota is two-thirds (2/3).";
  } else {
    legitimeRatio = 0.00;
    disposableRatio = 1.00;
    legitimeDescription = "No statutory forced heirs surviving. Testator holds 100% disposable quota.";
  }

  const statutoryLegitimeValue = section89ComputationBase * legitimeRatio;
  const statutoryDisposableQuota = section89ComputationBase * disposableRatio;

  // Sections 70–71: divide descendants' collective legitime per capita when
  // all are first-degree heirs, or per stirpes when representation applies.
  let legitimeDistribution = null;
  if (hasDescendants) {
    if (descendantBranchModel.isResolved) {
      const branchShare = descendantBranchModel.branches.length > 0
        ? statutoryLegitimeValue / descendantBranchModel.branches.length
        : 0;
      legitimeDistribution = {
        status: 'CALCULATED',
        statutoryBasis: descendantBranchModel.hasRepresentation ? 'SECTION_71_PER_STIRPES' : 'SECTION_70_PER_CAPITA',
        method: descendantBranchModel.mode,
        totalLegitime: statutoryLegitimeValue,
        branchCount: descendantBranchModel.branches.length,
        branches: descendantBranchModel.branches.map(branch => ({
          branchId: branch.branchId,
          branchName: branch.branchName,
          represented: branch.represented,
          branchShare,
          members: branch.members.map(member => ({
            ...member,
            share: branchShare / branch.members.length,
            netShareAfterCollation: branchShare / branch.members.length,
            branchShareFraction: 1 / descendantBranchModel.branches.length / branch.members.length
          }))
        }))
      };
    } else {
      requiresCounselVerification = true;
      warnings.push(`WARN_SECTION71_DESCENDANT_BRANCHES_UNRESOLVED: ${descendantBranchModel.unresolved.join(' ')}`);
      legitimeDistribution = {
        status: 'UNRESOLVED_COUNSEL_REVIEW',
        statutoryBasis: 'SECTION_71_REPRESENTATION_REQUIRES_VERIFIED_BRANCHES',
        method: 'UNRESOLVED',
        totalLegitime: statutoryLegitimeValue,
        branchCount: descendantBranchModel.branches.length,
        branches: descendantBranchModel.branches.map(branch => ({
          branchId: branch.branchId,
          branchName: branch.branchName,
          represented: branch.represented,
          branchShare: null,
          members: branch.members.map(member => ({ ...member, share: null, netShareAfterCollation: null, branchShareFraction: null }))
        })),
        unresolved: descendantBranchModel.unresolved
      };
    }
  }

  if (legitimeDistribution?.status === 'CALCULATED') {
    const section93AmountsByBranch = new Map();
    processedLifetimeGifts.filter(gift => gift.isSubjectToCollation && gift.branchId).forEach(gift => {
      section93AmountsByBranch.set(gift.branchId, (section93AmountsByBranch.get(gift.branchId) || 0) + gift.value);
    });
    processedCollations.filter(item => item.includedInSection89Assumption && item.imputedToDisposableQuota !== true && item.branchId).forEach(item => {
      section93AmountsByBranch.set(item.branchId, (section93AmountsByBranch.get(item.branchId) || 0) + item.amount);
    });
    legitimeDistribution.branches = legitimeDistribution.branches.map(branch => {
      const collatableAdvancements = section93AmountsByBranch.get(branch.branchId) || 0;
      const netBranchShareAfterCollation = Math.max(0, branch.branchShare - collatableAdvancements);
      return {
        ...branch,
        collatableAdvancements,
        section93InheritedAdvancements: branch.represented ? collatableAdvancements : 0,
        netBranchShareAfterCollation,
        excessAdvancementOverBranchShare: Math.max(0, collatableAdvancements - branch.branchShare),
        members: branch.members.map(member => ({
          ...member,
          netShareAfterCollation: netBranchShareAfterCollation / branch.members.length
        }))
      };
    });
  }

  // 6. Test Testamentary Bequests against Statutory Disposable Quota
  // All assets must be fully accounted for (specific allocations + residuary/default allocations)
  let totalBequestValue = 0;
  const itemizedBequests = [];
  let invalidSection112Instruction = false;
  let hasSection112Conflict = false;

  assets.forEach((a, idx) => {
    const rawVal = Number(a.value) || 0;
    const ownership = evaluateAssetMatrimonialOwnership(a, matrimonialInfo);
    const testatorAssetVal = rawVal * (ownership.disposablePercentage / 100);

    const allocs = a.allocations === undefined ? [] : a.allocations;
    if (!Array.isArray(allocs)) {
      invalidSection112Instruction = true;
      blockers.push(`ERR_INVALID_ASSET_ALLOCATIONS: Asset ${a.id || idx} allocations must be an array.`);
      return;
    }
    if (allocs.length === 0) {
      totalBequestValue += testatorAssetVal;
      itemizedBequests.push({
        assetId: a.id || idx,
        desc: a.desc || a.type || `Asset ${idx + 1}`,
        bequestValue: testatorAssetVal,
        percentage: 100,
        beneficiary: "Designated Heir / Residuary",
        isExemptFromReduction: false,
        reductionPriorityOrder: null
      });
    } else {
      allocs.forEach((al, allocationIndex) => {
        if (!al || typeof al !== 'object' || Array.isArray(al)) {
          invalidSection112Instruction = true;
          blockers.push(`ERR_INVALID_ASSET_ALLOCATION: Asset ${a.id || idx} allocation ${allocationIndex} must be an object.`);
          return;
        }
        const hasExemption = Object.prototype.hasOwnProperty.call(al, 'isExemptFromReduction') && al.isExemptFromReduction !== undefined;
        const hasPriority = Object.prototype.hasOwnProperty.call(al, 'reductionPriorityOrder') && al.reductionPriorityOrder !== undefined;
        if (hasExemption && typeof al.isExemptFromReduction !== 'boolean') {
          invalidSection112Instruction = true;
          blockers.push(`ERR_INVALID_SECTION112_EXEMPTION: Asset ${a.id || idx} allocation ${allocationIndex} must use a boolean isExemptFromReduction.`);
        }
        if (hasPriority && (!Number.isInteger(al.reductionPriorityOrder) || al.reductionPriorityOrder < 1)) {
          invalidSection112Instruction = true;
          blockers.push(`ERR_INVALID_SECTION112_PRIORITY: Asset ${a.id || idx} allocation ${allocationIndex} must use a positive integer reductionPriorityOrder.`);
        }
        if (al.isExemptFromReduction === true && hasPriority) {
          hasSection112Conflict = true;
          requiresCounselVerification = true;
          warnings.push(`WARN_SECTION112_CONFLICTING_INSTRUCTIONS: Asset ${a.id || idx} allocation ${allocationIndex} declares both exemption and reduction priority; exemption is used only for provisional arithmetic and requires counsel review.`);
        }
        const pct = Number(al.percentage);
        if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
          invalidSection112Instruction = true;
          blockers.push(`ERR_INVALID_ASSET_ALLOCATION_PERCENTAGE: Asset ${a.id || idx} allocation ${allocationIndex} must have a percentage greater than 0 and no more than 100.`);
          return;
        }
        const val = testatorAssetVal * (pct / 100);
        totalBequestValue += val;
        itemizedBequests.push({
          assetId: a.id || idx,
          desc: a.desc || a.type || `Asset ${idx + 1}`,
          bequestValue: val,
          percentage: pct,
          beneficiary: al.beneficiaryName || al.beneficiaryId || "Beneficiary",
          beneficiaryId: al.beneficiaryId || null,
          isExemptFromReduction: al.isExemptFromReduction === true,
          reductionPriorityOrder: hasPriority ? al.reductionPriorityOrder : null
        });
      });
    }
  });

  if (invalidSection112Instruction) {
    return {
      status: CALCULATION_STATUS.INCOMPLETE,
      statusMessage: 'INHERITANCE CALCULATION INCOMPLETE: Invalid allocation or Section 112 instruction.',
      blockers,
      warnings,
      itemizedAssets,
      itemizedBequests,
      section89ComputationBase,
      totalSection97Collations,
      processedCollations
    };
  }

  // Dispositions impairing legitime = testamentary bequests + third-party gifts
  // + qualifying advancements expressly dispensed from collation (provisional).
  // Collation gifts to descendants are hotchpot additions to the legitime pool under Sections 90–109.
  const totalDispositionsSubjectToQuota = totalBequestValue + thirdPartyLifetimeGifts + dispensedCollationExpenses;
  const excess = totalDispositionsSubjectToQuota - statutoryDisposableQuota;
  const section105Restitution = calculateSection105Restitution({
    gifts: processedLifetimeGifts,
    legitimeDistribution,
    statutoryDisposableQuota,
    otherDispositions: totalDispositionsSubjectToQuota
  });
  if (section105Restitution.status === 'UNRESOLVED_COUNSEL_REVIEW') {
    requiresCounselVerification = true;
    warnings.push(`WARN_SECTION105_RESTITUTION_UNRESOLVED: ${section105Restitution.reason}`);
  } else if (section105Restitution.status === 'PROVISIONAL_CALCULATED') {
    requiresCounselVerification = true;
    warnings.push('ADV_SECTION105_RESTITUTION_CALCULATED: Section 105 excess is provisionally allocated to the disposable portion, with any remaining excess identified for restitution. Qualified Goa succession counsel must confirm the donee/branch accounting and Section 106 interaction.');
  }
  const isCompliant = excess <= 0 || (disposableRatio === 0.50 && Math.abs(excess) < 1.0); // Allow rounding cents

  // 7. Sections 110 to 121 reduction schedule.
  // Section 112 exemptions are excluded from reduction. Explicit priority groups
  // are reduced in ascending order; equal-priority groups are reduced pro-rata.
  let reductionSchedule = null;
  let remainingExcessToReduce = Math.max(0, excess);

  if (!isCompliant && disposableRatio < 1.0) {
    blockers.push(`INOFFICIOUS DISPOSITION (SECTION 83 & SECTION 110 BREACH): Total dispositions subject to quota (₹${Math.round(totalDispositionsSubjectToQuota).toLocaleString('en-IN')}) exceed the statutory disposable quota of ₹${Math.round(statutoryDisposableQuota).toLocaleString('en-IN')} by ₹${Math.round(excess).toLocaleString('en-IN')}.`);

    const nonExemptLegacies = itemizedBequests.filter(bequest => !bequest.isExemptFromReduction);
    const exemptLegacies = itemizedBequests.filter(bequest => bequest.isExemptFromReduction);
    const priorityValues = nonExemptLegacies
      .filter(bequest => Number.isInteger(bequest.reductionPriorityOrder))
      .map(bequest => bequest.reductionPriorityOrder);
    const priorityGroups = new Map();

    if (priorityValues.length === 0) {
      priorityGroups.set(1, nonExemptLegacies);
    } else {
      for (const bequest of nonExemptLegacies) {
        const priority = Number.isInteger(bequest.reductionPriorityOrder)
          ? bequest.reductionPriorityOrder
          : Math.max(...priorityValues) + 1;
        if (!priorityGroups.has(priority)) priorityGroups.set(priority, []);
        priorityGroups.get(priority).push(bequest);
      }
      if (nonExemptLegacies.some(bequest => !Number.isInteger(bequest.reductionPriorityOrder))) {
        requiresCounselVerification = true;
        warnings.push('WARN_SECTION112_PARTIAL_PRIORITY_ORDER: Some non-exempt legacies have no explicit priority; they are provisionally placed after explicitly ranked legacies and reduced pro-rata as a final group.');
      }
    }

    const reducedById = new Map();
    let totalReductionFromLegacies = 0;
    for (const priority of [...priorityGroups.keys()].sort((a, b) => a - b)) {
      if (remainingExcessToReduce <= 0) break;
      const group = priorityGroups.get(priority);
      const reducedGroup = reduceProRata(group, remainingExcessToReduce);
      const groupReduction = reducedGroup.reduce((sum, item) => sum + item.reductionAmount, 0);
      for (let index = 0; index < group.length; index += 1) {
        reducedById.set(group[index], reducedGroup[index].reductionAmount);
      }
      totalReductionFromLegacies += groupReduction;
      remainingExcessToReduce = Math.max(0, remainingExcessToReduce - groupReduction);
    }

    const reducedLegacies = itemizedBequests.map(bequest => {
      const reductionAmount = reducedById.get(bequest) || 0;
      return {
        assetId: bequest.assetId,
        desc: bequest.desc,
        beneficiary: bequest.beneficiary,
        beneficiaryId: bequest.beneficiaryId || null,
        originalValue: bequest.bequestValue,
        reductionAmount,
        netValueAfterReduction: bequest.bequestValue - reductionAmount,
        reductionPercentage: bequest.bequestValue > 0 ? (reductionAmount / bequest.bequestValue) * 100 : 0,
        isExemptFromReduction: bequest.isExemptFromReduction === true,
        reductionPriorityOrder: bequest.reductionPriorityOrder,
        statutorySection: 'Section 111(a) & 112'
      };
    });

    // Section 111(b)/113: reduce inter vivos gifts latest-first. Gifts on the
    // same date are reduced pro-rata under Section 114. Unknown dates are not
    // silently assigned an invented chronological position.
    const eligibleGifts = processedLifetimeGifts.filter(gift => gift.isSubjectToReduction);
    const datedGiftGroups = new Map();
    const undatedGifts = [];
    for (const gift of eligibleGifts) {
      const giftDateKey = getGiftDateKey(gift.date);
      if (!giftDateKey) {
        undatedGifts.push(gift);
        continue;
      }
      if (!datedGiftGroups.has(giftDateKey)) datedGiftGroups.set(giftDateKey, []);
      datedGiftGroups.get(giftDateKey).push(gift);
    }

    const reductionFromGifts = [];
    let totalReductionFromGifts = 0;
    for (const date of [...datedGiftGroups.keys()].sort((a, b) => b.localeCompare(a))) {
      const group = datedGiftGroups.get(date);
      const reducedGroup = reduceProRata(group.map(gift => ({ ...gift, bequestValue: gift.value })), remainingExcessToReduce);
      const groupReduction = reducedGroup.reduce((sum, gift) => sum + gift.reductionAmount, 0);
      for (const gift of reducedGroup) {
        reductionFromGifts.push({
          id: gift.id,
          desc: gift.desc,
          date: gift.date,
          originalValue: gift.value,
          reductionAmount: gift.reductionAmount,
          netValueAfterReduction: gift.value - gift.reductionAmount,
          isReduced: gift.reductionAmount > 0,
          statutorySection: 'Section 113/114'
        });
      }
      totalReductionFromGifts += groupReduction;
      remainingExcessToReduce = Math.max(0, remainingExcessToReduce - groupReduction);
      if (remainingExcessToReduce <= 0) break;
    }

    if (undatedGifts.length > 0) {
      requiresCounselVerification = true;
      warnings.push('WARN_SECTION113_GIFT_DATE_UNAVAILABLE: One or more lifetime gifts lack a valid incurred date and were not chronologically reduced.');
      for (const gift of undatedGifts) {
        reductionFromGifts.push({
          id: gift.id,
          desc: gift.desc,
          date: gift.date,
          originalValue: gift.value,
          reductionAmount: 0,
          netValueAfterReduction: gift.value,
          isReduced: false,
          statutorySection: 'Section 113 — date unavailable; not reduced automatically'
        });
      }
    }

    if (remainingExcessToReduce > 0 && exemptLegacies.length > 0) {
      requiresCounselVerification = true;
      warnings.push('WARN_SECTION112_LEGITIME_IMPASSE_COUNSEL: Non-exempt legacies and eligible inter vivos gifts are insufficient. Exempt legacies were not reduced; the Section 83/112 conflict requires judicial/counsel determination.');
    }

    reductionSchedule = {
      excess,
      statutoryDisposableQuota,
      totalDispositionsSubjectToQuota,
      totalReductionFromLegacies,
      totalReductionFromGifts,
      unabsorbedExcess: remainingExcessToReduce,
      legacies: reducedLegacies,
      lifetimeGifts: reductionFromGifts,
      exemptLegaciesPreserved: exemptLegacies.map(item => ({
        assetId: item.assetId,
        beneficiary: item.beneficiary,
        originalValue: item.bequestValue,
        netValueAfterReduction: item.bequestValue
      }))
    };
  }

  const mathematicalStatus = isCompliant
    ? CALCULATION_STATUS.COMPLIANT
    : CALCULATION_STATUS.INOFFICIOUS_BREACH;
  const isProvisional = requiresCounselVerification || hasSection112Conflict;
  const status = isProvisional
    ? CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL
    : (blockers.length > 0 ? CALCULATION_STATUS.INOFFICIOUS_BREACH : CALCULATION_STATUS.COMPLIANT);
  const advisories = [];
  if (totalSection97Collations > 0) advisories.push('ADV_SECTION89_SECTION97_MASS_ADDITION');
  if (potentialSection97_3Credits > 0) advisories.push('WARN_SECTION97_3_EVIDENCE_UNVERIFIED');
  if (hasSection112Conflict) advisories.push('WARN_SECTION112_CONFLICTING_INSTRUCTIONS');

  return {
    status,
    mathematicalStatus,
    statusMessage: isProvisional
      ? 'PROVISIONAL ADVISORY: Arithmetic is available, but statutory interpretation requires qualified Goa succession-law counsel.'
      : (blockers.length > 0 ? 'INOFFICIOUS DISPOSITION DETECTED' : 'SECTION 83/89 COMPLIANCE VERIFIED'),
    requiresCounselVerification: isProvisional,
    advisories,
    section89ComputationBase,
    section89BaseIncludesSection97Collations: totalSection97Collations > 0,
    statutoryLegitimeValue,
    statutoryDisposableQuota,
    legitimeDistribution,
    section105Restitution,
    totalBequestValue,
    totalDispositionsSubjectToQuota,
    excessOrShortfall: excess,
    reductionSchedule,
    legitimeDescription,
    itemizedAssets,
    itemizedBequests,
    totalDebts,
    totalAllLifetimeGifts,
    totalSection97Collations,
    dispensedCollationExpenses,
    excludedCollationExpenses,
    potentialSection97_3Credits,
    processedCollations,
    descendantCollationAdvancements,
    thirdPartyLifetimeGifts,
    blockers,
    warnings
  };
}
