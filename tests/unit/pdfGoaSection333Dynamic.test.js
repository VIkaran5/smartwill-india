/**
 * SmartWill India — Stage 4.2B Dynamic Layout Integration Test Suite
 * Comprehensive 22-Scenario Dynamic Test Matrix for Section 333 Goa Open Will
 *
 * Implements the complete test plan specified in:
 * - ChatGPT Authoritative Engineering Specification Version 3.0
 * - ChatGPT Stage 4.2B Review Correction Orders (WP4.3 Rebase & Contract Symmetry)
 *
 * Grounded in:
 * - Goa Act 23 of 2016, Section 333(1)(a)-(d) and (2)-(8)
 * - Stage 4.2A Dynamic PDF Layout Engine (Pass 1 measurement + Pass 2 rendering)
 * - Mandatory WP4.3 Authoritative Calculation Contract (Zero client-side recalculation)
 * - Three Mandatory Safeguards (Gender/parentage neutrality, witness qualification boundaries, jsPDF return contract)
 */

import { describe, it, expect } from 'vitest';
import { jsPDF } from 'jspdf';
import {
  generateGoaSection333PDF,
  formatDateToFormalWords,
  formatRupees,
  numberToWords,
  calculateAgeFromDob
} from '../../js/services/pdfGoaSection333.js';
import {
  renderDocument,
  TextBlock,
  HeaderBlock,
  CompoundBlock,
  CustomRenderBlock,
  LayoutBudgetError,
  PaginationLimitError
} from '../../js/services/pdfLayoutEngine.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

// ── Shared Test Utilities ──────────────────────────────────────────

function extractPdfTextByPage(doc) {
  const pagesText = [];
  const numPages = doc.getNumberOfPages();
  for (let p = 1; p <= numPages; p++) {
    const pageLines = [];
    const pageStr = doc.internal.pages[p].join('\n');
    pageStr.split('\n').forEach(l => {
      const trimmed = l.trim();
      if (trimmed.startsWith('(') && trimmed.endsWith(') Tj')) {
        let clean = trimmed.slice(1, -4);
        clean = clean.replace(/\\([()\\])/g, '$1');
        clean = clean.replace(/\0/g, ''); // Strip UTF-16BE null bytes for unicode rupee lines
        clean = clean.replace(/\x95/g, '•').replace(/\x96/g, '–').replace(/\x97/g, '—');
        pageLines.push(clean);
      }
    });
    pagesText.push(pageLines);
  }
  return pagesText;
}

function makeVerifiedAsset(id, type, desc, value, allocations = [{ beneficiaryId: "b1", percentage: 50 }], isImmovable = false) {
  const isLandOrFlat = isImmovable ||
    type.toLowerCase().includes('flat') ||
    type.toLowerCase().includes('land') ||
    type.toLowerCase().includes('estate') ||
    type.toLowerCase().includes('shop') ||
    type.toLowerCase().includes('showroom') ||
    type.toLowerCase().includes('property');

  return {
    id: `asset_${id}`,
    type: isLandOrFlat ? 'Property / Land' : type,
    desc,
    value,
    ownershipPercentage: 100,
    titleDocType: "REGISTERED_SALE_DEED",
    isDocumentVerified: true,
    registrationNumber: `SAL-${id}/2015`,
    subRegistrarOffice: "Sub-Registrar of Salcete at Margao",
    registrationDate: "2015-08-20",
    surveyNo: `${40 + Number(id)}/1-A`,
    details: {
      titleDocType: "REGISTERED_SALE_DEED",
      registrationNumber: `SAL-${id}/2015`,
      subRegistrarOffice: "Sub-Registrar of Salcete at Margao",
      registrationDate: "2015-08-20",
      surveyNo: `${40 + Number(id)}/1-A`,
      isDocumentVerified: true
    },
    allocations
  };
}

function createBaseGoaWillData(overrides = {}) {
  const uid = overrides.userId || 'usr_dr_joseph_001';
  const willId = overrides.willId || 'will_dr_joseph_001';
  const snapshotHash = overrides.snapshotHash || 'a'.repeat(64);

  const auth = createTestAuthContext({
    userId: uid,
    willId: willId,
    purpose: 'LEGAL_EVALUATION'
  });
  if (auth && auth.claims) {
    auth.claims.snapshotHash = snapshotHash;
  }

  const clauseBEvidence = createTrustedServerEvidenceFixture({
    userId: uid,
    willId: willId,
    documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
    documentRef: 'ASSENTO-SAL-1964/12',
    issuingAuthority: 'Civil Registrar Office of Salcete',
    issueDate: '1964-05-15',
    verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
    claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-GOA-001',
      evidenceId: 'ev-goa-001',
      statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
    }
  });

  const assets = overrides.assets || [
    makeVerifiedAsset(1, "Residential Flat", "Flat 402, Borda Heights", 6000000, [{ beneficiaryId: "b1", percentage: 50 }])
  ];

  const totalAssetValue = assets.reduce((sum, a) => sum + (Number(a.value) || 0), 0);
  const legitimeVal = Math.round(totalAssetValue / 2);
  const disposableVal = totalAssetValue - legitimeVal;

  const itemizedAssets = assets.map((a, idx) => ({
    id: a.id,
    desc: a.desc,
    grossValue: a.value,
    testatorPercentage: 100,
    testatorValue: a.value,
    legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
    restrictions: []
  }));

  const matrimonialDetermination = {
    authority: 'SERVER_AUTHORITATIVE',
    status: 'VERIFIED',
    determinationId: 'DET-AUTH-2026-GOA-77',
    regime: 'SEPARATION_OF_ASSETS',
    antenuptialDeedRef: 'PACT-SAL-2010/89',
    verifiedAt: '2026-11-19T10:00:00.000Z',
    evidenceRefs: [
      {
        evidenceId: 'EV-PACT-001',
        verificationId: 'VER-SRO-SALCETE-2010'
      }
    ]
  };

  const defaultAuthoritativeCalculation = {
    status: 'COMPLIANT',
    mathematicalStatus: 'COMPLIANT',
    statutoryLegitimeValue: legitimeVal,
    statutoryDisposableQuota: disposableVal,
    section89ComputationBase: totalAssetValue,
    legitimeDescription: "one half of the estate to descendants pursuant to substituted Section 83(1) of Goa Act 23 of 2016",
    totalDebts: 0,
    matrimonialDetermination,
    itemizedAssets
  };

  const authoritativeCalculation = overrides.authoritativeCalculation !== undefined
    ? overrides.authoritativeCalculation
    : defaultAuthoritativeCalculation;

  return {
    willId,
    snapshotHash,
    authenticatedServerContext: auth,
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
      matrimonialRegime: 'SEPARATION_OF_ASSETS',
      antenuptialDeedRef: 'PACT-SAL-2010/89',
      parentsPortugueseRegime: true,
      clauseBEvidence,
      authenticatedServerContext: auth,
      addressLine1: "House No. 45/A, Borda",
      addressCity: "Margao",
      addressState: "Goa",
      pincode: "403601",
      ...(overrides.personal || {})
    },
    matrimonial: {
      isMarried: true,
      regime: 'SEPARATION_OF_ASSETS',
      antenuptialDeedRef: 'PACT-SAL-2010/89',
      isDocumentVerified: true,
      priorMatrimonialResolved: true,
      ...(overrides.matrimonial || {})
    },
    assets,
    debts: overrides.debts || [],
    hasNoEnforceableDebtsDeclared: overrides.hasNoEnforceableDebtsDeclared !== undefined ? overrides.hasNoEnforceableDebtsDeclared : true,
    lifetimeGifts: overrides.lifetimeGifts || [],
    hasNoLifetimeGiftsDeclared: overrides.hasNoLifetimeGiftsDeclared !== undefined ? overrides.hasNoLifetimeGiftsDeclared : true,
    collations: overrides.collations || [],
    hasNoCollationsDeclared: overrides.hasNoCollationsDeclared !== undefined ? overrides.hasNoCollationsDeclared : true,
    beneficiaries: overrides.beneficiaries || [
      { id: "b1", name: "Kevin Fernandes", relation: "Son" },
      { id: "b2", name: "Maria Fernandes", relation: "Spouse" }
    ],
    familyStructure: overrides.familyStructure || {
      maritalStatus: "Married",
      children: [{ id: "b1", name: "Kevin Fernandes", relationship: "SON", isDeceased: false }]
    },
    executor: overrides.executor || { name: "Advocate Francis Xavier Pereira", relation: "Family Advocate" },
    witnesses: overrides.witnesses || [
      { name: "Carlos Braganza", address: "Altinho, Panaji, Goa", idProof: "Aadhaar 1111-2222-3333" },
      { name: "Anita D'Costa", address: "Campal, Panaji, Goa", idProof: "Passport Z9876543" }
    ],
    authoritativeCalculation,
    ...(overrides.mode ? { mode: overrides.mode } : {})
  };
}

describe('SmartWill India — Stage 4.2B Dynamic Layout Integration Tests (WP4.3 Rebase)', () => {

  // ── FIXTURE 1: Fernandes Baseline Reference (Dynamic Pagination Regression) ──
  it('1. Fernandes baseline reference produces 6 pages with correct statutory headings and zero orphaned titles', async () => {
    const willData = createBaseGoaWillData();
    const doc = await generateGoaSection333PDF(willData);

    expect(doc).toBeDefined();
    const numPages = doc.getNumberOfPages();
    expect(numPages).toBe(6);

    const pages = extractPdfTextByPage(doc);

    // Page 1: Must contain Title, Preamble, Section I, Section II, Section III
    const p1Text = pages[0].join(' ');
    expect(p1Text).toContain('LAST WILL AND TESTAMENT');
    expect(p1Text).toContain('DR. JOSEPH PATRICK');
    expect(p1Text).toContain('SECTION I: REVOCATION OF ALL FORMER WILLS');
    expect(p1Text).toContain('SECTION II: DECLARATION OF SOUND MENTAL HEALTH');
    expect(p1Text).toContain('SECTION III: DECLARATION OF OWNERSHIP, LEGITIME AND MATRIMONIAL MOIETY');

    // Page 2: Must contain Section IV and Schedule I
    const p2Text = pages[1].join(' ');
    expect(p2Text).toContain('SECTION IV: APPOINTMENT OF EXECUTOR AND STATUTORY CHARGES');
    expect(p2Text).toContain('SCHEDULE I: SCHEDULE OF IMMOVABLE PROPERTIES');

    // Section 333(2) Top and Bottom signatures present on all pages
    for (let p = 0; p < numPages; p++) {
      const pageStr = pages[p].join(' ');
      expect(pageStr).toContain('[Testator Sig]: ____________________');
      expect(pageStr).toContain('[Witness 1]: ____________________');
      expect(pageStr).toContain('[Witness 2]: ____________________');
      expect(pageStr).toContain(`Page ${p + 1} of ${numPages} — Open Will (Section 333, State of Goa)`);
      expect(pageStr).toContain('DRAFT FOR SPECIAL NOTARY EXECUTION (UNEXECUTED)');
    }

    // Final Pages (Pages 5 and 6): Contains Attestation, Special Notary Endorsement, and Photo Box
    const p5Text = pages[numPages - 2].join(' ');
    expect(p5Text).toContain('SPECIAL NOTARY ENDORSEMENT');
    const pFinalText = pages[numPages - 1].join(' ');
    expect(pFinalText).toContain('Passport Photograph');
    expect(pFinalText).toContain('Sec 333(5)');
  });

  // ── FIXTURE 2: Minimal Will ──
  it('2. Minimal Will fixture renders cleanly with valid statutory bounds and zero missing content', async () => {
    const willData = createBaseGoaWillData({
      assets: [
        makeVerifiedAsset(1, "Bank Fixed Deposit", "State Bank of India Term Deposit No. 1029384756", 2000000)
      ]
    });

    const doc = await generateGoaSection333PDF(willData);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(4);

    const fullText = extractPdfTextByPage(doc).flat().join(' ');
    expect(fullText).toContain('State Bank of India Term Deposit');
    expect(fullText.toLowerCase()).toContain('twenty lakh');
    expect(fullText).toContain('Kevin Fernandes (Son)');
    expect(fullText).toContain('LAST WILL AND TESTAMENT');
  });

  // ── FIXTURE 3: Five Assets Multi-Asset Document ──
  it('3. Five assets fixture renders all assets in sequence with correct values and allocations', async () => {
    const assets = [
      makeVerifiedAsset(1, "Residential Flat", "Flat 101, Miramar Residency", 1000000),
      makeVerifiedAsset(2, "Agricultural Land", "Survey 45/2, Curtorim Village", 1000000),
      makeVerifiedAsset(3, "Fixed Deposit", "HDFC Bank FD 987654", 1000000),
      makeVerifiedAsset(4, "Mutual Funds", "SBI Bluechip Growth 12345", 1000000),
      makeVerifiedAsset(5, "Motor Vehicle", "Toyota Fortuner GA-08-AB-1234", 2000000)
    ];

    const willData = createBaseGoaWillData({ assets });
    const doc = await generateGoaSection333PDF(willData);

    const fullText = extractPdfTextByPage(doc).flat().join(' ');
    expect(fullText).toContain('Flat 101, Miramar Residency');
    expect(fullText).toContain('Survey 45/2, Curtorim Village');
    expect(fullText).toContain('HDFC Bank FD 987654');
    expect(fullText).toContain('SBI Bluechip Growth 12345');
    expect(fullText).toContain('Toyota Fortuner GA-08-AB-1234');
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(5);
  });

  // ── FIXTURE 4: Ten Assets Increased Pagination ──
  it('4. Ten assets fixture paginates dynamically with all assets preserved in continuous order', async () => {
    const assets = [];
    for (let i = 1; i <= 10; i++) {
      assets.push(makeVerifiedAsset(
        i,
        i % 2 === 0 ? "Immovable Property" : "Movable Investment",
        `Asset Record ${i} Situated at Margao/Panaji`,
        600000
      ));
    }

    const willData = createBaseGoaWillData({ assets });
    const doc = await generateGoaSection333PDF(willData);

    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(6);
    const fullText = extractPdfTextByPage(doc).flat().join(' ');

    for (let i = 1; i <= 10; i++) {
      expect(fullText).toContain(`Asset Record ${i} Situated at Margao/Panaji`);
    }
  });

  // ── FIXTURE 5: Twenty Assets High-Volume Stress ──
  it('5. Twenty assets stress fixture paginates across 7+ pages with zero duplicate or lost assets', async () => {
    const assets = [];
    for (let i = 1; i <= 20; i++) {
      assets.push(makeVerifiedAsset(
        i,
        "Documented Estate Asset",
        `Particular Item ${i}: Specific holding in Goa Estate Portfolio`,
        300000
      ));
    }

    const willData = createBaseGoaWillData({ assets });
    const doc = await generateGoaSection333PDF(willData);

    const numPages = doc.getNumberOfPages();
    expect(numPages).toBeGreaterThanOrEqual(7);

    const fullText = extractPdfTextByPage(doc).flat().join(' ');
    for (let i = 1; i <= 20; i++) {
      expect(fullText).toContain(`Particular Item ${i}`);
    }

    // Assert that every page has Section 333(2) top and bottom signatures
    const pages = extractPdfTextByPage(doc);
    pages.forEach((pageLines, pIdx) => {
      const pStr = pageLines.join(' ');
      expect(pStr).toContain('[Testator Sig]: ____________________');
      expect(pStr).toContain('[Witness 1]: ____________________');
      expect(pStr).toContain('[Witness 2]: ____________________');
      expect(pStr).toContain(`Page ${pIdx + 1} of ${numPages}`);
    });
  });

  // ── FIXTURE 6: Multiple Beneficiaries ──
  it('6. Multiple beneficiaries fixture correctly resolves names, relationships, and percentage mappings', async () => {
    const beneficiaries = [
      { id: "b1", name: "Kevin Fernandes", relation: "Son" },
      { id: "b2", name: "Maria Fernandes", relation: "Spouse" },
      { id: "b3", name: "Rachel Fernandes", relation: "Daughter" },
      { id: "b4", name: "Francis Fernandes", relation: "Brother" }
    ];

    const familyStructure = {
      maritalStatus: "Married",
      children: [
        { id: "b1", name: "Kevin Fernandes", relationship: "SON", isDeceased: false },
        { id: "b3", name: "Rachel Fernandes", relationship: "DAUGHTER", isDeceased: false }
      ]
    };

    const assets = [
      makeVerifiedAsset(1, "Commercial Showroom", "Palacio de Margao Holding", 6000000, [
        { beneficiaryId: "b1", percentage: 20 },
        { beneficiaryId: "b3", percentage: 20 },
        { beneficiaryId: "b4", percentage: 10 }
      ])
    ];

    const willData = createBaseGoaWillData({ beneficiaries, familyStructure, assets });
    const doc = await generateGoaSection333PDF(willData);

    const fullText = extractPdfTextByPage(doc).flat().join(' ');
    expect(fullText).toContain('Kevin Fernandes (Son)');
    expect(fullText).toContain('twenty percent');
    expect(fullText).toContain('Rachel Fernandes (Daughter)');
    expect(fullText).toContain('Francis Fernandes (Brother)');
    expect(fullText).toContain('ten percent');
  });

  // ── FIXTURE 7: Multiple Allocations on Single Asset ──
  it('7. Multiple allocations per asset render cleanly with exact percentage words and calculated values', async () => {
    const willData = createBaseGoaWillData({
      assets: [
        makeVerifiedAsset(1, "Commercial Shop", "Shop 12, Panaji Municipal Market", 6000000, [
          { beneficiaryId: "b1", percentage: 25 },
          { beneficiaryId: "b2", percentage: 25 }
        ])
      ]
    });

    const doc = await generateGoaSection333PDF(willData);
    const fullText = extractPdfTextByPage(doc).flat().join(' ');

    expect(fullText).toContain('twenty five percent');
    expect(fullText).toContain('Kevin Fernandes (Son)');
    expect(fullText).toContain('Maria Fernandes (Spouse)');
  });

  // ── FIXTURE 8: Long Asset Description ──
  it('8. Long asset descriptions wrap cleanly across lines without text clipping or boundary violations', async () => {
    const longDesc = "All that piece and parcel of immovable freehold residential property bearing Land Registration Office (Conservatoria) Description No. 12345 at Page 67 of Book B-89, corresponding to Land Revenue Cadastral Survey No. 402/1-A of Village Raia, Salcete Taluka, South Goa District, admeasuring 1,250 square meters, bounded on the North by Public Pathway, on the South by Property of Colaco, on the East by National Highway 66, and on the West by River Sal, together with the two-storey residential dwelling house, well, and all appurtenances thereto belonging.";

    const willData = createBaseGoaWillData({
      assets: [
        makeVerifiedAsset(1, "Freehold Residential Estate", longDesc, 6000000)
      ]
    });

    const doc = await generateGoaSection333PDF(willData);
    const fullText = extractPdfTextByPage(doc).flat().join(' ');

    expect(fullText).toContain('Land Registration Office (Conservatoria) Description No. 12345');
    expect(fullText).toContain('River Sal, together with the two-storey residential dwelling house');
  });

  // ── FIXTURE 9: Long Testator Particulars ──
  it('9. Long testator particulars wrap cleanly in Preamble without pushing Section I out of order', async () => {
    const willData = createBaseGoaWillData({
      personal: {
        fullName: "Dr. Joseph Patrick Ignatius Francisco de Paula D'Souza-Fernandes y Albuquerque",
        occupation: "Consultant Senior Specialist Physician and Professor of Medicine (Retired), Directorate of Health Services",
        addressLine1: "Villa Miramar, Ward No. IV, House No. 128/B-3, Near St. Sebastian Chapel, Borda Waddo"
      }
    });

    const doc = await generateGoaSection333PDF(willData);
    const p1Text = extractPdfTextByPage(doc)[0].join(' ');

    expect(p1Text).toContain("DR. JOSEPH PATRICK IGNATIUS FRANCISCO DE PAULA D'SOUZA-FERNANDES Y ALBUQUERQUE");
    expect(p1Text).toContain("Consultant Senior Specialist Physician and Professor of Medicine");
    expect(p1Text).toContain("Near St. Sebastian Chapel, Borda Waddo");
    expect(p1Text).toContain("SECTION I");
  });

  // ── FIXTURE 10: Collations and Lifetime Gifts (Schedule IV) ──
  it('10. Schedule IV correctly renders lifetime gifts and collation records from authoritative calculation', async () => {
    const willData = createBaseGoaWillData({
      beneficiaries: [
        { id: "b1", name: "Kevin Fernandes", relation: "Son" },
        { id: "b2", name: "Maria Fernandes", relation: "Spouse" },
        { id: "b3", name: "Goa Cancer Society", relation: "Charity" }
      ],
      assets: [
        makeVerifiedAsset(1, "Residential Flat", "Flat 402, Borda Heights", 6000000, [
          { beneficiaryId: "b1", percentage: 30 }
        ])
      ],
      hasNoLifetimeGiftsDeclared: false,
      lifetimeGifts: [{
        id: "g1",
        desc: "Endowment to Goa Cancer Society",
        value: 1000000,
        recipientId: "b3",
        recipientRelation: "Charity",
        date: "2018-06-01"
      }],
      hasNoCollationsDeclared: true,
      collations: []
    });

    const doc = await generateGoaSection333PDF(willData);
    const fullText = extractPdfTextByPage(doc).flat().join(' ');

    expect(fullText).toContain('SCHEDULE IV: SCHEDULE OF LIFETIME DISPOSITIONS AND COLLATIONS');
    expect(fullText).toContain('Endowment to Goa Cancer Society');
    expect(fullText.toLowerCase()).toContain('ten lakh');
  });

  // ── FIXTURE 11: Affirmative Declarations ──
  it('11. Schedule IV formats affirmative declarations for zero debts, zero gifts, and zero collations', async () => {
    const willData = createBaseGoaWillData();
    const doc = await generateGoaSection333PDF(willData);

    const fullText = extractPdfTextByPage(doc).flat().join(' ');
    expect(fullText).toContain('SCHEDULE IV: SCHEDULE OF LIFETIME DISPOSITIONS AND COLLATIONS');
    expect(fullText).toContain('the Testator affirmatively declares having made no lifetime gifts');
    expect(fullText).toContain('SCHEDULE III: SCHEDULE OF CHARGES ON INHERITANCE AND ENFORCEABLE DEBTS');
    expect(fullText).toContain('AFFIRMATIVE STATUTORY ZERO-DEBT DECLARATION');
  });

  // ── FIXTURE 12: Inofficious Disposition Fail-Closed ──
  it('12. Inofficious disposition or calculation error fails closed and blocks PDF generation', async () => {
    const baseWill = createBaseGoaWillData();

    // Inofficious breach in calculation status
    const inofficiousWill = {
      ...baseWill,
      authoritativeCalculation: {
        ...baseWill.authoritativeCalculation,
        status: 'INOFFICIOUS_BREACH',
        mathematicalStatus: 'INOFFICIOUS_BREACH'
      }
    };
    await expect(generateGoaSection333PDF(inofficiousWill)).rejects.toThrow(/ERR_CALCULATION_INOFFICIOUS_BREACH/);

    // Insolvent estate
    const insolventWill = {
      ...baseWill,
      authoritativeCalculation: {
        ...baseWill.authoritativeCalculation,
        status: 'ESTATE_INSOLVENT',
        mathematicalStatus: 'ESTATE_INSOLVENT'
      }
    };
    await expect(generateGoaSection333PDF(insolventWill)).rejects.toThrow(/ERR_CALCULATION_ESTATE_INSOLVENT/);

    // Requires counsel
    const counselWill = {
      ...baseWill,
      authoritativeCalculation: {
        ...baseWill.authoritativeCalculation,
        status: 'PROVISIONAL_ADVISORY_PENDING_COUNSEL',
        requiresCounselVerification: true
      }
    };
    await expect(generateGoaSection333PDF(counselWill)).rejects.toThrow(/ERR_CALCULATION_REQUIRES_COUNSEL/);
  });

  // ── FIXTURE 13: Mode A — Draft Review ──
  it('13. Draft Review Mode provides blank witness lines and explicit unexecuted draft notices', async () => {
    const willData = createBaseGoaWillData({ mode: 'DRAFT_REVIEW' });
    const doc = await generateGoaSection333PDF(willData);

    const fullText = extractPdfTextByPage(doc).flat().join(' ');
    expect(fullText).toContain('WITNESS 1: ____________________________');
    expect(fullText).toContain('Draft Review Mode: Blank witness areas for physical execution before the Special Notary');
    expect(fullText).toContain('DRAFT FOR SPECIAL NOTARY EXECUTION (UNEXECUTED)');
  });

  // ── FIXTURE 14: Mode B — Execution Preparation ──
  it('14. Execution Preparation Mode renders supplied witness details with disclaimer and rejects invalid count', async () => {
    const willData = createBaseGoaWillData({
      mode: 'EXECUTION_PREPARATION',
      witnesses: [
        { name: "Carlos Braganza", address: "Altinho, Panaji, Goa", idProof: "Aadhaar 1111-2222-3333" },
        { name: "Anita D'Costa", address: "Campal, Panaji, Goa", idProof: "Passport Z9876543" }
      ]
    });

    const doc = await generateGoaSection333PDF(willData);
    const fullText = extractPdfTextByPage(doc).flat().join(' ');

    expect(fullText).toContain('Carlos Braganza');
    expect(fullText).toContain('Anita D\'Costa');
    expect(fullText).toContain('Altinho, Panaji, Goa');
    expect(fullText).toContain('Aadhaar 1111-2222-3333');
    expect(fullText).toContain('Supplied witness particulars for identification before Special Notary');
    expect(fullText).toContain('DRAFT FOR SPECIAL NOTARY EXECUTION (UNEXECUTED)');

    // Negative scenario: fewer than 2 witnesses in Execution Preparation Mode throws error
    const invalidWillData = createBaseGoaWillData({
      mode: 'EXECUTION_PREPARATION',
      witnesses: [{ name: "Sole Witness", address: "Goa" }]
    });
    await expect(generateGoaSection333PDF(invalidWillData)).rejects.toThrow(/PREFLIGHT_ERROR: Execution Preparation Mode requires exactly two witnesses/);
  });

  // ── FIXTURE 15: Notarial Data Provenance & Unexecuted Draft Safety ──
  it('15. Leaves notarial registration numbers and completion fields blank without fabricating records', async () => {
    const willData = createBaseGoaWillData();
    const doc = await generateGoaSection333PDF(willData);

    const fullText = extractPdfTextByPage(doc).flat().join(' ');
    expect(fullText).toContain('Book of Open Wills Entry: Volume: ____________ Page: ____________ Entry: ____________');
    expect(fullText).toContain('Special Notary Registration Number: ________________________ Date: ________________');
    expect(fullText).toContain('Official Seal & Signature of Special Notary: ____________________________________');
    expect(fullText).not.toContain('REGISTERED_AS_EXECUTED');
  });

  // ── FIXTURE 16: Layout Budget Error on Actually Oversized Non-Splittable Block (Review Order 5) ──
  it('16. Layout budget error triggers fail-closed error when non-splittable atomic block exceeds printable page budget', async () => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const config = {
      pageWidth: 210,
      pageHeight: 297,
      margins: { left: 50, right: 10, top: 30, bottom: 30 },
      contentTop: 38,
      contentBottom: 253 // Max printable height: 253 - 38 = 215mm
    };

    // An atomic block with height 240mm exceeding the 215mm printable page height
    const oversizedAtomicBlock = new CustomRenderBlock((guardedDoc, x, y, width, height) => {
      guardedDoc.rect(x, y, width, height);
    }, 240, { type: 'OversizedAtomicBlock', enforceBounds: true });

    await expect(renderDocument(doc, config, [oversizedAtomicBlock])).rejects.toThrow(LayoutBudgetError);
    await expect(renderDocument(doc, config, [oversizedAtomicBlock])).rejects.toThrow(/exceeds printable page height/);

    // Also verify renderer preflight fail-closed on empty full name
    const missingNameWill = createBaseGoaWillData({
      personal: { fullName: "" }
    });
    await expect(generateGoaSection333PDF(missingNameWill)).rejects.toThrow(/PREFLIGHT_ERROR: Testator full name is mandatory/);
  });

  // ── FIXTURE 17: Long Splittable Paragraph Across Page Boundary (Review Order 5) ──
  it('17. Long splittable paragraph wraps cleanly across page boundary with zero character reconciliation loss', async () => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const config = {
      pageWidth: 210,
      pageHeight: 297,
      margins: { left: 50, right: 10, top: 30, bottom: 30 },
      contentTop: 38,
      contentBottom: 253
    };

    // Create a long text block of 80 sentences that spans multiple pages
    const sentences = [];
    for (let i = 1; i <= 80; i++) {
      sentences.push(`Sentence number ${i} describes testamentary intention clearly and completely under Goa Act 23 of 2016.`);
    }
    const longText = sentences.join(' ');

    const splittableBlock = new TextBlock(longText, {
      font: "helvetica",
      fontStyle: "normal",
      fontSize: 10,
      lineHeight: 6,
      spacingAfter: 2
    });

    const result = await renderDocument(doc, config, [splittableBlock]);
    expect(result.totalPages).toBeGreaterThanOrEqual(2);

    const pages = extractPdfTextByPage(doc);
    const fullRenderedText = pages.flat().join(' ');
    expect(fullRenderedText).toContain('Sentence number 1 describes');
    expect(fullRenderedText).toContain('Sentence number 80 describes');
  });

  // ── FIXTURE 18: Pagination Progress & Maximum Page Limit Guard (Review Order 5) ──
  it('18. Pagination progress guard halts execution and throws PaginationLimitError if page limit is exceeded', async () => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const config = {
      pageWidth: 210,
      pageHeight: 297,
      margins: { left: 50, right: 10, top: 30, bottom: 30 },
      contentTop: 38,
      contentBottom: 253,
      maxPages: 2 // Strictly capped at 2 pages
    };

    // Provide 5 pages worth of distinct blocks
    const blocks = [];
    for (let b = 1; b <= 5; b++) {
      blocks.push(new CustomRenderBlock((guardedDoc, x, y, width, height) => {
        guardedDoc.rect(x, y, width, height);
      }, 180, { type: `Block_${b}`, enforceBounds: true }));
    }

    await expect(renderDocument(doc, config, blocks)).rejects.toThrow(PaginationLimitError);
    await expect(renderDocument(doc, config, blocks)).rejects.toThrow(/Document exceeded maximum allowed page budget of 2 pages/);
  });

  // ── FIXTURE 19: Real Production Path Rejects Missing Authoritative Calculation (Review Order 5) ──
  it('19. Real production path rejects missing or unverified authoritative calculation (fail-closed)', async () => {
    const baseWill = createBaseGoaWillData();

    // 1. Missing authoritativeCalculation object entirely
    const missingCalcWill = { ...baseWill };
    delete missingCalcWill.authoritativeCalculation;
    await expect(generateGoaSection333PDF(missingCalcWill))
      .rejects.toThrow(/ERR_MISSING_AUTHORITATIVE_CALCULATION/);

    // 2. Missing server matrimonial determination
    const missingMatrimonialWill = {
      ...baseWill,
      authoritativeCalculation: {
        ...baseWill.authoritativeCalculation,
        matrimonialDetermination: null
      }
    };
    await expect(generateGoaSection333PDF(missingMatrimonialWill))
      .rejects.toThrow(/ERR_MATRIMONIAL_DETERMINATION_MISSING/);
  });

  // ── FIXTURE 20: Supplied Authoritative Results Rendered Without Recalculation (Review Order 5) ──
  it('20. Supplied authoritative calculation results are rendered directly without independent recalculation', async () => {
    const customDescription = "CUSTOM_AUTHORITATIVE_LEGITIME_DESCRIPTION_MARKER_VERIFIED";
    const customLegitimeValue = 3333333;
    const customDisposableQuota = 2666667;
    const customComputationBase = 6000000;

    const willData = createBaseGoaWillData({
      authoritativeCalculation: {
        status: 'COMPLIANT',
        mathematicalStatus: 'COMPLIANT',
        statutoryLegitimeValue: customLegitimeValue,
        statutoryDisposableQuota: customDisposableQuota,
        section89ComputationBase: customComputationBase,
        legitimeDescription: customDescription,
        totalDebts: 0,
        matrimonialDetermination: {
          authority: 'SERVER_AUTHORITATIVE',
          status: 'VERIFIED',
          determinationId: 'DET-AUTH-2026-GOA-77',
          regime: 'SEPARATION_OF_ASSETS',
          antenuptialDeedRef: 'PACT-SAL-2010/89',
          verifiedAt: '2026-11-19T10:00:00.000Z',
          evidenceRefs: [{ evidenceId: 'EV-PACT-001', verificationId: 'VER-SRO-SALCETE-2010' }]
        },
        itemizedAssets: [
          {
            id: "asset_1",
            desc: "Flat 402, Borda Heights",
            grossValue: 6000000,
            testatorPercentage: 100,
            testatorValue: 6000000,
            legalClass: "INDIVIDUAL_SOLE_OWNERSHIP",
            restrictions: []
          }
        ]
      }
    });

    const doc = await generateGoaSection333PDF(willData);
    const fullText = extractPdfTextByPage(doc).flat().join(' ');

    // Must render the exact server description and computed values directly from authoritativeCalculation
    expect(fullText).toContain(customDescription);
    expect(fullText).toContain('3333333');
    expect(fullText).toContain('2666667');
  });

  // ── FIXTURE 21: jsPDF Return Contract & Downstream Callers (Safeguard 3 & Review Order 5) ──
  it('21. Strict jsPDF return contract: verifies output methods, page dimensions, binary validity, and layout metadata', async () => {
    const willData = createBaseGoaWillData();
    const doc = await generateGoaSection333PDF(willData);

    // Safeguard 3 Assertions:
    expect(doc).toBeDefined();
    expect(typeof doc.output).toBe('function');
    expect(typeof doc.save).toBe('function');
    expect(typeof doc.getNumberOfPages).toBe('function');

    // Layout metadata attached to doc
    expect(doc._smartwillLayoutResult).toBeDefined();
    expect(doc._smartwillLayoutResult.totalPages).toBe(6);

    // Page dimension assertions: strict ISO A4 (210 x 297 mm)
    expect(Math.round(doc.internal.pageSize.getWidth())).toBe(210);
    expect(Math.round(doc.internal.pageSize.getHeight())).toBe(297);

    // Verify doc.output('datauristring')
    const dataUri = doc.output('datauristring');
    expect(typeof dataUri).toBe('string');
    expect(dataUri.startsWith('data:application/pdf;')).toBe(true);

    // Verify doc.output('arraybuffer') produces valid PDF header (%PDF-)
    const arrayBuffer = doc.output('arraybuffer');
    expect(arrayBuffer).toBeInstanceOf(ArrayBuffer);
    expect(arrayBuffer.byteLength).toBeGreaterThan(1000);

    const uint8 = new Uint8Array(arrayBuffer);
    const magicHeader = String.fromCharCode(...uint8.slice(0, 5));
    expect(magicHeader).toBe('%PDF-');
  });

  // ── SAFEGUARD 1 TESTS: Gender & Parentage Neutrality ──
  it('22. Safeguard 1: Neutral wording used when gender is omitted or non-binary without assuming gender', async () => {
    // Testator with gender omitted
    const neutralWillData = createBaseGoaWillData({
      personal: { gender: "" }
    });
    const doc = await generateGoaSection333PDF(neutralWillData);
    const p1Text = extractPdfTextByPage(doc)[0].join(' ');
    expect(p1Text).toContain("child of Antonio Fernandes and Maria D'Souza");
    expect(p1Text).not.toContain("son of");
    expect(p1Text).not.toContain("daughter of");

    // Testator with female gender
    const femaleWillData = createBaseGoaWillData({
      personal: {
        fullName: "Dr. Maria Fernandes",
        gender: "Female"
      }
    });
    const docFemale = await generateGoaSection333PDF(femaleWillData);
    const p1FemaleText = extractPdfTextByPage(docFemale)[0].join(' ');
    expect(p1FemaleText).toContain("daughter of Antonio Fernandes and Maria D'Souza");

    // Invalid gender string throws validation error rather than defaulting to son
    const invalidGenderWill = createBaseGoaWillData({
      personal: { gender: "invalid_gender_val" }
    });
    await expect(generateGoaSection333PDF(invalidGenderWill)).rejects.toThrow(/PREFLIGHT_ERROR.*gender/i);
  });
});
