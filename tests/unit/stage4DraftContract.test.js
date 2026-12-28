import { describe, expect, it, beforeEach } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  serializeDraft,
  hashDraft,
  migrateDraft
} from '../../js/services/draftSerializer.js';
import { prepareWillDataForEvaluation } from '../../js/services/legalCompliance.js';
import { getState, resetState, updateState, initStore, recordConsent } from '../../js/state/store.js';
import { saveDraft, loadDraft } from '../../js/state/storage.js';
import { initCloudSync, initUserSync, saveDraftToCloud, applyRemoteDraftUpdate } from '../../js/services/cloudSync.js';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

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

    it('removes serializer Male/Hindu fabrication while preserving missing/empty gender and religion', () => {
      const missingPersonal = serializeDraft({
        personal: { fullName: 'Minimal User' }
      });
      expect(missingPersonal.personal.gender).toBe('');
      expect(missingPersonal.personal.religion).toBe('');

      const emptyPersonal = serializeDraft({
        personal: { fullName: 'Blank User', gender: '', religion: '' }
      });
      expect(emptyPersonal.personal.gender).toBe('');
      expect(emptyPersonal.personal.religion).toBe('');
    });

    it('preserves approved editable fields, UI keys, Goa triggers, and strict lang/declarationAccepted typing through save -> reload -> edit -> save', async () => {
      const uid = 'usr_wp2_roundtrip';
      window.currentUser = { uid, email: 'wp2@example.com' };

      const clauseBEvidence = {
        verificationTicketId: 'tkt_goa_01',
        serverSignature: 'a'.repeat(64),
        documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION'
      };

      const sourceState = {
        userId: uid,
        currentStep: 5,
        lang: 'te',
        declarationAccepted: true,
        notes: 'Keep family heirlooms together.',
        personal: {
          fullName: 'Maria Sousa',
          gender: 'Female',
          religion: 'Christian',
          countryCode: '+91',
          localPhone: '9848011122',
          phone: '+91 9848011122',
          pincodeStatus: 'verified',
          addressLine2: 'Near Church Square',
          pob: 'Panaji, Goa',
          motherName: 'Rosa Sousa',
          occupation: 'Teacher',
          maritalStatus: 'MARRIED',
          pincode: '403001',
          age: 54,
          parentsPortugueseRegime: true,
          pre1961PortugueseRegime: false,
          hasGoaAncestryClaim: true,
          clauseBEvidence
        },
        familyStructure: {
          maritalStatus: 'MARRIED',
          spouseDetails: { name: 'Jose Sousa' },
          spouseAge: 56,
          children: [{ id: 'c1', name: 'Carlos Sousa', relationship: 'SON', isDeceased: false }]
        },
        matrimonial: {
          regime: 'COMMUNITY_OF_PROPERTY',
          marriageDate: '1998-05-12'
        },
        assetInventoryDeclaration: {
          acknowledged: true,
          declaredAt: '2026-12-09'
        },
        assets: [{
          id: 1,
          type: 'Property / Land',
          value: 4000000,
          ownershipPercentage: 50,
          isInherited: true,
          isPartitioned: false,
          details: { surveyNo: '12/B', boundaries: 'North: Road; South: Plot 13', isInherited: true }
        }],
        beneficiaries: [{ id: 'b1', name: 'Carlos Sousa', relation: 'Son' }],
        residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] },
        witnesses: [
          { name: 'Witness One', age: 40, address: 'Panaji' },
          { name: 'Witness Two', age: 42, address: 'Margao' }
        ],
        executor: { name: 'Exec One', relation: 'Friend' },
        hasNoCollationsDeclared: true,
        hasNoEnforceableDebtsDeclared: true,
        hasNoLifetimeGiftsDeclared: true
      };

      // Encrypt v7 locally, reload from storage, and push through cloudSync -> initUserSync
      await saveDraft(sourceState, uid);
      const loadedLocal = await loadDraft(uid);
      const migratedLocal = migrateDraft(loadedLocal);
      expect(migratedLocal.residuary.allocations).toEqual([{ beneficiaryId: 'b1', percentage: 100 }]);
      expect(migratedLocal.witnesses).toHaveLength(2);
      expect(migratedLocal.lang).toBe('te');
      expect(migratedLocal.declarationAccepted).toBe(true);

      let storedDoc = {};
      let snapshotCb = null;
      const mockDb = {
        collection: () => ({
          doc: () => ({
            collection: () => ({
              doc: () => ({
                onSnapshot: (cb) => {
                  snapshotCb = cb;
                  return () => {};
                },
                set: async (payload) => {
                  storedDoc = JSON.parse(JSON.stringify(payload));
                }
              })
            })
          })
        })
      };

      initCloudSync(mockDb);
      initUserSync({ uid });
      const serialized = serializeDraft(migratedLocal);
      const uploaded = await saveDraftToCloud(serialized);
      expect(uploaded).toBe(true);

      // Edit notes & residuary before simulated second-session cloud reload
      resetState();
      localStorage.clear();
      initCloudSync(mockDb);
      initUserSync({ uid });
      snapshotCb?.({ exists: true, data: () => storedDoc });

      const afterCloud = getState();
      expect(afterCloud.matrimonial).toEqual({ regime: 'COMMUNITY_OF_PROPERTY', marriageDate: '1998-05-12' });
      expect(afterCloud.assetInventoryDeclaration).toEqual({ acknowledged: true, declaredAt: '2026-12-09' });
      expect(afterCloud.residuary).toEqual({ allocations: [{ beneficiaryId: 'b1', percentage: 100 }] });
      expect(afterCloud.witnesses).toHaveLength(2);
      expect(afterCloud.notes).toBe('Keep family heirlooms together.');
      expect(afterCloud.declarationAccepted).toBe(true);
      expect(afterCloud.lang).toBe('te');
      expect(afterCloud.personal.countryCode).toBe('+91');
      expect(afterCloud.personal.localPhone).toBe('9848011122');
      expect(afterCloud.personal.pincodeStatus).toBe('verified');
      expect(afterCloud.personal.addressLine2).toBe('Near Church Square');
      expect(afterCloud.personal.parentsPortugueseRegime).toBe(true);
      expect(afterCloud.personal.pre1961PortugueseRegime).toBe(false);
      expect(afterCloud.personal.hasGoaAncestryClaim).toBe(true);
      expect(afterCloud.personal.clauseBEvidence).toEqual(clauseBEvidence);

      // Reject unsupported lang values & non-boolean declarationAccepted
      const invalidTypes = serializeDraft({
        personal: { fullName: 'Type Check' },
        lang: 'fr',
        declarationAccepted: 'true'
      });
      expect(invalidTypes.lang).toBeUndefined();
      expect(invalidTypes.declarationAccepted).toBeUndefined();

      const migratedBadTypes = migrateDraft({
        schemaVersion: 7,
        personal: { fullName: 'Type Check' },
        lang: 'es',
        declarationAccepted: 'yes'
      });
      expect(migratedBadTypes.lang).toBeUndefined();
      expect(migratedBadTypes.declarationAccepted).toBe(false);
    });

    it('hashDraft changes whenever any newly preserved content field changes', () => {
      const base = serializeDraft({
        personal: { fullName: 'Hash Testator', pob: 'Hyderabad' },
        assets: [{ id: 1, type: 'Bank Account / FD', value: 100000 }],
        beneficiaries: [{ id: 'b1', name: 'Heir', relation: 'Son' }]
      });
      const baselineHash = base.contentHash;

      const mutators = [
        s => ({ ...s, matrimonial: { regime: 'SEPARATION_OF_ASSETS' } }),
        s => ({ ...s, assetInventoryDeclaration: { acknowledged: true } }),
        s => ({ ...s, residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] } }),
        s => ({ ...s, witnesses: [{ name: 'W1' }, { name: 'W2' }] }),
        s => ({ ...s, notes: 'Updated testator instruction' }),
        s => ({ ...s, declarationAccepted: true }),
        s => ({ ...s, lang: 'hi' }),
        s => ({ ...s, personal: { ...s.personal, parentsPortugueseRegime: true } }),
        s => ({ ...s, personal: { ...s.personal, pincodeStatus: 'verified' } }),
        s => ({ ...s, assets: [{ ...s.assets[0], isInherited: true }] })
      ];

      for (const mutate of mutators) {
        const next = serializeDraft(mutate(structuredClone(base)));
        expect(next.contentHash).not.toBe(baselineHash);
      }
    });

    it('keeps server-authoritative evaluation and spoofable fields excluded across serialization, hashing, and remote apply', () => {
      const maliciousDraft = {
        schemaVersion: 7,
        personal: {
          fullName: 'Security Test',
          gender: 'Female',
          religion: 'Christian',
          authenticatedServerContext: { signature: 'forged' }
        },
        assets: [{
          id: 1,
          type: 'Property / Land',
          isDocumentVerified: true,
          titleVerificationRecord: { isVerified: true, reviewerRole: 'ADVOCATE' },
          details: {
            surveyNo: '42/A',
            isDocumentVerified: true
          }
        }],
        legalEvaluation: { canGenerateWill: true, snapshotHash: 'f'.repeat(64) },
        legalEvaluationError: 'NONE',
        legalEvaluationLifecycle: { status: 'completed' },
        authenticatedServerContext: { signature: 'forged' },
        pdfIssuanceToken: 'forged-token'
      };

      const serialized = serializeDraft(maliciousDraft);
      expect(serialized.legalEvaluation).toBeUndefined();
      expect(serialized.legalEvaluationError).toBeUndefined();
      expect(serialized.legalEvaluationLifecycle).toBeUndefined();
      expect(serialized.authenticatedServerContext).toBeUndefined();
      expect(serialized.pdfIssuanceToken).toBeUndefined();
      expect(serialized.personal.authenticatedServerContext).toBeUndefined();
      expect(serialized.assets[0].isDocumentVerified).toBeUndefined();
      expect(serialized.assets[0].titleVerificationRecord).toBeUndefined();
      expect(serialized.assets[0].details.isDocumentVerified).toBeUndefined();

      // Hash must ignore transient/server-only fields
      const cleanSerialized = serializeDraft({
        personal: { fullName: 'Security Test', gender: 'Female', religion: 'Christian' },
        assets: [{ id: 1, type: 'Property / Land', details: { surveyNo: '42/A' } }]
      });
      expect(hashDraft(serialized)).toBe(hashDraft(cleanSerialized));

      const rehydrated = applyRemoteDraftUpdate(maliciousDraft, { currentStep: 1 });
      expect(rehydrated.legalEvaluation).toBeNull();
      expect(rehydrated.pdfIssuanceToken).toBeUndefined();
      expect(rehydrated.authenticatedServerContext).toBeUndefined();
    });

    it('reads legacy v7 encrypted drafts missing WP2 optional keys cleanly without inventing defaults', async () => {
      const uid = 'usr_legacy_v7_compat';
      window.currentUser = { uid, email: 'v7@example.com' };

      // Legacy v7 draft written before WP2 added residuary/witnesses/notes/declarationAccepted
      const legacyV7Draft = {
        schemaVersion: 7,
        draftVersion: 3,
        updatedAtClient: 1000,
        currentStep: 2,
        personal: { fullName: 'Existing V7 Testator', pob: 'Margao, Goa' },
        assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 250000, allocations: [] }],
        beneficiaries: [{ id: 'b1', name: 'Heir One', relation: 'Son' }],
        executor: { name: 'Exec One', relation: 'Friend' }
      };
      await saveDraft(legacyV7Draft, uid);
      const decryptedLegacyV7 = await loadDraft(uid);
      const migratedLegacyV7 = migrateDraft(decryptedLegacyV7);
      expect(migratedLegacyV7.schemaVersion).toBe(7);
      expect(migratedLegacyV7.personal.fullName).toBe('Existing V7 Testator');
      expect(migratedLegacyV7.matrimonial).toBeUndefined();
      expect(migratedLegacyV7.residuary).toBeUndefined();
      expect(migratedLegacyV7.witnesses).toBeUndefined();
    });

    it('serializes explicit empty trustee fields, preserves hash parity with absent trustees, clears on remote update, and omits empty trustees from evaluation payload', () => {
      const base = {
        userId: 'usr_trustee_contract',
        willId: 'will_trustee_contract',
        personal: { fullName: 'Venkatesh Rao', addressState: 'Maharashtra' },
        assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 500000, allocations: [] }],
        beneficiaries: [{ id: 'b1', name: 'Anita Rao', relation: 'Spouse' }],
        executor: { name: 'Suresh Rao', relation: 'Brother' }
      };

      const serializedEmpty = serializeDraft(base);
      expect(serializedEmpty.trustees).toEqual({ primaryName: '', alternateName: '' });

      // Draft hash equality: absent vs {} vs empty/whitespace fields
      const hashAbsent = hashDraft({ ...serializedEmpty, trustees: undefined });
      const hashEmptyObj = hashDraft({ ...serializedEmpty, trustees: {} });
      const hashEmptyStrings = hashDraft({ ...serializedEmpty, trustees: { primaryName: '', alternateName: '' } });
      const hashWhitespace = hashDraft({ ...serializedEmpty, trustees: { primaryName: '   ', alternateName: '  ' } });
      expect(hashEmptyObj).toBe(hashAbsent);
      expect(hashEmptyStrings).toBe(hashAbsent);
      expect(hashWhitespace).toBe(hashAbsent);

      // Snapshot hash equality: absent vs {} vs empty/whitespace fields
      const snapAbsent = canonicalizeWillSnapshot(base);
      const snapEmptyObj = canonicalizeWillSnapshot({ ...base, trustees: {} });
      const snapEmptyStrings = canonicalizeWillSnapshot({ ...base, trustees: { primaryName: '', alternateName: '' } });
      const snapWhitespace = canonicalizeWillSnapshot({ ...base, trustees: { primaryName: '   ', alternateName: '\t' } });
      expect(snapEmptyObj).toBe(snapAbsent);
      expect(snapEmptyStrings).toBe(snapAbsent);
      expect(snapWhitespace).toBe(snapAbsent);

      // Non-empty trustee changes both hashes
      const withTrustee = { ...base, trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' } };
      const serializedFilled = serializeDraft(withTrustee);
      expect(hashDraft(serializedFilled)).not.toBe(hashAbsent);
      expect(canonicalizeWillSnapshot(withTrustee)).not.toBe(snapAbsent);

      // prepareWillDataForEvaluation preserves explicit trustees key (trimmed, empty strings when cleared) and leaves absent when omitted
      expect(prepareWillDataForEvaluation({ ...base }).trustees).toBeUndefined();
      expect(prepareWillDataForEvaluation({ ...base, trustees: { primaryName: '', alternateName: '  ' } }).trustees)
        .toEqual({ primaryName: '', alternateName: '' });
      expect(prepareWillDataForEvaluation({ ...base, trustees: { primaryName: ' Adv. Priya Rao ', alternateName: '' } }).trustees)
        .toEqual({ primaryName: 'Adv. Priya Rao', alternateName: '' });

      // Required Change B: realtime update clears previously stored names
      initUserSync(null);
      const appliedFilled = applyRemoteDraftUpdate({
        ...serializedFilled,
        userId: 'usr_trustee_contract',
        draftVersion: 2,
        updatedAtClient: 2000
      }, getState());
      expect(appliedFilled).not.toBeNull();
      expect(getState().trustees).toEqual({ primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' });

      const appliedCleared = applyRemoteDraftUpdate({
        ...serializedEmpty,
        userId: 'usr_trustee_contract',
        draftVersion: 3,
        updatedAtClient: 3000
      }, getState());
      expect(appliedCleared).not.toBeNull();
      expect(getState().trustees).toEqual({ primaryName: '', alternateName: '' });

      // Also clears if an older/partial remote draft omits trustees completely
      expect(applyRemoteDraftUpdate({
        ...serializedFilled,
        userId: 'usr_trustee_contract',
        draftVersion: 4,
        updatedAtClient: 4000
      }, getState())).not.toBeNull();
      const withoutTrustees = { ...serializedEmpty, userId: 'usr_trustee_contract', draftVersion: 5, updatedAtClient: 5000 };
      delete withoutTrustees.trustees;
      expect(applyRemoteDraftUpdate(withoutTrustees, getState())).not.toBeNull();
      expect(getState().trustees).toEqual({ primaryName: '', alternateName: '' });
    });

    it('preserves verifiable b08bde0 snapshot hashes for stored residuary {} and { allocations: [] } (Change A regression)', () => {
      const base = { willId: 'w1', userId: 'u1', personal: { fullName: 'Test' }, assets: [], beneficiaries: [] };
      const hashOf = (obj) => crypto.createHash('sha256').update(canonicalizeWillSnapshot(obj), 'utf8').digest('hex');

      // Exact hashes measured on b08bde0 before residuary changes — willSnapshotSerializer.cjs stays unchanged
      expect(hashOf(base)).toBe('ab9b7f5bacb482b9aa436522d182231672b73d31cc2cad69c65c95a89274e718');
      expect(hashOf({ ...base, residuary: {} })).toBe('3533e853143b8c875e72f772661d2dba7f49def86a3bdbca3efa849bbf636fda');
      expect(hashOf({ ...base, residuary: { allocations: [] } })).toBe('0a358a89bfdf673760d1d606f10ba39bb682d6da9a9287acfa14dd724492f883');

      // Draft serializer writes explicit residuary: { allocations: [] } and remote sync clears prior allocations
      initUserSync(null);
      const resFilled = serializeDraft({ ...base, residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] } });
      expect(resFilled.residuary).toEqual({ allocations: [{ beneficiaryId: 'b1', percentage: 100 }] });
      const resEmpty = serializeDraft({ ...base, residuary: { allocations: [] } });
      expect(resEmpty.residuary).toEqual({ allocations: [] });
      expect(hashDraft(resEmpty)).toBe(hashDraft({ ...resEmpty, residuary: undefined }));

      applyRemoteDraftUpdate({ ...resFilled, userId: 'u1', draftVersion: 2, updatedAtClient: 2000 }, getState());
      expect(getState().residuary).toEqual({ allocations: [{ beneficiaryId: 'b1', percentage: 100 }] });
      applyRemoteDraftUpdate({ ...resEmpty, userId: 'u1', draftVersion: 3, updatedAtClient: 3000 }, getState());
      expect(getState().residuary).toEqual({ allocations: [] });
    });

    it.runIf(Boolean(process.env.FIRESTORE_EMULATOR_HOST))(
      'residuary set -> absent key preserve -> explicit Clear deletes wills/{id}.residuary and matches absent hash against real Firestore Emulator',
      async () => {
        const { initializeFirebaseAdmin } = require('../../api/_lib/firebase.js');
        const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
        const { createTrustedServerEvidenceFixture, createTestAuthContext } = await import('../fixtures/testEvidenceFixtures.js');
        const { db: emulatorDb } = initializeFirebaseAdmin();

        const uid = `usr_res_emu_${Date.now()}`;
        const willId = `will_res_emu_${Date.now()}`;
        const draftRef = emulatorDb.collection('users').doc(uid).collection('drafts').doc('latest');
        const willRef = emulatorDb.collection('wills').doc(willId);
        const prevSigningKey = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
        if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
          process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        }

        const runEval = async (payloadWillData) => {
          const evalHandler = createEvaluateLegalHandler({
            db: emulatorDb,
            verifyAuth: async () => ({ uid, email: 'res-emu@example.com' })
          });
          let statusCode = 200;
          let body = null;
          await evalHandler({
            method: 'POST',
            headers: {},
            auth: { uid },
            socket: { remoteAddress: '127.0.0.1' },
            body: {
              willId,
              saveBeforeEvaluate: true,
              willData: payloadWillData,
              legalEvaluationContext: createTestAuthContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' })
            }
          }, {
            setHeader() {},
            status(c) { statusCode = c; return this; },
            json(p) { body = p; return this; },
            end() { return this; }
          });
          return { statusCode, body };
        };

        try {
          const parentsRoiEvidence = createTrustedServerEvidenceFixture({
            userId: uid,
            willId,
            documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
            documentRef: 'ROI-DOM-RES-EMU',
            issuingAuthority: 'Tahsildar Pune',
            issueDate: '2020-01-10',
            verifiedParties: 'Parents Narasimha Rao & Lakshmi Rao',
            claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
            statutoryFactEstablished: true,
            statutoryAttestation: {
              attestationId: `ATT-RES-EMU-${Date.now()}`,
              evidenceId: `ev_res_emu_${Date.now()}`,
              statutoryFact: 'REST_OF_INDIA_DOMICILE'
            }
          });
          const baseWill = {
            userId: uid,
            willId,
            personal: {
              fullName: 'Venkatesh Rao',
              dob: '1980-05-14',
              dateOfBirth: '1980-05-14',
              willExecutionDate: '2026-01-15',
              willExecutionPlace: 'Pune, Maharashtra',
              soundMind: true,
              gender: 'Male',
              religion: 'Hindu',
              isSpecialMarriageAct: false,
              pob: 'Pune, Maharashtra',
              placeOfBirth: 'Pune, Maharashtra',
              addressLine1: 'Flat 401, Prabhat Road',
              addressCity: 'Pune',
              addressState: 'Maharashtra',
              addressPincode: '411004',
              motherName: 'Lakshmi Rao',
              fatherName: 'Narasimha Rao',
              occupation: 'Engineer',
              maritalStatus: 'MARRIED',
              parentsPortugueseRegime: false,
              parentsRestOfIndiaGoverned: true,
              parentsRestOfIndiaEvidence: parentsRoiEvidence
            },
            assets: [{
              id: 'ast-1',
              type: 'Bank Account / FD',
              desc: 'HDFC Savings',
              ownershipPercentage: 100,
              value: 1500000,
              details: { bankName: 'HDFC Bank', last4: '4321' },
              allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
            }],
            beneficiaries: [
              { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse', phone: '9848011122' },
              { id: 'ben-2', name: 'Suresh Rao', relation: 'Brother', phone: '9848011133' }
            ],
            debts: [],
            hasNoEnforceableDebtsDeclared: true,
            lifetimeGifts: [],
            hasNoLifetimeGiftsDeclared: true,
            collations: [],
            hasNoCollationsDeclared: true,
            executor: { name: 'Suresh Rao', relation: 'Brother', address: 'Pune, Maharashtra' },
            witnesses: [
              { name: 'Witness Alpha', address: 'Pune, Maharashtra' },
              { name: 'Witness Beta', address: 'Mumbai, Maharashtra' }
            ]
          };

          // 1. Set 60/40 residuary -> persisted
          const setRes = await runEval({
            ...baseWill,
            residuary: { allocations: [{ beneficiaryId: 'ben-1', percentage: 60 }, { beneficiaryId: 'ben-2', percentage: 40 }] }
          });
          expect(setRes.statusCode).toBe(200);
          expect(setRes.body.blockerCode).not.toBe('ERR_RESIDUARY_ALLOCATION_REQUIRED');
          expect((await willRef.get()).data().residuary).toEqual({
            allocations: [{ beneficiaryId: 'ben-1', percentage: 60 }, { beneficiaryId: 'ben-2', percentage: 40 }]
          });

          // 2. Absent residuary key (old tab) preserves stored residuary
          const absentRes = await runEval({ ...baseWill });
          expect(absentRes.statusCode).toBe(200);
          expect((await willRef.get()).data().residuary).toEqual({
            allocations: [{ beneficiaryId: 'ben-1', percentage: 60 }, { beneficiaryId: 'ben-2', percentage: 40 }]
          });

          // 3. Explicit Clear ({ allocations: [] }) deletes wills/{id}.residuary, removes from updatedRecord,
          //    and returned snapshotHash matches stored doc AND equals absent-residuary hash
          const clearRes = await runEval({ ...baseWill, residuary: { allocations: [] } });
          expect(clearRes.statusCode).toBe(200);
          expect(clearRes.body.canGenerateWill).toBe(false);
          expect(clearRes.body.blockerCode).toBe('ERR_RESIDUARY_ALLOCATION_REQUIRED');
          const willAfterClear = (await willRef.get()).data();
          expect(Object.prototype.hasOwnProperty.call(willAfterClear, 'residuary')).toBe(false);
          const expectedAbsentHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot(baseWill), 'utf8').digest('hex');
          const storedHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot({ ...willAfterClear, willId, userId: uid }), 'utf8').digest('hex');
          expect(clearRes.body.snapshotHash).toBe(storedHash);
          expect(clearRes.body.snapshotHash).toBe(expectedAbsentHash);
          expect((await draftRef.get()).data().residuary).toEqual({ allocations: [] });
        } finally {
          if (prevSigningKey === undefined) delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
          else process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = prevSigningKey;
          const evalsSnap = await willRef.collection('evaluations').get().catch(() => ({ docs: [] }));
          for (const d of evalsSnap.docs) await d.ref.delete().catch(() => {});
          await willRef.delete().catch(() => {});
          await draftRef.delete().catch(() => {});
        }
      },
      25000
    );

    it.runIf(Boolean(process.env.FIRESTORE_EMULATOR_HOST))(
      'trustees set -> clear -> sync -> evaluate deletes wills/{id}.trustees and preserves hash parity against real Firestore Emulator',
      async () => {
        const { initializeFirebaseAdmin } = require('../../api/_lib/firebase.js');
        const evaluateLegalModule = require('../../api/evaluate-legal.js');
        const { createEvaluateLegalHandler } = evaluateLegalModule;
        const { createTrustedServerEvidenceFixture, createTestAuthContext } = await import('../fixtures/testEvidenceFixtures.js');
        const { db: emulatorDb } = initializeFirebaseAdmin();

        const uid = `usr_trustee_emu_${Date.now()}`;
        const willId = `will_trustee_emu_${Date.now()}`;
        window.currentUser = { uid, email: 'trustee-emu@example.com' };

        const draftRef = emulatorDb.collection('users').doc(uid).collection('drafts').doc('latest');
        const willRef = emulatorDb.collection('wills').doc(willId);
        const prevSigningKey = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
        if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
          process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        }

        const runEval = async (payloadWillData) => {
          const evalHandler = createEvaluateLegalHandler({
            db: emulatorDb,
            verifyAuth: async () => ({ uid, email: 'trustee-emu@example.com' })
          });
          let statusCode = 200;
          let body = null;
          const req = {
            method: 'POST',
            headers: {},
            auth: { uid },
            socket: { remoteAddress: '127.0.0.1' },
            body: {
              willId,
              saveBeforeEvaluate: true,
              willData: payloadWillData,
              legalEvaluationContext: createTestAuthContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' })
            }
          };
          const res = {
            setHeader() {},
            status(c) { statusCode = c; return this; },
            json(p) { body = p; return this; },
            end() { return this; }
          };
          await evalHandler(req, res);
          return { statusCode, body };
        };

        try {
          const parentsRoiEvidence = createTrustedServerEvidenceFixture({
            userId: uid,
            willId,
            documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
            documentRef: 'ROI-DOM-TRUSTEE-EMU',
            issuingAuthority: 'Tahsildar Pune',
            issueDate: '2020-01-10',
            verifiedParties: 'Parents Narasimha Rao & Lakshmi Rao',
            claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
            statutoryFactEstablished: true,
            statutoryAttestation: {
              attestationId: `ATT-TRUSTEE-EMU-${Date.now()}`,
              evidenceId: `ev_trustee_emu_${Date.now()}`,
              statutoryFact: 'REST_OF_INDIA_DOMICILE'
            }
          });

          const baseWill = {
            userId: uid,
            willId,
            personal: {
              fullName: 'Venkatesh Rao',
              dob: '1980-05-14',
              dateOfBirth: '1980-05-14',
              willExecutionDate: '2026-01-15',
              willExecutionPlace: 'Pune, Maharashtra',
              soundMind: true,
              gender: 'Male',
              religion: 'Hindu',
              isSpecialMarriageAct: false,
              pob: 'Pune, Maharashtra',
              placeOfBirth: 'Pune, Maharashtra',
              addressLine1: 'Flat 401, Prabhat Road',
              addressCity: 'Pune',
              addressState: 'Maharashtra',
              addressPincode: '411004',
              motherName: 'Lakshmi Rao',
              fatherName: 'Narasimha Rao',
              occupation: 'Engineer',
              maritalStatus: 'MARRIED',
              parentsPortugueseRegime: false,
              parentsRestOfIndiaGoverned: true,
              parentsRestOfIndiaEvidence: parentsRoiEvidence
            },
            assets: [{
              id: 'ast-1',
              type: 'Bank Account / FD',
              desc: 'HDFC Savings',
              ownershipPercentage: 100,
              value: 1500000,
              details: { bankName: 'HDFC Bank', last4: '4321' },
              allocations: [
                { beneficiaryId: 'ben-1', percentage: 60 },
                { beneficiaryId: 'ben-2', percentage: 40 }
              ]
            }],
            beneficiaries: [
              { id: 'ben-1', name: 'Anita Rao', relation: 'Spouse', phone: '9848011122' },
              { id: 'ben-2', name: 'Kiran Rao', relation: 'Minor Son (Under 18)', guardian: 'Anita Rao' }
            ],
            residuary: { allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }] },
            debts: [],
            hasNoEnforceableDebtsDeclared: true,
            lifetimeGifts: [],
            hasNoLifetimeGiftsDeclared: true,
            collations: [],
            hasNoCollationsDeclared: true,
            executor: { name: 'Suresh Rao', relation: 'Brother', address: 'Pune, Maharashtra' },
            witnesses: [
              { name: 'Witness Alpha', address: 'Pune, Maharashtra' },
              { name: 'Witness Beta', address: 'Mumbai, Maharashtra' }
            ]
          };

          // 1. Set trustees -> save draft -> evaluate
          initCloudSync(emulatorDb);
          initUserSync({ uid });
          const filledState = { ...baseWill, trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' } };
          expect(await saveDraftToCloud(serializeDraft(filledState))).toBe(true);
          const evalSet = await runEval(prepareWillDataForEvaluation(filledState));
          expect(evalSet.statusCode).toBe(200);
          expect(evalSet.body.blockerCode).not.toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
          const willAfterSet = (await willRef.get()).data();
          expect(willAfterSet.trustees).toEqual({ primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' });

          // 1b. Clear ONLY alternateName -> evaluate -> doc & snapshot hash must drop alternateName and generate-pdf must succeed
          const onlyPrimaryState = { ...baseWill, trustees: { primaryName: 'Adv. Priya Rao', alternateName: '' } };
          const evalOnlyPrimary = await runEval(prepareWillDataForEvaluation(onlyPrimaryState));
          expect(evalOnlyPrimary.statusCode).toBe(200);
          expect(evalOnlyPrimary.body.blockerCode).not.toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
          const willAfterClearAlt = (await willRef.get()).data();
          expect(willAfterClearAlt.trustees).toEqual({ primaryName: 'Adv. Priya Rao' });
          expect(Object.prototype.hasOwnProperty.call(willAfterClearAlt.trustees, 'alternateName')).toBe(false);
          const expectedOnlyPrimaryHash = crypto
            .createHash('sha256')
            .update(canonicalizeWillSnapshot({ ...baseWill, trustees: { primaryName: 'Adv. Priya Rao' } }), 'utf8')
            .digest('hex');
          expect(evalOnlyPrimary.body.snapshotHash).toBe(expectedOnlyPrimaryHash);

          // Verify real /api/generate-pdf succeeds against the updated persisted doc (no stale snapshot mismatch)
          const { createGeneratePdfHandler } = require('../../api/generate-pdf.js');
          const releaseApprovalValidator = require('../../api/_lib/validation/releaseApprovalValidator.js');
          const { issuePdfIssuanceToken } = require('../../functions/evidenceVerificationEngine.cjs');
          const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
          const approvalId = `rel_trustee_emu_${Date.now()}`;
          const keyId = `gov_key_trustee_emu_${Date.now()}`;
          const rendererSha256 = releaseApprovalValidator.computeRendererSha256();
          const approvalDoc = {
            approvalId,
            approvedByLegal: true,
            approvedByProduct: true,
            keyAlgorithm: 'Ed25519',
            keyId,
            legalSignOff: {
              approved: true,
              approverUid: 'legal_emu',
              approverName: 'Adv. Meera Rao',
              barEnrollmentNumber: 'MH/1234/2012',
              writtenOpinionRef: 'OP-EMU-01',
              writtenOpinionSha256: 'a'.repeat(64),
              approvedAt: '2026-01-01T00:00:00.000Z'
            },
            permittedRegimes: ['HINDU'],
            productSignOff: {
              approved: true,
              approverUid: 'product_emu',
              approverName: 'Rohan Sharma',
              approverRole: 'PRODUCT_OWNER',
              releaseChecklistRef: 'CHK-EMU-01',
              releaseChecklistSha256: 'b'.repeat(64),
              approvedAt: '2026-01-01T00:00:00.000Z'
            },
            rendererModule: 'js/services/pdfEnglish.js',
            rendererSha256,
            scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
            status: 'ACTIVE',
            validFrom: '2025-01-01T00:00:00.000Z',
            validUntil: '2028-12-31T23:59:59.000Z'
          };
          const approvalSig = crypto.sign(
            null,
            Buffer.from(releaseApprovalValidator.deterministicCanonicalJson(releaseApprovalValidator.buildApprovalClaims(approvalDoc)), 'utf8'),
            privateKey
          ).toString('hex');
          const orderId = `SW_ORDER_TRUSTEE_EMU_${Date.now()}`;
          const orderRef = emulatorDb.collection('orders').doc(orderId);
          const approvalRef = emulatorDb.collection('releaseApprovals').doc(approvalId);
          await approvalRef.set({ ...approvalDoc, signature: approvalSig });
          await orderRef.set({
            uid,
            willId,
            status: 'PAID',
            currency: 'INR',
            expectedAmount: 299,
            amount: 299,
            amount_paid: 299,
            cashfreeOrderId: orderId,
            cashfreeCustomerId: uid,
            paidAt: '2026-11-10T06:00:00.000Z',
            verifiedAt: '2026-11-10T06:00:01.000Z'
          });
          const pdfEvalId = evalOnlyPrimary.body.evaluationId;
          const pdfToken = await issuePdfIssuanceToken({
            auth: { uid },
            willId,
            orderId,
            db: emulatorDb,
            snapshotHash: expectedOnlyPrimaryHash,
            jurisdictionStatus: 'GOA_NOT_APPLICABLE',
            canGenerateWill: true,
            evaluationId: pdfEvalId
          });
          // Ensure eval doc carries orderId matching token and is marked canGenerateWill: true with release gate
          await willRef.collection('evaluations').doc(pdfEvalId).set({
            orderId,
            canGenerateWill: true,
            audit: { isExecutionReady: true, blockers: [] }
          }, { merge: true });
          const pdfHandler = createGeneratePdfHandler({
            db: emulatorDb,
            skipRateLimit: true,
            verifyAuth: async () => ({ uid }),
            releaseGovernanceConfig: {
              env: {
                SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
                SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
                SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
                SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8'),
                SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_emu',
                SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
                SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_emu',
                SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
              }
            }
          });
          const pdfChunks = [];
          let pdfStatus = 200;
          let pdfBody = null;
          await pdfHandler({
            method: 'POST',
            headers: {},
            auth: { uid },
            socket: { remoteAddress: '127.0.0.1' },
            body: { orderId, willId, snapshotHash: expectedOnlyPrimaryHash, pdfIssuanceToken: pdfToken, language: 'en' }
          }, {
            setHeader() {},
            status(c) { pdfStatus = c; return this; },
            json(p) { pdfBody = p; return this; },
            end(chunk) { if (chunk) pdfChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return this; }
          });
          expect(pdfStatus, JSON.stringify(pdfBody)).toBe(200);
          const pdfBytes = Buffer.concat(pdfChunks);
          expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
          const { inflateSync } = require('node:zlib');
          const rawPdf = pdfBytes.toString('latin1');
          const extractedChunks = [rawPdf];
          const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
          let sm;
          while ((sm = streamRe.exec(rawPdf)) !== null) {
            try { extractedChunks.push(inflateSync(Buffer.from(sm[1], 'latin1')).toString('latin1')); } catch (_) {}
          }
          const pdfText = extractedChunks.join('\n').replace(/\\([()\\])/g, '$1');
          expect(pdfText).toContain('Adv. Priya Rao');
          expect(pdfText).not.toContain('Karthik Rao');
          await orderRef.delete().catch(() => {});
          await approvalRef.delete().catch(() => {});

          // 1c. Replace alternateName, then clear primaryName only -> doc must keep only new alternateName
          const replacedState = { ...baseWill, trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'Meera Nair' } };
          await runEval(prepareWillDataForEvaluation(replacedState));
          expect((await willRef.get()).data().trustees).toEqual({ primaryName: 'Adv. Priya Rao', alternateName: 'Meera Nair' });

          const onlyAltState = { ...baseWill, trustees: { primaryName: '', alternateName: 'Meera Nair' } };
          await runEval(prepareWillDataForEvaluation(onlyAltState));
          const willAfterClearPrimary = (await willRef.get()).data();
          expect(willAfterClearPrimary.trustees).toEqual({ alternateName: 'Meera Nair' });
          expect(Object.prototype.hasOwnProperty.call(willAfterClearPrimary.trustees, 'primaryName')).toBe(false);

          // 1d. Absent trustees key (e.g. old open tab) MUST preserve stored trustees
          const legacyPayloadNoKey = { ...baseWill };
          delete legacyPayloadNoKey.trustees;
          await runEval(legacyPayloadNoKey);
          expect((await willRef.get()).data().trustees).toEqual({ alternateName: 'Meera Nair' });

          // 2. Clear trustees -> save draft (merge: true) -> verify explicit empty strings persisted
          const clearedState = { ...baseWill, trustees: { primaryName: '', alternateName: '' } };
          expect(await saveDraftToCloud(serializeDraft(clearedState))).toBe(true);
          const draftAfterClear = (await draftRef.get()).data();
          expect(draftAfterClear.trustees).toEqual({ primaryName: '', alternateName: '' });

          // 3. Realtime sync from cleared draft clears local store
          applyRemoteDraftUpdate(draftAfterClear, getState());
          expect(getState().trustees).toEqual({ primaryName: '', alternateName: '' });

          // 4. Evaluate with prepared payload (includes explicit empty trustees key) -> wills/{id}.trustees MUST be deleted
          const preparedCleared = prepareWillDataForEvaluation(clearedState);
          expect(preparedCleared.trustees).toEqual({ primaryName: '', alternateName: '' });
          const evalClear = await runEval(preparedCleared);
          expect(evalClear.statusCode).toBe(200);
          expect(evalClear.body.canGenerateWill).toBe(false);
          expect(evalClear.body.blockerCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
          const willAfterClear = (await willRef.get()).data();
          expect(Object.prototype.hasOwnProperty.call(willAfterClear, 'trustees')).toBe(false);

          const expectedNoTrusteeHash = crypto
            .createHash('sha256')
            .update(canonicalizeWillSnapshot(baseWill), 'utf8')
            .digest('hex');
          expect(evalClear.body.snapshotHash).toBe(expectedNoTrusteeHash);

          // Regression (Bug 2): stale extra subfield residuary.beneficiaries in stored wills/{id}
          // must be deleted when saving new residuary.allocations so snapshotHash matches and generate-pdf returns 200.
          const staleResiduary = {
            allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }],
            beneficiaries: [{ id: 'ben-1', name: 'Anita Rao' }]
          };
          await willRef.set({ residuary: staleResiduary }, { merge: true });
          const updatedResiduaryState = {
            ...baseWill,
            trustees: { primaryName: 'Adv. Priya Rao' },
            residuary: {
              allocations: [
                { beneficiaryId: 'ben-1', percentage: 50 },
                { beneficiaryId: 'ben-2', percentage: 50 }
              ]
            }
          };
          const evalUpdatedRes = await runEval(prepareWillDataForEvaluation(updatedResiduaryState));
          expect(evalUpdatedRes.statusCode).toBe(200);
          const willAfterResUpdate = (await willRef.get()).data();
          expect(Object.prototype.hasOwnProperty.call(willAfterResUpdate.residuary, 'beneficiaries')).toBe(false);
          const storedAfterResHash = crypto
            .createHash('sha256')
            .update(canonicalizeWillSnapshot(willAfterResUpdate), 'utf8')
            .digest('hex');
          expect(evalUpdatedRes.body.snapshotHash).toBe(storedAfterResHash);
          const resEvalId = evalUpdatedRes.body.evaluationId;
          const resPdfToken = await issuePdfIssuanceToken({
            auth: { uid },
            willId,
            orderId,
            db: emulatorDb,
            snapshotHash: evalUpdatedRes.body.snapshotHash,
            jurisdictionStatus: 'GOA_NOT_APPLICABLE',
            canGenerateWill: true,
            evaluationId: resEvalId
          });
          await willRef.collection('evaluations').doc(resEvalId).set({
            orderId,
            canGenerateWill: true,
            audit: { isExecutionReady: true, blockers: [] }
          }, { merge: true });
          await approvalRef.set({ ...approvalDoc, signature: approvalSig });
          await orderRef.set({
            uid,
            willId,
            status: 'PAID',
            currency: 'INR',
            expectedAmount: 299,
            amount: 299,
            amount_paid: 299,
            cashfreeOrderId: orderId,
            cashfreeCustomerId: uid,
            paidAt: '2026-11-10T06:00:00.000Z',
            verifiedAt: '2026-11-10T06:00:01.000Z'
          });
          const resPdfChunks = [];
          let resPdfStatus = 200;
          let resPdfBody = null;
          await pdfHandler({
            method: 'POST',
            headers: {},
            auth: { uid },
            socket: { remoteAddress: '127.0.0.1' },
            body: {
              orderId,
              willId,
              snapshotHash: evalUpdatedRes.body.snapshotHash,
              pdfIssuanceToken: resPdfToken,
              language: 'en'
            }
          }, {
            setHeader() {},
            status(c) { resPdfStatus = c; return this; },
            json(p) { resPdfBody = p; return this; },
            end(chunk) { if (chunk) resPdfChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return this; }
          });
          expect(resPdfStatus, JSON.stringify(resPdfBody)).toBe(200);
          expect(Buffer.concat(resPdfChunks).subarray(0, 5).toString('ascii')).toBe('%PDF-');
          await orderRef.delete().catch(() => {});
          await approvalRef.delete().catch(() => {});
        } finally {
          initUserSync(null);
          initCloudSync(null);
          if (prevSigningKey === undefined) delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
          else process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = prevSigningKey;
          const evalsSnap = await willRef.collection('evaluations').get().catch(() => ({ docs: [] }));
          for (const d of evalsSnap.docs) await d.ref.delete().catch(() => {});
          await willRef.delete().catch(() => {});
          await draftRef.delete().catch(() => {});
        }
      },
      25000
    );

    it.runIf(Boolean(process.env.FIRESTORE_EMULATOR_HOST))(
      'preserves existing nested personal.clauseBEvidence during real Firebase SDK docRef.set(payload, { merge: true }) against Firestore Emulator',
      async () => {
        expect(process.env.FIRESTORE_EMULATOR_HOST).toBeTruthy();
        const { initializeFirebaseAdmin } = require('../../api/_lib/firebase.js');
        const { db: emulatorDb } = initializeFirebaseAdmin();
        expect(emulatorDb).toBeDefined();

        const uid = `usr_wp2_emu_merge_${Date.now()}`;
        window.currentUser = { uid, email: 'merge-emu@example.com' };

        const persistedEvidenceTicket = {
          verificationTicketId: 'tkt_server_99',
          serverSignature: 'b'.repeat(64),
          statutoryFactEstablished: true
        };

        const docRef = emulatorDb.collection('users').doc(uid).collection('drafts').doc('latest');
        try {
          // 1. Create document containing personal.clauseBEvidence
          await docRef.set({
            userId: uid,
            schemaVersion: 7,
            personal: {
              fullName: 'Existing V7 Testator',
              clauseBEvidence: persistedEvidenceTicket
            }
          });

          // 2. Execute cloudSync's actual docRef.set(payload, { merge: true }) updating personal.fullName
          initCloudSync(emulatorDb);
          initUserSync({ uid });
          const clientPayload = serializeDraft({
            userId: uid,
            personal: { fullName: 'Updated Name Only', pob: 'Panaji, Goa' },
            assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 250000, allocations: [] }],
            beneficiaries: [{ id: 'b1', name: 'Heir One', relation: 'Son' }],
            executor: { name: 'Exec One', relation: 'Friend' }
          });
          expect(clientPayload.personal.clauseBEvidence).toBeUndefined();

          const ok = await saveDraftToCloud(clientPayload);
          expect(ok).toBe(true);

          // 3–5. Read back from real Firestore Emulator and verify evidence intact + fullName updated
          const readBack = await docRef.get();
          expect(readBack.exists).toBe(true);
          const persisted = readBack.data();
          expect(persisted.personal.clauseBEvidence).toEqual(persistedEvidenceTicket);
          expect(persisted.personal.fullName).toBe('Updated Name Only');
        } finally {
          initUserSync(null);
          initCloudSync(null);
          await docRef.delete().catch(() => {});
        }
      },
      15000
    );

    it('preserves all 9 previously dropped Goa evidence fields across serializeDraft -> migrateDraft without altering hashes when absent', () => {
      const newlyPreservedKeys = [
        'adoptionEvidence',
        'adoptiveParentsEvidence',
        'citizenshipEvidence',
        'electionEvidence',
        'foundlingEvidence',
        'optOutEvidence',
        'parentsCivilCodeEvidence',
        'permanentResidenceEvidence',
        'postingEvidence'
      ];
      const baseDraft = {
        userId: 'usr_goa_ev_contract',
        personal: {
          fullName: 'Goa Testator',
          addressState: 'Goa',
          pob: 'Panaji, Goa'
        },
        assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI', value: 100000, allocations: [] }],
        beneficiaries: [{ id: 'b1', name: 'Heir', relation: 'Son' }],
        executor: { name: 'Exec', relation: 'Friend' }
      };
      const hashWithout = hashDraft(serializeDraft(baseDraft));
      const withAll9 = structuredClone(baseDraft);
      for (const k of newlyPreservedKeys) {
        withAll9.personal[k] = {
          documentType: 'TEST_DOC',
          referenceId: `REF-${k}`,
          issuingAuthority: 'Sub-Registrar Panaji',
          issueDate: '2024-01-15'
        };
      }
      const roundTripped = migrateDraft(serializeDraft(withAll9));
      for (const k of newlyPreservedKeys) {
        expect(roundTripped.personal[k]).toEqual(withAll9.personal[k]);
      }
      expect(hashDraft(serializeDraft(baseDraft))).toBe(hashWithout);
    });

    it('keeps plain client-saved Goa evidence marked VERIFIED untrusted after serializeDraft -> migrateDraft reload', async () => {
      const { classifyGoaJurisdiction, JURISDICTION_STATUS } = await import('../../js/legal/goaJurisdiction.js');
      const forgedPersonal = {
        fullName: 'Plain Forged Testator',
        addressState: 'Maharashtra',
        pob: 'Panaji, Goa',
        placeOfBirth: 'Panaji, Goa',
        dob: '1958-04-12',
        pre1961PortugueseRegime: true,
        parentsCivilCodeEvidence: {
          status: 'VERIFIED',
          isVerified: true,
          verified: true,
          statutoryFactEstablished: true,
          documentType: 'HISTORICAL_PORTUGUESE_CIVIL_RECORD',
          referenceId: 'FORGED-001',
          issuingAuthority: 'Fake Authority',
          issueDate: '1958-05-01',
          verifiedParties: 'Parents'
        }
      };
      const rawRes = classifyGoaJurisdiction(forgedPersonal);
      const reloaded = migrateDraft(serializeDraft({
        userId: 'usr_untrusted_goa_ev',
        personal: forgedPersonal,
        assets: [],
        beneficiaries: [],
        executor: {}
      }));
      const reloadedRes = classifyGoaJurisdiction(reloaded.personal);
      expect(rawRes.status).not.toBe(JURISDICTION_STATUS.GOA_APPLICABLE);
      expect(reloadedRes.status).not.toBe(JURISDICTION_STATUS.GOA_APPLICABLE);
      expect(reloadedRes.status).toBe(rawRes.status);
    });

    it.runIf(Boolean(process.env.FIRESTORE_EMULATOR_HOST))(
      'Option B + explicit delete (Firestore Emulator): covers absent key preserve, new object full replace, null delete from wills & draft, cloudSync 9-key round-trip, and /api/generate-pdf hash parity',
      async () => {
        const { initializeFirebaseAdmin } = require('../../api/_lib/firebase.js');
        const { db: emulatorDb } = initializeFirebaseAdmin();
        const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
        const { createGeneratePdfHandler } = require('../../api/generate-pdf.js');
        const releaseApprovalValidator = require('../../api/_lib/validation/releaseApprovalValidator.js');
        const { issuePdfIssuanceToken } = require('../../functions/evidenceVerificationEngine.cjs');
        const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
        const crypto = require('node:crypto');

        const uid = `usr_goa_ev_optb_${Date.now()}`;
        const willId = `will-${uid}`;
        const willRef = emulatorDb.collection('wills').doc(willId);
        const draftRef = emulatorDb.collection('users').doc(uid).collection('drafts').doc('latest');
        const orderId = `SW_ORD_GOA_EV_${Date.now()}`;
        const orderRef = emulatorDb.collection('orders').doc(orderId);
        const approvalId = `rel_goa_ev_${Date.now()}`;
        const keyId = `gov_key_goa_ev_${Date.now()}`;
        const approvalRef = emulatorDb.collection('releaseApprovals').doc(approvalId);
        const prevSigningKey = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

        const evalHandler = createEvaluateLegalHandler({
          db: emulatorDb,
          verifyAuth: async () => ({ uid, email: 'goa.optb@example.com' })
        });
        const runEval = async (willData) => {
          let statusCode = 200;
          let body = null;
          await evalHandler({
            method: 'POST',
            headers: {},
            auth: { uid },
            socket: { remoteAddress: '127.0.0.1' },
            body: { willId, saveBeforeEvaluate: true, willData }
          }, {
            setHeader() {},
            status(c) { statusCode = c; return this; },
            json(p) { body = p; return this; },
            end() { return this; }
          });
          return { statusCode, body };
        };

        const basePersonal = {
          fullName: 'Goa OptionB Testator',
          addressState: 'Maharashtra',
          addressCity: 'Pune',
          addressLine1: '10 MG Road',
          addressPincode: '411001',
          phone: '9848011122',
          email: 'goa.optb@example.com',
          dob: '1980-05-14',
          dateOfBirth: '1980-05-14',
          willExecutionDate: '2026-01-15',
          willExecutionPlace: 'Pune, Maharashtra',
          soundMind: true,
          gender: 'Male',
          religion: 'Hindu',
          isSpecialMarriageAct: false,
          govtIdType: 'PAN Card',
          govtIdDigits: '482F',
          pob: 'Pune, Maharashtra',
          placeOfBirth: 'Pune, Maharashtra',
          fatherName: 'Raghav Rao',
          motherName: 'Lakshmi Rao',
          fatherPob: 'Pune, Maharashtra',
          motherPob: 'Pune, Maharashtra',
          occupation: 'Engineer',
          maritalStatus: 'MARRIED',
          parentsPortugueseRegime: false,
          parentsRestOfIndiaGoverned: true
        };
        const baseWill = {
          personal: basePersonal,
          assets: [{
            id: 'ast-1',
            type: 'Bank Account / FD',
            desc: 'HDFC Savings',
            ownershipPercentage: 100,
            value: 1500000,
            details: { bankName: 'HDFC Bank', last4: '4321' },
            allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
          }],
          beneficiaries: [{ id: 'ben-1', name: 'Anita Rao', relation: 'Spouse', phone: '9848011122' }],
          residuary: { allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }] },
          debts: [],
          hasNoEnforceableDebtsDeclared: true,
          lifetimeGifts: [],
          hasNoLifetimeGiftsDeclared: true,
          collations: [],
          hasNoCollationsDeclared: true,
          executor: { name: 'Suresh Rao', relation: 'Brother', address: 'Pune, Maharashtra' },
          witnesses: [
            { name: 'Witness Alpha', address: 'Pune, Maharashtra' },
            { name: 'Witness Beta', address: 'Mumbai, Maharashtra' }
          ]
        };
        const initialEvidence = {
          documentType: 'PORTUGUESE_BIRTH_REGISTRATION_ASSENTO',
          referenceId: 'ASSENTO-OPTB-01',
          issuingAuthority: 'Conservatoria do Registo Civil',
          issueDate: '1980-06-01',
          verificationTicketId: 'old_tkt_123',
          serverSignature: 'c'.repeat(64)
        };
        const replacementEvidence = {
          documentType: 'PORTUGUESE_BIRTH_REGISTRATION_ASSENTO',
          referenceId: 'ASSENTO-OPTB-02',
          issuingAuthority: 'Conservatoria do Registo Civil',
          issueDate: '1981-01-01'
        };
        const nineKeys = [
          'adoptionEvidence', 'adoptiveParentsEvidence', 'citizenshipEvidence',
          'electionEvidence', 'foundlingEvidence', 'optOutEvidence',
          'parentsCivilCodeEvidence', 'permanentResidenceEvidence', 'postingEvidence'
        ];

        try {
          initCloudSync(emulatorDb);
          initUserSync({ uid });

          // 0. cloudSync round-trip for all 9 newly preserved Goa evidence keys
          const allNinePersonal = { ...basePersonal };
          for (const k of nineKeys) {
            allNinePersonal[k] = { documentType: 'DOC', referenceId: `REF-${k}` };
          }
          expect(await saveDraftToCloud(serializeDraft({ ...baseWill, userId: uid, personal: allNinePersonal }))).toBe(true);
          const draftReadBack = migrateDraft((await draftRef.get()).data());
          for (const k of nineKeys) {
            expect(draftReadBack.personal[k]).toEqual(allNinePersonal[k]);
          }

          // Seed initial stored will with extra subfields (old verificationTicketId, serverSignature)
          const { createTrustedServerEvidenceFixture } = await import('../fixtures/testEvidenceFixtures.js');
          const parentsRoiEv = createTrustedServerEvidenceFixture({
            userId: uid,
            willId,
            documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
            documentRef: `DOM-OPTB-${Date.now()}`,
            issuingAuthority: 'Tahsildar Pune',
            issueDate: '2020-01-10',
            verifiedParties: 'Parents Raghav Rao & Lakshmi Rao',
            claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
            statutoryFactEstablished: true,
            statutoryAttestation: {
              attestationId: `ATT-OPTB-${Date.now()}`,
              evidenceId: `ev_optb_${Date.now()}`,
              statutoryFact: 'REST_OF_INDIA_DOMICILE'
            }
          });
          const withEv = {
            ...baseWill,
            userId: uid,
            willId,
            personal: {
              ...basePersonal,
              parentsRestOfIndiaEvidence: parentsRoiEv,
              parentsCivilCodeEvidence: initialEvidence
            }
          };
          await willRef.set(withEv);
          expect((await willRef.get()).data().personal.parentsCivilCodeEvidence).toEqual(initialEvidence);

          // Case 1a: Stored fake verificationTicketId/serverSignature kept when key absent MUST fail closed (never trusted!)
          const evalAbsentForged = await runEval(baseWill);
          expect(evalAbsentForged.statusCode).toBe(403);
          expect(evalAbsentForged.body?.blockerCode).toBe('ERR_MALFORMED_TICKET');

          // Case 1b: Seed stored plain evidence (no forged ticket) with an extra legacy subfield
          const storedPlainWithExtra = {
            documentType: 'PORTUGUESE_BIRTH_REGISTRATION_ASSENTO',
            referenceId: 'ASSENTO-OPTB-01',
            issuingAuthority: 'Conservatoria do Registo Civil',
            issueDate: '1980-06-01',
            legacyExtraNote: 'stale_subfield'
          };
          await willRef.set({
            ...withEv,
            personal: { ...withEv.personal, parentsCivilCodeEvidence: storedPlainWithExtra }
          });

          // Case 1b: Key ABSENT -> preserved in stored wills/{id} AND included in updatedRecord.personal hash
          const evalAbsent = await runEval(baseWill);
          expect(evalAbsent.statusCode, JSON.stringify(evalAbsent.body)).toBe(200);
          const storedAbsent = (await willRef.get()).data();
          expect(storedAbsent.personal.parentsCivilCodeEvidence).toEqual(storedPlainWithExtra);
          const hashAbsent = crypto.createHash('sha256').update(canonicalizeWillSnapshot(storedAbsent), 'utf8').digest('hex');
          expect(evalAbsent.body.snapshotHash).toBe(hashAbsent);
          // Kept stored evidence must NOT make it GOA_APPLICABLE
          expect(evalAbsent.body.jurisdictionStatus).not.toBe('GOA_APPLICABLE');

          // Case 3: Key sent with NEW OBJECT -> full replacement (old legacyExtraNote deleted!)
          const evalReplace = await runEval({
            ...baseWill,
            personal: { ...basePersonal, parentsCivilCodeEvidence: replacementEvidence }
          });
          expect(evalReplace.statusCode, JSON.stringify(evalReplace.body)).toBe(200);
          const storedReplaced = (await willRef.get()).data();
          expect(storedReplaced.personal.parentsCivilCodeEvidence).toEqual(replacementEvidence);
          expect(Object.prototype.hasOwnProperty.call(storedReplaced.personal.parentsCivilCodeEvidence, 'legacyExtraNote')).toBe(false);
          const hashReplaced = crypto.createHash('sha256').update(canonicalizeWillSnapshot(storedReplaced), 'utf8').digest('hex');
          expect(evalReplace.body.snapshotHash).toBe(hashReplaced);

          // Case 4: a NESTED key and an ordinary personal field are removed -> neither may stay stored
          const withNested = { ...replacementEvidence, meta: { keep: 'yes', drop: 'old' } };
          const evalNestedSeed = await runEval({
            ...baseWill,
            personal: { ...basePersonal, parentsCivilCodeEvidence: withNested }
          });
          expect(evalNestedSeed.statusCode, JSON.stringify(evalNestedSeed.body)).toBe(200);
          const { occupation: _removed, ...personalWithoutOccupation } = basePersonal;
          const evalNested = await runEval({
            ...baseWill,
            personal: {
              ...personalWithoutOccupation,
              parentsCivilCodeEvidence: { ...replacementEvidence, meta: { keep: 'yes' } }
            }
          });
          expect(evalNested.statusCode, JSON.stringify(evalNested.body)).toBe(200);
          const storedNested = (await willRef.get()).data();
          expect(storedNested.personal.parentsCivilCodeEvidence.meta).toEqual({ keep: 'yes' });
          expect(storedNested.personal).not.toHaveProperty('occupation');
          expect((await draftRef.get()).data().personal).not.toHaveProperty('occupation');
          const hashNested = crypto.createHash('sha256').update(canonicalizeWillSnapshot(storedNested), 'utf8').digest('hex');
          expect(evalNested.body.snapshotHash).toBe(hashNested);

          // Case 2: Key sent as explicit NULL -> survives serializer & deletes from BOTH wills/{id} and drafts/latest
          const serializedNull = serializeDraft({
            ...baseWill,
            userId: uid,
            personal: { ...basePersonal, parentsCivilCodeEvidence: null }
          });
          expect(serializedNull.personal.parentsCivilCodeEvidence).toBeNull();
          const evalNull = await runEval(prepareWillDataForEvaluation({
            ...baseWill,
            personal: { ...basePersonal, parentsCivilCodeEvidence: null }
          }));
          expect(evalNull.statusCode, JSON.stringify(evalNull.body)).toBe(200);
          const storedNullWill = (await willRef.get()).data();
          const storedNullDraft = (await draftRef.get()).data();
          expect(Object.prototype.hasOwnProperty.call(storedNullWill.personal, 'parentsCivilCodeEvidence')).toBe(false);
          expect(Object.prototype.hasOwnProperty.call(storedNullDraft.personal, 'parentsCivilCodeEvidence')).toBe(false);
          const hashNull = crypto.createHash('sha256').update(canonicalizeWillSnapshot(storedNullWill), 'utf8').digest('hex');
          expect(evalNull.body.snapshotHash).toBe(hashNull);

          // End-to-end /api/generate-pdf check against stored doc after explicit null delete
          const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
          const rendererSha256 = releaseApprovalValidator.computeRendererSha256();
          const approvalDoc = {
            approvalId,
            approvedByLegal: true,
            approvedByProduct: true,
            keyAlgorithm: 'Ed25519',
            keyId,
            legalSignOff: {
              approved: true, approverUid: 'legal_emu', approverName: 'Adv. Meera Rao',
              barEnrollmentNumber: 'MH/1234/2012', writtenOpinionRef: 'OP-GOA-EV',
              writtenOpinionSha256: 'a'.repeat(64), approvedAt: '2026-01-01T00:00:00.000Z'
            },
            permittedRegimes: ['HINDU'],
            productSignOff: {
              approved: true, approverUid: 'product_emu', approverName: 'Rohan Sharma',
              approverRole: 'PRODUCT_OWNER', releaseChecklistRef: 'CHK-GOA-EV',
              releaseChecklistSha256: 'b'.repeat(64), approvedAt: '2026-01-01T00:00:00.000Z'
            },
            rendererModule: 'js/services/pdfEnglish.js',
            rendererSha256,
            scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
            status: 'ACTIVE',
            validFrom: '2025-01-01T00:00:00.000Z',
            validUntil: '2028-12-31T23:59:59.000Z'
          };
          const approvalSig = crypto.sign(
            null,
            Buffer.from(releaseApprovalValidator.deterministicCanonicalJson(releaseApprovalValidator.buildApprovalClaims(approvalDoc)), 'utf8'),
            privateKey
          ).toString('hex');
          await approvalRef.set({ ...approvalDoc, signature: approvalSig });
          await orderRef.set({
            uid, willId, status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
            cashfreeOrderId: orderId, cashfreeCustomerId: uid,
            paidAt: '2026-11-10T06:00:00.000Z', verifiedAt: '2026-11-10T06:00:01.000Z'
          });
          const pdfEvalId = evalNull.body.evaluationId;
          const pdfToken = await issuePdfIssuanceToken({
            auth: { uid }, willId, orderId, db: emulatorDb,
            snapshotHash: evalNull.body.snapshotHash,
            jurisdictionStatus: 'GOA_NOT_APPLICABLE',
            canGenerateWill: true, evaluationId: pdfEvalId
          });
          await willRef.collection('evaluations').doc(pdfEvalId).set({
            orderId, canGenerateWill: true, audit: { isExecutionReady: true, blockers: [] }
          }, { merge: true });
          const pdfHandler = createGeneratePdfHandler({
            db: emulatorDb, skipRateLimit: true, verifyAuth: async () => ({ uid }),
            releaseGovernanceConfig: {
              env: {
                SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
                SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
                SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
                SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8'),
                SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_emu',
                SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
                SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_emu',
                SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
              }
            }
          });
          const pdfChunks = [];
          let pdfStatus = 200;
          let pdfBody = null;
          await pdfHandler({
            method: 'POST', headers: {}, auth: { uid }, socket: { remoteAddress: '127.0.0.1' },
            body: { orderId, willId, snapshotHash: evalNull.body.snapshotHash, pdfIssuanceToken: pdfToken, language: 'en' }
          }, {
            setHeader() {},
            status(c) { pdfStatus = c; return this; },
            json(p) { pdfBody = p; return this; },
            end(chunk) { if (chunk) pdfChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); return this; }
          });
          expect(pdfStatus, JSON.stringify(pdfBody)).toBe(200);
          expect(Buffer.concat(pdfChunks).subarray(0, 5).toString('ascii')).toBe('%PDF-');
        } finally {
          initUserSync(null);
          initCloudSync(null);
          if (prevSigningKey === undefined) delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
          else process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = prevSigningKey;
          const evalsSnap = await willRef.collection('evaluations').get().catch(() => ({ docs: [] }));
          for (const d of evalsSnap.docs) await d.ref.delete().catch(() => {});
          await orderRef.delete().catch(() => {});
          await approvalRef.delete().catch(() => {});
          await willRef.delete().catch(() => {});
          await draftRef.delete().catch(() => {});
        }
      },
      30000
    );
  });
});
