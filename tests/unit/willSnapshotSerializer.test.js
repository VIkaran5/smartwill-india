import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

describe('canonicalizeWillSnapshot', () => {
  it('sorts object keys but preserves array order and legal strings exactly', () => {
    const input = {
      userId: 'u1', willId: 'w1',
      beneficiaries: [{ name: 'Second ' }, { name: 'First' }],
      personal: { fullName: '  Ramesh Sharma  ', address: { z: 1, a: 2 }, authenticatedServerContext: { signature: 'x' } },
      authenticatedServerContext: { claims: { secret: true } },
      snapshotHash: 'transient'
    };
    const serialized = canonicalizeWillSnapshot(input);
    const parsed = JSON.parse(serialized);
    expect(parsed.personal.fullName).toBe('  Ramesh Sharma  ');
    expect(parsed.beneficiaries.map(x => x.name)).toEqual(['Second ', 'First']);
    expect(parsed.personal.address).toEqual({ a: 2, z: 1 });
    expect(serialized).not.toContain('signature');
    expect(serialized).not.toContain('transient');
  });

  it('changes hash when statutory family or matrimonial content changes', () => {
    const base = { willId: 'w1', userId: 'u1', familyStructure: { children: 1 }, matrimonial: { regime: 'COMMUNITY' } };
    const hash = value => crypto.createHash('sha256').update(canonicalizeWillSnapshot(value)).digest('hex');
    expect(hash(base)).not.toBe(hash({ ...base, familyStructure: { children: 2 } }));
    expect(hash(base)).not.toBe(hash({ ...base, matrimonial: { regime: 'SEPARATION' } }));
  });


  it('omits unanswered empty collation defaults to preserve the legacy snapshot', () => {
    const legacy = { willId: 'w1', userId: 'u1', personal: { fullName: 'Testator' } };
    const hydratedDefault = {
      ...legacy,
      collations: [],
      hasNoCollationsDeclared: null
    };
    expect(canonicalizeWillSnapshot(hydratedDefault)).toBe(canonicalizeWillSnapshot(legacy));
  });

  it('includes affirmative declarations and non-empty collation records in the snapshot', () => {
    const base = { willId: 'w1', userId: 'u1' };
    const affirmativeNone = { ...base, collations: [], hasNoCollationsDeclared: true };
    const withRecord = {
      ...base,
      collations: [{ collationId: 'c1', beneficiaryId: 'b1', amount: 150000 }],
      hasNoCollationsDeclared: false
    };
    expect(canonicalizeWillSnapshot(affirmativeNone)).not.toBe(canonicalizeWillSnapshot(base));
    expect(canonicalizeWillSnapshot(withRecord)).not.toBe(canonicalizeWillSnapshot(base));
  });

  it('rejects unsupported and cyclic values', () => {
    expect(() => canonicalizeWillSnapshot({ willId: 'w', userId: 'u', personal: { amount: 1n } })).toThrow('ERR_UNSUPPORTED_SERIALIZATION_TYPE');
    const cyclic = {}; cyclic.self = cyclic;
    expect(() => canonicalizeWillSnapshot({ willId: 'w', userId: 'u', personal: cyclic })).toThrow('ERR_CIRCULAR_SNAPSHOT_VALUE');
  });
});
