import { describe, expect, it, beforeEach } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  serializeDraft,
  hashDraft,
  migrateDraft
} from '../../js/services/draftSerializer.js';
import { getState, resetState, updateState, initStore, recordConsent } from '../../js/state/store.js';
import { saveDraft } from '../../js/state/storage.js';
import { applyRemoteDraftUpdate } from '../../js/services/cloudSync.js';

describe('Stage 4 Draft Contract, Persistence & Cloud Synchronization', () => {
  beforeEach(() => {
    localStorage.clear();
    resetState();
    recordConsent();
  });


  it('preserves WP4.3 ownership and title particulars through serialization and migration', () => {
    const source = {
      assets: [{
        id: 17,
        type: 'Property / Land',
        value: 2500000,
        ownershipPercentage: 62.5,
        details: {
          propType: 'Residential Flat / Apartment',
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-123/2018',
          subRegistrarOffice: 'SRO Margao',
          registrationDate: '2018-03-14',
          surveyNo: '45/2-A',
          ownershipShare: 'Legacy note only'
        }
      }]
    };
    const serialized = serializeDraft(source);
    expect(serialized.assets[0].ownershipPercentage).toBe(62.5);
    expect(serialized.assets[0].details).toEqual(expect.objectContaining(source.assets[0].details));

    const migrated = migrateDraft({ schemaVersion: 7, assets: serialized.assets });
    expect(migrated.assets[0].ownershipPercentage).toBe(62.5);
    expect(migrated.assets[0].details.registrationNumber).toBe('SAL-123/2018');
    expect(migrated.assets[0].details.registrationDate).toBe('2018-03-14');
  });

  it('bumps CURRENT_SCHEMA_VERSION to 7', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(7);
  });

  it('serializes Stage 4 personal metadata and inheritance declarations', () => {
    const sampleState = {
      personal: {
        fullName: 'Antonio Fernandes',
        fatherName: 'Joao Fernandes',
        dob: '1980-01-01',
        gender: 'Male',
        religion: 'Christian',
        govtIdType: 'PAN Card',
        govtIdDigits: '123F',
        phone: '9876543210',
        email: 'antonio@example.com',
        addressLine1: 'House 123',
        addressCity: 'Margao',
        addressState: 'Goa',
        addressPincode: '403601',
        pincode: '403601',
        pob: 'Margao, Goa',
        motherName: 'Maria Fernandes',
        occupation: 'Architect',
        maritalStatus: 'MARRIED',
        age: 44
      },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'HDFC Bank', value: 100000 }],
      beneficiaries: [{ id: 'b1', name: 'Paulo', relation: 'Son', phone: '9876543210', idType: 'PAN', idDigits: '123' }],
      familyStructure: { maritalStatus: 'MARRIED', children: [] },
      debts: [{ id: 'd1', description: 'Bank loan', amount: 50000 }],
      hasNoEnforceableDebtsDeclared: false,
      lifetimeGifts: [{ id: 'g1', desc: 'Gold ring', value: 25000, date: '2021-05-10', beneficiaryId: 'b1' }],
      hasNoLifetimeGiftsDeclared: false,
      collations: [{ collationId: 'c1', beneficiaryId: 'b1', entryType: 'EXPENSE_ADVANCEMENT', expenseCategory: 'HIGHER_STUDIES', amount: 30000, currency: 'INR', incurredDate: '2022-01-01' }],
      hasNoCollationsDeclared: false,
      executor: { name: 'Executor One' }
    };

    const serialized = serializeDraft(sampleState);
    expect(serialized.schemaVersion).toBe(7);
    expect(serialized.personal.pob).toBe('Margao, Goa');
    expect(serialized.personal.motherName).toBe('Maria Fernandes');
    expect(serialized.personal.occupation).toBe('Architect');
    expect(serialized.personal.maritalStatus).toBe('MARRIED');
    expect(serialized.personal.pincode).toBe('403601');
    expect(serialized.personal.age).toBe(44);

    expect(serialized.debts).toHaveLength(1);
    expect(serialized.debts[0].amount).toBe(50000);
    expect(serialized.hasNoEnforceableDebtsDeclared).toBe(false);

    expect(serialized.lifetimeGifts).toHaveLength(1);
    expect(serialized.lifetimeGifts[0].value).toBe(25000);
    expect(serialized.hasNoLifetimeGiftsDeclared).toBe(false);

    expect(serialized.collations).toHaveLength(1);
    expect(serialized.hasNoCollationsDeclared).toBe(false);

    const hash = hashDraft(serialized);
    expect(typeof hash).toBe('string');
    expect(hash.length).toBeGreaterThan(0);
  });

  describe('Blocker 3: Contradictory declarations migration invariant', () => {
    it('sets contradictory debts declaration to null (unresolved) and preserves records', () => {
      const contradictoryDraft = {
        schemaVersion: 5,
        personal: { fullName: 'Test Testator' },
        debts: [{ id: 'd1', description: 'Credit Card', amount: 15000 }],
        hasNoEnforceableDebtsDeclared: true // Contradiction: records present but NONE declared
      };

      const migrated = migrateDraft(contradictoryDraft);
      expect(migrated.debts).toHaveLength(1);
      expect(migrated.debts[0].description).toBe('Credit Card');
      // Per SmartWill Governance & Legal requirements, must NOT silently manufacture affirmative "HAS" (false)
      expect(migrated.hasNoEnforceableDebtsDeclared).toBeNull();
    });

    it('sets contradictory gifts declaration to null (unresolved) and preserves records', () => {
      const contradictoryDraft = {
        schemaVersion: 5,
        personal: { fullName: 'Test Testator' },
        lifetimeGifts: [{ id: 'g1', desc: 'Car', value: 500000, date: '2020-01-01' }],
        hasNoLifetimeGiftsDeclared: true // Contradiction
      };

      const migrated = migrateDraft(contradictoryDraft);
      expect(migrated.lifetimeGifts).toHaveLength(1);
      expect(migrated.lifetimeGifts[0].desc).toBe('Car');
      expect(migrated.hasNoLifetimeGiftsDeclared).toBeNull();
    });

    it('sets contradictory collations declaration to null (unresolved) and preserves records', () => {
      const contradictoryDraft = {
        schemaVersion: 5,
        personal: { fullName: 'Test Testator' },
        collations: [{ collationId: 'c1', beneficiaryId: 'b1', amount: 20000 }],
        hasNoCollationsDeclared: true // Contradiction
      };

      const migrated = migrateDraft(contradictoryDraft);
      expect(migrated.collations).toHaveLength(1);
      expect(migrated.hasNoCollationsDeclared).toBeNull();
    });

    it('preserves valid consistent declarations', () => {
      const consistentDraft = {
        schemaVersion: 5,
        personal: { fullName: 'Test Testator' },
        debts: [],
        hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [],
        hasNoLifetimeGiftsDeclared: true,
        collations: [],
        hasNoCollationsDeclared: true
      };

      const migrated = migrateDraft(consistentDraft);
      expect(migrated.hasNoEnforceableDebtsDeclared).toBe(true);
      expect(migrated.hasNoLifetimeGiftsDeclared).toBe(true);
      expect(migrated.hasNoCollationsDeclared).toBe(true);
    });
  });

  describe('Blocker 4: Local draft migration via initStore()', () => {
    it('migrates legacy draft v1 on app start through initStore()', async () => {
      const legacyV1Draft = {
        schemaVersion: 1,
        currentStep: 2,
        personal: {
          fullName: 'Legacy User',
          phone: '9876543210',
          placeOfBirth: 'Panaji, Goa',
          addressPincode: '403001'
        },
        assets: [{ id: 1, type: 'Cash', desc: 'Savings', value: 50000 }],
        beneficiaries: [{ id: 1, name: 'Heir', relation: 'Son' }]
      };

      await saveDraft(legacyV1Draft);

      await initStore();
      const state = getState();

      expect(state.currentStep).toBe(2);
      expect(state.personal.fullName).toBe('Legacy User');
      expect(state.personal.pob).toBe('Panaji, Goa');
      expect(state.personal.pincode).toBe('403001');
      expect(state.personal.motherName).toBe('');
      expect(state.personal.occupation).toBe('');
      expect(Array.isArray(state.debts)).toBe(true);
      expect(state.hasNoEnforceableDebtsDeclared).toBeNull();
      expect(Array.isArray(state.lifetimeGifts)).toBe(true);
      expect(state.hasNoLifetimeGiftsDeclared).toBeNull();
      expect(Array.isArray(state.collations)).toBe(true);
      expect(state.hasNoCollationsDeclared).toBeNull();
    });

    it('migrates legacy draft v5 with contradictory records on initStore(), preserving records and nulling declarations', async () => {
      const legacyV5Draft = {
        schemaVersion: 5,
        currentStep: 3,
        personal: {
          fullName: 'Goa Testator',
          dob: '1975-06-15',
          pob: 'Margao, Goa'
        },
        debts: [{ id: 'd10', description: 'Loan', amount: 80000 }],
        hasNoEnforceableDebtsDeclared: true, // Contradiction
        lifetimeGifts: [{ id: 'g10', desc: 'Land', value: 1200000 }],
        hasNoLifetimeGiftsDeclared: true, // Contradiction
        collations: [],
        hasNoCollationsDeclared: true
      };

      await saveDraft(legacyV5Draft);

      await initStore();
      const state = getState();

      expect(state.debts).toHaveLength(1);
      expect(state.debts[0].description).toBe('Loan');
      expect(state.hasNoEnforceableDebtsDeclared).toBeNull();

      expect(state.lifetimeGifts).toHaveLength(1);
      expect(state.lifetimeGifts[0].desc).toBe('Land');
      expect(state.hasNoLifetimeGiftsDeclared).toBeNull();

      expect(state.collations).toHaveLength(0);
      expect(state.hasNoCollationsDeclared).toBe(true);
    });
  });

  describe('Cloud synchronization round-trip', () => {
    it('survives serialize -> cloud sync -> applyRemoteDraftUpdate rehydration cycle', () => {
      const sourceState = {
        currentStep: 3,
        personal: {
          fullName: 'Cloud Testator',
          dob: '1985-04-12',
          pob: 'Vasco, Goa',
          motherName: 'Ana Fernandes',
          occupation: 'Engineer',
          maritalStatus: 'MARRIED',
          pincode: '403802',
          age: 39
        },
        assets: [{ id: 1, type: 'Mutual Funds', desc: 'Index Fund', value: 200000 }],
        beneficiaries: [{ id: 'b1', name: 'Child One', relation: 'Son' }],
        debts: [{ id: 'd1', description: 'Car EMI', amount: 12000 }],
        hasNoEnforceableDebtsDeclared: false,
        lifetimeGifts: [{ id: 'g1', desc: 'Watch', value: 15000, date: '2022-08-01', beneficiaryId: 'b1' }],
        hasNoLifetimeGiftsDeclared: false,
        collations: [],
        hasNoCollationsDeclared: true
      };

      const serialized = serializeDraft(sourceState);
      const rehydrated = applyRemoteDraftUpdate(serialized, { currentStep: 1 });

      expect(rehydrated.currentStep).toBe(3);
      expect(rehydrated.personal.pob).toBe('Vasco, Goa');
      expect(rehydrated.personal.motherName).toBe('Ana Fernandes');
      expect(rehydrated.personal.occupation).toBe('Engineer');
      expect(rehydrated.personal.maritalStatus).toBe('MARRIED');
      expect(rehydrated.personal.pincode).toBe('403802');
      expect(rehydrated.personal.age).toBe(39);

      expect(rehydrated.debts).toHaveLength(1);
      expect(rehydrated.debts[0].description).toBe('Car EMI');
      expect(rehydrated.hasNoEnforceableDebtsDeclared).toBe(false);

      expect(rehydrated.lifetimeGifts).toHaveLength(1);
      expect(rehydrated.hasNoLifetimeGiftsDeclared).toBe(false);

      expect(rehydrated.collations).toHaveLength(0);
      expect(rehydrated.hasNoCollationsDeclared).toBe(true);
    });
  });
});
