import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { generateEnglishWillPDFDynamic } from '../../js/services/pdfEnglish.js';
import { assertWinAnsiDynamicText } from '../../js/legal/winAnsiValidator.js';
import { setCryptographicContextVerifier, setCryptographicTicketVerifier } from '../../js/legal/evidenceValidator.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';

const require = createRequire(import.meta.url);

beforeAll(() => {
  if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  }
  const { verifyTicketSignature, verifyCryptographicContextToken } = require('../../functions/evidenceVerificationEngine.cjs');
  setCryptographicTicketVerifier(verifyTicketSignature);
  setCryptographicContextVerifier(verifyCryptographicContextToken);
});

function createValidNonGoaWill(overrides = {}) {
  const userId = overrides.userId || 'usr_eng_winansi_001';
  const willId = overrides.willId || 'will_eng_winansi_001';
  const snapshotHash = overrides.snapshotHash || 'a'.repeat(64);
  const auth = createTestAuthContext({
    userId,
    willId,
    purpose: 'LEGAL_EVALUATION'
  });
  auth.claims.snapshotHash = snapshotHash;
  auth.claims.jurisdictionStatus = 'GOA_NOT_APPLICABLE';
  const parentsRestOfIndiaEvidence = createTrustedServerEvidenceFixture({
    userId,
    willId,
    documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
    documentRef: 'ROI-DOM-MH-2026/01',
    issuingAuthority: 'Tahsildar Office Pune',
    issueDate: '2020-01-10',
    verifiedParties: 'Parents Kailash & Sunita Sharma',
    reviewerRole: 'ADVOCATE',
    enrollmentNumber: 'MH/456/2000',
    verifiedBy: 'Advocate A. K. Joshi',
    claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-ROI-MH-01',
      evidenceId: 'ev_roi_mh_01',
      statutoryFact: 'REST_OF_INDIA_DOMICILE',
      reviewerEnrollment: 'MH/456/2000'
    }
  });
  return {
    userId,
    willId,
    snapshotHash,
    authenticatedServerContext: auth,
    personal: {
      fullName: 'Ramesh Kailash Sharma',
      fatherName: 'Kailash Sharma',
      motherName: 'Sunita Sharma',
      occupation: 'Engineer',
      dob: '1978-08-15',
      gender: 'Male',
      religion: 'Hindu',
      maritalStatus: 'MARRIED',
      placeOfBirth: 'Pune, Maharashtra',
      pob: 'Pune, Maharashtra',
      fatherPob: 'Pune, Maharashtra',
      motherPob: 'Pune, Maharashtra',
      parentsPortugueseRegime: false,
      parentsRestOfIndiaGoverned: true,
      parentsRestOfIndiaEvidence,
      addressLine1: 'Flat 402, Royal Palms, Aundh',
      addressCity: 'Pune',
      addressState: 'Maharashtra',
      addressPincode: '411007',
      phone: '9876543210',
      email: 'ramesh@example.com',
      willExecutionDate: '2026-12-20',
      willExecutionPlace: 'Pune, Maharashtra',
      isSpecialMarriageAct: false,
      authenticatedServerContext: auth
    },
    assets: [
      {
        id: 'a1',
        type: 'Bank Account / FD',
        desc: 'HDFC Savings Account',
        value: 150000,
        ownershipPercentage: 100,
        details: { bankName: 'HDFC Bank', last4: '4321' },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      }
    ],
    beneficiaries: [
      { id: 'b1', name: 'Anita Sharma', relation: 'Spouse', phone: '9876543211' }
    ],
    residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] },
    executor: { name: 'Vikram Sharma', relation: 'Brother', phone: '9876543212' },
    trustees: { primaryName: 'Meera Joshi', alternateName: 'Arvind Joshi' },
    witnesses: [
      { name: 'Suresh Patil', address: 'Baner, Pune' },
      { name: 'Kiran Deshmukh', address: 'Kothrud, Pune' }
    ],
    ...overrides
  };
}

describe('English PDF WinAnsi safeguards (pdfEnglish.js)', () => {
  it('generates valid English PDF bytes with no null-byte stretching or corrupted ¹ glyph', async () => {
    const will = createValidNonGoaWill();
    const doc = await generateEnglishWillPDFDynamic(will, {
      personalLaw: { regime: 'HINDU', requiresLegalReview: false }
    });
    const raw = doc.output();
    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(raw.includes('%%EOF')).toBe(true);
    // Check raw content streams have no UTF-16 null-byte stretching or corrupted Rupee glyph
    const streams = [];
    for (let p = 1; p <= doc.getNumberOfPages(); p++) {
      const pageData = doc.internal.pages[p];
      streams.push(Array.isArray(pageData) ? pageData.join('\n') : String(pageData || ''));
    }
    const allStreams = streams.join('\n');
    expect(allStreams).not.toMatch(/\\0A\\0m\\0t/);
    expect(allStreams).not.toContain('¹');
    expect(allStreams).toContain('Ramesh Kailash Sharma');
  });

  it('normalizes ₹ to Rs. in rendered English PDF bytes without emitting ¹ or null-byte stretching', async () => {
    const will = createValidNonGoaWill();
    will.assets[0].desc = 'Fixed Deposit of ₹1,50,000';
    const doc = await generateEnglishWillPDFDynamic(will, {
      personalLaw: { regime: 'HINDU', requiresLegalReview: false }
    });
    const streams = [];
    for (let p = 1; p <= doc.getNumberOfPages(); p++) {
      const pageData = doc.internal.pages[p];
      streams.push(Array.isArray(pageData) ? pageData.join('\n') : String(pageData || ''));
    }
    const allStreams = streams.join('\n');
    expect(allStreams).toContain('Rs.');
    expect(allStreams).not.toContain('¹');
    expect(allStreams).not.toContain('₹');
    expect(allStreams).not.toMatch(/\\0[A-Za-z0-9]/);
  });

  it('rejects U+0921 (ड) with ERR_PDF_UNSUPPORTED_CHARACTER and ZERO PII, matching strict non-Goa server validator (parity)', async () => {
    const bad = 'ड';
    const fieldMutators = [
      ['personal.fullName', (w) => { w.personal.fullName = `Ramesh ${bad}`; }],
      ['personal.fatherName', (w) => { w.personal.fatherName = `Kailash ${bad}`; }],
      ['personal.motherName', (w) => { w.personal.motherName = `Sunita ${bad}`; }],
      ['personal.addressLine1', (w) => { w.personal.addressLine1 = `Flat 402 ${bad}`; }],
      ['personal.addressCity', (w) => { w.personal.addressCity = `Pune ${bad}`; }],
      ['personal.addressState', (w) => { w.personal.addressState = `Maharashtra ${bad}`; }],
      ['personal.addressPincode', (w) => { w.personal.addressPincode = `411007 ${bad}`; }],
      ['assets[0].desc', (w) => { w.assets[0].desc = `HDFC FD ${bad}`; }],
      ['assets[0].details.bankName', (w) => { w.assets[0].details.bankName = `HDFC ${bad}`; }],
      ['assets[0].details.last4', (w) => { w.assets[0].details.last4 = `4321${bad}`; }],
      ['assets[0].registrationNo', (w) => { w.assets[0].registrationNo = `REG-${bad}`; }],
      ['assets[0].sro', (w) => { w.assets[0].sro = `SRO-${bad}`; }],
      ['beneficiaries[0].name', (w) => { w.beneficiaries[0].name = `Anita ${bad}`; }],
      ['beneficiaries[0].relation', (w) => { w.beneficiaries[0].relation = `Spouse ${bad}`; }],
      ['beneficiaries[0].relationship', (w) => { w.beneficiaries[0].relationship = `Spouse ${bad}`; }],
      ['executor.name', (w) => { w.executor.name = `Vikram ${bad}`; }],
      ['executor.relation', (w) => { w.executor.relation = `Brother ${bad}`; }],
      ['trustees.primaryName', (w) => { w.trustees.primaryName = `Meera ${bad}`; }],
      ['trustees.alternateName', (w) => { w.trustees.alternateName = `Arvind ${bad}`; }],
      ['witnesses[0].name', (w) => { w.witnesses[0].name = `Suresh ${bad}`; }],
      ['witnesses[0].address', (w) => { w.witnesses[0].address = `Baner ${bad}`; }],
      ['notes (unrendered)', (w) => { w.notes = `Special note ${bad}`; }]
    ];

    const parityMisses = [];
    for (const [label, mutate] of fieldMutators) {
      const will = createValidNonGoaWill();
      mutate(will);

      let pdfRejected = false;
      let pdfErr = null;
      try {
        await generateEnglishWillPDFDynamic(will, {
          personalLaw: { regime: 'HINDU', requiresLegalReview: false }
        });
      } catch (err) {
        pdfRejected = Boolean(err);
        pdfErr = err;
      }
      if (!label.includes('(unrendered)')) {
        expect(pdfRejected, `pdfEnglish.js must reject ${label}`).toBe(true);
      }
      const isWinAnsiErr = pdfErr?.code === 'ERR_PDF_UNSUPPORTED_CHARACTER' || String(pdfErr?.message || '').includes('ERR_PDF_UNSUPPORTED_CHARACTER');
      if (isWinAnsiErr) {
        expect(String(pdfErr?.message || '')).not.toContain('Ramesh');
        expect(String(pdfErr?.message || '')).not.toContain(bad);
      }

      // Strict non-Goa server validator (normalize: false) must ALSO reject EVERY field the PDF rejects
      let serverRejected = false;
      try {
        assertWinAnsiDynamicText(will, { normalize: false });
      } catch (err) {
        serverRejected = err?.code === 'ERR_PDF_UNSUPPORTED_CHARACTER' || String(err?.message).includes('ERR_PDF_UNSUPPORTED_CHARACTER');
      }
      if (pdfRejected && !serverRejected) {
        parityMisses.push(label);
      }
    }
    expect(parityMisses, `Parity misses (PDF rejected, server missed): ${parityMisses.join(', ')}`).toEqual([]);
  });

  it('rejected English PDF in generate-pdf.js does NOT consume the issuance JTI token or any version slot', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const generatePdfHandler = require('../../api/generate-pdf.js');
    const { issuePdfIssuanceToken } = require('../../functions/evidenceVerificationEngine.cjs');
    const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
    const { buildApprovalClaims, deterministicCanonicalJson } = require('../../api/_lib/validation/releaseApprovalValidator.js');

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
    const rendererBytes = fs.readFileSync(path.resolve(process.cwd(), 'js/services/pdfEnglish.js'));
    const rendererSha256 = crypto.createHash('sha256').update(rendererBytes).digest('hex');
    const approvalId = 'APR_ENG_NOTOKEN_1';
    const keyId = 'KEY_ENG_NOTOKEN_1';
    const baseApprovalDoc = {
      approvalId,
      approvedByLegal: true,
      approvedByProduct: true,
      keyAlgorithm: 'Ed25519',
      keyId,
      approvedAt: '2026-01-01T00:00:00.000Z',
      legalSignOff: {
        approved: true,
        approverUid: 'legal_counsel_eng',
        approverName: 'Adv. Meera Iyer',
        approverRole: 'LEGAL_COUNSEL',
        barEnrollmentNumber: 'MH/1234/2012',
        writtenOpinionRef: 'OP-ENG-2026-01',
        writtenOpinionSha256: 'a'.repeat(64),
        approvedAt: '2026-01-01T00:00:00.000Z'
      },
      permittedRegimes: ['HINDU'],
      productSignOff: {
        approved: true,
        approverUid: 'product_owner_eng',
        approverName: 'Rohan Sharma',
        approverRole: 'PRODUCT_OWNER',
        releaseChecklistRef: 'CHK-ENG-2026-01',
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
    const approvalCanonical = deterministicCanonicalJson(buildApprovalClaims(baseApprovalDoc));
    const approvalSig = crypto.sign(null, Buffer.from(approvalCanonical, 'utf8'), privateKey).toString('hex');
    const approvalDoc = { ...baseApprovalDoc, signature: approvalSig };
    const releaseApprovalHash = crypto.createHash('sha256').update(approvalCanonical, 'utf8').digest('hex');
    const releaseGovernanceConfig = {
      env: {
        SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
        SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
        SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
        SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKeyPem,
        SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_counsel_eng',
        SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
        SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_owner_eng',
        SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
      }
    };

    const uid = 'usr_eng_notoken_001';
    const willId = `will-${uid}`;
    const orderId = 'SW_ORD_ENG_NOTOKEN_1';
    const evalId = 'eval_eng_notoken_1';
    const will = createValidNonGoaWill({ userId: uid, willId });
    will.personal.fullName = 'Ramesh ड Sharma'; // U+0921 unsupported char

    const canonical = canonicalizeWillSnapshot({ ...will, willId, userId: uid });
    const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');

    const store = new Map();
    const orderData = {
      orderId,
      uid,
      willId,
      status: 'PAID',
      currency: 'INR',
      expectedAmount: 299,
      amount: 299,
      amount_paid: 299,
      cashfreeOrderId: orderId,
      cashfreeCustomerId: uid,
      paidAt: '2026-12-20T10:00:00.000Z',
      verifiedAt: '2026-12-20T10:00:05.000Z',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: [] }
    };
    const evalData = {
      evaluationId: evalId,
      userId: uid,
      willId,
      orderId,
      snapshotHash,
      canGenerateWill: true,
      isProvisional: false,
      purpose: 'FINAL_EXECUTION',
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
      personalLaw: {
        regime: 'HINDU',
        requiresLegalReview: false,
        blockers: [],
        section57Clause: '57(c)',
        scheduleIIIApplicable: true
      },
      audit: { isExecutionReady: true, blockers: [] },
      releaseGate: { approvalId, releaseApprovalHash }
    };

    store.set(`orders/${orderId}`, orderData);
    store.set(`wills/${willId}`, will);
    store.set(`wills/${willId}/evaluations/${evalId}`, evalData);
    store.set(`releaseApprovals/${approvalId}`, approvalDoc);

    const makeDocRef = (pathStr) => ({
      path: pathStr,
      id: pathStr.split('/').pop(),
      async get() {
        const val = store.get(pathStr);
        return { exists: val !== undefined, id: pathStr.split('/').pop(), data: () => (val === undefined ? undefined : structuredClone(val)) };
      },
      async set(data) { store.set(pathStr, structuredClone(data)); },
      collection(sub) {
        return { doc: (id) => makeDocRef(`${pathStr}/${sub}/${id}`) };
      }
    });

    const db = {
      collection(col) {
        return {
          doc: (id) => makeDocRef(`${col}/${id}`)
        };
      },
      async runTransaction(fn) {
        return fn({
          get: (ref) => ref.get(),
          create: (ref, data) => { store.set(ref.path, structuredClone(data)); },
          set: (ref, data) => { store.set(ref.path, structuredClone(data)); },
          update: (ref, data) => { store.set(ref.path, { ...(store.get(ref.path) || {}), ...structuredClone(data) }); }
        });
      }
    };

    const token = await issuePdfIssuanceToken({
      auth: { uid },
      willId,
      orderId,
      db,
      snapshotHash,
      canGenerateWill: true,
      evaluationId: evalId
    });
    const jti = token.claims.jti;

    let statusCode = 200;
    let body = null;
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer mock' },
      body: { orderId, willId, snapshotHash, pdfIssuanceToken: token }
    };
    const res = {
      setHeader() {},
      status(c) { statusCode = c; return this; },
      json(b) { body = b; return this; },
      send(b) { body = b; return this; },
      end() { return this; }
    };

    await generatePdfHandler(req, res, {
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid }),
      releaseGovernanceConfig
    });

    expect(statusCode, `Unexpected response: ${JSON.stringify(body)}`).toBe(500);
    expect(body?.code).toBe('ERR_PDF_GENERATION_FAILED');
    expect(store.has(`wills/${willId}/issuances/${jti}`)).toBe(false);
    expect(store.get(`orders/${orderId}`).versionAllowance.issuedSnapshotHashes).toHaveLength(0);
  });
});
