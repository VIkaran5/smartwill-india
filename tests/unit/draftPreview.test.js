import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  renderDraftContent,
  openDraftPreviewModal,
  closeDraftPreviewModal,
  activeDraftLang
} from '../../js/render/draftPreview.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

describe('Draft Will Document Preview Service', () => {
  const mockWillData = {
    personal: {
      fullName: 'Dasari Ganesh',
      dob: '2002-09-18',
      gender: 'Male',
      religion: 'Hindu',
      govtIdType: 'PAN Card',
      govtIdDigits: '232F',
      addressLine1: 'ESI, near metro',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500001'
    },
    assets: [
      {
        id: 1,
        type: 'Bank Account / FD',
        desc: 'IOB Fixed Deposit 6543, Bitragunta Branch',
        value: '4999999',
        allocations: [
          { beneficiaryId: 1, percentage: 50 },
          { beneficiaryId: 2, percentage: 50 }
        ]
      }
    ],
    beneficiaries: [
      { id: 1, name: 'Haritha Dasari', relation: 'Sister', idType: 'Aadhaar Card', idDigits: '4334' },
      { id: 2, name: 'Jayamma Dasari', relation: 'Mother', idType: 'PAN Card', idDigits: '342F' }
    ],
    executor: {
      name: 'Suresh Sharma',
      relation: 'Trusted Friend'
    }
  };

  it('renders complete English legal draft with all required clauses', () => {
    const html = renderDraftContent(mockWillData, 'en');

    expect(html).toContain('LAST WILL AND TESTAMENT');
    expect(html).toContain('INDIAN SUCCESSION ACT, 1925');
    expect(html).toContain('DASARI GANESH');
    expect(html).toContain('PAN Card Ending in XXXX-232F');
    expect(html).toContain('Hyderabad, Telangana, PIN: 500001');
    expect(html).toContain('SECTION I');
    expect(html).toContain('REVOCATION OF ALL FORMER WILLS');
    expect(html).toContain('SECTION II');
    expect(html).toContain('DECLARATION OF SOUND HEALTH AND TESTAMENTARY CAPACITY');
    expect(html).toContain('SECTION IV');
    expect(html).toContain('APPOINTMENT &amp; OPERATIONAL POWERS OF EXECUTOR');
    expect(html).toContain('Suresh Sharma');
    expect(html).toContain('Trusted Friend');
    expect(html).toContain('SECTION V');
    expect(html).toContain('SCHEDULE OF BEQUEST OF ASSETS');
    expect(html).toContain('Haritha Dasari');
    expect(html).toContain('SECTION VII');
    expect(html).toContain('RESIDUARY ESTATE CLAUSE');
    expect(html).toContain('IN WITNESS WHEREOF');
    expect(html).toContain('ATTESTATION BY TWO INDEPENDENT WITNESSES');
  });

  it('renders Telugu legal draft with authentic Telugu phrasing', () => {
    const html = renderDraftContent(mockWillData, 'te');

    expect(html).toContain('కడపటి ఇష్టపూర్వక మరణ శాసన పత్రము');
    expect(html).toContain('భారతీయ వారసత్వ చట్టం 1925');
    expect(html).toContain('Dasari Ganesh');
    expect(html).toContain('పూర్వ విల్స్ రద్దు నిబంధన');
    expect(html).toContain('సంపూర్ణ ఆరోగ్య స్పృహ ప్రకటన');
    expect(html).toContain('Suresh Sharma');
    expect(html).toContain('ఆస్తుల కేటాయింపు పట్టిక');
    expect(html).toContain('మిగిలిన ఆస్తుల నిబంధన');
    expect(html).toContain('ఇద్దరు సాక్షుల సంతకాలు');
  });

  it('renders Hindi legal draft with authentic Hindi phrasing', () => {
    const html = renderDraftContent(mockWillData, 'hi');

    expect(html).toContain('अंतिम इच्छा पत्र / वसीयतनामा');
    expect(html).toContain('भारतीय उत्तराधिकार अधिनियम 1925');
    expect(html).toContain('Dasari Ganesh');
    expect(html).toContain('पूर्व वसीयतों का निरस्तीकरण');
    expect(html).toContain('स्वस्थ चित्त एवं स्वेच्छा की घोषणा');
    expect(html).toContain('Suresh Sharma');
    expect(html).toContain('संपत्ति आवंटन अनुसूची');
    expect(html).toContain('अवशिष्ट संपत्ति नियम');
    expect(html).toContain('दो स्वतंत्र गवाहों द्वारा सत्यापन');
  });

  it('handles empty executor gracefully with statutory court administration fallback', () => {
    const dataWithoutExec = {
      ...mockWillData,
      executor: { name: '', relation: '' }
    };

    const htmlEn = renderDraftContent(dataWithoutExec, 'en');
    expect(htmlEn).toContain('Letters of Administration');

    const htmlTe = renderDraftContent(dataWithoutExec, 'te');
    expect(htmlTe).toContain('ప్రత్యేక ఎగ్జిక్యూటర్‌ను నియమించలేదు');

    const htmlHi = renderDraftContent(dataWithoutExec, 'hi');
    expect(htmlHi).toContain('कोई निजी निष्पादक नियुक्त नहीं किया है');
  });

  it('handles empty or missing assets gracefully without throwing', () => {
    const dataEmpty = {
      personal: {},
      assets: [],
      beneficiaries: [],
      executor: {}
    };

    expect(() => renderDraftContent(dataEmpty, 'en')).not.toThrow();
    expect(() => renderDraftContent(dataEmpty, 'te')).not.toThrow();
    expect(() => renderDraftContent(dataEmpty, 'hi')).not.toThrow();

    const html = renderDraftContent(dataEmpty, 'en');
    expect(html).toContain('LAST WILL AND TESTAMENT');
    expect(html).toContain('No specific assets recorded');
  });

  it('opens and closes draft preview modal cleanly', () => {
    document.body.innerHTML = `
      <div id="draftPreviewModal" class="payment-modal-overlay hidden">
        <div id="draftDocumentContainer"></div>
      </div>
      <button id="previewDraftBtn"></button>
    `;

    openDraftPreviewModal('en');
    const modal = document.getElementById('draftPreviewModal');
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(document.body.style.overflow).toBe('hidden');

    closeDraftPreviewModal();
    expect(modal.classList.contains('hidden')).toBe(true);
    expect(document.body.style.overflow).toBe('');
  });

  it('renders alternate executor in EN, TE, and HI drafts when provided', () => {
    const dataWithAltExec = {
      ...mockWillData,
      executor: {
        name: 'Haritha Dasari',
        relation: 'Sister',
        alternateName: 'Kavitha Dasari',
        alternateRelation: 'Cousin'
      }
    };

    const htmlEn = renderDraftContent(dataWithAltExec, 'en');
    expect(htmlEn).toContain('Haritha Dasari');
    expect(htmlEn).toContain('Alternate Executor');
    expect(htmlEn).toContain('Kavitha Dasari');
    expect(htmlEn).toContain('(Cousin)');

    const htmlTe = renderDraftContent(dataWithAltExec, 'te');
    expect(htmlTe).toContain('Haritha Dasari');
    expect(htmlTe).toContain('ప్రత్యామ్నాయ ఎగ్జిక్యూటర్ (Alternate Executor)');
    expect(htmlTe).toContain('Kavitha Dasari');

    const htmlHi = renderDraftContent(dataWithAltExec, 'hi');
    expect(htmlHi).toContain('Haritha Dasari');
    expect(htmlHi).toContain('वैकल्पिक निष्पादक (Alternate Executor)');
    expect(htmlHi).toContain('Kavitha Dasari');
  });

  it('renders explicit residuary clause for sole beneficiary when residuary.allocations is provided across EN, TE, and HI', () => {
    const singleBenData = {
      ...mockWillData,
      beneficiaries: [
        { id: 1, name: 'Ganesh Dasari', relation: 'Brother' }
      ],
      residuary: {
        allocations: [{ beneficiaryId: 1, percentage: 100 }]
      }
    };

    const htmlEn = renderDraftContent(singleBenData, 'en');
    expect(htmlEn).toContain('designated residuary beneficiary');
    expect(htmlEn).toContain('Ganesh Dasari</strong> (Brother) &mdash; 100% absolute share');

    const htmlTe = renderDraftContent(singleBenData, 'te');
    expect(htmlTe).toContain('స్పష్టమైన అవశిష్ట ఆస్తి సూచన ప్రకారం');
    expect(htmlTe).toContain('Ganesh Dasari');
    expect(htmlTe).toContain('100% వాటా');

    const htmlHi = renderDraftContent(singleBenData, 'hi');
    expect(htmlHi).toContain('स्पष्ट अवशिष्ट संपत्ति निर्देश के अनुसार');
    expect(htmlHi).toContain('Ganesh Dasari');
    expect(htmlHi).toContain('100% हिस्सा');
  });

  it('renders explicit residuary clause for multiple beneficiaries when residuary.allocations is provided across EN, TE, and HI', () => {
    const multiResiduaryData = {
      ...mockWillData,
      residuary: {
        allocations: [
          { beneficiaryId: 1, percentage: 50 },
          { beneficiaryId: 2, percentage: 50 }
        ]
      }
    };

    const htmlEn = renderDraftContent(multiResiduaryData, 'en');
    expect(htmlEn).toContain('explicitly specified residuary proportions:');
    expect(htmlEn).toContain('Haritha Dasari');
    expect(htmlEn).toContain('Jayamma Dasari');

    const htmlTe = renderDraftContent(multiResiduaryData, 'te');
    expect(htmlTe).toContain('మిగిలిన ఆస్తుల నిబంధన');
    expect(htmlTe).toContain('Haritha Dasari');
    expect(htmlTe).toContain('50% వాటా');

    const htmlHi = renderDraftContent(multiResiduaryData, 'hi');
    expect(htmlHi).toContain('अवशिष्ट संपत्ति नियम');
    expect(htmlHi).toContain('Haritha Dasari');
    expect(htmlHi).toContain('50% हिस्सा');
  });

  it('WP1: strips all synthetic PII, trigger names, fabricated trustees, and default cities across EN, TE, and HI for blank and minimal drafts', () => {
    const forbiddenSyntheticStrings = [
      'Kailash Sharma',
      'కైలాష్ శర్మ',
      'कैलाश शर्मा',
      'R.P. Kumar',
      'ఆర్.పి. కుమార్',
      'ఆర్.పి. కుమార్ కుమారుడు',
      'आर.पी. कुमार',
      'Habsiguda',
      'Tarnaka',
      'Srinivasa Towers',
      'Vijayapuri Colony',
      'सुनीता शर्मा',
      'सुरेश शर्मा',
      'Hyderabad',
      'హైదరాబాద్',
      'हैदराबाद',
      '34:33:33'
    ];

    const blankDraft = { personal: {}, assets: [], beneficiaries: [], executor: {} };
    const minimalTriggerDraft = {
      personal: { fullName: 'Ramesh', dob: '1980-05-10', religion: '' },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'Savings Account', value: '50000' }],
      beneficiaries: [{ id: 1, name: 'Asha', relation: 'Minor Daughter (Under 18)', guardian: 'Meera' }],
      executor: { name: 'Suresh', relation: 'Brother', alternateName: 'Rajesh', alternateRelation: 'Friend' }
    };

    for (const draft of [blankDraft, minimalTriggerDraft]) {
      for (const lang of ['en', 'te', 'hi']) {
        const html = renderDraftContent(draft, lang);
        for (const forbidden of forbiddenSyntheticStrings) {
          expect(html).not.toContain(forbidden);
        }
      }
    }

    // Blank draft must not fabricate 'Hindu' personal law
    const blankEn = renderDraftContent(blankDraft, 'en');
    expect(blankEn).not.toContain('professing <strong>Hindu</strong>');

    // User-entered executor & beneficiary names without synthetic trigger KYC still render as executor (NOT promoted to trustee)
    const triggerHi = renderDraftContent(minimalTriggerDraft, 'hi');
    expect(triggerHi).toContain('Ramesh');
    expect(triggerHi).toContain('Suresh');
    expect(triggerHi).toContain('Rajesh');
    expect(triggerHi).toContain('<strong>Suresh (Brother)</strong> को अपना निष्पादक (Executor)');
    expect(triggerHi).toContain('[ट्रस्टी नियुक्ति निर्दिष्ट नहीं है]');
    expect(triggerHi).not.toContain('मेरे निष्पादक <strong>Suresh</strong>');
  });

  it('WP1: renders valid explicit residuary.allocations across EN/TE/HI and never infers residue for zero, one, or multiple beneficiaries when omitted or invalid', () => {
    const explicitResiduaryData = {
      ...mockWillData,
      assets: [
        { id: 1, type: 'Bank Account / FD', desc: 'Account A', value: '100000', allocations: [{ beneficiaryId: 1, percentage: 70 }, { beneficiaryId: 2, percentage: 30 }] },
        { id: 2, type: 'Bank Account / FD', desc: 'Account B', value: '100000', allocations: [{ beneficiaryId: 1, percentage: 20 }, { beneficiaryId: 2, percentage: 80 }] }
      ],
      residuary: {
        allocations: [
          { beneficiaryId: 1, percentage: 60 },
          { beneficiaryId: 2, percentage: 40 }
        ]
      }
    };

    const htmlEn = renderDraftContent(explicitResiduaryData, 'en');
    expect(htmlEn).toContain('Haritha Dasari</strong> (Sister) &mdash; 60% absolute share');
    expect(htmlEn).toContain('Jayamma Dasari</strong> (Mother) &mdash; 40% absolute share');

    const htmlTe = renderDraftContent(explicitResiduaryData, 'te');
    expect(htmlTe).toContain('60% వాటా');
    expect(htmlTe).toContain('40% వాటా');

    const htmlHi = renderDraftContent(explicitResiduaryData, 'hi');
    expect(htmlHi).toContain('60% हिस्सा');
    expect(htmlHi).toContain('40% हिस्सा');

    // Helper to isolate Section VII Residuary Estate block cleanly across EN/TE/HI
    const extractSectionVII = (html) => html.split('SECTION VII')[1].split('SECTION VIII')[0];

    // Case 1: Multiple beneficiaries WITHOUT explicit residuary.allocations (even with uniform 50/50 or conflicting 70/30 asset splits)
    for (const multiWithoutResiduary of [
      mockWillData,
      { ...explicitResiduaryData, residuary: undefined },
      { ...explicitResiduaryData, residuary: { allocations: [{ beneficiaryId: 1, percentage: 60 }] } } // invalid < 100%
    ]) {
      const mEn = renderDraftContent(multiWithoutResiduary, 'en');
      const secEn = extractSectionVII(mEn);
      expect(secEn).toContain('[RESIDUARY DISTRIBUTION NOT SPECIFIED]');
      expect(secEn).toContain("testator's explicit residuary instructions");
      expect(secEn).not.toContain('equal');
      expect(secEn).not.toContain('70% absolute share');
      expect(mEn).not.toContain('divided equally');
      expect(mEn).not.toContain('in equal shares');

      const mTe = renderDraftContent(multiWithoutResiduary, 'te');
      const secTe = extractSectionVII(mTe);
      expect(secTe).toContain('[అవశిష్ట ఆస్తి పంపిణీ పేర్కొనబడలేదు]');
      expect(secTe).not.toContain('సమాన');

      const mHi = renderDraftContent(multiWithoutResiduary, 'hi');
      const secHi = extractSectionVII(mHi);
      expect(secHi).toContain('[अवशिष्ट संपत्ति वितरण निर्दिष्ट नहीं है]');
      expect(secHi).not.toContain('समान');
      expect(mHi).not.toContain('समान रूप से बांटी जाएगी');
    }

    // Case 2: Single listed beneficiary WITHOUT explicit residuary.allocations must NOT be awarded entire residue
    const singleWithoutResiduary = {
      ...mockWillData,
      beneficiaries: [{ id: 1, name: 'Ganesh Dasari', relation: 'Brother' }],
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'Savings', value: '100000', allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      residuary: undefined
    };

    const sEn = extractSectionVII(renderDraftContent(singleWithoutResiduary, 'en'));
    expect(sEn).toContain('[RESIDUARY DISTRIBUTION NOT SPECIFIED]');
    expect(sEn).not.toContain('sole designated beneficiary');
    expect(sEn).not.toContain('devolve entirely and absolutely');
    expect(sEn).not.toContain('equal');

    const sTe = extractSectionVII(renderDraftContent(singleWithoutResiduary, 'te'));
    expect(sTe).toContain('[అవశిష్ట ఆస్తి పంపిణీ పేర్కొనబడలేదు]');
    expect(sTe).not.toContain('ఏకైక');
    expect(sTe).not.toContain('సమాన');

    const sHi = extractSectionVII(renderDraftContent(singleWithoutResiduary, 'hi'));
    expect(sHi).toContain('[अवशिष्ट संपत्ति वितरण निर्दिष्ट नहीं है]');
    expect(sHi).not.toContain('एकमात्र');
    expect(sHi).not.toContain('समान');
  });

  it('WP1: disables misleading ISA 1925 draft preview for confirmed GOA_APPLICABLE estates across EN, TE, and HI with conditional wording and regional PDF-deferred notices', () => {
    const testUid = 'usr-wp1-goa';
    const testWillId = 'will-wp1-goa';
    const authContext = createTestAuthContext({ userId: testUid, willId: testWillId, purpose: 'LEGAL_EVALUATION' });
    authContext.claims.snapshotHash = '9'.repeat(64);
    const clauseBEvidence = createTrustedServerEvidenceFixture({
      userId: testUid,
      willId: testWillId,
      documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
      documentRef: 'ASSENTO-SAL-1962/11',
      issuingAuthority: 'Civil Registrar Office of Salcete',
      issueDate: '1962-05-10',
      verifiedParties: 'Parents Pedro & Maria Fernandes',
      claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-WP1-GOA',
        evidenceId: 'ev-wp1-goa',
        statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
      }
    });

    const goaData = {
      willId: testWillId,
      personal: {
        fullName: 'Pedro Fernandes',
        gender: 'Male',
        religion: 'Christian',
        dob: '1962-05-10',
        pob: 'Margao, Goa',
        parentsPortugueseRegime: true,
        clauseBEvidence,
        addressLine1: 'Borda',
        addressCity: 'Margao',
        addressState: 'Goa',
        pincode: '403601',
        authenticatedServerContext: authContext
      },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI Margao', value: '500000' }],
      beneficiaries: [{ id: 1, name: 'Ana Fernandes', relation: 'Daughter' }]
    };

    for (const lang of ['en', 'te', 'hi']) {
      const html = renderDraftContent(goaData, lang);
      expect(html).toContain('statutory-advisory-banner');
      expect(html).toContain('GOA STATUTORY REGIME NOTICE');
      expect(html).toContain('Goa Act 23 of 2016');
      expect(html).toContain('Section 333 Open Will deed');
      expect(html).toContain('remain subject to authoritative legal evaluation and verification');
      expect(html).not.toContain('will be generated as');
      expect(html).not.toContain('Margao/Panaji');
      expect(html).not.toContain('LAST WILL AND TESTAMENT');
      expect(html).not.toContain('DECLARATION OF ABSOLUTE SELF-ACQUIRED PROPERTIES');
    }

    const goaTe = renderDraftContent(goaData, 'te');
    expect(goaTe).toContain('regional-pdf-deferred-banner');
    expect(goaTe).toContain('TELUGU PDF GENERATION DEFERRED');

    const goaHi = renderDraftContent(goaData, 'hi');
    expect(goaHi).toContain('regional-pdf-deferred-banner');
    expect(goaHi).toContain('HINDI PDF GENERATION DEFERRED');
  });

  it('WP1: includes prominent PDF-generation-deferred notice in Telugu and Hindi previews', () => {
    const htmlTe = renderDraftContent(mockWillData, 'te');
    expect(htmlTe).toContain('regional-pdf-deferred-banner');
    expect(htmlTe).toContain('TELUGU PDF GENERATION DEFERRED');

    const htmlHi = renderDraftContent(mockWillData, 'hi');
    expect(htmlHi).toContain('regional-pdf-deferred-banner');
    expect(htmlHi).toContain('HINDI PDF GENERATION DEFERRED');
  });

  it('WP1: disables ISA 1925 draft preview for GOA_STATUS_UNDETERMINED estates across EN, TE, and HI', () => {
    const undeterminedGoaData = {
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
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'HDFC Panaji', value: '200000' }],
      beneficiaries: [{ id: 1, name: 'Maria Mascarenhas', relation: 'Spouse' }]
    };

    for (const lang of ['en', 'te', 'hi']) {
      const html = renderDraftContent(undeterminedGoaData, lang);
      expect(html).toContain('statutory-advisory-banner');
      expect(html).toContain('JURISDICTION VERIFICATION REQUIRED');
      expect(html).toContain('Final Will generation remains blocked until verified');
      expect(html).toContain('goa-preview-limitation-notice');
      expect(html).not.toContain('LAST WILL AND TESTAMENT');
      expect(html).not.toContain('DECLARATION OF ABSOLUTE SELF-ACQUIRED PROPERTIES');
      expect(html).not.toContain('కడపటి ఇష్టపూర్వక మరణ శాసన పత్రము (LAST WILL)');
      expect(html).not.toContain('अंतिम इच्छा पत्र / वसीयतनामा (LAST WILL)');
    }

    expect(renderDraftContent(undeterminedGoaData, 'te')).toContain('TELUGU PDF GENERATION DEFERRED');
    expect(renderDraftContent(undeterminedGoaData, 'hi')).toContain('HINDI PDF GENERATION DEFERRED');
  });

  it('WP1: decouples Clause IV(e) securities distribution ratio from residuary allocations and avoids unestablished ratios when conflicting', () => {
    const securitiesVsResiduary = {
      ...mockWillData,
      assets: [
        {
          id: 1,
          type: 'Demat Account / Shares / Equity',
          desc: 'Zerodha Equity Portfolio',
          value: '1000000',
          allocations: [
            { beneficiaryId: 1, percentage: 80 },
            { beneficiaryId: 2, percentage: 20 }
          ]
        }
      ],
      residuary: {
        allocations: [
          { beneficiaryId: 1, percentage: 30 },
          { beneficiaryId: 2, percentage: 70 }
        ]
      }
    };

    const htmlUnambiguous = renderDraftContent(securitiesVsResiduary, 'en');
    const secIV = htmlUnambiguous.split('SECTION IV')[1].split('SECTION V')[0];
    expect(secIV).toContain('in the asset ratio 80:20');
    expect(secIV).not.toContain('30:70');

    // Conflicting allocations across multiple securities holdings -> non-presumptive Clause IV(e) without ratio or balancing claim
    const conflictingSecurities = {
      ...securitiesVsResiduary,
      assets: [
        ...securitiesVsResiduary.assets,
        {
          id: 2,
          type: 'Mutual Funds / Demat',
          desc: 'Index Mutual Fund',
          value: '500000',
          allocations: [
            { beneficiaryId: 1, percentage: 40 },
            { beneficiaryId: 2, percentage: 60 }
          ]
        }
      ]
    };

    const htmlConflicting = renderDraftContent(conflictingSecurities, 'en');
    const secIVConflicting = htmlConflicting.split('SECTION IV')[1].split('SECTION V')[0];
    expect(secIVConflicting).toContain('explicit asset-level allocations recorded in Section V');
    expect(secIVConflicting).not.toContain('in the asset ratio');
    expect(secIVConflicting).not.toContain('in the ratio');
    expect(secIVConflicting).not.toContain('cash-balancing payment');
    expect(secIVConflicting).not.toContain('30:70');
  });

  it('WP1: never infers minor-trust trustee appointments from executor or beneficiary fields across EN, TE, and HI', () => {
    const minorTrustData = {
      ...mockWillData,
      beneficiaries: [
        { id: 1, name: 'Lakshmi Dasari', relation: 'Spouse' },
        { id: 2, name: 'Rohan Dasari', relation: 'Minor Son (Under 18)', guardian: 'Lakshmi Dasari' }
      ],
      executor: {
        name: 'Suresh Executor',
        relation: 'Brother',
        alternateName: 'Rajesh Alternate',
        alternateRelation: 'Friend'
      }
    };

    const enHtml = renderDraftContent(minorTrustData, 'en');
    const enTrust = enHtml.split('TESTAMENTARY TRUST &amp; MINORITY PROTECTION:')[1].split('SECTION VI')[0];
    expect(enTrust).toContain('[TESTAMENTARY TRUSTEE NOT SPECIFIED]');
    expect(enTrust).toContain('[ALTERNATE TRUSTEE NOT SPECIFIED]');
    expect(enTrust).not.toContain('LAKSHMI DASARI');
    expect(enTrust).not.toContain('SURESH EXECUTOR');
    expect(enTrust).not.toContain('RAJESH ALTERNATE');
    const enSuccessorClause = enTrust.split('(b) Successor Trustees:')[1].split('(c) Administration')[0];
    expect(enSuccessorClause).not.toContain('Indian Trusts Act');
    expect(enSuccessorClause).not.toContain('Court of competent jurisdiction');
    expect(enTrust).toContain('applicable trust law under the Indian Trusts Act, 1882');

    const teHtml = renderDraftContent(minorTrustData, 'te');
    const teTrust = teHtml.split('మైనర్ల సంరక్షణ')[1].split('SECTION VI')[0];
    expect(teTrust).toContain('[ట్రస్టీ నియామకం పేర్కొనబడలేదు]');
    expect(teTrust).toContain('[ప్రత్యామ్నాయ ట్రస్టీ పేర్కొనబడలేదు]');
    expect(teTrust).not.toContain('Lakshmi Dasari');
    expect(teTrust).not.toContain('Suresh Executor');
    expect(teTrust).not.toContain('Rajesh Alternate');
    expect(teTrust).not.toContain('1882');
    expect(teTrust).not.toContain('న్యాయస్థానం ద్వారా నిర్ధారించబడుతుంది');

    const hiHtml = renderDraftContent(minorTrustData, 'hi');
    const hiTrust = hiHtml.split('नाबालिग उत्तराधिकारी संरक्षण')[1].split('SECTION VI')[0];
    expect(hiTrust).toContain('[ट्रस्टी नियुक्ति निर्दिष्ट नहीं है]');
    expect(hiTrust).toContain('[स्थानापन्न ट्रस्टी निर्दिष्ट नहीं है]');
    expect(hiTrust).not.toContain('Lakshmi Dasari');
    expect(hiTrust).not.toContain('Suresh Executor');
    expect(hiTrust).not.toContain('Rajesh Alternate');
    expect(hiTrust).not.toContain('1882');
    expect(hiTrust).not.toContain('न्यायालय द्वारा उत्तरवर्ती ट्रस्टी');

    // When primary and alternate trustees are supplied, English preview must still omit unsupported Court-appointment claim
    const withAltTrustee = {
      ...minorTrustData,
      trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'Karthik Rao' }
    };
    const enAltTrust = renderDraftContent(withAltTrustee, 'en')
      .split('TESTAMENTARY TRUST &amp; MINORITY PROTECTION:')[1]
      .split('SECTION VI')[0];
    expect(enAltTrust).toContain('ADV. PRIYA RAO');
    expect(enAltTrust).toContain('KARTHIK RAO');
    const enAltSuccessorClause = enAltTrust.split('(b) Successor Trustees:')[1].split('(c) Administration')[0];
    expect(enAltSuccessorClause).not.toContain('Indian Trusts Act');
    expect(enAltSuccessorClause).not.toContain('Court of competent jurisdiction');
    expect(enAltTrust).toContain('applicable trust law under the Indian Trusts Act, 1882');

    // Required Change C: draftPreview rejects placeholder names like pdfEnglish does
    for (const placeholder of ['TBD', 'N/A', 'NA', 'None', 'Executor', 'Guardian', 'Nominated Trustee', 'Test', 'Sample', 'Dummy']) {
      const placeholderHtml = renderDraftContent({
        ...minorTrustData,
        trustees: { primaryName: placeholder, alternateName: placeholder }
      }, 'en');
      const placeholderTrust = placeholderHtml
        .split('TESTAMENTARY TRUST &amp; MINORITY PROTECTION:')[1]
        .split('SECTION VI')[0];
      expect(placeholderTrust, placeholder).toContain('[TESTAMENTARY TRUSTEE NOT SPECIFIED]');
      expect(placeholderTrust, placeholder).toContain('[ALTERNATE TRUSTEE NOT SPECIFIED]');
    }
  });

  it('WP1: uses validatedPropAllocs for repairsBreakdown with non-presumptive fallback on invalid property allocations, and orders ratios deterministically by beneficiary order', () => {
    const baseFlatWithSpouseAndChildren = {
      ...mockWillData,
      beneficiaries: [
        { id: 1, name: 'Meera Dasari', relation: 'Spouse' },
        { id: 2, name: 'Arjun Dasari', relation: 'Son' },
        { id: 3, name: 'Kavya Dasari', relation: 'Daughter' }
      ],
      assets: [
        {
          id: 1,
          type: 'Residential Property / Flat',
          desc: 'Flat 101, Jubilee Residency',
          value: '9000000',
          allocations: []
        }
      ]
    };

    // Case 1: Invalid or missing property allocations (empty, sum != 100%, duplicate beneficiary, unknown beneficiary)
    const invalidCases = [
      [], // missing allocations
      [{ beneficiaryId: 2, percentage: 40 }, { beneficiaryId: 3, percentage: 40 }], // sums to 80
      [{ beneficiaryId: 2, percentage: 50 }, { beneficiaryId: 2, percentage: 50 }], // duplicate beneficiary
      [{ beneficiaryId: 2, percentage: 60 }, { beneficiaryId: 999, percentage: 40 }] // unknown beneficiaryId
    ];

    for (const badAllocs of invalidCases) {
      const badDraft = {
        ...baseFlatWithSpouseAndChildren,
        assets: [{ ...baseFlatWithSpouseAndChildren.assets[0], allocations: badAllocs }]
      };
      const html = renderDraftContent(badDraft, 'en');
      const secV = html.split('SECTION V')[1].split('SECTION VI')[0];
      expect(secV).toContain('property ownership shares not established in this preview and requiring verification before execution');
      expect(secV).not.toContain('verified ownership shares under this Will');
      expect(secV).not.toContain('ownership shares are already verified');
      expect(secV).not.toContain('in accordance with their recorded ownership shares');
      expect(secV).not.toContain('% by Arjun');
      expect(secV).not.toContain('% by Kavya');
      expect(secV).not.toContain('% by co-owner');
    }

    // Case 2: Reversed allocation-row order produces identical beneficiary-ordered ratio strings for both property and securities
    const orderedDraft = {
      ...baseFlatWithSpouseAndChildren,
      beneficiaries: [
        { id: 1, name: 'Meera Dasari', relation: 'Spouse' },
        { id: 2, name: 'Arjun Dasari', relation: 'Son' }
      ],
      assets: [
        {
          id: 1,
          type: 'Residential Property / Flat',
          desc: 'Flat 101, Jubilee Residency',
          value: '9000000',
          allocations: [
            { beneficiaryId: 1, percentage: 75 },
            { beneficiaryId: 2, percentage: 25 }
          ]
        },
        {
          id: 2,
          type: 'Demat Account / Equity Shares',
          desc: 'NSDL Equity Holdings',
          value: '1000000',
          allocations: [
            { beneficiaryId: 1, percentage: 80 },
            { beneficiaryId: 2, percentage: 20 }
          ]
        }
      ]
    };

    const reversedDraft = {
      ...orderedDraft,
      assets: [
        {
          ...orderedDraft.assets[0],
          allocations: [...orderedDraft.assets[0].allocations].reverse()
        },
        {
          ...orderedDraft.assets[1],
          allocations: [...orderedDraft.assets[1].allocations].reverse()
        }
      ]
    };

    const orderedHtml = renderDraftContent(orderedDraft, 'en');
    const reversedHtml = renderDraftContent(reversedDraft, 'en');

    const orderedSecIV = orderedHtml.split('SECTION IV')[1].split('SECTION V')[0];
    const reversedSecIV = reversedHtml.split('SECTION IV')[1].split('SECTION V')[0];
    expect(orderedSecIV).toContain('in the asset ratio 80:20');
    expect(reversedSecIV).toContain('in the asset ratio 80:20');
    expect(reversedSecIV).not.toContain('20:80');

    const orderedSecV = orderedHtml.split('SECTION V')[1].split('SECTION VI')[0];
    const reversedSecV = reversedHtml.split('SECTION V')[1].split('SECTION VI')[0];
    expect(orderedSecV).toContain('in the ratio 75:25');
    expect(reversedSecV).toContain('in the ratio 75:25');
    expect(reversedSecV).not.toContain('25:75');
    expect(orderedSecV).toContain('75% by Meera, 25% by Arjun');
    expect(reversedSecV).toContain('75% by Meera, 25% by Arjun');
    expect(reversedSecV).not.toContain('25% by Arjun, 75% by Meera');
  });
});

