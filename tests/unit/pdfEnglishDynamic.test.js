/**
 * SmartWill India — Stage 4.2C Dynamic English / Rest-of-India PDF Integration
 * Test Suite: tests/unit/pdfEnglishDynamic.test.js
 *
 * Verifies observable behavioral criteria for Phase 1:
 * 1. Valid jsPDF generation for eligible non-Goa testator
 * 2. Dynamic pagination calculations and _smartwillLayoutResult metrics
 * 3. Unexecuted draft watermark stamped on every page
 * 4. Accurate "Page X of Y" and initial boxes on every page
 * 5. HeaderBlock lookahead preventing orphaned section headings
 * 6. Non-splittable CompoundBlock keeping execution and attestation together
 * 7. Multi-asset dynamic pagination across 3+ pages without truncation
 * 8. Strict fail-closed on confirmed Goa resident (Goa Act 23 of 2016)
 * 9. Strict fail-closed on GOA_APPLICABLE status
 * 10. Strict fail-closed on undetermined Goa status (ERR_GOA_STATUS_UNDETERMINED)
 * 11. Strict fail-closed on missing/placeholder place of birth
 * 12. Strict fail-closed on server context carrying Goa status
 * 13. Rejection of missing testator full name (ERR_MISSING_TESTATOR_PARTICULARS)
 * 14. Religion alone does not select Muslim personal-law recitals
 * 15. Religion alone does not select Christian/Parsi statutory recitals
 * 16. User-declared asset share rendered without government title claims
 * 17. Spouse lifetime residence covenant when immovable + spouse + children exist
 * 18. Omission of spouse residence covenant when no immovable property exists
 * 19. Securities valuation & equalization rules when securities + multiple beneficiaries exist
 * 20. Institutional nominations framework (Insurance Act Sec 39(7) & Supreme Court precedents)
 * 21. Statutory debts priority hierarchy under Sections 320–328 ISA
 * 22. Minor beneficiary testamentary trust provisions when minor exists
 * 23. Alternate executor appointment particulars rendered
 * 24. Zero mutation of input willData object
 * 25. Binary PDF buffer format validation (%PDF- header and %%EOF trailer)
 * 26. Positional authContext parameter acceptance & verification
 * 27. Positional authContext fail-closed on GOA_APPLICABLE
 * 28. Positional authContext fail-closed on snapshotHash mismatch
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { jsPDF } from 'jspdf';
import { HeaderBlock, CompoundBlock } from '../../js/services/pdfLayoutEngine.js';
import {
  generateEnglishWillPDFDynamic,
  validateEnglishWillJurisdiction,
  buildEnglishWillBlockTree,
  formatIndianDob,
  formatCleanAddress,
  formatBeneficiaryShare,
  getAssetDisplay
} from '../../js/services/pdfEnglish.js';
import { JURISDICTION_STATUS } from '../../js/legal/goaJurisdiction.js';
import {
  createTestAuthContext,
  createTrustedServerEvidenceFixture
} from '../fixtures/testEvidenceFixtures.js';

describe('Stage 4.2C: Dynamic English Will PDF Generator (Phase 1)', () => {
  const testUid = 'usr_roi_test_001';
  const testWillId = 'will_roi_test_001';

  // Helper to create a valid server-verified Rest-of-India fixture
  const createStandardWillFixture = () => {
    const authContext = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    const snapshotHash = 'a'.repeat(64);
    authContext.claims.snapshotHash = snapshotHash;

    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: testWillId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-HYD-1975/089',
      issuingAuthority: 'Tehsildar Office of Hyderabad Urban',
      issueDate: '1975-01-15',
      verifiedParties: 'Parents Rajesh & Sunita Singhania',
      reviewerRole: 'ADVOCATE',
      enrollmentNumber: 'TS/456/1998',
      verifiedBy: 'Advocate V. K. Rao, Bar Council of Telangana',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-HYD-1',
        evidenceId: 'ev-roi-hyd-1',
        statutoryFact: 'REST_OF_INDIA_DOMICILE',
        reviewerEnrollment: 'TS/456/1998'
      }
    });

    return {
      willId: testWillId,
      snapshotHash,
      authenticatedServerContext: authContext,
      personal: {
        fullName: 'Vikramaditya Singhania',
        gender: 'Male',
        fatherName: 'Rajesh Singhania',
        motherName: 'Sunita Singhania',
        dob: '1975-08-15',
        pob: 'Hyderabad, Telangana',
        religion: 'Hindu',
        addressLine1: 'Villa 14, Jubilee Hills',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500033',
        govtIdType: 'Aadhaar',
        govtIdDigits: '8912',
        parentsRestOfIndiaEvidence: parentsRoiEvidence,
        authenticatedServerContext: authContext
      },
      executor: {
        name: 'Anand Vardhan',
        relation: 'Brother-in-law',
        fatherName: 'Shri Mohan Vardhan',
        age: 48,
        address: 'Plot 42, Road No 10, Banjara Hills, Hyderabad'
      },
      beneficiaries: [
        { id: 1, name: 'Sunita Singhania', relation: 'Spouse', idType: 'PAN Card', idDigits: '991A' },
        { id: 2, name: 'Aarav Singhania', relation: 'Son', idType: 'Aadhaar', idDigits: '1122' }
      ],
      residuary: {
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      },
      assets: [
        {
          id: 'asset-1',
          type: 'Immovable Property',
          desc: 'Residential Villa No. 14, Jubilee Hills, Hyderabad',
          value: '35000000',
          ownershipPercentage: 100,
          allocations: [{ beneficiaryId: 1, percentage: 100 }]
        },
        {
          id: 'asset-2',
          type: 'Bank Account / FD',
          desc: 'State Bank of India Fixed Deposit Account',
          details: { bankName: 'State Bank of India', accountNumber: '30998877661' },
          value: '5000000',
          ownershipPercentage: 100,
          allocations: [{ beneficiaryId: 2, percentage: 100 }]
        }
      ],
      witnesses: [
        { name: 'Dr. Ashok Mehta', fatherName: 'Shri Ramesh Mehta', age: 58, address: 'Road No 2, Banjara Hills' },
        { name: 'Suresh Nambiar', fatherName: 'Shri K. Nambiar', age: 52, address: 'High Court Road, Hyderabad' }
      ]
    };
  };

  // Subclass jsPDF to capture all text strings rendered
  class SpyingJsPDF extends jsPDF {
    constructor(...args) {
      super(...args);
      this.__capturedTexts = [];
      const origText = this.text.bind(this);
      this.text = (text, x, y, options) => {
        if (Array.isArray(text)) {
          this.__capturedTexts.push(...text);
        } else if (text !== undefined && text !== null) {
          this.__capturedTexts.push(String(text));
        }
        return origText(text, x, y, options);
      };
    }
  }

  let originalJspdf;
  beforeEach(() => {
    originalJspdf = globalThis.window?.jspdf;
    if (!globalThis.window) globalThis.window = {};
    globalThis.window.jspdf = { jsPDF: SpyingJsPDF };
  });

  afterEach(() => {
    if (globalThis.window) {
      globalThis.window.jspdf = originalJspdf;
    }
  });

  const captureRenderedTexts = async (willData) => {
    const doc = await generateEnglishWillPDFDynamic(willData);
    return { doc, capturedTexts: doc.__capturedTexts || [] };
  };

  // ── TEST 1: VALID GENERATION ──────────────────────────────
  it('1. generates valid jsPDF instance for eligible Rest-of-India Hindu testator', async () => {
    const willData = createStandardWillFixture();
    const doc = await generateEnglishWillPDFDynamic(willData);

    expect(doc).toBeDefined();
    expect(typeof doc.output).toBe('function');
    expect(typeof doc.getNumberOfPages).toBe('function');
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
    expect(doc._smartwillLayoutResult).toBeDefined();
  });

  // ── TEST 2: DYNAMIC PAGINATION METRICS ─────────────────────
  it('2. dynamic pagination calculates accurate total pages and populates _smartwillLayoutResult metrics', async () => {
    const willData = createStandardWillFixture();
    const doc = await generateEnglishWillPDFDynamic(willData);

    const layout = doc._smartwillLayoutResult;
    expect(layout).toBeDefined();
    expect(layout.totalPages).toBe(doc.getNumberOfPages());
    expect(typeof layout.pageFirstLineY).toBe('object');
    expect(typeof layout.pageLastLineY).toBe('object');
    expect(layout.pageFirstLineY[1]).toBeDefined();
    expect(layout.pageLastLineY[1]).toBeDefined();
    expect(layout.plan).toBeDefined();
    expect(layout.plan.pages.length).toBe(doc.getNumberOfPages());
  });

  // ── TEST 3: UNEXECUTED WATERMARK ON EVERY PAGE ─────────────
  it('3. stamps unexecuted draft watermark on every page via beforePageRender', async () => {
    const willData = createStandardWillFixture();
    const { doc, capturedTexts } = await captureRenderedTexts(willData);

    const watermarkStr = "DRAFT - UNEXECUTED TESTAMENTARY INSTRUMENT UNDER INDIAN SUCCESSION ACT, 1925";
    const watermarkOccurrences = capturedTexts.filter(t => t.includes(watermarkStr));
    expect(watermarkOccurrences.length).toBe(doc.getNumberOfPages());
  });

  // ── TEST 4: RUNNING FOOTER ON EVERY PAGE ──────────────────
  it('4. stamps accurate "Page X of Y" and initial boxes on every page via afterPageRender', async () => {
    const willData = createStandardWillFixture();
    const { doc, capturedTexts } = await captureRenderedTexts(willData);

    const totalPages = doc.getNumberOfPages();
    for (let p = 1; p <= totalPages; p++) {
      expect(capturedTexts).toContain(`Page ${p} of ${totalPages}`);
    }

    const testatorInitialOccurrences = capturedTexts.filter(t => t.includes("Testator Initial: [ _______ ]"));
    expect(testatorInitialOccurrences.length).toBe(totalPages);
  });

  // ── TEST 5: ORPHAN HEADING SUPPRESSION ────────────────────
  it('5. section headings use HeaderBlock with keepWithNext lookahead, preventing orphaned headings', async () => {
    const willData = createStandardWillFixture();
    const doc = await generateEnglishWillPDFDynamic(willData);

    const plan = doc._smartwillLayoutResult.plan;
    expect(plan).toBeDefined();

    const config = plan.config;
    const blocks = buildEnglishWillBlockTree(willData, doc, config);

    const headerBlocks = blocks.filter(b => b instanceof HeaderBlock);
    expect(headerBlocks.length).toBeGreaterThanOrEqual(3);

    headerBlocks.forEach(hb => {
      expect(hb.minNextHeight).toBeGreaterThanOrEqual(15);
    });
  });

  // ── TEST 6: ATOMIC EXECUTION BLOCK INTEGRITY ───────────────
  it('6. atomic execution block keeps Testator signature, LTI box, and dual witness boxes together', async () => {
    const willData = createStandardWillFixture();
    const doc = await generateEnglishWillPDFDynamic(willData);

    const plan = doc._smartwillLayoutResult.plan;
    const config = plan.config;
    const blocks = buildEnglishWillBlockTree(willData, doc, config);

    const lastBlock = blocks[blocks.length - 1];
    expect(lastBlock instanceof CompoundBlock).toBe(true);
    expect(lastBlock.isSplittable).toBe(false);

    const pages = plan.pages;
    const lastPageBlocks = pages[pages.length - 1];
    const lastPageCompoundBlocks = lastPageBlocks.filter(b => b instanceof CompoundBlock);
    const executionElement = lastPageCompoundBlocks[lastPageCompoundBlocks.length - 1];
    expect(executionElement).toBeDefined();
    expect(executionElement).toBe(lastPageBlocks[lastPageBlocks.length - 1]);
    expect(executionElement.isSplittable).toBe(false);
  });

  // ── TEST 7: MULTI-ASSET DYNAMIC PAGINATION ─────────────────
  it('7. multi-asset testator with extensive schedules dynamically paginates across 3+ pages without truncation', async () => {
    const willData = createStandardWillFixture();
    for (let i = 3; i <= 10; i++) {
      willData.assets.push({
        id: `asset-${i}`,
        type: i % 2 === 0 ? 'Commercial Shop' : 'Fixed Deposit Account',
        desc: `Investment Portfolio Item #${i} situated at Metro Commercial Enclave, Hyderabad`,
        value: String(i * 1000000),
        ownershipPercentage: 100,
        allocations: [{ beneficiaryId: 1, percentage: 50 }, { beneficiaryId: 2, percentage: 50 }]
      });
    }

    const doc = await generateEnglishWillPDFDynamic(willData);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);

    const totalPages = doc.getNumberOfPages();
    const layout = doc._smartwillLayoutResult;
    expect(layout.totalPages).toBe(totalPages);
  });

  // ── TEST 8: STRICT FAIL-CLOSED ON CONFIRMED GOA RESIDENT ───
  it('8. strictly fails closed when testator is confirmed Goa resident under Goa Act 23 of 2016', async () => {
    const willData = createStandardWillFixture();
    delete willData.personal.parentsRestOfIndiaEvidence;
    willData.personal.pob = 'Margao, Goa';
    willData.personal.hasAncestralGoaOrigins = true;
    willData.personal.parentsPortugueseRegime = true;
    willData.personal.parentsCivilCodeEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: testWillId,
      documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
      documentRef: 'GOA-REG-MARGAO-1950/112',
      issuingAuthority: 'Civil Registrar Office of Salcete (Margao)',
      issueDate: '1950-06-12',
      verifiedParties: 'Parents Rajesh & Sunita Singhania',
      reviewerRole: 'SPECIAL_NOTARY',
      enrollmentNumber: 'GOA/NOT/2005/78',
      verifiedBy: 'Advocate-Notary Maria Costa',
      claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_REGIME',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-GOA-MAR-1',
        evidenceId: 'ev-goa-mar-1',
        statutoryFact: 'PORTUGUESE_CIVIL_CODE_REGIME',
        reviewerEnrollment: 'GOA/NOT/2005/78'
      }
    });

    await expect(
      generateEnglishWillPDFDynamic(willData)
    ).rejects.toThrow('ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA');
  });

  // ── TEST 9: STRICT FAIL-CLOSED ON GOA_APPLICABLE STATUS ───
  it('9. strictly fails closed when testator jurisdiction status is GOA_APPLICABLE', () => {
    const willData = createStandardWillFixture();
    willData.authenticatedServerContext.claims.jurisdictionStatus = JURISDICTION_STATUS.GOA_APPLICABLE;

    expect(() => {
      validateEnglishWillJurisdiction(willData, willData.authenticatedServerContext);
    }).toThrow('ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA');
  });

  // ── TEST 10: STRICT FAIL-CLOSED ON UNDETERMINED GOA STATUS ─
  it('10. strictly fails closed when testator has undetermined Goa status (ERR_GOA_STATUS_UNDETERMINED)', async () => {
    const willData = createStandardWillFixture();
    delete willData.personal.parentsRestOfIndiaEvidence;

    await expect(
      generateEnglishWillPDFDynamic(willData)
    ).rejects.toThrow('ERR_GOA_STATUS_UNDETERMINED');
  });

  // ── TEST 11: FAIL-CLOSED ON MISSING PLACE OF BIRTH ────────
  it('11. strictly fails closed when place of birth is missing or placeholder (Section 1(4) unconfirmed)', async () => {
    const willData = createStandardWillFixture();
    willData.personal.pob = '';

    await expect(
      generateEnglishWillPDFDynamic(willData)
    ).rejects.toThrow('ERR_GOA_STATUS_UNDETERMINED');
  });

  // ── TEST 12: FAIL-CLOSED ON SERVER CONTEXT GOA STATUS ─────
  it('12. strictly fails closed when authenticated server context carries Goa jurisdiction status', async () => {
    const willData = createStandardWillFixture();
    willData.authenticatedServerContext.claims.jurisdictionStatus = 'GOA_APPLICABLE';

    await expect(
      generateEnglishWillPDFDynamic(willData)
    ).rejects.toThrow('ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA');
  });

  // ── TEST 13: REJECTION OF MISSING TESTATOR NAME ───────────
  it('13. missing testator full name throws ERR_MISSING_TESTATOR_PARTICULARS without dummy substitution', async () => {
    const willData = createStandardWillFixture();
    willData.personal.fullName = '';

    await expect(
      generateEnglishWillPDFDynamic(willData)
    ).rejects.toThrow('ERR_MISSING_TESTATOR_PARTICULARS');
  });

  // ── TEST 14: MUSLIM PERSONAL LAW RECITALS ─────────────────
  it('14. does not select Muslim personal-law recitals from religion alone', async () => {
    const willData = createStandardWillFixture();
    willData.personal.religion = 'Muslim';

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).not.toContain("applicable principles of Muslim testamentary law");
    expect(allText).not.toContain("one-third rule");
    expect(allText.toLowerCase()).toContain("personal law and succession law applicable to the testator");
  });

  // ── TEST 15: CHRISTIAN / PARSI PART VI RECITALS ───────────
  it('15. does not select Christian/Parsi statutory recitals from religion alone', async () => {
    const willData = createStandardWillFixture();
    willData.personal.religion = 'Christian';

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).not.toContain("applicable provisions of Part VI of the Indian Succession Act, 1925");
    expect(allText).not.toContain("capacity, execution, attestation and bequest provisions");
    expect(allText.toLowerCase()).toContain("personal law and succession law applicable to the testator");
  });

  // ── TEST 16: USER-DECLARED ASSET SHARES ───────────────────
  it('16. renders user-declared asset ownership share without claiming verified government title', async () => {
    const willData = createStandardWillFixture();
    willData.assets[0].ownershipPercentage = 50;

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).toContain("[Testator-declared share: 50%; not independently title-verified]");
    expect(allText).toContain("not a verification of title or ownership");
    expect(allText).not.toContain("GOVERNMENT_CERTIFIED_TITLE");
  });

  // ── TEST 17: SPOUSE LIFETIME RESIDENCE COVENANT ───────────
  it('17. renders spouse lifetime residence clause when immovable property and spouse + non-spouse beneficiaries exist', async () => {
    const willData = createStandardWillFixture();
    willData.assets[0].type = 'Residential Apartment';
    willData.assets[0].allocations = [{ beneficiaryId: 2, percentage: 100 }];

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).toContain("Special Protective Covenants & Lifetime Residence Safeguard for Spouse:");
    expect(allText).toContain("Undisturbed Exclusive Lifetime Right of Residence");
    expect(allText).toContain("Sections 332-333 ISA");
  });

  // ── TEST 18: OMISSION OF SPOUSE RESIDENCE WHEN NO IMMOVABLE
  it('18. omits spouse residence clause when no immovable property exists', async () => {
    const willData = createStandardWillFixture();
    willData.assets = [
      {
        id: 'asset-fd',
        type: 'Bank Fixed Deposit',
        desc: 'SBI FD Account No 12345',
        value: '1000000',
        ownershipPercentage: 100,
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      }
    ];

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).not.toContain("Special Protective Covenants & Lifetime Residence Safeguard for Spouse:");
  });

  // ── TEST 19: SECURITIES EQUALIZATION RULES ────────────────
  it('19. renders securities valuation and equalization rules when securities and multiple beneficiaries exist', async () => {
    const willData = createStandardWillFixture();
    willData.assets.push({
      id: 'asset-shares',
      type: 'Shares / Demat Portfolio',
      desc: 'HDFC Securities Demat Account #99112233',
      value: '2500000',
      ownershipPercentage: 100,
      allocations: [{ beneficiaryId: 1, percentage: 50 }, { beneficiaryId: 2, percentage: 50 }]
    });

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).toContain("Securities Valuation, Transmission, and Equalization Rules:");
    expect(allText).toContain("In-Kind Distribution");
    expect(allText).toContain("Registered Valuer in the IBBI Securities");
  });

  // ── TEST 20: INSTITUTIONAL NOMINATIONS FRAMEWORK ──────────
  it('20. renders institutional nominations framework (Insurance Act Sec 39(7) & Supreme Court precedents)', async () => {
    const willData = createStandardWillFixture();
    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).toContain("Section 39(7) of the Insurance Act, 1938");
    expect(allText).toContain("Sarbati Devi v. Usha Devi (1984 1 SCC 424)");
    expect(allText).toContain("Ram Chander Talwar v. Devender Kumar Talwar (2010 10 SCC 671)");
    expect(allText).toContain("Shakti Yezdani v. Jayanand Jayant Salgaonkar (2023 SCC OnLine SC 1679)");
  });

  // ── TEST 21: STATUTORY DEBTS HIERARCHY ────────────────────
  it('21. renders statutory debts hierarchy pursuant to ISA Sections 320–328', async () => {
    const willData = createStandardWillFixture();
    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).toContain("Settlement of Funeral, Testamentary and Administration Expenses and Enforceable Debts:");
    expect(allText).toContain("does not create or alter any statutory priority");
    expect(allText).not.toContain("Section 320: Funeral and death-bed expenses");
  });

  // ── TEST 22: MINOR TESTAMENTARY TRUST ─────────────────────
  it('22. renders minor beneficiary testamentary trust provisions when minor receives bequest with express trustee', async () => {
    const willData = createStandardWillFixture();
    willData.beneficiaries.push({
      id: 3,
      name: 'Rohan Singhania',
      relation: 'Grandson',
      age: 10,
      isMinor: true
    });
    willData.residuary = {
      allocations: [
        { beneficiaryId: 1, percentage: 70 },
        { beneficiaryId: 3, percentage: 30 }
      ]
    };
    willData.trustees = {
      primaryName: 'Adv. Priya Rao'
    };

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).toContain("Minority Protection & Statutory Capacity Separation");
    expect(allText).toContain("Primary Testamentary Trustee, Adv. Priya Rao");
    expect(allText).toContain("until said minor attains eighteen (18) years of age");
    expect(allText).not.toContain('Indian Trusts Act');
  });

  // ── TEST 23: ALTERNATE EXECUTOR APPOINTMENT ──────────────
  it('23. renders alternate executor appointment when alternate executor particulars are provided', async () => {
    const willData = createStandardWillFixture();
    willData.executor.alternateName = 'Kavita Singhania';
    willData.executor.alternateRelation = 'Sister';
    willData.executor.altFatherName = 'Late Shri Rajesh Singhania';
    willData.executor.altAge = 45;
    willData.executor.altAddress = 'B-12, Green Park, New Delhi';

    const { capturedTexts } = await captureRenderedTexts(willData);

    const allText = capturedTexts.join(' ');
    expect(allText).toContain("Kavita Singhania (Sister)");
    expect(allText).toContain("Alternate Executor");
  });

  // ── TEST 24: STRICT ZERO MUTATION OF INPUT DATA ──────────
  it('24. does not mutate input willData object during generation (strict zero mutation)', async () => {
    const willData = createStandardWillFixture();
    const before = JSON.parse(JSON.stringify(willData));
    const doc = await generateEnglishWillPDFDynamic(willData);
    expect(doc).toBeDefined();
    expect(doc._smartwillLayoutResult).toBeDefined();
    expect(willData).toEqual(before);
  });

  // ── TEST 25: BINARY PDF BUFFER FORMAT VALIDATION ─────────
  it('25. end-to-end binary PDF output verification (%PDF- header and %%EOF trailer)', async () => {
    const willData = createStandardWillFixture();
    const doc = await generateEnglishWillPDFDynamic(willData);

    const arrayBuffer = doc.output('arraybuffer');
    expect(arrayBuffer).toBeDefined();
    expect(arrayBuffer.byteLength).toBeGreaterThan(1000);

    const buffer = Buffer.from(arrayBuffer);
    const headerStr = buffer.subarray(0, 8).toString('ascii');
    expect(headerStr).toContain('%PDF-');

    const trailerStr = buffer.subarray(buffer.length - 64).toString('ascii');
    expect(trailerStr).toContain('%%EOF');
  });

  // ── TEST 26: POSITIONAL AUTHCONTEXT ACCEPTANCE & BINDING ────
  it('26. accepts positional authContext parameter and verifies server context claims', async () => {
    const willData = createStandardWillFixture();
    const explicitAuth = willData.authenticatedServerContext;
    delete willData.authenticatedServerContext;
    delete willData.personal.authenticatedServerContext;

    const doc = await generateEnglishWillPDFDynamic(willData, explicitAuth);
    expect(doc).toBeDefined();
    expect(doc._smartwillLayoutResult).toBeDefined();
  });

  // ── TEST 27: POSITIONAL AUTHCONTEXT FAILS CLOSED ON GOA ────
  it('27. fails closed when positional authContext specifies GOA_APPLICABLE', async () => {
    const willData = createStandardWillFixture();
    const goaAuth = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    goaAuth.claims.snapshotHash = willData.snapshotHash;
    goaAuth.claims.jurisdictionStatus = 'GOA_APPLICABLE';

    await expect(
      generateEnglishWillPDFDynamic(willData, goaAuth)
    ).rejects.toThrow('ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA');
  });

  // ── TEST 28: POSITIONAL AUTHCONTEXT SNAPSHOT HASH MISMATCH ──
  it('28. fails closed when positional authContext has mismatched snapshotHash', async () => {
    const willData = createStandardWillFixture();
    const tamperedAuth = createTestAuthContext({
      userId: testUid,
      willId: testWillId,
      purpose: 'LEGAL_EVALUATION'
    });
    tamperedAuth.claims.snapshotHash = 'f'.repeat(64);
    tamperedAuth.claims.jurisdictionStatus = 'REST_OF_INDIA_APPLICABLE';

    await expect(
      generateEnglishWillPDFDynamic(willData, tamperedAuth)
    ).rejects.toThrow('ERR_SNAPSHOT_HASH_MISMATCH');
  });

  it('29. requires both snapshot hashes and authenticated server claims', async () => {
    const willData = createStandardWillFixture();
    delete willData.snapshotHash;
    await expect(generateEnglishWillPDFDynamic(willData)).rejects.toThrow('ERR_SNAPSHOT_HASH_REQUIRED');
  });

  it('30. does not infer Hindu personal law when religion is missing or personalLaw is untrusted', async () => {
    const willData = createStandardWillFixture();
    delete willData.personal.religion;
    willData.personal.personalLaw = 'SECULAR';
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');
    expect(allText).not.toContain('HINDU SUCCESSION ACT, 1956');
    expect(allText).not.toContain('professing Hindu faith');
    expect(allText).not.toContain('HINDU MINORITY AND GUARDIANSHIP ACT');
    expect(allText.toLowerCase()).toContain('personal law and succession law applicable to the testator');
  });

  it('31. does not map unsupported religion values to Hindu or Christian/Parsi', async () => {
    const willData = createStandardWillFixture();
    willData.personal.religion = 'Other';
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');
    expect(allText).not.toContain('HINDU SUCCESSION ACT, 1956');
    expect(allText).not.toContain('PART VI');
    expect(allText.toLowerCase()).toContain('personal law and succession law applicable to the testator');
  });

  it('32. uses neutral parentage wording without gender inference', async () => {
    const willData = createStandardWillFixture();
    delete willData.personal.gender;
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');
    expect(allText).toContain('child of Rajesh Singhania');
    expect(allText).not.toContain('S/o Rajesh Singhania');
    expect(allText).not.toContain('D/o Rajesh Singhania');
  });

  it('33. labels 100 percent ownership as a testator declaration, not verified title', async () => {
    const willData = createStandardWillFixture();
    willData.assets[0].ownershipPercentage = 100;
    const { capturedTexts } = await captureRenderedTexts(willData);
    expect(capturedTexts.join(' ')).toContain('[Testator-declared share: 100%; not independently title-verified]');
  });

  it('34. does not invent an execution place or year', async () => {
    const willData = createStandardWillFixture();
    delete willData.personal.executionPlace;
    delete willData.executionPlace;
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');
    expect(allText).toContain('executed at ____________________, India');
    expect(allText).toContain('on this _____ day of ____________, 20____');
    expect(allText).not.toContain('on this _____ day of ____________, 2026');
  });

  it('35. states the Section 67 bequest consequence without disqualifying attestation', async () => {
    const willData = createStandardWillFixture();
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');
    expect(allText).toContain('a bequest to an attesting witness');
    expect(allText).toContain('does not, by itself, state that the act of attestation is invalid');
    expect(allText).not.toContain('NEITHER beneficiaries NOR spouses');
  });


  it('36. renders an explicit completion marker instead of inventing an Indian address', async () => {
    const willData = createStandardWillFixture();
    delete willData.personal.addressLine1;
    delete willData.personal.addressLine2;
    delete willData.personal.addressCity;
    delete willData.personal.addressState;
    delete willData.personal.addressPincode;
    delete willData.personal.pincode;
    const { capturedTexts } = await captureRenderedTexts(willData);
    expect(capturedTexts.join(' ')).toContain('[RESIDENTIAL ADDRESS TO BE COMPLETED]');
    expect(capturedTexts.join(' ')).not.toContain('residing at India');
  });

  it('37. renders an explicit DOB completion marker instead of a fake date', async () => {
    const willData = createStandardWillFixture();
    delete willData.personal.dob;
    const { capturedTexts } = await captureRenderedTexts(willData);
    expect(capturedTexts.join(' ')).toContain('[DATE OF BIRTH TO BE COMPLETED]');
    expect(capturedTexts.join(' ')).not.toContain('DD/MM/YYYY');
  });

  it('38. rejects impossible calendar dates in DOB formatting', () => {
    expect(formatIndianDob('2025-02-29')).toBe('[INVALID DATE OF BIRTH - CORRECT BEFORE EXECUTION]');
    expect(formatIndianDob('31/04/2024')).toBe('[INVALID DATE OF BIRTH - CORRECT BEFORE EXECUTION]');
    expect(formatIndianDob('2024-02-29')).toBe('29/02/2024');
  });

  it('39. does not label witnesses as legally independent', async () => {
    const willData = createStandardWillFixture();
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');
    expect(allText).toContain('ATTESTATION BY TWO WITNESSES');
    expect(allText).not.toContain('INDEPENDENT WITNESSES');
    expect(allText).not.toContain('ATTESTATION  ATTESTATION');
  });

  // ── WP4 OPTION A REGRESSION TESTS (RESIDUARY, TRUSTEE, ASSET ALLOCATION) ──
  it('40. renders explicit unequal residuary allocations deterministically for both input orders without replacing with equal shares', async () => {
    const willOrderA = createStandardWillFixture();
    willOrderA.residuary = {
      allocations: [
        { beneficiaryId: 1, percentage: 70 },
        { beneficiaryId: 2, percentage: 30 }
      ]
    };
    const willOrderB = createStandardWillFixture();
    willOrderB.residuary = {
      allocations: [
        { beneficiaryId: 2, percentage: 30 },
        { beneficiaryId: 1, percentage: 70 }
      ]
    };
    willOrderB.assets[0].allocations = [
      { beneficiaryId: 2, percentage: 25 },
      { beneficiaryId: 1, percentage: 75 }
    ];
    willOrderA.assets[0].allocations = [
      { beneficiaryId: 1, percentage: 75 },
      { beneficiaryId: 2, percentage: 25 }
    ];

    const textsOrderA = (await captureRenderedTexts(willOrderA)).capturedTexts;
    const textsOrderB = (await captureRenderedTexts(willOrderB)).capturedTexts;
    expect(textsOrderB).toEqual(textsOrderA);

    const allText = textsOrderB.join(' ');
    expect(allText).toContain('70% share of the residuary estate to Sunita Singhania (Spouse)');
    expect(allText).toContain('30% share of the residuary estate to Aarav Singhania (Son)');
    expect(allText).not.toContain('divided rateably among my surviving primary adult beneficiaries');
    expect(allText).not.toContain('in equal shares');

    // Beneficiary order stays deterministic regardless of allocation row order
    const idxSunita = allText.indexOf('70% share of the residuary estate to Sunita Singhania');
    const idxAarav = allText.indexOf('30% share of the residuary estate to Aarav Singhania');
    expect(idxSunita).toBeGreaterThan(-1);
    expect(idxAarav).toBeGreaterThan(idxSunita);
  });

  it('41. renders explicit sole-beneficiary residuary allocation when selected among multiple beneficiaries', async () => {
    const willData = createStandardWillFixture();
    willData.residuary = {
      allocations: [{ beneficiaryId: 2, percentage: 100 }]
    };
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');

    expect(allText).toContain('shall devolve 100% upon my expressly designated residuary beneficiary, Aarav Singhania (Son)');
    expect(allText).not.toContain('Sunita Singhania (Spouse) [PAN Card: XXXX-991A], to the complete exclusion');
    expect(allText).not.toContain('in equal shares');
  });

  it('42. supports charity, trust, and minor beneficiaries explicitly designated in residuary allocations with express trustee', async () => {
    const willData = createStandardWillFixture();
    willData.beneficiaries.push(
      { id: 3, name: 'Seva Charitable Trust', relation: 'Charity / Trust' },
      { id: 4, name: 'Ananya Singhania', relation: 'Minor Daughter (Under 18)', age: 12, isMinor: true }
    );
    willData.residuary = {
      allocations: [
        { beneficiaryId: 3, percentage: 60 },
        { beneficiaryId: 4, percentage: 40 }
      ]
    };
    willData.trustees = {
      primaryName: 'Adv. Meera Rao'
    };
    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');

    expect(allText).toContain('60% share of the residuary estate to Seva Charitable Trust (Charity / Trust)');
    expect(allText).toContain('40% share of the residuary estate to Ananya Singhania (Minor Daughter (Under 18))');
    expect(allText).toContain('Primary Testamentary Trustee, Adv. Meera Rao');
    expect(allText).not.toContain('in equal shares');
    expect(allText).not.toContain('Indian Trusts Act');
  });

  it('43. throws ERR_RESIDUARY_ALLOCATION_REQUIRED instead of printing NOT SPECIFIED when residuary allocations are missing or invalid', async () => {
    // Case A: Multiple beneficiaries with omitted, {}, or [] residuary allocations
    for (const badRes of [undefined, {}, { allocations: [] }]) {
      const missingMulti = createStandardWillFixture();
      if (badRes === undefined) delete missingMulti.residuary;
      else missingMulti.residuary = badRes;
      expect(() => buildEnglishWillBlockTree(missingMulti)).toThrow(/ERR_RESIDUARY_ALLOCATION_REQUIRED/);
      await expect(generateEnglishWillPDFDynamic(missingMulti)).rejects.toThrow(/ERR_RESIDUARY_ALLOCATION_REQUIRED/);
    }

    // Case B: Single beneficiary with omitted residuary allocations (must NOT auto-award residue)
    const missingSole = createStandardWillFixture();
    missingSole.beneficiaries = [missingSole.beneficiaries[0]];
    missingSole.assets = [missingSole.assets[0]];
    delete missingSole.residuary;
    expect(() => buildEnglishWillBlockTree(missingSole)).toThrow(/ERR_RESIDUARY_ALLOCATION_REQUIRED/);
    await expect(generateEnglishWillPDFDynamic(missingSole)).rejects.toThrow(/ERR_RESIDUARY_ALLOCATION_REQUIRED/);

    // Case C: Invalid residuary allocations (80% sum, duplicate, fractional, unknown beneficiary)
    for (const badAllocs of [
      [{ beneficiaryId: 1, percentage: 80 }],
      [{ beneficiaryId: 1, percentage: 50 }, { beneficiaryId: 1, percentage: 50 }],
      [{ beneficiaryId: 1, percentage: 50.5 }, { beneficiaryId: 2, percentage: 49.5 }],
      [{ beneficiaryId: 999, percentage: 100 }]
    ]) {
      const invalidRes = createStandardWillFixture();
      invalidRes.residuary = { allocations: badAllocs };
      expect(() => buildEnglishWillBlockTree(invalidRes)).toThrow(/ERR_RESIDUARY_ALLOCATION_REQUIRED/);
      await expect(generateEnglishWillPDFDynamic(invalidRes)).rejects.toThrow(/ERR_RESIDUARY_ALLOCATION_REQUIRED/);
    }
  });

  it('44. removes equal/sole asset allocation fallback and handles missing or invalid asset allocations safely', async () => {
    // Case A: Empty asset allocations with single beneficiary and multiple beneficiaries
    for (const singleBen of [true, false]) {
      const willData = createStandardWillFixture();
      if (singleBen) {
        willData.beneficiaries = [willData.beneficiaries[0]];
      }
      willData.assets = [
        {
          id: 'asset-fd-missing',
          type: 'Bank Account / FD',
          desc: 'Axis Bank Savings Account',
          value: '500000',
          ownershipPercentage: 100,
          allocations: []
        }
      ];
      const allText = (await captureRenderedTexts(willData)).capturedTexts.join(' ');
      expect(allText).toContain('[ASSET ALLOCATION NOT ESTABLISHED]');
      expect(allText).not.toContain('equally among designated legal heirs');
      expect(allText).not.toContain('100% absolute share bequeathed to Sunita Singhania');
    }

    // Case B: Invalid asset allocations (80% total, duplicate beneficiary, unknown ID)
    for (const badAllocs of [
      [{ beneficiaryId: 1, percentage: 80 }],
      [{ beneficiaryId: 1, percentage: 50 }, { beneficiaryId: 1, percentage: 50 }],
      [{ beneficiaryId: 'unknown-ben', percentage: 100 }]
    ]) {
      const willData = createStandardWillFixture();
      willData.assets = [
        {
          id: 'asset-fd-invalid',
          type: 'Bank Account / FD',
          desc: 'HDFC Account',
          value: '500000',
          ownershipPercentage: 100,
          allocations: badAllocs
        }
      ];
      const allText = (await captureRenderedTexts(willData)).capturedTexts.join(' ');
      expect(allText).toContain('[ASSET ALLOCATION NOT ESTABLISHED]');
      expect(allText).not.toContain('80% absolute share');
      expect(allText).not.toContain('equally among designated legal heirs');
    }
  });

  it('45. fails closed with ERR_TESTAMENTARY_TRUSTEE_REQUIRED on minor bequest without primary trustee and emits no Court-appointment claim on adult or zero-share minor wills', async () => {
    // Case A: Minor receives asset or residuary bequest (via isMinor, age < 18, or UI relation label) without express primary trustee
    for (const variant of [
      { ben: { id: 3, name: 'Rohan Singhania', relation: 'Grandson', isMinor: true, guardian: 'Sunita Singhania' }, useResiduary: false },
      { ben: { id: 3, name: 'Rohan Singhania', relation: 'Grandson', age: 10 }, useResiduary: true },
      { ben: { id: 3, name: 'Rohan Singhania', relation: 'Minor Son (Under 18)', guardian: 'Sunita Singhania' }, useResiduary: false }
    ]) {
      for (const badTrustees of [undefined, { alternateName: 'Karthik Rao' }, { primaryName: 'TBD' }, { primaryName: 'Nominated Trustee' }]) {
        const willData = createStandardWillFixture();
        willData.beneficiaries.push(variant.ben);
        if (variant.useResiduary) {
          willData.residuary = { allocations: [{ beneficiaryId: 3, percentage: 100 }] };
        } else {
          willData.assets[1].allocations = [{ beneficiaryId: 3, percentage: 100 }];
        }
        if (badTrustees === undefined) {
          delete willData.trustees;
          delete willData.trustee;
        } else {
          willData.trustees = badTrustees;
        }

        expect(() => buildEnglishWillBlockTree(willData)).toThrow(/ERR_TESTAMENTARY_TRUSTEE_REQUIRED/);
        await expect(generateEnglishWillPDFDynamic(willData)).rejects.toThrow(/ERR_TESTAMENTARY_TRUSTEE_REQUIRED/);
      }
    }

    // Case B: Minor listed with zero asset and zero residuary allocation is allowed cleanly without unverified Court wording
    const zeroShareMinorWill = createStandardWillFixture();
    zeroShareMinorWill.beneficiaries.push({
      id: 3,
      name: 'Rohan Singhania',
      relation: 'Minor Son (Under 18)',
      guardian: 'Sunita Singhania'
    });
    const allText = (await captureRenderedTexts(zeroShareMinorWill)).capturedTexts.join(' ');
    expect(allText).not.toContain('[TESTAMENTARY TRUSTEE NOT SPECIFIED]');
    expect(allText).not.toContain('Indian Trusts Act');
    expect(allText).not.toContain('appointed by a Court of competent jurisdiction');
    expect(allText).not.toContain('Anand Vardhan (appointed Executor / Testamentary Trustee)');
    expect(allText).not.toContain('Sunita Singhania (as Testamentary Trustee)');
    expect(allText).toContain('until said minor attains eighteen (18) years of age');
  });

  it('46. renders expressly appointed primary and alternate Testamentary Trustees when provided', async () => {
    const willData = createStandardWillFixture();
    willData.beneficiaries.push({
      id: 3,
      name: 'Rohan Singhania',
      relation: 'Grandson',
      age: 10,
      isMinor: true
    });
    willData.residuary = {
      allocations: [{ beneficiaryId: 3, percentage: 100 }]
    };
    willData.trustees = {
      primaryName: 'Adv. Priya Rao',
      alternateName: 'Karthik Rao'
    };

    const { capturedTexts } = await captureRenderedTexts(willData);
    const allText = capturedTexts.join(' ');

    expect(allText).toContain('Primary Testamentary Trustee, Adv. Priya Rao');
    expect(allText).toContain('Alternate Testamentary Trustee Karthik Rao');
    expect(allText).not.toContain('[TESTAMENTARY TRUSTEE NOT SPECIFIED]');
    expect(allText).not.toContain('Indian Trusts Act');
    expect(allText).not.toContain('Anand Vardhan (appointed Executor / Testamentary Trustee)');
  });

  it('47. rejects minor recipient as primary/alternate trustee and duplicate primary/alternate names with ERR_TESTAMENTARY_TRUSTEE_INVALID', async () => {
    const base = createStandardWillFixture();
    base.beneficiaries.push({
      id: 3,
      name: 'Rohan Singhania',
      relation: 'Minor Son (Under 18)',
      isMinor: true
    });
    base.residuary = { allocations: [{ beneficiaryId: 3, percentage: 100 }] };

    for (const trustees of [
      { primaryName: '  rohan  singhania ' },
      { primaryName: 'Adv. Priya Rao', alternateName: 'ROHAN SINGHANIA' },
      { primaryName: 'Adv. Priya Rao', alternateName: 'adv. priya rao' }
    ]) {
      const willData = { ...base, trustees };
      expect(() => buildEnglishWillBlockTree(willData)).toThrow(/ERR_TESTAMENTARY_TRUSTEE_INVALID/);
      await expect(generateEnglishWillPDFDynamic(willData)).rejects.toThrow(/ERR_TESTAMENTARY_TRUSTEE_INVALID/);
    }
  });
});
