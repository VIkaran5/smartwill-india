import { describe, expect, it, beforeEach } from 'vitest';
import { jsPDF } from 'jspdf';
import { renderFieldsHTML, renderAssets } from '../../js/render/assets.js';
import { serializeDraft, migrateDraft } from '../../js/services/draftSerializer.js';
import { applyRemoteDraftUpdate } from '../../js/services/cloudSync.js';
import { verifyPropertyTitle } from '../../js/legal/titleVerification.js';
import { getState, resetState, updateState } from '../../js/state/store.js';
import { saveDraft, loadDraft } from '../../js/state/storage.js';
import * as pdfGoaModule from '../../js/services/pdfGoaSection333.js';
import { generateGoaSection333PDF } from '../../js/services/pdfGoaSection333.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';
import { validateExecutionReadiness } from '../../api/_lib/validation/executionReadinessValidator.js';

function installLocalStorage() {
  if (typeof globalThis.localStorage !== 'undefined' && typeof globalThis.localStorage.clear === 'function') {
    globalThis.localStorage.clear();
    return;
  }
  const values = new Map();
  const mockStorage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
    clear: () => values.clear()
  };
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      configurable: true,
      writable: true
    });
  } catch {
    globalThis.localStorage = mockStorage;
  }
}

describe('WP4.3 immovable title capture, event interaction, and draft persistence', () => {
  beforeEach(() => {
    installLocalStorage();
    resetState();
    document.body.innerHTML = '<div id="assetsContainer"></div>';
  });

  it('renders all execution-readiness title fields for Property / Land', () => {
    const html = renderFieldsHTML({
      id: 7,
      type: 'Property / Land',
      details: {
        surveyNo: '42/A',
        titleDocType: 'REGISTERED_SALE_DEED',
        registrationNumber: '1234/2018',
        subRegistrarOffice: 'Margao',
        registrationDate: '2018-03-14'
      }
    }, 'en');

    for (const field of ['surveyNo', 'titleDocType', 'registrationNumber', 'subRegistrarOffice', 'registrationDate']) {
      expect(html).toContain(`data-field="${field}"`);
    }
    expect(html).toContain('type="date"');
    expect(html).toContain('value="2018-03-14"');
    expect(html).toContain('value="REGISTERED_SALE_DEED"');
  });

  it('does not render immovable title-document inputs for movable assets', () => {
    const html = renderFieldsHTML({ id: 8, type: 'Gold / Jewelry', details: { weight: '20g' } }, 'en');
    expect(html).not.toContain('data-field="titleDocType"');
    expect(html).not.toContain('data-field="registrationNumber"');
    expect(html).not.toContain('data-field="subRegistrarOffice"');
    expect(html).not.toContain('data-field="registrationDate"');
  });

  it('updates store state on title-field DOM input and change events', () => {
    updateState({
      assets: [{
        id: 77,
        type: 'Property / Land',
        details: {},
        desc: ''
      }]
    });
    renderAssets();

    // 1. Change titleDocType dropdown
    const select = document.querySelector('.asset-subfield[data-field="titleDocType"]');
    expect(select).not.toBeNull();
    select.value = 'REGISTERED_SALE_DEED';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(getState().assets[0].details.titleDocType).toBe('REGISTERED_SALE_DEED');

    // 2. Input registrationNumber
    const regInput = document.querySelector('.asset-subfield[data-field="registrationNumber"]');
    expect(regInput).not.toBeNull();
    regInput.value = 'SAL-5555/2019';
    regInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].details.registrationNumber).toBe('SAL-5555/2019');

    // 3. Input subRegistrarOffice
    const sroInput = document.querySelector('.asset-subfield[data-field="subRegistrarOffice"]');
    expect(sroInput).not.toBeNull();
    sroInput.value = 'SRO Margao';
    sroInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].details.subRegistrarOffice).toBe('SRO Margao');

    // 4. Input registrationDate
    const dateInput = document.querySelector('.asset-subfield[data-field="registrationDate"]');
    expect(dateInput).not.toBeNull();
    dateInput.value = '2019-11-20';
    dateInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].details.registrationDate).toBe('2019-11-20');

    // 5. Input surveyNo
    const surveyInput = document.querySelector('.asset-subfield[data-field="surveyNo"]');
    expect(surveyInput).not.toBeNull();
    surveyInput.value = '101/A';
    surveyInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].details.surveyNo).toBe('101/A');

    // 6. Ownership percentage input
    const ownInput = document.querySelector('.asset-ownership-field');
    expect(ownInput).not.toBeNull();
    ownInput.value = '50';
    ownInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(getState().assets[0].ownershipPercentage).toBe(50);

    // 7. Clear ownership percentage deletes the key
    ownInput.value = '';
    ownInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(Object.prototype.hasOwnProperty.call(getState().assets[0], 'ownershipPercentage')).toBe(false);
  });

  it('round-trips declared ownership and all property title particulars through draft serialization', () => {
    const serialized = serializeDraft({
      assets: [{
        id: 9,
        type: 'Property / Land',
        value: 5000000,
        ownershipPercentage: 50,
        details: {
          surveyNo: '42/A',
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: '1234/2018',
          subRegistrarOffice: 'Margao',
          registrationDate: '2018-03-14'
        }
      }],
      beneficiaries: [],
      personal: {},
      executor: {}
    });

    expect(serialized.assets[0].ownershipPercentage).toBe(50);
    expect(serialized.assets[0].details).toMatchObject({
      surveyNo: '42/A',
      titleDocType: 'REGISTERED_SALE_DEED',
      registrationNumber: '1234/2018',
      subRegistrarOffice: 'Margao',
      registrationDate: '2018-03-14'
    });
  });

  it('completes full save and reload round trip preserving all title particulars and declared ownership', async () => {
    const testState = {
      assets: [{
        id: 99,
        type: 'Property / Land',
        value: 4500000,
        ownershipPercentage: 62.5,
        details: {
          surveyNo: '42/A',
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1234/2018',
          subRegistrarOffice: 'Margao',
          registrationDate: '2018-03-14'
        }
      }],
      beneficiaries: [],
      personal: {},
      executor: {}
    };

    await saveDraft(testState);
    const loaded = await loadDraft();
    expect(loaded).not.toBeNull();
    const migrated = migrateDraft(loaded);
    expect(migrated.assets[0].ownershipPercentage).toBe(62.5);
    expect(migrated.assets[0].details).toMatchObject({
      surveyNo: '42/A',
      titleDocType: 'REGISTERED_SALE_DEED',
      registrationNumber: 'SAL-1234/2018',
      subRegistrarOffice: 'Margao',
      registrationDate: '2018-03-14'
    });
  });

  it('keeps legacy property drafts readable without inventing title values', () => {
    const serialized = serializeDraft({
      assets: [{ id: 10, type: 'Property / Land', value: 1000000, details: { surveyNo: 'old-1' } }],
      beneficiaries: [],
      personal: {},
      executor: {}
    });
    expect(serialized.assets[0].ownershipPercentage).toBeUndefined();
    expect(serialized.assets[0].details).toEqual({ surveyNo: 'old-1' });
  });

  it('preserves Goa inheritance, partition, boundary details, and schema title keys without losing unpartitioned fail-closed blockers', () => {
    const unpartitionedAsset = {
      id: 15,
      type: 'Property / Land',
      desc: 'Plot 77 at Margao',
      value: 6000000,
      ownershipPercentage: 100,
      isInherited: true,
      isPartitioned: false,
      hasRegisteredPartitionDeed: false,
      hasPartitionDeed: false,
      isAllottedToTestator: false,
      hasIncommunicabilityClause: true,
      titleDocType: 'REGISTERED_SALE_DEED',
      registrationNumber: 'SALE-77/2014',
      subRegistrarOffice: 'Margao',
      registrationDate: '2014-06-12',
      surveyNo: '77/1',
      details: {
        propType: 'Plot / Open Land',
        boundaries: 'East: Nullah; West: Main Road',
        isInherited: true,
        hasPartitionDeed: false,
        isAllottedToTestator: false,
        partitionDetails: { proceedingNo: 'INV-2014-12' },
        titleDocType: 'REGISTERED_SALE_DEED',
        registrationNumber: 'SALE-77/2014',
        subRegistrarOffice: 'Margao',
        registrationDate: '2014-06-12',
        surveyNo: '77/1'
      },
      allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
    };

    const serialized = serializeDraft({
      assets: [unpartitionedAsset],
      beneficiaries: [{ id: 'b1', name: 'Beneficiary 1', relation: 'Son' }],
      executor: { name: 'Exec One', relation: 'Friend' },
      hasNoCollationsDeclared: true,
      collations: [],
      hasNoLifetimeGiftsDeclared: true,
      lifetimeGifts: []
    });

    expect(serialized.assets[0].isInherited).toBe(true);
    expect(serialized.assets[0].isPartitioned).toBe(false);
    expect(serialized.assets[0].hasIncommunicabilityClause).toBe(true);
    expect(serialized.assets[0].titleDocType).toBe('REGISTERED_SALE_DEED');
    expect(serialized.assets[0].details.boundaries).toBe('East: Nullah; West: Main Road');
    expect(serialized.assets[0].details.isInherited).toBe(true);
    expect(serialized.assets[0].details.hasPartitionDeed).toBe(false);
    expect(serialized.assets[0].details.partitionDetails).toEqual({ proceedingNo: 'INV-2014-12' });

    const rehydrated = applyRemoteDraftUpdate(serialized, { currentStep: 2 });
    expect(rehydrated.assets[0].isInherited).toBe(true);
    expect(rehydrated.assets[0].isPartitioned).toBe(false);
    expect(rehydrated.assets[0].hasIncommunicabilityClause).toBe(true);
    expect(rehydrated.assets[0].details.boundaries).toBe('East: Nullah; West: Main Road');

    const titleAfterReload = verifyPropertyTitle(rehydrated.assets[0], { isGoa: true });
    expect(titleAfterReload.isPartitioned).toBe(false);
    expect(titleAfterReload.canBequestSpecificAsset).toBe(false);
    expect(titleAfterReload.statusText).toBe('UNPARTITIONED INHERITANCE: SPECIFIC BEQUEST PROHIBITED');

    // Existing Goa execution readiness validator also remains fail-closed on unverified titles
    const readinessMissingTitle = validateExecutionReadiness({
      ...rehydrated,
      assets: [{
        ...rehydrated.assets[0],
        registrationNumber: '',
        details: { ...rehydrated.assets[0].details, registrationNumber: '' }
      }]
    }, {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: 'DET-AUTH-TITLE-TEST-03',
        regime: 'SEPARATION_OF_ASSETS',
        verifiedAt: '2026-11-19T10:00:00.000Z',
        evidenceRefs: [{ evidenceId: 'EV-1', verificationId: 'VER-1' }]
      },
      itemizedAssets: [{ id: 15, legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', testatorPercentage: 100, testatorValue: 6000000 }]
    });
    expect(readinessMissingTitle.isValid).toBe(false);
    expect(readinessMissingTitle.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
  });

  describe('Title Verification Boundary Safeguards (Interim Safe Architecture)', () => {
    async function renderGoaPdfText(asset) {
      const captured = [];
      class SpyingJsPDF extends jsPDF {
        constructor(...args) {
          super(...args);
          const origText = this.text.bind(this);
          this.text = function (str, ...rest) {
            if (typeof str === 'string') captured.push(str);
            else if (Array.isArray(str)) captured.push(...str);
            return origText(str, ...rest);
          };
        }
      }
      const oldJspdf = globalThis.window ? globalThis.window.jspdf : undefined;
      if (!globalThis.window) globalThis.window = {};
      globalThis.window.jspdf = { jsPDF: SpyingJsPDF };
      const testUid = 'usr-audit';
      const willId = 'will-wp43-title-audit';
      const snapshotHash = 'a'.repeat(64);
      const authContext = createTestAuthContext({
        userId: testUid,
        willId,
        purpose: 'LEGAL_EVALUATION'
      });
      authContext.claims.snapshotHash = snapshotHash;

      const clauseBEvidence = createTrustedServerEvidenceFixture({
        userId: testUid,
        willId,
        documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
        documentRef: 'ASSENTO-SAL-1964/12',
        issuingAuthority: 'Civil Registrar Office of Salcete',
        issueDate: '1964-05-15',
        verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
        claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
        statutoryFactEstablished: true,
        statutoryAttestation: {
          attestationId: 'ATT-WP43-01',
          evidenceId: 'ev-wp43-01',
          statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
        }
      });

      try {
        const will = {
          willId,
          snapshotHash,
          authenticatedServerContext: authContext,
          audit: { isExecutionReady: true, blockers: [] },
          executor: { name: 'Advocate Francis Xavier Pereira', relation: 'Family Advocate' },
          personal: {
            fullName: "Dr. Joseph Patrick D'Souza-Fernandes",
            fatherName: "Antonio Fernandes",
            motherName: "Maria D'Souza",
            occupation: "Medical Doctor (Retired)",
            maritalStatus: "Married",
            gender: "Male",
            age: 62,
            dob: "1964-05-15",
            pob: "Margao, Goa",
            fatherPob: "Margao, Goa",
            motherPob: "Margao, Goa",
            parentsPortugueseRegime: true,
            clauseBEvidence,
            addressLine1: "House No. 45/A, Borda",
            addressCity: "Margao",
            addressState: "Goa",
            pincode: "403601",
            authenticatedServerContext: authContext
          },
          assets: [asset],
          beneficiaries: [{ id: 'b1', name: 'Beneficiary 1', relation: 'Son' }],
          familyStructure: { hasSurvivingSpouse: true, children: [] },
          authoritativeCalculation: {
            status: 'COMPLIANT',
            mathematicalStatus: 'COMPLIANT',
            matrimonialDetermination: {
              authority: 'SERVER_AUTHORITATIVE',
              status: 'VERIFIED',
              determinationId: 'DET-AUTH-TITLE-TEST-01',
              regime: 'SEPARATION_OF_ASSETS',
              verifiedAt: '2026-11-19T10:00:00.000Z',
              evidenceRefs: [{ evidenceId: 'EV-1', verificationId: 'VER-1' }]
            },
            legalClass: 'COMMUNITY_REGULAR',
            disposablePercentage: 50,
            legitimeDescription: '50% legitime share',
            statutoryLegitimeValue: 3000000,
            statutoryDisposableQuota: 3000000,
            section89ComputationBase: 6000000,
            itemizedAssets: [
              {
                id: asset.id,
                legalClass: 'COMMUNITY_ASSET',
                testatorPercentage: 50,
                testatorValue: (Number(asset.value) || 0) * 0.5
              }
            ]
          }
        };
        await generateGoaSection333PDF(will);
        return captured.join(' ').replace(/\s+/g, ' ');
      } finally {
        if (oldJspdf) {
          globalThis.window.jspdf = oldJspdf;
        } else {
          delete globalThis.window.jspdf;
        }
      }
    }

    it('hasTrustedServerTitleVerification is completely eliminated from pdfGoaSection333 exports', () => {
      expect(pdfGoaModule.hasTrustedServerTitleVerification).toBeUndefined();
    });

    it('user-entered registration particulars produce DECLARED — NOT INDEPENDENTLY VERIFIED and never affirmative VERIFIED', async () => {
      const userAsset = {
        id: 1,
        type: 'Property / Land',
        desc: 'Plot at Margao',
        value: 5000000,
        titleDocType: 'REGISTERED_SALE_DEED',
        registrationNumber: 'SAL-1234/2015',
        subRegistrarOffice: 'Margao',
        registrationDate: '2015-06-20',
        surveyNo: '12/34-A',
        details: {
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1234/2015',
          subRegistrarOffice: 'Margao',
          registrationDate: '2015-06-20',
          surveyNo: '12/34-A'
        },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      };
      const text = await renderGoaPdfText(userAsset);
      expect(text).toContain('Root Title Verification: DECLARED — NOT INDEPENDENTLY VERIFIED');
      expect(text).not.toContain('VERIFIED (Root deed confirmed)');
    });

    it('client-supplied isDocumentVerified: true cannot produce affirmative VERIFIED', async () => {
      const spoofedAsset = {
        id: 2,
        type: 'Property / Land',
        desc: 'Plot at Margao',
        value: 5000000,
        titleDocType: 'REGISTERED_SALE_DEED',
        isDocumentVerified: true,
        details: {
          isDocumentVerified: true,
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1234/2015',
          subRegistrarOffice: 'Margao',
          registrationDate: '2015-06-20',
          surveyNo: '12/34-A'
        },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      };
      const text = await renderGoaPdfText(spoofedAsset);
      expect(text).toContain('Root Title Verification: DECLARED — NOT INDEPENDENTLY VERIFIED');
      expect(text).not.toContain('VERIFIED (Root deed confirmed)');
    });

    it('client-supplied spoofed titleVerificationRecord (ticket, attestation, advocate) CANNOT produce affirmative VERIFIED', async () => {
      const forgedRecordAsset = {
        id: 3,
        type: 'Property / Land',
        desc: 'Plot at Margao',
        value: 5000000,
        titleDocType: 'REGISTERED_SALE_DEED',
        titleVerificationRecord: createTrustedServerEvidenceFixture({
          documentType: 'REGISTERED_SALE_DEED',
          statutoryFactEstablished: true,
          reviewerRole: 'ADVOCATE'
        }),
        details: {
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1234/2015',
          subRegistrarOffice: 'Margao',
          registrationDate: '2015-06-20',
          surveyNo: '12/34-A'
        },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      };
      const text = await renderGoaPdfText(forgedRecordAsset);
      expect(text).toContain('Root Title Verification: DECLARED — NOT INDEPENDENTLY VERIFIED');
      expect(text).not.toContain('VERIFIED (Root deed confirmed)');
    });

    it('missing mandatory title particulars produce unverified warning in PDF and fail execution readiness', async () => {
      const incompleteAsset = {
        id: 4,
        type: 'Property / Land',
        desc: 'Plot at Margao',
        value: 5000000,
        ownershipPercentage: 100,
        details: {
          titleDocType: 'REGISTERED_SALE_DEED'
          // Missing registrationNumber, subRegistrarOffice, registrationDate, surveyNo
        },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      };
      const text = await renderGoaPdfText(incompleteAsset);
      expect(text).toContain('Root Title Verification: [UNVERIFIED: Root deed unverified under Goa Act 23 of 2016 —');
      expect(text).not.toContain('VERIFIED (Root deed confirmed)');
      expect(text).not.toContain('DECLARED — NOT INDEPENDENTLY VERIFIED');

      const readinessResult = validateExecutionReadiness({
        willId: 'will-wp43-readiness',
        hasNoCollationsDeclared: true,
        collations: [],
        hasNoLifetimeGiftsDeclared: true,
        lifetimeGifts: [],
        assets: [incompleteAsset],
        beneficiaries: [{ id: 'b1', name: 'Beneficiary 1' }],
        executor: { name: 'Advocate Francis Xavier Pereira' }
      }, {
        status: 'COMPLIANT',
        mathematicalStatus: 'COMPLIANT',
        matrimonialDetermination: {
          authority: 'SERVER_AUTHORITATIVE',
          status: 'VERIFIED',
          determinationId: 'DET-AUTH-TITLE-TEST-02',
          regime: 'SEPARATION_OF_ASSETS',
          verifiedAt: '2026-11-19T10:00:00.000Z',
          evidenceRefs: [{ evidenceId: 'EV-1', verificationId: 'VER-1' }]
        },
        itemizedAssets: [{ id: 4, legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', testatorPercentage: 100, testatorValue: 5000000 }]
      });

      expect(readinessResult.isValid).toBe(false);
      expect(readinessResult.subCode).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');
    });
  });
});
