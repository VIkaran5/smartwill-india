import { beforeEach, describe, expect, it } from 'vitest';
import { getState, resetState, updateState } from '../../js/state/store.js';
import { renderAssets } from '../../js/render/assets.js';
import { serializeDraft } from '../../js/services/draftSerializer.js';

describe('WP4.3-D wizard asset capture and draft persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    resetState();
    document.body.innerHTML = '<div id="assetsContainer"></div>';
  });

  it('captures numeric ownership for movable and immovable assets separately from legacy prose', () => {
    updateState({ assets: [
      { id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: 1000 },
      { id: 2, type: 'Property / Land', details: { propType: 'Residential Flat / Apartment' }, value: 500000 }
    ] });
    renderAssets();

    const movable = document.querySelector('#assetOwnership_1');
    const immovable = document.querySelector('#assetOwnership_2');
    expect(movable).toBeInstanceOf(HTMLInputElement);
    expect(immovable).toBeInstanceOf(HTMLInputElement);

    movable.value = '75';
    movable.dispatchEvent(new Event('input', { bubbles: true }));
    immovable.value = '50.5';
    immovable.dispatchEvent(new Event('input', { bubbles: true }));

    expect(getState().assets.map(asset => asset.ownershipPercentage)).toEqual([75, 50.5]);
    expect(getState().assets[0].details.ownershipShare).toBeUndefined();
  });

  it('does not manufacture ownership for blank fields and preserves zero/out-of-range input for server rejection', () => {
    updateState({ assets: [{ id: 1, type: 'Bank Account / FD', details: {}, value: 1000 }] });
    renderAssets();
    const input = document.querySelector('#assetOwnership_1');

    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].ownershipPercentage).toBeUndefined();

    input.value = '0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].ownershipPercentage).toBe(0);

    input.value = '101';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].ownershipPercentage).toBe(101);
    expect(input.validity.rangeOverflow).toBe(true);
  });

  it('serializes declared ownership and nested title particulars without converting legacy prose', () => {
    const serialized = serializeDraft({
      assets: [{
        id: 7,
        type: 'Property / Land',
        value: 100000,
        ownershipPercentage: 50,
        details: {
          ownershipShare: '50% co-owned',
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'REG-42',
          subRegistrarOffice: 'SRO Panaji',
          registrationDate: '2015-08-20',
          surveyNo: '42/A'
        }
      }]
    });

    expect(serialized.assets[0].ownershipPercentage).toBe(50);
    expect(serialized.assets[0].details).toEqual(expect.objectContaining({
      ownershipShare: '50% co-owned',
      titleDocType: 'REGISTERED_SALE_DEED',
      registrationNumber: 'REG-42',
      subRegistrarOffice: 'SRO Panaji',
      registrationDate: '2015-08-20',
      surveyNo: '42/A'
    }));
  });

  it('does not render duplicate Step 2 Collation UI inside assetsContainer', () => {
    updateState({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: 1000 }],
      beneficiaries: [{ id: 1, name: 'Test Heir', relation: 'Son' }]
    });
    renderAssets();

    expect(document.querySelector('.collation-section')).toBeNull();
    expect(document.querySelector('#collationDeclaration')).toBeNull();
    expect(document.querySelector('.collation-add')).toBeNull();
  });
});
