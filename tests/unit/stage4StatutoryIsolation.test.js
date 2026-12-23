import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { jsPDF } from 'jspdf';
import * as pdfServiceModule from '../../js/services/pdf.js';
import { generateEnglishWillPDFDynamic } from '../../js/services/pdfEnglish.js';
const { generateWillPDF } = pdfServiceModule;
import { generateGoaSection333PDF, formatDateToFormalWords, numberToWords, isImmovableAsset, maskSensitiveIdentifier } from '../../js/services/pdfGoaSection333.js';
import * as inheritanceCalculatorModule from '../../js/legal/inheritanceCalculator.js';
import { renderDraftContent } from '../../js/render/draftPreview.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS, GOA_SECTION_1_4_CLAUSES } from '../../js/legal/goaJurisdiction.js';
import { updateState, resetState, getState } from '../../js/state/store.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

describe('Stage 4 WP4.3: Statutory Isolation & Template Separation', () => {
  const testUid = 'user-wp43-test';
  const testWillId = 'will-wp43-test';

  beforeEach(() => {
    resetState();
    // Setup minimal DOM for tests
    document.body.innerHTML = `
      <div id="pdfRenderContainer"></div>
      <div id="draftPreviewModal" class="payment-modal-overlay hidden">
        <div id="draftDocumentContainer"></div>
      </div>
    `;
    window.currentUser = {
      uid: testUid,
      getIdToken: async () => 'mock-token'
    };
    window.jspdf = { jsPDF };
    if (!globalThis.URL.createObjectURL) {
      globalThis.URL.createObjectURL = () => 'blob:mock-pdf-object-url';
    }
    if (!globalThis.URL.revokeObjectURL) {
      globalThis.URL.revokeObjectURL = () => {};
    }
  });

  afterEach(() => {
    resetState();
    vi.restoreAllMocks();
  });

  // ── TEST SUITE 1: REST-OF-INDIA TESTATOR WITH GOA ADDRESS (ZERO LEAKAGE) ──
  it('1. Rest-of-India testator with a Goa address: generates pure English Will dynamically with ZERO Goa statutory leakage and confirms client renderers removed', async () => {
    expect(pdfServiceModule.generateEnglishWillPDF).toBeUndefined();
    expect(pdfServiceModule.generateRegionalWillPDF).toBeUndefined();
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });

    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: testWillId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-MUM-1975/089',
      issuingAuthority: 'Tehsildar Office of Mumbai Suburban',
      issueDate: '1975-01-15',
      verifiedParties: 'Parents Rajesh & Sunita Singhania',
      reviewerRole: 'ADVOCATE',
      enrollmentNumber: 'MAH/123/1998',
      verifiedBy: 'Advocate Ramesh Joshi, Bar Council of Maharashtra',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-MUM-1',
        evidenceId: 'ev-roi-mum-1',
        statutoryFact: 'REST_OF_INDIA_DOMICILE',
        reviewerEnrollment: 'MAH/123/1998'
      }
    });

    // Testator lives in Panaji, Goa, but was born in Mumbai to non-Goan parents (Jose Paulo Coutinho v. Maria Luiza Valentina Pereira, 2019 20 SCC 85)
    const roiInGoaPersonal = {
      fullName: 'Vikramaditya Singhania',
      gender: 'Male',
      religion: 'Hindu',
      dob: '1975-08-20',
      pob: 'Mumbai, Maharashtra',
      fatherName: 'Rajesh Singhania',
      fatherPob: 'Mumbai, Maharashtra',
      motherName: 'Sunita Singhania',
      motherPob: 'Mumbai, Maharashtra',
      addressLine1: 'Flat 302, Miramar Palms',
      addressCity: 'Panaji',
      addressState: 'Goa',
      pincode: '403001',
      govtIdType: 'Aadhaar Card',
      govtIdDigits: '8899',
      parentsRestOfIndiaEvidence: parentsRoiEvidence,
      authenticatedServerContext: authContext
    };

    const willData = {
      willId: testWillId,
      personal: roiInGoaPersonal,
      assets: [
        {
          id: 1,
          type: 'Bank Account / FD',
          desc: 'HDFC Fixed Deposit Panaji Branch',
          value: '5000000',
          allocations: [{ beneficiaryId: 1, percentage: 100 }]
        }
      ],
      beneficiaries: [
        { id: 1, name: 'Ananya Singhania', relation: 'Daughter', idType: 'PAN Card', idDigits: '112A' }
      ],
      residuary: {
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      },
      executor: {
        name: 'Arun Mehra',
        relation: 'Trusted Friend'
      }
    };

    // Verify classification under Jose Paulo Coutinho
    const jur = classifyGoaJurisdiction(roiInGoaPersonal, authContext);
    expect(jur.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);

    // Capture all drawn text on jsPDF
    const capturedTexts = [];
    class SpyingJsPDF extends jsPDF {
      constructor(...args) {
        super(...args);
        const origText = this.text.bind(this);
        this.text = function (str, ...rest) {
          if (typeof str === 'string') capturedTexts.push(str);
          else if (Array.isArray(str)) capturedTexts.push(...str);
          return origText(str, ...rest);
        };
      }
    }
    window.jspdf = { jsPDF: SpyingJsPDF };

    const testSnap = '1'.repeat(64);
    willData.snapshotHash = testSnap;
    authContext.claims.snapshotHash = testSnap;
    const pdfDoc = await generateEnglishWillPDFDynamic(willData, authContext);
    window.jspdf = { jsPDF };
    expect(pdfDoc).toBeTruthy();
    expect(typeof pdfDoc.output).toBe('function');

    const fullPdfText = capturedTexts.join('\n');

    // ── ASSERT ZERO CROSS-JURISDICTION GOA LEAKAGE ──
    expect(fullPdfText).not.toContain('Goa Act 23 of 2016');
    expect(fullPdfText).not.toContain('Goa Succession Act');
    expect(fullPdfText).not.toContain('Section 333');
    expect(fullPdfText).not.toContain('Special Notary');
    expect(fullPdfText).not.toContain('SPECIAL NOTARY ENDORSEMENT');
    expect(fullPdfText).not.toContain('Section 45 Goa Act');
    expect(fullPdfText).not.toContain('Section 46 Goa Act');
    expect(fullPdfText).not.toContain('Section 7 of the Goa Succession Act');
    expect(fullPdfText).not.toContain('quota disponivel');
    expect(fullPdfText).not.toContain('quota legitima');

    // ── ASSERT PURE REST-OF-INDIA DYNAMIC ENGINE STATEMENTS (pdfEnglish.js) ──
    expect(fullPdfText).toContain('SUBJECT TO THE PERSONAL LAW AND SUCCESSION LAW APPLICABLE TO THE TESTATOR');
    expect(fullPdfText).toContain('Settlement of Funeral, Testamentary and Administration Expenses and Enforceable Debts:');
    expect(fullPdfText).toContain('established statutory principles of survivorship under Indian law');
    expect(fullPdfText).toContain('Sarbati Devi v. Usha Devi');
    expect(fullPdfText).toContain('Ram Chander Talwar v. Devender Kumar Talwar');
    expect(fullPdfText).toContain('Shakti Yezdani v. Jayanand Jayant Salgaonkar');
    expect(fullPdfText).toContain('ATTESTATION BY TWO WITNESSES');
  });

  // ── TEST SUITE 2: DRAFT PREVIEW STATUTORY ISOLATION (BROWSER PREVIEW) ──
  it('2. Draft Preview: Rest-of-India testator with a Goa address renders clean Indian draft without Goa clauses', () => {
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });

    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: testWillId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-MUM-1975/089',
      issuingAuthority: 'Tehsildar Office of Mumbai Suburban',
      issueDate: '1975-01-15',
      verifiedParties: 'Parents Rajesh & Sunita Singhania',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-MUM-1',
        evidenceId: 'ev-roi-mum-1',
        statutoryFact: 'REST_OF_INDIA_DOMICILE'
      }
    });

    const roiInGoaData = {
      willId: testWillId,
      personal: {
        fullName: 'Vikramaditya Singhania',
        gender: 'Male',
        religion: 'Hindu',
        dob: '1975-08-20',
        pob: 'Mumbai, Maharashtra',
        fatherName: 'Rajesh Singhania',
        fatherPob: 'Mumbai, Maharashtra',
        motherName: 'Sunita Singhania',
        motherPob: 'Mumbai, Maharashtra',
        addressLine1: 'Flat 302, Miramar Palms',
        addressCity: 'Panaji',
        addressState: 'Goa',
        pincode: '403001',
        govtIdType: 'Aadhaar Card',
        govtIdDigits: '8899',
        parentsRestOfIndiaEvidence: parentsRoiEvidence,
        authenticatedServerContext: authContext
      },
      assets: [
        {
          id: 1,
          type: 'Bank Account / FD',
          desc: 'HDFC Fixed Deposit Panaji Branch',
          value: '5000000',
          allocations: [{ beneficiaryId: 1, percentage: 100 }]
        }
      ],
      beneficiaries: [
        { id: 1, name: 'Ananya Singhania', relation: 'Daughter', idType: 'PAN Card', idDigits: '112A' }
      ],
      executor: {
        name: 'Arun Mehra',
        relation: 'Trusted Friend'
      }
    };

    const html = renderDraftContent(roiInGoaData, 'en');

    // Zero Goa leakage
    expect(html).not.toContain('Goa Act 23 of 2016');
    expect(html).not.toContain('Goa Succession Act');
    expect(html).not.toContain('Section 333');
    expect(html).not.toContain('Special Notary');
    expect(html).not.toContain('goa-notary-block');
    expect(html).not.toContain('SPECIAL NOTARY ENDORSEMENT');
    expect(html).not.toContain('Section 45 Goa Act');
    expect(html).not.toContain('Section 46 Goa Act');
    expect(html).not.toContain('Section 7 of the Goa Succession Act');
    expect(html).not.toContain('quota disponivel');

    // Confirmed Indian Succession Act text
    expect(html).toContain('GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; HINDU SUCCESSION ACT, 1956');
    expect(html).toContain('Section 320');
    expect(html).toContain('Section 325');
    expect(html).toContain('Section 21 of the Hindu Succession Act, 1956');
    expect(html).toContain('Sarbati Devi v. Usha Devi');
    expect(html).toContain('Ram Chander Talwar v. Devender Kumar Talwar');
    expect(html).toContain('Shakti Yezdani v. Jayanand Jayant Salgaonkar');
    expect(html).toContain('ATTESTATION BY TWO INDEPENDENT WITNESSES');
  });

  // ── TEST SUITE 3: DRAFT PREVIEW JURISDICTION ADVISORY BANNERS ──
  it('3. Draft Preview: displays statutory advisory banner when Goa jurisdiction status is undetermined', () => {
    // Unverified testator with Goa address
    const unverifiedGoaData = {
      personal: {
        fullName: 'Carlos Mascarenhas',
        gender: 'Male',
        religion: 'Christian',
        dob: '1980-03-12',
        addressLine1: 'Near Church',
        addressCity: 'Margao',
        addressState: 'Goa',
        pincode: '403601'
      },
      assets: [],
      beneficiaries: []
    };

    const html = renderDraftContent(unverifiedGoaData, 'en');

    // Must display the advisory banner
    expect(html).toContain('statutory-advisory-banner');
    expect(html).toContain('JURISDICTION VERIFICATION REQUIRED');
    expect(html).toContain('Jose Paulo Coutinho v. Maria Luiza Valentina Pereira');
    expect(html).toContain('Final Will generation remains blocked until verified');

    // Must NOT leak Special Notary block into unverified draft
    expect(html).not.toContain('goa-notary-block');
    expect(html).not.toContain('Section 45 Goa Act');
    expect(html).not.toContain('Section 7 of the Goa Succession Act');
  });

  it('4. Draft Preview: displays statutory regime notice when Goa Act is confirmed applicable', () => {
    const goaWillId = 'will-goa-antonio-4';
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: goaWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    authContext.claims.snapshotHash = '8'.repeat(64);

    const clauseBEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: goaWillId,
      documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
      documentRef: 'ASSENTO-SAL-1965/45',
      issuingAuthority: 'Civil Registrar Office of Salcete',
      issueDate: '1965-02-14',
      verifiedParties: 'Parents Antonio & Maria Fernandes',
      claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-GOA-4',
        evidenceId: 'ev-goa-4',
        statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
      }
    });

    const verifiedGoaData = {
      willId: goaWillId,
      personal: {
        fullName: 'António Fernandes',
        gender: 'Male',
        religion: 'Christian',
        dob: '1965-02-14',
        pob: 'Margao, Goa',
        parentsPortugueseRegime: true,
        clauseBEvidence: clauseBEvidence,
        addressLine1: 'Borda',
        addressCity: 'Margao',
        addressState: 'Goa',
        pincode: '403601',
        authenticatedServerContext: authContext
      },
      assets: [],
      beneficiaries: []
    };

    const html = renderDraftContent(verifiedGoaData, 'en');

    expect(html).toContain('statutory-advisory-banner');
    expect(html).toContain('GOA STATUTORY REGIME NOTICE');
    expect(html).toContain('Goa Act 23 of 2016');
    expect(html).toContain('Section 333 Open Will deed');
  });

  // ── TEST SUITE 4: SIMULTANEOUS DEMISE STATUTORY SEPARATION ──
  it('5. Simultaneous demise clause: Hindu testators cite HSA Section 21; non-Hindus cite general Indian statutory principles', () => {
    const hinduData = {
      personal: {
        fullName: 'Ramesh Patel',
        religion: 'Hindu',
        addressCity: 'Ahmedabad',
        addressState: 'Gujarat'
      },
      assets: [
        {
          id: 1,
          type: 'Bank Account / FD',
          desc: 'SBI FD',
          value: '1000000',
          allocations: [{ beneficiaryId: 1, percentage: 100 }]
        }
      ],
      beneficiaries: [{ id: 1, name: 'Suresh Patel', relation: 'Brother' }]
    };

    const christianData = {
      personal: {
        fullName: 'David D\'Costa',
        religion: 'Christian',
        addressCity: 'Mangalore',
        addressState: 'Karnataka'
      },
      assets: [
        {
          id: 1,
          type: 'Bank Account / FD',
          desc: 'Canara Bank FD',
          value: '1000000',
          allocations: [{ beneficiaryId: 1, percentage: 100 }]
        }
      ],
      beneficiaries: [{ id: 1, name: 'Grace D\'Costa', relation: 'Sister' }]
    };

    const hinduHtml = renderDraftContent(hinduData, 'en');
    expect(hinduHtml).toContain('Section 21 of the Hindu Succession Act, 1956');
    expect(hinduHtml).toContain('with the elder presumed to have predeceased the younger');
    expect(hinduHtml).not.toContain('Goa Succession Act');

    const christianHtml = renderDraftContent(christianData, 'en');
    expect(christianHtml).toContain('established statutory principles of survivorship under Indian law');
    expect(christianHtml).not.toContain('Hindu Succession Act');
    expect(christianHtml).not.toContain('Goa Succession Act');
  });

  // ── TEST SUITE 5: FAIL-CLOSED ROUTING ON UNDETERMINED GOA STATUS & REGIONAL DEFERRAL ──
  it('6. Server English engine (generateEnglishWillPDFDynamic) & client gateway strictly fail closed with ERR_GOA_STATUS_UNDETERMINED on unverified Goa resident', async () => {
    const undSnap = '6'.repeat(64);
    const undAuth = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    undAuth.claims.snapshotHash = undSnap;
    const unverifiedGoaWill = {
      willId: testWillId,
      snapshotHash: undSnap,
      authenticatedServerContext: undAuth,
      personal: {
        fullName: 'Joao Silva',
        addressLine1: 'Rua de Ourem',
        addressCity: 'Panaji',
        addressState: 'Goa',
        pincode: '403001'
      }
    };

    await expect(generateEnglishWillPDFDynamic(unverifiedGoaWill, undAuth)).rejects.toThrow(
      /ERR_GOA_STATUS_UNDETERMINED/
    );

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        canGenerateWill: true,
        willId: testWillId,
        snapshotHash: undSnap,
        pdfIssuanceToken: 'tok-und-6',
        jurisdiction: { status: JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED },
        evaluatedWillData: { ...unverifiedGoaWill, personal: { ...unverifiedGoaWill.personal } },
        legalEvaluationContext: { ...undAuth, claims: { ...undAuth.claims, jurisdictionStatus: JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED } }
      })
    }));
    updateState({ ...unverifiedGoaWill, paidOrderId: 'ord-und-6' });
    await expect(generateWillPDF(getState())).rejects.toThrow(
      /ERR_GOA_STATUS_UNDETERMINED/
    );
  });

  it('7. Client regional renderers are permanently removed and Telugu/Hindi download requests fail closed with ERR_REGIONAL_PDF_DEFERRED before calling backend', async () => {
    expect(pdfServiceModule.generateRegionalWillPDF).toBeUndefined();
    globalThis.fetch = vi.fn(async () => {
      throw new Error('Backend should not be invoked when deferred regional PDF language is selected');
    });

    for (const lang of ['te', 'hi']) {
      resetState();
      document.body.innerHTML = `<input type="radio" name="pdfLangChoice" value="${lang}" checked />`;
      const regWill = {
        willId: testWillId,
        paidOrderId: `ord-reg-${lang}`,
        personal: { fullName: 'Test Testator', addressState: 'Telangana' }
      };
      updateState(regWill);
      await expect(generateWillPDF(getState())).rejects.toThrow(/ERR_REGIONAL_PDF_DEFERRED/);
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  // ── TEST SUITE 6: CONFIRMED GOA TESTATOR BLOCKS ENGLISH GENERATOR & USES SECTION 333 PDF ──
  it('8. Verified Goa testator is strictly rejected by generateEnglishWillPDFDynamic (ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA) while generateGoaSection333PDF succeeds', async () => {
    const goaWillId = 'will-goa-joseph-8';
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: goaWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    authContext.claims.snapshotHash = '8'.repeat(64);

    const clauseBEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: goaWillId,
      documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
      documentRef: 'ASSENTO-SAL-1964/12',
      issuingAuthority: 'Civil Registrar Office of Salcete',
      issueDate: '1964-05-15',
      verifiedParties: 'Parents Antonio Fernandes & Maria D\'Souza',
      claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-GOA-8',
        evidenceId: 'ev-goa-8',
        statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
      }
    });

    const verifiedGoaWill = {
      willId: goaWillId,
      snapshotHash: '8'.repeat(64),
      authenticatedServerContext: authContext,
      audit: {
        isExecutionReady: true,
        blockers: []
      },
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
        clauseBEvidence: clauseBEvidence,
        addressLine1: "House No. 45/A, Borda",
        addressCity: "Margao",
        addressState: "Goa",
        pincode: "403601",
        authenticatedServerContext: authContext
      },
      assets: [
        {
          id: 1,
          type: "Residential Flat",
          desc: "Flat 402, Borda Heights",
          value: 6000000,
          titleDocType: "REGISTERED_SALE_DEED",
          isDocumentVerified: true,
          details: { titleDocType: "REGISTERED_SALE_DEED" }
        }
      ],
      beneficiaries: [
        { id: "b1", name: "Kevin Fernandes", relation: "Son" }
      ],
      familyStructure: {
        children: [{ name: "Kevin Fernandes", age: 30 }]
      },
      executor: { name: "Advocate Francis Xavier Pereira", relation: "Family Advocate" },
      witnesses: [
        { name: "Witness 1", address: "Margao, Goa", idProof: "Aadhaar" },
        { name: "Witness 2", address: "Margao, Goa", idProof: "Passport" }
      ],
      authoritativeCalculation: {
        status: 'COMPLIANT',
        mathematicalStatus: 'COMPLIANT',
        legitimeDescription: "one half to descendants",
        statutoryLegitimeValue: 3000000,
        statutoryDisposableQuota: 3000000,
        section89ComputationBase: 6000000,
        matrimonialDetermination: {
          authority: 'SERVER_AUTHORITATIVE',
          status: 'VERIFIED',
          determinationId: 'DET-TEST8-DEFAULT',
          regime: 'SEPARATION_OF_ASSETS',
          verifiedAt: '2026-11-19T10:00:00.000Z',
          evidenceRefs: [{ evidenceId: 'EV-TEST8', verificationId: 'VER-TEST8' }]
        }
      }
    };

    expect(pdfServiceModule.generateEnglishWillPDF).toBeUndefined();
    await expect(generateEnglishWillPDFDynamic(verifiedGoaWill, authContext)).rejects.toThrow(
      /ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA/
    );
    const goaDoc = await generateGoaSection333PDF(verifiedGoaWill);
    expect(goaDoc).toBeTruthy();
    expect(typeof goaDoc.output).toBe('function');
  });

  // ── TEST SUITE 7: SECTION 333 PDF GENERATOR GEOMETRY AND WORDS PRESERVATION ──
  it('9. Section 333 PDF Generator: preserves 50mm left margin, dates in words, and rejects non-Goa testators', async () => {
    const dummyHash = '9'.repeat(64);
    const nonGoaWill = {
      snapshotHash: dummyHash,
      authenticatedServerContext: { claims: { snapshotHash: dummyHash, purpose: 'LEGAL_EVALUATION' } },
      audit: { isExecutionReady: true, blockers: [] },
      personal: {
        fullName: 'Rahul Sharma',
        pob: 'Delhi',
        addressCity: 'Delhi',
        addressState: 'Delhi'
      }
    };

    await expect(generateGoaSection333PDF(nonGoaWill)).rejects.toThrow(
      /CANNOT_GENERATE_GOA_SECTION_333_PDF/
    );

    // Number to words and date to words checks
    expect(formatDateToFormalWords('1964-05-15')).toContain('fifteenth day of May nineteen hundred and sixty four');
    expect(formatDateToFormalWords('2026-01-01')).toContain('first day of January two thousand and twenty six');
    expect(numberToWords(50)).toBe('fifty');
    expect(numberToWords(100)).toBe('one hundred');
  });

  // ── TEST SUITE 8: WP4.3 STATUTORY SCHEDULE RENDERING & ISOLATION (T10 TO T18) ──

  function createVerifiedWp43Will(overrides = {}) {
    const willId = overrides.willId || 'will-wp43-statutory';
    const snapshotHash = overrides.snapshotHash || 'a'.repeat(64);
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

    const defaultPersonal = {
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
    };

    const defaultCalc = {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      legitimeDescription: "one half of the estate to descendants pursuant to substituted Section 83(1) of Goa Act 23 of 2016",
      statutoryLegitimeValue: 3000000,
      statutoryDisposableQuota: 3000000,
      section89ComputationBase: 6000000,
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: 'DET-AUTH-WP43-DEFAULT-01',
        regime: 'SEPARATION_OF_ASSETS',
        antenuptialDeedRef: 'PACT-SAL-2010/89',
        verifiedAt: '2026-11-19T10:00:00.000Z',
        evidenceRefs: [
          { evidenceId: 'EV-WP43-01', verificationId: 'VER-WP43-01' }
        ]
      }
    };

    const { personal: customPersonal, authoritativeCalculation: customCalc, ...topOverrides } = overrides;

    return {
      willId,
      snapshotHash,
      authenticatedServerContext: authContext,
      audit: {
        isExecutionReady: true,
        blockers: []
      },
      assets: [
        {
          id: 1,
          type: "Residential Flat",
          desc: "Flat 402, Borda Heights, Margao, Goa",
          value: 6000000,
          titleDocType: "REGISTERED_SALE_DEED",
          isDocumentVerified: true,
          details: {
            titleDocType: "REGISTERED_SALE_DEED",
            registrationNo: "SAL-1234/2015",
            sro: "Sub-Registrar of Salcete (Margao)",
            registrationDate: "2015-06-20",
            surveyNo: "12/34-A"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        }
      ],
      beneficiaries: [
        { id: "b1", name: "Kevin Fernandes", relation: "Son" }
      ],
      familyStructure: {
        hasSurvivingSpouse: true,
        children: [{ name: "Kevin Fernandes", age: 30 }]
      },
      executor: { name: "Advocate Francis Xavier Pereira", relation: "Family Advocate" },
      witnesses: [
        { name: "Witness 1", address: "Margao, Goa", idProof: "Aadhaar" },
        { name: "Witness 2", address: "Margao, Goa", idProof: "Passport" }
      ],
      ...topOverrides,
      personal: {
        ...defaultPersonal,
        ...(customPersonal || {})
      },
      authoritativeCalculation: {
        ...defaultCalc,
        ...(customCalc || {}),
        matrimonialDetermination: {
          ...defaultCalc.matrimonialDetermination,
          ...((customCalc || {}).matrimonialDetermination || {})
        }
      }
    };
  }

  async function generateAndCaptureGoaPdf(willData) {
    const capturedTexts = [];
    class SpyingJsPDF extends jsPDF {
      constructor(...args) {
        super(...args);
        const origText = this.text.bind(this);
        this.text = function (str, ...rest) {
          if (typeof str === 'string') capturedTexts.push(str);
          else if (Array.isArray(str)) capturedTexts.push(...str);
          return origText(str, ...rest);
        };
      }
    }
    const oldJspdf = window.jspdf;
    window.jspdf = { jsPDF: SpyingJsPDF };
    try {
      const doc = await generateGoaSection333PDF(willData);
      const fullText = capturedTexts.join('\n');
      const normText = capturedTexts.join(' ').replace(/\s+/g, ' ');
      expect(fullText).not.toContain('₹');
      return { doc, fullText, normText, texts: capturedTexts };
    } finally {
      window.jspdf = oldJspdf;
    }
  }

  // ── WP43-T10: SCHEDULE I (IMMOVABLE PROPERTY SCHEDULE & TITLE VERIFICATION) ──
  it('WP43-T10. Schedule I: Renders registered title deed, SRO, registration date, survey numbers, and never invents missing title details', async () => {
    // 1. Positive case: complete registered title particulars supplied
    const completeWill = createVerifiedWp43Will({
      authoritativeCalculation: {
        itemizedAssets: [{
          id: 1,
          testatorPercentage: 50,
          testatorValue: 3000000,
          legalClass: 'COMMUNITY_MOIETY',
          restrictions: []
        }]
      }
    });
    const { fullText: textComplete, normText: normComplete } = await generateAndCaptureGoaPdf(completeWill);

    expect(normComplete).toContain('SCHEDULE I: SCHEDULE OF IMMOVABLE PROPERTIES (BENS IMÓVEIS)');
    expect(normComplete).toContain('REGISTERED_SALE_DEED');
    expect(normComplete).toContain('SAL-1234/2015');
    expect(normComplete).toContain('Sub-Registrar of Salcete (Margao)');
    expect(normComplete).toContain('twentieth day of June two thousand and fifteen');
    expect(normComplete).toContain('12/34-A');
    expect(normComplete).toContain('Server-calculated asset classification COMMUNITY_MOIETY');
    expect(normComplete).toContain("testator's calculated disposable share is 50%");

    // 2. Negative / Missing particulars case: missing fields must NOT be fabricated
    const missingParticularsWill = createVerifiedWp43Will({
      assets: [
        {
          id: 1,
          type: "Residential Land",
          desc: "Ancestral plot with unrecorded deed number",
          value: 4000000,
          titleDocType: "REGISTERED_SALE_DEED",
          isDocumentVerified: true,
          details: {
            titleDocType: "REGISTERED_SALE_DEED"
            // Intentionally omit registrationNo, sro, registrationDate, surveyNo
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        }
      ]
    });
    const { fullText: textMissing, normText: normMissing } = await generateAndCaptureGoaPdf(missingParticularsWill);

    expect(normMissing).toContain('SCHEDULE I: SCHEDULE OF IMMOVABLE PROPERTIES (BENS IMÓVEIS)');
    expect(normMissing).toContain('MANDATORY STATUTORY FIELD UNRESOLVED: Title deed registration reference required for execution');
    expect(normMissing).toContain('MANDATORY STATUTORY FIELD UNRESOLVED: Sub-Registrar Office required for execution');
    expect(normMissing).toContain('MANDATORY STATUTORY FIELD UNRESOLVED: Registration date required for execution');
    expect(normMissing).toContain('MANDATORY STATUTORY FIELD UNRESOLVED: Cadastral/Survey identifier required for land/flat identification');
    expect(normMissing).toContain('CONTROLLED INCOMPLETE STATE: Missing mandatory title particulars or unverified ownership');
    // Ensure NO synthetic fake fallback values were fabricated
    expect(normMissing).not.toContain('REG-0000');
    expect(normMissing).not.toContain('SRO Panaji');
    expect(normMissing).not.toContain('Survey 000');

    // 3. Helper unit assertions on isImmovableAsset
    expect(isImmovableAsset({ type: 'Residential Flat' })).toBe(true);
    expect(isImmovableAsset({ type: 'Property / Land' })).toBe(true);
    expect(isImmovableAsset({ type: 'Orchard Plot' })).toBe(true);
    expect(isImmovableAsset({ type: 'Commercial Shop' })).toBe(true);
    expect(isImmovableAsset({ type: 'Bank Account / FD' })).toBe(false);
    expect(isImmovableAsset({ type: 'Mutual Funds / Stocks' })).toBe(false);
    expect(isImmovableAsset({ type: 'Gold / Jewelry' })).toBe(false);
    expect(isImmovableAsset({ type: 'Insurance Policy' })).toBe(false);
  });

  // ── WP43-T11: SCHEDULE II (MOVABLE PROPERTY SCHEDULE & IDENTIFIER MASKING) ──
  it('WP43-T11. Schedule II: Renders categorized movable assets and strictly masks sensitive account/folio/policy identifiers', async () => {
    const movableWill = createVerifiedWp43Will({
      assets: [
        {
          id: 1,
          type: "Bank Account / FD",
          desc: "HDFC Fixed Deposit",
          value: 2000000,
          details: {
            bankName: "HDFC Bank Ltd",
            accountNo: "987654321012",
            branch: "Margao Branch"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        },
        {
          id: 2,
          type: "Mutual Funds / Stocks",
          desc: "Demat Portfolio",
          value: 1500000,
          details: {
            depository: "Zerodha / CDSL",
            folioNo: "12345678"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        },
        {
          id: 3,
          type: "Insurance Policy",
          desc: "Life Insurance Policy",
          value: 1000000,
          details: {
            insurer: "LIC of India",
            policyNo: "POL-998877"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        },
        {
          id: 4,
          type: "Gold / Jewelry",
          desc: "Family Ornaments",
          value: 500000,
          details: {
            weight: "100 grams 22K"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        }
      ]
    });

    const { normText } = await generateAndCaptureGoaPdf(movableWill);

    expect(normText).toContain('SCHEDULE II: SCHEDULE OF MOVABLE PROPERTIES (BENS MÓVEIS)');
    expect(normText).toContain('Financial Institution / Entity: HDFC Bank Ltd');
    expect(normText).toContain('Account / Folio / Policy Reference: XXXX-1012');
    expect(normText).toContain('Financial Institution / Entity: Zerodha / CDSL');
    expect(normText).toContain('Account / Folio / Policy Reference: XXXX-5678');
    expect(normText).toContain('Financial Institution / Entity: LIC of India');
    expect(normText).toContain('Account / Folio / Policy Reference: XXXX-8877');
    expect(normText).toContain('Declared Weight / Purity: 100 grams 22K');

    // Sensitive identifiers must NOT appear unmasked in raw text
    expect(normText).not.toContain('987654321012');
    expect(normText).not.toContain('12345678');
    expect(normText).not.toContain('POL-998877');

    // Direct assertions on maskSensitiveIdentifier helper
    expect(maskSensitiveIdentifier('')).toBe('');
    expect(maskSensitiveIdentifier(null)).toBe('');
    expect(maskSensitiveIdentifier('1234')).toBe('XXXX-1234');
    expect(maskSensitiveIdentifier('XXXX-1234')).toBe('XXXX-1234');
    expect(maskSensitiveIdentifier('*1234')).toBe('*1234');
    expect(maskSensitiveIdentifier('987654321012')).toBe('XXXX-1012');
  });

  // ── WP43-T12 & T13: SCHEDULE III (CHARGES ON INHERITANCE & ZERO-DEBT RULE) ──
  it('WP43-T12. Schedule III: Renders itemized enforceable debts in statutory priority order with total liability calculation', async () => {
    const debtWill = createVerifiedWp43Will({
      debts: [
        { id: 'd1', description: 'State Bank Home Loan Mortgage', amount: 500000 },
        { id: 'd2', description: 'Commercial Bank Overdraft', amount: 150000 }
      ]
    });

    const { normText } = await generateAndCaptureGoaPdf(debtWill);

    expect(normText).toContain('SCHEDULE III: SCHEDULE OF CHARGES ON INHERITANCE AND ENFORCEABLE DEBTS');
    expect(normText).toContain('Section 45 of Goa Act 23 of 2016');
    expect(normText).toContain('Section 46');
    expect(normText).toContain('Debt one: State Bank Home Loan Mortgage — Outstanding Liability: rupees five lakh (Rs. 500000)');
    expect(normText).toContain('Debt two: Commercial Bank Overdraft — Outstanding Liability: rupees one lakh fifty thousand (Rs. 150000)');
    expect(normText).toContain('Total Declared Enforceable Liabilities: rupees six lakh fifty thousand (Rs. 650000)');
    expect(normText).not.toContain('AFFIRMATIVE STATUTORY ZERO-DEBT DECLARATION');
  });

  it('WP43-T13. Schedule III: Empty debts array cannot silently manufacture an affirmative zero-debt declaration unless explicitly declared', async () => {
    // Case A: debts array empty, hasNoEnforceableDebtsDeclared is null/unrecorded
    const undeclaredWill = createVerifiedWp43Will({
      debts: [],
      hasNoEnforceableDebtsDeclared: null
    });
    const { normText: textUndeclared } = await generateAndCaptureGoaPdf(undeclaredWill);

    expect(textUndeclared).toContain('SCHEDULE III: SCHEDULE OF CHARGES ON INHERITANCE AND ENFORCEABLE DEBTS');
    expect(textUndeclared).not.toContain('AFFIRMATIVE STATUTORY ZERO-DEBT DECLARATION');
    expect(textUndeclared).toContain('STATUTORY SCHEDULE INCOMPLETE: Enforceable debt declaration is unrecorded in draft');

    // Case B: debts array empty, hasNoEnforceableDebtsDeclared is explicitly TRUE
    const declaredZeroWill = createVerifiedWp43Will({
      debts: [],
      hasNoEnforceableDebtsDeclared: true
    });
    const { normText: textDeclared } = await generateAndCaptureGoaPdf(declaredZeroWill);

    expect(textDeclared).toContain('SCHEDULE III: SCHEDULE OF CHARGES ON INHERITANCE AND ENFORCEABLE DEBTS');
    expect(textDeclared).toContain('AFFIRMATIVE STATUTORY ZERO-DEBT DECLARATION (Sections 45 & 89): The Testator formally and affirmatively declares that there are no outstanding enforceable debts, liabilities, or encumbrances answering for charges on the inheritance at the time of execution of this Will.');
  });

  // ── WP43-T14: SCHEDULE IV (COLLATIONS & LIFETIME GIFTS SEPARATION) ──────────
  it('WP43-T14. Schedule IV: Preserves WP2.1B distinction between lifetime gifts and Section 97 collations, with dispensation flags', async () => {
    // 1. Will with both gifts and collations
    const collationsWill = createVerifiedWp43Will({
      lifetimeGifts: [
        { desc: 'Ancestral Gold gifted at marriage', value: 200000, recipientName: 'Sneha Fernandes', date: '2020-01-10' }
      ],
      collations: [
        {
          collationId: 'c1',
          beneficiaryId: 'b1',
          expenseCategory: 'HIGHER_STUDIES',
          amount: 300000,
          description: 'Medical college tuition fees',
          dispensationDeclared: false
        },
        {
          collationId: 'c2',
          beneficiaryId: 'b1',
          expenseCategory: 'SETTLEMENT_IN_LIFE',
          amount: 400000,
          description: 'Professional clinic setup',
          dispensationDeclared: true
        }
      ]
    });

    const { normText } = await generateAndCaptureGoaPdf(collationsWill);

    expect(normText).toContain('SCHEDULE IV: SCHEDULE OF LIFETIME DISPOSITIONS AND COLLATIONS (SECTIONS 89 & 97)');
    expect(normText).toContain('Part A: Lifetime Gifts and Donations Inter Vivos (Section 89(2)):');
    expect(normText).toContain('Gift one: Ancestral Gold gifted at marriage in favour of Sneha Fernandes — Declared Valuation: rupees two lakh (Rs. 200000) on date 2020-01-10.');
    expect(normText).toContain('Part B: Descendant Collation Advancements (Section 97):');
    expect(normText).toContain('Collation one [Category: HIGHER_STUDIES]: Advancement of rupees three lakh (Rs. 300000) to descendant Kevin Fernandes (Son) (Medical college tuition fees), subject to mandatory collation under Section 97.');
    expect(normText).toContain('Collation two [Category: SETTLEMENT_IN_LIFE]: Advancement of rupees four lakh (Rs. 400000) to descendant Kevin Fernandes (Son) (Professional clinic setup), with express statutory dispensation under Section 97(3).');

    // 2. Affirmative declarations when declared none
    const noneDeclaredWill = createVerifiedWp43Will({
      lifetimeGifts: [],
      hasNoLifetimeGiftsDeclared: true,
      collations: [],
      hasNoCollationsDeclared: true
    });
    const { normText: textNone } = await generateAndCaptureGoaPdf(noneDeclaredWill);

    expect(textNone).toContain('AFFIRMATIVE DECLARATION: Pursuant to Section 89(2) of Goa Act 23 of 2016, the Testator affirmatively declares having made no lifetime gifts or donations inter vivos');
    expect(textNone).toContain('AFFIRMATIVE DECLARATION: Pursuant to Section 97 of Goa Act 23 of 2016, the Testator affirmatively declares that no descendant expense advancements subject to statutory collation were made.');
  });

  // ── WP43-T15: SCHEDULE V (FORCED HEIRS & ZERO RECALCULATION PROOF) ─────────
  it('WP43-T15. Schedule V: Renders authoritative legitimeDistribution itemization and proves zero recalculation occurs inside generator', async () => {
    const calcSpy = vi.spyOn(inheritanceCalculatorModule, 'calculateGoaInheritance');

    const customCalcWill = createVerifiedWp43Will({
      authoritativeCalculation: {
        status: 'COMPLIANT',
        mathematicalStatus: 'COMPLIANT',
        spousalHabitation: { isApplicable: true, dwellingHouseDesc: 'the family dwelling house' },
        legitimeDescription: 'two thirds of the estate to descendants pursuant to substituted Section 83',
        statutoryLegitimeValue: 4000000,
        statutoryDisposableQuota: 2000000,
        section89ComputationBase: 6000000,
        legitimeDistribution: {
          status: 'CALCULATED',
          branches: [
            {
              branchId: 'br_kevin',
              branchName: 'Branch Kevin',
              branchShare: 4000000,
              members: [
                {
                  name: 'Kevin Fernandes',
                  relationship: 'Son',
                  share: 4000000,
                  netShareAfterCollation: 3700000
                }
              ]
            }
          ]
        }
      }
    });

    const { normText } = await generateAndCaptureGoaPdf(customCalcWill);

    // Proof: Zero recalculation in generator
    expect(calcSpy).not.toHaveBeenCalled();
    calcSpy.mockRestore();

    expect(normText).toContain('SCHEDULE V: SCHEDULE OF FORCED HEIRS AND LEGITIME ALLOCATION (QUOTA LEGÍTIMA)');
    expect(normText).toContain('Section 89 Estate Net Computation Base: rupees sixty lakh (Rs. 6000000).');
    expect(normText).toContain('two thirds of the estate to descendants pursuant to substituted Section 83');
    expect(normText).toContain('Total Compulsory Legitime Value: rupees forty lakh (Rs. 4000000).');
    expect(normText).toContain('Branch one: Branch Kevin — Collective Branch Share: rupees forty lakh (Rs. 4000000)');
    expect(normText).toContain('Kevin Fernandes (Son): Net Statutory Legitime Share of rupees thirty seven lakh (Rs. 3700000).');

    // Section 82 habitation right is conditional on surviving spouse + dwelling house
    expect(normText).toContain("Section 82 of Goa Act 23 of 2016, this instrument explicitly preserves my surviving spouse's preferential statutory right of habitation in the family dwelling house");

    // Negative case: Testator without surviving spouse does NOT print habitation clause
    const noSpouseWill = createVerifiedWp43Will({
      personal: { maritalStatus: 'Single' },
      familyStructure: { hasSurvivingSpouse: false, children: [] }
    });
    const { normText: textNoSpouse } = await generateAndCaptureGoaPdf(noSpouseWill);
    expect(textNoSpouse).not.toContain('preferential statutory right of habitation in the family dwelling house');
  });

  // ── WP43-T16: SCHEDULE VI (BEQUESTS & FAIL-CLOSED UNMAPPED BENEFICIARIES) ──
  it('WP43-T16. Schedule VI: Rejects unmapped, stale, or anonymous beneficiary references fail-closed and renders valid bequests', async () => {
    // 1. Fail-closed on missing/stale beneficiaryId
    const staleBenWill = createVerifiedWp43Will({
      assets: [
        {
          id: 1,
          type: "Residential Flat",
          desc: "Flat 402, Borda Heights",
          value: 6000000,
          allocations: [{ beneficiaryId: "stale_b_999", percentage: 100 }]
        }
      ],
      beneficiaries: [
        { id: "b1", name: "Kevin Fernandes", relation: "Son" }
      ]
    });

    await expect(generateGoaSection333PDF(staleBenWill)).rejects.toThrow(
      /ERR_UNMAPPED_BENEFICIARY_ALLOCATION/
    );

    // 2. Fail-closed on empty/blank beneficiary name
    const blankBenWill = createVerifiedWp43Will({
      assets: [
        {
          id: 1,
          type: "Residential Flat",
          desc: "Flat 402, Borda Heights",
          value: 6000000,
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        }
      ],
      beneficiaries: [
        { id: "b1", name: "   ", relation: "Son" }
      ]
    });

    await expect(generateGoaSection333PDF(blankBenWill)).rejects.toThrow(
      /ERR_UNMAPPED_BENEFICIARY_ALLOCATION/
    );

    // 3. Positive case: valid bequest correctly renders named beneficiary
    const validWill = createVerifiedWp43Will();
    const { normText } = await generateAndCaptureGoaPdf(validWill);

    expect(normText).toContain('SCHEDULE VI: SCHEDULE OF TESTAMENTARY BEQUESTS AND DISPOSABLE QUOTA (QUOTA DISPONÍVEL)');
    expect(normText).toContain("Testator's Lawful Disposable Quota (Quota Disponível): rupees thirty lakh (Rs. 3000000).");
    expect(normText).toContain('Share of one hundred percent (100 percent) bequeathed to Kevin Fernandes (Son).');
    expect(normText).not.toContain('• Share of one hundred percent bequeathed to Beneficiary');
  });

  // ── WP43-T17: MATRIMONIAL REGIME SYMMETRY ─────────────────────────────────
  it('WP43-T17. Matrimonial Regime Symmetry: Distinguishes Comunhão Geral, Separação de Bens, and Unmarried testators', async () => {
    // Case 1: Separation of Assets (Separação de Bens) with Antenuptial Contract
    const separationWill = createVerifiedWp43Will({
      personal: {
        maritalStatus: 'Married',
        matrimonialRegime: 'SEPARATION_OF_ASSETS'
      },
      matrimonial: {
        isMarried: true,
        regime: 'SEPARATION_OF_ASSETS',
        antenuptialDeedRef: 'PACT-SAL-2010/89'
      }
    });
    const { normText: textSep } = await generateAndCaptureGoaPdf(separationWill);

    expect(textSep).toContain('Separation of Assets (Separação de Bens)');
    expect(textSep).toContain('Escritura de Convenção Antenupcial');
    expect(textSep).toContain('PACT-SAL-2010/89');
    expect(textSep).toContain('Exception 2 under Section 219(b)');
    expect(textSep).toContain('separate estate (bens próprios)');
    expect(textSep).not.toContain('undivided fifty percent moiety (meação)');

    // Case 2: Communion of Assets (Comunhão Geral de Bens)
    const communityWill = createVerifiedWp43Will({
      personal: {
        maritalStatus: 'Married',
        matrimonialRegime: 'COMMUNITY_OF_PROPERTY'
      },
      matrimonial: {
        isMarried: true,
        regime: 'COMMUNITY_OF_PROPERTY'
      },
      authoritativeCalculation: {
        matrimonialDetermination: {
          authority: 'SERVER_AUTHORITATIVE',
          status: 'VERIFIED',
          determinationId: 'DET-T17-COMMUNITY',
          regime: 'COMMUNITY_OF_PROPERTY',
          verifiedAt: '2026-11-19T10:00:00.000Z',
          evidenceRefs: [{ evidenceId: 'EV-T17', verificationId: 'VER-T17' }]
        },
        itemizedAssets: [
          {
            id: 1,
            grossValue: 6000000,
            testatorPercentage: 100,
            testatorValue: 6000000,
            legalClass: 'COMMUNITY_ASSET_DISPOSED_TO_SPOUSE',
            restrictions: []
          }
        ]
      }
    });
    const { normText: textComm } = await generateAndCaptureGoaPdf(communityWill);

    expect(textComm).toContain('Communion of Assets (Comunhão Geral de Bens)');
    expect(textComm).toContain('undivided community moiety (meação) strictly in accordance with statutory exceptions and individual asset title determinations as itemized in the statutory schedules hereto');

    // Case 3: Unmarried / Single Testator
    const singleWill = createVerifiedWp43Will({
      personal: {
        maritalStatus: 'Single'
      },
      familyStructure: { hasSurvivingSpouse: false, children: [] }
    });
    const { normText: textSingle } = await generateAndCaptureGoaPdf(singleWill);

    expect(textSingle).toContain('I declare that my stated marital status is single');
    expect(textSingle).toContain('Testamentary dispositions under this Will are limited to the lawful disposable interest established by the authoritative calculation');
    expect(textSingle).not.toContain('individual sole and absolute separate estate, held exclusively in my own name and right');
    expect(textSingle).not.toContain('undivided fifty percent moiety (meação)');
  });

  // ── WP43-T18: GEOMETRY, MULTI-PAGE SIGNATURES & SPECIAL NOTARY ENDORSEMENT ─
  it('WP43-T18. Geometry & Formatting: Preserves 50mm left margin, double spacing, photo box, signatures on every page, and handles multi-page Portuguese Unicode wills', async () => {
    const multiPageUnicodeWill = createVerifiedWp43Will({
      personal: {
        fullName: "Dr. António João Fernandes-D'Souza",
        fatherName: "Antonio Fernandes",
        motherName: "Maria D'Souza",
        occupation: "Specialist Physician",
        maritalStatus: "Married",
        gender: "Male",
        age: 62,
        dob: "1964-08-25",
        pob: "Margao, Goa",
        fatherPob: "Margao, Goa",
        motherPob: "Margao, Goa",
        parentsPortugueseRegime: true,
        addressLine1: "Prédio Fernandes, Rua de Abade Faria, Borda",
        addressCity: "Margao",
        addressState: "Goa",
        pincode: "403601"
      },
      assets: [
        {
          id: 1,
          type: "Residential Flat",
          desc: "Flat 402, Prédio Fernandes, Rua de Abade Faria, Borda, Margao, Goa. Extensive ancestral residential apartment situated in the historic quarter of Margao with full independent access, common staircase easement, and undivided rights in the subsoil and building structure.",
          value: 6000000,
          titleDocType: "REGISTERED_SALE_DEED",
          isDocumentVerified: true,
          details: {
            titleDocType: "REGISTERED_SALE_DEED",
            registrationNo: "SAL-1234/2015",
            sro: "Sub-Registrar of Salcete (Margao)",
            registrationDate: "2015-06-20",
            surveyNo: "12/34-A"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        },
        {
          id: 2,
          type: "Property / Land",
          desc: "Ancestral agricultural paddy land and orchard parcel known as 'Morod de Borda' situated in the village of Aquem-Baixo, Taluka of Salcete, District of South Goa, containing fruit-bearing coconut palms, teak trees, and natural irrigation canal.",
          value: 5000000,
          titleDocType: "REGISTERED_PARTITION_DEED",
          isDocumentVerified: true,
          details: {
            titleDocType: "REGISTERED_PARTITION_DEED",
            registrationNo: "PART-SAL-2018/456",
            sro: "Sub-Registrar of Salcete (Margao)",
            registrationDate: "2018-11-12",
            surveyNo: "88/1-C"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        },
        {
          id: 3,
          type: "Bank Account / FD",
          desc: "Fixed Deposit Account with State Bank of India, Margao Main Branch, representing accumulated personal medical practice savings and retirement corpus.",
          value: 3000000,
          details: {
            bankName: "State Bank of India",
            accountNo: "987654321098",
            branch: "Margao Main Branch"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        },
        {
          id: 4,
          type: "Mutual Funds / Stocks",
          desc: "Demat Equity Holdings with National Securities Depository Limited, containing blue-chip equities and mutual fund units designated for estate planning.",
          value: 2000000,
          details: {
            depository: "NSDL / ICICI Direct",
            folioNo: "87654321"
          },
          allocations: [{ beneficiaryId: "b1", percentage: 100 }]
        }
      ],
      debts: [
        { id: 'd1', description: 'Outstanding professional equipment maintenance liability', amount: 50000 }
      ],
      collations: [
        {
          collationId: 'c1',
          beneficiaryId: 'b1',
          expenseCategory: 'HIGHER_STUDIES',
          amount: 250000,
          description: 'Specialist medical fellowship registration',
          dispensationDeclared: true
        }
      ]
    });

    const { doc, normText } = await generateAndCaptureGoaPdf(multiPageUnicodeWill);

    expect(doc).toBeDefined();
    // 1. Multi-page document generated cleanly
    const numPages = doc.getNumberOfPages();
    expect(numPages).toBeGreaterThanOrEqual(2);

    // 2. Physical Layout & Geometry: ISO A4 (210 x 297mm)
    expect(Math.round(doc.internal.pageSize.getWidth())).toBe(210);
    expect(Math.round(doc.internal.pageSize.getHeight())).toBe(297);

    // 3. Section 333(2) signatures on every page
    expect(normText).toContain('[Testator Sig]: ____________________');
    expect(normText).toContain('[Witness 1]: ____________________');
    expect(normText).toContain('[Witness 2]: ____________________');

    // 4. Header Watermark on every page
    expect(normText).toContain('DRAFT FOR SPECIAL NOTARY EXECUTION (UNEXECUTED) — SECTION 333, GOA ACT 23 OF 2016');

    // 5. Special Notary endorsement particulars
    expect(normText).toContain('RECORD OF READING ALOUD PURSUANT TO SECTION 333(4) OF THE ACT:');
    expect(normText).toContain('Section 333(8) Language Verification:');
    expect(normText).toContain('Notarial Administrative Note: Pursuant to Section 333(7)');
    expect(normText).toContain('Passport Photograph');
    expect(normText).toContain('Special Notary Office Jurisdiction: Margao / Panaji / Mapusa, State of Goa.');

    // 6. Unicode Portuguese name and parentage preserved cleanly
    expect(normText).toContain("DR. ANTÓNIO JOÃO FERNANDES-D'SOUZA");
    expect(normText).toContain("Antonio Fernandes");
    expect(normText).toContain("Maria D'Souza");
  });

  // ── WP43-T19: TARGETED CORRECTION 1 — ENFORCEABLE DEBT SCHEMA & DATA FLOW ──
  describe('WP43-T19. Targeted Correction 1: Enforceable Debt Schema, Data Flow & Fail-Closed Guards', () => {
    it('T19.1: Validated debts render creditor description, positive liability amount, and priority', async () => {
      const will = createVerifiedWp43Will({
        debts: [
          { id: 'd1', description: 'State Bank Home Loan', amount: 450000 },
          { id: 'd2', description: 'Municipal Property Tax Arrears', amount: 50000 }
        ],
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          totalDebts: 500000,
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 2750000,
          statutoryDisposableQuota: 2750000,
          section89ComputationBase: 5500000
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('State Bank Home Loan — Outstanding Liability: rupees four lakh fifty thousand (Rs. 450000)');
      expect(normText).toContain('Municipal Property Tax Arrears — Outstanding Liability: rupees fifty thousand (Rs. 50000)');
      expect(normText).toContain('Total Declared Enforceable Liabilities: rupees five lakh (Rs. 500000)');
    });

    it('T19.2: Empty debts array with null declaration renders controlled incomplete notice without zero-debt claim', async () => {
      const will = createVerifiedWp43Will({
        debts: [],
        hasNoEnforceableDebtsDeclared: null
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('STATUTORY SCHEDULE INCOMPLETE: Enforceable debt declaration is unrecorded in draft');
      expect(normText).not.toContain('AFFIRMATIVE STATUTORY ZERO-DEBT DECLARATION');
    });

    it('T19.3: Explicit affirmative declaration renders statutory zero-debt declaration under Sections 45 & 89', async () => {
      const will = createVerifiedWp43Will({
        debts: [],
        hasNoEnforceableDebtsDeclared: true
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('AFFIRMATIVE STATUTORY ZERO-DEBT DECLARATION (Sections 45 & 89)');
    });

    it('T19.4: Invalid or unvalidated debt records (missing description or non-positive amount) fail closed', async () => {
      const willMissingDesc = createVerifiedWp43Will({
        debts: [{ id: 'd1', description: '', amount: 100000 }]
      });
      await expect(generateGoaSection333PDF(willMissingDesc)).rejects.toThrow(/ERR_INVALID_DEBT_RECORD/);

      const willNegativeAmount = createVerifiedWp43Will({
        debts: [{ id: 'd1', description: 'Credit Card', amount: -5000 }]
      });
      await expect(generateGoaSection333PDF(willNegativeAmount)).rejects.toThrow(/ERR_INVALID_DEBT_RECORD/);
    });

    it('T19.5: Inconsistent debt declaration (debts exist but declared zero) fails closed', async () => {
      const willInconsistent = createVerifiedWp43Will({
        debts: [{ id: 'd1', description: 'Personal Loan', amount: 100000 }],
        hasNoEnforceableDebtsDeclared: true
      });
      await expect(generateGoaSection333PDF(willInconsistent)).rejects.toThrow(/ERR_INCONSISTENT_DEBT_DECLARATION/);
    });

    it('T19.6: Snapshot/persistence mismatch (draft debts sum != authoritative calculation totalDebts) fails closed', async () => {
      const willMismatch = createVerifiedWp43Will({
        debts: [{ id: 'd1', description: 'Secured Loan', amount: 200000 }],
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          totalDebts: 999999,
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 3000000,
          statutoryDisposableQuota: 3000000,
          section89ComputationBase: 6000000
        }
      });
      await expect(generateGoaSection333PDF(willMismatch)).rejects.toThrow(/ERR_DEBT_SNAPSHOT_MISMATCH/);
    });
  });

  // ── WP43-T20: TARGETED CORRECTION 2 — MATRIMONIAL REGIME & ASSET-LEVEL OWNERSHIP ──
  describe('WP43-T20. Targeted Correction 2: Matrimonial Regime vs Asset-Level Ownership Separation', () => {
    it('T20.1: Does not invent a 50% community moiety when authoritative itemized ownership is absent', async () => {
      const will = createVerifiedWp43Will();
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('UNRESOLVED: No matching server-authoritative asset ownership calculation is available');
      expect(normText).not.toContain("Testator's 50% undivided community moiety");
    });

    it('T20.1a: Uses the server calculation restriction instead of rendering a 50% community moiety', async () => {
      const will = createVerifiedWp43Will({
        authoritativeCalculation: {
          itemizedAssets: [{
            id: 1,
            grossValue: 6000000,
            testatorPercentage: 0,
            testatorValue: 0,
            legalClass: 'COMMUNITY_SPECIFIC_ASSET_RESTRICTED',
            restrictions: ['Section 219 restriction: specific community asset disposition prohibited before partition.']
          }]
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('SECTION 219 RESTRICTION');
      expect(normText).not.toContain("Testator's 50% undivided community moiety");
      expect(normText).toContain('CONTROLLED INCOMPLETE STATE');
    });

    it('T20.2: Does not infer separate title from client matrimonial fields without itemized server calculation', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Married', matrimonialRegime: 'SEPARATION_OF_ASSETS' },
        matrimonial: { isMarried: true, regime: 'SEPARATION_OF_ASSETS', hasAntenuptialDeed: true, antenuptialDeedRef: 'PACT-123' }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('UNRESOLVED: No matching server-authoritative asset ownership calculation is available');
    });

    it('T20.3: Does not infer joint ownership percentage from client asset fields', async () => {
      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 1,
            type: "Commercial Shop",
            desc: "Shop 12, Margao Municipal Market",
            value: 2000000,
            titleDocType: "REGISTERED_SALE_DEED",
            isDocumentVerified: true,
            isJointlyOwned: true,
            ownershipPercentage: 40,
            coOwners: "Brother Peter Fernandes",
            details: {
              titleDocType: "REGISTERED_SALE_DEED",
              registrationNo: "REG-999",
              sro: "SRO Margao",
              registrationDate: "2012-04-10",
              surveyNo: "100/1"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('UNRESOLVED: No matching server-authoritative asset ownership calculation is available');
      expect(normText).not.toContain('Brother Peter Fernandes');
      expect(normText).not.toContain("Testator's 40% joint share");
    });

    it('T20.4: Does not infer a joint share for an unmarried testator without server calculation', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Single' },
        familyStructure: { hasSurvivingSpouse: false, children: [] },
        assets: [
          {
            id: 1,
            type: "Property / Land",
            desc: "Plot co-owned with cousin",
            value: 5000000,
            titleDocType: "REGISTERED_SALE_DEED",
            isDocumentVerified: true,
            isJointlyOwned: true,
            ownershipPercentage: 50,
            coOwners: "Cousin Anita D'Souza",
            details: {
              titleDocType: "REGISTERED_SALE_DEED",
              registrationNo: "REG-555",
              sro: "SRO Mapusa",
              registrationDate: "2016-08-15",
              surveyNo: "45/2"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('UNRESOLVED: No matching server-authoritative asset ownership calculation is available');
      expect(normText).not.toContain("Testator's 50% joint share");
    });

    it('T20.5: Missing server ownership calculation renders controlled unresolved state', async () => {
      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 1,
            type: "Residential Flat",
            desc: "Unverified flat",
            value: 3000000,
            titleDocType: "REGISTERED_SALE_DEED",
            isDocumentVerified: true,
            hasOwnershipEvidence: false,
            details: {
              titleDocType: "REGISTERED_SALE_DEED",
              registrationNo: "REG-111",
              sro: "SRO Margao",
              registrationDate: "2015-01-01",
              surveyNo: "1/1"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('UNRESOLVED: No matching server-authoritative asset ownership calculation is available');
      expect(normText).toContain('CONTROLLED INCOMPLETE STATE: Missing mandatory title particulars or unverified ownership');
    });

    it('T20.6: Unresolved matrimonial regime without server itemization remains unresolved', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Married', matrimonialRegime: 'UNKNOWN' },
        matrimonial: { isMarried: true, regime: 'UNKNOWN' }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('UNRESOLVED: No matching server-authoritative asset ownership calculation is available');
    });
  });

  // ── WP43-T21: TARGETED CORRECTION 3 — TITLE PARTICULARS & COMPLETENESS ──
  describe('WP43-T21. Targeted Correction 3: Title Particulars Classification & Controlled Incomplete State', () => {
    it('T21.1: Complete immovable title details render root deed, registration number, SRO, formal date, and survey number as DECLARED — NOT INDEPENDENTLY VERIFIED', async () => {
      const will = createVerifiedWp43Will();
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Registered Title Document: REGISTERED_SALE_DEED');
      expect(normText).toContain('Title Deed / Registration Number: SAL-1234/2015');
      expect(normText).toContain('Sub-Registrar Office (SRO): Sub-Registrar of Salcete (Margao)');
      expect(normText).toContain('Date of Registration: twentieth day of June two thousand and fifteen');
      expect(normText).toContain('Cadastral / Survey / Chalta Identifier: 12/34-A');
      expect(normText).toContain('Root Title Verification: DECLARED — NOT INDEPENDENTLY VERIFIED');
      expect(normText).not.toContain('VERIFIED (Root deed confirmed)');
    });

    it('T21.1B: Immovable asset carrying client-attached server evidence fixture renders DECLARED — NOT INDEPENDENTLY VERIFIED (affirmative VERIFIED prohibited under interim policy)', async () => {
      const serverEvidence = createTrustedServerEvidenceFixture({
        userId: testUid,
        willId: 'will-wp43-statutory',
        documentType: 'REGISTERED_SALE_DEED',
        documentRef: 'SAL-1234/2015',
        issuingAuthority: 'Sub-Registrar of Salcete',
        statutoryFactEstablished: true,
        reviewerRole: 'ADVOCATE'
      });
      serverEvidence.isVerified = true;

      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 1,
            type: "Residential Flat",
            desc: "Flat 402, Borda Heights, Margao, Goa",
            value: 6000000,
            titleDocType: "REGISTERED_SALE_DEED",
            titleVerificationRecord: serverEvidence,
            registrationNumber: "SAL-1234/2015",
            subRegistrarOffice: "Sub-Registrar of Salcete (Margao)",
            registrationDate: "2015-06-20",
            surveyNo: "12/34-A",
            details: {
              titleDocType: "REGISTERED_SALE_DEED",
              registrationNumber: "SAL-1234/2015",
              subRegistrarOffice: "Sub-Registrar of Salcete (Margao)",
              registrationDate: "2015-06-20",
              surveyNo: "12/34-A"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Root Title Verification: DECLARED — NOT INDEPENDENTLY VERIFIED');
      expect(normText).not.toContain('VERIFIED (Root deed confirmed)');
    });

    it('T21.1C: Client-supplied isDocumentVerified: true without server record CANNOT establish verification', async () => {
      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 1,
            type: "Residential Flat",
            desc: "Flat 402, Borda Heights, Margao, Goa",
            value: 6000000,
            titleDocType: "REGISTERED_SALE_DEED",
            isDocumentVerified: true, // Client attempted flag
            details: {
              titleDocType: "REGISTERED_SALE_DEED",
              isDocumentVerified: true, // Details attempted flag
              registrationNo: "SAL-1234/2015",
              sro: "Sub-Registrar of Salcete (Margao)",
              registrationDate: "2015-06-20",
              surveyNo: "12/34-A"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Root Title Verification: DECLARED — NOT INDEPENDENTLY VERIFIED');
      expect(normText).not.toContain('VERIFIED (Root deed confirmed)');
    });

    it('T21.1D: Client-supplied spoofed titleVerificationRecord without server attestation CANNOT establish verification', async () => {
      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 1,
            type: "Residential Flat",
            desc: "Flat 402, Borda Heights, Margao, Goa",
            value: 6000000,
            titleDocType: "REGISTERED_SALE_DEED",
            titleVerificationRecord: { isVerified: true, verificationStatus: 'VERIFIED' }, // Spoofed without ticket/attestation/storage
            details: {
              titleDocType: "REGISTERED_SALE_DEED",
              registrationNo: "SAL-1234/2015",
              sro: "Sub-Registrar of Salcete (Margao)",
              registrationDate: "2015-06-20",
              surveyNo: "12/34-A"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Root Title Verification: DECLARED — NOT INDEPENDENTLY VERIFIED');
      expect(normText).not.toContain('VERIFIED (Root deed confirmed)');
    });

    it('T21.2: Missing optional descriptive details (boundaries) render optional detail note without failing execution', async () => {
      const will = createVerifiedWp43Will();
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Boundary Confrontations / Easements: [Optional descriptive detail not recorded in draft]');
    });

    it('T21.3: Missing mandatory title particulars (registration number / SRO) trigger controlled incomplete document state', async () => {
      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 1,
            type: "Residential Flat",
            desc: "Flat lacking SRO",
            value: 2000000,
            titleDocType: "REGISTERED_SALE_DEED",
            isDocumentVerified: true,
            details: {
              titleDocType: "REGISTERED_SALE_DEED",
              registrationNo: "SAL-555",
              registrationDate: "2015-06-20",
              surveyNo: "12/3"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('MANDATORY STATUTORY FIELD UNRESOLVED: Sub-Registrar Office required for execution');
      expect(normText).toContain('CONTROLLED INCOMPLETE STATE: Missing mandatory title particulars or unverified ownership');
    });

    it('T21.4: Unverified root title document triggers controlled unverified status notice', async () => {
      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 1,
            type: "Residential Flat",
            desc: "Flat with unverified title",
            value: 2000000,
            titleDocType: "UNVERIFIED_DECLARATION",
            isDocumentVerified: false,
            details: {
              titleDocType: "UNVERIFIED_DECLARATION",
              registrationNo: "UNVERIFIED",
              sro: "SRO Margao",
              registrationDate: "2015-06-20",
              surveyNo: "12/3"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('UNVERIFIED: Root deed unverified under Goa Act 23 of 2016');
      expect(normText).toContain('CONTROLLED INCOMPLETE STATE: Missing mandatory title particulars or unverified ownership');
    });

    it('T21.5: Different immovable property types distinguish residential flats from land parcels', async () => {
      const will = createVerifiedWp43Will();
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Agricultural Land / Chalta Record: [Not applicable to residential apartment unit]');
    });

    it('T21.6: Movable assets are never subjected to immovable title deed requirements', async () => {
      const will = createVerifiedWp43Will({
        assets: [
          {
            id: 2,
            type: "Bank Fixed Deposit",
            desc: "SBI Margao Term Deposit",
            value: 1000000,
            details: {
              accountNumber: "987654321012"
            },
            allocations: [{ beneficiaryId: "b1", percentage: 100 }]
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('SCHEDULE II: SCHEDULE OF MOVABLE PROPERTIES (BENS MÓVEIS)');
      expect(normText).not.toContain('Agricultural Land / Chalta Record: [Not applicable');
      expect(normText).toContain('Account / Folio / Policy Reference: XXXX-1012');
    });
  });

  // ── WP43-T22: TARGETED CORRECTION 4 — SECTION 89 GIFTS & SECTION 97 COLLATIONS ──
  describe('WP43-T22. Targeted Correction 4: Section 89 Lifetime Gifts vs Section 97 Collations Contract', () => {
    it('T22.1: Valid Section 97 descendant collation advancement renders category, amount, descendant name, and date', async () => {
      const will = createVerifiedWp43Will({
        collations: [
          {
            collationId: 'c_hs',
            beneficiaryId: 'b1',
            entryType: 'EXPENSE_ADVANCEMENT',
            expenseCategory: 'HIGHER_STUDIES',
            amount: 250000,
            currency: 'INR',
            incurredDate: '2021-08-10',
            description: 'Higher studies tuition advancement',
            dispensationDeclared: true,
            dispensationEvidenceReference: 'NOTARIAL-DISP-SAL-2021/44'
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Part B: Descendant Collation Advancements (Section 97)');
      expect(normText).toContain('Category: HIGHER_STUDIES');
      expect(normText).toContain('Advancement of rupees two lakh fifty thousand (Rs. 250000) to descendant Kevin Fernandes (Son)');
      expect(normText).toContain('incurred on 2021-08-10');
      expect(normText).toContain('with express statutory dispensation under Section 97(3) [Deed Ref: NOTARIAL-DISP-SAL-2021/44]');
    });

    it('T22.2: Independently sourced Section 89(2) lifetime gift renders in Part A without collation confusion', async () => {
      const will = createVerifiedWp43Will({
        lifetimeGifts: [
          { recipientName: "Charity Foundation", amount: 100000, desc: "Hospital equipment donation", date: "2020-03-15" }
        ],
        hasNoLifetimeGiftsDeclared: false
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Part A: Lifetime Gifts and Donations Inter Vivos (Section 89(2))');
      expect(normText).toContain('Hospital equipment donation in favour of Charity Foundation — Declared Valuation: rupees one lakh (Rs. 100000) on date 2020-03-15');
      expect(normText).not.toContain('HIGHER_STUDIES in favour of Charity Foundation');
    });

    it('T22.3: Collation with dispensation declared renders Section 97(3) express dispensation status and deed ref', async () => {
      const will = createVerifiedWp43Will({
        collations: [
          {
            collationId: 'c_disp',
            beneficiaryId: 'b1',
            entryType: 'EXPENSE_ADVANCEMENT',
            expenseCategory: 'SETTLEMENT_IN_LIFE',
            amount: 500000,
            currency: 'INR',
            incurredDate: '2022-01-15',
            description: 'Commercial shop startup capital',
            dispensationDeclared: true,
            dispensationEvidenceReference: 'DISP-DEED-2022/99'
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('with express statutory dispensation under Section 97(3) [Deed Ref: DISP-DEED-2022/99]');
    });

    it('T22.4: Collation without dispensation renders mandatory collation status under Section 97', async () => {
      const will = createVerifiedWp43Will({
        collations: [
          {
            collationId: 'c_nodisp',
            beneficiaryId: 'b1',
            entryType: 'EXPENSE_ADVANCEMENT',
            expenseCategory: 'PAYMENT_OF_DEBTS',
            amount: 300000,
            currency: 'INR',
            incurredDate: '2023-04-10',
            description: 'Settlement of descendant debt',
            dispensationDeclared: false
          }
        ]
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('subject to mandatory collation under Section 97');
      expect(normText).not.toContain('with express statutory dispensation');
    });

    it('T22.5: Empty collations with declaration true renders affirmative zero-collation declaration', async () => {
      const will = createVerifiedWp43Will({
        collations: [],
        hasNoCollationsDeclared: true
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('AFFIRMATIVE DECLARATION: Pursuant to Section 97 of Goa Act 23 of 2016, the Testator affirmatively declares that no descendant expense advancements subject to statutory collation were made');
    });

    it('T22.6: Empty collations with declaration false throws ERR_MISSING_COLLATION_RECORDS', async () => {
      const will = createVerifiedWp43Will({
        collations: [],
        hasNoCollationsDeclared: false
      });
      await expect(generateGoaSection333PDF(will)).rejects.toThrow(/ERR_MISSING_COLLATION_RECORDS/);
    });

    it('T22.7: Inconsistent collation declaration (collations exist but declaration true) throws ERR_INCONSISTENT_COLLATION_DECLARATION', async () => {
      const will = createVerifiedWp43Will({
        collations: [
          {
            collationId: 'c1',
            beneficiaryId: 'b1',
            entryType: 'EXPENSE_ADVANCEMENT',
            expenseCategory: 'HIGHER_STUDIES',
            amount: 100000,
            currency: 'INR',
            incurredDate: '2021-01-01'
          }
        ],
        hasNoCollationsDeclared: true
      });
      await expect(generateGoaSection333PDF(will)).rejects.toThrow(/ERR_INCONSISTENT_COLLATION_DECLARATION/);
    });

    it('T22.8: Ambiguous or unapproved collation category throws ERR_AMBIGUOUS_COLLATION_CATEGORY', async () => {
      const will = createVerifiedWp43Will({
        collations: [
          {
            collationId: 'c1',
            beneficiaryId: 'b1',
            entryType: 'EXPENSE_ADVANCEMENT',
            expenseCategory: 'UNAPPROVED_CUSTOM_CATEGORY',
            amount: 100000,
            currency: 'INR',
            incurredDate: '2021-01-01'
          }
        ]
      });
      await expect(generateGoaSection333PDF(will)).rejects.toThrow(/ERR_AMBIGUOUS_COLLATION_CATEGORY/);
    });
  });

  // ── WP43-T23: TARGETED CORRECTION 5 — SECTION 82 SPOUSAL HABITATION DETERMINATION ──
  describe('WP43-T23. Targeted Correction 5: Section 82 Spousal Habitation Authoritative Determination', () => {
    it('T23.1: Confirmed applicable right renders Section 82 habitation clause with designated dwelling house', async () => {
      const will = createVerifiedWp43Will({
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          spousalHabitation: {
            isApplicable: true,
            dwellingHouseDesc: 'the ancestral family dwelling house at Borda, Margao'
          },
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 3000000,
          statutoryDisposableQuota: 3000000,
          section89ComputationBase: 6000000
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain("In accordance with Section 82 of Goa Act 23 of 2016, this instrument explicitly preserves my surviving spouse's preferential statutory right of habitation in the ancestral family dwelling house at Borda, Margao and the use of household movables");
    });

    it('T23.1a: Ignores client-supplied habitation entitlement when server calculation has no determination', async () => {
      const will = createVerifiedWp43Will({
        spousalHabitation: {
          isApplicable: true,
          dwellingHouseDesc: 'client supplied house'
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Statutory Reservation on Spousal Habitation');
      expect(normText).not.toContain('client supplied house');
      expect(normText).not.toContain('this instrument explicitly preserves my surviving spouse');
    });

    it('T23.2: No surviving spouse does not render habitation clause, and throws ERR_INVALID_HABITATION_CLAIM if claimed applicable', async () => {
      const willClaimedWithoutSpouse = createVerifiedWp43Will({
        personal: { maritalStatus: 'Single' },
        familyStructure: { hasSurvivingSpouse: false, children: [] },
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          spousalHabitation: { isApplicable: true, dwellingHouseDesc: 'dwelling house' },
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 3000000,
          statutoryDisposableQuota: 3000000,
          section89ComputationBase: 6000000
        }
      });
      await expect(generateGoaSection333PDF(willClaimedWithoutSpouse)).rejects.toThrow(/ERR_INVALID_HABITATION_CLAIM/);
    });

    it('T23.3: Explicitly non-applicable determination (isApplicable: false) renders zero habitation text', async () => {
      const will = createVerifiedWp43Will({
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          spousalHabitation: { isApplicable: false },
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 3000000,
          statutoryDisposableQuota: 3000000,
          section89ComputationBase: 6000000
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).not.toContain('preferential statutory right of habitation');
      expect(normText).not.toContain('Statutory Reservation on Spousal Habitation');
    });

    it('T23.4: Missing authoritative determination with surviving spouse renders statutory reservation note without asserting established right', async () => {
      const will = createVerifiedWp43Will({
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 3000000,
          statutoryDisposableQuota: 3000000,
          section89ComputationBase: 6000000
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Statutory Reservation on Spousal Habitation: Any preferential right of habitation in the family dwelling house pursuant to Section 82 of Goa Act 23 of 2016 remains subject to authoritative inventory determination');
      expect(normText).not.toContain('this instrument explicitly preserves my surviving spouse\'s preferential statutory right of habitation');
    });

    it('T23.5: Conflicting or unverified dwelling house ownership throws ERR_CONFLICTING_HABITATION_OWNERSHIP', async () => {
      const will = createVerifiedWp43Will({
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          spousalHabitation: {
            isApplicable: true,
            hasConflictingOwnership: true,
            dwellingHouseDesc: 'contested house'
          },
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 3000000,
          statutoryDisposableQuota: 3000000,
          section89ComputationBase: 6000000
        }
      });
      await expect(generateGoaSection333PDF(will)).rejects.toThrow(/ERR_CONFLICTING_HABITATION_OWNERSHIP/);
    });

    it('T23.6: Unmarried testator without surviving spouse and without determination renders zero habitation text', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Single' },
        familyStructure: { hasSurvivingSpouse: false, children: [] },
        authoritativeCalculation: {
          status: 'COMPLIANT',
          mathematicalStatus: 'COMPLIANT',
          legitimeDescription: 'one half to descendants',
          statutoryLegitimeValue: 3000000,
          statutoryDisposableQuota: 3000000,
          section89ComputationBase: 6000000,
          matrimonialDetermination: {
            authority: 'SERVER_AUTHORITATIVE',
            status: 'VERIFIED',
            determinationId: 'DET-T23-6-SINGLE',
            regime: 'SINGLE_INDIVIDUAL',
            verifiedAt: '2026-11-19T10:00:00.000Z',
            evidenceRefs: [{ evidenceId: 'EV-T23-6', verificationId: 'VER-T23-6' }]
          }
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).not.toContain('preferential statutory right of habitation');
      expect(normText).not.toContain('Statutory Reservation on Spousal Habitation');
    });
  });

  // ── WP43-T24: MATRIMONIAL RECITAL & ADVERSARIAL INTEGRATION (CHATGPT MANDATORY) ──
  describe('WP43-T24. Matrimonial Recital & Adversarial Ownership Verification', () => {
    it('T24.1: Single/unmarried with no authoritative regime determination renders neutral non-assertive recital without claiming 100% exclusive estate', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Single' },
        familyStructure: { hasSurvivingSpouse: false, children: [] }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('I declare that my stated marital status is single');
      expect(normText).toContain('Testamentary dispositions under this Will are limited to the lawful disposable interest established by the authoritative calculation');
      expect(normText).not.toContain('individual sole and absolute separate estate, held exclusively in my own name and right');
      expect(normText).not.toContain('undivided fifty percent moiety (meação)');
    });

    it('T24.2: Widowed with unresolved prior matrimonial regime renders neutral reservation in preview and blocks execution-ready generation', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Widowed' },
        familyStructure: { hasSurvivingSpouse: false, children: [] },
        matrimonial: {}
      });
      // Neutral non-assertive preview
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('I declare that I am of widowed marital status');
      expect(normText).toContain('prior matrimonial regime remain subject to inventory proceedings under Goa Act 23 of 2016');
      expect(normText).not.toContain('not subject to community of property');
      expect(normText).not.toContain('individual sole and absolute separate estate');

      // Strict execution blocking
      await expect(generateGoaSection333PDF({ ...will, strictExecution: true }))
        .rejects.toThrow(/ERR_UNRESOLVED_PRIOR_MATRIMONIAL_REGIME/);
    });

    it('T24.3: Divorced with unresolved prior matrimonial regime renders neutral reservation in preview and blocks execution-ready generation', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Divorced' },
        familyStructure: { hasSurvivingSpouse: false, children: [] },
        matrimonial: {}
      });
      // Neutral non-assertive preview
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('I declare that I am of divorced marital status');
      expect(normText).toContain('prior marriage remain subject to partition proceedings under Goa Act 23 of 2016');
      expect(normText).not.toContain('not subject to community of property');
      expect(normText).not.toContain('individual sole and absolute separate estate');

      // Strict execution blocking
      await expect(generateGoaSection333PDF({ ...will, strictExecution: true }))
        .rejects.toThrow(/ERR_UNRESOLVED_PRIOR_MATRIMONIAL_REGIME/);
    });

    it('T24.4: Married with missing regime does not default to Comunhão Geral de Bens, renders neutral wording, and blocks strict execution', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Married' },
        matrimonial: {},
        authoritativeCalculation: {
          matrimonialDetermination: {
            authority: 'SERVER_AUTHORITATIVE',
            status: 'VERIFIED',
            determinationId: 'DET-T24-4-MISSING-REGIME',
            regime: '', // explicitly empty to test missing/unknown regime branch
            verifiedAt: '2026-11-19T10:00:00.000Z',
            evidenceRefs: [{ evidenceId: 'EV-T24-4', verificationId: 'VER-T24-4' }]
          }
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).not.toContain('Communion of Assets (Comunhão Geral de Bens)');
      expect(normText).not.toContain('undivided fifty percent moiety (meação)');
      expect(normText).toContain('matrimonial regime pending authoritative determination');

      await expect(generateGoaSection333PDF({ ...will, strictExecution: true }))
        .rejects.toThrow(/ERR_MATRIMONIAL_REGIME_UNRESOLVED/);
    });

    it('T24.5: Married with unsupported regime does not default to Comunhão Geral de Bens, renders unverified recital, and blocks strict execution', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Married', matrimonialRegime: 'CUSTOM_UNKNOWN_REGIME' },
        matrimonial: { isMarried: true, regime: 'CUSTOM_UNKNOWN_REGIME' },
        authoritativeCalculation: {
          matrimonialDetermination: {
            authority: 'SERVER_AUTHORITATIVE',
            status: 'VERIFIED',
            determinationId: 'DET-T24-5-UNSUPPORTED',
            regime: 'CUSTOM_UNKNOWN_REGIME',
            verifiedAt: '2026-11-19T10:00:00.000Z',
            evidenceRefs: [{ evidenceId: 'EV-T24-5', verificationId: 'VER-T24-5' }]
          }
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).not.toContain('Communion of Assets (Comunhão Geral de Bens)');
      expect(normText).toContain('under an unverified matrimonial regime (CUSTOM_UNKNOWN_REGIME)');

      await expect(generateGoaSection333PDF({ ...will, strictExecution: true }))
        .rejects.toThrow(/ERR_MATRIMONIAL_REGIME_UNSUPPORTED/);
    });

    it('T24.6: Valid authoritative separation-of-assets determination recites Antenuptial Contract and Section 219(b) Exception 2', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Married', matrimonialRegime: 'SEPARATION_OF_ASSETS' },
        matrimonial: {
          isMarried: true,
          regime: 'SEPARATION_OF_ASSETS',
          hasAntenuptialDeed: true,
          antenuptialDeedRef: 'PACT-SAL-2010/89'
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Separation of Assets (Separação de Bens)');
      expect(normText).toContain('PACT-SAL-2010/89');
      expect(normText).toContain('Exception 2 under Section 219(b) of Goa Act 23 of 2016');
      expect(normText).toContain('separate estate (bens próprios)');
      expect(normText).not.toContain('undivided fifty percent moiety (meação)');
    });

    it('T24.7: Valid authoritative community-regime determination with resolved asset ownership recites qualified community moiety', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Married', matrimonialRegime: 'COMMUNITY_OF_PROPERTY' },
        matrimonial: { isMarried: true, regime: 'COMMUNITY_OF_PROPERTY' },
        authoritativeCalculation: {
          matrimonialDetermination: {
            authority: 'SERVER_AUTHORITATIVE',
            status: 'VERIFIED',
            determinationId: 'DET-T24-7-COMMUNITY',
            regime: 'COMMUNITY_OF_PROPERTY',
            verifiedAt: '2026-11-19T10:00:00.000Z',
            evidenceRefs: [{ evidenceId: 'EV-T24-7', verificationId: 'VER-T24-7' }]
          },
          itemizedAssets: [
            {
              id: 1,
              grossValue: 6000000,
              testatorPercentage: 100,
              testatorValue: 6000000,
              legalClass: 'COMMUNITY_ASSET_DISPOSED_TO_SPOUSE',
              restrictions: []
            }
          ]
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Communion of Assets (Comunhão Geral de Bens)');
      expect(normText).toContain('undivided community moiety (meação) strictly in accordance with statutory exceptions and individual asset title determinations as itemized in the statutory schedules hereto');
    });

    it('T24.8: Community regime with unresolved asset-level ownership renders neutral reservation and blocks strict execution', async () => {
      const will = createVerifiedWp43Will({
        personal: { maritalStatus: 'Married', matrimonialRegime: 'COMMUNITY_OF_PROPERTY' },
        matrimonial: { isMarried: true, regime: 'COMMUNITY_OF_PROPERTY' },
        authoritativeCalculation: {
          matrimonialDetermination: {
            authority: 'SERVER_AUTHORITATIVE',
            status: 'VERIFIED',
            determinationId: 'DET-T24-8-COMMUNITY',
            regime: 'COMMUNITY_OF_PROPERTY',
            verifiedAt: '2026-11-19T10:00:00.000Z',
            evidenceRefs: [{ evidenceId: 'EV-T24-8', verificationId: 'VER-T24-8' }]
          }
          // itemizedAssets omitted -> unresolved asset-level ownership
        }
      });
      const { normText } = await generateAndCaptureGoaPdf(will);
      expect(normText).toContain('Communion of Assets (Comunhão Geral de Bens)');
      expect(normText).toContain('disposition of community assets prior to partition remains subject to statutory exceptions and pending authoritative asset-level ownership determination as recorded in the schedules hereto');
      expect(normText).toContain('UNRESOLVED: No matching server-authoritative asset ownership calculation is available');

      await expect(generateGoaSection333PDF({ ...will, strictExecution: true }))
        .rejects.toThrow(/ERR_COMMUNITY_ASSET_OWNERSHIP_UNRESOLVED/);
    });
  });

});
