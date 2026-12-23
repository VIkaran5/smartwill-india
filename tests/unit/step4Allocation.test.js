import { describe, it, expect, beforeEach } from 'vitest';
import { STEP_GUARDS, GUARD_ERROR_CODES } from '../../js/wizard/guards.js';
import { calculateSplitEqually, renderAllocations, getAllocStatus } from '../../js/render/allocations.js';
import { removeBeneficiary } from '../../js/render/beneficiaries.js';
import { CURRENT_SCHEMA_VERSION, serializeDraft, migrateDraft } from '../../js/services/draftSerializer.js';
import { getState, resetState, updateState } from '../../js/state/store.js';
import { validateDraftForPdfIssuance } from '../../js/wizard/preflightValidator.js';
import { createSecurePdfGenerator } from '../../js/wizard/securePdfGenerator.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validateAssetAllocations } = require('../../api/_lib/validation/assetAllocationValidator.cjs');

const validBeneficiaries = [
  { id: 1, name: 'Priya Sharma', relation: 'Daughter' },
  { id: 2, name: 'Rahul Sharma', relation: 'Son' }
];

const validAsset = {
  id: 10,
  type: 'Bank Account / FD',
  desc: 'SBI Savings Account',
  value: 100000,
  details: { bankName: 'SBI', accType: 'Savings Account', last4: '1234', branch: 'Nellore' },
  allocations: [
    { beneficiaryId: 1, percentage: 60 },
    { beneficiaryId: 2, percentage: 40 }
  ]
};

function validState(overrides = {}) {
  return {
    beneficiaries: structuredClone(validBeneficiaries),
    assets: [structuredClone(validAsset)],
    residuary: {
      allocations: [
        { beneficiaryId: 1, percentage: 60 },
        { beneficiaryId: 2, percentage: 40 }
      ]
    },
    ...overrides
  };
}

describe('Wizard Step 4 allocation invariants', () => {
  beforeEach(() => {
    resetState();
  });

  it('rejects more than 100 beneficiaries and accepts exactly 100 valid IDs', () => {
    const makeBeneficiaries = count => Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      name: `Person ${String.fromCharCode(65 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`,
      relation: 'Other'
    }));
    expect(STEP_GUARDS.BENEFICIARIES({ beneficiaries: makeBeneficiaries(100) }).ok).toBe(true);
    const rejected = STEP_GUARDS.BENEFICIARIES({ beneficiaries: makeBeneficiaries(101) });
    expect(rejected.ok).toBe(false);
    expect(rejected.code).toBe(GUARD_ERROR_CODES.EXCEEDS_MAX_BENEFICIARIES);
  });

  it('rejects normalized ID collisions between numeric and string IDs', () => {
    const result = STEP_GUARDS.BENEFICIARIES({ beneficiaries: [
      { id: 1, name: 'Priya Sharma', relation: 'Daughter' },
      { id: ' 1 ', name: 'Rahul Sharma', relation: 'Son' }
    ] });
    expect(result.code).toBe(GUARD_ERROR_CODES.DUPLICATE_BENEFICIARY_ID);
  });

  it('accepts a valid exact 100% allocation against active beneficiaries', () => {
    expect(STEP_GUARDS.ALLOCATION(validState()).ok).toBe(true);
  });

  it('shared Goa exemption: card hidden implies STEP_GUARDS.ALLOCATION never asks for residuary', async () => {
    const { setCryptographicContextVerifier } = await import('../../js/legal/evidenceValidator.js');
    setCryptographicContextVerifier((ctx) => ctx.claims);
    const goaVerifiedNoAdjacentStatus = {
      personal: {
        addressState: 'Maharashtra',
        placeOfBirth: 'Panaji, Goa',
        dob: '1958-04-12'
      },
      // Verified v3 server context says GOA_APPLICABLE, without duplicating status on
      // legalEvaluation.jurisdiction.status: resolveGoaJurisdictionStatus returns GOA_APPLICABLE
      // (card hidden), while guards.js's simpler rule only checked adjacent fields + addressState!
      legalEvaluation: {
        snapshotHash: 'a'.repeat(64),
        authenticatedServerContext: {
          claims: {
            version: 3,
            purpose: 'LEGAL_EVALUATION',
            jurisdictionStatus: 'GOA_APPLICABLE',
            snapshotHash: 'a'.repeat(64),
            expiresAt: Date.now() + 60000
          },
          signature: 'b'.repeat(64)
        }
      },
      beneficiaries: structuredClone(validBeneficiaries),
      assets: [structuredClone(validAsset)],
      residuary: { allocations: [] }
    };
    try {
      document.body.innerHTML = '<div id="allocationContainer"></div><div id="residuaryAllocationCard"></div><div id="residuaryAllocBody"></div><span id="residuary-alloc-badge"></span>';
      updateState(goaVerifiedNoAdjacentStatus);
      renderAllocations();
      const card = document.getElementById('residuaryAllocationCard');
      expect(card.classList.contains('hidden')).toBe(true);
      const { getWizardState } = await import('../../js/wizard/stateAdapter.js');
      const { domainState } = getWizardState();
      expect(STEP_GUARDS.ALLOCATION(domainState).ok).toBe(true);
    } finally {
      setCryptographicContextVerifier(null);
    }
  });

  it('rejects negative-offset, zero, fractional and out-of-range percentages', () => {
    const cases = [
      [{ beneficiaryId: 1, percentage: 150 }, { beneficiaryId: 2, percentage: -50 }],
      [{ beneficiaryId: 1, percentage: 100 }, { beneficiaryId: 2, percentage: 0 }],
      [{ beneficiaryId: 1, percentage: 33.5 }, { beneficiaryId: 2, percentage: 66.5 }],
      [{ beneficiaryId: 1, percentage: 101 }]
    ];
    for (const allocations of cases) {
      const result = STEP_GUARDS.ALLOCATION(validState({ assets: [{ ...validAsset, allocations }] }));
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_ALLOCATION_PERCENTAGE);
    }
  });

  it('does not show a valid 100% status for invalid rows that mathematically offset', () => {
    const status = getAllocStatus(100, false);
    expect(status.badgeClass).toBe('badge-invalid');
    expect(status.text).toBe('Invalid allocation entries');
  });

  it('rejects malformed allocation rows without throwing', () => {
    const result = STEP_GUARDS.ALLOCATION(validState({
      assets: [{ ...validAsset, allocations: [null, { beneficiaryId: 1, percentage: 100 }] }]
    }));
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD);
  });

  it('rejects stale beneficiary references and duplicate beneficiary rows', () => {
    const stale = STEP_GUARDS.ALLOCATION(validState({
      assets: [{ ...validAsset, allocations: [{ beneficiaryId: 999, percentage: 100 }] }]
    }));
    expect(stale.code).toBe(GUARD_ERROR_CODES.ALLOCATION_BENEFICIARY_NOT_FOUND);

    const duplicate = STEP_GUARDS.ALLOCATION(validState({
      assets: [{ ...validAsset, allocations: [
        { beneficiaryId: 1, percentage: 50 }, { beneficiaryId: '1', percentage: 50 }
      ] }]
    }));
    expect(duplicate.code).toBe(GUARD_ERROR_CODES.DUPLICATE_ASSET_ALLOCATION);
  });

  it('validates Section 112 metadata types and priority values', () => {
    const invalidFlag = STEP_GUARDS.ALLOCATION(validState({
      assets: [{ ...validAsset, allocations: [
        { beneficiaryId: 1, percentage: 100, isExemptFromReduction: 'true' }
      ] }]
    }));
    expect(invalidFlag.code).toBe(GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD);

    const invalidPriority = STEP_GUARDS.ALLOCATION(validState({
      assets: [{ ...validAsset, allocations: [
        { beneficiaryId: 1, percentage: 100, reductionPriorityOrder: 0 }
      ] }]
    }));
    expect(invalidPriority.code).toBe(GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD);
  });

  it('creates balanced whole-number splits for 0, 1, 3, 6, 7 and 100 beneficiaries', () => {
    expect(calculateSplitEqually([])).toEqual([]);
    expect(calculateSplitEqually([{ id: 1 }])).toEqual([{ beneficiaryId: 1, percentage: 100 }]);
    expect(calculateSplitEqually([{ id: 1 }, { id: 2 }, { id: 3 }]).map(item => item.percentage)).toEqual([34, 33, 33]);
    expect(calculateSplitEqually(Array.from({ length: 6 }, (_, index) => ({ id: index + 1 }))).map(item => item.percentage)).toEqual([17, 17, 17, 17, 16, 16]);
    expect(calculateSplitEqually(Array.from({ length: 7 }, (_, index) => ({ id: index + 1 }))).map(item => item.percentage)).toEqual([15, 15, 14, 14, 14, 14, 14]);
    const hundred = calculateSplitEqually(Array.from({ length: 100 }, (_, index) => ({ id: index + 1 })));
    expect(hundred.length).toBe(100);
    expect(hundred.reduce((sum, item) => sum + item.percentage, 0)).toBe(100);
    expect(() => calculateSplitEqually(Array.from({ length: 101 }, (_, index) => ({ id: index + 1 })))).toThrow();
  });

  it('does not mutate assets or dispatch a state update during allocation rendering', () => {
    updateState({ beneficiaries: structuredClone(validBeneficiaries), assets: [{ ...structuredClone(validAsset), allocations: undefined }] });
    const before = getState().assets;
    const container = document.createElement('div');
    container.id = 'allocationContainer';
    document.body.appendChild(container);
    const originalDispatch = window.dispatchEvent;
    let stateEvents = 0;
    window.dispatchEvent = event => {
      if (event?.type === 'smartwill_state_change') stateEvents += 1;
      return originalDispatch.call(window, event);
    };
    try {
      renderAllocations();
      expect(getState().assets).toEqual(before);
      expect(stateEvents).toBe(0);
    } finally {
      window.dispatchEvent = originalDispatch;
      container.remove?.();
    }
  });

  it('cancelling beneficiary deletion makes zero state updates', () => {
    updateState(validState());
    const before = getState();
    const originalConfirm = window.confirm;
    const originalDispatch = window.dispatchEvent;
    let confirmCalls = 0;
    let stateEvents = 0;
    window.confirm = () => { confirmCalls += 1; return false; };
    window.dispatchEvent = event => {
      if (event?.type === 'smartwill_state_change') stateEvents += 1;
      return originalDispatch.call(window, event);
    };
    const originalGetElementById = document.getElementById;
    document.getElementById = id => id === 'beneficiariesContainer' ? null : originalGetElementById.call(document, id);
    try {
      expect(removeBeneficiary(1)).toBe(false);
      expect(getState().beneficiaries).toEqual(before.beneficiaries);
      expect(getState().assets).toEqual(before.assets);
      expect(confirmCalls).toBe(1);
      expect(stateEvents).toBe(0);
    } finally {
      window.confirm = originalConfirm;
      window.dispatchEvent = originalDispatch;
      document.getElementById = originalGetElementById;
    }
  });

  it('confirmed beneficiary deletion performs one update and preserves unaffected shares', () => {
    const source = validState({
      assets: [
        { ...structuredClone(validAsset), allocations: [
          { beneficiaryId: 1, percentage: 60 }, { beneficiaryId: 2, percentage: 40 }
        ] },
        { id: 11, type: 'Vehicle', allocations: [{ beneficiaryId: 2, percentage: 100 }] }
      ]
    });
    updateState(source);
    const originalDispatch = window.dispatchEvent;
    const originalConfirm = window.confirm;
    let confirmCalls = 0;
    let stateEvents = 0;
    window.confirm = () => { confirmCalls += 1; return true; };
    window.dispatchEvent = event => {
      if (event?.type === 'smartwill_state_change') stateEvents += 1;
      return originalDispatch.call(window, event);
    };
    const originalGetElementById = document.getElementById;
    document.getElementById = id => id === 'beneficiariesContainer' ? null : originalGetElementById.call(document, id);
    try {
      expect(removeBeneficiary(1)).toBe(true);
      expect(confirmCalls).toBe(1);
      expect(stateEvents).toBe(1);
      const updated = getState();
      expect(updated.beneficiaries.map(item => item.id)).toEqual([2]);
      expect(updated.assets[0].allocations).toEqual([{ beneficiaryId: 2, percentage: 40 }]);
      expect(updated.assets[1].allocations).toEqual([{ beneficiaryId: 2, percentage: 100 }]);
      expect(STEP_GUARDS.ALLOCATION(updated).code).toBe(GUARD_ERROR_CODES.ALLOCATION_INCOMPLETE);
    } finally {
      window.confirm = originalConfirm;
      window.dispatchEvent = originalDispatch;
      document.getElementById = originalGetElementById;
    }
  });

  it('serializes actual asset detail keys and allocations while stripping unknown fields', () => {
    const serialized = serializeDraft({
      assets: [{
        ...structuredClone(validAsset),
        details: { ...validAsset.details, unexpected: 'strip-me' },
        allocations: [{ beneficiaryId: 1, percentage: 100, isExemptFromReduction: true, uiFlag: true }],
        unexpectedAssetField: 'strip-me'
      }],
      beneficiaries: structuredClone(validBeneficiaries)
    });
    expect(serialized.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(serialized.assets[0].details).toEqual(validAsset.details);
    expect(serialized.assets[0].allocations).toEqual([{ beneficiaryId: 1, percentage: 100, isExemptFromReduction: true }]);
    expect(serialized.assets[0].unexpectedAssetField).toBeUndefined();
  });

  it('preserves the existing UI detail fields for all seven asset categories', () => {
    const cases = [
      ['Bank Account / FD', { bankName: 'SBI', accType: 'Savings Account', last4: '1234', branch: 'Nellore' }],
      ['Property / Land', { propType: 'Flat', unitNo: '402', locality: 'Green View', city: 'Hyderabad', surveyNo: '42/A', ownershipShare: '50%' }],
      ['Mutual Funds / Stocks', { platform: 'Zerodha', clientId: 'ABC123' }],
      ['Gold / Jewelry', { weight: '120 grams', location: 'Home locker' }],
      ['Insurance Policy', { provider: 'LIC', policyType: 'Term Life Insurance', policyNo: 'POL123' }],
      ['Vehicle', { vehicleType: 'Car / 4-Wheeler', makeModel: 'Honda City', regNo: 'AP 26 AB 1234' }],
      ['Other Asset', { assetName: 'EPF', title: 'Provident Fund', details: 'UAN ending 1234' }]
    ];
    for (const [type, details] of cases) {
      const serialized = serializeDraft({ assets: [{ id: 1, type, details: { ...details, unknownKey: 'discard' }, allocations: [] }] });
      expect(serialized.assets[0].details).toEqual(details);
    }
  });

  it('round-trips allocations, Section 112 metadata and category details through serialize/migrate', () => {
    const source = {
      assets: [{
        ...structuredClone(validAsset),
        allocations: [
          { beneficiaryId: 1, percentage: 60, isExemptFromReduction: false, reductionPriorityOrder: 1 },
          { beneficiaryId: 2, percentage: 40 }
        ]
      }],
      beneficiaries: structuredClone(validBeneficiaries)
    };
    const serialized = serializeDraft(source);
    const restored = migrateDraft(serialized);
    expect(restored.assets[0].allocations).toEqual(source.assets[0].allocations);
    expect(restored.assets[0].details).toEqual(source.assets[0].details);
  });

  it('migrates legacy missing allocations to an empty array without synthetic shares', () => {
    const migrated = migrateDraft({ schemaVersion: 6, assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' } }] });
    expect(migrated.schemaVersion).toBe(7);
    expect(migrated.assets[0].allocations).toEqual([]);
  });

  it('pre-flight blocks an under-allocated draft and accepts a valid allocation', () => {
    expect(validateDraftForPdfIssuance(validState()).ok).toBe(true);
    const invalid = validState({ assets: [{ ...validAsset, allocations: [{ beneficiaryId: 1, percentage: 50 }] }] });
    expect(validateDraftForPdfIssuance(invalid).ok).toBe(false);
  });

  it('secure PDF wrapper never invokes the raw renderer for invalid drafts and passes valid drafts through', async () => {
    let rawCalls = 0;
    const rawRenderer = async data => { rawCalls += 1; return { generated: true, data }; };
    const notify = () => {};
    const secure = createSecurePdfGenerator(rawRenderer, validateDraftForPdfIssuance, notify);
    const invalid = validState({ assets: [{ ...validAsset, allocations: [{ beneficiaryId: 1, percentage: 40 }] }] });
    let blocked = false;
    try { await secure(invalid); } catch (error) { blocked = error.message.includes('PDF Generation Blocked'); }
    expect(blocked).toBe(true);
    expect(rawCalls).toBe(0);
    const valid = validState();
    const result = await secure(valid);
    expect(result.generated).toBe(true);
    expect(rawCalls).toBe(1);
  });

  it('server validator rejects incomplete allocations and accepts valid active references', () => {
    expect(validateAssetAllocations(validState()).ok).toBe(true);
    const invalid = validateAssetAllocations(validState({
      assets: [{ ...validAsset, allocations: [{ beneficiaryId: 1, percentage: 50 }] }]
    }));
    expect(invalid.ok).toBe(false);
    expect(invalid.code).toBe('ERR_ASSET_ALLOCATION_INCOMPLETE');
  });

  it('allocation guard and server validator enforce the global 100-beneficiary limit', () => {
    const beneficiaries = Array.from({ length: 101 }, (_, index) => ({ id: index + 1 }));
    const clientResult = STEP_GUARDS.ALLOCATION({ beneficiaries, assets: [validAsset] });
    expect(clientResult.code).toBe(GUARD_ERROR_CODES.EXCEEDS_MAX_BENEFICIARIES);
    const serverResult = validateAssetAllocations({ beneficiaries, assets: [validAsset] });
    expect(serverResult.code).toBe('ERR_MAX_BENEFICIARIES_EXCEEDED');
  });

  it('server validator rejects missing beneficiaries, duplicate IDs and unknown allocation fields', () => {
    expect(validateAssetAllocations({ beneficiaries: [], assets: [validAsset] }).ok).toBe(false);
    const duplicate = validateAssetAllocations(validState({
      beneficiaries: [{ id: 1 }, { id: '1' }]
    }));
    expect(duplicate.code).toBe('ERR_DUPLICATE_BENEFICIARY_ID');
    const unknownField = validateAssetAllocations(validState({
      assets: [{ ...validAsset, allocations: [{ beneficiaryId: 1, percentage: 100, arbitrary: true }] }]
    }));
    expect(unknownField.code).toBe('ERR_INVALID_ASSET_ALLOCATION');
  });

  it('enforces cross-boundary contract symmetry for beneficiary IDs between client and server', () => {
    // 1. Symmetrical acceptance with canonical contract: beneficiary.id and allocation.beneficiaryId
    const canonicalState = validState();
    const clientValid = STEP_GUARDS.ALLOCATION(canonicalState);
    const serverValid = validateAssetAllocations(canonicalState);
    expect(clientValid.ok).toBe(true);
    expect(serverValid.ok).toBe(true);

    // 2. Symmetrical rejection when beneficiary record provides beneficiaryId instead of canonical id
    const asymmetricPayload = validState({
      beneficiaries: [
        { beneficiaryId: 1, name: 'Priya Sharma', relation: 'Daughter' },
        { id: 2, name: 'Rahul Sharma', relation: 'Son' }
      ]
    });
    const clientRejection = STEP_GUARDS.ALLOCATION(asymmetricPayload);
    const serverRejection = validateAssetAllocations(asymmetricPayload);
    expect(clientRejection.ok).toBe(false);
    expect(clientRejection.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID);
    expect(serverRejection.ok).toBe(false);
    expect(serverRejection.code).toBe('ERR_INVALID_BENEFICIARY_ID');

    // 3. Symmetrical rejection when beneficiary record has null, empty, or undefined id
    const missingIdPayload = validState({
      beneficiaries: [
        { name: 'Priya Sharma', relation: 'Daughter' },
        { id: 2, name: 'Rahul Sharma', relation: 'Son' }
      ]
    });
    expect(STEP_GUARDS.ALLOCATION(missingIdPayload).ok).toBe(false);
    expect(STEP_GUARDS.ALLOCATION(missingIdPayload).code).toBe(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID);
    expect(validateAssetAllocations(missingIdPayload).ok).toBe(false);
    expect(validateAssetAllocations(missingIdPayload).code).toBe('ERR_INVALID_BENEFICIARY_ID');
  });
});
