/**
 * SmartWill India — Stage 1 Shared WinAnsi Validator Parity & Unit Tests
 * tests/unit/winAnsiPreflight.test.js
 */

import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { jsPDF } from 'jspdf';
import {
  sanitizeGoaPdfWinAnsiText as sharedSanitizeGoa,
  sanitizePdfWinAnsiText as sharedSanitizeGeneric,
  assertWinAnsiDynamicText as sharedAssert,
  findUnsupportedCharacter
} from '../../js/legal/winAnsiValidator.js';
import {
  generateGoaSection333PDF,
  sanitizeGoaPdfWinAnsiText as pdfReexportSanitize,
  assertWinAnsiDynamicText as pdfReexportAssert,
  findUnsupportedCharacter as pdfReexportFind
} from '../../js/services/pdfGoaSection333.js';
import { setCryptographicTicketVerifier, setCryptographicContextVerifier } from '../../js/legal/evidenceValidator.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';
import {
  validateDraftForPdfIssuance,
  formatUnsupportedCharacterMessage
} from '../../js/wizard/preflightValidator.js';
import { assessCheckoutEligibility } from '../../js/services/checkoutEligibility.js';

const require = createRequire(import.meta.url);

function createSampleWill(overrides = {}) {
  return {
    personal: {
      fullName: 'Dr. José Conceição Fernandes',
      fatherName: 'Antonio Fernandes',
      motherName: "Maria D'Souza",
      occupation: 'Doctor',
      maritalStatus: 'MARRIED',
      gender: 'Male',
      dob: '1964-05-15',
      pob: 'Margao, Goa',
      addressLine1: 'House 45/A, Borda',
      addressCity: 'Margao',
      pincode: '403601',
      ...(overrides.personal || {})
    },
    executor: {
      name: 'Adv. Francis Pereira',
      relation: 'Family Advocate',
      ...(overrides.executor || {})
    },
    assets: overrides.assets || [
      {
        id: 'asset_1',
        type: 'Property / Land',
        desc: 'Flat 402 — Separação & Quota Disponível',
        details: {
          registrationNumber: 'SAL-1234/2015',
          subRegistrarOffice: 'Sub-Registrar Salcete'
        }
      }
    ],
    beneficiaries: overrides.beneficiaries || [
      { id: 'b1', name: 'Kevin Fernandes', relation: 'Son' }
    ],
    witnesses: overrides.witnesses || [
      { name: 'Carlos Braganza', address: 'Panaji, Goa', idProof: 'Aadhaar XXXX-3333' }
    ],
    debts: overrides.debts || [],
    lifetimeGifts: overrides.lifetimeGifts || [],
    collations: overrides.collations || []
  };
}

describe('Stage 1 — Shared js/legal/winAnsiValidator.js Parity & Unit Suite', () => {
  it('1. pdfGoaSection333.js re-exports the exact shared functions without duplication', () => {
    expect(pdfReexportSanitize).toBe(sharedSanitizeGoa);
    expect(sharedSanitizeGeneric).toBe(sharedSanitizeGoa);
    expect(pdfReexportAssert).toBe(sharedAssert);
    expect(pdfReexportFind).toBe(findUnsupportedCharacter);
  });

  it('2. findUnsupportedCharacter defaults to normalize: true (Goa B2 semantics)', () => {
    const valid = createSampleWill({
      assets: [
        {
          type: 'Bank Account / FD',
          desc: 'SBI Account — ₹ 500000 • €100™ ‘ok’ “yes”… ≤ 10 ≥ 5 − 2',
          details: { note: '₨ 1000\u200B\u00AD\uFEFF' }
        }
      ]
    });
    expect(findUnsupportedCharacter(valid)).toEqual({
      ok: true,
      field: null,
      codePoint: null
    });
    expect(() => sharedAssert(valid)).not.toThrow();
  });

  it('3. findUnsupportedCharacter rejects ₹ and normalizable symbols when normalize: false (Non-Goa native-only gate)', () => {
    const rupeeWill = createSampleWill({
      assets: [{ type: 'Bank Account / FD', desc: 'SBI FD ₹500000', details: {} }]
    });
    expect(findUnsupportedCharacter(rupeeWill, { normalize: false })).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'assets[0].desc',
      codePoint: 'U+20B9'
    });

    const minusWill = createSampleWill({
      assets: [{ type: 'Bank Account / FD', desc: 'Balance − 500', details: {} }]
    });
    expect(findUnsupportedCharacter(minusWill, { normalize: false })).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'assets[0].desc',
      codePoint: 'U+2212'
    });

    const nativeRsWill = createSampleWill({
      assets: [{ type: 'Bank Account / FD', desc: 'SBI FD Rs. 500000', details: {} }]
    });
    expect(findUnsupportedCharacter(nativeRsWill, { normalize: false })).toEqual({
      ok: true,
      field: null,
      codePoint: null
    });
  });

  it('4. findUnsupportedCharacter & assertWinAnsiDynamicText fail closed on Devanagari, Telugu, emoji, transliteration (ā, ś, ṇ), controls, and redact nested PII keys', () => {
    const cases = [
      { will: createSampleWill({ personal: { fullName: 'डॉ. जोसेफ' } }), field: 'personal.fullName', codePoint: 'U+0921' },
      { will: createSampleWill({ personal: { fatherName: 'జోసెఫ్' } }), field: 'personal.fatherName', codePoint: 'U+0C1C' },
      { will: createSampleWill({ executor: { name: 'Advocate 😀' } }), field: 'executor.name', codePoint: 'U+1F600' },
      { will: createSampleWill({ personal: { fullName: 'Śrīnivāsa Nārāyaṇa' } }), field: 'personal.fullName', codePoint: 'U+015A' },
      { will: createSampleWill({ beneficiaries: [{ id: 'b1', name: 'Bad\x00Name', relation: 'Son' }] }), field: 'beneficiaries[0].name', codePoint: 'U+0000' }
    ];

    for (const item of cases) {
      const found = findUnsupportedCharacter(item.will);
      expect(found).toEqual({
        ok: false,
        code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        field: item.field,
        codePoint: item.codePoint
      });
      let thrown = null;
      try {
        sharedAssert(item.will);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeTruthy();
      expect(thrown.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(thrown.field).toBe(item.field);
      expect(thrown.codePoint).toBe(item.codePoint);
    }

    const piiNested = createSampleWill();
    piiNested.assets[0].details['Ravi Kumar PAN-ABCDE1234F'] = 'अ';
    const res = findUnsupportedCharacter(piiNested);
    expect(res).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'assets[0].details.<key>',
      codePoint: 'U+0905'
    });
    expect(() => sharedAssert(piiNested)).toThrow(/ERR_PDF_UNSUPPORTED_CHARACTER/);
    try {
      sharedAssert(piiNested);
    } catch (err) {
      expect(err.message).not.toContain('Ravi');
      expect(err.message).not.toContain('ABCDE1234F');
    }
  });

  it('5. Async CommonJS handler pattern (await import) loads js/legal/winAnsiValidator.js cleanly', async () => {
    const absUrl = pathToFileURL(path.resolve('js/legal/winAnsiValidator.js')).href;
    const loaded = await import(absUrl);
    expect(typeof loaded.findUnsupportedCharacter).toBe('function');
    expect(typeof loaded.sanitizeGoaPdfWinAnsiText).toBe('function');
    expect(typeof loaded.assertWinAnsiDynamicText).toBe('function');
    const cjsPkg = require('../../api/package.json');
    expect(cjsPkg.type).toBe('commonjs');
  });
});

const {
  verifyTicketSignature,
  verifyCryptographicContextToken
} = require('../../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
const evaluateLegalModule = require('../../api/evaluate-legal.js');
const createOrderHandler = require('../../api/create-order.js');
const {
  verifyCheckoutEligibility,
  setWinAnsiValidatorLoaderForTests
} = require('../../api/_lib/validation/checkoutEligibilityValidator.js');
const {
  buildApprovalClaims,
  deterministicCanonicalJson,
  computeRendererSha256
} = require('../../api/_lib/validation/releaseApprovalValidator.js');
const middleware = require('../../api/_lib/middleware.js');

beforeAll(() => {
  if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  }
  setCryptographicTicketVerifier(verifyTicketSignature);
  setCryptographicContextVerifier(verifyCryptographicContextToken);
});

function createStage2MockReqRes(method = 'POST', headers = {}, body = {}, authUser = null) {
  const req = {
    method,
    headers: { ...headers },
    body,
    auth: authUser,
    socket: { remoteAddress: '127.0.0.1' }
  };
  const resHeaders = {};
  const res = {
    statusCode: 200,
    headers: resHeaders,
    body: null,
    ended: false,
    setHeader(k, v) { resHeaders[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.ended = true; return this; },
    send(payload) { this.body = payload; this.ended = true; return this; },
    end() { this.ended = true; return this; }
  };
  return { req, res };
}

function createStage2MockFirestore(initialData = {}) {
  const store = {
    wills: new Map(Object.entries(initialData.wills || {}).map(([k, v]) => [k, structuredClone(v)])),
    evaluations: new Map(Object.entries(initialData.evaluations || {}).map(([k, v]) => [k, structuredClone(v)])),
    orders: new Map(Object.entries(initialData.orders || {}).map(([k, v]) => [k, structuredClone(v)])),
    referralCredits: new Map(Object.entries(initialData.referralCredits || {}).map(([k, v]) => [k, structuredClone(v)])),
    releaseApprovals: new Map(Object.entries(initialData.releaseApprovals || {}).map(([k, v]) => [k, structuredClone(v)])),
    drafts: new Map(Object.entries(initialData.drafts || {}).map(([k, v]) => [k, structuredClone(v)])),
    users: new Map(Object.entries(initialData.users || {}).map(([k, v]) => [k, structuredClone(v)])),
    evidence: new Map(Object.entries(initialData.evidence || {}).map(([k, v]) => [k, structuredClone(v)])),
    auditLogs: [],
    _auditLogsMap: new Map()
  };

  function getDoc(colName, id) {
    if (colName === 'auditLogs') {
      const data = store._auditLogsMap.get(id);
      return { exists: Boolean(data), id, data: () => (data ? structuredClone(data) : undefined) };
    }
    const map = store[colName];
    const data = map ? map.get(id) : undefined;
    return { exists: Boolean(data), id, data: () => (data ? structuredClone(data) : undefined) };
  }

  function makeQuery(colName, filters = []) {
    return {
      where(field, op, val) {
        return makeQuery(colName, [...filters, { field, op, val }]);
      },
      limit(n) {
        return {
          get: async () => {
            const entries = Array.from((store[colName] || new Map()).entries()).filter(([, doc]) =>
              filters.every((f) => {
                if (f.op === '==') return doc[f.field] === f.val;
                if (f.op === 'in' && Array.isArray(f.val)) return f.val.includes(doc[f.field]);
                return false;
              })
            );
            const docs = entries.slice(0, n).map(([id, doc]) => ({
              id,
              exists: true,
              data: () => structuredClone(doc)
            }));
            return { empty: docs.length === 0, size: docs.length, docs };
          }
        };
      },
      get: async () => {
        const entries = Array.from((store[colName] || new Map()).entries()).filter(([, doc]) =>
          filters.every((f) => (f.op === '==' ? doc[f.field] === f.val : false))
        );
        const docs = entries.map(([id, doc]) => ({
          id,
          exists: true,
          data: () => structuredClone(doc)
        }));
        return { empty: docs.length === 0, size: docs.length, docs };
      }
    };
  }

  function makeDocRef(colName, id, parentDocId = null) {
    const key = parentDocId ? `${parentDocId}_${id}` : id;
    return {
      colName,
      id,
      parentDocId,
      collection(subColName) {
        return {
          doc(subId) {
            return makeDocRef(subColName, subId, id);
          }
        };
      },
      async get() {
        return getDoc(colName, key);
      },
      async set(val, opts = {}) {
        if (!store[colName]) store[colName] = new Map();
        const curr = store[colName].get(key) || {};
        const copy = structuredClone(val);
        store[colName].set(key, opts?.merge ? { ...curr, ...copy } : copy);
        if (parentDocId) store[colName].set(id, store[colName].get(key));
      },
      async create(val) {
        if (!store[colName]) store[colName] = new Map();
        if (store[colName].has(key)) {
          const err = new Error(`ALREADY_EXISTS: ${colName}/${key}`);
          err.code = 6;
          throw err;
        }
        const copy = structuredClone(val);
        store[colName].set(key, copy);
        if (parentDocId) store[colName].set(id, copy);
      },
      async update(val) {
        if (!store[colName]) store[colName] = new Map();
        const curr = store[colName].get(key) || {};
        store[colName].set(key, { ...curr, ...structuredClone(val) });
      }
    };
  }

  return {
    _store: store,
    collection(colName) {
      return {
        doc(id) {
          return makeDocRef(colName, id, null);
        },
        where(field, op, val) {
          return makeQuery(colName, [{ field, op, val }]);
        }
      };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) {
          return ref.get();
        },
        create(ref, val) {
          writes.push({ type: 'create', ref, val });
        },
        set(ref, val, opts = {}) {
          writes.push({ type: 'set', ref, val, opts });
        },
        update(ref, val) {
          writes.push({ type: 'update', ref, val });
        },
        delete(ref) {
          writes.push({ type: 'delete', ref });
        }
      };
      const result = await fn(tx);
      for (const write of writes) {
        const { ref } = write;
        const key = ref.parentDocId ? `${ref.parentDocId}_${ref.id}` : ref.id;
        if (write.type === 'delete') {
          store[ref.colName]?.delete(key);
          continue;
        }
        if (ref.colName === 'auditLogs') {
          const copy = structuredClone(write.val);
          store.auditLogs.push(copy);
          store._auditLogsMap.set(key, copy);
          continue;
        }
        if (!store[ref.colName]) store[ref.colName] = new Map();
        const curr = store[ref.colName].get(key) || {};
        if (write.type === 'create' && store[ref.colName].has(key)) {
          const err = new Error(`ALREADY_EXISTS: ${ref.colName}/${key}`);
          err.code = 6;
          throw err;
        }
        const copy = structuredClone(write.val);
        const nextVal = (write.type === 'update' || write.opts?.merge) ? { ...curr, ...copy } : copy;
        store[ref.colName].set(key, nextVal);
        if (ref.parentDocId) store[ref.colName].set(ref.id, nextVal);
      }
      return result;
    }
  };
}

function buildStage2NonGoaGovernance() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  const rendererSha256 = computeRendererSha256();
  const approvalId = 'rel_stage2_approval_001';
  const keyId = 'gov_key_stage2_1';
  const baseDoc = {
    approvalId,
    approvedByLegal: true,
    approvedByProduct: true,
    keyAlgorithm: 'Ed25519',
    keyId,
    legalSignOff: {
      approved: true,
      approverUid: 'legal_counsel_01',
      approverName: 'Adv. Meera Rao',
      barEnrollmentNumber: 'MH/1234/2012',
      writtenOpinionRef: 'OP-STAGE2-2026-01',
      writtenOpinionSha256: 'a'.repeat(64),
      approvedAt: '2026-01-01T00:00:00.000Z'
    },
    permittedRegimes: ['HINDU'],
    productSignOff: {
      approved: true,
      approverUid: 'product_owner_01',
      approverName: 'SmartWill Product Lead',
      releaseChecklistRef: 'CHK-STAGE2-2026-01',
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
  const canonicalJson = deterministicCanonicalJson(buildApprovalClaims(baseDoc));
  const signature = crypto.sign(null, Buffer.from(canonicalJson, 'utf8'), privateKey).toString('hex');
  const releaseApprovalHash = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex').toLowerCase();
  const approvalDoc = { ...baseDoc, signature };
  const releaseEnv = {
    SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
    SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approvalId,
    SMARTWILL_NON_GOA_RELEASE_KEY_ID: keyId,
    SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY: publicKeyPem,
    SMARTWILL_NON_GOA_RELEASE_LEGAL_UID: 'legal_counsel_01',
    SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR: 'MH/1234/2012',
    SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID: 'product_owner_01',
    SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
  };
  return {
    approvalId,
    approvalDoc,
    releaseApprovalHash,
    releaseGovernanceConfig: { env: releaseEnv }
  };
}

function createStage2GoaWill({ uid = 'usr_stage2_1', willId = 'will_stage2_goa_1', includeDeclaredEntries = false, overrides = {} } = {}) {
  const snapshotHash = 'b'.repeat(64);
  const auth = createTestAuthContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' });
  auth.claims.snapshotHash = snapshotHash;
  const clauseBEvidence = createTrustedServerEvidenceFixture({
    userId: uid,
    willId,
    documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
    documentRef: 'ASSENTO-SAL-1964/12',
    issuingAuthority: 'Civil Registrar Office of Salcete',
    issueDate: '1964-05-15',
    verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
    claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-GOA-STG2-001',
      evidenceId: 'ev-goa-stg2-001',
      statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
    }
  });
  const base = {
    userId: uid,
    willId,
    snapshotHash,
    authenticatedServerContext: auth,
    audit: { isExecutionReady: true, blockers: [] },
    personal: {
      fullName: "Dr. José Conceição D'Souza-Fernandes",
      fatherName: 'Antonio Fernandes',
      motherName: "Maria D'Souza",
      occupation: 'Medical Doctor',
      maritalStatus: 'MARRIED',
      gender: 'Male',
      age: 62,
      dob: '1964-05-15',
      pob: 'Margao, Goa',
      fatherPob: 'Margao, Goa',
      motherPob: 'Margao, Goa',
      matrimonialRegime: 'SEPARATION_OF_ASSETS',
      antenuptialDeedRef: 'PACT-SAL-2010/89',
      parentsPortugueseRegime: true,
      clauseBEvidence,
      authenticatedServerContext: auth,
      addressLine1: 'House No. 45/A, Borda',
      addressCity: 'Margao',
      addressState: 'Goa',
      pincode: '403601'
    },
    assets: [
      {
        id: 'ast-1',
        type: 'Property / Land',
        desc: 'Flat 402, Borda Heights',
        value: 6000000,
        ownershipPercentage: 100,
        ownershipType: 'SOLE_OWNERSHIP',
        propertyNature: 'SEPARATE',
        titleDocType: 'REGISTERED_SALE_DEED',
        isDocumentVerified: true,
        registrationNumber: 'SAL-1/2015',
        subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
        registrationDate: '2015-08-20',
        surveyNo: '41/1-A',
        details: {
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1/2015',
          subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
          registrationDate: '2015-08-20',
          surveyNo: '41/1-A',
          isDocumentVerified: true
        },
        allocations: [
          { beneficiaryId: 'b1', percentage: 50 },
          { beneficiaryId: 'b2', percentage: 50 }
        ]
      }
    ],
    residuary: {
      allocations: [
        { beneficiaryId: 'b1', percentage: 50 },
        { beneficiaryId: 'b2', percentage: 50 }
      ]
    },
    debts: includeDeclaredEntries
      ? [{ description: 'Housing society dues', amount: 5000, creditorName: 'Borda Co-op', nature: 'Utility' }]
      : [],
    hasNoEnforceableDebtsDeclared: !includeDeclaredEntries,
    lifetimeGifts: includeDeclaredEntries
      ? [{ desc: 'Educational advance', recipientName: 'Kevin Fernandes', recipientRelation: 'Son', value: 100000, date: '2020-01-10', subjectToCollation: false }]
      : [],
    hasNoLifetimeGiftsDeclared: !includeDeclaredEntries,
    collations: includeDeclaredEntries
      ? [{ beneficiaryId: 'b1', expenseCategory: 'HIGHER_STUDIES', description: 'Postgraduate tuition', amount: 100000, incurredDate: '2020-01-10', dispensationDeclared: true, dispensationEvidenceReference: 'Receipt-2020-01' }]
      : [],
    hasNoCollationsDeclared: !includeDeclaredEntries,
    beneficiaries: [
      { id: 'b1', name: 'Kevin Fernandes', relation: 'Son', age: 30, address: 'Margao, Goa' },
      { id: 'b2', name: 'Maria Fernandes', relation: 'Spouse', age: 58, address: 'Margao, Goa' }
    ],
    familyStructure: {
      maritalStatus: 'MARRIED',
      children: [{ id: 'b1', name: 'Kevin Fernandes', relationship: 'SON', isDeceased: false }]
    },
    executor: { name: 'Advocate Francis Pereira', relation: 'Family Advocate', address: 'Panaji, Goa', phone: '9822011122' },
    witnesses: [
      { name: 'Carlos Braganza', address: 'Altinho, Panaji, Goa', idProof: 'Aadhaar 1111-2222-3333' },
      { name: "Anita D'Costa", address: 'Campal, Panaji, Goa', idProof: 'Passport Z9876543' }
    ],
    authoritativeCalculation: {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      statutoryLegitimeValue: includeDeclaredEntries ? 2997500 : 3000000,
      statutoryDisposableQuota: includeDeclaredEntries ? 2997500 : 3000000,
      section89ComputationBase: includeDeclaredEntries ? 5995000 : 6000000,
      legitimeDescription: 'one half of the estate to descendants pursuant to substituted Section 83(1) of Goa Act 23 of 2016',
      totalDebts: includeDeclaredEntries ? 5000 : 0,
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: 'DET-AUTH-2026-GOA-STG2',
        regime: 'SEPARATION_OF_ASSETS',
        antenuptialDeedRef: 'PACT-SAL-2010/89',
        verifiedAt: '2026-11-19T10:00:00.000Z',
        evidenceRefs: [{ evidenceId: 'EV-PACT-001', verificationId: 'VER-SRO-SALCETE-2010' }]
      },
      itemizedAssets: [
        {
          id: 'ast-1',
          desc: 'Flat 402, Borda Heights',
          grossValue: 6000000,
          testatorPercentage: 100,
          testatorValue: 6000000,
          legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
          restrictions: []
        }
      ]
    }
  };
  return {
    ...base,
    ...overrides,
    personal: { ...base.personal, ...(overrides.personal || {}) },
    executor: { ...base.executor, ...(overrides.executor || {}) },
    authoritativeCalculation: { ...base.authoritativeCalculation, ...(overrides.authoritativeCalculation || {}) }
  };
}

function createStage2NonGoaWill({ uid = 'usr_stage2_1', willId = 'will_stage2_roi_1', overrides = {} } = {}) {
  const parentsRoiEvidence = createTrustedServerEvidenceFixture({
    userId: uid,
    willId,
    documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
    documentRef: 'ROI-DOM-MH-2026',
    issuingAuthority: 'Tahsildar Pune',
    issueDate: '2020-01-10',
    verifiedParties: 'Parents Narasimha Rao & Lakshmi Rao',
    claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-ROI-STG2-01',
      evidenceId: 'ev_roi_stg2_01',
      statutoryFact: 'REST_OF_INDIA_DOMICILE'
    }
  });
  const base = {
    userId: uid,
    willId,
    personal: {
      fullName: 'Kavita Iyer',
      dob: '1982-04-10',
      willExecutionDate: '2026-12-01',
      willExecutionPlace: 'Pune, Maharashtra',
      soundMind: true,
      gender: 'Female',
      religion: 'Hindu',
      isSpecialMarriageAct: false,
      pob: 'Pune, Maharashtra',
      addressState: 'Maharashtra',
      addressCity: 'Pune',
      addressPincode: '411001',
      motherName: 'Lakshmi Rao',
      fatherName: 'Narasimha Rao',
      occupation: 'Engineer',
      maritalStatus: 'MARRIED',
      parentsPortugueseRegime: false,
      parentsRestOfIndiaGoverned: true,
      parentsRestOfIndiaEvidence: parentsRoiEvidence
    },
    assets: [
      {
        id: 'ast-1',
        type: 'Bank Account / FD',
        desc: 'HDFC Bank Savings Account',
        ownershipPercentage: 100,
        value: 1500000,
        details: { bankName: 'HDFC Bank', last4: '4321' },
        allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
      }
    ],
    beneficiaries: [
      { id: 'ben-1', name: 'Ramesh Iyer', relation: 'Spouse', age: 45, phone: '9848011122' }
    ],
    residuary: {
      beneficiaries: [{ id: 'ben-1', name: 'Ramesh Iyer', share: 100 }],
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    },
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    executor: { name: 'Suresh Iyer', relation: 'Brother', address: 'Pune, Maharashtra' },
    witnesses: [
      { name: 'Witness Alpha', address: 'Pune, Maharashtra' },
      { name: 'Witness Beta', address: 'Mumbai, Maharashtra' }
    ]
  };
  return {
    ...base,
    ...overrides,
    personal: { ...base.personal, ...(overrides.personal || {}) },
    executor: { ...base.executor, ...(overrides.executor || {}) }
  };
}

describe('Stage 2 — WinAnsi Native-Only Gate, Goa A2 Differential & Backend Handler Enforcement', () => {
  it('6. Lone CR (U+000D) fails under normalize: false, passes under normalize: true; CRLF/TAB pass; all: true collects all issues', () => {
    const crWill = createSampleWill({ personal: { fullName: 'Bad\rName' } });
    expect(findUnsupportedCharacter(crWill, { normalize: false })).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'personal.fullName',
      codePoint: 'U+000D'
    });
    expect(findUnsupportedCharacter(crWill, { normalize: true })).toEqual({
      ok: true,
      field: null,
      codePoint: null
    });

    const crlfTabWill = createSampleWill({
      personal: { fullName: 'Valid\r\nSecondLine\tTab' }
    });
    expect(findUnsupportedCharacter(crlfTabWill, { normalize: false })).toEqual({
      ok: true,
      field: null,
      codePoint: null
    });

    const multiBad = createSampleWill({
      personal: { fullName: 'डॉ. जोसेफ' },
      executor: { name: 'Adv\rName' }
    });
    const singleDefault = findUnsupportedCharacter(multiBad, { normalize: false });
    expect(singleDefault).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'personal.fullName',
      codePoint: 'U+0921'
    });
    expect(singleDefault.issues).toBeUndefined();

    const allIssues = findUnsupportedCharacter(multiBad, { normalize: false, all: true });
    expect(allIssues.ok).toBe(false);
    expect(allIssues.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
    expect(allIssues.issues).toEqual([
      { code: 'ERR_PDF_UNSUPPORTED_CHARACTER', field: 'personal.fullName', codePoint: 'U+0921' },
      { code: 'ERR_PDF_UNSUPPORTED_CHARACTER', field: 'executor.name', codePoint: 'U+000D' }
    ]);
  });

  it('7. Property test (0x0000..0x3000 + 0x1F600): every character accepted by normalize: false renders cleanly in jsPDF@4.2.1 without UTF-16BE fallback', () => {
    const CP1252_EXTRAS = new Set([0x20AC, 0x2122, 0x2026, 0x2022, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D]);
    const acceptedChars = [];
    const testPoints = [];
    for (let cp = 0x0000; cp <= 0x3000; cp++) testPoints.push(cp);
    testPoints.push(0x1F600);

    for (const cp of testPoints) {
      const ch = String.fromCodePoint(cp);
      let threw = false;
      let out = '';
      try {
        out = sharedSanitizeGoa(ch, { allowFallback: false, normalize: false, field: 'prop' });
      } catch (err) {
        threw = true;
        expect(err.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      }
      if (!threw) {
        for (const outCh of out) {
          const outCp = outCh.codePointAt(0);
          const isAllowed = outCp === 0x0A ||
            (outCp >= 0x20 && outCp <= 0x7E) ||
            (outCp >= 0xA0 && outCp <= 0xFF) ||
            CP1252_EXTRAS.has(outCp);
          expect(isAllowed).toBe(true);
        }
        if (cp !== 0x000A && cp !== 0x0009) {
          acceptedChars.push(out);
        }
      }
    }

    // Explicitly rejected under normalize: false
    for (const badCp of [0x000D, 0x00AD, 0x200B, 0x200C, 0x200D, 0xFEFF, 0x20B9, 0x20A8, 0x2212, 0x2264, 0x2265, 0x0921, 0x0C1C, 0x1F600]) {
      expect(() => sharedSanitizeGoa(String.fromCodePoint(badCp), { allowFallback: false, normalize: false, field: 'bad' }))
        .toThrow(/ERR_PDF_UNSUPPORTED_CHARACTER/);
    }

    // Render all accepted code points in batches via real jsPDF@4.2.1 and ensure zero null-byte UTF-16BE streams
    expect(acceptedChars.length).toBeGreaterThan(180);
    const chunkSize = 48;
    for (let i = 0; i < acceptedChars.length; i += chunkSize) {
      const chunk = acceptedChars.slice(i, i + chunkSize).join('');
      const doc = new jsPDF({ unit: 'mm', format: 'a4' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.text(`M${chunk}M`, 20, 20);
      const pdfBytes = Buffer.from(doc.output('arraybuffer')).toString('latin1');
      // jsPDF UTF-16BE corruption emits (\0M\0...\0M) Tj
      expect(pdfBytes).not.toContain('(\\0M');
      expect(pdfBytes).not.toContain('\\0M\\0');
    }
  });

  it('8. Goa A2 differential test: every printed free-text field with U+0921 matches 1:1 between findUnsupportedCharacter and generateGoaSection333PDF', async () => {
    const cleanGoa = createStage2GoaWill({
      includeDeclaredEntries: true,
      overrides: {
        assets: [
          {
            ...createStage2GoaWill({ includeDeclaredEntries: true }).assets[0],
            desc: 'Flat 402 — Valuation ₹ 6000000 & Quota'
          }
        ]
      }
    });
    expect(findUnsupportedCharacter(cleanGoa, { normalize: true })).toEqual({ ok: true, field: null, codePoint: null });
    const cleanDoc = await generateGoaSection333PDF(cleanGoa);
    expect(cleanDoc).toBeTruthy();

    const fieldMutations = [
      { field: 'personal.fullName', apply: (w) => { w.personal.fullName = 'Dr. ड Jose'; } },
      { field: 'personal.fatherName', apply: (w) => { w.personal.fatherName = 'Antonio ड'; } },
      { field: 'personal.motherName', apply: (w) => { w.personal.motherName = 'Maria ड'; } },
      { field: 'personal.occupation', apply: (w) => { w.personal.occupation = 'Doctor ड'; } },
      { field: 'personal.addressLine1', apply: (w) => { w.personal.addressLine1 = 'House ड'; } },
      { field: 'personal.addressCity', apply: (w) => { w.personal.addressCity = 'Margao ड'; } },
      { field: 'personal.antenuptialDeedRef', apply: (w) => { w.personal.antenuptialDeedRef = 'PACT-ड'; } },
      { field: 'executor.name', apply: (w) => { w.executor.name = 'Advocate ड'; } },
      { field: 'executor.relation', apply: (w) => { w.executor.relation = 'Advocate ड'; } },
      { field: 'assets[0].desc', apply: (w) => { w.assets[0].desc = 'Flat ड'; } },
      { field: 'assets[0].registrationNumber', apply: (w) => { w.assets[0].registrationNumber = 'SAL-ड'; } },
      { field: 'assets[0].subRegistrarOffice', apply: (w) => { w.assets[0].subRegistrarOffice = 'SRO ड'; } },
      { field: 'assets[0].surveyNo', apply: (w) => { w.assets[0].surveyNo = '41/ड'; } },
      { field: 'assets[0].boundaries', apply: (w) => { w.assets[0].boundaries = 'North: Road ड'; } },
      { field: 'assets[0].details.<key>', apply: (w) => { w.assets[0].details['Secret Key'] = 'Note ड'; } },
      { field: 'beneficiaries[0].name', apply: (w) => { w.beneficiaries[0].name = 'Kevin ड'; } },
      { field: 'beneficiaries[0].relation', apply: (w) => { w.beneficiaries[0].relation = 'Son ड'; } },
      { field: 'witnesses[0].name', apply: (w) => { w.witnesses[0].name = 'Carlos ड'; } },
      { field: 'witnesses[0].address', apply: (w) => { w.witnesses[0].address = 'Panaji ड'; } },
      { field: 'witnesses[0].idProof', apply: (w) => { w.witnesses[0].idProof = 'ID ड'; } },
      { field: 'debts[0].description', apply: (w) => { w.debts[0].description = 'Debt ड'; } },
      { field: 'debts[0].creditorName', apply: (w) => { delete w.debts[0].description; w.debts[0].creditorName = 'Creditor ड'; } },
      { field: 'lifetimeGifts[0].desc', apply: (w) => { w.lifetimeGifts[0].desc = 'Gift ड'; } },
      { field: 'lifetimeGifts[0].recipientName', apply: (w) => { w.lifetimeGifts[0].recipientName = 'Recipient ड'; } },
      { field: 'collations[0].description', apply: (w) => { w.collations[0].description = 'Collation ड'; } },
      { field: 'collations[0].incurredDate', apply: (w) => { w.collations[0].incurredDate = '2020-ड'; } },
      { field: 'collations[0].dispensationEvidenceReference', apply: (w) => { w.collations[0].dispensationEvidenceReference = 'Ref ड'; } },
      { field: 'familyStructure.children[0].name', apply: (w) => { w.familyStructure.children[0].name = 'Child ड'; } }
    ];

    for (const entry of fieldMutations) {
      const mutated = createStage2GoaWill({ includeDeclaredEntries: true });
      entry.apply(mutated);
      const preflight = findUnsupportedCharacter(mutated, { normalize: true });
      expect(preflight).toEqual({
        ok: false,
        code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        field: entry.field,
        codePoint: 'U+0921'
      });

      let pdfErr = null;
      try {
        await generateGoaSection333PDF(mutated);
      } catch (err) {
        pdfErr = err;
      }
      expect(pdfErr).toBeTruthy();
      expect(pdfErr.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(pdfErr.field).toBe(entry.field);
      expect(pdfErr.codePoint).toBe('U+0921');
    }
  });

  it('9. evaluate-legal.js enforces Goa normalize: true, Non-Goa normalize: false, provisional skip, NR-03 precedence, zero PII, and 500 fail-closed on import failure', async () => {
    middleware._resetRateLimitStore();
    const uid = 'usr_stage2_eval';
    const willId = 'will_stage2_eval';
    const orderId = 'SW_ORD_STAGE2_1';
    const { releaseGovernanceConfig } = buildStage2NonGoaGovernance();

    // 9a. Goa draft with ₹ passes WinAnsi check (only WP4.3 matrimonial hold remains, no ERR_PDF_UNSUPPORTED_CHARACTER)
    const goaRupeeWill = createStage2GoaWill({
      uid,
      willId,
      overrides: {
        assets: [{ ...createStage2GoaWill({ uid, willId }).assets[0], desc: 'Flat 402 — ₹ 6000000' }]
      }
    });
    delete goaRupeeWill.authoritativeCalculation;
    delete goaRupeeWill.snapshotHash;
    delete goaRupeeWill.authenticatedServerContext;
    delete goaRupeeWill.audit;
    const goaDb = createStage2MockFirestore({ wills: { [willId]: goaRupeeWill } });
    const goaHandler = evaluateLegalModule.createEvaluateLegalHandler({
      db: goaDb,
      verifyAuth: async () => ({ uid, email: 'goa@example.com' })
    });
    const { req: reqGoaOk, res: resGoaOk } = createStage2MockReqRes('POST', {}, {
      willId, saveBeforeEvaluate: true, willData: goaRupeeWill
    }, { uid });
    await goaHandler(reqGoaOk, resGoaOk);
    expect(resGoaOk.statusCode).toBe(200);
    expect(resGoaOk.body.audit.blockers.some(b => b.code === 'ERR_PDF_UNSUPPORTED_CHARACTER')).toBe(false);

    // 9b. Goa draft with Devanagari pushes ERR_PDF_UNSUPPORTED_CHARACTER without PII
    const goaBadWill = createStage2GoaWill({
      uid,
      willId,
      overrides: {
        personal: { fullName: 'डॉ. जोसेफ' },
        assets: [{
          ...createStage2GoaWill({ uid, willId }).assets[0],
          details: { ...createStage2GoaWill({ uid, willId }).assets[0].details, 'PAN-ABCDE1234F': 'Ok' }
        }]
      }
    });
    delete goaBadWill.authoritativeCalculation;
    delete goaBadWill.snapshotHash;
    delete goaBadWill.authenticatedServerContext;
    delete goaBadWill.audit;
    const { req: reqGoaBad, res: resGoaBad } = createStage2MockReqRes('POST', {}, {
      willId, saveBeforeEvaluate: true, willData: goaBadWill
    }, { uid });
    await goaHandler(reqGoaBad, resGoaBad);
    expect(resGoaBad.statusCode).toBe(200);
    expect(resGoaBad.body.canGenerateWill).toBe(false);
    expect(resGoaBad.body.audit.isExecutionReady).toBe(false);
    expect(resGoaBad.body.pdfIssuanceToken).toBeNull();
    const goaWinAnsiBlocker = resGoaBad.body.audit.blockers.find(b => b.code === 'ERR_PDF_UNSUPPORTED_CHARACTER');
    expect(goaWinAnsiBlocker).toMatchObject({
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'personal.fullName',
      codePoint: 'U+0921',
      preventsGeneration: true
    });
    expect(JSON.stringify(goaWinAnsiBlocker)).not.toContain('डॉ');

    // 9c. Non-Goa strict normalize: false rejects ₹ (U+20B9), lone \r (U+000D), and Devanagari (U+0921)
    for (const badSpec of [
      { desc: 'SBI FD ₹ 500000', mutate: (w) => { w.assets[0].desc = 'SBI FD ₹ 500000'; }, field: 'assets[0].desc', codePoint: 'U+20B9' },
      { desc: 'Lone CR', mutate: (w) => { w.personal.fullName = 'Kavita\rIyer'; }, field: 'personal.fullName', codePoint: 'U+000D' },
      { desc: 'Devanagari', mutate: (w) => { w.personal.fullName = 'डॉ. कविता'; }, field: 'personal.fullName', codePoint: 'U+0921' }
    ]) {
      const nonGoaBad = createStage2NonGoaWill({ uid, willId });
      badSpec.mutate(nonGoaBad);
      const nonGoaDb = createStage2MockFirestore({ wills: { [willId]: nonGoaBad } });
      const nonGoaHandler = evaluateLegalModule.createEvaluateLegalHandler({
        db: nonGoaDb,
        verifyAuth: async () => ({ uid, email: 'roi@example.com' }),
        releaseGovernanceConfig
      });
      const { req, res } = createStage2MockReqRes('POST', {}, {
        willId, orderId, saveBeforeEvaluate: true, willData: nonGoaBad
      }, { uid });
      await nonGoaHandler(req, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.canGenerateWill).toBe(false);
      expect(res.body.audit.isExecutionReady).toBe(false);
      expect(res.body.pdfIssuanceToken).toBeNull();
      expect(res.body.blockerCode).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      const blocker = res.body.audit.blockers.find(b => b.code === 'ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(blocker).toMatchObject({
        code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        field: badSpec.field,
        codePoint: badSpec.codePoint,
        preventsGeneration: true
      });
    }

    // 9d. isProvisional === true (DRAFT_PREVIEW) does NOT enforce WinAnsi gate
    const previewBad = createStage2NonGoaWill({ uid, willId, overrides: { personal: { fullName: 'डॉ. कविता' } } });
    const previewDb = createStage2MockFirestore({ wills: { [willId]: previewBad } });
    const previewHandler = evaluateLegalModule.createEvaluateLegalHandler({
      db: previewDb,
      verifyAuth: async () => ({ uid, email: 'roi@example.com' }),
      releaseGovernanceConfig
    });
    const { req: reqPrev, res: resPrev } = createStage2MockReqRes('POST', {}, {
      willId, purpose: 'DRAFT_PREVIEW', willData: previewBad
    }, { uid });
    await previewHandler(reqPrev, resPrev);
    expect(resPrev.statusCode).toBe(200);
    expect(resPrev.body.isProvisional).toBe(true);
    expect(resPrev.body.audit.blockers.some(b => b.code === 'ERR_PDF_UNSUPPORTED_CHARACTER')).toBe(false);

    // 9e. NR-03 precedence: Telugu minor relation without trustee yields ERR_TESTAMENTARY_TRUSTEE_REQUIRED
    const nr03Will = createStage2NonGoaWill({
      uid,
      willId,
      overrides: {
        beneficiaries: [
          { id: 'ben-1', name: 'Ramesh Iyer', relation: 'Spouse', age: 45 },
          { id: 'ben-2', name: 'Aarav Iyer', relation: 'మైనర్ కుమారుడు' }
        ],
        assets: [{
          ...createStage2NonGoaWill({ uid, willId }).assets[0],
          allocations: [
            { beneficiaryId: 'ben-1', percentage: 50 },
            { beneficiaryId: 'ben-2', percentage: 50 }
          ]
        }]
      }
    });
    const nr03Db = createStage2MockFirestore({ wills: { [willId]: nr03Will } });
    const nr03Handler = evaluateLegalModule.createEvaluateLegalHandler({
      db: nr03Db,
      verifyAuth: async () => ({ uid, email: 'roi@example.com' }),
      releaseGovernanceConfig
    });
    const { req: reqNr03, res: resNr03 } = createStage2MockReqRes('POST', {}, {
      willId, saveBeforeEvaluate: true, willData: nr03Will
    }, { uid });
    await nr03Handler(reqNr03, resNr03);
    expect(resNr03.statusCode).toBe(200);
    expect(resNr03.body.canGenerateWill).toBe(false);
    expect(resNr03.body.pdfIssuanceToken).toBeNull();
    expect(resNr03.body.blockerCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
    expect(resNr03.body.audit.blockers[0].code).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');

    // 9f. Dynamic import failure in evaluate-legal.js fails closed with HTTP 500 ERR_PREFLIGHT_UNAVAILABLE and zero persistence
    const validNonGoa = createStage2NonGoaWill({ uid, willId });
    const failLoadDb = createStage2MockFirestore({ wills: { [willId]: validNonGoa } });
    const failLoadHandler = evaluateLegalModule.createEvaluateLegalHandler({
      db: failLoadDb,
      verifyAuth: async () => ({ uid, email: 'roi@example.com' }),
      releaseGovernanceConfig
    });
    const { req: reqFailLoad, res: resFailLoad } = createStage2MockReqRes('POST', {}, {
      willId, saveBeforeEvaluate: true, willData: validNonGoa
    }, { uid });
    await failLoadHandler(reqFailLoad, resFailLoad, {
      db: failLoadDb,
      loadWinAnsiValidator: async () => { throw new Error('INJECTED_VALIDATOR_IMPORT_FAILURE'); }
    });
    expect(resFailLoad.statusCode).toBe(500);
    expect(resFailLoad.body.blockerCode).toBe('ERR_PREFLIGHT_UNAVAILABLE');
    expect(failLoadDb._store.evaluations.size).toBe(0);

    const { req: reqMissingExp, res: resMissingExp } = createStage2MockReqRes('POST', {}, {
      willId, saveBeforeEvaluate: true, willData: validNonGoa
    }, { uid });
    await failLoadHandler(reqMissingExp, resMissingExp, {
      db: failLoadDb,
      loadWinAnsiValidator: async () => ({})
    });
    expect(resMissingExp.statusCode).toBe(500);
    expect(resMissingExp.body.blockerCode).toBe('ERR_PREFLIGHT_UNAVAILABLE');
    expect(failLoadDb._store.evaluations.size).toBe(0);

    // 9g. Valid Non-Goa draft continues to pass with canGenerateWill === true and persisted evaluation
    const { approvalId: nonGoaAppId, approvalDoc: nonGoaAppDoc } = buildStage2NonGoaGovernance();
    const okNonGoaDb = createStage2MockFirestore({
      wills: { [willId]: validNonGoa },
      releaseApprovals: { [nonGoaAppId]: nonGoaAppDoc }
    });
    const okNonGoaHandler = evaluateLegalModule.createEvaluateLegalHandler({
      db: okNonGoaDb,
      verifyAuth: async () => ({ uid, email: 'roi@example.com' }),
      releaseGovernanceConfig
    });
    const { req: reqOkNonGoa, res: resOkNonGoa } = createStage2MockReqRes('POST', {}, {
      willId, saveBeforeEvaluate: true, willData: validNonGoa
    }, { uid });
    await okNonGoaHandler(reqOkNonGoa, resOkNonGoa);
    expect(resOkNonGoa.statusCode).toBe(200);
    expect(resOkNonGoa.body.canGenerateWill).toBe(true);
    expect(resOkNonGoa.body.audit.isExecutionReady).toBe(true);
    expect(resOkNonGoa.body.audit.blockers).toEqual([]);
    const persistedOk = okNonGoaDb._store.evaluations.get(`${willId}_${resOkNonGoa.body.evaluationId}`);
    expect(persistedOk).toBeDefined();
    expect(persistedOk.canGenerateWill).toBe(true);
  });

  it('10. create-order.js and verifyCheckoutEligibility enforce WinAnsi fail-closed (403), NR-03 precedence, zero side effects, and 500 on import failure', async () => {
    middleware._resetRateLimitStore();
    const uid = 'usr_stage2_order';
    const willId = 'will_stage2_order';
    const evaluationId = 'eval_stage2_order_1';
    const { approvalId, approvalDoc, releaseApprovalHash, releaseGovernanceConfig } = buildStage2NonGoaGovernance();

    function makeOrderCheckoutContext(willMutator = null) {
      const willData = createStage2NonGoaWill({ uid, willId });
      if (willMutator) willMutator(willData);
      const canonical = canonicalizeWillSnapshot({ ...willData, willId, userId: uid });
      const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
      const evaluationDoc = {
        evaluationId,
        userId: uid,
        willId,
        orderId: null,
        snapshotHash,
        isProvisional: false,
        canGenerateWill: true,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
        personalLaw: {
          regime: 'HINDU',
          governingAct: 'Hindu Succession Act, 1956 (with Indian Succession Act, 1925 Part VI)',
          section57Clause: 'SECTION_57_B',
          scheduleIIIApplicable: true,
          requiresLegalReview: false,
          blockers: []
        },
        audit: { isExecutionReady: true, blockers: [] },
        releaseGate: { nonGoaEnglishReleaseApproved: true, approvalId, releaseApprovalHash }
      };
      const initialCredits = { balance: 100, creditPendingOrderId: null, completedFirstPurchase: false };
      const mockDb = createStage2MockFirestore({
        wills: { [willId]: willData },
        evaluations: { [`${willId}_${evaluationId}`]: evaluationDoc },
        releaseApprovals: { [approvalId]: approvalDoc },
        referralCredits: { [uid]: initialCredits }
      });
      return { mockDb, initialCredits, willData };
    }

    // 10a. Non-Goa create-order blocks ₹, lone \r, and Devanagari with 403 ERR_PDF_UNSUPPORTED_CHARACTER and zero mutations
    for (const mutator of [
      (w) => { w.assets[0].desc = 'HDFC FD ₹ 500000'; },
      (w) => { w.personal.fullName = 'Kavita\rIyer'; },
      (w) => { w.personal.fullName = 'डॉ. कविता'; }
    ]) {
      const { mockDb, initialCredits } = makeOrderCheckoutContext(mutator);
      let cashfreeCalled = false;
      const { req, res } = createStage2MockReqRes('POST', {}, {
        name: 'Kavita Iyer',
        phone: '9876543210',
        willId,
        evaluationId
      }, { uid });

      await createOrderHandler(req, res, {
        db: mockDb,
        releaseGovernanceConfig,
        fetch: async () => {
          cashfreeCalled = true;
          return { ok: true, json: async () => ({ payment_session_id: 'unexpected' }) };
        },
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(res.body.blockerCode).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(JSON.stringify(res.body)).not.toContain('डॉ');
      expect(cashfreeCalled).toBe(false);
      expect(mockDb._store.orders.size).toBe(0);
      expect(mockDb._store.referralCredits.get(uid)).toEqual(initialCredits);
    }

    // 10b. NR-03 precedence in create-order: Telugu minor relation yields ERR_TESTAMENTARY_TRUSTEE_REQUIRED
    {
      const { mockDb, initialCredits } = makeOrderCheckoutContext((w) => {
        w.beneficiaries = [
          { id: 'ben-1', name: 'Ramesh Iyer', relation: 'Spouse', age: 45 },
          { id: 'ben-2', name: 'Aarav Iyer', relation: 'మైనర్ కుమారుడు' }
        ];
        w.assets[0].allocations = [
          { beneficiaryId: 'ben-1', percentage: 50 },
          { beneficiaryId: 'ben-2', percentage: 50 }
        ];
      });
      let cashfreeCalled = false;
      const { req, res } = createStage2MockReqRes('POST', {}, {
        name: 'Kavita Iyer', phone: '9876543210', willId, evaluationId
      }, { uid });
      await createOrderHandler(req, res, {
        db: mockDb,
        releaseGovernanceConfig,
        fetch: async () => { cashfreeCalled = true; return { ok: true, json: async () => ({}) }; },
        skipRateLimit: true,
        cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
      });
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
      expect(res.body.blockerCode).toBe('ERR_TESTAMENTARY_TRUSTEE_REQUIRED');
      expect(cashfreeCalled).toBe(false);
      expect(mockDb._store.orders.size).toBe(0);
      expect(mockDb._store.referralCredits.get(uid)).toEqual(initialCredits);
    }

    // 10c. Dynamic import failure in BOTH verifyCheckoutEligibility and create-order.js fails closed with HTTP 500 ERR_PREFLIGHT_UNAVAILABLE
    {
      const { mockDb, initialCredits } = makeOrderCheckoutContext();
      const directRes = await verifyCheckoutEligibility({
        db: mockDb,
        auth: { uid },
        willId,
        evaluationId,
        releaseGovernanceConfig,
        loadWinAnsiValidator: async () => { throw new Error('DIRECT_IMPORT_FAILURE'); }
      });
      expect(directRes.eligible).toBe(false);
      expect(directRes.httpStatus).toBe(500);
      expect(directRes.code).toBe('ERR_PREFLIGHT_UNAVAILABLE');
      expect(directRes.blockerCode).toBe('ERR_PREFLIGHT_UNAVAILABLE');

      let cashfreeCalled = false;
      setWinAnsiValidatorLoaderForTests(async () => { throw new Error('ORDER_IMPORT_FAILURE'); });
      try {
        const { req, res } = createStage2MockReqRes('POST', {}, {
          name: 'Kavita Iyer', phone: '9876543210', willId, evaluationId
        }, { uid });
        await createOrderHandler(req, res, {
          db: mockDb,
          releaseGovernanceConfig,
          fetch: async () => { cashfreeCalled = true; return { ok: true, json: async () => ({}) }; },
          skipRateLimit: true,
          cashfree: { appId: 'TEST_cf_app', secretKey: 'cf_sec' }
        });
        expect(res.statusCode).toBe(500);
        expect(res.body.code).toBe('ERR_PREFLIGHT_UNAVAILABLE');
        expect(res.body.blockerCode).toBe('ERR_PREFLIGHT_UNAVAILABLE');
        expect(cashfreeCalled).toBe(false);
        expect(mockDb._store.orders.size).toBe(0);
        expect(mockDb._store.referralCredits.get(uid)).toEqual(initialCredits);
      } finally {
        setWinAnsiValidatorLoaderForTests(null);
      }
    }

    // 10d. Goa verifyCheckoutEligibility accepts ₹ (normalize: true) and rejects Devanagari (403 ERR_PDF_UNSUPPORTED_CHARACTER)
    for (const goaCase of [
      { ok: true, desc: 'Flat 402 — ₹ 6000000', fullName: "Dr. José Conceição D'Souza-Fernandes" },
      { ok: false, desc: 'Flat 402, Borda Heights', fullName: 'डॉ. जोसेफ' }
    ]) {
      const goaWill = createStage2GoaWill({ uid, willId });
      goaWill.assets[0].desc = goaCase.desc;
      goaWill.personal.fullName = goaCase.fullName;
      const canonical = canonicalizeWillSnapshot({ ...goaWill, willId, userId: uid });
      const snapshotHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
      const goaEvalDoc = {
        evaluationId,
        userId: uid,
        willId,
        orderId: null,
        snapshotHash,
        isProvisional: false,
        canGenerateWill: true,
        jurisdictionStatus: 'GOA_APPLICABLE',
        jurisdiction: { status: 'GOA_APPLICABLE', blockers: [] },
        personalLaw: { regime: 'GOA_PORTUGUESE_CIVIL_CODE', blockers: [] },
        inheritanceCalculation: goaWill.authoritativeCalculation,
        audit: { isExecutionReady: true, blockers: [] },
        releaseGate: { nonGoaEnglishReleaseApproved: true, scope: 'GOA_SECTION_333_NOT_GATED' }
      };
      const goaDb = createStage2MockFirestore({
        wills: { [willId]: goaWill },
        evaluations: { [`${willId}_${evaluationId}`]: goaEvalDoc }
      });
      const elig = await verifyCheckoutEligibility({ db: goaDb, auth: { uid }, willId, evaluationId });
      if (goaCase.ok) {
        expect(elig.eligible).toBe(true);
      } else {
        expect(elig.eligible).toBe(false);
        expect(elig.httpStatus).toBe(403);
        expect(elig.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
        expect(elig.blockerCode).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      }
    }
  });

  it('11. Runtime deployment policy rejects injected test validator loaders in VERCEL_ENV=production or preview even if NODE_ENV=test', async () => {
    const uid = 'usr_stage2_prod_guard';
    const willId = 'will_stage2_prod_guard';
    const evaluationId = 'eval_stage2_prod_guard';
    const nonGoaWill = createStage2NonGoaWill({ uid, willId });
    const canonical = canonicalizeWillSnapshot({ ...nonGoaWill, willId, userId: uid });
    const validHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const mockDb = createStage2MockFirestore({
      wills: { [willId]: nonGoaWill },
      evaluations: {
        [`${willId}_${evaluationId}`]: {
          evaluationId,
          userId: uid,
          willId,
          orderId: null,
          snapshotHash: validHash,
          isProvisional: false,
          canGenerateWill: true,
          jurisdictionStatus: 'GOA_NOT_APPLICABLE',
          jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
          personalLaw: {
            regime: 'HINDU',
            governingAct: 'Hindu Succession Act, 1956 (with Indian Succession Act, 1925 Part VI)',
            section57Clause: 'SECTION_57_B',
            scheduleIIIApplicable: true,
            requiresLegalReview: false,
            blockers: []
          },
          audit: { isExecutionReady: true, blockers: [] }
        }
      }
    });

    const prevVercelEnv = process.env.VERCEL_ENV;
    try {
      process.env.VERCEL_ENV = 'production';
      expect(() => setWinAnsiValidatorLoaderForTests(async () => ({}))).toThrow(/ERR_TEST_DOUBLE_FORBIDDEN/);

      const eligRes = await verifyCheckoutEligibility({
        db: mockDb,
        auth: { uid },
        willId,
        evaluationId,
        loadWinAnsiValidator: async () => ({ findUnsupportedCharacter: () => ({ ok: true }) })
      });
      expect(eligRes.eligible).toBe(false);
      expect(eligRes.httpStatus).toBe(403);
      expect(eligRes.code).toBe('ERR_TEST_DOUBLE_FORBIDDEN');
      expect(eligRes.blockerCode).toBe('ERR_TEST_DOUBLE_FORBIDDEN');
      const handler = evaluateLegalModule.createEvaluateLegalHandler({
        db: mockDb,
        verifyAuth: async () => ({ uid, email: 'guard@example.com' })
      });
      const { req, res } = createStage2MockReqRes('POST', {}, {
        willId, saveBeforeEvaluate: true, willData: nonGoaWill
      }, { uid });
      await handler(req, res, {
        db: mockDb,
        loadWinAnsiValidator: async () => ({ findUnsupportedCharacter: () => ({ ok: true }) })
      });
      expect(res.statusCode).toBe(403);
      expect(res.body.blockerCode).toBe('ERR_TEST_DOUBLE_FORBIDDEN');
      expect(eligRes.eligible).toBe(false);
    } finally {
      if (prevVercelEnv === undefined) {
        delete process.env.VERCEL_ENV;
      } else {
        process.env.VERCEL_ENV = prevVercelEnv;
      }
    }
  });
});

describe('Stage 3 — Client Preflight UX, Server Blocker Rendering & Automated A2 String-Leaf Oracle', () => {
  it('12. validateDraftForPdfIssuance uses lenient normalize: true + all: true and formats safe zero-PII messages', () => {
    const validLenient = {
      personal: {
        fullName: "Dr. José Conceição D'Souza",
        fatherName: 'Antonio\rFernandes',
        motherName: 'Maria\r\nD\tSouza'
      },
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          desc: 'SBI FD — ₹ 500000 • €100™ ‘ok’ “yes”… ≤ 10 ≥ 5 − 2',
          value: 500000,
          details: { bankName: 'State Bank of India', last4: '1234' },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }
      ],
      beneficiaries: [{ id: 'b1', name: 'Kevin Fernandes', relation: 'Son' }],
      residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }
    };
    expect(validateDraftForPdfIssuance(validLenient)).toEqual({ ok: true });

    const multiBad = {
      personal: { fullName: 'Śrīnivāsa' },
      executor: { name: 'Bad\u200BName' },
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          desc: 'Flat\u00AD402',
          value: 5000000,
          details: {
            bankName: 'SBI',
            last4: '5678',
            'PAN-ABCDE1234F': 'अ',
            titleDocType: 'REGISTERED_SALE_DEED',
            registrationNumber: 'DOC-2020-5678',
            subRegistrarOffice: 'SRO Panaji',
            registrationDate: '2020-02-02'
          },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }
      ],
      beneficiaries: [{ id: 'b1', name: 'डॉ. राम', relation: 'Son' }],
      residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }
    };
    const result = validateDraftForPdfIssuance(multiBad);
    expect(result.ok).toBe(false);
    expect(result.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
    // Under lenient normalize: true, invisible chars (U+200B, U+00AD) are normalized away
    // so the client is never stricter than Goa server; the 3 hard non-WinAnsi fields are reported.
    expect(result.issues.length).toBe(3);
    expect(result.error).toContain('personal.fullName');
    expect(result.error).toContain('assets[0].details.<key>');
    expect(result.error).toContain('beneficiaries[0].name');
    expect(result.error).not.toContain('executor.name');
    expect(result.error).not.toContain('assets[0].desc');
    // Required phrasing
    expect(result.error).toContain('use English letters');
    expect(result.error).toContain('Srinivasa');
    // Zero PII / zero values / zero user-controlled keys
    expect(result.error).not.toContain('Śrīnivāsa');
    expect(result.error).not.toContain('Bad');
    expect(result.error).not.toContain('राम');
    expect(result.error).not.toContain('PAN-ABCDE1234F');
    expect(result.error).not.toContain('ABCDE1234F');

    // Invisible set covers U+200B, U+200C, U+200D, U+FEFF, U+00AD
    for (const cp of ['U+00AD', 'U+200B', 'U+200C', 'U+200D', 'U+FEFF']) {
      const msg = formatUnsupportedCharacterMessage([{ field: 'personal.fullName', codePoint: cp }]);
      expect(msg).toContain('invisible character');
      expect(msg).toContain('retype');
      expect(msg).toContain(cp);
    }
  });

  it('13. assessCheckoutEligibility renders authoritative server ERR_PDF_UNSUPPORTED_CHARACTER for both evaluate-legal blockers and create-order 403', () => {
    const evalResp = {
      success: true,
      willId: 'will_s3_1',
      evaluationId: 'eval_s3_1',
      isProvisional: false,
      canGenerateWill: false,
      nonGoaReleaseApproved: true,
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
      personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
      blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      audit: {
        isExecutionReady: false,
        blockers: [
          {
            code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
            field: 'personal.fullName',
            codePoint: 'U+0921',
            message: 'Leaked value PAN-XYZ-9999',
            preventsGeneration: true
          }
        ]
      }
    };
    const assessedEval = assessCheckoutEligibility(evalResp);
    expect(assessedEval.eligibleForCheckout).toBe(false);
    expect(assessedEval.category).toBe('EXECUTION_BLOCKER');
    expect(assessedEval.blockerCode).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
    expect(assessedEval.title).toBe('Unsupported Characters Detected — Payment Paused');
    expect(assessedEval.message).toContain('personal.fullName');
    expect(assessedEval.message).toContain('U+0921');
    expect(assessedEval.message).toContain('use English letters');
    expect(assessedEval.message).toContain('Srinivasa');
    expect(assessedEval.message).not.toContain('Leaked value');
    expect(assessedEval.message).not.toContain('PAN-XYZ-9999');

    // create-order HTTP 403 error payload
    const orderErr = {
      success: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      blockerCode: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      details: [{ field: 'assets[0].desc', codePoint: 'U+200B' }]
    };
    const assessedOrder = assessCheckoutEligibility(orderErr, { willId: 'will_s3_1' });
    expect(assessedOrder.eligibleForCheckout).toBe(false);
    expect(assessedOrder.category).toBe('EXECUTION_BLOCKER');
    expect(assessedOrder.blockerCode).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
    expect(assessedOrder.message).toContain('assets[0].desc');
    expect(assessedOrder.message).toContain('U+200B');
    expect(assessedOrder.message).toContain('invisible character');
    expect(assessedOrder.message).toContain('retype');

    // Malformed / user-controlled field name must be redacted to pdf_text
    const redacted = formatUnsupportedCharacterMessage([
      { field: 'Ravi Kumar PAN-ABCDE1234F', codePoint: 'U+0921' }
    ]);
    expect(redacted).toContain('pdf_text');
    expect(redacted).not.toContain('Ravi');
    expect(redacted).not.toContain('ABCDE1234F');
  });

  it('14. Automated A2 string-leaf oracle (Finding 2): every string leaf in Goa fixture mutated with U+0921', async () => {
    const baseFixture = createStage2GoaWill({ includeDeclaredEntries: true });
    const leafPaths = [];

    function collectStringLeaves(node, currentPath, seen = new Set()) {
      if (typeof node === 'string') {
        leafPaths.push(currentPath);
        return;
      }
      if (!node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      if (Array.isArray(node)) {
        node.forEach((item, idx) => collectStringLeaves(item, `${currentPath}[${idx}]`, seen));
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        const nextPath = currentPath ? `${currentPath}.${k}` : k;
        collectStringLeaves(v, nextPath, seen);
      }
    }

    collectStringLeaves(baseFixture, '');

    function setByPath(obj, pathStr, value) {
      const tokens = [];
      const re = /([^.\[\]]+)|\[(\d+)\]/g;
      let m;
      while ((m = re.exec(pathStr)) !== null) {
        tokens.push(m[1] !== undefined ? m[1] : Number(m[2]));
      }
      let curr = obj;
      for (let i = 0; i < tokens.length - 1; i++) {
        curr = curr[tokens[i]];
      }
      curr[tokens[tokens.length - 1]] = value;
    }

    const generatorRejectedValidatorMissed = [];
    const validatorRejectedGeneratorDidNotThrowWinAnsi = [];

    for (const leafPath of leafPaths) {
      const mutated = createStage2GoaWill({ includeDeclaredEntries: true });
      setByPath(mutated, leafPath, `${getSafePrefix(leafPath)}\u0921`);

      const preflight = findUnsupportedCharacter(mutated, { normalize: true });
      let genThrewWinAnsi = false;
      let genOtherError = null;
      try {
        await generateGoaSection333PDF(mutated);
      } catch (err) {
        if (err && err.code === 'ERR_PDF_UNSUPPORTED_CHARACTER') {
          genThrewWinAnsi = true;
        } else {
          genOtherError = (err && err.message) ? err.message.slice(0, 80) : String(err);
        }
      }

      if (genThrewWinAnsi && preflight.ok) {
        generatorRejectedValidatorMissed.push(leafPath);
      }
      if (!preflight.ok && !genThrewWinAnsi) {
        validatorRejectedGeneratorDidNotThrowWinAnsi.push({
          leafPath,
          validatorField: preflight.field,
          genOtherError: genOtherError || '(generated PDF without throwing)'
        });
      }
    }

    function getSafePrefix(p) {
      return p.endsWith('dob') || p.endsWith('Date') ? '2020-01-' : 'Test';
    }

    console.log('A2_ORACLE_TOTAL_LEAVES=', leafPaths.length);
    console.log('A2_ORACLE_GENERATOR_REJECTED_VALIDATOR_MISSED=', JSON.stringify(generatorRejectedValidatorMissed));
    console.log('A2_ORACLE_VALIDATOR_ONLY_REPORT=', JSON.stringify(validatorRejectedGeneratorDidNotThrowWinAnsi));

    // Stage 3.1: collations[].beneficiaryId fixed — ZERO generator-rejected fields missed by validator
    expect(generatorRejectedValidatorMissed).toEqual([]);
    // Explicitly assert the 4 justified validator-only entries (enum/timestamp checks fail earlier in generator)
    expect(validatorRejectedGeneratorDidNotThrowWinAnsi.map(e => e.leafPath).sort()).toEqual([
      'authoritativeCalculation.matrimonialDetermination.authority',
      'authoritativeCalculation.matrimonialDetermination.status',
      'authoritativeCalculation.matrimonialDetermination.verifiedAt',
      'personal.gender'
    ]);
  }, 60000);

  it('15. Alias-injection oracle (Stage 3.1): injects every identifier/key from pdfGoaSection333.js into each fixture container with U+0921', async () => {
    const genSource = fs.readFileSync(path.resolve('js/services/pdfGoaSection333.js'), 'utf8');
    const JS_NOISE = new Set([
      'length', 'trim', 'toLowerCase', 'toUpperCase', 'includes', 'indexOf', 'slice', 'split',
      'join', 'replace', 'match', 'test', 'push', 'pop', 'shift', 'map', 'filter', 'forEach',
      'find', 'some', 'every', 'reduce', 'sort', 'has', 'get', 'set', 'add', 'delete', 'clear',
      'entries', 'keys', 'values', 'isArray', 'isFinite', 'isNaN', 'round', 'floor', 'ceil',
      'max', 'min', 'abs', 'pow', 'sqrt', 'stringify', 'parse', 'now', 'log', 'warn', 'error',
      'prototype', 'constructor', 'toString', 'valueOf', 'freeze', 'create', 'assign', 'from',
      'defineProperty', 'getOwnPropertyDescriptor', 'startsWith', 'endsWith', 'padStart',
      'text', 'setFont', 'setFontSize', 'setTextColor', 'setDrawColor', 'setFillColor', 'rect',
      'line', 'splitTextToSize', 'getTextWidth', 'addPage', 'setPage', 'getNumberOfPages',
      'output', 'recordLine', 'render', 'measure', 'call', 'apply', 'bind', 'then', 'catch',
      'finally', 'resolve', 'reject', 'all', 'charCodeAt', 'codePointAt', 'fromCodePoint',
      'message', 'stack', 'code', 'field', 'codePoint', 'claims', 'signature', 'exists', 'data'
    ]);
    const vocabSet = new Set();
    for (const m of genSource.matchAll(/\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
      if (!JS_NOISE.has(m[1]) && m[1].length >= 2) vocabSet.add(m[1]);
    }
    for (const m of genSource.matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*:/g)) {
      if (!JS_NOISE.has(m[1]) && m[1].length >= 2) vocabSet.add(m[1]);
    }
    // Guarantee the two Stage 3.1 legacy alias fields are always present in the scan
    vocabSet.add('registrationNo');
    vocabSet.add('sro');

    const vocab = [...vocabSet].sort();
    const containerSelectors = [
      { label: 'personal', get: (w) => w.personal },
      { label: 'executor', get: (w) => w.executor },
      { label: 'assets[0]', get: (w) => w.assets[0], prep: (w) => { delete w.assets[0].registrationNumber; delete w.assets[0].subRegistrarOffice; } },
      { label: 'assets[0].details', get: (w) => w.assets[0].details },
      { label: 'beneficiaries[0]', get: (w) => w.beneficiaries[0] },
      { label: 'debts[0]', get: (w) => w.debts[0], prep: (w) => { delete w.debts[0].description; delete w.debts[0].creditorName; } },
      { label: 'lifetimeGifts[0]', get: (w) => w.lifetimeGifts[0], prep: (w) => { delete w.lifetimeGifts[0].recipientName; delete w.lifetimeGifts[0].recipientRelation; } },
      { label: 'collations[0]', get: (w) => w.collations[0] },
      { label: 'witnesses[0]', get: (w) => w.witnesses[0] },
      { label: 'familyStructure.children[0]', get: (w) => w.familyStructure.children[0] }
    ];

    const aliasMissed = [];
    let checksRun = 0;

    // Directly test primary-cleared alias fallback pairs for Stage 3.1 assets[0].registrationNo & assets[0].sro
    for (const aliasSpec of [
      { key: 'registrationNo', clear: 'registrationNumber' },
      { key: 'sro', clear: 'subRegistrarOffice' }
    ]) {
      const m = createStage2GoaWill({ includeDeclaredEntries: true });
      delete m.assets[0][aliasSpec.clear];
      delete m.assets[0].details[aliasSpec.clear];
      delete m.assets[0].details[aliasSpec.key];
      m.assets[0][aliasSpec.key] = 'LEGACY-\u0921';
      expect(findUnsupportedCharacter(m, { normalize: true })).toEqual({
        ok: false,
        code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        field: `assets[0].${aliasSpec.key}`,
        codePoint: 'U+0921'
      });
      await expect(generateGoaSection333PDF(m)).rejects.toMatchObject({
        code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        codePoint: 'U+0921'
      });
    }

    for (const c of containerSelectors) {
      const sample = createStage2GoaWill({ includeDeclaredEntries: true });
      if (c.prep) c.prep(sample);
      const target = c.get(sample);
      for (const key of vocab) {
        // Only inject keys absent on the fixture container (existing leaves are covered by Test 14)
        if (target[key] !== undefined) continue;
        // Skip keys that would overwrite critical non-data properties or break unrelated preflight checks
        if (key === 'authenticatedServerContext' || key === 'clauseBEvidence' || key === 'matrimonialDetermination') continue;
        const mutated = structuredClone(sample);
        c.get(mutated)[key] = `Alias\u0921`;
        checksRun += 1;

        const preflight = findUnsupportedCharacter(mutated, { normalize: true });
        let genThrewWinAnsi = false;
        try {
          await generateGoaSection333PDF(mutated);
        } catch (err) {
          if (err && err.code === 'ERR_PDF_UNSUPPORTED_CHARACTER') {
            genThrewWinAnsi = true;
          }
        }
        if (genThrewWinAnsi && preflight.ok) {
          aliasMissed.push(`${c.label}.${key}`);
        }
      }
    }

    console.log('ALIAS_ORACLE_VOCAB_SIZE=', vocab.length);
    console.log('ALIAS_ORACLE_CHECKS_RUN=', checksRun);
    console.log('ALIAS_ORACLE_MISSED=', JSON.stringify(aliasMissed));
    expect(checksRun).toBeGreaterThan(500);
    expect(aliasMissed).toEqual([]);
  }, 180000);

  it('16. rejects non-WinAnsi characters in Non-Goa trustees and never scans/blocks Goa Wills on hidden trustees', async () => {
    const base = createStage2NonGoaWill();
    const resPrimary = findUnsupportedCharacter({
      ...base,
      trustees: { primaryName: 'प्रिया राव' }
    }, { normalize: false });
    expect(resPrimary.ok).toBe(false);
    expect(resPrimary.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
    expect(resPrimary.field).toBe('trustees.primaryName');

    const resAlt = findUnsupportedCharacter({
      ...base,
      trustees: { primaryName: 'Adv. Priya Rao', alternateName: 'కార్తీక్' }
    }, { normalize: false });
    expect(resAlt.ok).toBe(false);
    expect(resAlt.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
    expect(resAlt.field).toBe('trustees.alternateName');

    // Goa: non-Latin hidden trustee name MUST NOT block validator, client preflight, or Goa PDF generation
    const goaClientDraft = {
      personal: { fullName: "Dr. José Conceição D'Souza", addressState: 'Goa' },
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          desc: 'SBI FD Goa',
          value: 500000,
          details: { bankName: 'State Bank of India', last4: '1234' },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }
      ],
      beneficiaries: [{ id: 'b1', name: 'Kevin Fernandes', relation: 'Son' }],
      trustees: { primaryName: 'प्रिया राव', alternateName: 'కార్తీక్' }
    };
    expect(validateDraftForPdfIssuance(goaClientDraft)).toEqual({ ok: true });

    const goaWill = createStage2GoaWill({ includeDeclaredEntries: true });
    goaWill.personal.addressState = 'Goa';
    goaWill.trustees = { primaryName: 'प्रिया राव', alternateName: 'కార్తీక్' };

    expect(findUnsupportedCharacter(goaWill, { normalize: true, includeTrustees: false }).ok).toBe(true);

    let goaPdfError = null;
    try {
      await generateGoaSection333PDF(goaWill);
    } catch (err) {
      goaPdfError = err;
    }
    expect(goaPdfError?.code).not.toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
  });

  it('17. Goa skips hidden Non-Goa-only fields (personal.addressLine2, personal.executionPlace, top-level executionPlace) while Non-Goa keeps checking them', async () => {
    const baseNonGoa = createStage2NonGoaWill();
    const nonGoaCases = [
      ['personal.addressLine2', { ...baseNonGoa, personal: { ...baseNonGoa.personal, addressLine2: 'Plot 5 ड' } }],
      ['personal.executionPlace', { ...baseNonGoa, personal: { ...baseNonGoa.personal, executionPlace: 'Pune ड' } }],
      ['executionPlace', { ...baseNonGoa, executionPlace: 'Pune ड' }]
    ];
    for (const [expectedField, w] of nonGoaCases) {
      const res = findUnsupportedCharacter(w, { normalize: false });
      expect(res.ok, `Non-Goa must still reject ${expectedField}`).toBe(false);
      expect(res.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(res.field).toBe(expectedField);
    }

    // Goa PDF does not print addressLine2 or executionPlace -> must NOT block Goa validator, preflight, or PDF
    const goaWill = createStage2GoaWill({ includeDeclaredEntries: true });
    goaWill.personal.addressState = 'Goa';
    goaWill.personal.addressLine2 = 'Bairro ప్రియ';
    goaWill.personal.executionPlace = 'पणजी';
    goaWill.executionPlace = 'मडगांव';

    expect(findUnsupportedCharacter(goaWill, { normalize: true, includeTrustees: false })).toEqual({
      ok: true,
      field: null,
      codePoint: null
    });

    const goaClientDraft = {
      personal: {
        fullName: "Dr. José Conceição D'Souza",
        addressState: 'Goa',
        addressLine2: 'Bairro ప్రియ',
        executionPlace: 'पणजी'
      },
      executionPlace: 'मडगांव',
      assets: [
        {
          id: 'ast-1',
          type: 'Bank Account / FD',
          desc: 'SBI FD Goa',
          value: 500000,
          details: { bankName: 'State Bank of India', last4: '1234' },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }
      ],
      beneficiaries: [{ id: 'b1', name: 'Kevin Fernandes', relation: 'Son' }]
    };
    expect(validateDraftForPdfIssuance(goaClientDraft)).toEqual({ ok: true });

    let goaPdfError = null;
    try {
      await generateGoaSection333PDF(goaWill);
    } catch (err) {
      goaPdfError = err;
    }
    expect(goaPdfError?.code).not.toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
  });
});
