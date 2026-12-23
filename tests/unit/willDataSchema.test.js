import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  validateWillDataPayload,
  collationItemSchema,
  assertNoPrototypePollution
} = require('../../api/_lib/validation/willDataSchema.js');

const validCollation = overrides => ({
  collationId: 'col-1',
  beneficiaryId: 'ben-1',
  entryType: 'EXPENSE_ADVANCEMENT',
  expenseCategory: 'HIGHER_STUDIES',
  amount: 150000,
  currency: 'INR',
  incurredDate: '2024-05-17',
  ...overrides
});

const beneficiary = overrides => ({ id: 'ben-1', name: 'Aarav Sharma', ...overrides });

describe('willDataPayloadSchema — collation contract', () => {
  it('permits an unanswered draft declaration and defaults collations to an empty array', () => {
    const parsed = validateWillDataPayload({ personal: { fullName: 'Testator' } });
    expect(parsed.collations).toEqual([]);
    expect(parsed.hasNoCollationsDeclared).toBeUndefined();
  });

  it('preserves omitted collation fields for partial ingress updates', () => {
    const parsed = validateWillDataPayload({ personal: { fullName: 'Updated' } }, { applyDefaults: false });
    expect(Object.prototype.hasOwnProperty.call(parsed, 'collations')).toBe(false);
  });

  it('accepts an affirmative no-collations declaration', () => {
    expect(validateWillDataPayload({ collations: [], hasNoCollationsDeclared: true }).hasNoCollationsDeclared).toBe(true);
  });

  it('rejects contradictory root declarations', () => {
    expect(() => validateWillDataPayload({ collations: [validCollation()], hasNoCollationsDeclared: true, beneficiaries: [beneficiary()] })).toThrow();
    expect(() => validateWillDataPayload({ collations: [], hasNoCollationsDeclared: false })).toThrow();
  });

  it('requires a strict positive finite numeric amount and valid INR category/date fields', () => {
    expect(collationItemSchema.safeParse(validCollation()).success).toBe(true);
    expect(collationItemSchema.safeParse(validCollation({ amount: '150000' })).success).toBe(false);
    expect(collationItemSchema.safeParse(validCollation({ amount: 0 })).success).toBe(false);
    expect(collationItemSchema.safeParse(validCollation({ amount: Infinity })).success).toBe(false);
    expect(collationItemSchema.safeParse(validCollation({ currency: 'USD' })).success).toBe(false);
    expect(collationItemSchema.safeParse(validCollation({ incurredDate: '2024-02-30' })).success).toBe(false);
    expect(collationItemSchema.safeParse(validCollation({ description: 'bad\u0001text' })).success).toBe(false);
  });

  it('requires unique collation IDs and beneficiary/child resolution', () => {
    const duplicate = validCollation({ collationId: 'col-1' });
    expect(() => validateWillDataPayload({
      collations: [validCollation(), duplicate],
      hasNoCollationsDeclared: false,
      beneficiaries: [beneficiary()],
      familyStructure: { children: [] }
    })).toThrow(/Duplicate collationId/);

    expect(() => validateWillDataPayload({
      collations: [validCollation({ beneficiaryId: 'missing' })],
      beneficiaries: [beneficiary()],
      familyStructure: { children: [] }
    })).toThrow(/must resolve/);
  });

  it('allows a collation to resolve to a child record', () => {
    const parsed = validateWillDataPayload({
      collations: [validCollation({ beneficiaryId: 'child-1' })],
      beneficiaries: [],
      familyStructure: { children: [{ id: 'child-1', name: 'Aarav', isDeceased: false }] }
    });
    expect(parsed.collations[0].beneficiaryId).toBe('child-1');
  });
});

describe('willDataPayloadSchema — debt and lifetime-gift declaration invariants', () => {
  it('accepts an explicit zero-debt declaration', () => {
    expect(validateWillDataPayload({
      debts: [],
      hasNoEnforceableDebtsDeclared: true
    }).hasNoEnforceableDebtsDeclared).toBe(true);
  });

  it('rejects contradictory or incomplete debt declarations at schema ingress', () => {
    expect(() => validateWillDataPayload({
      debts: [{ id: 'debt-1', description: 'Bank loan', amount: 1000 }],
      hasNoEnforceableDebtsDeclared: true
    })).toThrow(/Cannot declare no enforceable debts/);

    expect(() => validateWillDataPayload({
      debts: [],
      hasNoEnforceableDebtsDeclared: false
    })).toThrow(/requires at least one debt record/);
  });

  it('rejects malformed debt records before legal calculation', () => {
    expect(() => validateWillDataPayload({
      debts: [{ id: 'debt-1', description: ' ', amount: 1000 }],
      hasNoEnforceableDebtsDeclared: false
    })).toThrow(/Debt description/);

    expect(() => validateWillDataPayload({
      debts: [{ id: 'debt-1', description: 'Bank loan', amount: '1000' }],
      hasNoEnforceableDebtsDeclared: false
    })).toThrow(/Debt amount/);

    expect(() => validateWillDataPayload({
      debts: [{ id: 'debt-1', description: 'Bank loan', amount: Infinity }],
      hasNoEnforceableDebtsDeclared: false
    })).toThrow(/Debt amount/);
  });

  it('rejects contradictory lifetime-gift declarations at schema ingress', () => {
    expect(() => validateWillDataPayload({
      lifetimeGifts: [{ id: 'gift-1', recipientName: 'Child', value: 5000 }],
      hasNoLifetimeGiftsDeclared: true
    })).toThrow(/Cannot declare no lifetime gifts/);

    expect(() => validateWillDataPayload({
      lifetimeGifts: [],
      hasNoLifetimeGiftsDeclared: false
    })).toThrow(/requires at least one gift record/);
  });

  it('preserves partial updates when paired declaration arrays are omitted', () => {
    expect(validateWillDataPayload({
      hasNoEnforceableDebtsDeclared: true
    }, { applyDefaults: false }).hasNoEnforceableDebtsDeclared).toBe(true);

    expect(validateWillDataPayload({
      hasNoLifetimeGiftsDeclared: true
    }, { applyDefaults: false }).hasNoLifetimeGiftsDeclared).toBe(true);
  });
});

describe('willDataPayloadSchema — family representation contract', () => {
  it('requires representation links to existing deceased child records', () => {
    const data = {
      beneficiaries: [{ id: 'grandchild-1', name: 'Aarav', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-1' }],
      familyStructure: { children: [{ id: 'child-1', name: 'Rohan', isDeceased: true }] }
    };
    expect(validateWillDataPayload(data).beneficiaries[0].representsChildId).toBe('child-1');
    expect(() => validateWillDataPayload({
      ...data,
      familyStructure: { children: [{ id: 'child-1', name: 'Rohan', isDeceased: false }] }
    })).toThrow(/marked deceased/);
    expect(() => validateWillDataPayload({
      beneficiaries: [{ id: 'grandchild-1', name: 'Aarav', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD' }],
      familyStructure: { children: [] }
    })).toThrow(/representsChildId/);
  });

  it('rejects non-string, non-null guardian values', () => {
    expect(() => validateWillDataPayload({ beneficiaries: [{ name: 'Minor', guardian: 42 }] })).toThrow();
    expect(validateWillDataPayload({ beneficiaries: [{ name: 'Minor', guardian: null }] }).beneficiaries[0].guardian).toBeNull();
  });

  it('accepts strict trustees object and rejects control chars, unknown keys, non-strings, oversized values, and singular alias', () => {
    expect(validateWillDataPayload({
      trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' }
    }).trustees).toEqual({ primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' });

    expect(validateWillDataPayload({
      trustees: { primaryName: '', alternateName: '' }
    }).trustees).toEqual({ primaryName: '', alternateName: '' });

    expect(() => validateWillDataPayload({ trustees: { primaryName: 'Bad\u0001Name' } })).toThrow();
    expect(() => validateWillDataPayload({ trustees: { primaryName: 'Adv. Priya Rao', extraKey: 'nope' } })).toThrow();
    expect(() => validateWillDataPayload({ trustees: { primaryName: 123 } })).toThrow();
    expect(() => validateWillDataPayload({ trustees: { primaryName: 'A'.repeat(201) } })).toThrow();

    const parsedAlias = validateWillDataPayload({ trustee: { primaryName: 'Legacy Alias' } });
    expect(parsedAlias.trustee).toBeUndefined();
  });

  it('validates residuary shape only (Change B): permits partial/non-100/duplicate/unknown beneficiaryId and rejects malformed shapes', () => {
    expect(validateWillDataPayload({ residuary: {} }).residuary).toEqual({});
    expect(validateWillDataPayload({ residuary: { allocations: [] } }).residuary).toEqual({ allocations: [] });
    expect(validateWillDataPayload({
      residuary: { allocations: [{ beneficiaryId: 'unknown', percentage: 80 }] },
      beneficiaries: [{ id: 'ben-1', name: 'Anita' }]
    }).residuary).toEqual({ allocations: [{ beneficiaryId: 'unknown', percentage: 80 }] });
    expect(validateWillDataPayload({
      residuary: { allocations: [{ beneficiaryId: 'ben-1', percentage: 50 }, { beneficiaryId: 'ben-1', percentage: 50 }] }
    }).residuary.allocations).toHaveLength(2);

    expect(validateWillDataPayload({ residuary: { extra: true } }).residuary).toEqual({ extra: true });
    expect(() => validateWillDataPayload({ residuary: { allocations: [{ beneficiaryId: 'ben-1', percentage: '50' }] } })).toThrow();
    expect(() => validateWillDataPayload({ residuary: { allocations: [{ beneficiaryId: 'ben-1', percentage: 50, extra: 1 }] } })).toThrow();
    expect(() => validateWillDataPayload({ residuary: 'bad' })).toThrow();
  });
});

describe('willDataPayloadSchema — prototype pollution defense', () => {
  it('rejects dangerous own keys and cyclic or excessively deep values', () => {
    const polluted = JSON.parse('{"safe":1,"__proto__":{"polluted":true}}');
    expect(() => assertNoPrototypePollution(polluted)).toThrow(/ERR_PROTOTYPE_POLLUTION_DETECTED/);

    const cyclic = {}; cyclic.self = cyclic;
    expect(() => assertNoPrototypePollution(cyclic)).toThrow(/ERR_CIRCULAR_WILL_DATA/);

    let deep = {};
    let cursor = deep;
    for (let i = 0; i < 22; i += 1) { cursor.next = {}; cursor = cursor.next; }
    expect(() => assertNoPrototypePollution(deep)).toThrow(/ERR_WILL_DATA_MAX_DEPTH_EXCEEDED/);
  });
});
