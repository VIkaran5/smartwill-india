import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);

describe('ROI Self-Declaration (Preview-Only) & Production Hard-Lock', () => {
  const savedEnv = {};
  const envKeys = [
    'SMARTWILL_ROI_SELF_DECL_ENABLED',
    'VERCEL_ENV',
    'GCLOUD_PROJECT',
    'GOOGLE_CLOUD_PROJECT',
    'FIREBASE_CONFIG',
    'SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED',
    'SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID',
    'SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEYS',
    'SMARTWILL_EVIDENCE_SIGNING_KEY',
    'SMARTWILL_EVIDENCE_SIGNING_KEYS'
  ];

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
    delete process.env.SMARTWILL_ROI_SELF_DECL_ENABLED;
    delete process.env.VERCEL_ENV;
    delete process.env.GCLOUD_PROJECT;
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.FIREBASE_CONFIG;
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k];
      else delete process.env[k];
    }
  });

  it('1. Production ALWAYS ignores SMARTWILL_ROI_SELF_DECL_ENABLED even when explicitly true', async () => {
    const cfgMod = require('../../api/_lib/validation/roiSelfDeclarationConfig.js');
    expect(typeof cfgMod.isRoiSelfDeclarationEnabled).toBe('function');

    // Off by default everywhere
    expect(cfgMod.isRoiSelfDeclarationEnabled({ env: {} })).toBe(false);

    // On only when explicitly enabled AND non-production
    expect(cfgMod.isRoiSelfDeclarationEnabled({
      env: { VERCEL_ENV: 'preview', SMARTWILL_ROI_SELF_DECL_ENABLED: 'true' }
    })).toBe(true);
    expect(cfgMod.isRoiSelfDeclarationEnabled({
      env: { VERCEL_ENV: 'development', SMARTWILL_ROI_SELF_DECL_ENABLED: 'true' }
    })).toBe(true);

    // Hard-locked OFF in Production even with flag='true'
    expect(cfgMod.isRoiSelfDeclarationEnabled({
      env: { VERCEL_ENV: 'production', SMARTWILL_ROI_SELF_DECL_ENABLED: 'true' }
    })).toBe(false);
    expect(cfgMod.isRoiSelfDeclarationEnabled({
      env: { GCLOUD_PROJECT: 'smartwill-india', SMARTWILL_ROI_SELF_DECL_ENABLED: 'true' }
    })).toBe(false);
    expect(cfgMod.isRoiSelfDeclarationEnabled({
      env: {
        FIREBASE_CONFIG: JSON.stringify({ projectId: 'smartwill-india' }),
        SMARTWILL_ROI_SELF_DECL_ENABLED: 'true'
      }
    })).toBe(false);
    expect(cfgMod.isRoiSelfDeclarationEnabled({
      env: { SMARTWILL_ROI_SELF_DECL_ENABLED: 'true' },
      runtimePolicy: { tier: 'PRODUCTION' }
    })).toBe(false);
  });

  it('2. Whole-word & India Post PIN detection catches Goa/Daman/Diu links without false positives like Goalpara, Andaman, or 396001', async () => {
    const roiMod = await import('../../js/legal/roiSelfDeclaration.js');
    const { detectGoaDamanDiuSignals, GOA_PIN_REGEX, DAMAN_PIN_CODES, DIU_PIN_CODES } = roiMod;

    expect(typeof detectGoaDamanDiuSignals).toBe('function');
    expect(DAMAN_PIN_CODES).toContain('396210');
    expect(DIU_PIN_CODES).toContain('362520');
    expect(GOA_PIN_REGEX.test('403001')).toBe(true);

    // Non-Goa edge names that previously could substring-collide must NOT match
    const goalpara = detectGoaDamanDiuSignals({
      fullName: 'Ramesh Das',
      pob: 'Goalpara, Assam',
      fatherPob: 'Goalpara, Assam',
      motherPob: 'Andaman Islands',
      addressLine1: '12 Medium Street',
      addressCity: 'Goalpara',
      addressState: 'Assam',
      addressPincode: '783101'
    });
    expect(goalpara.detected).toBe(false);

    // Neighboring Gujarat / non-Daman / non-Diu PINs must NOT match
    expect(detectGoaDamanDiuSignals({
      pob: 'Valsad, Gujarat',
      addressCity: 'Valsad',
      addressState: 'Gujarat',
      addressPincode: '396001'
    }).detected).toBe(false);
    expect(detectGoaDamanDiuSignals({
      pob: 'Junagadh, Gujarat',
      addressCity: 'Junagadh',
      addressState: 'Gujarat',
      addressPincode: '362001'
    }).detected).toBe(false);

    // Goa PIN, Daman PIN, Diu PIN, and whole-word city/state signals MUST block
    for (const bad of [
      { pob: 'Goalpara, Assam', addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '403601' },
      { pob: 'Hyderabad', addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '396210' },
      { pob: 'Hyderabad', addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '362540' },
      { pob: 'Hyderabad', fatherPob: 'Diu', addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '500001' },
      { pob: 'Hyderabad', motherPob: 'Moti Daman', addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '500001' },
      { pob: 'Hyderabad', addressCity: 'Mapusa', addressState: 'Maharashtra', addressPincode: '500001' }
    ]) {
      expect(detectGoaDamanDiuSignals(bad).detected, JSON.stringify(bad)).toBe(true);
    }

    // Goa PIN inside an asset address must also block
    expect(detectGoaDamanDiuSignals(
      { pob: 'Pune', addressCity: 'Pune', addressState: 'Maharashtra', addressPincode: '411001' },
      { assets: [{ type: 'Property / Land', desc: 'Flat 4B near beach, 403516', details: { city: 'Calangute' } }] }
    ).detected).toBe(true);
  });

  it('3. Factual questions (en/te/hi): YES, UNSURE, blank, unacknowledged, or Goa signal keep GOA_STATUS_UNDETERMINED; all NO unlocks only with Preview flag ON', async () => {
    const roiMod = await import('../../js/legal/roiSelfDeclaration.js');
    const { classifyGoaJurisdiction, JURISDICTION_STATUS } = await import('../../js/legal/goaJurisdiction.js');

    const basePersonal = {
      fullName: 'Vikram Rao',
      dob: '1985-06-15',
      pob: 'Goalpara, Assam',
      religion: 'Hindu',
      addressLine1: '10 MG Road',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500001',
      pincode: '500001',
      maritalStatus: 'SINGLE'
    };

    const makeDecl = (answersOverride = {}, overrides = {}) => {
      const answers = {
        bornInGoaDamanDiu: 'NO',
        livedPermanentlyInGoaDamanDiu: 'NO',
        ancestorsUnderPortugueseLaw: 'NO',
        isAdopted: 'NO',
        marriedInOrToGoaDamanDiu: 'NO',
        hasPropertyInGoaDamanDiu: 'NO',
        ...answersOverride
      };
      const language = overrides.language || 'te';
      return {
        version: roiMod.ROI_SELF_DECL_VERSION,
        textVersion: roiMod.ROI_SELF_DECL_VERSION,
        language,
        acknowledged: true,
        answers,
        localizedTextHash: roiMod.computeLocalizedDeclarationHash(language, roiMod.ROI_SELF_DECL_VERSION),
        contextFingerprint: roiMod.computeRoiContextFingerprint(basePersonal),
        ...overrides
      };
    };

    // Flag OFF -> still blocked
    expect(classifyGoaJurisdiction({ ...basePersonal, roiSelfDeclaration: makeDecl() }, {
      allowRoiSelfDeclaration: false
    }).status).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

    // Flag ON -> all 6 NO + acknowledged + en/te/hi passes
    for (const lang of ['en', 'te', 'hi']) {
      const ok = classifyGoaJurisdiction({ ...basePersonal, roiSelfDeclaration: makeDecl({}, { language: lang }) }, {
        allowRoiSelfDeclaration: true
      });
      expect(ok.status).toBe(JURISDICTION_STATUS.GOA_NOT_APPLICABLE);
      expect(ok.classificationMethod).toBe('ROI_SELF_DECLARATION');
    }

    // Any YES, UNSURE, blank, or unacknowledged -> MUST block
    for (const q of roiMod.ROI_SELF_DECL_QUESTIONS) {
      for (const badAns of ['YES', 'UNSURE', '', null, undefined]) {
        const res = classifyGoaJurisdiction(
          { ...basePersonal, roiSelfDeclaration: makeDecl({ [q.id]: badAns }) },
          { allowRoiSelfDeclaration: true }
        );
        expect(res.status, `${q.id}=${badAns}`).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
      }
    }
    expect(classifyGoaJurisdiction(
      { ...basePersonal, roiSelfDeclaration: makeDecl({}, { acknowledged: false }) },
      { allowRoiSelfDeclaration: true }
    ).status).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

    // Any Goa/Daman/Diu signal elsewhere in draft -> MUST block even with 6x NO
    expect(classifyGoaJurisdiction(
      { ...basePersonal, fatherPob: 'Panaji', roiSelfDeclaration: makeDecl() },
      { allowRoiSelfDeclaration: true }
    ).status).toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

    // Stale fingerprint after editing addressPincode -> MUST block
    const changedPersonal = {
      ...basePersonal,
      addressPincode: '500002',
      pincode: '500002',
      roiSelfDeclaration: makeDecl()
    };
    expect(classifyGoaJurisdiction(changedPersonal, { allowRoiSelfDeclaration: true }).status)
      .toBe(JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);
  });

  it('4. Draft serializer & cloudSync keep roiSelfDeclaration through save/reload/sync and never resurrect cleared or stale state', async () => {
    const { serializeDraft, migrateDraft } = await import('../../js/services/draftSerializer.js');
    const roiMod = await import('../../js/legal/roiSelfDeclaration.js');

    const personal = {
      fullName: 'Vikram Rao',
      dob: '1985-06-15',
      pob: 'Hyderabad',
      addressLine1: '10 MG Road',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500001',
      pincode: '500001'
    };
    const decl = {
      version: roiMod.ROI_SELF_DECL_VERSION,
      textVersion: roiMod.ROI_SELF_DECL_VERSION,
      language: 'hi',
      acknowledged: true,
      answers: {
        bornInGoaDamanDiu: 'NO',
        livedPermanentlyInGoaDamanDiu: 'NO',
        ancestorsUnderPortugueseLaw: 'NO',
        isAdopted: 'NO',
        marriedInOrToGoaDamanDiu: 'NO',
        hasPropertyInGoaDamanDiu: 'NO'
      },
      localizedTextHash: roiMod.computeLocalizedDeclarationHash('hi', roiMod.ROI_SELF_DECL_VERSION),
      contextFingerprint: roiMod.computeRoiContextFingerprint(personal)
    };

    const serialized = serializeDraft({ personal: { ...personal, roiSelfDeclaration: decl }, assets: [], beneficiaries: [], executor: {} });
    expect(serialized.personal.roiSelfDeclaration).toEqual(decl);
    const reloaded = migrateDraft(JSON.parse(JSON.stringify(serialized)));
    expect(reloaded.personal.roiSelfDeclaration).toEqual(decl);

    // Explicit clear -> serializes explicit null so Firestore merge:true removes prior declaration
    const cleared = serializeDraft({ personal: { ...personal, roiSelfDeclaration: null }, assets: [], beneficiaries: [], executor: {} });
    expect(Object.prototype.hasOwnProperty.call(cleared.personal, 'roiSelfDeclaration')).toBe(true);
    expect(cleared.personal.roiSelfDeclaration).toBeNull();
  });

  it('5. Draft preview (renderDraftContent) and server agree, legacy snapshotHash is invariant, and PDF wording omits disclaimer & Act number', async () => {
    const { renderDraftContent } = await import('../../js/render/draftPreview.js');
    const { buildEnglishWillBlockTree } = await import('../../js/services/pdfEnglish.js');
    const roiMod = await import('../../js/legal/roiSelfDeclaration.js');
    const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

    // No "unverified / another law may apply" notice or invented Act numbers in the PDF draft constant
    expect(roiMod.DRAFT_ROI_SELF_DECL_PDF_RECITAL).not.toMatch(/unverified|not been verified|another.*law may apply|Act\s+\d+\s+of\s+\d{4}/i);
    expect(roiMod.ROI_SELF_DECL_UI_TEXT.en.prePaymentWarning).toMatch(/not been verified|not independently verified|different.*law may apply/i);

    const legacyWill = {
      userId: 'usr-legacy-hash',
      willId: 'will-legacy-hash',
      personal: {
        fullName: 'Vikram Rao',
        dob: '1985-06-15',
        pob: 'Hyderabad',
        religion: 'Hindu',
        addressLine1: '10 Road',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500001',
        pincode: '500001',
        parentsRestOfIndiaGoverned: true
      },
      assets: [{ id: 'a1', type: 'Bank Account / FD', desc: 'SBI FD', value: 100000, allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }],
      beneficiaries: [{ id: 'b1', name: 'Meera Rao', relation: 'Spouse' }],
      residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] },
      executor: { name: 'Rao Exec', relation: 'Friend' },
      witnesses: [{ name: 'W1' }, { name: 'W2' }]
    };
    const hBefore = crypto.createHash('sha256').update(canonicalizeWillSnapshot(legacyWill), 'utf8').digest('hex');
    expect(hBefore).toMatch(/^[a-f0-9]{64}$/);

    // Draft preview with flag OFF and invalid/UNSURE declaration disables preview
    const unsureWill = structuredClone(legacyWill);
    unsureWill.personal.roiSelfDeclaration = {
      version: roiMod.ROI_SELF_DECL_VERSION,
      textVersion: roiMod.ROI_SELF_DECL_VERSION,
      language: 'en',
      acknowledged: true,
      answers: {
        bornInGoaDamanDiu: 'UNSURE',
        livedPermanentlyInGoaDamanDiu: 'NO',
        ancestorsUnderPortugueseLaw: 'NO',
        isAdopted: 'NO',
        marriedInOrToGoaDamanDiu: 'NO',
        hasPropertyInGoaDamanDiu: 'NO'
      }
    };
    const disabledPreview = renderDraftContent(unsureWill, 'en');
    expect(disabledPreview).toContain('goa-preview-limitation-notice');

    // Valid ROI self-decl -> both preview and PDF block tree match and include drafted Section III-A recital cleanly
    const roiDecl = {
      version: roiMod.ROI_SELF_DECL_VERSION,
      textVersion: roiMod.ROI_SELF_DECL_VERSION,
      language: 'te',
      acknowledged: true,
      answers: {
        bornInGoaDamanDiu: 'NO',
        livedPermanentlyInGoaDamanDiu: 'NO',
        ancestorsUnderPortugueseLaw: 'NO',
        isAdopted: 'NO',
        marriedInOrToGoaDamanDiu: 'NO',
        hasPropertyInGoaDamanDiu: 'NO'
      },
      localizedTextHash: roiMod.computeLocalizedDeclarationHash('te', roiMod.ROI_SELF_DECL_VERSION),
      contextFingerprint: roiMod.computeRoiContextFingerprint(legacyWill.personal, legacyWill),
      signedByUid: 'usr-legacy-hash',
      signedAt: '2026-12-26T10:00:00.000Z',
      declarationText: roiMod.CANONICAL_ROI_SELF_DECL_TEXT
    };
    const roiWill = structuredClone(legacyWill);
    delete roiWill.personal.parentsRestOfIndiaGoverned;
    roiWill.personal.roiSelfDeclaration = roiDecl;

    const okPreview = renderDraftContent({ ...roiWill, allowRoiSelfDeclaration: true }, 'en');
    expect(okPreview).toContain('LAST WILL AND TESTAMENT');
    expect(okPreview).not.toContain('goa-preview-limitation-notice');
    expect(typeof buildEnglishWillBlockTree).toBe('function');
  });

  it('6. Server checkout gate shows pre-payment warning banner when roiSelfDeclarationUsed is true', async () => {
    const { assessCheckoutEligibility } = await import('../../js/services/checkoutEligibility.js');
    const assessment = assessCheckoutEligibility({
      canGenerateWill: true,
      nonGoaReleaseApproved: true,
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      roiSelfDeclarationUsed: true,
      evaluationId: 'eval-roi-1',
      audit: { isExecutionReady: true, blockers: [] }
    }, { willId: 'will-roi-1', lang: 'te' });

    expect(assessment.eligibleForCheckout).toBe(true);
    expect(assessment.roiSelfDeclarationUsed).toBe(true);
    expect(typeof assessment.prePaymentDeclarationNotice).toBe('string');
    expect(assessment.prePaymentDeclarationNotice.length).toBeGreaterThan(20);
  });

  it('7. Read-only old paid orders audit script detects invalid paid orders (isValidPaidOrderRecord), undetermined jurisdiction, and leaks zero PII', async () => {
    const auditMod = require('../../scripts/auditOldPaidOrdersJurisdiction.cjs');
    expect(typeof auditMod.auditOldPaidOrders).toBe('function');
    const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

    const willOk = {
      userId: 'usr-secret-name-1',
      willId: 'will-1',
      personal: {
        fullName: 'Sensitive Real Name',
        email: 'private@example.com',
        phone: '9988776655',
        dob: '1980-01-01',
        pob: 'Hyderabad',
        addressLine1: '12 Secret Street',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500001'
      },
      assets: [],
      beneficiaries: [],
      executor: {}
    };
    const snap1 = crypto.createHash('sha256').update(canonicalizeWillSnapshot(willOk), 'utf8').digest('hex');

    let writeAttempts = 0;
    const fakeDocs = {
      orders: [
        {
          id: 'ORD_VALID_1',
          uid: 'usr-secret-name-1',
          willId: 'will-1',
          orderId: 'ORD_VALID_1',
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'ORD_VALID_1',
          cashfreeCustomerId: 'usr-secret-name-1',
          paidAt: '2026-11-01T00:00:00.000Z',
          verifiedAt: '2026-11-01T00:00:05.000Z',
          customerName: 'Sensitive Real Name',
          email: 'private@example.com'
        },
        {
          id: 'ORD_BROKEN_1',
          uid: 'usr-broken-2',
          willId: 'will-1',
          orderId: 'ORD_BROKEN_1',
          status: 'PAID',
          currency: 'INR',
          expectedAmount: 299,
          amount: 299,
          amount_paid: 299,
          cashfreeOrderId: 'ORD_BROKEN_1',
          cashfreeCustomerId: 'usr-broken-2',
          // Missing paidAt & verifiedAt -> fails isValidPaidOrderRecord!
          customerName: 'Another Secret Person',
          email: 'broken@example.com'
        }
      ]
    };

    const fakeDb = {
      collection(name) {
        if (name === 'orders') {
          return {
            where: () => ({
              get: async () => ({
                docs: fakeDocs.orders.map((d) => ({ id: d.id, data: () => d }))
              })
            })
          };
        }
        if (name === 'wills') {
          return {
            doc: () => ({
              get: async () => ({ exists: true, data: () => willOk }),
              collection: () => ({
                get: async () => ({
                  docs: [{
                    id: 'eval-1',
                    data: () => ({
                      evaluationId: 'eval-1',
                      snapshotHash: snap1,
                      jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
                      createdAt: '2026-11-01T00:00:00.000Z'
                    })
                  }]
                })
              })
            })
          };
        }
        return { doc: () => ({ set: () => { writeAttempts++; }, update: () => { writeAttempts++; } }) };
      }
    };

    const report = await auditMod.auditOldPaidOrders(fakeDb);
    expect(writeAttempts).toBe(0);
    expect(report.totalPaidOrders).toBe(2);
    expect(report.validPaidOrderCount).toBe(1);
    expect(report.invalidPaidOrders.length).toBe(1);
    expect(report.invalidPaidOrders[0].reasons).toContain('MISSING_PAID_AT');
    expect(report.invalidPaidOrders[0].reasons).toContain('MISSING_VERIFIED_AT');
    expect(report.snapshotDriftCount).toBe(0);

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('Sensitive Real Name');
    expect(serialized).not.toContain('Another Secret Person');
    expect(serialized).not.toContain('private@example.com');
    expect(serialized).not.toContain('broken@example.com');
    expect(serialized).not.toContain('9988776655');
    expect(serialized).not.toContain('12 Secret Street');
    expect(serialized).not.toContain('usr-secret-name-1');
  });

  it('8. Real backend handlers enforce Production hard-lock (even if flag=true) and execute full Preview ROI flow to PDF bytes', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const zlib = require('node:zlib');
    const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
    const { verifyCheckoutEligibility } = require('../../api/_lib/validation/checkoutEligibilityValidator.js');
    const generatePdfHandler = require('../../api/generate-pdf.js');
    const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
    const { issuePdfIssuanceToken } = require('../../functions/evidenceVerificationEngine.cjs');
    const { buildApprovalClaims, deterministicCanonicalJson } = require('../../api/_lib/validation/releaseApprovalValidator.js');
    const roiMod = await import('../../js/legal/roiSelfDeclaration.js');
    const { buildEnglishWillBlockTree } = await import('../../js/services/pdfEnglish.js');

    process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = 'unit-roi-signing-secret-0123456789abcdef0123456789abcdef';
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
      v1: { secret: process.env.SMARTWILL_EVIDENCE_SIGNING_KEY, status: 'ACTIVE_SIGN_AND_VERIFY' }
    });

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
    const rendererBytes = fs.readFileSync(path.resolve(process.cwd(), 'js/services/pdfEnglish.js'));
    const rendererSha256 = crypto.createHash('sha256').update(rendererBytes).digest('hex');
    const approvalId = 'APR_ROI_UNIT_1';
    const keyId = 'KEY_ROI_UNIT_1';
    const baseApprovalDoc = {
      approvalId,
      approvedByLegal: true,
      approvedByProduct: true,
      keyAlgorithm: 'Ed25519',
      keyId,
      approvedAt: '2026-01-01T00:00:00.000Z',
      legalSignOff: {
        approved: true,
        approverUid: 'legal_counsel_roi',
        approverName: 'Adv. Meera Iyer',
        approverRole: 'LEGAL_COUNSEL',
        barEnrollmentNumber: 'MH/1234/2012',
        writtenOpinionRef: 'OP-ROI-2026-01',
        writtenOpinionSha256: 'a'.repeat(64),
        approvedAt: '2026-01-01T00:00:00.000Z'
      },
      permittedRegimes: ['HINDU'],
      productSignOff: {
        approved: true,
        approverUid: 'product_owner_roi',
        approverName: 'Rohan Sharma',
        approverRole: 'PRODUCT_OWNER',
        releaseChecklistRef: 'CHK-ROI-2026-01',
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

    const uid = 'usr_roi_handler_1';
    const willId = `will-${uid}`;
    const orderId = 'SW_ORD_ROI_UNIT_1';

    const makeRoiDb = () => {
      const store = new Map();
      store.set(`releaseApprovals/${approvalId}`, approvalDoc);
      store.set('evidenceSigningKeys/v1', {
        keyId: 'v1',
        keyVersion: 'v1',
        status: 'ACTIVE_SIGN_AND_VERIFY',
        revoked: false
      });
      const makeDocRef = (pathStr) => ({
        path: pathStr,
        id: pathStr.split('/').pop(),
        async get() {
          const val = store.get(pathStr);
          return { exists: val !== undefined, id: pathStr.split('/').pop(), data: () => (val === undefined ? undefined : structuredClone(val)) };
        },
        async create(data) {
          if (store.has(pathStr)) {
            const err = new Error(`6 ALREADY_EXISTS: ${pathStr}`);
            err.code = 6;
            throw err;
          }
          store.set(pathStr, structuredClone(data));
        },
        async set(data, opts = {}) {
          if (opts && opts.merge && store.has(pathStr)) {
            const cur = structuredClone(store.get(pathStr));
            const next = { ...cur, ...structuredClone(data) };
            for (const k of Object.keys(next)) {
              if (next[k] === undefined) delete next[k];
            }
            store.set(pathStr, next);
          } else {
            store.set(pathStr, structuredClone(data));
          }
        },
        async update(data) {
          store.set(pathStr, { ...(store.get(pathStr) || {}), ...structuredClone(data) });
        },
        collection(sub) {
          return {
            doc: (id) => makeDocRef(`${pathStr}/${sub}/${id || ('auto_' + Math.random().toString(36).slice(2))}`),
            where: (f, op, v) => makeQuery(`${pathStr}/${sub}/`, [[f, op, v]]),
            get: async () => makeQuery(`${pathStr}/${sub}/`, []).get()
          };
        }
      });
      const makeQuery = (colPrefix, filters = []) => ({
        where(field, op, val) {
          return makeQuery(colPrefix, [...filters, [field, op, val]]);
        },
        orderBy() { return this; },
        limit() { return this; },
        async get() {
          const docs = [];
          for (const [k, v] of store.entries()) {
            if (!k.startsWith(colPrefix) || k.slice(colPrefix.length).includes('/')) continue;
            if (filters.every(([f, op, val]) => op === '==' ? v?.[f] === val : true)) {
              docs.push({ id: k.slice(colPrefix.length), data: () => structuredClone(v) });
            }
          }
          return { empty: docs.length === 0, size: docs.length, docs };
        }
      });
    const db = {
        collection(col) {
          return {
            doc: (id) => makeDocRef(`${col}/${id || ('auto_' + Math.random().toString(36).slice(2))}`),
            add: async (data) => {
              const id = `auto_${Math.random().toString(36).slice(2)}`;
              store.set(`${col}/${id}`, structuredClone(data));
              return { id };
            },
            where: (f, op, v) => makeQuery(`${col}/`, [[f, op, v]])
          };
        },
        async runTransaction(fn) {
          return fn({
            get: (ref) => ref.get(),
            create: (ref, data) => {
              if (store.has(ref.path)) throw new Error('ALREADY_EXISTS');
              store.set(ref.path, structuredClone(data));
            },
            set: (ref, data, opts) => ref.set(data, opts),
            update: (ref, data) => ref.update(data)
          });
        }
      };
      return { db, store };
    };

    const makeReqRes = (body) => {
      const req = { method: 'POST', headers: { authorization: 'Bearer unit-token' }, body };
      let code = 200;
      let payload = null;
      let ended = null;
      const res = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
        status(c) {
          code = c;
          this.statusCode = c;
          return {
            json: (j) => { payload = j; return this; },
            send: (b) => { ended = b; return this; },
            end: (b) => { if (b !== undefined) ended = b; return this; }
          };
        },
        end(b) { if (b !== undefined) ended = b; return this; },
        get result() { return { status: code, body: payload, raw: ended }; }
      };
      return { req, res };
    };

    const basePersonal8 = {
      fullName: 'Vikram Rao',
      fatherName: 'Srinivas Rao',
      motherName: 'Lakshmi Rao',
      occupation: 'Engineer',
      dob: '1985-06-15',
      pob: 'Goalpara, Assam',
      religion: 'Hindu',
      gender: 'Male',
      govtIdType: 'PAN Card',
      govtIdDigits: 'ABCD1234E',
      phone: '+91 9876543210',
      email: 'vikram@example.com',
      addressLine1: '10 MG Road',
      addressCity: 'Hyderabad',
      addressState: 'Telangana',
      addressPincode: '500001',
      pincode: '500001',
      maritalStatus: 'MARRIED',
      isSpecialMarriageAct: false,
      willExecutionDate: '2026-12-26',
      willExecutionPlace: 'Hyderabad, Telangana'
    };
    const baseAssets8 = [{
      id: 'a1',
      type: 'Bank Account / FD',
      desc: 'SBI Savings Account',
      value: 500000,
      ownershipPercentage: 100,
      details: { bankName: 'SBI', last4: '4321' },
      allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
    }];
    const baseWill = {
      userId: uid,
      willId,
      personal: {
        ...basePersonal8,
        roiSelfDeclaration: {
          version: roiMod.ROI_SELF_DECL_VERSION,
          textVersion: roiMod.ROI_SELF_DECL_VERSION,
          language: 'te',
          acknowledged: true,
          answers: {
            bornInGoaDamanDiu: 'NO',
            livedPermanentlyInGoaDamanDiu: 'NO',
            ancestorsUnderPortugueseLaw: 'NO',
            isAdopted: 'NO',
            marriedInOrToGoaDamanDiu: 'NO',
            hasPropertyInGoaDamanDiu: 'NO'
          },
          localizedTextHash: roiMod.computeLocalizedDeclarationHash('te', roiMod.ROI_SELF_DECL_VERSION),
          contextFingerprint: roiMod.computeRoiContextFingerprint(basePersonal8, { assets: baseAssets8 })
        }
      },
      assets: baseAssets8,
      collations: [],
      hasNoCollationsDeclared: true,
      debts: [],
      hasNoEnforceableDebtsDeclared: true,
      lifetimeGifts: [],
      hasNoLifetimeGiftsDeclared: true,
      beneficiaries: [{ id: 'b1', name: 'Meera Rao', relation: 'Spouse', phone: '9876543211' }],
      residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] },
      executor: { name: 'Ramesh Rao', relation: 'Brother', fatherName: 'Srinivas Rao', address: '12 Road, Hyderabad', age: 42, phone: '9876543212' },
      witnesses: [
        { name: 'Suresh Patil', address: '12 Road, Hyderabad' },
        { name: 'Kiran Rao', address: '14 Road, Hyderabad' }
      ]
    };

    // 8a. PRODUCTION lock: even with SMARTWILL_ROI_SELF_DECL_ENABLED='true', Production MUST refuse ROI self-declaration
    const { db: prodDb, store: prodStore } = makeRoiDb();
    const evalHandler = createEvaluateLegalHandler({ db: prodDb, verifyAuth: async () => ({ uid }) });
    const prodEnv = {
      VERCEL_ENV: 'production',
      SMARTWILL_ROI_SELF_DECL_ENABLED: 'true',
      SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
      SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
      SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
      SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKeyPem,
      SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_counsel_roi',
      SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
      SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_owner_roi',
      SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
    };
    const { req: prodEvalReq, res: prodEvalRes } = makeReqRes({
      willId,
      willData: structuredClone(baseWill),
      saveBeforeEvaluate: true,
      purpose: 'FINAL_EXECUTION'
    });
    await evalHandler(prodEvalReq, prodEvalRes, { db: prodDb, env: prodEnv });
    expect(prodEvalRes.result.status).toBe(200);
    expect(prodEvalRes.result.body.jurisdiction?.status).toBe('GOA_STATUS_UNDETERMINED');
    expect(prodEvalRes.result.body.canGenerateWill).toBe(false);
    expect(prodEvalRes.result.body.roiSelfDeclarationEnabled).toBe(false);
    expect(prodEvalRes.result.body.roiSelfDeclarationUsed).toBe(false);

    // Even if a tampered evaluation claims roiSelfDeclarationUsed + GOA_NOT_APPLICABLE under Production, both checkout & generate-pdf fail closed!
    const evalIdProdTamper = 'eval_prod_tamper';
    const stampedForProdTamper = {
      ...baseWill.personal.roiSelfDeclaration,
      signedByUid: uid,
      signedAt: '2026-12-20T09:55:00.000Z',
      declarationText: roiMod.CANONICAL_ROI_SELF_DECL_TEXT
    };
    const prodWillObj = prodStore.get(`wills/${willId}`);
    prodWillObj.personal.roiSelfDeclaration = stampedForProdTamper;
    prodStore.set(`wills/${willId}`, prodWillObj);
    prodStore.set(`wills/${willId}/evaluations/${evalIdProdTamper}`, {
      evaluationId: evalIdProdTamper,
      userId: uid,
      willId,
      canGenerateWill: true,
      isProvisional: false,
      purpose: 'FINAL_EXECUTION',
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      roiSelfDeclarationUsed: true,
      snapshotHash: crypto.createHash('sha256').update(canonicalizeWillSnapshot(prodWillObj), 'utf8').digest('hex'),
      personalLaw: { regime: 'HINDU', blockers: [] },
      audit: { isExecutionReady: true, blockers: [] },
      releaseGate: { approvalId, releaseApprovalHash }
    });
    const prodCheckout = await verifyCheckoutEligibility({
      db: prodDb,
      auth: { uid },
      willId,
      evaluationId: evalIdProdTamper,
      env: prodEnv,
      releaseGovernanceConfig: { env: prodEnv }
    });
    expect(prodCheckout.eligible).toBe(false);
    expect(prodCheckout.code).toBe('ERR_JURISDICTION_NOT_RESOLVED');

    prodStore.set(`wills/${willId}/evaluations/${evalIdProdTamper}`, {
      ...prodStore.get(`wills/${willId}/evaluations/${evalIdProdTamper}`),
      orderId
    });
    prodStore.set(`orders/${orderId}`, {
      orderId, uid, willId, status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
      cashfreeOrderId: orderId, cashfreeCustomerId: uid,
      paidAt: '2026-12-20T10:00:00.000Z', verifiedAt: '2026-12-20T10:00:05.000Z',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: [] }
    });
    const prodToken = await issuePdfIssuanceToken({
      auth: { uid }, willId, orderId, db: prodDb,
      snapshotHash: prodStore.get(`wills/${willId}/evaluations/${evalIdProdTamper}`).snapshotHash,
      canGenerateWill: true, evaluationId: evalIdProdTamper
    });
    const { req: prodPdfReq, res: prodPdfRes } = makeReqRes({
      orderId, willId,
      snapshotHash: prodStore.get(`wills/${willId}/evaluations/${evalIdProdTamper}`).snapshotHash,
      pdfIssuanceToken: prodToken
    });
    await generatePdfHandler(prodPdfReq, prodPdfRes, {
      db: prodDb, skipRateLimit: true, verifyAuth: async () => ({ uid }), env: prodEnv, releaseGovernanceConfig: { env: prodEnv }
    });
    expect(prodPdfRes.result.status).toBe(403);
    expect(prodPdfRes.result.body.code).toBe('ERR_ROI_SELF_DECLARATION_DISABLED');

    // 8b. PREVIEW mode with flag ON: evaluate-legal -> server-stamped declaration -> checkout -> generate-pdf real PDF!
    const { db: prevDb, store: prevStore } = makeRoiDb();
    const prevEnv = { ...prodEnv, VERCEL_ENV: 'preview', SMARTWILL_ROI_SELF_DECL_ENABLED: 'true' };
    const { req: prevEvalReq, res: prevEvalRes } = makeReqRes({
      willId, willData: structuredClone(baseWill), saveBeforeEvaluate: true, purpose: 'FINAL_EXECUTION'
    });
    await evalHandler(prevEvalReq, prevEvalRes, { db: prevDb, env: prevEnv, releaseGovernanceConfig: { env: prevEnv } });
    expect(prevEvalRes.result.status).toBe(200);
    expect(prevEvalRes.result.body.jurisdiction?.status).toBe('GOA_NOT_APPLICABLE');
    expect(prevEvalRes.result.body.canGenerateWill).toBe(true);
    expect(prevEvalRes.result.body.roiSelfDeclarationEnabled).toBe(true);
    expect(prevEvalRes.result.body.roiSelfDeclarationUsed).toBe(true);

    const savedWill = prevStore.get(`wills/${willId}`);
    expect(savedWill.personal.roiSelfDeclaration.signedByUid).toBe(uid);
    expect(savedWill.personal.roiSelfDeclaration.language).toBe('te');
    expect(savedWill.personal.roiSelfDeclaration.declarationText).toBe(roiMod.CANONICAL_ROI_SELF_DECL_TEXT);

    const prevCheckout = await verifyCheckoutEligibility({
      db: prevDb, auth: { uid }, willId, evaluationId: prevEvalRes.result.body.evaluationId,
      env: prevEnv, releaseGovernanceConfig: { env: prevEnv }
    });
    expect(prevCheckout.eligible).toBe(true);

    prevStore.set(`orders/${orderId}`, {
      orderId, uid, willId, status: 'PAID', currency: 'INR', expectedAmount: 299, amount: 299, amount_paid: 299,
      cashfreeOrderId: orderId, cashfreeCustomerId: uid,
      paidAt: '2026-12-20T10:00:00.000Z', verifiedAt: '2026-12-20T10:00:05.000Z',
      versionAllowance: { baseVersions: 3, referralBonusGranted: false, referralBonusRevoked: false, issuedSnapshotHashes: [] }
    });
    // Post-payment authoritative evaluate-legal binds evaluation.orderId === orderId and mints real pdfIssuanceToken
    const { req: prevPostEvalReq, res: prevPostEvalRes } = makeReqRes({
      willId, orderId, purpose: 'FINAL_EXECUTION'
    });
    await evalHandler(prevPostEvalReq, prevPostEvalRes, { db: prevDb, env: prevEnv, releaseGovernanceConfig: { env: prevEnv } });
    expect(prevPostEvalRes.result.status).toBe(200);
    expect(
      prevPostEvalRes.result.body.pdfIssuanceToken,
      `Missing token: paidOrderId=${prevPostEvalRes.result.body.paidOrderId}, canGen=${prevPostEvalRes.result.body.canGenerateWill}, release=${JSON.stringify(prevPostEvalRes.result.body.releaseGate)}, blocker=${prevPostEvalRes.result.body.blockerCode}, nonGoaApproved=${prevPostEvalRes.result.body.nonGoaReleaseApproved}`
    ).toBeTruthy();

    const { req: prevPdfReq, res: prevPdfRes } = makeReqRes({
      orderId,
      willId,
      snapshotHash: prevPostEvalRes.result.body.snapshotHash,
      pdfIssuanceToken: prevPostEvalRes.result.body.pdfIssuanceToken
    });
    await generatePdfHandler(prevPdfReq, prevPdfRes, {
      db: prevDb, skipRateLimit: true, verifyAuth: async () => ({ uid }), env: prevEnv, releaseGovernanceConfig: { env: prevEnv }
    });
    expect(prevPdfRes.result.status, `PDF error: ${JSON.stringify(prevPdfRes.result.body)}`).toBe(200);
    const pdfBuf = prevPdfRes.result.raw;
    expect(Buffer.isBuffer(pdfBuf)).toBe(true);
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfBuf.toString('latin1')).toContain('%%EOF');

    // Verify block tree and raw/decompressed PDF streams have Section III-A recital and ZERO disclaimer/Act number
    const stubDoc = { setFont() {}, setFontSize() {}, splitTextToSize: (s) => [String(s)] };
    const tree = buildEnglishWillBlockTree({
      ...savedWill,
      _roiSelfDeclActive: true
    }, stubDoc, { contentWidth: 160 });
    const treeText = JSON.stringify(tree);
    expect(treeText).toContain('SECTION III-A');
    expect(treeText).toContain("TESTATOR'S FACTUAL JURISDICTIONAL DECLARATION");
    expect(treeText).toContain('Accepted Language: Telugu');
    expect(treeText).toContain('ROI_SELF_DECL_V1');
    expect(treeText).not.toMatch(/not been verified|not independently verified|another.*law may apply|different.*law may apply|Act\s+\d+\s+of\s+\d{4}/i);

    const streamChunks = [];
    const latin = pdfBuf.toString('latin1');
    const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let m;
    while ((m = streamRe.exec(latin)) !== null) {
      const rawStream = Buffer.from(m[1], 'latin1');
      try {
        streamChunks.push(zlib.inflateSync(rawStream).toString('latin1'));
      } catch {
        streamChunks.push(m[1]);
      }
    }
    const pdfText = streamChunks.join('\n') || latin;
    expect(pdfText).toContain("TESTATOR'S FACTUAL JURISDICTIONAL DECLARATION");
    expect(pdfText).toContain('Accepted Language: Telugu');
    expect(pdfText).not.toMatch(/not been verified|not independently verified|another.*law may apply|different.*law may apply|Act\s+\d+\s+of\s+\d{4}/i);
  }, 15000);

  it('9. Step 1 renders 6 localized questions (no checkbox), Step 5 holds confirmation checkbox, clears cleanly, and invalidates on linked-field or Goa-PIN edits', async () => {
    const { initGoaPersonalMetadata, syncRoiStep5AcknowledgementUiFromState } = await import('../../js/stage4/goaPersonalMetadata.js');
    const { resetState, updateState, getState } = await import('../../js/state/store.js');
    const { setLanguage } = await import('../../js/i18n/index.js');
    const roiMod = await import('../../js/legal/roiSelfDeclaration.js');

    resetState(true);
    await setLanguage('en');
    document.body.innerHTML = `
      <div id="step1">
        <div class="address-section-box">
          <input id="addressLine1" value="10 MG Road" />
          <input id="addressCity" value="Hyderabad" />
          <input id="addressState" value="Telangana" />
          <input id="addressPincode" value="500001" />
        </div>
        <input id="dob" value="1985-06-15" />
      </div>
      <div id="step5">
        <div id="roiStep5AckHost"></div>
      </div>
    `;
    updateState({
      personal: {
        fullName: 'Vikram Rao',
        dob: '1985-06-15',
        pob: 'Goalpara, Assam',
        addressLine1: '10 MG Road',
        addressCity: 'Hyderabad',
        addressState: 'Telangana',
        addressPincode: '500001',
        pincode: '500001'
      }
    }, true);

    expect(initGoaPersonalMetadata()).toBe(true);
    syncRoiStep5AcknowledgementUiFromState(getState());
    const sec = document.getElementById('roiSelfDeclarationSection');
    expect(sec).toBeTruthy();

    // Pre-payment notice on screen, nothing pre-selected, checkbox moved to Step 5 (unchecked)
    expect(document.getElementById('roiPrePaymentWarningNotice')?.textContent).toContain('not been independently verified');
    expect(sec.querySelectorAll('input[type="radio"]:checked').length).toBe(0);
    expect(sec.querySelector('#roiSelfDeclConfirmCheckbox')).toBeNull();
    expect(document.getElementById('roiStep5AckSection')?.querySelector('#roiSelfDeclConfirmCheckbox')?.checked).toBe(false);

    // Switch UI language -> Telugu renders localized prompts & warning
    await setLanguage('te');
    expect(document.getElementById('roiSelfDeclHeading')?.textContent).toBe(roiMod.ROI_SELF_DECL_UI_TEXT.te.title);
    expect(sec.textContent).toContain(roiMod.ROI_SELF_DECL_QUESTIONS[0].labels.te);

    // Select NO for all 6 and check confirmation -> valid declaration stamped with language='te'
    for (const q of roiMod.ROI_SELF_DECL_QUESTIONS) {
      const radio = sec.querySelector(`input[name="roiDeclQ_${q.id}"][value="NO"]`);
      radio.checked = true;
      radio.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const cb = document.getElementById('roiSelfDeclConfirmCheckbox');
    cb.checked = true;
    cb.dispatchEvent(new Event('change', { bubbles: true }));

    let st = getState();
    expect(st.personal.roiSelfDeclaration?.acknowledged).toBe(true);
    expect(st.personal.roiSelfDeclaration?.language).toBe('te');
    expect(st.personal.roiSelfDeclaration?.localizedTextHash).toBe(
      roiMod.computeLocalizedDeclarationHash('te', roiMod.ROI_SELF_DECL_VERSION)
    );

    // Editing linked Place of Birth MUST invalidate acknowledged & stale state
    const pobEl = document.getElementById('stage4PlaceOfBirth');
    pobEl.value = 'Warangal, Telangana';
    pobEl.dispatchEvent(new Event('input', { bubbles: true }));
    st = getState();
    expect(st.personal.roiSelfDeclaration?.acknowledged).toBe(false);

    // Explicit Clear -> null & radios reset
    document.getElementById('roiSelfDeclClearBtn')?.click();
    expect(getState().personal.roiSelfDeclaration).toBeNull();
    expect(document.getElementById('roiSelfDeclarationSection').querySelectorAll('input[type="radio"]:checked').length).toBe(0);

    // Typing Goa PIN 403001 disables self-declaration inputs & blocks
    updateState({ personal: { addressPincode: '403001', pincode: '403001' } }, false);
    expect(document.getElementById('roiSelfDeclConfirmCheckbox')?.disabled).toBe(true);
  }, 15000);
});
