import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { STEP_GUARDS } from '../../js/wizard/guards.js';
import { renderAssets } from '../../js/render/assets.js';
import { resetState, updateState } from '../../js/state/store.js';
import {
  ROI_SELF_DECL_QUESTIONS,
  ROI_SELF_DECL_VERSION,
  computeRoiContextFingerprint
} from '../../js/legal/roiSelfDeclaration.js';

const require = createRequire(import.meta.url);
const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
const { createTestAuthContext, createTrustedServerEvidenceFixture } = require('../fixtures/testEvidenceFixtures.js');

function makeMemDb() {
  const store = new Map();
  const getSnap = (path) => ({
    exists: store.has(path),
    id: path.split('/').pop(),
    ref: makeDocRef(path),
    data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined)
  });
  const makeDocRef = (path) => ({
    path,
    id: path.split('/').pop(),
    get: async () => getSnap(path),
    create: async (data) => {
      if (store.has(path)) throw new Error('ALREADY_EXISTS');
      store.set(path, structuredClone(data));
    },
    set: async (data, opts) => {
      if (opts && opts.merge && store.has(path)) {
        store.set(path, { ...structuredClone(store.get(path)), ...structuredClone(data) });
      } else {
        store.set(path, structuredClone(data));
      }
    },
    update: async (data) => {
      const existing = store.has(path) ? structuredClone(store.get(path)) : {};
      store.set(path, { ...existing, ...structuredClone(data) });
    },
    collection: (sub) => ({
      doc: (subId) => makeDocRef(`${path}/${sub}/${subId || 'auto'}`),
      where: () => ({ limit: () => ({ get: async () => ({ empty: true, size: 0, docs: [] }) }), get: async () => ({ empty: true, size: 0, docs: [] }) })
    })
  });
  const makeQuery = (prefix, filters = []) => ({
    where: (f, op, v) => makeQuery(prefix, [...filters, [f, op, v]]),
    orderBy: () => makeQuery(prefix, filters),
    limit: () => makeQuery(prefix, filters),
    get: async () => {
      const docs = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        if (k.slice(prefix.length).includes('/')) continue;
        if (filters.every(([f, op, val]) => op === '==' ? v[f] === val : true)) {
          docs.push({ id: k.split('/').pop(), exists: true, ref: makeDocRef(k), data: () => structuredClone(v) });
        }
      }
      return { empty: docs.length === 0, size: docs.length, docs };
    }
  });
  const db = {
    collection: (col) => ({
      doc: (id) => makeDocRef(`${col}/${id || 'auto'}`),
      where: (f, op, v) => makeQuery(`${col}/`, [[f, op, v]])
    }),
    runTransaction: async (fn) => fn({
      get: (ref) => ref.get(),
      create: (ref, data) => {
        if (store.has(ref.path)) throw new Error('ALREADY_EXISTS');
        store.set(ref.path, structuredClone(data));
      },
      set: (ref, data, opts) => ref.set(data, opts),
      update: (ref, data) => ref.update(data)
    })
  };
  return { db, store };
}

function makeReqRes(body) {
  const req = { method: 'POST', headers: { authorization: 'Bearer test-token' }, body };
  let code = 200;
  let payload = null;
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    status(c) {
      code = c;
      this.statusCode = c;
      return {
        json: (j) => { payload = j; return this; },
        send: () => this,
        end: () => this
      };
    },
    end() { return this; },
    get result() { return { status: code, body: payload }; }
  };
  return { req, res };
}

function makeBaseWill(uid, willId, overrides = {}) {
  const basePersonal = {
    fullName: 'Vikram Rao',
    fatherName: 'Rao Senior',
    motherName: 'Lakshmi Rao',
    dob: '1985-06-15',
    gender: 'Male',
    religion: 'Hindu',
    occupation: 'Engineer',
    maritalStatus: 'MARRIED',
    pob: 'Hyderabad, Telangana',
    addressLine1: '10 MG Road',
    addressCity: 'Hyderabad',
    addressState: 'Telangana',
    addressPincode: '500001',
    pincode: '500001',
    willExecutionDate: '2026-12-20',
    willExecutionPlace: 'Hyderabad, Telangana',
    ...(overrides.personal || {})
  };
  return {
    willId,
    userId: uid,
    personal: basePersonal,
    assets: overrides.assets || [{
      id: 1,
      type: 'Bank Account / FD',
      desc: 'SBI Savings Account ending in 4589',
      value: 500000,
      ownershipPercentage: 100,
      details: { bankName: 'SBI', last4: '4589' },
      allocations: [{ beneficiaryId: 1, percentage: 100 }]
    }],
    beneficiaries: overrides.beneficiaries || [{ id: 1, name: 'Meera Rao', relation: 'Spouse', age: 38 }],
    residuary: overrides.residuary || { allocations: [{ beneficiaryId: 1, percentage: 100 }] },
    executor: { name: 'Arjun Rao', relation: 'Brother' },
    witnesses: [
      { name: 'Witness Alpha', age: 40, address: 'Hyderabad' },
      { name: 'Witness Beta', age: 42, address: 'Hyderabad' }
    ]
  };
}

describe('Blocker #5: Collation scoping (3 states) & Property / Land Step 2 title checks', () => {
  beforeEach(() => {
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    resetState(true);
    document.body.innerHTML = '<div id="assetsContainer"></div>';
  });

  it('evaluate-legal does NOT emit ERR_INCOMPLETE_COLLATION_DECLARATION for GOA_NOT_APPLICABLE', async () => {
    const uid = 'usr-b5-roi';
    const willId = `will-${uid}`;
    const { db } = makeMemDb();
    const answers = Object.fromEntries(ROI_SELF_DECL_QUESTIONS.map((q) => [q.id, 'NO']));
    const willData = makeBaseWill(uid, willId);
    willData.personal.roiSelfDeclaration = {
      version: ROI_SELF_DECL_VERSION,
      textVersion: ROI_SELF_DECL_VERSION,
      language: 'en',
      answers,
      acknowledged: true,
      contextFingerprint: computeRoiContextFingerprint(willData.personal, willData)
    };
    const handler = createEvaluateLegalHandler({
      db,
      verifyAuth: async () => ({ uid, email: 'roi@example.com' })
    });
    const { req, res } = makeReqRes({ willId, willData, saveBeforeEvaluate: true });
    await handler(req, res, { db, env: { SMARTWILL_ROI_SELF_DECL_ENABLED: 'true', NODE_ENV: 'test' } });
    expect(res.result.status).toBe(200);
    expect(res.result.body.jurisdiction.status).toBe('GOA_NOT_APPLICABLE');
    const codes = (res.result.body.audit?.blockers || []).map((b) => b && b.code);
    expect(codes).not.toContain('ERR_INCOMPLETE_COLLATION_DECLARATION');
  });

  it('evaluate-legal STILL emits ERR_INCOMPLETE_COLLATION_DECLARATION for GOA_STATUS_UNDETERMINED', async () => {
    const uid = 'usr-b5-undet';
    const willId = `will-${uid}`;
    const { db } = makeMemDb();
    const willData = makeBaseWill(uid, willId);
    const handler = createEvaluateLegalHandler({
      db,
      verifyAuth: async () => ({ uid, email: 'undet@example.com' })
    });
    const { req, res } = makeReqRes({ willId, willData, saveBeforeEvaluate: true });
    await handler(req, res, { db, env: { SMARTWILL_ROI_SELF_DECL_ENABLED: 'false', NODE_ENV: 'test' } });
    expect(res.result.status).toBe(200);
    expect(res.result.body.jurisdiction.status).toBe('GOA_STATUS_UNDETERMINED');
    const codes = (res.result.body.audit?.blockers || []).map((b) => b && b.code);
    expect(codes).toContain('ERR_INCOMPLETE_COLLATION_DECLARATION');
  });

  it('evaluate-legal STILL emits ERR_INCOMPLETE_COLLATION_DECLARATION for GOA_APPLICABLE', async () => {
    const { setCryptographicTicketVerifier, setCryptographicContextVerifier } = await import('../../js/legal/evidenceValidator.js');
    const { verifyTicketSignature, verifyCryptographicContextToken } = require('../../functions/evidenceVerificationEngine.cjs');
    setCryptographicTicketVerifier(verifyTicketSignature);
    setCryptographicContextVerifier(verifyCryptographicContextToken);

    const uid = 'usr-b5-goa';
    const willId = `will-${uid}`;
    const { db } = makeMemDb();
    const ctx = createTestAuthContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' });
    const ev = createTrustedServerEvidenceFixture({
      userId: uid,
      willId,
      documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
      documentRef: 'ASSENTO-1964/1',
      issuingAuthority: 'Civil Registrar Office of Salcete',
      issueDate: '1964-05-15',
      registrationDate: '1964-05-15',
      verifiedParties: 'Parents Rao Senior & Lakshmi Rao',
      claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-B5-GOA',
        evidenceId: 'ev-b5-goa',
        statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
      }
    });
    const willData = makeBaseWill(uid, willId, {
      personal: {
        pob: 'Margao, Goa',
        addressCity: 'Margao',
        addressState: 'Goa',
        addressPincode: '403601',
        pincode: '403601',
        parentsPortugueseRegime: true,
        clauseBEvidence: ev,
        fatherPob: 'Margao, Goa',
        motherPob: 'Margao, Goa',
        authenticatedServerContext: ctx
      }
    });
    const handler = createEvaluateLegalHandler({
      db,
      verifyAuth: async () => ({ uid, email: 'goa@example.com' })
    });
    // Persist the server-verified Goa evidence record on the authoritative Will doc
    const { req, res } = makeReqRes({
      willId,
      willData: { ...willData, authenticatedServerContext: ctx },
      saveBeforeEvaluate: true
    });
    // Seed key & evidence docs in memDb so distributed verifier finds active signing key & attestation
    const memStore = db;
    void memStore;
    await db.collection('wills').doc(willId).set({
      ...willData,
      personal: { ...willData.personal, clauseBEvidence: ev }
    });
    await handler(req, res, { db, env: { NODE_ENV: 'test' } });
    expect(res.result.status).toBe(200);
    if (res.result.body.jurisdiction.status !== 'GOA_APPLICABLE') {
      console.log('GOA_BLOCKERS:', res.result.body.jurisdiction.blockers);
    }
    expect(res.result.body.jurisdiction.status).toBe('GOA_APPLICABLE');
    const codes = (res.result.body.audit?.blockers || []).map((b) => b && b.code);
    expect(codes).toContain('ERR_INCOMPLETE_COLLATION_DECLARATION');
  });

  it('Step 2 UI marks all 5 Property / Land title fields required (*) with NO default titleDocType', () => {
    updateState({
      assets: [{
        id: 1,
        type: 'Property / Land',
        details: { propType: 'Plot / Open Land', unitNo: 'Plot 1', locality: 'Jubilee Hills', city: 'Hyderabad' },
        value: 2000000
      }]
    }, false);
    renderAssets();
    const html = document.getElementById('assetsContainer').innerHTML;
    expect(html).toContain('Survey / Khasra / CTS / Khata No. *');
    expect(html).toContain('Primary Title Document Type *');
    expect(html).toContain('Registration / Document Number *');
    expect(html).toContain('Sub-Registrar Office *');
    expect(html).toContain('Registration Date *');
    const select = document.querySelector('select[data-field="titleDocType"]');
    expect(select?.value).toBe('');
  });

  it('STEP_GUARDS.ASSETS rejects incomplete Property / Land title particulars for non-Goa users', () => {
    const baseState = {
      personal: { addressState: 'Telangana', addressCity: 'Hyderabad', pob: 'Hyderabad' },
      assets: [{
        id: 1,
        type: 'Property / Land',
        value: 2000000,
        details: { propType: 'Plot / Open Land', unitNo: 'Plot 1', locality: 'Jubilee Hills', city: 'Hyderabad' }
      }]
    };
    const failRes = STEP_GUARDS.ASSETS(baseState);
    expect(failRes.ok).toBe(false);
    expect(failRes.code).toBe('ERR_INCOMPLETE_TITLE_PARTICULARS');

    const passState = {
      ...baseState,
      assets: [{
        ...baseState.assets[0],
        details: {
          ...baseState.assets[0].details,
          surveyNo: '42/A',
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'DOC-123/2020',
          subRegistrarOffice: 'Banjara Hills SRO',
          registrationDate: '2020-05-10'
        }
      }]
    };
    expect(STEP_GUARDS.ASSETS(passState).ok).toBe(true);
  });
});
