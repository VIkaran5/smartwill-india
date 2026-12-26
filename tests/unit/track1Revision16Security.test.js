import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const persistence = require('../../functions/track1Persistence.internal.cjs');
const engine = require('../../functions/evidenceVerificationEngine.cjs');
const displayDate = require('../../js/utils/displayDateFormatter.internal.js');

const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
const { createValidateTicketHandler } = require('../../api/validate-ticket.js');
const { createRegisterUploadHandler } = require('../../api/register-upload.js');
const { createAttestEvidenceHandler } = require('../../api/attest-evidence.js');

function createInMemoryFirestore(seed = {}) {
  const store = {};
  for (const [colName, docs] of Object.entries(seed)) {
    store[colName] = new Map();
    for (const [id, data] of Object.entries(docs || {})) {
      store[colName].set(id, structuredClone(data));
    }
  }
  const ensureCol = (name) => {
    if (!store[name]) store[name] = new Map();
    return store[name];
  };

  const makeDocRef = (colPath, docId) => {
    const colMap = ensureCol(colPath);
    return {
      id: docId,
      path: `${colPath}/${docId}`,
      get: async () => {
        if (!colMap.has(docId)) return { exists: false, id: docId, data: () => undefined };
        const val = structuredClone(colMap.get(docId));
        return { exists: true, id: docId, data: () => val };
      },
      create: async (data) => {
        if (colMap.has(docId)) {
          const err = new Error(`6 ALREADY_EXISTS: Document ${colPath}/${docId} already exists.`);
          err.code = 6;
          throw err;
        }
        colMap.set(docId, structuredClone(data));
      },
      set: async (data, opts) => {
        if (opts && opts.merge && colMap.has(docId)) {
          colMap.set(docId, { ...colMap.get(docId), ...structuredClone(data) });
        } else {
          colMap.set(docId, structuredClone(data));
        }
      },
      update: async (patch) => {
        if (!colMap.has(docId)) {
          const err = new Error(`5 NOT_FOUND: Document ${colPath}/${docId} not found.`);
          err.code = 5;
          throw err;
        }
        colMap.set(docId, { ...colMap.get(docId), ...structuredClone(patch) });
      },
      collection: (sub) => makeCollection(`${colPath}/${docId}/${sub}`)
    };
  };

  const makeCollection = (colPath) => ({
    doc: (id) => makeDocRef(colPath, id)
  });

  return {
    _store: store,
    collection: (name) => makeCollection(name),
    runTransaction: async (cb) => {
      const staged = [];
      const tx = {
        get: async (ref) => ref.get(),
        create: (ref, data) => staged.push(() => ref.create(data)),
        set: (ref, data, opts) => staged.push(() => ref.set(data, opts)),
        update: (ref, patch) => staged.push(() => ref.update(patch))
      };
      const result = await cb(tx);
      for (const fn of staged) await fn();
      return result;
    }
  };
}

function createMockRes() {
  let statusCode = 200;
  let body = null;
  const headers = {};
  return {
    setHeader: (k, v) => { headers[String(k).toLowerCase()] = v; },
    getHeader: (k) => headers[String(k).toLowerCase()],
    status: (code) => {
      statusCode = code;
      return {
        json: (obj) => { body = obj; return { statusCode, body }; },
        send: (buf) => { body = buf; return { statusCode, body }; },
        end: () => ({ statusCode, body })
      };
    },
    getStatus: () => statusCode,
    getBody: () => body
  };
}

function createValidCompleteWillData(uid = 'usr-owner-t1', willId = null) {
  return {
    ...(willId ? { willId } : {}),
    userId: uid,
    personal: {
      fullName: 'Vikram Fernandes',
      religion: 'Catholic',
      age: 48,
      dateOfBirth: '1978-03-14',
      state: 'Goa',
      city: 'Panaji',
      domicile: 'Goa',
      origin: 'Goa',
      placeOfBirth: 'Panaji, Goa',
      isBornGoa: true,
      pre1961PortugueseRegime: true,
      motherName: 'Maria Fernandes',
      fatherName: 'Manuel Fernandes',
      occupation: 'Architect',
      maritalStatus: 'SINGLE'
    },
    matrimonial: {
      regimeType: 'UNKNOWN',
      isMarried: false,
      isCustomAntenuptial: false
    },
    familyStructure: {
      maritalStatus: 'SINGLE',
      children: []
    },
    assetInventoryDeclaration: {
      hasAncestralProperty: false,
      hasSelfAcquiredProperty: true
    },
    assets: [
      {
        id: 'ast-1',
        type: 'Bank Account / FD',
        ownershipPercentage: 100,
        details: { bankName: 'State Bank of India', last4: '4455' },
        bankName: 'State Bank of India',
        accountNumber: '1122334455',
        accountType: 'SAVINGS',
        ownershipType: 'SOLE_OWNERSHIP',
        propertyNature: 'MOIETY',
        value: 1000000,
        allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
      }
    ],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    beneficiaries: [
      { id: 'ben-1', name: 'Maria Fernandes', relationship: 'OTHER', share: 100 }
    ],
    residuary: {
      beneficiaries: [{ id: 'ben-1', name: 'Maria Fernandes', share: 100 }],
      allocations: [{ beneficiaryId: 'ben-1', percentage: 100 }]
    },
    executor: { fullName: 'Advocate Silva', name: 'Advocate Silva', address: 'Panaji, Goa' },
    witnesses: [
      { fullName: 'Witness One', address: 'Panaji, Goa' },
      { fullName: 'Witness Two', address: 'Margao, Goa' }
    ]
  };
}

describe('SmartWill India — Track 1 Revision 16 Security & Architecture Verification', () => {
  const savedEnv = {};
  const ENV_KEYS = [
    'NODE_ENV',
    'VERCEL_ENV',
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
    'FUNCTION_TARGET',
    'FUNCTION_NAME',
    'K_SERVICE',
    'SMARTWILL_EVIDENCE_SIGNING_KEY',
    'SMARTWILL_EVIDENCE_SIGNING_KEYS'
  ];

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
    }
    process.env.NODE_ENV = 'test';
    delete process.env.VERCEL_ENV;
    delete process.env.FIRESTORE_EMULATOR_HOST;
    delete process.env.FIREBASE_STORAGE_EMULATOR_HOST;
    delete process.env.FUNCTION_TARGET;
    delete process.env.FUNCTION_NAME;
    delete process.env.K_SERVICE;
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = 'track1-rev16-unit-test-signing-key-0123456789abcdef0123456789abcdef';
    delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  // =========================================================================
  // F1: Display Formatter Isolation, Strict DTO Contract & Canonical AST Hash
  // =========================================================================
  describe('F1 — Display Date Formatter & Immutable Persisted Dates', () => {
    it('exports ONLY formatUiDate and formatPdfDate and returns primitive strings only', () => {
      expect(Object.keys(displayDate).sort()).toEqual(['formatPdfDate', 'formatUiDate']);
      const dto = {
        __immutableType: 'Date',
        iso: '2026-04-01T10:20:30.456Z',
        epochMs: Date.parse('2026-04-01T10:20:30.456Z')
      };
      const ui = displayDate.formatUiDate(dto);
      const pdf = displayDate.formatPdfDate(dto);
      expect(typeof ui).toBe('string');
      expect(typeof pdf).toBe('string');
      expect(ui.length).toBeGreaterThan(0);
      expect(pdf).toContain('2026');
    });

    it('rejects spoofed, accessor, extra-key, proto-null, symbol, mismatched & polluted display DTOs', () => {
      const validIso = '2026-04-01T10:20:30.456Z';
      const validMs = Date.parse(validIso);

      // Extra key
      expect(() => displayDate.formatUiDate({ __immutableType: 'Date', iso: validIso, epochMs: validMs, extra: 1 })).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
      // Null-prototype forge attempt (not Object.prototype)
      const nullProto = Object.assign(Object.create(null), { __immutableType: 'Date', iso: validIso, epochMs: validMs });
      expect(() => displayDate.formatUiDate(nullProto)).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
      // Getter trap
      const withGetter = { __immutableType: 'Date', iso: validIso };
      Object.defineProperty(withGetter, 'epochMs', { enumerable: true, get: () => validMs });
      expect(() => displayDate.formatPdfDate(withGetter)).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
      // Symbol property
      const withSym = { __immutableType: 'Date', iso: validIso, epochMs: validMs, [Symbol('trap')]: true };
      expect(() => displayDate.formatUiDate(withSym)).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
      // ISO/epochMs mismatch
      expect(() => displayDate.formatUiDate({ __immutableType: 'Date', iso: validIso, epochMs: validMs + 1 })).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
      // Non-UTC Z format
      expect(() => displayDate.formatUiDate({ __immutableType: 'Date', iso: '2026-04-01T10:20:30+05:30', epochMs: validMs })).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
      // Prototype-polluted JSON ("__proto__")
      const polluted = JSON.parse(`{"__immutableType":"Date","iso":"${validIso}","epochMs":${validMs},"__proto__":{"polluted":true}}`);
      expect(() => displayDate.formatUiDate(polluted)).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
      // Raw native Date rejected directly
      expect(() => displayDate.formatUiDate(new Date(validMs))).toThrow(/ERR_INVALID_DISPLAY_DATE_DTO/);
    });

    it('canonical AST hashing preserves 0/-0, distinguishes {} vs missing doc, and exposes zero .toDate() on persistedData', async () => {
      const zeroDocDb = createInMemoryFirestore({
        wills: {
          'will-zero': {
            userId: 'usr-z',
            shareRatio: 0,
            nestedAt: new Date('2026-05-01T00:00:00.000Z')
          },
          'will-empty': {
            userId: 'usr-z'
          }
        }
      });
      const env = persistence.registerIsolatedTestEnv({ db: zeroDocDb });

      const zeroRes = await persistence.readEvaluateLegalPhaseASource({
        authenticatedUid: 'usr-z',
        willId: 'will-zero',
        _isolatedEnv: env
      });
      expect(zeroRes.willSource.exists).toBe(true);
      expect(zeroRes.willSource.persistedData.shareRatio).toBe(0);
      expect(zeroRes.willSource.persistedData.nestedAt.__immutableType).toBe('Date');
      expect(typeof zeroRes.willSource.persistedData.nestedAt.toDate).toBe('undefined');
      expect(() => { zeroRes.willSource.persistedData.shareRatio = 99; }).toThrow();

      // Missing doc vs existing doc distinct hash
      const missingRes = await persistence.readEvaluateLegalPhaseASource({
        authenticatedUid: 'usr-z',
        willId: 'will-nonexistent',
        _isolatedEnv: env
      });
      expect(missingRes.willSource.exists).toBe(false);
      expect(missingRes.willSource.canonicalStateHash).not.toBe(zeroRes.willSource.canonicalStateHash);
    });

    it('verifies no legal engine module imports displayDateFormatter or calls toFreshDate', () => {
      const legalDir = path.resolve(process.cwd(), 'js', 'legal');
      const files = fs.readdirSync(legalDir).filter((f) => f.endsWith('.js'));
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) {
        const txt = fs.readFileSync(path.join(legalDir, f), 'utf8');
        expect(txt).not.toContain('displayDateFormatter');
        expect(txt).not.toContain('toFreshDate');
      }
    });
  });

  // =========================================================================
  // F2: Legacy v3 Separation & LEGAL_EVALUATION_DISPLAY v1 Dormant/Deferred
  // =========================================================================
  describe('F2 — Display Token Dormant & Legacy v3 Input Separation', () => {
    it('rejects LEGAL_EVALUATION_DISPLAY issuance and verification in engine', async () => {
      const db = createInMemoryFirestore({ wills: { 'will-f2': { userId: 'usr-f2' } } });
      await expect(engine.issueAuthenticatedServerContext({
        auth: { uid: 'usr-f2' },
        willId: 'will-f2',
        db,
        purpose: 'LEGAL_EVALUATION_DISPLAY'
      })).rejects.toThrow(/ERR_DISPLAY_TOKEN_DORMANT_OR_UNSUPPORTED/);

      expect(() => engine.verifyCryptographicContextToken({
        claims: { purpose: 'LEGAL_EVALUATION_DISPLAY', version: 1, userId: 'usr-f2', willId: 'will-f2', issuedAt: Date.now(), expiresAt: Date.now() + 10000 },
        signature: '0'.repeat(64)
      }, 'LEGAL_EVALUATION_DISPLAY')).toThrow(/ERR_DISPLAY_TOKEN_DORMANT_OR_UNSUPPORTED/);
    });

    it('rejects LEGACY v3 token and DORMANT display token as input to evaluate-legal and Flow B routes', async () => {
      const db = createInMemoryFirestore({
        wills: { 'will-f2': createValidCompleteWillData('usr-f2', 'will-f2') }
      });

      const evalHandler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'usr-f2' }) });
      const v3Token = await engine.issueLegalEvaluationToken({
        auth: { uid: 'usr-f2' },
        willId: 'will-f2',
        db,
        snapshotHash: 'a'.repeat(64),
        jurisdictionStatus: 'GOA_APPLICABLE'
      });

      const resV3 = createMockRes();
      await evalHandler({
        method: 'POST',
        headers: {},
        body: { willId: 'will-f2', legalEvaluationContext: v3Token }
      }, resV3);
      expect(resV3.getStatus()).toBe(403);
      expect(resV3.getBody().blockerCode).toBe('ERR_LEGACY_INTERNAL_CONTEXT_FORBIDDEN');

      const dormantToken = {
        claims: { version: 1, purpose: 'LEGAL_EVALUATION_DISPLAY', userId: 'usr-f2', willId: 'will-f2', issuedAt: Date.now(), expiresAt: Date.now() + 10000 },
        signature: 'a'.repeat(64)
      };

      const resDisp = createMockRes();
      await evalHandler({
        method: 'POST',
        headers: {},
        body: { willId: 'will-f2', legalEvaluationContext: dormantToken }
      }, resDisp);
      expect(resDisp.getStatus()).toBe(403);
      expect(resDisp.getBody().blockerCode).toBe('ERR_DISPLAY_TOKEN_DORMANT_OR_UNSUPPORTED');

      const vtHandler = createValidateTicketHandler({ db, verifyAuth: async () => ({ uid: 'usr-f2' }) });
      const resVt = createMockRes();
      await vtHandler({
        method: 'POST',
        headers: {},
        body: { verificationTicketId: 'TICKET-TEST-1', legalEvaluationContext: dormantToken }
      }, resVt);
      expect(resVt.getStatus()).toBe(403);
      expect(resVt.getBody().blockerCode).toBe('ERR_DISPLAY_TOKEN_DORMANT_OR_UNSUPPORTED');
    });

    it('evaluate-legal response never contains displayToken or LEGAL_EVALUATION_DISPLAY', async () => {
      const db = createInMemoryFirestore({
        wills: { 'will-f2-clean': createValidCompleteWillData('usr-f2', 'will-f2-clean') }
      });
      const evalHandler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'usr-f2' }) });
      const res = createMockRes();
      await evalHandler({
        method: 'POST',
        headers: {},
        body: { willId: 'will-f2-clean' }
      }, res);
      expect(res.getStatus()).toBe(200);
      const serialized = JSON.stringify(res.getBody());
      expect(serialized).not.toContain('LEGAL_EVALUATION_DISPLAY');
      expect(res.getBody().displayToken).toBeUndefined();
      expect(res.getBody().legalEvaluationDisplayToken).toBeUndefined();
    });
  });

  // =========================================================================
  // F3 & F4: Flow A Dormant Guard, Runtime Tiers & Private Tx Boundary
  // =========================================================================
  describe('F3 & F4 — Flow A Dormant Guard, Runtime Policy & Private Persistence Boundary', () => {
    it('does not export raw transaction runner, txCap mint/retire, or display verifier', () => {
      const exported = Object.keys(persistence);
      expect(exported).not.toContain('runTrustedFirestoreTransaction');
      expect(exported).not.toContain('mintTxCap');
      expect(exported).not.toContain('retireTxCap');
      expect(exported).not.toContain('trustedTxGet');
      expect(exported).not.toContain('trustedTxCreate');
      expect(exported).not.toContain('trustedTxSet');
      expect(exported).not.toContain('trustedTxUpdate');
      expect(exported).not.toContain('getTrustedAdminFirestore');
      expect(exported).not.toContain('verifyLegalEvaluationDisplayAssertion');
    });

    it('rejects forbidden capability/SDK keys and function inputs on domain operations', async () => {
      await expect(persistence.commitInitWillShell({
        authenticatedUid: 'usr-1',
        willId: 'will-usr-1',
        workFn: async () => {}
      })).rejects.toThrow(/ERR_FORBIDDEN_CAPABILITY_ARGUMENT|ERR_FORBIDDEN_CALLBACK_INPUT/);

      await expect(persistence.commitInitWillShell({
        authenticatedUid: 'usr-1',
        willId: 'will-usr-1',
        txCap: {}
      })).rejects.toThrow(/ERR_FORBIDDEN_CAPABILITY_ARGUMENT/);

      await expect(persistence.commitInitWillShell({
        authenticatedUid: 'usr-1',
        willId: 'will-usr-1',
        db: {}
      })).rejects.toThrow(/ERR_FORBIDDEN_CAPABILITY_ARGUMENT/);
    });

    it('forces Flow A dormant in PRODUCTION, PREVIEW, and LOCAL_EMULATOR', async () => {
      const db = createInMemoryFirestore({ wills: { 'will-f3': { userId: 'usr-f3' } } });
      for (const tierSetup of [
        () => { process.env.VERCEL_ENV = 'production'; },
        () => { delete process.env.VERCEL_ENV; process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'; },
        () => { delete process.env.FIRESTORE_EMULATOR_HOST; process.env.VERCEL_ENV = 'preview'; }
      ]) {
        tierSetup();
        await expect(engine.issueAuthenticatedServerContext({
          auth: { uid: 'usr-f3' },
          willId: 'will-f3',
          db,
          purpose: 'EVIDENCE_VERIFICATION'
        })).rejects.toThrow(/ERR_FLOW_A_DORMANT_IN_PRODUCTION/);

        await expect(engine.registerAndVerifyEvidence({
          authenticatedServerContext: { claims: { version: 1 }, signature: 'a'.repeat(64) },
          documentStorageId: 'users/usr-f3/wills/will-f3/evidence/doc.pdf',
          documentBytes: Buffer.from('x'),
          db
        })).rejects.toThrow(/ERR_FLOW_A_DORMANT_IN_PRODUCTION/);
      }
    });

    it('blocks injected testDeps in PRODUCTION and PREVIEW on Flow B endpoints', async () => {
      process.env.VERCEL_ENV = 'production';
      const db = createInMemoryFirestore({});
      const vtHandler = createValidateTicketHandler({ verifyAuth: async () => ({ uid: 'usr-prod' }) });
      const res = createMockRes();
      await vtHandler({
        method: 'POST',
        headers: {},
        body: { verificationTicketId: 'TICKET-PROD-1' }
      }, res, { db });
      expect(res.getStatus()).toBe(403);
      expect(res.getBody().blockerCode).toBe('ERR_TEST_DOUBLE_FORBIDDEN');
    });

    it('enforces VERCEL_ENV precedence over NODE_ENV', () => {
      process.env.NODE_ENV = 'test';
      process.env.VERCEL_ENV = 'production';
      const p1 = persistence.resolveRuntimeDeploymentPolicy();
      expect(p1.tier).toBe('PRODUCTION');
      expect(p1.allowTestDouble).toBe(false);
      expect(p1.requireKeyRing).toBe(true);
      expect(p1.projectId).toBe('smartwill-india');
    });
  });

  // =========================================================================
  // CF-01, CF-02, CF-06, CF-07, CF-08, CF-09, CF-10, CF-12 Contracts
  // =========================================================================
  describe('CF-01 to CF-15 Authoritative Security Contracts', () => {
    it('CF-01: INIT_WILL_SHELL creates EVIDENCE_INTAKE_ONLY shell, rejects empty shell on evaluate-legal (409), and promotes complete data', async () => {
      const uid = 'usr-cf01';
      const willId = `will-${uid}`;
      const db = createInMemoryFirestore({});

      // Wrong shell ID blocked
      const wrongEnv = persistence.registerIsolatedTestEnv({ db });
      await expect(persistence.commitInitWillShell({
        authenticatedUid: uid,
        willId: 'will-someone-else',
        _isolatedEnv: wrongEnv
      })).rejects.toThrow(/ERR_FORBIDDEN_WILL_ACCESS/);

      // Init intake shell via /api/register-upload
      const regHandler = createRegisterUploadHandler({ db, verifyAuth: async () => ({ uid }) });
      const resInit = createMockRes();
      await regHandler({
        method: 'POST',
        headers: {},
        body: { action: 'INIT_WILL_SHELL', willId }
      }, resInit);
      expect(resInit.getStatus()).toBe(200);
      expect(resInit.getBody().status).toBe('CREATED_INTAKE_SHELL');
      expect(db._store.wills.get(willId).lifecycleState).toBe('EVIDENCE_INTAKE_ONLY');

      // Evaluating empty intake shell without willData must fail closed 409 ERR_WILL_DRAFT_NOT_INITIALIZED
      const evalHandler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid }) });
      const resEmptyEval = createMockRes();
      await evalHandler({
        method: 'POST',
        headers: {},
        body: { willId }
      }, resEmptyEval);
      expect(resEmptyEval.getStatus()).toBe(409);
      expect(resEmptyEval.getBody().blockerCode).toBe('ERR_WILL_DRAFT_NOT_INITIALIZED');

      // Submitting complete willData with saveBeforeEvaluate=true promotes shell
      const resPromote = createMockRes();
      await evalHandler({
        method: 'POST',
        headers: {},
        body: { willId, saveBeforeEvaluate: true, willData: createValidCompleteWillData(uid, willId) }
      }, resPromote);
      expect(resPromote.getStatus()).toBe(200);
      expect(db._store.wills.get(willId).isLegalDraftInitialized).toBe(true);
      expect(db._store.wills.get(willId).lifecycleState).toBe('WILL_DRAFT_ACTIVE');
    });

    it('CF-02: Phase B rejects concurrent modification between Phase A read and Phase B commit (409 ERR_CONCURRENT_WILL_MODIFICATION)', async () => {
      const uid = 'usr-cf02';
      const willId = 'will-cf02';
      const db = createInMemoryFirestore({
        wills: { [willId]: createValidCompleteWillData(uid, willId) }
      });
      const env = persistence.registerIsolatedTestEnv({ db });
      const phaseA = await persistence.readEvaluateLegalPhaseASource({
        authenticatedUid: uid,
        willId,
        _isolatedEnv: env
      });

      // Simulate concurrent mutation after Phase A read
      const current = db._store.wills.get(willId);
      current.personal.fullName = 'Mutated Name';
      db._store.wills.set(willId, current);

      await expect(persistence.commitEvaluateLegalPhaseB({
        authenticatedUid: uid,
        willId,
        expectedSourceHash: phaseA.willSource.canonicalStateHash,
        evaluationId: 'eval_cf02_1',
        evaluationRecord: { evaluationId: 'eval_cf02_1' },
        snapshotHash: 'b'.repeat(64),
        jurisdictionStatus: 'GOA_APPLICABLE',
        _isolatedEnv: persistence.registerIsolatedTestEnv({ db })
      })).rejects.toThrow(/ERR_CONCURRENT_WILL_MODIFICATION/);
    });

    it('CF-06: LEGACY_STAGING_KEY_ID_ALIASES is frozen empty null-proto, ring rejects reserved names, and compares min(env, fs) retiredAt', async () => {
      expect(Object.getPrototypeOf(persistence.LEGACY_STAGING_KEY_ID_ALIASES)).toBeNull();
      expect(Object.isFrozen(persistence.LEGACY_STAGING_KEY_ID_ALIASES)).toBe(true);
      expect(Object.keys(persistence.LEGACY_STAGING_KEY_ID_ALIASES)).toEqual([]);

      const retiredAtEnv = '2026-04-01T12:00:00.000Z';
      const retiredAtFsEarlier = '2026-04-01T11:00:00.000Z';
      const v1Secret = 'old-v1-retired-secret-0123456789abcdef0123456789abcdef';
      const v2Secret = 'active-v2-minting-secret-0123456789abcdef0123456789abcde';

      process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
        v1: { secret: v1Secret, status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredAtEnv },
        v2: { secret: v2Secret, status: 'ACTIVE_SIGN_AND_VERIFY' }
      });

      const { canonicalizeTicketPayload } = engine;
      const signTicket = (ticket) => {
        const payload = canonicalizeTicketPayload(ticket, 2);
        return crypto.createHmac('sha256', v1Secret).update(payload).digest('hex');
      };

      const makeTicket = (ticketId, issuedIso) => {
        const t = {
          verificationTicketId: ticketId,
          userId: 'usr-k',
          willId: 'will-k',
          documentStorageId: 'users/usr-k/wills/will-k/evidence/deed.pdf',
          storageGeneration: '1',
          serverComputedHash: 'c'.repeat(64),
          verificationStatus: 'VERIFIED',
          verifiedAt: issuedIso,
          expiresAt: Date.now() + 86_400_000,
          schemaVersion: 2,
          keyVersion: 'v1'
        };
        t.serverSignature = signTicket(t);
        return t;
      };

      // Ticket verified BETWEEN fsEarlier (11:00Z) and env (12:00Z) MUST BE REJECTED by min(env, fs) = 11:00Z!
      const ticketBetween = makeTicket('TICKET-CF06-BETWEEN', '2026-04-01T11:30:00.000Z');
      // Ticket verified at exact min(env, fs) = 11:00:00.000Z MUST BE ACCEPTED!
      const ticketAtBoundary = makeTicket('TICKET-CF06-BOUNDARY', retiredAtFsEarlier);

      const db = createInMemoryFirestore({
        evidenceSigningKeys: {
          v1: { keyVersion: 'v1', status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredAtFsEarlier },
          v2: { keyVersion: 'v2', status: 'ACTIVE_SIGN_AND_VERIFY' }
        },
        evidenceTickets: {
          [ticketBetween.verificationTicketId]: ticketBetween,
          [ticketAtBoundary.verificationTicketId]: ticketAtBoundary
        }
      });

      const vtHandler = createValidateTicketHandler({ db, verifyAuth: async () => ({ uid: 'usr-k' }) });

      const resBetween = createMockRes();
      await vtHandler({ method: 'POST', headers: {}, body: { verificationTicketId: ticketBetween.verificationTicketId } }, resBetween);
      expect(resBetween.getStatus()).toBe(403);
      expect(resBetween.getBody().blockerCode).toBe('ERR_KEY_RETIRED_BEFORE_ISSUANCE');

      const resBoundary = createMockRes();
      await vtHandler({ method: 'POST', headers: {}, body: { verificationTicketId: ticketAtBoundary.verificationTicketId } }, resBoundary);
      expect(resBoundary.getStatus()).toBe(200);
      expect(resBoundary.getBody().isValid).toBe(true);

      // Reserved key alias rejection ('default')
      process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
        default: { secret: v2Secret, status: 'ACTIVE_SIGN_AND_VERIFY' }
      });
      const resReserved = createMockRes();
      await vtHandler({ method: 'POST', headers: {}, body: { verificationTicketId: ticketAtBoundary.verificationTicketId } }, resReserved);
      expect(resReserved.getStatus()).toBe(500);
      expect(resReserved.getBody().blockerCode).toBe('ERR_SIGNING_KEY_RING_INVALID');
    });

    it('CF-07 & CF-08: 3-way dispatcher separation, reassignment lockout & 3.5 MB review download ceiling', async () => {
      const ownerUid = 'usr-owner-cf07';
      const dispatcherUid = 'disp-cf07';
      const rev1Uid = 'rev-cf07-one';
      const rev2Uid = 'rev-cf07-two';
      const willId = 'will-cf07';
      const evidenceId = 'ev-cf07';
      const bytes = Buffer.from('Statutory Evidence Deed PDF');
      const serverHash = crypto.createHash('sha256').update(bytes).digest('hex');

      const db = createInMemoryFirestore({
        authorizedDispatchers: {
          [dispatcherUid]: { status: 'ACTIVE' },
          [ownerUid]: { status: 'ACTIVE' }
        },
        authorizedReviewers: {
          [rev1Uid]: { status: 'ACTIVE', enrollmentNumber: 'GOA/111/2010', verifiedBy: 'Adv One' },
          [rev2Uid]: { status: 'ACTIVE', enrollmentNumber: 'GOA/222/2012', verifiedBy: 'Adv Two' }
        },
        wills: {
          [willId]: { userId: ownerUid }
        },
        [`wills/${willId}/evidence`]: {
          [evidenceId]: {
              userId: ownerUid,
              willId,
              storageBucket: 'smartwill-india-dev.appspot.com',
              storagePath: `users/${ownerUid}/wills/${willId}/evidence/deed.pdf`,
              storageGeneration: '777',
              serverComputedHash: serverHash,
              verifiedByServer: true,
              malwareScanStatus: 'CLEAN',
              scanRecord: {
                scanResult: 'CLEAN',
                scannerUid: 'sc-cf07',
                scannedAt: new Date().toISOString(),
                storageBucket: 'smartwill-india-dev.appspot.com',
                storagePath: `users/${ownerUid}/wills/${willId}/evidence/deed.pdf`,
                storageGeneration: '777',
                verifiedHash: serverHash
              }
            }
          }
      });

      const mockBucket = {
        name: 'smartwill-india-dev.appspot.com',
        file: () => ({
          exists: async () => [true],
          getMetadata: async () => [{ generation: '777', size: bytes.length, contentType: 'application/pdf', metadata: { userId: ownerUid, willId } }],
          download: async () => [bytes]
        })
      };

      // Owner cannot self-dispatch (3-way separation)
      const dispOwnerHandler = createAttestEvidenceHandler({ db, verifyAuth: async () => ({ uid: ownerUid }) });
      const resSelfDisp = createMockRes();
      await dispOwnerHandler({
        method: 'POST', headers: {},
        body: { action: 'ASSIGN_REVIEWER', willId, evidenceId, reviewerUid: rev1Uid }
      }, resSelfDisp);
      expect(resSelfDisp.getStatus()).toBe(403);

      // Legitimate dispatcher assigns rev1
      const dispHandler = createAttestEvidenceHandler({ db, verifyAuth: async () => ({ uid: dispatcherUid }) });
      const resAssign = createMockRes();
      await dispHandler({
        method: 'POST', headers: {},
        body: { action: 'ASSIGN_REVIEWER', willId, evidenceId, reviewerUid: rev1Uid }
      }, resAssign);
      expect(resAssign.getStatus()).toBe(200);

      // rev1 downloads successfully with security headers
      const rev1Handler = createAttestEvidenceHandler({ db, verifyAuth: async () => ({ uid: rev1Uid }) });
      const resDl1 = createMockRes();
      await rev1Handler({
        method: 'POST', headers: {},
        body: { action: 'GET_REVIEW_DOWNLOAD', willId, evidenceId }
      }, resDl1, { db, bucket: mockBucket });
      expect(resDl1.getStatus()).toBe(200);
      expect(resDl1.getHeader('x-content-type-options')).toBe('nosniff');
      expect(resDl1.getHeader('cache-control')).toContain('no-store');

      // Dispatcher reassigns to rev2 -> rev1 locked out (403)
      const resReassign = createMockRes();
      await dispHandler({
        method: 'POST', headers: {},
        body: { action: 'REASSIGN_REVIEWER', willId, evidenceId, reviewerUid: rev2Uid }
      }, resReassign);
      expect(resReassign.getStatus()).toBe(200);

      const resDl1Blocked = createMockRes();
      await rev1Handler({
        method: 'POST', headers: {},
        body: { action: 'GET_REVIEW_DOWNLOAD', willId, evidenceId }
      }, resDl1Blocked, { db, bucket: mockBucket });
      expect(resDl1Blocked.getStatus()).toBe(403);

      // Oversized file (> 3.5 MB) blocked on GET_REVIEW_DOWNLOAD with 413
      const rev2Handler = createAttestEvidenceHandler({ db, verifyAuth: async () => ({ uid: rev2Uid }) });
      const bigBucket = {
        name: 'smartwill-india-dev.appspot.com',
        file: () => ({
          exists: async () => [true],
          getMetadata: async () => [{ generation: '777', size: 3_670_017, contentType: 'application/pdf' }],
          download: async () => [bytes]
        })
      };
      const resTooBig = createMockRes();
      await rev2Handler({
        method: 'POST', headers: {},
        body: { action: 'GET_REVIEW_DOWNLOAD', willId, evidenceId }
      }, resTooBig, { db, bucket: bigBucket });
      expect(resTooBig.getStatus()).toBe(413);
    });

    it('CF-09, CF-10, CF-12: malware scan states block attestation, ownership conflicts fail closed, and exclusive expiry boundary rejects nowMs === expiresAtMs', async () => {
      const revUid = 'rev-cf09';
      const db = createInMemoryFirestore({
        authorizedReviewers: { [revUid]: { status: 'ACTIVE', enrollmentNumber: 'GOA/333/2015' } },
        wills: {
          'will-cf09': { userId: 'usr-cf09' }
        },
        'wills/will-cf09/evidence': {
          'ev-infected': {
              storageBucket: 'smartwill-india-dev.appspot.com',
              storagePath: 'users/usr-cf09/wills/will-cf09/evidence/deed.pdf',
              storageGeneration: '12',
              serverComputedHash: 'd'.repeat(64),
              verifiedByServer: true,
              malwareScanStatus: 'INFECTED'
            },
            'ev-pending': {
              storageBucket: 'smartwill-india-dev.appspot.com',
              storagePath: 'users/usr-cf09/wills/will-cf09/evidence/deed2.pdf',
              storageGeneration: '13',
              serverComputedHash: 'd'.repeat(64),
              verifiedByServer: true,
              malwareScanStatus: 'PENDING_SCAN'
            }
          }
      });

      await expect(persistence.commitEvidenceAttestation({
        reviewerUid: revUid,
        willId: 'will-cf09',
        evidenceId: 'ev-infected',
        claimedStatutoryFact: 'NON_AGRICULTURAL',
        reviewerEnrollmentNumber: 'GOA/333/2015',
        pinnedServerHash: 'd'.repeat(64),
        pinnedStorageBucket: 'smartwill-india-dev.appspot.com',
        pinnedStoragePath: 'users/usr-cf09/wills/will-cf09/evidence/deed.pdf',
        pinnedStorageGeneration: '12',
        _isolatedEnv: persistence.registerIsolatedTestEnv({ db })
      })).rejects.toThrow(/ERR_EVIDENCE_MALWARE_NOT_CLEARED/);

      await expect(persistence.commitEvidenceAttestation({
        reviewerUid: revUid,
        willId: 'will-cf09',
        evidenceId: 'ev-pending',
        claimedStatutoryFact: 'NON_AGRICULTURAL',
        reviewerEnrollmentNumber: 'GOA/333/2015',
        pinnedServerHash: 'd'.repeat(64),
        pinnedStorageBucket: 'smartwill-india-dev.appspot.com',
        pinnedStoragePath: 'users/usr-cf09/wills/will-cf09/evidence/deed2.pdf',
        pinnedStorageGeneration: '13',
        _isolatedEnv: persistence.registerIsolatedTestEnv({ db })
      })).rejects.toThrow(/ERR_EVIDENCE_MALWARE_NOT_CLEARED/);

      // CF-10 ownership conflict
      expect(() => persistence.resolveAndVerifyWillOwner({ userId: 'u1', uid: 'u2' }, 'u1')).toThrow(/ERR_CONFLICTING_WILL_OWNERSHIP/);

      // CF-12 schema classification & exclusive boundary (nowMs === expiresAtMs rejected!)
      const expMs = 1_800_000_000_000;
      expect(persistence.normalizeTicketExpiryMs({ schemaVersion: 2, expiresAt: expMs }, 2)).toBe(expMs);
      expect(() => persistence.normalizeTicketExpiryMs({ schemaVersion: 2, expiresAt: '2026-06-01T00:00:00.000Z' }, 2)).toThrow(/ERR_TICKET_EXPIRED_OR_INVALID/);

      // Exclusive boundary test in commitValidateTicketRoute at exact attemptNowMs === expiresAtMs
      const secret = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
      const boundaryTicket = {
        verificationTicketId: 'TICKET-EXP-BOUNDARY',
        userId: 'usr-exp',
        willId: 'will-exp',
        documentStorageId: 'users/usr-exp/wills/will-exp/evidence/deed.pdf',
        storageGeneration: '1',
        serverComputedHash: 'e'.repeat(64),
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date(expMs - 10_000).toISOString(),
        expiresAt: expMs,
        schemaVersion: 2,
        keyVersion: 'v1'
      };
      boundaryTicket.serverSignature = crypto.createHmac('sha256', secret)
        .update(engine.canonicalizeTicketPayload(boundaryTicket, 2))
        .digest('hex');
      const expDb = createInMemoryFirestore({
        evidenceTickets: { [boundaryTicket.verificationTicketId]: boundaryTicket }
      });
      vi.spyOn(Date, 'now').mockReturnValue(expMs);
      await expect(persistence.commitValidateTicketRoute({
        authenticatedUid: 'usr-exp',
        ticketId: boundaryTicket.verificationTicketId,
        _isolatedEnv: persistence.registerIsolatedTestEnv({ db: expDb })
      })).rejects.toThrow(/ERR_TICKET_EXPIRED_OR_INVALID/);
    });

    it('preserves 12/12 Vercel serverless route ceiling', () => {
      const apiFiles = fs.readdirSync(path.resolve(process.cwd(), 'api'))
        .filter((f) => f.endsWith('.js') && fs.statSync(path.join(process.cwd(), 'api', f)).isFile());
      expect(apiFiles.length).toBe(12);
    });
  });

  describe('8. Consolidated Security Corrections (§1–§11 Matrix)', () => {
    it('§1: Functions package boots cleanly in an isolated temp package directory with zero ../api imports', async () => {
      const os = await import('node:os');
      const { execFileSync } = await import('node:child_process');
      const fnSrc = path.resolve(process.cwd(), 'functions');
      for (const f of ['firebaseAdmin.internal.cjs', 'track1Persistence.internal.cjs', 'evidenceVerificationEngine.cjs', 'verifyEvidence.js', 'index.js']) {
        const txt = fs.readFileSync(path.join(fnSrc, f), 'utf8');
        expect(txt).not.toMatch(/require\(\s*['"]\.\.\/api/);
        expect(txt).not.toMatch(/from\s+['"]\.\.\/api/);
      }
      const pkgTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-fn-pkg-'));
      try {
        for (const f of fs.readdirSync(fnSrc)) {
          const full = path.join(fnSrc, f);
          if (fs.statSync(full).isFile() && /\.(c?js|mjs|json)$/i.test(f)) {
            fs.copyFileSync(full, path.join(pkgTmp, f));
          }
        }
        const nmSrc = path.join(fnSrc, 'node_modules');
        const nmDst = path.join(pkgTmp, 'node_modules');
        if (fs.existsSync(nmSrc)) {
          fs.symlinkSync(nmSrc, nmDst, 'junction');
        }
        const out = execFileSync(process.execPath, [
          '-e',
          "process.env.FUNCTION_TARGET='verifyEvidence'; process.env.GCLOUD_PROJECT='smartwill-india-dev'; process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8080'; const idx = require('./index.js'); const ve = require('./verifyEvidence.js'); console.log('PKG_BOOT_OK:' + typeof idx.verifyEvidence + ':' + typeof ve.verifyEvidence);"
        ], { cwd: pkgTmp, encoding: 'utf8', timeout: 15000 });
        expect(out.trim()).toContain('PKG_BOOT_OK:function:function');
      } finally {
        fs.rmSync(pkgTmp, { recursive: true, force: true });
      }
    }, 25000);

    it('§2: Governance revocations require active authorizedGovernanceAdmins + exact permission and enforce TOCTOU', async () => {
      const db = createInMemoryFirestore({
        authorizedGovernanceAdmins: {
          'gov-ok': { status: 'ACTIVE', permissions: ['REVOKE_REVIEWER', 'REVOKE_ATTESTATION', 'REVOKE_SIGNING_KEY'] },
          'gov-limited': { status: 'ACTIVE', permissions: ['REVOKE_REVIEWER'] },
          'gov-revoked': { status: 'REVOKED', revokedAt: new Date().toISOString(), permissions: ['REVOKE_SIGNING_KEY'] }
        },
        authorizedReviewers: {
          'rev-actor': { status: 'ACTIVE', enrollmentNumber: 'GOA/111/2010' },
          'rev-target': { status: 'ACTIVE', enrollmentNumber: 'GOA/222/2011' }
        },
        authorizedDispatchers: {
          'disp-actor': { status: 'ACTIVE' }
        }
      });
      const env = persistence.registerIsolatedTestEnv({ db });

      for (const actor of ['ordinary-user', 'rev-actor', 'disp-actor', 'gov-revoked']) {
        await expect(persistence.commitKeyGovernanceRevocation({
          actorUid: actor, action: 'REVOKE_REVIEWER', targetId: 'rev-target', reason: 'unauth', _isolatedEnv: env
        })).rejects.toThrow(/ERR_GOVERNANCE_NOT_AUTHORIZED/);
      }

      await expect(persistence.commitKeyGovernanceRevocation({
        actorUid: 'gov-limited', action: 'REVOKE_SIGNING_KEY', targetId: 'v1', reason: 'missing perm', _isolatedEnv: env
      })).rejects.toThrow(/ERR_GOVERNANCE_PERMISSION_DENIED/);

      const okRes = await persistence.commitKeyGovernanceRevocation({
        actorUid: 'gov-ok', action: 'REVOKE_REVIEWER', targetId: 'rev-target', reason: 'approved governance', _isolatedEnv: env
      });
      expect(okRes.status).toBe('REVOKED');
      expect((await db.collection('authorizedReviewers').doc('rev-target').get()).data().status).toBe('REVOKED');
    });

    it('§3: Malware clearance ignores client custom metadata, requires trustedScanners, and enforces hash/gen/path pinning', async () => {
      const bytes = Buffer.from('%PDF-1.4\nValid Evidence\n%%EOF');
      const goodHash = crypto.createHash('sha256').update(bytes).digest('hex');
      const storagePath = 'users/u-scan/wills/w-scan/evidence/doc.pdf';
      const db = createInMemoryFirestore({
        wills: { 'w-scan': { userId: 'u-scan' } },
        trustedScanners: {
          'scanner-ok': { status: 'ACTIVE' },
          'scanner-rev': { status: 'REVOKED', revokedAt: new Date().toISOString() }
        },
        evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
      });
      const env = persistence.registerIsolatedTestEnv({ db });
      const prevTtl = process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS;
      process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = '86400000';
      try {

      await persistence.commitRegisterUpload({
        authenticatedUid: 'u-scan',
        willId: 'w-scan',
        uploadDocId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com',
        storagePath,
        storageGeneration: '500',
        serverComputedHash: goodHash,
        malwareScanStatus: 'CLEAN',
        _isolatedEnv: env
      });

      const regDoc = (await db.collection('wills').doc('w-scan').collection('evidence').doc('ev-scan').get()).data();
      expect(regDoc.malwareScanStatus).toBe('PENDING_SCAN');
      expect(regDoc.scanRecord).toBe(null);

      await expect(persistence.commitVerifyEvidenceRoute({
        authenticatedUid: 'u-scan',
        willId: 'w-scan',
        evidenceId: 'ev-scan',
        documentStorageId: storagePath,
        storageBucket: 'smartwill-india-dev.appspot.com',
        storageGeneration: '500',
        serverComputedHash: goodHash,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Adv A', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/1/2020' },
        _isolatedEnv: env
      })).rejects.toThrow(/ERR_EVIDENCE_MALWARE_NOT_CLEARED/);

      const validScannerAuth = { uid: 'scanner-ok', email: null, authSource: 'FIREBASE_CALLABLE_AUTH' };

      await expect(persistence.commitServerMalwareScanResult({
        scannerUid: 'scanner-ok', willId: 'w-scan', evidenceId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com', storagePath, storageGeneration: '500',
        expectedHash: goodHash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
      })).rejects.toThrow(/ERR_UNAUTHENTICATED_SCANNER/);

      await expect(persistence.commitServerMalwareScanResult({
        scannerUid: 'scanner-ok', scannerAuth: { uid: 'other-uid', authSource: 'FIREBASE_CALLABLE_AUTH' },
        willId: 'w-scan', evidenceId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com', storagePath, storageGeneration: '500',
        expectedHash: goodHash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
      })).rejects.toThrow(/ERR_SCANNER_IDENTITY_MISMATCH/);

      await expect(persistence.commitServerMalwareScanResult({
        scannerUid: 'forged-scanner', scannerAuth: { uid: 'forged-scanner', authSource: 'FIREBASE_CALLABLE_AUTH' },
        willId: 'w-scan', evidenceId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com', storagePath, storageGeneration: '500',
        expectedHash: goodHash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
      })).rejects.toThrow(/ERR_SCANNER_NOT_AUTHORIZED/);

      await expect(persistence.commitServerMalwareScanResult({
        scannerUid: 'scanner-rev', scannerAuth: { uid: 'scanner-rev', authSource: 'FIREBASE_CALLABLE_AUTH' },
        willId: 'w-scan', evidenceId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com', storagePath, storageGeneration: '500',
        expectedHash: goodHash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
      })).rejects.toThrow(/ERR_SCANNER_NOT_AUTHORIZED/);

      await expect(persistence.commitServerMalwareScanResult({
        scannerUid: 'scanner-ok', scannerAuth: validScannerAuth,
        willId: 'w-scan', evidenceId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com', storagePath, storageGeneration: '999',
        expectedHash: goodHash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
      })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);

      await expect(persistence.commitServerMalwareScanResult({
        scannerUid: 'scanner-ok', scannerAuth: validScannerAuth,
        willId: 'w-scan', evidenceId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com', storagePath, storageGeneration: '500',
        expectedHash: goodHash, scanResult: 'CLEAN', scanEngine: 'FORMAT_AND_HEURISTIC_PRE_SCREEN', _isolatedEnv: env
      })).rejects.toThrow(/ERR_AV_ENGINE_REQUIRED/);

      await persistence.commitServerMalwareScanResult({
        scannerUid: 'scanner-ok', scannerAuth: validScannerAuth,
        willId: 'w-scan', evidenceId: 'ev-scan',
        storageBucket: 'smartwill-india-dev.appspot.com', storagePath, storageGeneration: '500',
        expectedHash: goodHash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
      });

      await expect(persistence.commitVerifyEvidenceRoute({
        authenticatedUid: 'u-scan',
        willId: 'w-scan',
        evidenceId: 'ev-scan',
        documentStorageId: storagePath,
        storageBucket: 'smartwill-india-dev.appspot.com',
        storageGeneration: '501',
        serverComputedHash: goodHash,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Adv A', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/1/2020' },
        _isolatedEnv: env
      })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);

      const verified = await persistence.commitVerifyEvidenceRoute({
        authenticatedUid: 'u-scan',
        willId: 'w-scan',
        evidenceId: 'ev-scan',
        documentStorageId: storagePath,
        storageBucket: 'smartwill-india-dev.appspot.com',
        storageGeneration: '500',
        serverComputedHash: goodHash,
        documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
        reviewer: { verifiedBy: 'Adv A', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/1/2020' },
        _isolatedEnv: env
      });
      expect(verified.ticket.evidenceId).toBe('ev-scan');
      } finally {
        if (prevTtl !== undefined) process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = prevTtl;
        else delete process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS;
      }
    }, 20000);

    it('§§4–5: Blocks self-attestation, missing/expired/wrong assignments, and pre-read->tx storage TOCTOU', async () => {
      const hash = crypto.createHash('sha256').update('ev-data').digest('hex');
      const sp = 'users/u-own/wills/w-att/evidence/a.pdf';
      const baseEv = {
        userId: 'u-own', willId: 'w-att', storageBucket: 'b1', storagePath: sp,
        storageGeneration: '77', serverComputedHash: hash, verifiedByServer: true,
        malwareScanStatus: 'CLEAN',
        scanRecord: { scanResult: 'CLEAN', scannerUid: 'sc-1', scannedAt: new Date().toISOString(), storageBucket: 'b1', storagePath: sp, storageGeneration: '77', verifiedHash: hash }
      };
      const db = createInMemoryFirestore({
        wills: { 'w-att': { userId: 'u-own' } },
        authorizedReviewers: {
          'u-own': { status: 'ACTIVE', enrollmentNumber: 'GOA/1/2001' },
          'rev-1': { status: 'ACTIVE', enrollmentNumber: 'GOA/2/2002' },
          'rev-2': { status: 'ACTIVE', enrollmentNumber: 'GOA/3/2003' }
        },
        authorizedDispatchers: {
          'disp-1': { status: 'ACTIVE' },
          'rev-1': { status: 'ACTIVE' }
        },
        evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
      });
      await db.collection('wills').doc('w-att').collection('evidence').doc('ev-1').set(baseEv);
      const env = persistence.registerIsolatedTestEnv({ db });

      // Dispatcher === reviewer rejected
      await expect(persistence.commitDispatcherAssignmentOp({
        action: 'ASSIGN_REVIEWER', dispatcherUid: 'rev-1', willId: 'w-att', evidenceId: 'ev-1', reviewerUid: 'rev-1', _isolatedEnv: env
      })).rejects.toThrow(/ERR_SEPARATION_OF_DUTIES_VIOLATION/);

      // Self-attestation (reviewer === owner) rejected even before assignment
      await expect(persistence.commitEvidenceAttestation({
        reviewerUid: 'u-own', willId: 'w-att', evidenceId: 'ev-1',
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY', reviewerEnrollmentNumber: 'GOA/1/2001',
        pinnedServerHash: hash, pinnedStorageBucket: 'b1', pinnedStoragePath: sp, pinnedStorageGeneration: '77', _isolatedEnv: env
      })).rejects.toThrow(/ERR_SELF_ATTESTATION_FORBIDDEN/);

      // Missing assignment rejected
      await expect(persistence.commitEvidenceAttestation({
        reviewerUid: 'rev-1', willId: 'w-att', evidenceId: 'ev-1',
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY', reviewerEnrollmentNumber: 'GOA/2/2002',
        pinnedServerHash: hash, pinnedStorageBucket: 'b1', pinnedStoragePath: sp, pinnedStorageGeneration: '77', _isolatedEnv: env
      })).rejects.toThrow(/ERR_ASSIGNMENT_REQUIRED/);

      // Wrong reviewer assigned
      await persistence.commitDispatcherAssignmentOp({
        action: 'ASSIGN_REVIEWER', dispatcherUid: 'disp-1', willId: 'w-att', evidenceId: 'ev-1', reviewerUid: 'rev-2', _isolatedEnv: env
      });
      await expect(persistence.commitEvidenceAttestation({
        reviewerUid: 'rev-1', willId: 'w-att', evidenceId: 'ev-1',
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY', reviewerEnrollmentNumber: 'GOA/2/2002',
        pinnedServerHash: hash, pinnedStorageBucket: 'b1', pinnedStoragePath: sp, pinnedStorageGeneration: '77', _isolatedEnv: env
      })).rejects.toThrow(/ERR_ASSIGNMENT_REVIEWER_MISMATCH/);

      // Reassign to rev-1, then mutate generation -> pre-read/tx TOCTOU rejected
      await persistence.commitDispatcherAssignmentOp({
        action: 'REASSIGN_REVIEWER', dispatcherUid: 'disp-1', willId: 'w-att', evidenceId: 'ev-1', reviewerUid: 'rev-1', _isolatedEnv: env
      });
      await expect(persistence.commitEvidenceAttestation({
        reviewerUid: 'rev-1', willId: 'w-att', evidenceId: 'ev-1',
        claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY', reviewerEnrollmentNumber: 'GOA/2/2002',
        pinnedServerHash: hash, pinnedStorageBucket: 'b1', pinnedStoragePath: sp, pinnedStorageGeneration: '88', _isolatedEnv: env
      })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);
    });

    it('§6: Draft-backed Phase A -> Phase B detects draft mutation, deletion, or concurrent will creation', async () => {
      const db = createInMemoryFirestore({ evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } } });
      const draftRef = db.collection('users').doc('u-drf').collection('drafts').doc('latest');
      await draftRef.set({ userId: 'u-drf', personal: { fullName: 'Original Name' } });
      const env = persistence.registerIsolatedTestEnv({ db });

      const phaseA = await persistence.readEvaluateLegalPhaseASource({
        authenticatedUid: 'u-drf', willId: 'w-drf', _isolatedEnv: env
      });
      expect(phaseA.sourceDescriptor.kind).toBe('draft');

      // Mutate draft between Phase A & B
      await draftRef.set({ userId: 'u-drf', personal: { fullName: 'Mutated Name' } });
      await expect(persistence.commitEvaluateLegalPhaseB({
        authenticatedUid: 'u-drf',
        willId: 'w-drf',
        expectedSourceHash: phaseA.willSource.canonicalStateHash,
        expectedSourceDescriptor: phaseA.sourceDescriptor,
        evaluationId: 'eval_drf_1',
        evaluationRecord: { evaluationId: 'eval_drf_1' },
        snapshotHash: 'a'.repeat(64),
        jurisdictionStatus: 'GOA_APPLICABLE',
        _isolatedEnv: env
      })).rejects.toThrow(/ERR_CONCURRENT_WILL_MODIFICATION/);
    });

    it('§7: DRAFT_PREVIEW & saveBeforeEvaluate:false perform ZERO writes and commitEvaluateLegalPhaseB forbids preview commits', async () => {
      const { createEvaluateLegalHandler } = require('../../api/evaluate-legal.js');
      const baseWill = {
        userId: 'u-prev',
        willId: 'w-prev',
        personal: {
          fullName: 'Antonio Dsouza', gender: 'MALE', dateOfBirth: '1970-01-01',
          religion: 'CHRISTIAN', state: 'Goa', city: 'Panaji', domicile: 'Goa',
          origin: 'Goa', placeOfBirth: 'Panaji, Goa', isBornGoa: true,
          pre1961PortugueseRegime: false, occupation: 'Engineer', maritalStatus: 'SINGLE'
        },
        familyStructure: { maritalStatus: 'SINGLE', children: [] },
        assets: [{ id: 'a1', type: 'Bank Account / FD', value: 1000, allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }],
        debts: [], hasNoEnforceableDebtsDeclared: true,
        lifetimeGifts: [], hasNoLifetimeGiftsDeclared: true,
        collations: [], hasNoCollationsDeclared: true,
        beneficiaries: [{ id: 'b1', name: 'Mary', relationship: 'OTHER', share: 100 }],
        residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] },
        executor: { fullName: 'Exec', name: 'Exec', address: 'Goa' },
        witnesses: [{ fullName: 'W1', address: 'Goa' }, { fullName: 'W2', address: 'Goa' }]
      };
      const db = createInMemoryFirestore({ wills: { 'w-prev': baseWill } });
      let txCount = 0;
      const origTx = db.runTransaction.bind(db);
      db.runTransaction = async (fn) => {
        txCount += 1;
        return origTx(fn);
      };
      const evalsBefore = db._store['wills/w-prev/evaluations'] ? db._store['wills/w-prev/evaluations'].size : 0;
      const auditsBefore = db._store.auditLogs ? db._store.auditLogs.size : 0;
      const handler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'u-prev', email: 'p@example.com' }) });

      const makeMockRes = () => ({
        statusCode: 200,
        setHeader() {},
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
        end() {}
      });

      const res1 = makeMockRes();
      await handler({
        method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' },
        body: { willId: 'w-prev', purpose: 'DRAFT_PREVIEW', saveBeforeEvaluate: true, willData: baseWill }
      }, res1);
      expect(res1.statusCode).toBe(200);
      expect(res1.body.isPreviewOnly).toBe(true);
      expect(res1.body.pdfIssuanceToken).toBe(null);

      const res2 = makeMockRes();
      await handler({
        method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' },
        body: { willId: 'w-prev', saveBeforeEvaluate: false, willData: baseWill }
      }, res2);
      expect(res2.statusCode).toBe(200);
      expect(res2.body.isPreviewOnly).toBe(true);
      expect(txCount).toBe(0); // Zero Phase B write transactions!
      expect(db._store['wills/w-prev/evaluations'] ? db._store['wills/w-prev/evaluations'].size : 0).toBe(evalsBefore);
      expect(db._store.auditLogs ? db._store.auditLogs.size : 0).toBe(auditsBefore);

      await expect(persistence.commitEvaluateLegalPhaseB({
        authenticatedUid: 'u-prev', willId: 'w-prev', expectedSourceHash: null,
        isPreviewOnly: true, requestedPurpose: 'DRAFT_PREVIEW', isProvisional: true,
        evaluationId: 'eval_bad', evaluationRecord: {}, snapshotHash: 'b'.repeat(64),
        _isolatedEnv: persistence.registerIsolatedTestEnv({ db })
      })).rejects.toThrow(/ERR_PREVIEW_WRITE_FORBIDDEN/);
    });

    it('§§8–9: Phase C PDF flow works under key-ring JSON only, enforces retired vs revoked keys, and verifies rotated attestations', async () => {
      const v1Sec = '1'.repeat(64);
      const v2Sec = '2'.repeat(64);
      const savedSingle = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
      const savedRing = process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
      const now = Date.now();
      const retiredIso = new Date(now - 5000).toISOString();

      try {
        delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
          v1: { secret: v1Sec, status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredIso },
          v2: { secret: v2Sec, status: 'ACTIVE_SIGN_AND_VERIFY' },
          v3: { secret: '3'.repeat(64), status: 'COMPROMISED_REVOKED' }
        });

        const ring = engine.loadEngineSigningKeyRing();
        expect(ring.size).toBe(3);
        expect(engine.getActiveEngineMintKey().keyVersion).toBe('v2');

        const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
        const willObj = createValidCompleteWillData('u-ring', 'w-ring');
        const snap = crypto.createHash('sha256').update(canonicalizeWillSnapshot(willObj)).digest('hex');
        const dlDb = createInMemoryFirestore({
          evidenceSigningKeys: {
            v1: { status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredIso },
            v2: { status: 'ACTIVE_SIGN_AND_VERIFY' }
          },
          orders: {
            'ORD-RING-1': {
              uid: 'u-ring', willId: 'w-ring', status: 'PAID', currency: 'INR',
              expectedAmount: 299, amount: 299, amount_paid: 299,
              cashfreeOrderId: 'ORD-RING-1', cashfreeCustomerId: 'u-ring',
              paidAt: new Date(now).toISOString(), verifiedAt: new Date(now).toISOString()
            }
          },
          wills: { 'w-ring': willObj },
          'wills/w-ring/evaluations': {
            'eval-ring-1': {
              evaluationId: 'eval-ring-1', userId: 'u-ring', willId: 'w-ring',
              snapshotHash: snap, canGenerateWill: true, isProvisional: false, orderId: 'ORD-RING-1'
            }
          }
        });

        const ctx = await engine.issueAuthenticatedServerContext({ auth: { uid: 'u-ring' }, userId: 'u-ring', willId: 'w-ring', purpose: 'LEGAL_EVALUATION', db: dlDb });
        expect(ctx.claims.keyVersion).toBe('v2');
        expect(engine.verifyCryptographicContextToken(ctx, 'LEGAL_EVALUATION').userId).toBe('u-ring');

        // Verify Phase C pdfIssuanceToken mint & verify + actual api/verify-download under key-ring without single fallback
        const pdfTok = await engine.issuePdfIssuanceToken({
          auth: { uid: 'u-ring' }, willId: 'w-ring', orderId: 'ORD-RING-1',
          db: dlDb, snapshotHash: snap, canGenerateWill: true, evaluationId: 'eval-ring-1'
        });
        expect(pdfTok.claims.keyVersion).toBe('v2');
        const verifiedPdfClaims = engine.verifyCryptographicContextToken(pdfTok, 'PDF_ISSUANCE');
        expect(verifiedPdfClaims.evaluationId).toBe('eval-ring-1');
        const verifyDownloadMod = require('../../api/verify-download.js');
        const verifyDownloadHandler = verifyDownloadMod.default || verifyDownloadMod;
        const dlRes = createMockRes();
        await verifyDownloadHandler({
          method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' },
          auth: { uid: 'u-ring' },
          body: { orderId: 'ORD-RING-1', willId: 'w-ring', snapshotHash: snap, evaluationId: 'eval-ring-1', pdfIssuanceToken: pdfTok }
        }, dlRes, { db: dlDb, auth: { uid: 'u-ring' } });
        expect(dlRes.getStatus()).toBe(200);
        expect(dlRes.getBody().authorized).toBe(true);

        // Attestation signed with v2 verifies WITHOUT passing raw secret even after v2 rotates to VERIFY_ONLY_RETIRED
        const attClaims = {
          attestationId: 'att-rot-1', willId: 'w-rot', evidenceId: 'ev-rot', documentHash: 'd'.repeat(64),
          claimedStatutoryFact: 'GOA_CIVIL_CODE_PRE_1961', reviewerUid: 'rev-rot', reviewerEnrollmentNumber: 'GOA/9/2019',
          storagePath: 'users/u-rot/wills/w-rot/evidence/d.pdf', storageGeneration: '12',
          issuerId: 'smartwill-authoritative-server', issuedAt: now - 10_000, expiresAt: now + 60_000
        };
        const attV2 = {
          ...attClaims,
          keyVersion: 'v2',
          status: 'ACTIVE',
          attestationSignature: crypto.createHmac('sha256', v2Sec).update(JSON.stringify(attClaims)).digest('hex')
        };
        expect(engine.verifyAttestationSignature(attV2)).toBe(true);

        // Rotate v2 to retired AFTER attV2 issued -> still verifies; post-retirement issuedAt fails; v3 revoked fails
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
          v2: { secret: v2Sec, status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredIso },
          v3: { secret: '3'.repeat(64), status: 'COMPROMISED_REVOKED' }
        });
        expect(engine.verifyAttestationSignature(attV2)).toBe(true);
        const postRetireAtt = {
          ...attClaims,
          issuedAt: now,
          keyVersion: 'v2',
          attestationSignature: crypto.createHmac('sha256', v2Sec).update(JSON.stringify({ ...attClaims, issuedAt: now })).digest('hex')
        };
        expect(engine.verifyAttestationSignature(postRetireAtt)).toBe(false);
        expect(() => engine.resolveVerificationKeyForClaims({ keyVersion: 'v3', issuedAt: now - 10_000 })).toThrow(/ERR_SIGNING_KEY_REVOKED/);
        expect(() => engine.resolveVerificationKeyForClaims({ keyVersion: 'v99', issuedAt: now })).toThrow(/ERR_SIGNING_KEY_MISSING/);

        // Schema v2 validate-ticket fails closed when attesting reviewer or assignment is missing/revoked
        const prevSingleForVt = process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
        const vtSecret = 'v'.repeat(64);
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({ v1: { secret: vtSecret, status: 'ACTIVE_SIGN_AND_VERIFY' } });
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = vtSecret;
        const attVtClaims = {
          attestationId: 'att-vt-1', willId: 'w-vt', evidenceId: 'ev-vt', documentHash: 'e'.repeat(64),
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY', reviewerUid: 'rev-vt', reviewerEnrollmentNumber: 'GOA/5/2018',
          storagePath: 'users/u-vt/wills/w-vt/evidence/e.pdf', storageGeneration: '11',
          issuerId: 'smartwill-authoritative-server', issuedAt: now - 1000, expiresAt: now + 60_000
        };
        const attVtDoc = {
          ...attVtClaims,
          keyVersion: 'v1',
          status: 'ACTIVE',
          attestationSignature: crypto.createHmac('sha256', vtSecret).update(JSON.stringify(attVtClaims)).digest('hex')
        };
        const ticketVt = {
          schemaVersion: 2,
          verificationTicketId: 'TICKET-VT-CHAIN-1',
          evidenceId: 'ev-vt',
          documentStorageId: 'users/u-vt/wills/w-vt/evidence/e.pdf',
          userId: 'u-vt',
          willId: 'w-vt',
          subjectId: 'Testator',
          parcelId: null,
          documentType: 'TITLE_DEED_REGISTERED',
          documentRef: 'DEED-1',
          issuingAuthority: 'Sub-Registrar',
          issueDate: '1980-01-01',
          verifiedParties: 'Testator',
          serverComputedHash: 'e'.repeat(64),
          documentVersion: 1,
          storageGeneration: '11',
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
          keyVersion: 'v1',
          verifiedAt: new Date(now).toISOString(),
          expiresAt: now + 60_000,
          reviewer: { verifiedBy: 'Adv VT', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/5/2018', credentialVerified: true, verificationStatus: 'VERIFIED' },
          reviewerCredentialVerified: true,
          documentReviewed: true,
          statutoryAttestation: { attestationId: 'att-vt-1', evidenceId: 'ev-vt' },
          statutoryFactEstablished: true,
          verificationStatus: 'VERIFIED'
        };
        ticketVt.serverSignature = crypto.createHmac('sha256', vtSecret)
          .update(engine.canonicalizeTicketPayload(ticketVt, 2))
          .digest('hex');

        const missingRevDb = createInMemoryFirestore({
          evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } },
          evidenceTickets: { 'TICKET-VT-CHAIN-1': ticketVt },
          statutoryAttestations: { 'att-vt-1': attVtDoc },
          evidenceReviewAssignments: { 'w-vt__ev-vt': { status: 'COMPLETED', willId: 'w-vt', evidenceId: 'ev-vt', reviewerUid: 'rev-vt', completedAtMs: now - 500, expiresAtMs: now + 60_000 } }
        });
        await expect(persistence.commitValidateTicketRoute({
          authenticatedUid: 'u-vt', ticketId: 'TICKET-VT-CHAIN-1',
          _isolatedEnv: persistence.registerIsolatedTestEnv({ db: missingRevDb })
        })).rejects.toThrow(/ERR_REVIEWER_NOT_AUTHORIZED/);

        const revokedAsgDb = createInMemoryFirestore({
          evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } },
          evidenceTickets: { 'TICKET-VT-CHAIN-1': ticketVt },
          statutoryAttestations: { 'att-vt-1': attVtDoc },
          authorizedReviewers: { 'rev-vt': { status: 'ACTIVE', enrollmentNumber: 'GOA/5/2018' } },
          evidenceReviewAssignments: { 'w-vt__ev-vt': { status: 'REVOKED', revokedAt: new Date(now).toISOString(), willId: 'w-vt', evidenceId: 'ev-vt', reviewerUid: 'rev-vt', expiresAtMs: now + 60_000 } }
        });
        await expect(persistence.commitValidateTicketRoute({
          authenticatedUid: 'u-vt', ticketId: 'TICKET-VT-CHAIN-1',
          _isolatedEnv: persistence.registerIsolatedTestEnv({ db: revokedAsgDb })
        })).rejects.toThrow(/ERR_ASSIGNMENT_REVOKED/);
        if (prevSingleForVt !== undefined) process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = prevSingleForVt;
        else delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
      } finally {
        engine.clearKeyVerificationCache();
        if (savedSingle !== undefined) process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = savedSingle;
        else delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
        if (savedRing !== undefined) process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = savedRing;
        else delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
      }
    });

    it('§10: Accepts ONLY authentic Firestore SDK Timestamp instances and rejects constructor.name spoofing; distinguishes 0 vs -0', async () => {
      const { Timestamp: AdminTs } = require('firebase-admin/firestore');
      const realTs = AdminTs.fromMillis(1700000000123);
      expect(persistence.isAuthenticFirestoreTimestamp(realTs)).toBe(true);

      const spoofedOwnCtor = { constructor: { name: 'Timestamp' }, seconds: 1700000000, nanoseconds: 0 };
      const protoSpoof = Object.create({ constructor: { name: 'Timestamp' } });
      protoSpoof.seconds = 1700000000;
      protoSpoof.nanoseconds = 0;
      expect(persistence.isAuthenticFirestoreTimestamp(spoofedOwnCtor)).toBe(false);
      expect(persistence.isAuthenticFirestoreTimestamp(protoSpoof)).toBe(false);
      const forgedProtoOnly = Object.create(AdminTs.prototype);
      try { forgedProtoOnly.seconds = 1700000000; } catch {}
      try { forgedProtoOnly.nanoseconds = 0; } catch {}
      expect(persistence.isAuthenticFirestoreTimestamp(forgedProtoOnly)).toBe(false);

      const forgedOwnSec = Object.create(AdminTs.prototype);
      Object.defineProperty(forgedOwnSec, 'seconds', { value: 1700000000, enumerable: true });
      Object.defineProperty(forgedOwnSec, 'nanoseconds', { value: 0, enumerable: true });
      expect(persistence.isAuthenticFirestoreTimestamp(forgedOwnSec)).toBe(false);

      const forgedProtoChain = Object.create(Object.create(AdminTs.prototype));
      forgedProtoChain._seconds = 1700000000;
      forgedProtoChain._nanoseconds = 0;
      expect(persistence.isAuthenticFirestoreTimestamp(forgedProtoChain)).toBe(false);

      const forgedExtraKey = AdminTs.fromMillis(1700000000000);
      forgedExtraKey.tampered = true;
      expect(persistence.isAuthenticFirestoreTimestamp(forgedExtraKey)).toBe(false);

      const forgedBadBounds = Object.create(AdminTs.prototype);
      forgedBadBounds._seconds = 1700000000;
      forgedBadBounds._nanoseconds = 1_500_000_000;
      expect(persistence.isAuthenticFirestoreTimestamp(forgedBadBounds)).toBe(false);

      const forgedExactShape = Object.create(AdminTs.prototype);
      Object.defineProperties(forgedExactShape, {
        _seconds: { value: 1700000000, writable: true, enumerable: true, configurable: true },
        _nanoseconds: { value: 0, writable: true, enumerable: true, configurable: true }
      });

      const spoofedAst = persistence.canonicalizePersistedValue({ createdAt: spoofedOwnCtor }).ast;
      const realAst = persistence.canonicalizePersistedValue({ createdAt: AdminTs.fromMillis(1700000000000) }).ast;
      expect(JSON.stringify(realAst)).toContain('["T",1700000000,0]');
      expect(JSON.stringify(spoofedAst)).not.toContain('["T"');
      expect(JSON.stringify(spoofedAst)).not.toBe(JSON.stringify(realAst));
      expect(() => persistence.canonicalizePersistedValue({ createdAt: protoSpoof })).toThrow(/ERR_UNSUPPORTED_PERSISTED_VALUE/);
      expect(() => persistence.canonicalizePersistedValue({ createdAt: forgedProtoOnly })).toThrow(/ERR_UNSUPPORTED_PERSISTED_VALUE/);
      expect(() => persistence.canonicalizePersistedValue({ createdAt: forgedOwnSec })).toThrow(/ERR_UNSUPPORTED_PERSISTED_VALUE/);
      expect(() => persistence.canonicalizePersistedValue({ createdAt: forgedProtoChain })).toThrow(/ERR_UNSUPPORTED_PERSISTED_VALUE/);
      expect(() => persistence.canonicalizePersistedValue({ createdAt: forgedExtraKey })).toThrow(/ERR_UNSUPPORTED_PERSISTED_VALUE|ERR_INVALID_FIRESTORE_TIMESTAMP/);
      expect(() => persistence.canonicalizePersistedValue({ createdAt: forgedBadBounds })).toThrow(/ERR_UNSUPPORTED_PERSISTED_VALUE|ERR_INVALID_FIRESTORE_TIMESTAMP/);

      // Because @google-cloud/firestore stores plain own fields (not ES #private slots),
      // an in-process Object.create(AdminTs.prototype) + defineProperties({_seconds, _nanoseconds}) replica
      // has identical JS structure; therefore security relies on public domain boundary rejecting ALL non-plain prototypes:
      await expect(persistence.commitRegisterUpload({
        authenticatedUid: 'u1', willId: 'w1', uploadDocId: 'e1', storageBucket: 'b',
        storagePath: 'p', storageGeneration: '1', serverComputedHash: 'a'.repeat(64),
        injected: forgedProtoOnly
      })).rejects.toThrow(/ERR_INVALID_DOMAIN_INPUT/);
      await expect(persistence.commitRegisterUpload({
        authenticatedUid: 'u1', willId: 'w1', uploadDocId: 'e1', storageBucket: 'b',
        storagePath: 'p', storageGeneration: '1', serverComputedHash: 'a'.repeat(64),
        injected: forgedExactShape
      })).rejects.toThrow(/ERR_INVALID_DOMAIN_INPUT/);

      const hPosZero = crypto.createHash('sha256').update(JSON.stringify(persistence.canonicalizePersistedValue({ amount: 0 }).ast)).digest('hex');
      const hNegZero = crypto.createHash('sha256').update(JSON.stringify(persistence.canonicalizePersistedValue({ amount: -0 }).ast)).digest('hex');
      expect(hPosZero).not.toBe(hNegZero);

      const dbRealTs = createInMemoryFirestore({
        wills: { 'w-real-ts': { userId: 'u-ts', createdAt: realTs, updatedAt: realTs } },
        evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
      });
      const phaseATs = await persistence.readEvaluateLegalPhaseASource({
        authenticatedUid: 'u-ts', willId: 'w-real-ts',
        _isolatedEnv: persistence.registerIsolatedTestEnv({ db: dbRealTs })
      });
      expect(typeof phaseATs.willSource.persistedData.createdAt).toBe('object');
      expect(phaseATs.willSource.persistedData.createdAt.toDate).toBeUndefined();
    });

    it('§11-F1: Cloud Function scanUploadedEvidence fails closed without external AV, runs format pre-screen + real ClamAV zINSTREAM TCP daemon, and promotes CLEAN -> verify-evidence', async () => {
      const netMod = await import('node:net');
      const fnIdx = require('../../functions/index.js');
      expect(typeof fnIdx.scanUploadedEvidence).toBe('function');
      expect(typeof fnIdx.scanRegisteredEvidenceWorker).toBe('function');
      const scannerMod = require('../../functions/scanUploadedEvidence.js');

      const ownerUid = 'u-f1';
      const willId = 'w-f1';
      const cleanBytes = Buffer.from('%PDF-1.4\nAuthentic Deed\n%%EOF');
      const exploitPdfBytes = Buffer.from('%PDF-1.4\nEMBEDDED_CLAM_EXPLOIT_PAYLOAD\n%%EOF');
      const eicarBytes = Buffer.from('%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF');
      const cleanPath = `users/${ownerUid}/wills/${willId}/evidence/clean.pdf`;
      const exploitPath = `users/${ownerUid}/wills/${willId}/evidence/exploit.pdf`;
      const badPath = `users/${ownerUid}/wills/${willId}/evidence/eicar.pdf`;
      const bucketName = 'smartwill-india-dev.appspot.com';
      const cleanId = crypto.createHash('sha256').update(cleanPath).digest('hex');
      const exploitId = crypto.createHash('sha256').update(exploitPath).digest('hex');
      const badId = crypto.createHash('sha256').update(badPath).digest('hex');
      const cleanHash = crypto.createHash('sha256').update(cleanBytes).digest('hex');
      const exploitHash = crypto.createHash('sha256').update(exploitPdfBytes).digest('hex');
      const badHash = crypto.createHash('sha256').update(eicarBytes).digest('hex');

      const preRes = scannerMod.scanFormatAndHeuristicPreScreen(cleanBytes, { contentType: 'application/pdf', storagePath: cleanPath });
      expect(preRes.preScreenStatus).toBe('FORMAT_AND_HEURISTIC_PASSED');
      expect(preRes.authoritativeClearance).toBe(false);

      const db = createInMemoryFirestore({
        wills: { [willId]: { userId: ownerUid } },
        evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } },
        trustedScanners: {
          'svc-scanner-1': { status: 'ACTIVE', serviceAccountEmail: 'scanner@smartwill.iam.gserviceaccount.com' }
        },
        [`wills/${willId}/evidence`]: {
          [cleanId]: {
            evidenceId: cleanId, userId: ownerUid, willId, storageBucket: bucketName, storagePath: cleanPath,
            storageGeneration: '101', serverComputedHash: cleanHash, verifiedByServer: true,
            malwareScanStatus: 'PENDING_SCAN', scanRecord: null
          },
          [exploitId]: {
            evidenceId: exploitId, userId: ownerUid, willId, storageBucket: bucketName, storagePath: exploitPath,
            storageGeneration: '103', serverComputedHash: exploitHash, verifiedByServer: true,
            malwareScanStatus: 'PENDING_SCAN', scanRecord: null
          },
          [badId]: {
            evidenceId: badId, userId: ownerUid, willId, storageBucket: bucketName, storagePath: badPath,
            storageGeneration: '102', serverComputedHash: badHash, verifiedByServer: true,
            malwareScanStatus: 'PENDING_SCAN', scanRecord: null
          }
        }
      });
      const mockBucket = {
        name: bucketName,
        file: (p) => ({
          exists: async () => [p === cleanPath || p === badPath || p === exploitPath],
          getMetadata: async () => [{ generation: p === cleanPath ? '101' : (p === exploitPath ? '103' : '102'), metadata: { userId: ownerUid, willId } }],
          download: async () => [p === cleanPath ? cleanBytes : (p === exploitPath ? exploitPdfBytes : eicarBytes)]
        })
      };

      const savedUid = process.env.SMARTWILL_TRUSTED_SCANNER_UID;
      const savedEmail = process.env.SMARTWILL_SCANNER_SERVICE_ACCOUNT;
      const prevTtl = process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS;
      const prevClamHost = process.env.CLAMAV_HOST;
      const prevClamPort = process.env.CLAMAV_PORT;
      const prevWebhook = process.env.SMARTWILL_AV_WEBHOOK_URL;
      process.env.SMARTWILL_TRUSTED_SCANNER_UID = 'svc-scanner-1';
      process.env.SMARTWILL_SCANNER_SERVICE_ACCOUNT = 'scanner@smartwill.iam.gserviceaccount.com';
      process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = '86400000';
      delete process.env.CLAMAV_HOST;
      delete process.env.CLAMAV_PORT;
      delete process.env.SMARTWILL_AV_WEBHOOK_URL;

      // Real local TCP ClamAV zINSTREAM\0 server
      const clamServer = netMod.createServer((socket) => {
        let buf = Buffer.alloc(0);
        let parsedHeader = false;
        const payloadChunks = [];
        socket.on('data', (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          if (!parsedHeader) {
            const nul = buf.indexOf(0);
            if (nul < 0) return;
            const cmd = buf.subarray(0, nul).toString('ascii');
            if (cmd !== 'zINSTREAM') { socket.end('UNKNOWN COMMAND\0'); return; }
            parsedHeader = true;
            buf = buf.subarray(nul + 1);
          }
          while (buf.length >= 4) {
            const len = buf.readUInt32BE(0);
            if (len === 0) {
              const streamed = Buffer.concat(payloadChunks).toString('latin1');
              const resp = streamed.includes('EMBEDDED_CLAM_EXPLOIT_PAYLOAD')
                ? 'stream: Pdf.Exploit.CVE FOUND\0'
                : 'stream: OK\0';
              socket.end(resp);
              return;
            }
            if (buf.length < 4 + len) break;
            payloadChunks.push(buf.subarray(4, 4 + len));
            buf = buf.subarray(4 + len);
          }
        });
      });

      try {
        // 1. Fail-closed when NO external AV engine is configured (heuristic pre-screen alone NEVER promotes CLEAN)
        await expect(scannerMod.processUploadedEvidenceObject(
          { name: cleanPath, bucket: bucketName, generation: '101', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        )).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
        const stillPending = await db.collection('wills').doc(willId).collection('evidence').doc(cleanId).get();
        expect(stillPending.data().malwareScanStatus).toBe('PENDING_SCAN');

        // 2. Wire real ClamAV TCP daemon via CLAMAV_HOST + CLAMAV_PORT
        await new Promise((resolve) => clamServer.listen(0, '127.0.0.1', resolve));
        const addr = clamServer.address();
        process.env.CLAMAV_HOST = '127.0.0.1';
        process.env.CLAMAV_PORT = String(addr.port);

        // Mismatched serviceAccountEmail on authenticated caller fails closed
        await expect(scannerMod.processUploadedEvidenceObject(
          { name: cleanPath, bucket: bucketName, generation: '101', contentType: 'application/pdf' },
          { auth: { uid: 'svc-scanner-1', token: { email: 'rogue@evil.com' } }, db, bucket: mockBucket }
        )).rejects.toThrow(/ERR_SCANNER_IDENTITY_MISMATCH/);

        const cleanScan = await scannerMod.processUploadedEvidenceObject(
          { name: cleanPath, bucket: bucketName, generation: '101', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        );
        expect(cleanScan.status).toBe('CLEAN');
        expect(cleanScan.scanEngine).toBe('CLAMAV_INSTREAM');
        expect(cleanScan.preScreenStatus).toBe('FORMAT_AND_HEURISTIC_PASSED');

        // 3. Valid-%PDF- exploit detected ONLY by ClamAV INSTREAM (passes local pre-screen!) is marked INFECTED
        const exploitScan = await scannerMod.processUploadedEvidenceObject(
          { name: exploitPath, bucket: bucketName, generation: '103', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        );
        expect(exploitScan.status).toBe('INFECTED');
        expect(exploitScan.scanEngine).toBe('CLAMAV_INSTREAM');

        // 4. EICAR infected file rejected at pre-screen and blocked from verify-evidence
        const eicarScan = await scannerMod.processUploadedEvidenceObject(
          { name: badPath, bucket: bucketName, generation: '102', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        );
        expect(eicarScan.status).toBe('INFECTED');
        expect(eicarScan.scanEngine).toBe('FORMAT_AND_HEURISTIC_PRE_SCREEN');

        const env = persistence.registerIsolatedTestEnv({ db });
        await expect(persistence.commitVerifyEvidenceRoute({
          authenticatedUid: ownerUid, willId, evidenceId: badId,
          documentStorageId: badPath, storageBucket: bucketName, storageGeneration: '102',
          serverComputedHash: badHash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv F1', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/10/2020' },
          _isolatedEnv: env
        })).rejects.toThrow(/ERR_EVIDENCE_MALWARE_NOT_CLEARED/);

        await expect(persistence.commitVerifyEvidenceRoute({
          authenticatedUid: ownerUid, willId, evidenceId: exploitId,
          documentStorageId: exploitPath, storageBucket: bucketName, storageGeneration: '103',
          serverComputedHash: exploitHash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv F1', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/10/2020' },
          _isolatedEnv: env
        })).rejects.toThrow(/ERR_EVIDENCE_MALWARE_NOT_CLEARED/);

        const okVerify = await persistence.commitVerifyEvidenceRoute({
          authenticatedUid: ownerUid, willId, evidenceId: cleanId,
          documentStorageId: cleanPath, storageBucket: bucketName, storageGeneration: '101',
          serverComputedHash: cleanHash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv F1', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/10/2020' },
          _isolatedEnv: env
        });
        expect(okVerify.ticket.evidenceId).toBe(cleanId);
      } finally {
        clamServer.close();
        if (savedUid !== undefined) process.env.SMARTWILL_TRUSTED_SCANNER_UID = savedUid;
        else delete process.env.SMARTWILL_TRUSTED_SCANNER_UID;
        if (savedEmail !== undefined) process.env.SMARTWILL_SCANNER_SERVICE_ACCOUNT = savedEmail;
        else delete process.env.SMARTWILL_SCANNER_SERVICE_ACCOUNT;
        if (prevTtl !== undefined) process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = prevTtl;
        else delete process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS;
        if (prevClamHost !== undefined) process.env.CLAMAV_HOST = prevClamHost;
        else delete process.env.CLAMAV_HOST;
        if (prevClamPort !== undefined) process.env.CLAMAV_PORT = prevClamPort;
        else delete process.env.CLAMAV_PORT;
        if (prevWebhook !== undefined) process.env.SMARTWILL_AV_WEBHOOK_URL = prevWebhook;
        else delete process.env.SMARTWILL_AV_WEBHOOK_URL;
      }
    }, 20000);

    it('§11-F2: Signing-key revocation propagates via Firestore across two independent Node processes with zero shared memory', async () => {
      const os = await import('node:os');
      const { execFileSync } = await import('node:child_process');
      const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-dist-rev-'));
      const stateFile = path.join(sharedDir, 'fs-state.json');
      const kSec = 'd'.repeat(64);
      const repoRoot = process.cwd();
      const willId = 'w-dist-1';
      const userId = 'u-dist-1';

      const harnessCode = `
        const fs = require('node:fs');
        function makeFileBackedDb(filePath) {
          const readAll = () => fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : {};
          const writeAll = (data) => fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
          const makeDocRef = (colPath, docId) => ({
            id: docId,
            path: colPath + '/' + docId,
            get: async () => {
              const s = readAll();
              const d = s[colPath] && s[colPath][docId];
              return d ? { exists: true, id: docId, data: () => structuredClone(d) } : { exists: false, id: docId, data: () => undefined };
            },
            create: async (v) => {
              const s = readAll();
              s[colPath] = s[colPath] || {};
              if (s[colPath][docId]) { const e = new Error('ALREADY_EXISTS'); e.code = 6; throw e; }
              s[colPath][docId] = structuredClone(v);
              writeAll(s);
            },
            set: async (v, opts) => {
              const s = readAll();
              s[colPath] = s[colPath] || {};
              s[colPath][docId] = (opts && opts.merge && s[colPath][docId]) ? { ...s[colPath][docId], ...structuredClone(v) } : structuredClone(v);
              writeAll(s);
            },
            update: async (p) => {
              const s = readAll();
              s[colPath] = s[colPath] || {};
              if (!s[colPath][docId]) { const e = new Error('NOT_FOUND'); e.code = 5; throw e; }
              s[colPath][docId] = { ...s[colPath][docId], ...structuredClone(p) };
              writeAll(s);
            },
            collection: (sub) => ({ doc: (sid) => makeDocRef(colPath + '/' + docId + '/' + sub, sid) })
          });
          return {
            collection: (name) => ({ doc: (id) => makeDocRef(name, id) }),
            runTransaction: async (cb) => {
              const ops = [];
              const res = await cb({
                get: async (r) => r.get(),
                create: (r, d) => ops.push(() => r.create(d)),
                set: (r, d, o) => ops.push(() => r.set(d, o)),
                update: (r, p) => ops.push(() => r.update(p))
              });
              for (const fn of ops) await fn();
              return res;
            }
          };
        }
        module.exports = { makeFileBackedDb };
      `;
      const harnessPath = path.join(sharedDir, 'db.cjs');
      fs.writeFileSync(harnessPath, harnessCode, 'utf8');

      const ringJson = JSON.stringify({ v2: { secret: kSec, status: 'ACTIVE_SIGN_AND_VERIFY' } });
      try {
        // Seed shared persisted store + mint LEGAL_EVALUATION & PDF_ISSUANCE contexts + revoke key v2 in Process A
        const mintOut = execFileSync(process.execPath, [
          '-e',
          `const { makeFileBackedDb } = require(${JSON.stringify(harnessPath)});
           const engine = require(${JSON.stringify(path.join(repoRoot, 'functions/evidenceVerificationEngine.cjs'))});
           const persistence = require(${JSON.stringify(path.join(repoRoot, 'functions/track1Persistence.internal.cjs'))});
           (async () => {
             const db = makeFileBackedDb(${JSON.stringify(stateFile)});
             await db.collection('wills').doc(${JSON.stringify(willId)}).set({ userId: ${JSON.stringify(userId)}, willId: ${JSON.stringify(willId)} });
             await db.collection('evidenceSigningKeys').doc('v2').set({ status: 'ACTIVE_SIGN_AND_VERIFY' });
             await db.collection('authorizedGovernanceAdmins').doc('gov-dist').set({ status: 'ACTIVE', permissions: ['REVOKE_SIGNING_KEY'] });
             const ctx = await engine.issueAuthenticatedServerContext({ auth: { uid: ${JSON.stringify(userId)} }, userId: ${JSON.stringify(userId)}, willId: ${JSON.stringify(willId)}, purpose: 'LEGAL_EVALUATION', db });
             const pdfCtx = await engine.issuePdfIssuanceToken({ auth: { uid: ${JSON.stringify(userId)} }, willId: ${JSON.stringify(willId)}, orderId: 'ORD_DIST_1', db, snapshotHash: 'b'.repeat(64), canGenerateWill: true, evaluationId: 'eval-dist-1' });
             await persistence.commitKeyGovernanceRevocation({
               actorUid: 'gov-dist', action: 'REVOKE_SIGNING_KEY', targetId: 'v2', reason: 'cross-instance test',
               _isolatedEnv: persistence.registerIsolatedTestEnv({ db })
             });
             process.stdout.write(JSON.stringify({ ctx, pdfCtx }));
           })().catch(e => { console.error(e); process.exit(1); });`
        ], {
          env: { ...process.env, NODE_ENV: 'test', SMARTWILL_EVIDENCE_SIGNING_KEYS: ringJson },
          encoding: 'utf8',
          timeout: 15000
        });

        // Process B: completely fresh Node process (empty process-local cache) tests verify-download.js, generate-pdf.js, & persistence against shared store
        const verifyOut = execFileSync(process.execPath, [
          '-e',
          `const { makeFileBackedDb } = require(${JSON.stringify(harnessPath)});
           const engine = require(${JSON.stringify(path.join(repoRoot, 'functions/evidenceVerificationEngine.cjs'))});
           const persistence = require(${JSON.stringify(path.join(repoRoot, 'functions/track1Persistence.internal.cjs'))});
           const verifyDownloadHandler = require(${JSON.stringify(path.join(repoRoot, 'api/verify-download.js'))});
           const generatePdfHandler = require(${JSON.stringify(path.join(repoRoot, 'api/generate-pdf.js'))});
           const makeRes = () => { const r = { statusCode: 200, body: null, status(c){ this.statusCode = c; return this; }, json(b){ this.body = b; return this; }, end(){ return this; }, setHeader(){ return this; } }; return r; };
           (async () => {
             const db = makeFileBackedDb(${JSON.stringify(stateFile)});
             const { ctx, pdfCtx } = JSON.parse(${JSON.stringify(mintOut)});
             const results = {};
             try {
               await engine.verifyCryptographicContextTokenDistributed(ctx, 'LEGAL_EVALUATION', { db });
               results.ctxVerify = 'UNEXPECTED_PASS';
             } catch (e) { results.ctxVerify = e.message; }
             try {
               await engine.issueAuthenticatedServerContext({ auth: { uid: ${JSON.stringify(userId)} }, userId: ${JSON.stringify(userId)}, willId: ${JSON.stringify(willId)}, purpose: 'LEGAL_EVALUATION', db });
               results.ctxMint = 'UNEXPECTED_PASS';
             } catch (e) { results.ctxMint = e.message; }
             try {
               await persistence.readEvaluateLegalPhaseASource({ authenticatedUid: ${JSON.stringify(userId)}, willId: ${JSON.stringify(willId)}, inputLegalEvaluationContext: ctx, _isolatedEnv: persistence.registerIsolatedTestEnv({ db }) });
               results.phaseA = 'UNEXPECTED_PASS';
             } catch (e) { results.phaseA = e.message; }
             const vdRes = makeRes();
             await verifyDownloadHandler({ method: 'POST', headers: {}, body: { orderId: 'ORD_DIST_1', willId: ${JSON.stringify(willId)}, snapshotHash: 'b'.repeat(64), pdfIssuanceToken: pdfCtx } }, vdRes, { db, verifyAuth: async () => ({ uid: ${JSON.stringify(userId)} }), skipRateLimit: true });
             results.verifyDownload = vdRes.statusCode + ':' + (vdRes.body && vdRes.body.code);
             const gpRes = makeRes();
             await generatePdfHandler({ method: 'POST', headers: {}, body: { orderId: 'ORD_DIST_1', willId: ${JSON.stringify(willId)}, snapshotHash: 'b'.repeat(64), pdfIssuanceToken: pdfCtx, language: 'en' } }, gpRes, { db, verifyAuth: async () => ({ uid: ${JSON.stringify(userId)} }), skipRateLimit: true });
             results.generatePdf = gpRes.statusCode + ':' + (gpRes.body && gpRes.body.code);
             process.stdout.write(JSON.stringify(results));
           })().catch(e => { console.error(e); process.exit(1); });`
        ], {
          env: { ...process.env, NODE_ENV: 'test', SMARTWILL_EVIDENCE_SIGNING_KEYS: ringJson },
          encoding: 'utf8',
          timeout: 15000
        });
        const parsed = JSON.parse(verifyOut);
        expect(parsed.ctxVerify).toMatch(/ERR_SIGNING_KEY_REVOKED/);
        expect(parsed.ctxMint).toMatch(/ERR_SIGNING_KEY_REVOKED/);
        expect(parsed.phaseA).toMatch(/ERR_SIGNING_KEY_REVOKED/);
        expect(parsed.verifyDownload).toBe('403:ERR_SIGNING_KEY_REVOKED');
        expect(parsed.generatePdf).toBe('403:ERR_SIGNING_KEY_REVOKED');
      } finally {
        fs.rmSync(sharedDir, { recursive: true, force: true });
      }
    }, 30000);

    it('§11-F4: Rejects missing, empty, or mismatched storageBucket across upload, scan, download, attestation, and verify-evidence', async () => {
      const hash = crypto.createHash('sha256').update('%PDF-1.4\nBucketTest\n%%EOF').digest('hex');
      const sp = 'users/u-bk/wills/w-bk/evidence/b.pdf';
      const db = createInMemoryFirestore({
        wills: { 'w-bk': { userId: 'u-bk' } },
        trustedScanners: { 'sc-bk': { status: 'ACTIVE' } },
        authorizedReviewers: { 'rev-bk': { status: 'ACTIVE', enrollmentNumber: 'GOA/11/2021' } },
        authorizedDispatchers: { 'disp-bk': { status: 'ACTIVE' } },
        evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } },
        evidenceReviewAssignments: {
          'w-bk__ev-nobk': { status: 'ACTIVE', willId: 'w-bk', evidenceId: 'ev-nobk', reviewerUid: 'rev-bk', dispatcherUid: 'disp-bk', expiresAtMs: Date.now() + 60_000 },
          'w-bk__ev-real': { status: 'ACTIVE', willId: 'w-bk', evidenceId: 'ev-real', reviewerUid: 'rev-bk', dispatcherUid: 'disp-bk', expiresAtMs: Date.now() + 60_000 }
        },
        'wills/w-bk/evidence': {
          'ev-nobk': {
            userId: 'u-bk', willId: 'w-bk', storageBucket: '', storagePath: sp,
            storageGeneration: '10', serverComputedHash: hash, verifiedByServer: true,
            malwareScanStatus: 'CLEAN',
            scanRecord: { scanResult: 'CLEAN', scannerUid: 'sc-bk', scannedAt: new Date().toISOString(), storageBucket: '', storagePath: sp, storageGeneration: '10', verifiedHash: hash }
          },
          'ev-real': {
            userId: 'u-bk', willId: 'w-bk', storageBucket: 'bucket-A', storagePath: sp,
            storageGeneration: '11', serverComputedHash: hash, verifiedByServer: true,
            malwareScanStatus: 'CLEAN',
            scanRecord: { scanResult: 'CLEAN', scannerUid: 'sc-bk', scannedAt: new Date().toISOString(), storageBucket: 'bucket-A', storagePath: sp, storageGeneration: '11', verifiedHash: hash }
          }
        }
      });
      const env = persistence.registerIsolatedTestEnv({ db });
      const prevTtl = process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS;
      process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = '86400000';
      try {
        await expect(persistence.commitRegisterUpload({
          authenticatedUid: 'u-bk', willId: 'w-bk', uploadDocId: 'ev-new',
          storageBucket: '', storagePath: sp, storageGeneration: '12', serverComputedHash: hash, _isolatedEnv: env
        })).rejects.toThrow(/ERR_STORAGE_BUCKET_REQUIRED/);

        await expect(persistence.commitServerMalwareScanResult({
          scannerUid: 'sc-bk', scannerAuth: { uid: 'sc-bk', authSource: 'FIREBASE_CALLABLE_AUTH' },
          willId: 'w-bk', evidenceId: 'ev-real', storageBucket: 'bucket-B',
          storagePath: sp, storageGeneration: '11', expectedHash: hash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
        })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);

        // Blocker 3: Attestation missing storageBucket must fail attBucketOk check and NOT establish statutory fact (even when same HMAC-signed attestation with bucket SUCCEEDS)
        const engineMod = require('../../functions/evidenceVerificationEngine.cjs');
        const attClaimsNoBk = {
          attestationId: 'ATT-NO-BUCKET', willId: 'w-bk', evidenceId: 'ev-real',
          documentHash: hash, claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
          reviewerUid: 'rev-bk', reviewerEnrollmentNumber: 'GOA/11/2021',
          storagePath: sp, storageGeneration: '11',
          issuerId: 'smartwill-authoritative-server', issuedAt: Date.now(), expiresAt: Date.now() + 60_000
        };
        const attSigNoBk = engineMod.computeAttestationSignature
          ? engineMod.computeAttestationSignature(attClaimsNoBk)
          : crypto.createHmac('sha256', process.env.SMARTWILL_EVIDENCE_SIGNING_KEY).update(JSON.stringify(attClaimsNoBk)).digest('hex');
        await db.collection('statutoryAttestations').doc('ATT-NO-BUCKET').set({
          ...attClaimsNoBk,
          keyVersion: 'v1', status: 'ACTIVE',
          attestationSignature: attSigNoBk
        });
        await db.collection('statutoryAttestations').doc('ATT-EMPTY-BUCKET').set({
          ...attClaimsNoBk,
          attestationId: 'ATT-EMPTY-BUCKET',
          storageBucket: '   ',
          keyVersion: 'v1', status: 'ACTIVE',
          attestationSignature: crypto.createHmac('sha256', process.env.SMARTWILL_EVIDENCE_SIGNING_KEY).update(JSON.stringify({ ...attClaimsNoBk, attestationId: 'ATT-EMPTY-BUCKET' })).digest('hex')
        });
        await db.collection('statutoryAttestations').doc('ATT-WITH-BUCKET').set({
          ...attClaimsNoBk,
          attestationId: 'ATT-WITH-BUCKET',
          storageBucket: 'bucket-A',
          keyVersion: 'v1', status: 'ACTIVE',
          attestationSignature: crypto.createHmac('sha256', process.env.SMARTWILL_EVIDENCE_SIGNING_KEY).update(JSON.stringify({ ...attClaimsNoBk, attestationId: 'ATT-WITH-BUCKET' })).digest('hex')
        });
        const noBkVerify = await persistence.commitVerifyEvidenceRoute({
          authenticatedUid: 'u-bk', willId: 'w-bk', evidenceId: 'ev-real',
          documentStorageId: sp, storageBucket: 'bucket-A', storageGeneration: '11',
          serverComputedHash: hash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv B', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/11/2021' },
          statutoryAttestationId: 'ATT-NO-BUCKET', claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
          _isolatedEnv: env
        });
        expect(noBkVerify.ticket.statutoryFactEstablished).toBe(false);
        expect(noBkVerify.ticket.statutoryAttestation).toBeNull();

        const emptyBkVerify = await persistence.commitVerifyEvidenceRoute({
          authenticatedUid: 'u-bk', willId: 'w-bk', evidenceId: 'ev-real',
          documentStorageId: sp, storageBucket: 'bucket-A', storageGeneration: '11',
          serverComputedHash: hash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv B', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/11/2021' },
          statutoryAttestationId: 'ATT-EMPTY-BUCKET', claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
          _isolatedEnv: env
        });
        expect(emptyBkVerify.ticket.statutoryFactEstablished).toBe(false);
        expect(emptyBkVerify.ticket.statutoryAttestation).toBeNull();

        const withBkVerify = await persistence.commitVerifyEvidenceRoute({
          authenticatedUid: 'u-bk', willId: 'w-bk', evidenceId: 'ev-real',
          documentStorageId: sp, storageBucket: 'bucket-A', storageGeneration: '11',
          serverComputedHash: hash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv B', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/11/2021' },
          statutoryAttestationId: 'ATT-WITH-BUCKET', claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY',
          _isolatedEnv: env
        });
        expect(withBkVerify.ticket.statutoryFactEstablished).toBe(true);
        expect(withBkVerify.ticket.statutoryAttestation.attestationId).toBe('ATT-WITH-BUCKET');

        await expect(persistence.authorizeEvidenceDownloadRead({
          reviewerUid: 'rev-bk', willId: 'w-bk', evidenceId: 'ev-nobk', _isolatedEnv: env
        })).rejects.toThrow(/ERR_STORAGE_BUCKET_REQUIRED/);

        await expect(persistence.commitEvidenceAttestation({
          reviewerUid: 'rev-bk', willId: 'w-bk', evidenceId: 'ev-real',
          claimedStatutoryFact: 'HISTORICAL_TERRITORY_PROPERTY', reviewerEnrollmentNumber: 'GOA/11/2021',
          pinnedServerHash: hash, pinnedStorageBucket: 'bucket-B', pinnedStoragePath: sp, pinnedStorageGeneration: '11',
          _isolatedEnv: env
        })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);

        await expect(persistence.commitVerifyEvidenceRoute({
          authenticatedUid: 'u-bk', willId: 'w-bk', evidenceId: 'ev-nobk',
          documentStorageId: sp, storageBucket: 'bucket-A', storageGeneration: '10',
          serverComputedHash: hash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv B', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/11/2021' },
          _isolatedEnv: env
        })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);

        await expect(persistence.commitVerifyEvidenceRoute({
          authenticatedUid: 'u-bk', willId: 'w-bk', evidenceId: 'ev-real',
          documentStorageId: sp, storageBucket: 'bucket-B', storageGeneration: '11',
          serverComputedHash: hash, documentMetadata: { documentType: 'TITLE_DEED_REGISTERED' },
          reviewer: { verifiedBy: 'Adv B', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/11/2021' },
          _isolatedEnv: env
        })).rejects.toThrow(/ERR_STORED_EVIDENCE_MISMATCH/);
      } finally {
        if (prevTtl !== undefined) process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = prevTtl;
        else delete process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS;
      }
    }, 20000);

    it('§11-F1b: Managed AV webhook requires mandatory authentication, enforces HTTPS outside local loopback, rejects 401/timeouts, and accepts authenticated CLEAN', async () => {
      const httpMod = await import('node:http');
      const scannerMod = require('../../functions/scanUploadedEvidence.js');
      const ownerUid = 'u-avw';
      const willId = 'w-avw';
      const pdfBytes = Buffer.from('%PDF-1.4\nAuthentic Managed AV Deed\n%%EOF');
      const sp = `users/${ownerUid}/wills/${willId}/evidence/webhook.pdf`;
      const evId = crypto.createHash('sha256').update(sp).digest('hex');
      const pdfHash = crypto.createHash('sha256').update(pdfBytes).digest('hex');
      const bucketName = 'smartwill-india-dev.appspot.com';

      const db = createInMemoryFirestore({
        wills: { [willId]: { userId: ownerUid } },
        trustedScanners: { 'svc-avw': { status: 'ACTIVE' } },
        [`wills/${willId}/evidence`]: {
          [evId]: {
            evidenceId: evId, userId: ownerUid, willId, storageBucket: bucketName, storagePath: sp,
            storageGeneration: '201', serverComputedHash: pdfHash, verifiedByServer: true,
            malwareScanStatus: 'PENDING_SCAN', scanRecord: null
          }
        }
      });
      const mockBucket = {
        name: bucketName,
        file: () => ({
          exists: async () => [true],
          getMetadata: async () => [{ generation: '201', metadata: { userId: ownerUid, willId } }],
          download: async () => [pdfBytes]
        })
      };

      const expectedSecret = 'av-hmac-secret-0123456789abcdef';
      const expectedBearer = 'av-bearer-token-9876543210';
      let requestCount = 0;
      let forceDelayMs = 0;
      const webhookServer = httpMod.createServer((req, res) => {
        requestCount += 1;
        const bodyChunks = [];
        req.on('data', (c) => bodyChunks.push(c));
        req.on('end', async () => {
          if (forceDelayMs > 0) {
            await new Promise((r) => setTimeout(r, forceDelayMs));
          }
          const rawBody = Buffer.concat(bodyChunks).toString('utf8');
          const sig = req.headers['x-smartwill-av-signature'];
          const authz = req.headers.authorization;
          const expectedSig = crypto.createHmac('sha256', expectedSecret).update(rawBody).digest('hex');
          if (sig !== expectedSig && authz !== `Bearer ${expectedBearer}`) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'UNAUTHORIZED_AV_CLIENT' }));
            return;
          }
          const parsedReq = JSON.parse(rawBody);
          const respStr = JSON.stringify({
            verdict: 'CLEAN',
            engineVersion: 'ManagedAV-2.4',
            expectedHash: parsedReq.expectedHash,
            storagePath: parsedReq.storagePath,
            storageGeneration: parsedReq.storageGeneration,
            nonce: parsedReq.nonce
          });
          const respSig = crypto.createHmac('sha256', expectedSecret).update(respStr).digest('hex');
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'X-SmartWill-AV-Response-Signature': respSig
          });
          res.end(respStr);
        });
      });

      const saved = {
        uid: process.env.SMARTWILL_TRUSTED_SCANNER_UID,
        url: process.env.SMARTWILL_AV_WEBHOOK_URL,
        sec: process.env.SMARTWILL_AV_WEBHOOK_SECRET,
        tok: process.env.SMARTWILL_AV_BEARER_TOKEN,
        tmo: process.env.SMARTWILL_AV_TIMEOUT_MS,
        clam: process.env.CLAMAV_HOST
      };
      try {
        await new Promise((r) => webhookServer.listen(0, '127.0.0.1', r));
        const port = webhookServer.address().port;
        process.env.SMARTWILL_TRUSTED_SCANNER_UID = 'svc-avw';
        delete process.env.CLAMAV_HOST;

        // 1. HTTPS URL with neither secret nor bearer token MUST fail before network call
        process.env.SMARTWILL_AV_WEBHOOK_URL = `http://127.0.0.1:${port}/scan`;
        delete process.env.SMARTWILL_AV_WEBHOOK_SECRET;
        delete process.env.SMARTWILL_AV_BEARER_TOKEN;
        await expect(scannerMod.processUploadedEvidenceObject(
          { name: sp, bucket: bucketName, generation: '201', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        )).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
        expect(requestCount).toBe(0);

        // 2. Blank whitespace credentials MUST also fail closed before network call
        process.env.SMARTWILL_AV_WEBHOOK_SECRET = '   ';
        process.env.SMARTWILL_AV_BEARER_TOKEN = '   ';
        await expect(scannerMod.processUploadedEvidenceObject(
          { name: sp, bucket: bucketName, generation: '201', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        )).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
        expect(requestCount).toBe(0);

        // 3. Non-loopback HTTP URL rejected even with valid credentials
        process.env.SMARTWILL_AV_WEBHOOK_URL = 'http://av.example.com/scan';
        process.env.SMARTWILL_AV_WEBHOOK_SECRET = expectedSecret;
        await expect(scannerMod.processUploadedEvidenceObject(
          { name: sp, bucket: bucketName, generation: '201', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        )).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);

        // 4. Invalid credentials rejected by server (HTTP 401) -> fails closed, doc remains PENDING_SCAN
        process.env.SMARTWILL_AV_WEBHOOK_URL = `http://127.0.0.1:${port}/scan`;
        process.env.SMARTWILL_AV_WEBHOOK_SECRET = 'wrong-secret';
        delete process.env.SMARTWILL_AV_BEARER_TOKEN;
        await expect(scannerMod.processUploadedEvidenceObject(
          { name: sp, bucket: bucketName, generation: '201', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        )).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
        expect((await db.collection('wills').doc(willId).collection('evidence').doc(evId).get()).data().malwareScanStatus).toBe('PENDING_SCAN');

        // 5. Timeout -> fails closed
        process.env.SMARTWILL_AV_WEBHOOK_SECRET = expectedSecret;
        process.env.SMARTWILL_AV_TIMEOUT_MS = '60';
        forceDelayMs = 200;
        await expect(scannerMod.processUploadedEvidenceObject(
          { name: sp, bucket: bucketName, generation: '201', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        )).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);

        // 6. Valid authenticated HMAC + Bearer succeeds cleanly
        forceDelayMs = 0;
        process.env.SMARTWILL_AV_TIMEOUT_MS = '5000';
        process.env.SMARTWILL_AV_BEARER_TOKEN = expectedBearer;
        const okRes = await scannerMod.processUploadedEvidenceObject(
          { name: sp, bucket: bucketName, generation: '201', contentType: 'application/pdf' },
          { db, bucket: mockBucket }
        );
        expect(okRes.status).toBe('CLEAN');
        expect(okRes.scanEngine).toBe('MANAGED_AV_WEBHOOK');
      } finally {
        webhookServer.close();
        if (saved.uid !== undefined) process.env.SMARTWILL_TRUSTED_SCANNER_UID = saved.uid; else delete process.env.SMARTWILL_TRUSTED_SCANNER_UID;
        if (saved.url !== undefined) process.env.SMARTWILL_AV_WEBHOOK_URL = saved.url; else delete process.env.SMARTWILL_AV_WEBHOOK_URL;
        if (saved.sec !== undefined) process.env.SMARTWILL_AV_WEBHOOK_SECRET = saved.sec; else delete process.env.SMARTWILL_AV_WEBHOOK_SECRET;
        if (saved.tok !== undefined) process.env.SMARTWILL_AV_BEARER_TOKEN = saved.tok; else delete process.env.SMARTWILL_AV_BEARER_TOKEN;
        if (saved.tmo !== undefined) process.env.SMARTWILL_AV_TIMEOUT_MS = saved.tmo; else delete process.env.SMARTWILL_AV_TIMEOUT_MS;
        if (saved.clam !== undefined) process.env.CLAMAV_HOST = saved.clam; else delete process.env.CLAMAV_HOST;
      }
    }, 20000);

    it('§11-F5: api/generate-pdf fails closed on EVERY distributed embedded-ticket failure (missing key, unrecognized key status, malformed ticket, revoked key, Firestore failure) with zero fallback', async () => {
      const engine = require('../../functions/evidenceVerificationEngine.cjs');
      const generatePdfHandler = require('../../api/generate-pdf.js');
      const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
      const { computeSha256 } = require('../../functions/evidenceVerificationEngine.cjs');

      const uid = 'u-pdf-f5';
      const willId = 'w-pdf-f5';
      const orderId = 'ORD_F5_1';
      const evalId = 'eval-f5-1';
      const prevRing = process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
      const k1 = '1'.repeat(64);
      const k2 = '2'.repeat(64);
      const k3 = '3'.repeat(64);
      process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
        v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' },
        v2: { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' },
        v3: { secret: k3, status: 'ACTIVE_SIGN_AND_VERIFY' }
      });

      function makeTicket(keyVer, secret) {
        const t = {
          schemaVersion: 2,
          verificationTicketId: `TICKET-${keyVer}`,
          documentStorageId: `users/${uid}/wills/${willId}/evidence/deed.pdf`,
          evidenceId: `ev-${keyVer}`,
          userId: uid,
          willId,
          subjectId: 'Father',
          parcelId: 'P1',
          documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
          documentRef: 'REG-1',
          issuingAuthority: 'Salcete Registrar',
          issueDate: '1960-01-01',
          verifiedParties: 'Father',
          serverComputedHash: 'a'.repeat(64),
          documentVersion: 1,
          storageGeneration: '1',
          claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
          statutoryFactEstablished: true,
          statutoryAttestation: { attestationId: 'ATT-1', evidenceId: `ev-${keyVer}` },
          reviewer: { verifiedBy: 'Adv F5', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/1/2020' },
          verifiedAt: new Date().toISOString(),
          expiresAt: Date.now() + 3600_000,
          keyVersion: keyVer
        };
        const canonical = engine.canonicalizeTicketPayload(t, 2);
        t.serverSignature = crypto.createHmac('sha256', secret).update(canonical).digest('hex');
        return t;
      }

      function buildWill(embeddedTicket) {
        return {
          userId: uid,
          willId,
          hasNoCollationsDeclared: true,
          collations: [],
          hasNoLifetimeGiftsDeclared: true,
          lifetimeGifts: [],
          hasNoEnforceableDebtsDeclared: true,
          debts: [],
          personal: {
            fullName: 'Dr Joseph F5',
            fatherName: 'Antonio Fernandes',
            motherName: "Maria D'Souza",
            occupation: 'Medical Doctor',
            maritalStatus: 'Married',
            gender: 'Male',
            age: 62,
            dob: '1964-05-15',
            pob: 'Margao, Goa',
            fatherPob: 'Margao, Goa',
            motherPob: 'Margao, Goa',
            parentsPortugueseRegime: true,
            addressLine1: 'House No. 45/A, Borda',
            addressCity: 'Margao',
            addressState: 'Goa',
            pincode: '403601',
            clauseBEvidence: embeddedTicket
          },
          familyStructure: { children: [{ id: 'child_1', name: 'Kevin', age: 30, gender: 'MALE' }] },
          assets: [{
            id: 'a1',
            type: 'Property / Land',
            desc: 'Flat',
            ownershipType: 'INDIVIDUAL_SOLE_OWNERSHIP',
            ownershipPercentage: 100,
            value: 5000000,
            netValue: 5000000,
            titleDocType: 'REGISTERED_SALE_DEED',
            isDocumentVerified: true,
            registrationNumber: 'SAL-1234/2015',
            subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
            registrationDate: '2015-08-20',
            surveyNo: '45/2-A',
            details: {
              titleDocType: 'REGISTERED_SALE_DEED',
              registrationNumber: 'SAL-1234/2015',
              subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
              registrationDate: '2015-08-20',
              surveyNo: '45/2-A'
            },
            allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
          }],
          beneficiaries: [{ id: 'b1', name: 'Kevin', relation: 'Son' }],
          executor: { name: 'Exec F5', relation: 'Family Advocate' },
          witnesses: [{ name: 'W1', address: 'Margao, Goa', idProof: 'Aadhaar' }, { name: 'W2', address: 'Margao, Goa', idProof: 'Passport' }]
        };
      }

      function makeEnclosingEvidence(nestedTicket, parentIdOverride = undefined) {
        const record = {
          documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
          evidenceId: nestedTicket ? nestedTicket.evidenceId : 'ev-v2',
          documentStorageId: nestedTicket ? nestedTicket.documentStorageId : `users/${uid}/wills/${willId}/evidence/deed.pdf`,
          documentHash: nestedTicket ? nestedTicket.serverComputedHash : 'a'.repeat(64),
          serverVerified: true,
          documentBytesSha256Verified: true,
          reviewerVerified: true,
          statutoryFactEstablished: true,
          ...(nestedTicket !== undefined ? { serverVerificationTicket: nestedTicket } : {})
        };
        if (parentIdOverride === Symbol.for('OMIT_PARENT_ID')) {
          return record;
        }
        record.verificationTicketId = parentIdOverride !== undefined
          ? parentIdOverride
          : (nestedTicket ? nestedTicket.verificationTicketId : 'TICKET-MISSING');
        return record;
      }

      const makeRes = () => ({
        statusCode: 200,
        body: null,
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
        send(b) { this.body = b; return this; },
        end() { return this; },
        setHeader() { return this; }
      });

      async function invokePdf({ ticketObj, keyDocs, throwKeyReadErr = false }) {
        const willObj = buildWill(ticketObj);
        const snapHash = computeSha256(Buffer.from(canonicalizeWillSnapshot(willObj), 'utf8'));
        let pdfCalls = 0;
        const dbData = {
          orders: {
            [orderId]: {
              uid, willId, status: 'PAID', currency: 'INR',
              expectedAmount: 999, amount: 999, amount_paid: 999,
              cashfreeOrderId: orderId, cashfreeCustomerId: uid,
              paidAt: '2026-11-10T06:00:00.000Z', verifiedAt: '2026-11-10T06:00:01.000Z'
            }
          },
          wills: { [willId]: willObj },
          [`wills/${willId}/evaluations`]: {
            [evalId]: {
              evaluationId: evalId, userId: uid, willId, orderId, snapshotHash: snapHash,
              isProvisional: false, canGenerateWill: true, jurisdictionStatus: 'GOA_APPLICABLE',
              audit: { isExecutionReady: true, blockers: [] },
              inheritanceCalculation: {
                status: 'COMPLIANT', mathematicalStatus: 'COMPLIANT',
                matrimonialDetermination: {
                  authority: 'SERVER_AUTHORITATIVE', status: 'VERIFIED',
                  determinationId: 'DET-F5', regime: 'SEPARATION_OF_ASSETS',
                  antenuptialDeedRef: 'PACT-F5', verifiedAt: '2026-11-19T10:00:00.000Z',
                  evidenceRefs: [{ evidenceId: 'ev-v1', verificationId: 'VER-1' }]
                },
                legitimeDescription: '1/2', statutoryLegitimeValue: 2500000, statutoryDisposableQuota: 2500000,
                section89ComputationBase: 5000000,
                itemizedAssets: [{ id: 'a1', desc: 'Flat', grossValue: 5000000, testatorPercentage: 100, testatorValue: 5000000, legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', restrictions: [] }]
              }
            }
          },
          evidenceSigningKeys: keyDocs
        };
        const db = createInMemoryFirestore(dbData);
        const wrappedDb = throwKeyReadErr
          ? {
              collection: (col) => col === 'evidenceSigningKeys'
                ? { doc: (id) => ({ get: async () => id === 'v1' ? { exists: true, data: () => ({ status: 'ACTIVE_SIGN_AND_VERIFY' }) } : Promise.reject(new Error('FIRESTORE_RPC_TIMEOUT')) }) }
                : db.collection(col),
              runTransaction: db.runTransaction.bind(db)
            }
          : db;

        // Mint PDF_ISSUANCE token under active key v1 so outer token always succeeds and execution reaches embedded ticket check
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({ v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' } });
        const pdfToken = await engine.issuePdfIssuanceToken({
          auth: { uid }, willId, orderId, db: wrappedDb, snapshotHash: snapHash, canGenerateWill: true, evaluationId: evalId
        });
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
          v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' },
          v2: { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' },
          v3: { secret: k3, status: 'ACTIVE_SIGN_AND_VERIFY' }
        });

        const req = {
          method: 'POST',
          headers: {},
          body: { orderId, willId, snapshotHash: snapHash, pdfIssuanceToken: pdfToken, language: 'en' }
        };
        const fakePdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
        const res = makeRes();
        await generatePdfHandler(req, res, {
          db: wrappedDb,
          verifyAuth: async () => ({ uid }),
          skipRateLimit: true,
          generatePdf: async () => {
            pdfCalls += 1;
            return {
              output: (type) => type === 'arraybuffer'
                ? fakePdfBytes.buffer.slice(fakePdfBytes.byteOffset, fakePdfBytes.byteOffset + fakePdfBytes.byteLength)
                : fakePdfBytes,
              getNumberOfPages: () => 2
            };
          }
        });
        return { res, pdfCalls };
      }

      try {
        // 0. Positive Control: Canonical enclosing evidence record `{ verificationTicketId, serverVerificationTicket }` succeeds & reaches PDF generation!
        const validNestedTicket = makeTicket('v2', k2);
        const rValidNested = await invokePdf({
          ticketObj: makeEnclosingEvidence(validNestedTicket),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rValidNested.res.statusCode).toBe(200);
        expect(rValidNested.pdfCalls).toBe(1);

        // 1. Missing key record in Firestore (v3 absent from evidenceSigningKeys) on nested ticket
        const rMissing = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v3', k3)),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rMissing.res.statusCode).toBe(403);
        expect(rMissing.res.body.code).toBe('ERR_SIGNING_KEY_MISSING');
        expect(rMissing.pdfCalls).toBe(0);

        // 2. Unrecognized key status in Firestore on nested ticket
        const rWeird = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v2', k2)),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'UNKNOWN_STATE' } }
        });
        expect(rWeird.res.statusCode).toBe(403);
        expect(rWeird.res.body.code).toBe('ERR_SIGNING_KEY_UNRECOGNIZED_STATUS');
        expect(rWeird.pdfCalls).toBe(0);

        // 3. Invalid nested signature & missing nested ticket -> fail closed, NO fallback, ZERO PDF calls
        const malformed = makeTicket('v2', k2);
        malformed.serverSignature = '0'.repeat(64);
        const rMalformed = await invokePdf({
          ticketObj: makeEnclosingEvidence(malformed),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rMalformed.res.statusCode).toBe(403);
        expect(rMalformed.res.body.code).toBe('ERR_INVALID_EMBEDDED_EVIDENCE_TICKET');
        expect(rMalformed.pdfCalls).toBe(0);

        const rNullNested = await invokePdf({
          ticketObj: makeEnclosingEvidence(null, 'TICKET-NULL-NESTED'),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rNullNested.res.statusCode).toBe(403);
        expect(rNullNested.res.body.code).toBe('ERR_INVALID_EMBEDDED_EVIDENCE_TICKET');
        expect(rNullNested.pdfCalls).toBe(0);

        const rOmittedNested = await invokePdf({
          ticketObj: makeEnclosingEvidence(undefined, 'TICKET-OMITTED-NESTED'),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rOmittedNested.res.statusCode).toBe(403);
        expect(rOmittedNested.res.body.code).toBe('ERR_INVALID_EMBEDDED_EVIDENCE_TICKET');
        expect(rOmittedNested.pdfCalls).toBe(0);

        // 4. Missing, empty, non-string, or mismatched parent/nested verificationTicketId -> fail closed, ZERO PDF calls
        const rMissingParentId = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v2', k2), Symbol.for('OMIT_PARENT_ID')),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rMissingParentId.res.statusCode).toBe(403);
        expect(rMissingParentId.res.body.code).toBe('ERR_EMBEDDED_TICKET_ID_MISMATCH');
        expect(rMissingParentId.pdfCalls).toBe(0);

        const rEmptyParentId = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v2', k2), '   '),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rEmptyParentId.res.statusCode).toBe(403);
        expect(rEmptyParentId.res.body.code).toBe('ERR_EMBEDDED_TICKET_ID_MISMATCH');
        expect(rEmptyParentId.pdfCalls).toBe(0);

        const rNonStringParentId = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v2', k2), 123456),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rNonStringParentId.res.statusCode).toBe(403);
        expect(rNonStringParentId.res.body.code).toBe('ERR_EMBEDDED_TICKET_ID_MISMATCH');
        expect(rNonStringParentId.pdfCalls).toBe(0);

        const rIdMismatch = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v2', k2), 'TICKET-DIFFERENT-999'),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'ACTIVE_SIGN_AND_VERIFY' } }
        });
        expect(rIdMismatch.res.statusCode).toBe(403);
        expect(rIdMismatch.res.body.code).toBe('ERR_EMBEDDED_TICKET_ID_MISMATCH');
        expect(rIdMismatch.pdfCalls).toBe(0);

        // 5. Revoked key on nested ticket
        const rRevoked = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v2', k2)),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' }, v2: { status: 'COMPROMISED_REVOKED' } }
        });
        expect(rRevoked.res.statusCode).toBe(403);
        expect(rRevoked.res.body.code).toBe('ERR_SIGNING_KEY_REVOKED');
        expect(rRevoked.pdfCalls).toBe(0);

        // 6. Firestore failure reading key status -> 503 fail closed
        const rDbFail = await invokePdf({
          ticketObj: makeEnclosingEvidence(makeTicket('v2', k2)),
          keyDocs: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } },
          throwKeyReadErr: true
        });
        expect(rDbFail.res.statusCode).toBe(503);
        expect(rDbFail.res.body.code).toBe('ERR_KEY_REVOCATION_STORE_UNAVAILABLE');
        expect(rDbFail.pdfCalls).toBe(0);
      } finally {
        if (prevRing !== undefined) process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = prevRing;
        else delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
      }
    }, 20000);

    it('§11-F6: PREVIEW and PRODUCTION fail closed on missing/invalid key-ring, unversioned v1 fallback, and unseeded Firestore key docs while preserving LOCAL_EMULATOR and ISOLATED_UNIT_TEST', async () => {
      const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');
      const verifyDownloadMod = require('../../api/verify-download.js');
      const verifyDownloadHandler = verifyDownloadMod.default || verifyDownloadMod;
      const generatePdfHandler = require('../../api/generate-pdf.js');
      const { computeSha256 } = engine;

      const savedEnv = {
        VERCEL_ENV: process.env.VERCEL_ENV,
        FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
        GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
        FUNCTION_TARGET: process.env.FUNCTION_TARGET,
        SMARTWILL_EVIDENCE_SIGNING_KEYS: process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS,
        SMARTWILL_EVIDENCE_SIGNING_KEY: process.env.SMARTWILL_EVIDENCE_SIGNING_KEY
      };

      const uid = 'u-f6-1';
      const willId = 'w-f6-1';
      const orderId = 'ORD_F6_1';
      const evalId = 'eval-f6-1';
      const k1 = '1'.repeat(64);
      const k2 = '2'.repeat(64);
      const nowMs = Date.now();
      const retiredIso = new Date(nowMs - 5_000).toISOString();

      const makeSignedCtx = ({ keyVersion, secret, issuedAt = nowMs - 10_000 }) => {
        const claims = {
          version: 2,
          userId: uid,
          willId,
          purpose: 'PDF_ISSUANCE',
          issuedAt,
          expiresAt: issuedAt + 15 * 60 * 1000,
          snapshotHash: 'a'.repeat(64),
          jti: crypto.randomUUID(),
          canGenerateWill: true,
          orderId,
          evaluationId: evalId,
          ...(keyVersion ? { keyVersion } : {})
        };
        const signature = crypto
          .createHmac('sha256', secret)
          .update(engine.canonicalizeContextClaims(claims))
          .digest('hex');
        return { claims, signature, userId: uid, willId, purpose: 'PDF_ISSUANCE' };
      };

      const makeSignedTicket = ({ keyVersion, secret, verifiedAtMs = nowMs - 10_000 }) => {
        const t = {
          schemaVersion: 2,
          verificationTicketId: `TICKET-F6-${keyVersion || 'UNVER'}`,
          documentStorageId: `users/${uid}/wills/${willId}/evidence/deed.pdf`,
          evidenceId: 'ev-f6-1',
          userId: uid,
          willId,
          subjectId: 'Father',
          parcelId: 'P1',
          documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
          documentRef: 'REG-F6',
          issuingAuthority: 'Salcete Registrar',
          issueDate: '1960-01-01',
          verifiedParties: 'Father',
          serverComputedHash: 'a'.repeat(64),
          documentVersion: 1,
          storageGeneration: '1',
          claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
          statutoryFactEstablished: true,
          statutoryAttestation: { attestationId: 'ATT-F6', evidenceId: 'ev-f6-1' },
          reviewer: { verifiedBy: 'Adv F6', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/6/2020' },
          verifiedAt: new Date(verifiedAtMs).toISOString(),
          expiresAt: nowMs + 3600_000,
          ...(keyVersion ? { keyVersion } : {})
        };
        t.serverSignature = crypto
          .createHmac('sha256', secret)
          .update(engine.canonicalizeTicketPayload(t, 2))
          .digest('hex');
        return t;
      };

      const makeWillWithTicket = (ticket) => ({
        userId: uid,
        willId,
        hasNoCollationsDeclared: true,
        collations: [],
        hasNoLifetimeGiftsDeclared: true,
        lifetimeGifts: [],
        hasNoEnforceableDebtsDeclared: true,
        debts: [],
        personal: {
          fullName: 'Dr Joseph F6',
          fatherName: 'Antonio Fernandes',
          motherName: "Maria D'Souza",
          occupation: 'Medical Doctor',
          maritalStatus: 'Married',
          gender: 'Male',
          age: 62,
          dob: '1964-05-15',
          pob: 'Margao, Goa',
          fatherPob: 'Margao, Goa',
          motherPob: 'Margao, Goa',
          parentsPortugueseRegime: true,
          addressLine1: 'House No. 45/A, Borda',
          addressCity: 'Margao',
          addressState: 'Goa',
          pincode: '403601',
          clauseBEvidence: {
            documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
            evidenceId: 'ev-f6-1',
            documentStorageId: `users/${uid}/wills/${willId}/evidence/deed.pdf`,
            documentHash: 'a'.repeat(64),
            verificationTicketId: ticket.verificationTicketId,
            serverVerified: true,
            documentBytesSha256Verified: true,
            reviewerVerified: true,
            statutoryFactEstablished: true,
            serverVerificationTicket: ticket
          }
        },
        familyStructure: { children: [{ id: 'child_1', name: 'Kevin', age: 30, gender: 'MALE' }] },
        assets: [{
          id: 'a1',
          type: 'Property / Land',
          desc: 'Flat',
          ownershipType: 'INDIVIDUAL_SOLE_OWNERSHIP',
          ownershipPercentage: 100,
          value: 5000000,
          netValue: 5000000,
          titleDocType: 'REGISTERED_SALE_DEED',
          isDocumentVerified: true,
          registrationNumber: 'SAL-1234/2015',
          subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
          registrationDate: '2015-08-20',
          surveyNo: '45/2-A',
          details: {
            titleDocType: 'REGISTERED_SALE_DEED',
            registrationNumber: 'SAL-1234/2015',
            subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
            registrationDate: '2015-08-20',
            surveyNo: '45/2-A'
          },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }],
        beneficiaries: [{ id: 'b1', name: 'Kevin', relation: 'Son' }],
        executor: { name: 'Exec F6', relation: 'Family Advocate' },
        witnesses: [{ name: 'W1', address: 'Margao, Goa', idProof: 'Aadhaar' }, { name: 'W2', address: 'Margao, Goa', idProof: 'Passport' }]
      });

      const makeRes = () => ({
        statusCode: 200,
        body: null,
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
        send(b) { this.body = b; return this; },
        end() { return this; },
        setHeader() { return this; }
      });

      const buildDb = (willObj, keyDocs) => {
        const snapHash = computeSha256(Buffer.from(canonicalizeWillSnapshot(willObj), 'utf8'));
        const db = createInMemoryFirestore({
          orders: {
            [orderId]: {
              uid, willId, status: 'PAID', currency: 'INR',
              expectedAmount: 999, amount: 999, amount_paid: 999,
              cashfreeOrderId: orderId, cashfreeCustomerId: uid,
              paidAt: '2026-11-10T06:00:00.000Z', verifiedAt: '2026-11-10T06:00:01.000Z'
            }
          },
          wills: { [willId]: willObj },
          [`wills/${willId}/evaluations`]: {
            [evalId]: {
              evaluationId: evalId, userId: uid, willId, orderId, snapshotHash: snapHash,
              isProvisional: false, canGenerateWill: true, jurisdictionStatus: 'GOA_APPLICABLE',
              audit: { isExecutionReady: true, blockers: [] },
              inheritanceCalculation: {
                status: 'COMPLIANT', mathematicalStatus: 'COMPLIANT',
                matrimonialDetermination: {
                  authority: 'SERVER_AUTHORITATIVE', status: 'VERIFIED',
                  determinationId: 'DET-F6', regime: 'SEPARATION_OF_ASSETS',
                  antenuptialDeedRef: 'PACT-F6', verifiedAt: '2026-11-19T10:00:00.000Z',
                  evidenceRefs: [{ evidenceId: 'ev-f6-1', verificationId: 'VER-F6' }]
                },
                legitimeDescription: '1/2', statutoryLegitimeValue: 2500000, statutoryDisposableQuota: 2500000,
                section89ComputationBase: 5000000,
                itemizedAssets: [{ id: 'a1', desc: 'Flat', grossValue: 5000000, testatorPercentage: 100, testatorValue: 5000000, legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP', restrictions: [] }]
              }
            }
          },
          evidenceSigningKeys: keyDocs
        });
        return { db, snapHash };
      };

      const fakePdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

      try {
        for (const vercelTier of ['preview', 'production']) {
          delete process.env.FIRESTORE_EMULATOR_HOST;
          delete process.env.FUNCTION_TARGET;
          delete process.env.GCLOUD_PROJECT;
          process.env.VERCEL_ENV = vercelTier;
          process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = k1;

          const legacyTicketV1 = makeSignedTicket({ keyVersion: 'v1', secret: k1 });
          const legacyCtxV1 = makeSignedCtx({ keyVersion: 'v1', secret: k1 });
          const { db: unseededDb, snapHash } = buildDb(makeWillWithTicket(legacyTicketV1), {});
          const ctxMatchingSnap = (() => {
            const c = {
              claims: { ...legacyCtxV1.claims, snapshotHash: snapHash },
              signature: '',
              userId: uid,
              willId,
              purpose: 'PDF_ISSUANCE'
            };
            c.signature = crypto.createHmac('sha256', k1).update(engine.canonicalizeContextClaims(c.claims)).digest('hex');
            return c;
          })();

          // 1. Missing SMARTWILL_EVIDENCE_SIGNING_KEYS fails closed even if legacy v1 env secret is set & DB is unseeded
          delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
          expect(() => engine.getActiveEngineMintKey()).toThrow(/ERR_SIGNING_KEY_RING_REQUIRED/);
          await expect(engine.verifyCryptographicContextTokenDistributed(ctxMatchingSnap, 'PDF_ISSUANCE', { db: unseededDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_RING_REQUIRED/);
          await expect(engine.verifyTicketSignatureDistributed(legacyTicketV1, { db: unseededDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_RING_REQUIRED/);

          const rMissingRingVd = makeRes();
          await verifyDownloadHandler(
            { method: 'POST', headers: {}, body: { orderId, willId, snapshotHash: snapHash, pdfIssuanceToken: ctxMatchingSnap } },
            rMissingRingVd,
            { db: unseededDb, verifyAuth: async () => ({ uid }), skipRateLimit: true }
          );
          expect(rMissingRingVd.statusCode).toBe(403);
          expect(rMissingRingVd.body.authorized).toBe(false);

          let pdfCalls = 0;
          const rMissingRingGp = makeRes();
          await generatePdfHandler(
            { method: 'POST', headers: {}, body: { orderId, willId, snapshotHash: snapHash, pdfIssuanceToken: ctxMatchingSnap, language: 'en' } },
            rMissingRingGp,
            {
              db: unseededDb,
              verifyAuth: async () => ({ uid }),
              skipRateLimit: true,
              generatePdf: async () => { pdfCalls += 1; return { output: () => fakePdfBytes, getNumberOfPages: () => 1 }; }
            }
          );
          expect(rMissingRingGp.statusCode).toBe(403);
          expect(pdfCalls).toBe(0);

          // 2. Invalid SMARTWILL_EVIDENCE_SIGNING_KEYS ({}, malformed JSON, active v1) fail closed
          for (const badRing of ['{not-json', '{}', JSON.stringify({ v1: { secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' } })]) {
            process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = badRing;
            expect(() => engine.getActiveEngineMintKey()).toThrow(/ERR_SIGNING_KEY_RING_INVALID|ERR_LEGACY_KEY_CANNOT_BE_ACTIVE/);
            await expect(engine.verifyCryptographicContextTokenDistributed(ctxMatchingSnap, 'PDF_ISSUANCE', { db: unseededDb }))
              .rejects.toThrow(/ERR_SIGNING_KEY_RING_INVALID|ERR_LEGACY_KEY_CANNOT_BE_ACTIVE/);
            await expect(engine.verifyTicketSignatureDistributed(legacyTicketV1, { db: unseededDb }))
              .rejects.toThrow(/ERR_SIGNING_KEY_RING_INVALID|ERR_LEGACY_KEY_CANNOT_BE_ACTIVE/);
          }

          // 3. Valid key ring configured (v2 active, v1 retired), but unversioned token/ticket fails closed & unseeded Firestore key doc fails closed
          process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
            v1: { secret: k1, status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredIso },
            v2: { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
          });
          expect(engine.getActiveEngineMintKey().keyVersion).toBe('v2');

          const unversionedCtx = makeSignedCtx({ keyVersion: null, secret: k1 });
          const unversionedTicket = makeSignedTicket({ keyVersion: null, secret: k1 });
          await expect(engine.verifyCryptographicContextTokenDistributed(unversionedCtx, 'PDF_ISSUANCE', { db: unseededDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_MISSING/);
          await expect(engine.verifyTicketSignatureDistributed(unversionedTicket, { db: unseededDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_MISSING/);

          const v2Ticket = makeSignedTicket({ keyVersion: 'v2', secret: k2 });
          const { db: missingV2DocDb, snapHash: snapV2 } = buildDb(makeWillWithTicket(v2Ticket), {});
          const v2Ctx = (() => {
            const raw = makeSignedCtx({ keyVersion: 'v2', secret: k2 });
            raw.claims.snapshotHash = snapV2;
            raw.signature = crypto.createHmac('sha256', k2).update(engine.canonicalizeContextClaims(raw.claims)).digest('hex');
            return raw;
          })();
          await expect(engine.verifyCryptographicContextTokenDistributed(v2Ctx, 'PDF_ISSUANCE', { db: missingV2DocDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_MISSING/);
          await expect(engine.verifyTicketSignatureDistributed(v2Ticket, { db: missingV2DocDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_MISSING/);

          const rMissingDocGp = makeRes();
          await generatePdfHandler(
            { method: 'POST', headers: {}, body: { orderId, willId, snapshotHash: snapV2, pdfIssuanceToken: v2Ctx, language: 'en' } },
            rMissingDocGp,
            { db: missingV2DocDb, verifyAuth: async () => ({ uid }), skipRateLimit: true }
          );
          expect(rMissingDocGp.statusCode).toBe(403);
          expect(pdfCalls).toBe(0);

          // Also fail closed on unseeded Firestore v1 doc even when v1 is explicitly VERIFY_ONLY_RETIRED in env ring
          await expect(engine.verifyCryptographicContextTokenDistributed(ctxMatchingSnap, 'PDF_ISSUANCE', { db: unseededDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_MISSING/);
          await expect(engine.verifyTicketSignatureDistributed(legacyTicketV1, { db: unseededDb }))
            .rejects.toThrow(/ERR_SIGNING_KEY_MISSING/);

          // 4. Positive control: seeded active v2 + historical pre-retirement v1 verify cleanly through engine, verify-download, & generate-pdf
          const { db: seededDb } = buildDb(makeWillWithTicket(v2Ticket), {
            v1: { status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredIso },
            v2: { status: 'ACTIVE_SIGN_AND_VERIFY' }
          });
          expect((await engine.verifyCryptographicContextTokenDistributed(v2Ctx, 'PDF_ISSUANCE', { db: seededDb })).userId).toBe(uid);
          expect(await engine.verifyTicketSignatureDistributed(v2Ticket, { db: seededDb })).toBe(true);
          expect(await engine.verifyTicketSignatureDistributed(legacyTicketV1, { db: seededDb })).toBe(true);

          const postRetireV1Ticket = makeSignedTicket({ keyVersion: 'v1', secret: k1, verifiedAtMs: nowMs });
          await expect(engine.verifyTicketSignatureDistributed(postRetireV1Ticket, { db: seededDb }))
            .rejects.toThrow(/ERR_KEY_RETIRED_BEFORE_ISSUANCE/);

          const rPosVd = makeRes();
          await verifyDownloadHandler(
            { method: 'POST', headers: {}, body: { orderId, willId, snapshotHash: snapV2, pdfIssuanceToken: v2Ctx } },
            rPosVd,
            { db: seededDb, verifyAuth: async () => ({ uid }), skipRateLimit: true }
          );
          expect(rPosVd.statusCode).toBe(200);
          expect(rPosVd.body.authorized).toBe(true);

          const freshOrderDb = buildDb(makeWillWithTicket(v2Ticket), {
            v1: { status: 'VERIFY_ONLY_RETIRED', retiredAt: retiredIso },
            v2: { status: 'ACTIVE_SIGN_AND_VERIFY' }
          });
          const v2CtxForPdf = (() => {
            const raw = makeSignedCtx({ keyVersion: 'v2', secret: k2 });
            raw.claims.snapshotHash = freshOrderDb.snapHash;
            raw.signature = crypto.createHmac('sha256', k2).update(engine.canonicalizeContextClaims(raw.claims)).digest('hex');
            return raw;
          })();
          const rPosGp = makeRes();
          await generatePdfHandler(
            { method: 'POST', headers: {}, body: { orderId, willId, snapshotHash: freshOrderDb.snapHash, pdfIssuanceToken: v2CtxForPdf, language: 'en' } },
            rPosGp,
            {
              db: freshOrderDb.db,
              verifyAuth: async () => ({ uid }),
              skipRateLimit: true,
              generatePdf: async () => { pdfCalls += 1; return { output: () => fakePdfBytes, getNumberOfPages: () => 2 }; }
            }
          );
          expect(rPosGp.statusCode).toBe(200);
          expect(pdfCalls).toBe(1);

          // 5. Revoked v2 doc in Firestore fails closed across verify-download & generate-pdf
          const revokedDb = buildDb(makeWillWithTicket(v2Ticket), { v2: { status: 'COMPROMISED_REVOKED' } }).db;
          const rRevVd = makeRes();
          await verifyDownloadHandler(
            { method: 'POST', headers: {}, body: { orderId, willId, snapshotHash: freshOrderDb.snapHash, pdfIssuanceToken: v2CtxForPdf } },
            rRevVd,
            { db: revokedDb, verifyAuth: async () => ({ uid }), skipRateLimit: true }
          );
          expect(rRevVd.statusCode).toBe(403);
          expect(rRevVd.body.code).toBe('ERR_SIGNING_KEY_REVOKED');
        }

        // 6. Preserved compatibility: LOCAL_EMULATOR & ISOLATED_UNIT_TEST still allow unseeded single-key v1 when SMARTWILL_EVIDENCE_SIGNING_KEYS is unset, while rejecting COMPROMISED_REVOKED
        delete process.env.VERCEL_ENV;
        delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = k1;
        const emuUnversionedTicket = makeSignedTicket({ keyVersion: null, secret: k1 });
        const emuUnversionedCtx = makeSignedCtx({ keyVersion: null, secret: k1 });
        const emptyDb = createInMemoryFirestore({});

        process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
        expect((await engine.verifyCryptographicContextTokenDistributed(emuUnversionedCtx, 'PDF_ISSUANCE', { db: emptyDb })).userId).toBe(uid);
        expect(await engine.verifyTicketSignatureDistributed(emuUnversionedTicket, { db: emptyDb })).toBe(true);
        await expect(engine.verifyTicketSignatureDistributed(makeSignedTicket({ keyVersion: 'v2', secret: k2 }), { db: emptyDb }))
          .rejects.toThrow(/ERR_SIGNING_KEY_MISSING/);
        const emuRevokedV1Db = createInMemoryFirestore({ evidenceSigningKeys: { v1: { status: 'COMPROMISED_REVOKED' } } });
        await expect(engine.verifyTicketSignatureDistributed(emuUnversionedTicket, { db: emuRevokedV1Db }))
          .rejects.toThrow(/ERR_SIGNING_KEY_REVOKED/);

        delete process.env.FIRESTORE_EMULATOR_HOST;
        expect((await engine.verifyCryptographicContextTokenDistributed(emuUnversionedCtx, 'PDF_ISSUANCE', { db: emptyDb })).userId).toBe(uid);
        expect(await engine.verifyTicketSignatureDistributed(emuUnversionedTicket, { db: emptyDb })).toBe(true);
      } finally {
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v !== undefined) process.env[k] = v;
          else delete process.env[k];
        }
      }
    }, 30000);

    it('§11-F7: Enforces strict UTC calendar validation across ring/Firestore/sync paths, rejects duplicate normalized keyVersions, and rejects empty/whitespace status while defaulting status === undefined', async () => {
      const savedEnv = {
        VERCEL_ENV: process.env.VERCEL_ENV,
        FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
        GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
        FUNCTION_TARGET: process.env.FUNCTION_TARGET,
        SMARTWILL_EVIDENCE_SIGNING_KEYS: process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS,
        SMARTWILL_EVIDENCE_SIGNING_KEY: process.env.SMARTWILL_EVIDENCE_SIGNING_KEY
      };
      const k1 = '1'.repeat(64);
      const k2 = '2'.repeat(64);
      const k3 = '3'.repeat(64);
      const nowMs = Date.now();
      const impossibleDates = [
        '2026-02-31T00:00:00.000Z',
        '2025-02-29T00:00:00.000Z',
        '2026-04-31T00:00:00.000Z'
      ];
      const leapFeb29Iso = '2024-02-29T12:00:00.000Z';

      const makeSignedTicket = ({ keyVersion, secret, verifiedAtMs }) => {
        const t = {
          schemaVersion: 2,
          verificationTicketId: `TICKET-F7-${keyVersion}`,
          documentStorageId: 'users/u-f7/wills/w-f7/evidence/deed.pdf',
          evidenceId: 'ev-f7-1',
          userId: 'u-f7',
          willId: 'w-f7',
          subjectId: 'Father',
          parcelId: 'P1',
          documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
          documentRef: 'REG-F7',
          issuingAuthority: 'Salcete Registrar',
          issueDate: '1960-01-01',
          verifiedParties: 'Father',
          serverComputedHash: 'a'.repeat(64),
          documentVersion: 1,
          storageGeneration: '1',
          claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
          statutoryFactEstablished: true,
          statutoryAttestation: { attestationId: 'ATT-F7', evidenceId: 'ev-f7-1' },
          reviewer: { verifiedBy: 'Adv F7', reviewerRole: 'ADVOCATE', enrollmentNumber: 'GOA/7/2020' },
          verifiedAt: new Date(verifiedAtMs).toISOString(),
          expiresAt: nowMs + 3600_000,
          keyVersion
        };
        t.serverSignature = crypto
          .createHmac('sha256', secret)
          .update(engine.canonicalizeTicketPayload(t, 2))
          .digest('hex');
        return t;
      };

      try {
        for (const vercelTier of ['preview', 'production']) {
          delete process.env.FIRESTORE_EMULATOR_HOST;
          delete process.env.GCLOUD_PROJECT;
          delete process.env.FUNCTION_TARGET;
          delete process.env.SMARTWILL_EVIDENCE_SIGNING_KEY;
          process.env.VERCEL_ENV = vercelTier;

          // 1A. Negative strict UTC calendar checks in loadEngineSigningKeyRing()
          for (const badDate of impossibleDates) {
            process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
              v1: { secret: k1, status: 'VERIFY_ONLY_RETIRED', retiredAt: badDate },
              v2: { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
            });
            expect(() => engine.loadEngineSigningKeyRing()).toThrow(/ERR_MISSING_RETIREMENT_TIMESTAMP/);
            expect(() => engine.getActiveEngineMintKey()).toThrow(/ERR_MISSING_RETIREMENT_TIMESTAMP/);
            expect(() => engine.resolveVerificationKeyForClaims({ keyVersion: 'v1', issuedAt: Date.parse('2024-01-01T00:00:00.000Z') }))
              .toThrow(/ERR_MISSING_RETIREMENT_TIMESTAMP/);
          }

          // 1B. Negative strict UTC calendar checks in assertSigningKeyStateInFirestore()
          process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
            v1: { secret: k1, status: 'VERIFY_ONLY_RETIRED', retiredAt: leapFeb29Iso },
            v2: { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
          });
          for (const badDate of impossibleDates) {
            const badFsDb = createInMemoryFirestore({
              evidenceSigningKeys: {
                v1: { status: 'VERIFY_ONLY_RETIRED', retiredAt: badDate },
                v2: { status: 'ACTIVE_SIGN_AND_VERIFY' }
              }
            });
            await expect(engine.assertSigningKeyStateInFirestore('v1', {
              db: badFsDb,
              envMeta: { keyVersion: 'v1', status: 'VERIFY_ONLY_RETIRED', retiredAt: leapFeb29Iso },
              issuedAtMs: Date.parse('2024-02-28T00:00:00.000Z')
            })).rejects.toThrow(/ERR_MISSING_RETIREMENT_TIMESTAMP/);
            await expect(engine.assertSigningKeyStateInFirestore('v1', {
              db: createInMemoryFirestore({ evidenceSigningKeys: { v1: { status: 'ACTIVE_SIGN_AND_VERIFY' } } }),
              envMeta: { keyVersion: 'v1', status: 'VERIFY_ONLY_RETIRED', retiredAt: badDate },
              issuedAtMs: Date.parse('2024-02-28T00:00:00.000Z')
            })).rejects.toThrow(/ERR_MISSING_RETIREMENT_TIMESTAMP/);
          }

          // 1C. Positive valid leap-year February 29 in loadEngineSigningKeyRing(), assertSigningKeyStateInFirestore(), resolveVerificationKeyForClaims(), & distributed ticket check
          const leapDb = createInMemoryFirestore({
            evidenceSigningKeys: {
              v1: { status: 'VERIFY_ONLY_RETIRED', retiredAt: leapFeb29Iso },
              v2: { status: 'ACTIVE_SIGN_AND_VERIFY' }
            }
          });
          const ringLeap = engine.loadEngineSigningKeyRing();
          expect(ringLeap.get('v1').retiredAt).toBe(leapFeb29Iso);
          expect(engine.resolveVerificationKeyForClaims({ keyVersion: 'v1', issuedAt: Date.parse('2024-02-29T11:00:00.000Z') })).toBe(k1);
          await expect(engine.assertSigningKeyStateInFirestore('v1', {
            db: leapDb,
            envMeta: ringLeap.get('v1'),
            issuedAtMs: Date.parse('2024-02-29T11:00:00.000Z')
          })).resolves.toMatchObject({ retiredAt: leapFeb29Iso });
          expect(await engine.verifyTicketSignatureDistributed(
            makeSignedTicket({ keyVersion: 'v1', secret: k1, verifiedAtMs: Date.parse('2024-02-29T11:00:00.000Z') }),
            { db: leapDb }
          )).toBe(true);
          await expect(engine.verifyTicketSignatureDistributed(
            makeSignedTicket({ keyVersion: 'v1', secret: k1, verifiedAtMs: Date.parse('2024-02-29T12:00:01.000Z') }),
            { db: leapDb }
          )).rejects.toThrow(/ERR_KEY_RETIRED_BEFORE_ISSUANCE/);

          // 2. Duplicate normalized keyVersion rejection (earlier revoked/retired cannot be overwritten by later active, nor vice versa)
          const duplicatePayloads = [
            [
              { keyVersion: 'v2', secret: k1, status: 'COMPROMISED_REVOKED' },
              { keyVersion: 'v2', secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
            ],
            [
              { keyVersion: 'v2', secret: k1, status: 'VERIFY_ONLY_RETIRED', retiredAt: leapFeb29Iso },
              { keyVersion: 'v2', secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
            ],
            [
              { keyVersion: 'v2', secret: k1, status: 'ACTIVE_SIGN_AND_VERIFY' },
              { keyVersion: 'v2', secret: k2, status: 'VERIFY_ONLY_RETIRED', retiredAt: leapFeb29Iso }
            ],
            [
              { keyVersion: 'v2', secret: k1, status: 'COMPROMISED_REVOKED' },
              { keyVersion: ' v2 ', secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
            ],
            {
              v2: { secret: k1, status: 'COMPROMISED_REVOKED' },
              ' v2 ': { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' },
              v3: { secret: k3, status: 'ACTIVE_SIGN_AND_VERIFY' }
            }
          ];
          for (const dupPayload of duplicatePayloads) {
            process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify(dupPayload);
            expect(() => engine.loadEngineSigningKeyRing()).toThrow(/ERR_SIGNING_KEY_RING_INVALID: Duplicate signing key version 'v2'/);
          }

          // 3. Explicit invalid status (empty string / whitespace) rejected; omitted status defaults to ACTIVE_SIGN_AND_VERIFY
          for (const invalidStatusPayload of [
            { v2: { secret: k2, status: '' } },
            { v2: { secret: k2, status: '   ' } },
            [{ keyVersion: 'v2', secret: k2, status: '' }],
            [{ keyVersion: 'v2', secret: k2, status: '   ' }]
          ]) {
            process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify(invalidStatusPayload);
            expect(() => engine.loadEngineSigningKeyRing()).toThrow(/ERR_SIGNING_KEY_UNRECOGNIZED_STATUS/);
          }

          process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({ v2: { secret: k2 } });
          const defaultActive = engine.getActiveEngineMintKey();
          expect(defaultActive.keyVersion).toBe('v2');
          expect(defaultActive.status).toBe('ACTIVE_SIGN_AND_VERIFY');
          expect(defaultActive.secret).toBe(k2);
          process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({ v1: { secret: k1 } });
          expect(() => engine.loadEngineSigningKeyRing()).toThrow(/ERR_LEGACY_KEY_CANNOT_BE_ACTIVE/);
        }

        // Direct isolated check of resolveVerificationKeyForClaims() sync path with requireKeyRing=false
        delete process.env.VERCEL_ENV;
        delete process.env.FIRESTORE_EMULATOR_HOST;
        for (const badDate of impossibleDates) {
          process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
            v1: { secret: k1, status: 'VERIFY_ONLY_RETIRED', retiredAt: badDate },
            v2: { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
          });
          expect(() => engine.resolveVerificationKeyForClaims({ keyVersion: 'v1', issuedAt: Date.parse('2024-01-01T00:00:00.000Z') }))
            .toThrow(/ERR_MISSING_RETIREMENT_TIMESTAMP/);
        }
        process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
          v1: { secret: k1, status: 'VERIFY_ONLY_RETIRED', retiredAt: leapFeb29Iso },
          v2: { secret: k2, status: 'ACTIVE_SIGN_AND_VERIFY' }
        });
        expect(engine.resolveVerificationKeyForClaims({ keyVersion: 'v1', issuedAt: Date.parse('2024-02-29T12:00:00.000Z') })).toBe(k1);
        expect(() => engine.resolveVerificationKeyForClaims({ keyVersion: 'v1', issuedAt: Date.parse('2024-02-29T12:00:01.000Z') }))
          .toThrow(/ERR_KEY_RETIRED_BEFORE_ISSUANCE/);
      } finally {
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v !== undefined) process.env[k] = v;
          else delete process.env[k];
        }
      }
    }, 30000);
  });
});
