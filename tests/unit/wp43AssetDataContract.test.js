import { describe, expect, it } from 'vitest';
import willDataValidation from '../../api/_lib/validation/willDataSchema.js';

const { validateWillDataPayload } = willDataValidation;

const propertyAsset = (overrides = {}) => ({
  id: 'property-1',
  type: 'Property / Land',
  value: 1000000,
  ownershipPercentage: 50,
  details: {
    titleDocType: 'REGISTERED_SALE_DEED',
    registrationNumber: 'REG-123',
    subRegistrarOffice: 'SRO Panaji',
    registrationDate: '2018-03-14',
    surveyNo: '42/A'
  },
  ...overrides
});

describe('WP4.3-D asset capture and API data contract', () => {
  it('accepts explicit numeric ownership and complete nested property title fields', () => {
    const parsed = validateWillDataPayload({ assets: [propertyAsset()] });
    expect(parsed.assets[0].ownershipPercentage).toBe(50);
    expect(parsed.assets[0].details.registrationNumber).toBe('REG-123');
  });

  it.each([-0.01, 100.01, NaN, Infinity, '50', null])(
    'rejects malformed ownership percentage %s', (ownershipPercentage) => {
      expect(() => validateWillDataPayload({
        assets: [propertyAsset({ ownershipPercentage })]
      })).toThrow();
    }
  );

  it('allows movable assets without property title fields', () => {
    const parsed = validateWillDataPayload({
      assets: [{
        id: 'bank-1',
        type: 'Bank Account / FD',
        ownershipPercentage: 100,
        details: { bankName: 'State Bank of India', last4: '1234' }
      }]
    });
    expect(parsed.assets[0].details.registrationNumber).toBeUndefined();
  });

  it('preserves legacy drafts with absent ownership/title fields without manufacturing values', () => {
    const parsed = validateWillDataPayload({
      assets: [{ id: 'legacy-1', type: 'Property / Land', details: { ownershipShare: '50% co-owned' } }]
    });
    expect(parsed.assets[0].ownershipPercentage).toBeUndefined();
    expect(parsed.assets[0].details.registrationNumber).toBeUndefined();
  });

  it.each([
    ['registrationNumber', 42],
    ['subRegistrarOffice', false],
    ['registrationDate', ['2018-03-14']],
    ['surveyNo', {}],
    ['titleDocType', 'UNRECOGNIZED']
  ])('rejects malformed title field %s', (field, value) => {
    const asset = propertyAsset();
    asset.details[field] = value;
    expect(() => validateWillDataPayload({ assets: [asset] })).toThrow();
  });

  it('rejects impossible calendar dates in registrationDate', () => {
    const asset = propertyAsset();
    asset.details.registrationDate = '2018-02-30';
    expect(() => validateWillDataPayload({ assets: [asset] })).toThrow();
  });
});
