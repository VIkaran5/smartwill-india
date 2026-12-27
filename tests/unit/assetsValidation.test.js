import { describe, it, expect, beforeEach } from 'vitest';
import { STEP_GUARDS, GUARD_ERROR_CODES } from '../../js/wizard/guards.js';
import { computeAssetDesc, addNewAsset, renderAssets, renderFieldsHTML } from '../../js/render/assets.js';
import { evaluateTransition, TRANSITION_EVENTS } from '../../js/wizard/fsm.js';
import { getState, updateState, resetState } from '../../js/state/store.js';
import { bindEvents } from '../../js/events/bindings.js';

describe('SmartWill Wizard Step 2 — 59 Mandatory Acceptance Tests (REV5.1)', () => {
  beforeEach(() => {
    resetState();
    if (typeof document !== 'undefined') {
      document.body.innerHTML = `
        <div id="assetsContainer"></div>
        <button id="addAssetBtn"></button>
      `;
    }
  });

  // 1. Empty array rejected
  it('1. Empty array rejected', () => {
    const result = STEP_GUARDS.ASSETS({ assets: [] });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_REQUIRED);
  });

  // 2. Default untouched asset rejected
  it('2. Default untouched asset rejected', () => {
    const defaultUntouched = [{ id: 1, type: 'Bank Account / FD', details: {}, desc: '', value: '' }];
    const result = STEP_GUARDS.ASSETS({ assets: defaultUntouched });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 3. Empty bank name rejected
  it('3. Empty bank name rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: '  ', last4: '1234' } }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('bankName');
  });

  // 4. Valid bank name accepted
  it('4. Valid bank name accepted', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'State Bank of India', last4: '1234' } }]
    });
    expect(result.ok).toBe(true);
  });

  // 5. Invalid last-four digits rejected
  it('5. Invalid last-four digits rejected', () => {
    const resAlpha = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'HDFC Bank', last4: '12A4' } }]
    });
    expect(resAlpha.ok).toBe(false);
    expect(resAlpha.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_LAST4);

    const resTooShort = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'HDFC Bank', last4: '123' } }]
    });
    expect(resTooShort.ok).toBe(false);
    expect(resTooShort.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_LAST4);

    const resTooLong = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'HDFC Bank', last4: '12345' } }]
    });
    expect(resTooLong.ok).toBe(false);
    expect(resTooLong.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_LAST4);
  });

  // 6. Valid last-four digits accepted
  it('6. Valid last-four digits accepted', () => {
    const resWithLast4 = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'ICICI Bank', last4: '9876' } }]
    });
    expect(resWithLast4.ok).toBe(true);

    // Last 4 is also optional
    const resWithoutLast4 = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'ICICI Bank', last4: '' } }]
    });
    expect(resWithoutLast4.ok).toBe(true);
  });

  // 7. Property without location rejected
  it('7. Property without location rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Property / Land', details: { propType: 'Residential Flat / Apartment', unitNo: '', locality: '', city: '' } }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS);
  });

  // 8. Property with valid location accepted
  it('8. Property with valid location accepted', () => {
    const titleFields = {
      surveyNo: 'Survey No. 12/A',
      titleDocType: 'REGISTERED_SALE_DEED',
      registrationNumber: 'DOC-2020-1008',
      subRegistrarOffice: 'SRO Bengaluru',
      registrationDate: '2020-05-10'
    };
    const resLocality = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Property / Land', details: { propType: 'Residential Flat / Apartment', locality: 'Indira Nagar', ...titleFields } }]
    });
    expect(resLocality.ok).toBe(true);

    const resCity = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Property / Land', details: { propType: 'Plot / Open Land', city: 'Bengaluru', ...titleFields } }]
    });
    expect(resCity.ok).toBe(true);
  });

  // 9. Survey number and ownership share preserved in descriptions
  it('9. Survey number and ownership share preserved in descriptions', () => {
    const desc = computeAssetDesc('Property / Land', {
      propType: 'Agricultural Land',
      unitNo: 'Plot 18',
      locality: 'Shamshabad',
      city: 'Hyderabad',
      surveyNo: 'Survey No. 42/B',
      ownershipShare: '50%'
    });
    expect(desc).toContain('Agricultural Land (Plot 18, Shamshabad, Hyderabad)');
    expect(desc).toContain('[Survey/Khasra/CTS: Survey No. 42/B]');
    expect(desc).toContain('[Share: 50%]');

    // Also formats numeric share cleanly
    const descNum = computeAssetDesc('Property / Land', {
      propType: 'Independent House / Villa',
      locality: 'Koramangala',
      city: 'Bengaluru',
      surveyNo: 'CTS-892',
      ownershipShare: '100'
    });
    expect(descNum).toContain('[Survey/Khasra/CTS: CTS-892]');
    expect(descNum).toContain('[Share: 100%]');
  });

  // 10. Demat with neither platform nor client ID rejected
  it('10. Demat with neither platform nor client ID rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Mutual Funds / Stocks', details: { platform: '', clientId: '' } }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
  });

  // 11. Demat with either identifier accepted
  it('11. Demat with either identifier accepted', () => {
    const resPlatform = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Mutual Funds / Stocks', details: { platform: 'Zerodha Kite', clientId: '' } }]
    });
    expect(resPlatform.ok).toBe(true);

    const resClient = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Mutual Funds / Stocks', details: { platform: '', clientId: '1208160012345678' } }]
    });
    expect(resClient.ok).toBe(true);
  });

  // 12. Vehicle with neither make/model nor registration rejected
  it('12. Vehicle with neither make/model nor registration rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Vehicle', details: { vehicleType: 'Car / 4-Wheeler', makeModel: '', regNo: '' } }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);

    const resMake = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Vehicle', details: { makeModel: 'Maruti Suzuki Swift', regNo: '' } }]
    });
    expect(resMake.ok).toBe(true);

    const resReg = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Vehicle', details: { makeModel: '', regNo: 'KA 01 AB 1234' } }]
    });
    expect(resReg.ok).toBe(true);
  });

  // 13. Negative asset value rejected
  it('13. Negative asset value rejected', () => {
    const resNegNum = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: -1000 }]
    });
    expect(resNegNum.ok).toBe(false);
    expect(resNegNum.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_VALUE);

    const resNegStr = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: '-50000' }]
    });
    expect(resNegStr.ok).toBe(false);
    expect(resNegStr.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_VALUE);
  });

  // 14. Malformed asset value rejected
  it('14. Malformed asset value rejected', () => {
    const resAlpha = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: 'ten_lakhs' }]
    });
    expect(resAlpha.ok).toBe(false);
    expect(resAlpha.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_VALUE);

    const resMixed = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: '50000abc' }]
    });
    expect(resMixed.ok).toBe(false);
    expect(resMixed.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_VALUE);
  });

  // 15. Multiple assets with one incomplete row rejected
  it('15. Multiple assets with one incomplete row rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [
        { id: 1, type: 'Bank Account / FD', details: { bankName: 'HDFC Bank', last4: '1234' }, value: '100000' },
        { id: 2, type: 'Property / Land', details: { propType: 'Residential Flat / Apartment' } } // Missing location
      ]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS);
  });

  // 16. Multiple valid assets accepted
  it('16. Multiple valid assets accepted', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [
        { id: 1, type: 'Bank Account / FD', details: { bankName: 'HDFC Bank', last4: '1234' }, value: '100000' },
        {
          id: 2,
          type: 'Property / Land',
          details: {
            propType: 'Residential Flat / Apartment',
            locality: 'Whitefield',
            city: 'Bengaluru',
            surveyNo: 'Survey No. 16/B',
            titleDocType: 'REGISTERED_SALE_DEED',
            registrationNumber: 'DOC-2021-1016',
            subRegistrarOffice: 'SRO Whitefield',
            registrationDate: '2021-03-12'
          },
          value: '7500000'
        },
        { id: 3, type: 'Mutual Funds / Stocks', details: { platform: 'Zerodha', clientId: '12345678' } },
        { id: 4, type: 'Vehicle', details: { makeModel: 'Honda City', regNo: 'DL 01 AB 1234' } }
      ]
    });
    expect(result.ok).toBe(true);
  });

  // 17. Forward navigation blocked for invalid assets
  it('17. Forward navigation blocked for invalid assets', () => {
    const invalidDomainState = {
      assets: [{ id: 1, type: 'Bank Account / FD', details: {}, desc: '', value: '' }]
    };
    const transition = evaluateTransition(TRANSITION_EVENTS.NEXT, 'ASSETS', invalidDomainState);
    expect(transition.allowed).toBe(false);
    expect(transition.nextStepName).toBe('ASSETS');
    expect(transition.error.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 18. Forward navigation permitted for valid assets
  it('18. Forward navigation permitted for valid assets', () => {
    const validDomainState = {
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'Axis Bank', last4: '4321' } }]
    };
    const transition = evaluateTransition(TRANSITION_EVENTS.NEXT, 'ASSETS', validDomainState);
    expect(transition.allowed).toBe(true);
    expect(transition.nextStepName).toBe('BENEFICIARIES');
    expect(transition.nextStepNumber).toBe(3);
  });

  // 19. Draft restoration preserves new property fields
  it('19. Draft restoration preserves new property fields', () => {
    const draftAssets = [
      {
        id: 1,
        type: 'Property / Land',
        details: {
          propType: 'Agricultural Land',
          locality: 'Shamshabad',
          city: 'Hyderabad',
          surveyNo: 'Survey 204/A',
          ownershipShare: '50%'
        },
        desc: '',
        value: '2500000'
      }
    ];

    updateState({ assets: draftAssets });
    const current = getState();
    expect(current.assets[0].details.surveyNo).toBe('Survey 204/A');
    expect(current.assets[0].details.ownershipShare).toBe('50%');

    const desc = computeAssetDesc(current.assets[0].type, current.assets[0].details);
    expect(desc).toContain('[Survey/Khasra/CTS: Survey 204/A]');
    expect(desc).toContain('[Share: 50%]');
  });

  // 20. Adding assets through either supported user interaction creates the same object structure
  it('20. Adding assets through either supported user interaction creates the same object structure', () => {
    resetState();
    // Path A: programmatic addNewAsset()
    const assetFromFn = addNewAsset('Bank Account / FD');

    // Expected canonical structure
    expect(assetFromFn.id).toBeDefined();
    expect(assetFromFn.type).toBe('Bank Account / FD');
    expect(assetFromFn.details).toBeDefined();
    expect(typeof assetFromFn.details).toBe('object');
    expect(assetFromFn.desc).toBe('');
    expect(assetFromFn.value).toBe('');

    // Path B: actual browser button click via bindEvents() listener
    updateState({ assets: [] });
    if (typeof document !== 'undefined') {
      document.body.innerHTML = `
        <div id="assetsContainer"></div>
        <button id="addAssetBtn"></button>
      `;
      bindEvents();
      const btn = document.getElementById('addAssetBtn');
      btn.click();

      const state = getState();
      expect(state.assets.length).toBe(1);
      const assetFromUiAction = state.assets[0];

      expect(Object.keys(assetFromFn).sort()).toEqual(Object.keys(assetFromUiAction).sort());
      expect(assetFromUiAction.details).toBeDefined();
      expect(typeof assetFromUiAction.details).toBe('object');
      expect(assetFromUiAction.type).toBe('Bank Account / FD');
    }
  });

  // 21. Property with survey number but no location rejected
  it('21. Property with survey number but no location rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Property / Land',
        details: { surveyNo: 'Survey 42/A', ownershipShare: '50%' },
        desc: ''
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS);
    expect(result.field).toBe('locality');
  });

  // 22. Property with ownership share but no location rejected
  it('22. Property with ownership share but no location rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Property / Land',
        details: { ownershipShare: '100%' },
        desc: ''
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS);
    expect(result.field).toBe('locality');
  });

  // 23. Property with arbitrary description but no location rejected
  it('23. Property with arbitrary description but no location rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Property / Land',
        details: { surveyNo: 'Survey 101' },
        desc: 'Agricultural Land at outskirts'
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS);
    expect(result.field).toBe('locality');
  });

  // 24. Bank with description but no bank name rejected
  it('24. Bank with description but no bank name rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account / FD',
        details: { last4: '1234' },
        desc: 'My primary savings bank account'
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('bankName');
  });

  // 25. Bank with allocations but no bank name rejected
  it('25. Bank with allocations but no bank name rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account / FD',
        details: {},
        desc: 'FD Account',
        allocations: [{ beneficiaryId: 1, percent: 100 }]
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('bankName');
  });

  // 26. Numeric bank name produces controlled rejection
  it('26. Numeric bank name produces controlled rejection', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account / FD',
        details: { bankName: 12345, last4: '5678' }
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('bankName');
  });

  // 27. Numeric last-four value produces controlled rejection
  it('27. Numeric last-four value produces controlled rejection', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account / FD',
        details: { bankName: 'HDFC Bank', last4: 1234 }
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_LAST4);
    expect(result.field).toBe('last4');
  });

  // 28. Null details produces controlled rejection without crash
  it('28. Null details produces controlled rejection without crash', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account / FD',
        details: null,
        desc: ''
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 29. Boolean detail values handled safely without crash
  it('29. Boolean detail values handled safely without crash', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account / FD',
        details: { bankName: true, last4: false }
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
  });

  // 30. Actual Add Asset button click creates asset and updates store
  it('30. Actual Add Asset button click creates asset and updates store', () => {
    updateState({ assets: [] });
    if (typeof document !== 'undefined') {
      document.body.innerHTML = `
        <div id="assetsContainer"></div>
        <button id="addAssetBtn"></button>
      `;
      bindEvents();
      const btn = document.getElementById('addAssetBtn');
      btn.click();

      const current = getState();
      expect(current.assets.length).toBe(1);
      expect(current.assets[0].type).toBe('Bank Account / FD');
      expect(current.assets[0].details).toEqual({});
    }
  });

  // 31. Valid legacy drafts preserve previously supported behaviour
  it('31. Valid legacy drafts preserve previously supported behaviour', () => {
    const legacyDraft = {
      assets: [
        {
          id: 1,
          type: 'Bank Account / FD',
          details: { bankName: 'Canara Bank', last4: '8899' },
          desc: 'Canara Bank - Savings',
          value: '150000'
        },
        {
          id: 2,
          type: 'Property / Land',
          details: {
            locality: 'Koramangala',
            city: 'Bengaluru',
            propType: 'Residential Plot',
            surveyNo: 'Survey No. 31/C',
            titleDocType: 'REGISTERED_SALE_DEED',
            registrationNumber: 'DOC-2019-1031',
            subRegistrarOffice: 'SRO Koramangala',
            registrationDate: '2019-07-18'
          },
          desc: 'Koramangala Plot',
          value: '8000000'
        }
      ]
    };
    const result = STEP_GUARDS.ASSETS(legacyDraft);
    expect(result.ok).toBe(true);
  });

  // 32. Gold and Insurance declarations preserve approved existing behaviour
  it('32. Gold and Insurance declarations preserve approved existing behaviour', () => {
    // Valid Gold declaration with description or weight
    const validGold = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Gold / Jewelry',
        details: { weight: '100 grams' },
        desc: 'Family Gold Ornaments',
        value: '700000'
      }]
    });
    expect(validGold.ok).toBe(true);

    // Valid Insurance declaration with provider
    const validInsurance = STEP_GUARDS.ASSETS({
      assets: [{
        id: 2,
        type: 'Insurance Policy',
        details: { provider: 'LIC of India', policyNo: 'POL-9921' },
        desc: 'Jeevan Anand Policy',
        value: '1000000'
      }]
    });
    expect(validInsurance.ok).toBe(true);

    // Completely empty Gold placeholder is rejected
    const emptyGold = STEP_GUARDS.ASSETS({
      assets: [{
        id: 3,
        type: 'Gold / Jewelry',
        details: {},
        desc: '',
        value: ''
      }]
    });
    expect(emptyGold.ok).toBe(false);
    expect(emptyGold.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 33. Legacy Bank Account without bankName rejected
  it('33. Legacy Bank Account without bankName rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account',
        details: { last4: '1234' },
        desc: 'My Bank Account',
        value: '200000'
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('bankName');
  });

  // 34. Legacy Bank Account with explicit bankName accepted
  it('34. Legacy Bank Account with explicit bankName accepted', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account',
        details: { bankName: 'Kotak Mahindra Bank', last4: '9988' },
        desc: 'Kotak Bank',
        value: '200000'
      }]
    });
    expect(result.ok).toBe(true);
  });

  // 35. Empty Gold with default description (Gold & Jewelry) rejected
  it('35. Empty Gold with default description (Gold & Jewelry) rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Gold / Jewelry',
        details: {},
        desc: 'Gold & Jewelry',
        value: ''
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 36. Gold with only whitespace details rejected
  it('36. Gold with only whitespace details rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Gold / Jewelry',
        details: { weight: '   ', location: '   ' },
        desc: 'Gold & Jewelry',
        value: ''
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 37. Gold with legitimate description accepted
  it('37. Gold with legitimate description accepted', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Gold / Jewelry',
        details: {},
        desc: 'Ancestral gold ornaments 150 grams',
        value: '1000000'
      }]
    });
    expect(result.ok).toBe(true);
  });

  // 38. Insurance with only default/empty fields rejected
  it('38. Insurance with only default/empty fields rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Insurance Policy',
        details: { provider: '  ', policyNo: '  ' },
        desc: 'Term Life Insurance',
        value: ''
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 39. Other Asset with empty structured fields rejected
  it('39. Other Asset with empty structured fields rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Other Asset',
        details: { assetName: '   ', details: '   ' },
        desc: 'Other Asset',
        value: ''
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 40. Property with numeric surveyNo produces no uncaught exception
  it('40. Property with numeric surveyNo produces no uncaught exception', () => {
    const details = {
      propType: 'Agricultural Land',
      locality: 'Shamshabad',
      city: 'Hyderabad',
      surveyNo: 42
    };
    expect(() => computeAssetDesc('Property / Land', details)).not.toThrow();
    const desc = computeAssetDesc('Property / Land', details);
    expect(desc).toContain('[Survey/Khasra/CTS: 42]');
  });

  // 41. Property with boolean surveyNo produces no uncaught exception
  it('41. Property with boolean surveyNo produces no uncaught exception', () => {
    const details = {
      propType: 'Agricultural Land',
      locality: 'Shamshabad',
      city: 'Hyderabad',
      surveyNo: true
    };
    expect(() => computeAssetDesc('Property / Land', details)).not.toThrow();
    const desc = computeAssetDesc('Property / Land', details);
    expect(desc).not.toContain('[Survey/Khasra/CTS:');
  });

  // 42. Property with valid location and surveyNo accepted
  it('42. Property with valid location and surveyNo accepted', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Property / Land',
        details: {
          propType: 'Agricultural Land',
          locality: 'Shamshabad',
          city: 'Hyderabad',
          surveyNo: 'Survey 42/B',
          ownershipShare: '50%',
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'DOC-2018-1042',
          subRegistrarOffice: 'SRO Shamshabad',
          registrationDate: '2018-09-20'
        },
        desc: '',
        value: '5000000'
      }]
    });
    expect(result.ok).toBe(true);
  });

  // 43. Gold with numeric weight produces no uncaught rendering exception and is accepted
  it('43. Gold with numeric weight produces no uncaught rendering exception and is accepted', () => {
    const details = { weight: 10, location: 'SBI Locker' };
    expect(() => computeAssetDesc('Gold / Jewelry', details)).not.toThrow();
    const desc = computeAssetDesc('Gold / Jewelry', details);
    expect(desc).toContain('10 Gold & Jewelry');
    expect(desc).toContain('kept at SBI Locker');

    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Gold / Jewelry', details, desc: '', value: '600000' }]
    });
    expect(result.ok).toBe(true);
  });

  // 44. Gold with boolean weight produces controlled rejection
  it('44. Gold with boolean weight produces controlled rejection', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Gold / Jewelry', details: { weight: false }, desc: '', value: '' }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('weight');
  });

  // 45a. Legacy bank category aliases produce the canonical legal description
  it('45a. Legacy bank category aliases produce the canonical legal description', () => {
    const details = { bankName: 'HDFC Bank', accType: 'Savings Account', last4: '1234' };
    expect(computeAssetDesc('Bank Account', details)).toBe('HDFC Bank Savings Account ending in 1234');
    expect(computeAssetDesc('Bank', details)).toBe('HDFC Bank Savings Account ending in 1234');
  });

  // 45b. Legacy bank aliases render the canonical structured bank fields
  it('45b. Legacy bank aliases render the canonical structured bank fields', () => {
    for (const type of ['Bank Account', 'Bank']) {
      const html = renderFieldsHTML({ id: 701, type, details: { bankName: 'HDFC Bank', accType: 'Savings Account', last4: '1234' } }, 'en');
      expect(html).toContain('data-field="bankName"');
      expect(html).toContain('value="HDFC Bank"');
      expect(html).toContain('data-field="last4"');
    }
  });

  // 45c. Insurance object provider is rejected even when policy number is present
  it('45c. Insurance object provider is rejected even when policy number is present', () => {
    const result = STEP_GUARDS.ASSETS({ assets: [{ id: 1, type: 'Insurance Policy', details: { provider: { name: 'LIC' }, policyNo: '12345' }, desc: '', value: '100000' }] });
    expect(result.ok).toBe(false);
    expect(result.field).toBe('provider');
  });

  // 45d. Other Asset object title is rejected as malformed text
  it('45d. Other Asset object title is rejected as malformed text', () => {
    const result = STEP_GUARDS.ASSETS({ assets: [{ id: 1, type: 'Other Asset', details: { title: { name: 'EPF' } }, desc: '', value: '100000' }] });
    expect(result.ok).toBe(false);
    expect(result.field).toBe('title');
  });

  // 45. Insurance with numeric provider is rejected as a malformed text identifier
  it('45. Insurance with numeric provider is rejected as a malformed text identifier', () => {
    const details = { provider: 123, policyNo: '98765432' };
    expect(() => computeAssetDesc('Insurance Policy', details)).not.toThrow();
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Insurance Policy', details, desc: '', value: '1000000' }]
    });
    expect(result.ok).toBe(false);
    expect(result.field).toBe('provider');
  });

  // 46. Insurance with boolean provider produces controlled rejection
  it('46. Insurance with boolean provider produces controlled rejection', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Insurance Policy', details: { provider: false }, desc: '', value: '' }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('provider');
  });

  // 47. Other Asset with numeric assetName is rejected as a malformed text identifier
  it('47. Other Asset with numeric assetName is rejected as a malformed text identifier', () => {
    const details = { assetName: 123, details: 'Holding #456' };
    expect(() => computeAssetDesc('Other Asset', details)).not.toThrow();
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Other Asset', details, desc: '', value: '250000' }]
    });
    expect(result.ok).toBe(false);
    expect(result.field).toBe('assetName');
  });

  // 48. Other Asset with boolean assetName produces controlled rejection
  it('48. Other Asset with boolean assetName produces controlled rejection', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{ id: 1, type: 'Other Asset', details: { assetName: false }, desc: '', value: '' }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('assetName');
  });

  // 49. Empty asset with allocations only rejected
  it('49. Empty asset with allocations only rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Bank Account / FD',
        details: {},
        desc: '',
        value: '',
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);

    const resultGold = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Gold / Jewelry',
        details: {},
        desc: 'Gold & Jewelry',
        value: '',
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      }]
    });
    expect(resultGold.ok).toBe(false);
    expect(resultGold.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
  });

  // 50. Default Gold description with value only accepted under agreed contract
  it('50. Default Gold description with value only accepted under agreed contract', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Gold / Jewelry',
        details: {},
        desc: 'Gold & Jewelry',
        value: '500000'
      }]
    });
    expect(result.ok).toBe(true);
  });

  // 51. Default Insurance description with value only rejected
  it('51. Default Insurance description with value only rejected', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Insurance Policy',
        details: {},
        desc: 'Term Life Insurance',
        value: '1000000'
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(result.field).toBe('provider');
  });

  // 52. Unknown or malformed asset category produces controlled rejection
  it('52. Unknown or malformed asset category produces controlled rejection', () => {
    const resultUnknown = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Cryptocurrency / Bitcoin',
        details: { wallet: '0x123' },
        desc: 'Crypto holding',
        value: '200000'
      }]
    });
    expect(resultUnknown.ok).toBe(false);
    expect(resultUnknown.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(resultUnknown.field).toBe('type');

    const resultNullType = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: null,
        details: { foo: 'bar' }
      }]
    });
    expect(resultNullType.ok).toBe(false);
    expect(resultNullType.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    expect(resultNullType.field).toBe('type');
  });

  // 53. Property with boolean surveyNo produces controlled rejection
  it('53. Property with boolean surveyNo produces controlled rejection', () => {
    const result = STEP_GUARDS.ASSETS({
      assets: [{
        id: 1,
        type: 'Property / Land',
        details: {
          propType: 'Agricultural Land',
          locality: 'Shamshabad',
          city: 'Hyderabad',
          surveyNo: true
        },
        desc: '',
        value: '5000000'
      }]
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS);
    expect(result.field).toBe('surveyNo');
  });

  // 54. Whitespace-padded legacy bank category is normalized consistently
  it('54. Whitespace-padded bank category renders canonical fields and description', () => {
    const details = { bankName: 'HDFC Bank', accType: 'Savings Account', last4: '1234' };
    const result = STEP_GUARDS.ASSETS({ assets: [{ id: 1, type: ' Bank Account ', details, value: '' }] });
    expect(result.ok).toBe(true);
    expect(computeAssetDesc(' Bank Account ', details)).toContain('HDFC Bank');
    expect(renderFieldsHTML({ id: 1, type: ' Bank Account ', details })).toContain('data-field=\"bankName\"');
  });

  // 55. Whitespace assetName does not mask a valid title in the legal preview
  it('55. Other Asset title remains visible when assetName is whitespace', () => {
    const description = computeAssetDesc('Other Asset', {
      assetName: '   ',
      title: 'Jewellery',
      details: 'Gold necklace'
    });
    expect(description).toBe('Jewellery (Gold necklace)');
  });

});
