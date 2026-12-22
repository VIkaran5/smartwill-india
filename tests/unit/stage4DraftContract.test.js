import { describe, expect, it, beforeEach } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  serializeDraft,
  hashDraft,
  migrateDraft
} from '../../js/services/draftSerializer.js';
import { getState, resetState, updateState, initStore, recordConsent } from '../../js/state/store.js';
import { saveDraft, loadDraft } from '../../js/state/storage.js';
import { initCloudSync, initUserSync, saveDraftToCloud, applyRemoteDraftUpdate } from '../../js/services/cloudSync.js';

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
  });
});
