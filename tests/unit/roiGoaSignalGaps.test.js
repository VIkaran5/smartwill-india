import { describe, it, expect } from 'vitest';
import { detectGoaDamanDiuSignals } from '../../js/legal/roiSelfDeclaration.js';

const base = { pob: 'Hyderabad', addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '500001', dob: '1980-01-01' };
const found = (p, assets) => detectGoaDamanDiuSignals(p, { personal: p, assets }).detected;

describe('Goa, Daman and Diu signals cannot slip past a self-declaration', () => {
  it('checks every property field, not a fixed list', () => {
    for (const key of ['boundaries', 'location', 'branch', 'title', 'legacyDesc', 'partitionDetails', 'anyNewField']) {
      expect(found(base, [{ details: { [key]: 'Near Panaji, Goa' } }]), key).toBe(true);
      expect(found(base, [{ [key]: 'Near Panaji, Goa' }]), key).toBe(true);
    }
  });
  it('knows common towns and Hindi, Telugu and Portuguese spellings', () => {
    for (const place of ['Salcete', 'Bardez', 'Candolim', 'Porvorim', 'गोवा', 'दमन', 'గోవా', 'Damão']) {
      expect(found({ ...base, pob: place }), place).toBe(true);
    }
  });
  it('reads PIN codes written with a space or dash', () => {
    for (const pin of ['403 001', '403-001', '396 210', '362 520']) {
      expect(found({ ...base, addressPincode: pin }), pin).toBe(true);
    }
  });
  it('does not block ordinary users', () => {
    expect(found(base, [{ desc: 'Flat in Goalpara', details: { policyNo: '403001', accNo: '396210' } }])).toBe(false);
    expect(found({ ...base, pob: 'Andaman' })).toBe(false);
  });
});
