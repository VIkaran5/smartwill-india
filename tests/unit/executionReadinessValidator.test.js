import { describe, it, expect } from 'vitest';
import {
  validateExecutionReadiness,
  validateNonGoaExecutionReadiness
} from '../../api/_lib/validation/executionReadinessValidator.js';
import { createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

describe('Stage 4 WP4.3: Execution-Readiness Preflight Validator (Unit Tests)', () => {
  function createCleanWillFixture(overrides = {}) {
    return {
      hasNoCollationsDeclared: true,
      collations: [],
      hasNoLifetimeGiftsDeclared: true,
      lifetimeGifts: [],
      assets: [
        {
          id: 'asset_house_01',
          type: 'Property / Land',
          desc: 'Ancestral residential house in Margao',
          value: 5000000,
          ownershipPercentage: 100,
          details: {
            titleDocType: 'REGISTERED_SALE_DEED',
            registrationNumber: 'SRO-MAR-1998/1234',
            subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
            registrationDate: '1998-05-12',
            surveyNo: '124/5-A'
          }
        },
        {
          id: 'asset_bank_01',
          type: 'Bank Account / FD',
          desc: 'Savings bank account at SBI Panaji',
          value: 1000000,
          ownershipPercentage: 100,
          details: {
            bankName: 'State Bank of India',
            accountNumber: '123456789012'
          }
        }
      ],
      ...overrides
    };
  }

  function createCleanCalculationFixture(overrides = {}) {
    return {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      totalDebts: 0,
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: 'DET-AUTH-TEST-01',
        regime: 'SEPARATION_OF_ASSETS',
        verifiedAt: '2026-11-19T10:00:00Z',
        evidenceRefs: [{ evidenceId: 'EV-1', verificationId: 'VER-1' }]
      },
      itemizedAssets: [
        {
          id: 'asset_house_01',
          desc: 'Ancestral residential house in Margao',
          grossValue: 5000000,
          testatorPercentage: 100,
          testatorValue: 5000000,
          legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
          restrictions: []
        },
        {
          id: 'asset_bank_01',
          desc: 'Savings bank account at SBI Panaji',
          grossValue: 1000000,
          testatorPercentage: 100,
          testatorValue: 1000000,
          legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
          restrictions: []
        }
      ],
      ...overrides
    };
  }

  it('UT-01: Happy Path — Clean eligible estate passes validation', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(true);
    expect(result.subCode).toBeNull();
  });

  it('UT-02: Rejects malformed collation declaration (object)', () => {
    const will = createCleanWillFixture({ collations: { id: 'col_1' } });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MALFORMED_COLLATION_DECLARATION');
  });

  it('UT-03: Rejects malformed collation declaration (string)', () => {
    const will = createCleanWillFixture({ collations: 'none' });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MALFORMED_COLLATION_DECLARATION');
  });

  it('UT-04: Rejects incomplete collation declaration (hasNoCollationsDeclared: false with empty array)', () => {
    const will = createCleanWillFixture({ hasNoCollationsDeclared: false, collations: [] });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_COLLATION_DECLARATION');
  });

  it('UT-05: Rejects missing collation declaration (hasNoCollationsDeclared: null with empty array)', () => {
    const will = createCleanWillFixture({ hasNoCollationsDeclared: null, collations: [] });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_COLLATION_DECLARATION');
  });

  it('UT-06: Rejects contradictory collation declaration (true with positive records)', () => {
    const will = createCleanWillFixture({
      hasNoCollationsDeclared: true,
      collations: [{ id: 'col_1', amount: 5000 }]
    });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_CONTRADICTORY_COLLATION_DECLARATION');
  });

  it('UT-07: Rejects positive Section 97 collations for automated MVP', () => {
    const will = createCleanWillFixture({
      hasNoCollationsDeclared: false,
      collations: [{ id: 'col_1', amount: 50000 }]
    });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_POSITIVE_COLLATIONS_BLOCKED');
  });

  it('UT-08: Rejects malformed lifetime gift declaration (number)', () => {
    const will = createCleanWillFixture({ lifetimeGifts: 50000 });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MALFORMED_LIFETIME_GIFT_DECLARATION');
  });

  it('UT-09: Rejects malformed lifetime gift declaration (string)', () => {
    const will = createCleanWillFixture({ lifetimeGifts: 'none' });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MALFORMED_LIFETIME_GIFT_DECLARATION');
  });

  it('UT-10: Rejects incomplete lifetime gift declaration (hasNoLifetimeGiftsDeclared: false with empty array)', () => {
    const will = createCleanWillFixture({ hasNoLifetimeGiftsDeclared: false, lifetimeGifts: [] });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_LIFETIME_GIFT_DECLARATION');
  });

  it('UT-11: Rejects missing lifetime gift declaration (hasNoLifetimeGiftsDeclared: null with empty array)', () => {
    const will = createCleanWillFixture({ hasNoLifetimeGiftsDeclared: null, lifetimeGifts: [] });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_LIFETIME_GIFT_DECLARATION');
  });

  it('UT-12: Rejects contradictory lifetime gift declaration (true with positive records)', () => {
    const will = createCleanWillFixture({
      hasNoLifetimeGiftsDeclared: true,
      lifetimeGifts: [{ id: 'gift_1', value: 100000 }]
    });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_CONTRADICTORY_LIFETIME_GIFT_DECLARATION');
  });

  it('UT-13: Rejects positive Section 89 lifetime gifts for automated MVP', () => {
    const will = createCleanWillFixture({
      hasNoLifetimeGiftsDeclared: false,
      lifetimeGifts: [{ id: 'gift_1', value: 100000 }]
    });
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_LIFETIME_GIFTS_BLOCKED');
  });

  it('UT-14: Rejects declared asset with missing or blank string ID', () => {
    const will = createCleanWillFixture();
    will.assets[0].id = '   ';
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_ID_INVALID');
  });

  it('UT-15: Rejects duplicate declared asset IDs', () => {
    const will = createCleanWillFixture();
    will.assets[1].id = will.assets[0].id;
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_DUPLICATE_DECLARED_ASSET_ID');
  });

  it('UT-16: Rejects missing authoritative calculation context', () => {
    const will = createCleanWillFixture();
    const result = validateExecutionReadiness(will, null);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_MISSING_AUTHORITATIVE_CALCULATION');
  });

  it('UT-17: Rejects calculation when estate is insolvent', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture({ status: 'ESTATE_INSOLVENT', mathematicalStatus: 'ESTATE_INSOLVENT' });
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_CALCULATION_ESTATE_INSOLVENT');
  });

  it('UT-18: Rejects calculation when status is inofficious breach', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture({ status: 'INOFFICIOUS_BREACH', mathematicalStatus: 'INOFFICIOUS_BREACH' });
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_CALCULATION_NOT_COMPLIANT');
  });

  it('UT-19: Rejects declared asset with 0 matches in itemizedAssets', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].id = 'other_id';
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_CALCULATION_UNRESOLVED');
  });

  it('UT-20: Rejects calculation with duplicate calculated asset IDs', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[1].id = calc.itemizedAssets[0].id;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_DUPLICATE_CALCULATED_ASSET_ID');
  });

  it('UT-21: Rejects extra calculated asset absent from declared assets', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets.push({
      id: 'asset_extra_99',
      desc: 'Unregistered Extra Asset',
      grossValue: 500000,
      testatorPercentage: 100,
      testatorValue: 500000,
      legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
      restrictions: []
    });
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_EXTRA_CALCULATED_ASSET');
  });

  it('UT-22: Rejects out-of-range calculated ownership percentage (>100 or <=0)', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].testatorPercentage = 150;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INVALID_DISPOSABLE_PERCENTAGE');
  });

  it('UT-23: Rejects non-finite calculated ownership percentage (NaN)', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].testatorPercentage = NaN;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INVALID_DISPOSABLE_PERCENTAGE');
  });

  it('UT-24: Rejects negative calculated testator value', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].testatorValue = -5000;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INVALID_CALCULATED_VALUE');
  });

  it('UT-25: Rejects non-finite calculated testator value (NaN)', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].testatorValue = NaN;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INVALID_CALCULATED_VALUE');
  });

  it('UT-26: Rejects Section 219 restricted community property (COMMUNITY_SPECIFIC_ASSET_RESTRICTED)', () => {
    const will = createCleanWillFixture();
    will.assets[0].ownershipPercentage = 50; // Declared marital interest
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].legalClass = 'COMMUNITY_SPECIFIC_ASSET_RESTRICTED';
    calc.itemizedAssets[0].testatorPercentage = 0;
    calc.itemizedAssets[0].testatorValue = 0;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_DISPOSITION_PROHIBITED');
  });

  it('UT-27: Rejects unsupported legal classification', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].legalClass = 'FOREIGN_COMMON_LAW_TRUST';
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_UNSUPPORTED_LEGAL_CLASS');
  });

  it('UT-28: Rejects immovable asset missing titleDocType', () => {
    const will = createCleanWillFixture();
    delete will.assets[0].details.titleDocType;
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
  });

  it('UT-29: Rejects immovable asset missing registrationNumber', () => {
    const will = createCleanWillFixture();
    will.assets[0].details.registrationNumber = '   ';
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
  });

  it('UT-30: Rejects immovable asset missing subRegistrarOffice', () => {
    const will = createCleanWillFixture();
    delete will.assets[0].details.subRegistrarOffice;
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
  });

  it('UT-31: Rejects immovable asset missing surveyNo', () => {
    const will = createCleanWillFixture();
    delete will.assets[0].details.surveyNo;
    const calc = createCleanCalculationFixture();
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
  });

  it('UT-32: Rejects missing declared assets', () => {
    const will = createCleanWillFixture({ assets: undefined });
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_DECLARED_ASSETS_MISSING');
  });

  it('UT-33: Rejects empty declared assets', () => {
    const will = createCleanWillFixture({ assets: [] });
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_DECLARED_ASSETS_MISSING');
  });

  it('UT-34: Rejects malformed declared assets', () => {
    const will = createCleanWillFixture({ assets: 'none' });
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_DECLARED_ASSETS_MISSING');
  });

  it('UT-35: Rejects empty calculated itemizedAssets', () => {
    const result = validateExecutionReadiness(createCleanWillFixture(), createCleanCalculationFixture({ itemizedAssets: [] }));
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_CALCULATION_ITEMIZED_ASSETS_MISSING');
  });

  it('UT-36: Rejects malformed calculated itemizedAssets', () => {
    const result = validateExecutionReadiness(createCleanWillFixture(), createCleanCalculationFixture({ itemizedAssets: {} }));
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_CALCULATION_ITEMIZED_ASSETS_MISSING');
  });

  it('UT-37: Preserves ID type identity (numeric 1 does not match string "1")', () => {
    const will = createCleanWillFixture();
    will.assets[0].id = 1;
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].id = '1';
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_CALCULATION_UNRESOLVED');
  });

  it('UT-38: Accepts canonical positive numeric IDs without coercion', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    will.assets.forEach((asset, index) => { asset.id = index + 1; });
    calc.itemizedAssets.forEach((asset, index) => { asset.id = index + 1; });
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(true);
  });

  it('UT-39: Rejects calculator index fallback when original asset ID is missing', () => {
    const will = createCleanWillFixture();
    delete will.assets[0].id;
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].id = 0; // mirrors `a.id || idx` for a missing first asset ID
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_ID_INVALID');
  });

  it('UT-40: Rejects zero declared underlying ownership separately', () => {
    const will = createCleanWillFixture();
    will.assets[0].ownershipPercentage = 0;
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ZERO_DECLARED_OWNERSHIP');
  });

  it('UT-41: Rejects zero calculated disposable interest separately', () => {
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].testatorPercentage = 0;
    const result = validateExecutionReadiness(createCleanWillFixture(), calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INVALID_DISPOSABLE_PERCENTAGE');
  });

  it('UT-42: Rejects registrationYear without registrationDate', () => {
    const will = createCleanWillFixture();
    will.assets[0].details.registrationYear = '1998';
    delete will.assets[0].details.registrationDate;
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
    expect(result.details[0].missingFields).toContain('registrationDate');
  });

  it('UT-43: Rejects invalid calendar registration date', () => {
    const will = createCleanWillFixture();
    will.assets[0].details.registrationDate = '1998-02-31';
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
  });

  it('UT-44: Uses canonical Property / Land category even with non-descriptive text', () => {
    const will = createCleanWillFixture();
    will.assets[0].desc = 'Asset 1';
    delete will.assets[0].details.registrationNumber;
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
  });

  it('UT-45: Rejects immovable description hidden under Other Asset', () => {
    const will = createCleanWillFixture();
    will.assets[0].type = 'Other Asset';
    will.assets[0].desc = 'Agricultural land at Margao';
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_TYPE_CLASSIFICATION_UNRESOLVED');
  });

  it('UT-46: Rejects invalid legal class', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].legalClass = 'NOT_A_LEGAL_CLASS';
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_UNSUPPORTED_LEGAL_CLASS');
  });

  it('UT-47: Accepts only non-restricted legal classifications actually emitted by the frozen calculator', () => {
    const legalClasses = [
      'INDIVIDUAL_SOLE_OWNERSHIP',
      'SEPARATE_ANTENUPTIAL_ESTATE',
      'PARTITIONED_SPECIFIC_ALLOTMENT',
      'SEPARATE_ASSET_OUTSIDE_COMMUNITY',
      'COMMUNITY_ASSET_DISPOSED_TO_SPOUSE',
      'COMMUNITY_ASSET_NOTARIAL_CONSENT'
    ];
    for (const legalClass of legalClasses) {
      const will = createCleanWillFixture();
      const calc = createCleanCalculationFixture();
      if (legalClass === 'SEPARATE_ANTENUPTIAL_ESTATE' || legalClass === 'SEPARATE_ASSET_OUTSIDE_COMMUNITY') {
        will.assets[1].ownershipPercentage = 50;
        calc.itemizedAssets[1].testatorPercentage = 50;
        calc.itemizedAssets[1].testatorValue = 500000;
        calc.itemizedAssets[1].legalClass = legalClass;
      } else {
        calc.itemizedAssets[1].legalClass = legalClass;
      }
      const result = validateExecutionReadiness(will, calc);
      expect(result.isValid, legalClass).toBe(true);
    }
  });

  it('UT-50: Rejects COMMUNITY_UNDIVIDED_MOIETY because the frozen calculator does not emit it', () => {
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].legalClass = 'COMMUNITY_UNDIVIDED_MOIETY';
    const result = validateExecutionReadiness(createCleanWillFixture(), calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_UNSUPPORTED_LEGAL_CLASS');
  });

  it('UT-51: Rejects unmarried fractional ownership when calculator returns 100%', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    will.assets[1].ownershipPercentage = 25;
    calc.itemizedAssets[1].testatorPercentage = 100;
    calc.itemizedAssets[1].testatorValue = 1000000;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_DISPOSABLE_EXCEEDS_OWNERSHIP');
  });

  it('UT-52: Rejects fractional declaration classified as INDIVIDUAL_SOLE_OWNERSHIP', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    will.assets[1].ownershipPercentage = 50;
    calc.itemizedAssets[1].testatorPercentage = 50;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_SOLE_OWNERSHIP_MISMATCH');
  });

  it('UT-53: Accepts fractional antenuptial ownership only when calculated percentage matches', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    will.assets[1].ownershipPercentage = 25;
    calc.itemizedAssets[1].legalClass = 'SEPARATE_ANTENUPTIAL_ESTATE';
    calc.itemizedAssets[1].testatorPercentage = 25;
    calc.itemizedAssets[1].testatorValue = 250000;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(true);
  });

  it('UT-54: Rejects separate-property declared/calculated percentage mismatch', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    will.assets[1].ownershipPercentage = 50;
    calc.itemizedAssets[1].legalClass = 'SEPARATE_ASSET_OUTSIDE_COMMUNITY';
    calc.itemizedAssets[1].testatorPercentage = 40;
    calc.itemizedAssets[1].testatorValue = 400000;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_OWNERSHIP_CALCULATION_MISMATCH');
  });

  it('UT-55: Rejects a calculated disposable percentage exceeding declared ownership for a non-sole class', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    will.assets[1].ownershipPercentage = 40;
    calc.itemizedAssets[1].legalClass = 'PARTITIONED_SPECIFIC_ALLOTMENT';
    calc.itemizedAssets[1].testatorPercentage = 100;
    calc.itemizedAssets[1].testatorValue = 1000000;
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_DISPOSABLE_EXCEEDS_OWNERSHIP');
  });

  it('UT-56: Rejects numeric/string asset ID mismatch without coercion', () => {
    const will = createCleanWillFixture();
    const calc = createCleanCalculationFixture();
    will.assets[1].id = 7;
    calc.itemizedAssets[1].id = '7';
    const result = validateExecutionReadiness(will, calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_CALCULATION_UNRESOLVED');
  });

  it('UT-48: Explicitly rejects the eighth restricted legal classification', () => {
    const calc = createCleanCalculationFixture();
    calc.itemizedAssets[0].legalClass = 'COMMUNITY_SPECIFIC_ASSET_RESTRICTED';
    calc.itemizedAssets[0].testatorPercentage = 0;
    const result = validateExecutionReadiness(createCleanWillFixture(), calc);
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_ASSET_DISPOSITION_PROHIBITED');
  });


  it('UT-49: Blocks when underlying ownership declaration is absent', () => {
    const will = createCleanWillFixture();
    delete will.assets[0].ownershipPercentage;
    const result = validateExecutionReadiness(will, createCleanCalculationFixture());
    expect(result.isValid).toBe(false);
    expect(result.subCode).toBe('ERR_UNDERLYING_OWNERSHIP_UNVERIFIED');
  });

});

describe('Stage 4 WP4 Revision 2: Non-Goa Minor Bequest & Trustee Readiness Safeguards', () => {
  function createNonGoaReadinessFixture(overrides = {}) {
    const userId = 'usr_non_goa_readiness_01';
    const willId = 'will_non_goa_readiness_01';
    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId,
      willId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-TS-2026',
      issuingAuthority: 'Tahsildar Hyderabad',
      issueDate: '2020-02-10',
      verifiedParties: 'Parents Rajesh Rao & Sumitra Rao',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-TS-01',
        evidenceId: 'ev_roi_ts_01',
        statutoryFact: 'REST_OF_INDIA_DOMICILE'
      }
    });

    const base = {
      userId,
      willId,
      personal: {
        fullName: 'Vikram Rao',
        dob: '1980-05-14',
        willExecutionDate: '2026-01-15',
        willExecutionPlace: 'Hyderabad, Telangana',
        pob: 'Hyderabad, Telangana',
        gender: 'Male',
        religion: 'Hindu',
        isSpecialMarriageAct: false,
        addressLine1: 'Plot 12, Jubilee Hills',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500033',
        parentsPortugueseRegime: false,
        parentsRestOfIndiaGoverned: true,
        parentsRestOfIndiaEvidence: parentsRoiEvidence
      },
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          desc: 'SBI Savings Account',
          ownershipPercentage: 100,
          value: 500000,
          details: { bankName: 'SBI', last4: '1234' },
          allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
        }
      ],
      beneficiaries: [
        { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse', phone: '9848011122' }
      ],
      residuary: {
        allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
      },
      executor: { name: 'Suresh Rao', relation: 'Brother', address: 'Hyderabad' },
      witnesses: [
        { name: 'Witness One', address: 'Hyderabad' },
        { name: 'Witness Two', address: 'Secunderabad' }
      ]
    };

    return {
      ...base,
      ...overrides
    };
  }

  const evalOpts = {
    jurisdictionStatus: 'GOA_NOT_APPLICABLE',
    personalLaw: {
      regime: 'HINDU',
      section57Clause: 'SECTION_57_B',
      scheduleIIIApplicable: true
    }
  };

  it('NR-01: Adult-only Non-Goa Will passes readiness without trustees', () => {
    const will = createNonGoaReadinessFixture();
    const res = validateNonGoaExecutionReadiness(will, evalOpts);
    expect(res.isValid).toBe(true);
  });

  it('NR-02: Minor listed with zero asset and zero residuary allocation is NOT blocked by trustee rule', () => {
    const will = createNonGoaReadinessFixture({
      beneficiaries: [
        { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse' },
        { id: 'ben-2', name: 'Kiran Rao', relation: 'Minor Son (Under 18)', guardian: 'Anita Rao' }
      ]
    });
    const res = validateNonGoaExecutionReadiness(will, evalOpts);
    expect(res.isValid).toBe(true);
  });

  it('NR-03: Detects UI minor relation labels without age/isMinor and blocks asset allocation without express trustee', () => {
    for (const rel of ['Minor Son (Under 18)', 'Minor Daughter (Under 18)', 'మైనర్ కుమారుడు (18 ఏళ్ల లోపు)', 'नाबालिग पुत्री (18 वर्ष से कम)']) {
      const will = createNonGoaReadinessFixture({
        beneficiaries: [
          { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse' },
          { id: 'ben-2', name: 'Kiran Rao', relation: rel, guardian: 'Anita Rao' }
        ],
        assets: [
          {
            id: 'ast-1',
            type: 'Bank Account / FD',
            desc: 'SBI Account',
            ownershipPercentage: 100,
            value: 500000,
            details: { bankName: 'SBI', last4: '1234' },
            allocations: [{ beneficiaryId: 'ben-2', percentage: 100 }]
          }
        ]
      });
      const res = validateNonGoaExecutionReadiness(will, evalOpts);
      expect(res.isValid, rel).toBe(false);
      expect(res.subCode, rel).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
      expect(res.error).not.toContain('Indian Trusts Act');
    }
  });

  it('NR-04: Blocks minor receiving residuary allocation (age < 18 or isMinor) and prevents minor counting as adult residuary recipient', () => {
    const willResiduaries = createNonGoaReadinessFixture({
      beneficiaries: [
        { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse' },
        { id: 'ben-2', name: 'Kiran Rao', relation: 'Son', age: 12, guardian: 'Anita Rao' }
      ],
      residuary: {
        allocations: [
          { beneficiaryId: 'ben-1', percentage: 70 },
          { beneficiaryId: 'ben-2', percentage: 30 }
        ]
      }
    });
    const res1 = validateNonGoaExecutionReadiness(willResiduaries, evalOpts);
    expect(res1.isValid).toBe(false);
    expect(res1.subCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');

    // Only a UI-labeled minor beneficiary and omitted residuary -> must NOT count as adult recipient
    const minorSoleNoResiduary = createNonGoaReadinessFixture({
      beneficiaries: [
        { id: 'ben-2', name: 'Kiran Rao', relation: 'Minor Son (Under 18)', guardian: 'Anita Rao' }
      ],
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          desc: 'SBI Account',
          ownershipPercentage: 100,
          value: 500000,
          details: { bankName: 'SBI', last4: '1234' },
          allocations: [{ beneficiaryId: 'ben-2', percentage: 100 }]
        }
      ],
      residuary: undefined
    });
    const res2 = validateNonGoaExecutionReadiness(minorSoleNoResiduary, evalOpts);
    expect(res2.isValid).toBe(false);
    expect(res2.subCode).toBe('ERR_RESIDUARY_ALLOCATION_REQUIRED');
  });

  it('NR-07: Enforces explicit whole-number 1-100 residuary allocations summing to exactly 100% for unique beneficiaries', () => {
    for (const badResiduary of [
      undefined,
      {},
      { allocations: [] }
    ]) {
      const will = createNonGoaReadinessFixture({ residuary: badResiduary });
      const res = validateNonGoaExecutionReadiness(will, evalOpts);
      expect(res.isValid).toBe(false);
      expect(res.subCode).toBe('ERR_RESIDUARY_ALLOCATION_REQUIRED');
    }

    for (const badAllocs of [
      [{ beneficiaryId: 'ben-1', percentage: 80 }],
      [{ beneficiaryId: 'ben-1', percentage: 120 }],
      [{ beneficiaryId: 'ben-1', percentage: 50 }, { beneficiaryId: 'ben-1', percentage: 50 }],
      [{ beneficiaryId: 'ben-1', percentage: 99.5 }, { beneficiaryId: 'ben-2', percentage: 0.5 }],
      [{ beneficiaryId: 'unknown', percentage: 100 }]
    ]) {
      const will = createNonGoaReadinessFixture({
        beneficiaries: [
          { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse' },
          { id: 'ben-2', name: 'Suresh Rao', relation: 'Brother' }
        ],
        residuary: { allocations: badAllocs }
      });
      const res = validateNonGoaExecutionReadiness(will, evalOpts);
      expect(res.isValid).toBe(false);
      expect(res.subCode).toBe('ERR_RESIDUARY_ALLOCATION_MISMATCH');
    }
  });

  it('NR-05: Rejects missing, alternate-only, placeholder, minor-recipient, and duplicate primary/alternate trustees; allows explicitly typed Executor/Spouse', () => {
    const baseMinorBequest = {
      beneficiaries: [
        { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse' },
        { id: 'ben-2', name: 'Kiran Rao', relation: 'Son', isMinor: true, guardian: 'Anita Rao' }
      ],
      residuary: {
        allocations: [{ beneficiaryId: 'ben-2', percentage: 100 }]
      }
    };

    for (const trustees of [
      undefined,
      { alternateName: 'Karthik Rao' },
      { primaryName: 'TBD' },
      { primaryName: 'Nominated Trustee' },
      { primaryName: 'N/A' },
      { primaryName: 'Guardian' },
      { primaryName: 'Executor' },
      { primaryName: '   ' }
    ]) {
      const will = createNonGoaReadinessFixture({ ...baseMinorBequest, trustees });
      const res = validateNonGoaExecutionReadiness(will, evalOpts);
      expect(res.isValid).toBe(false);
      expect(res.subCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
      expect(res.error).not.toMatch(/separate from Guardian, Executor, or Spouse/i);
    }

    // Decision 2: Executor or Spouse explicitly typed as Primary Trustee IS permitted
    const withSpouseTrustee = createNonGoaReadinessFixture({
      ...baseMinorBequest,
      trustees: { primaryName: 'Anita Rao' }
    });
    expect(validateNonGoaExecutionReadiness(withSpouseTrustee, evalOpts).isValid).toBe(true);

    const withExecutorTrustee = createNonGoaReadinessFixture({
      ...baseMinorBequest,
      trustees: { primaryName: withSpouseTrustee.executor.name }
    });
    expect(validateNonGoaExecutionReadiness(withExecutorTrustee, evalOpts).isValid).toBe(true);

    // Decision 2: Reject minor recipient as primary or alternate trustee
    const minorAsPrimary = createNonGoaReadinessFixture({
      ...baseMinorBequest,
      trustees: { primaryName: '  kiran   rao  ' }
    });
    const resMinorPrimary = validateNonGoaExecutionReadiness(minorAsPrimary, evalOpts);
    expect(resMinorPrimary.isValid).toBe(false);
    expect(resMinorPrimary.subCode).toBe('ERR_TESTAMENTARY_TRUSTEE_INVALID');

    const minorAsAlternate = createNonGoaReadinessFixture({
      ...baseMinorBequest,
      trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'KIRAN RAO' }
    });
    const resMinorAlt = validateNonGoaExecutionReadiness(minorAsAlternate, evalOpts);
    expect(resMinorAlt.isValid).toBe(false);
    expect(resMinorAlt.subCode).toBe('ERR_TESTAMENTARY_TRUSTEE_INVALID');

    // Decision 2: Reject alternate identical to primary
    const samePrimaryAlt = createNonGoaReadinessFixture({
      ...baseMinorBequest,
      trustees: { primaryName: 'Adv. Priya Rao', alternateName: '  adv.  priya rao ' }
    });
    const resSame = validateNonGoaExecutionReadiness(samePrimaryAlt, evalOpts);
    expect(resSame.isValid).toBe(false);
    expect(resSame.subCode).toBe('ERR_TESTAMENTARY_TRUSTEE_INVALID');
  });

  it('NR-06: Accepts minor bequest when an express Primary Testamentary Trustee is present', () => {
    const will = createNonGoaReadinessFixture({
      beneficiaries: [
        { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse' },
        { id: 'ben-2', name: 'Kiran Rao', relation: 'Minor Son (Under 18)' }
      ],
      residuary: {
        allocations: [{ beneficiaryId: 'ben-2', percentage: 100 }]
      },
      trustees: { primaryName: 'Adv. Priya Rao' }
    });
    const res = validateNonGoaExecutionReadiness(will, evalOpts);
    expect(res.isValid).toBe(true);
  });
});
