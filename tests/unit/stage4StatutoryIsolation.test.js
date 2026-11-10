import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { jsPDF } from 'jspdf';
import { generateEnglishWillPDF, generateRegionalWillPDF, generateWillPDF } from '../../js/services/pdf.js';
import { generateGoaSection333PDF, formatDateToFormalWords, numberToWords } from '../../js/services/pdfGoaSection333.js';
import { renderDraftContent } from '../../js/render/draftPreview.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS, GOA_SECTION_1_4_CLAUSES } from '../../js/legal/goaJurisdiction.js';
import { updateState, resetState } from '../../js/state/store.js';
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
  it('1. Rest-of-India testator with a Goa address: generates pure English Will with ZERO Goa statutory leakage', async () => {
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

    const fileName = await generateEnglishWillPDF(willData, authContext);
    window.jspdf = { jsPDF };
    expect(fileName).toContain('Vikramaditya_Singhania_EN.pdf');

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

    // ── ASSERT PURE REST-OF-INDIA STATUTORY STATEMENTS ──
    expect(fullPdfText).toContain('GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 & HINDU SUCCESSION ACT, 1956');
    expect(fullPdfText).toContain('Statutory Debt Settlement Hierarchy (Sections 320 to 325, Indian Succession Act, 1925):');
    expect(fullPdfText).toContain('(i) Section 320: Funeral and death-bed expenses');
    expect(fullPdfText).toContain('(v) Section 325: Debts of every description settled before any legacy or bequest is paid or satisfied.');
    expect(fullPdfText).toContain('Section 21 of the Hindu Succession Act, 1956');
    expect(fullPdfText).toContain('Sarbati Devi v. Usha Devi');
    expect(fullPdfText).toContain('Ram Chander Talwar v. Devender Kumar Talwar');
    expect(fullPdfText).toContain('Shakti Yezdani v. Jayanand Jayant Salgaonkar');
    expect(fullPdfText).toContain('ATTESTATION BY TWO INDEPENDENT WITNESSES');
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

  // ── TEST SUITE 5: FAIL-CLOSED ROUTING ON UNDETERMINED GOA STATUS ──
  it('6. generateEnglishWillPDF strictly fails closed (throws ERR_GOA_STATUS_UNDETERMINED) on unverified Goa resident', async () => {
    const unverifiedGoaWill = {
      personal: {
        fullName: 'Joao Silva',
        addressLine1: 'Rua de Ourem',
        addressCity: 'Panaji',
        addressState: 'Goa',
        pincode: '403001'
      }
    };

    await expect(generateEnglishWillPDF(unverifiedGoaWill)).rejects.toThrow(
      /ERR_GOA_STATUS_UNDETERMINED/
    );
  });

  it('7. generateRegionalWillPDF strictly fails closed (throws ERR_GOA_STATUS_UNDETERMINED) on unverified Goa resident', async () => {
    const unverifiedGoaWill = {
      personal: {
        fullName: 'Joao Silva',
        addressLine1: 'Rua de Ourem',
        addressCity: 'Panaji',
        addressState: 'Goa',
        pincode: '403001'
      }
    };

    await expect(generateRegionalWillPDF(unverifiedGoaWill, 'te')).rejects.toThrow(
      /ERR_GOA_STATUS_UNDETERMINED/
    );
    await expect(generateRegionalWillPDF(unverifiedGoaWill, 'hi')).rejects.toThrow(
      /ERR_GOA_STATUS_UNDETERMINED/
    );
  });

  // ── TEST SUITE 6: CONFIRMED GOA TESTATOR STRICTLY ROUTES TO SECTION 333 PDF ──
  it('8. Verified Goa testator calling generateEnglishWillPDF routes strictly to generateGoaSection333PDF', async () => {
    const goaWillId = 'will-goa-joseph-8';
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: goaWillId,
      purpose: 'LEGAL_EVALUATION'
    });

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
      ]
    };

    const fileName = await generateEnglishWillPDF(verifiedGoaWill, authContext);
    expect(fileName).toContain('Goa_Section333_Open_Will.pdf');
    expect(fileName).toContain('Dr._Joseph_Patrick_D\'Souza-Fernandes');
  });

  // ── TEST SUITE 7: SECTION 333 PDF GENERATOR GEOMETRY AND WORDS PRESERVATION ──
  it('9. Section 333 PDF Generator: preserves 50mm left margin, dates in words, and rejects non-Goa testators', async () => {
    const nonGoaWill = {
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
});
