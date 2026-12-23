/**
 * tests/unit/previewReturnAndEvaluationContract.test.js
 *
 * Cross-boundary contract and regression tests for live staging issues:
 * 1. Step 1 -> Step 2 POST /api/evaluate-legal accepts initial store state
 *    by omitting strictly empty placeholder beneficiaries while still rejecting
 *    half-filled malformed beneficiaries fail-closed.
 * 2. Step 2 empty select titleDocType and Step 3 cleared guardian /
 *    representsChildId empty strings do not fail /api/evaluate-legal schema validation.
 * 3. Step 6 evaluateWillLegalCompliance re-evaluates when Step 2-5 payload changes
 *    or orderId is supplied instead of returning stale Step 1 cache.
 * 4. Encrypted localStorage draft (${deviceId}_${uid}) rehydrates after auth
 *    resolves on reload and Cashfree return (?order_id=...) lands directly on Step 6
 *    with unlocked post-payment UI.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { createEvaluateLegalHandler } from '../../api/evaluate-legal.js';
const { beneficiaryRecordSchema } = require('../../api/_lib/validation/willDataSchema.js');
const verifyPaymentHandler = require('../../api/verify-payment.js');
import { getDeviceId } from '../../js/services/draftSerializer.js';
import {
  evaluateWillLegalCompliance,
  prepareWillDataForEvaluation,
  invalidateLegalEvaluation
} from '../../js/services/legalCompliance.js';
import {
  resetState,
  getState,
  updateState,
  recordConsent,
  initStore,
  rehydrateDraftForUser,
  flushLocalDraftSave
} from '../../js/state/store.js';
import { initCloudSync, initUserSync } from '../../js/services/cloudSync.js';
import { getDraftMetadata, bindDraftToAuthenticatedUser, isProtectedLocalDraftPending } from '../../js/state/store.js';
import { saveDraft, loadDraft, getDraftCryptoProvenance } from '../../js/state/storage.js';
import { canRestoreCheckoutStep, initPaymentService } from '../../js/services/payment.js';
import { bindEvents, populatePersonalFields } from '../../js/events/bindings.js';
import { initWizardRenderer } from '../../js/wizard/renderer.js';
import { _resetAuthServiceForTesting } from '../../js/services/auth.js';

if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
}

function createEvalMockDb(initialWills = {}) {
  const wills = new Map(Object.entries(initialWills));
  const auditLogs = new Map();
  return {
    collection(name) {
      if (name === 'wills') {
        return {
          doc(id) {
            return {
              async get() {
                const data = wills.get(id);
                return { exists: Boolean(data), data: () => data };
              },
              async set(data, opts) {
                const prev = (opts && opts.merge && wills.get(id)) ? wills.get(id) : {};
                wills.set(id, { ...prev, ...JSON.parse(JSON.stringify(data)) });
              },
              collection() {
                return {
                  doc() {
                    return {
                      async get() { return { exists: false, data: () => null }; },
                      async create() {},
                      async set() {}
                    };
                  }
                };
              }
            };
          }
        };
      }
      if (name === 'auditLogs') {
        return {
          doc(id) {
            return {
              async create(data) { auditLogs.set(id, data); },
              async set(data) { auditLogs.set(id, data); }
            };
          }
        };
      }
      return {
        doc() {
          return {
            collection() {
              return {
                doc() {
                  return {
                    async get() { return { exists: false, data: () => null }; },
                    async set() {}
                  };
                }
              };
            }
          };
        }
      };
    }
  };
}

function buildAppCompatFirebaseMock(user) {
  const apps = [];
  const authInstance = {
    currentUser: user,
    getRedirectResult: vi.fn().mockResolvedValue(null),
    onAuthStateChanged: vi.fn((cb) => {
      Promise.resolve().then(() => cb(user));
      return vi.fn();
    })
  };
  const firebaseMock = {
    apps,
    initializeApp: vi.fn((cfg) => {
      const app = { name: '[DEFAULT]', options: { ...cfg } };
      apps.push(app);
      return app;
    }),
    app: vi.fn(() => apps[0]),
    auth: vi.fn(() => authInstance)
  };
  return { firebaseMock, authInstance };
}

function flushAsync(ms = 40) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe('Preview Return URL, Evaluation Payload Contract & Authenticated Draft Restore', () => {
  const originalFetch = global.fetch;
  const originalLocation = window.location;

  beforeEach(() => {
    _resetAuthServiceForTesting();
    resetState();
    invalidateLegalEvaluation();
    localStorage.clear();
    sessionStorage.clear();
    delete window.currentUser;
    delete window.SMARTWILL_FIREBASE_CONFIG;
    delete window.firebase;
    delete window.isPaymentUnlocked;
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = function () {};
    }
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  afterEach(() => {
    global.fetch = originalFetch;
    _resetAuthServiceForTesting();
    delete window.currentUser;
    delete window.SMARTWILL_FIREBASE_CONFIG;
    delete window.firebase;
    delete window.isPaymentUnlocked;
    if (window.location !== originalLocation) {
      delete window.location;
      window.location = originalLocation;
    }
    vi.restoreAllMocks();
  });

  it('Step 1 default placeholder beneficiary does not fail real /api/evaluate-legal schema validation', async () => {
    const uid = 'usr_step1_contract';
    const willId = `will-${uid}`;
    window.currentUser = { uid, email: 'kiran@example.com', getIdToken: async () => 'tok' };

    updateState({
      willId,
      userId: uid,
      currentStep: 1,
      personal: {
        fullName: 'Kiran Kumar Reddy',
        dob: '1982-08-15',
        gender: 'Male',
        religion: 'Hindu',
        addressState: 'Telangana',
        addressPincode: '500038',
        pob: 'Vijayawada, Andhra Pradesh',
        motherName: 'Padmavathi Reddy',
        occupation: 'Software Engineer',
        maritalStatus: 'MARRIED'
      }
      // Deliberately leave default store.js placeholder beneficiaries: [{ id: 1, name: '', relation: 'Spouse', ... }]
    });

    const mockDb = createEvalMockDb();
    const handler = createEvaluateLegalHandler({ db: mockDb, verifyAuth: async () => ({ uid }) });
    let capturedBody = null;

    global.fetch = async (url, opts = {}) => {
      if (String(url).includes('/api/evaluate-legal')) {
        capturedBody = JSON.parse(opts.body);
        const req = { method: 'POST', headers: {}, body: capturedBody, socket: { remoteAddress: '127.0.0.1' } };
        let statusCode = 200;
        let resBody = null;
        const res = {
          setHeader() {},
          status(code) { statusCode = code; return this; },
          json(data) { resBody = data; return this; },
          end() { return this; }
        };
        await handler(req, res);
        return { ok: statusCode >= 200 && statusCode < 300, status: statusCode, json: async () => resBody };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const result = await evaluateWillLegalCompliance({ willData: getState() });
    expect(result.success).toBe(true);
    expect(capturedBody.willData.beneficiaries).toEqual([]);
    // Original store state remains intact for Step 3 UI rendering
    expect(getState().beneficiaries).toHaveLength(1);
    expect(getState().legalEvaluationLifecycle.status).toBe('completed');
  });

  it('normalizes empty optional select/input strings (titleDocType, guardian, representsChildId) while failing closed on half-filled nameless beneficiary', async () => {
    const uid = 'usr_half_filled';
    const willId = `will-${uid}`;
    const mockDb = createEvalMockDb();
    const handler = createEvaluateLegalHandler({ db: mockDb, verifyAuth: async () => ({ uid }) });

    // Half-filled beneficiary (phone filled, name blank) must NOT be silently stripped
    const malformedPrepared = prepareWillDataForEvaluation({
      beneficiaries: [{ id: 1, name: '', relation: 'Spouse', phone: '9848012345', idType: '', idDigits: '' }]
    });
    expect(malformedPrepared.beneficiaries).toHaveLength(1);

    const badReq = {
      method: 'POST',
      headers: {},
      body: { willId, willData: malformedPrepared, saveBeforeEvaluate: true },
      socket: { remoteAddress: '127.0.0.1' }
    };
    let badStatus = 200;
    let badJson = null;
    await handler(badReq, {
      setHeader() {},
      status(c) { badStatus = c; return this; },
      json(d) { badJson = d; return this; },
      end() { return this; }
    });
    expect(badStatus).toBe(400);
    expect(badJson.error).toBe('Invalid willData payload.');

    // Property empty titleDocType "" + Beneficiary cleared guardian "" / representsChildId "" normalize cleanly
    const cleanPrepared = prepareWillDataForEvaluation({
      personal: { fullName: 'Kiran Kumar Reddy', pob: 'Vijayawada, Andhra Pradesh', religion: 'Hindu', maritalStatus: 'MARRIED' },
      assets: [{ id: 1, type: 'Property / Land', details: { titleDocType: '', locality: 'SR Nagar', city: 'Hyderabad' }, value: 6500000 }],
      beneficiaries: [{ id: 1, name: 'Ananya Reddy', relation: 'Daughter', guardian: '', representsChildId: '' }]
    });
    expect('titleDocType' in cleanPrepared.assets[0].details).toBe(false);
    expect('guardian' in cleanPrepared.beneficiaries[0]).toBe(false);
    expect('representsChildId' in cleanPrepared.beneficiaries[0]).toBe(false);

    let okStatus = 200;
    let okJson = null;
    await handler(
      { method: 'POST', headers: {}, body: { willId, willData: cleanPrepared, saveBeforeEvaluate: true }, socket: { remoteAddress: '127.0.0.1' } },
      { setHeader() {}, status(c) { okStatus = c; return this; }, json(d) { okJson = d; return this; }, end() { return this; } }
    );
    expect(okStatus).toBe(200);
    expect(okJson.success).toBe(true);
  });

  it('Step 6 re-evaluates freshly when orderId is supplied or Step 2-5 payload changes instead of returning stale Step 1 cache', async () => {
    const uid = 'usr_cache_refresh';
    const willId = `will-${uid}`;
    window.currentUser = { uid, email: 'kiran@example.com', getIdToken: async () => 'tok' };
    updateState({
      willId,
      userId: uid,
      personal: { fullName: 'Kiran Kumar Reddy', dob: '1982-08-15', gender: 'Male', religion: 'Hindu', pob: 'Vijayawada', motherName: 'Padma', occupation: 'Eng', maritalStatus: 'MARRIED' }
    });

    const calls = [];
    global.fetch = async (url, opts = {}) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          willId,
          canGenerateWill: Boolean(body.orderId),
          pdfIssuanceToken: body.orderId ? 'tok_fresh_step6' : null,
          snapshotHash: 'a'.repeat(64),
          jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
          legalEvaluationContext: { claims: { version: 3, purpose: 'LEGAL_EVALUATION', userId: uid, willId, snapshotHash: 'a'.repeat(64), expiresAt: Date.now() + 60000 }, signature: 'b'.repeat(64) }
        })
      };
    };

    const step1Res = await evaluateWillLegalCompliance({ willData: getState() });
    expect(step1Res.canGenerateWill).toBe(false);
    expect(calls).toHaveLength(1);

    // Same state without orderId hits cache
    await evaluateWillLegalCompliance({ willData: getState() });
    expect(calls).toHaveLength(1);

    // Legacy cached evaluation without payloadDigest MUST miss cache (never trust legacy cache without digest)
    const cachedWithoutDigest = { ...getState().legalEvaluation };
    delete cachedWithoutDigest.payloadDigest;
    updateState({ legalEvaluation: cachedWithoutDigest });
    await evaluateWillLegalCompliance({ willData: getState() });
    expect(calls).toHaveLength(2);

    // Changes in ancillary editable legal fields (notes, witnesses, residuary, matrimonial) must miss cache
    updateState({ notes: 'Specific burial instruction note' });
    await evaluateWillLegalCompliance({ willData: getState() });
    expect(calls).toHaveLength(3);

    updateState({ witnesses: [{ name: 'Witness One' }, { name: 'Witness Two' }] });
    await evaluateWillLegalCompliance({ willData: getState() });
    expect(calls).toHaveLength(4);

    // After filling Step 2-4 data, cache must miss
    updateState({
      assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI', last4: '7654' }, value: 850000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Lakshmi Reddy', relation: 'Spouse' }]
    });
    await evaluateWillLegalCompliance({ willData: getState() });
    expect(calls).toHaveLength(5);

    // Step 6 pdf.js passing orderId always gets fresh issuance check
    const step6Res = await evaluateWillLegalCompliance({ willData: getState(), orderId: 'SW_ORD_999' });
    expect(calls).toHaveLength(6);
    expect(step6Res.pdfIssuanceToken).toBe('tok_fresh_step6');
  });

  it('retains every schema-defined beneficiaryRecordSchema key, UI placeholder key, and passthrough key individually and fails closed in /api/evaluate-legal', async () => {
    const uid = 'usr_schema_fields';
    const willId = `will-${uid}`;
    const handler = createEvaluateLegalHandler({ db: createEvalMockDb(), verifyAuth: async () => ({ uid }) });

    // Assert dynamically against actual backend schema definition so newly added schema fields cannot drift silently
    expect(Object.keys(beneficiaryRecordSchema.shape).sort()).toEqual([
      'guardian',
      'id',
      'name',
      'relationship',
      'relationshipCode',
      'representsChildId',
      'share'
    ]);

    const invalidCases = [
      { label: 'schema id malformed object on nameless row', row: { id: { bad: 1 }, name: '' } },
      { label: 'schema name non-string integer on nameless row', row: { id: 1, name: 123 } },
      { label: 'schema relationship', row: { id: 1, name: '', relation: 'Spouse', relationship: 'Son' } },
      { label: 'schema relationshipCode', row: { id: 1, name: '', relation: 'Spouse', relationshipCode: 'SON' } },
      { label: 'schema representsChildId string', row: { id: 1, name: '', relation: 'Spouse', representsChildId: 'c1' } },
      { label: 'schema share positive', row: { id: 1, name: '', relation: 'Spouse', share: 50 } },
      { label: 'schema share zero', row: { id: 1, name: '', relation: 'Spouse', share: 0 } },
      { label: 'schema guardian', row: { id: 1, name: '', relation: 'Spouse', guardian: 'Ramesh Rao' } },
      { label: 'UI relation non-default', row: { id: 1, name: '', relation: 'Son' } },
      { label: 'UI phone', row: { id: 1, name: '', relation: 'Spouse', phone: '9848012345' } },
      { label: 'UI idType', row: { id: 1, name: '', relation: 'Spouse', idType: 'PAN Card' } },
      { label: 'UI idDigits', row: { id: 1, name: '', relation: 'Spouse', idDigits: '1234' } },
      { label: 'passthrough allocations object', row: { id: 1, name: '', relation: 'Spouse', allocations: { '1': 100 } } },
      { label: 'passthrough isMinor boolean', row: { id: 1, name: '', relation: 'Spouse', isMinor: true } },
      { label: 'passthrough custom key', row: { id: 1, name: '', relation: 'Spouse', customNote: 'retain me' } },
      { label: 'contradictory grandchild missing representsChildId', row: { id: 1, name: 'Aarav', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD' } }
    ];

    for (const testCase of invalidCases) {
      const prepared = prepareWillDataForEvaluation({
        personal: { fullName: 'Kiran Kumar Reddy', pob: 'Vijayawada', religion: 'Hindu', maritalStatus: 'MARRIED' },
        beneficiaries: [testCase.row]
      });
      expect(prepared.beneficiaries, `Expected row retained for ${testCase.label}`).toHaveLength(1);

      let statusCode = 200;
      let resBody = null;
      await handler(
        { method: 'POST', headers: {}, body: { willId, willData: prepared, saveBeforeEvaluate: true }, socket: { remoteAddress: '127.0.0.1' } },
        { setHeader() {}, status(c) { statusCode = c; return this; }, json(d) { resBody = d; return this; }, end() { return this; } }
      );
      expect(statusCode, `Expected HTTP 400 for ${testCase.label}`).toBe(400);
      expect(resBody.error).toBe('Invalid willData payload.');
    }
  });

  it('rehydrates user-keyed AES-GCM draft after Firebase Auth resolves on Cashfree return and unlocks Step 6 UI', async () => {
    const uid = 'usr_cashfree_return_01';
    recordConsent();
    window.currentUser = { uid, email: 'kiran@example.com', emailVerified: true, getIdToken: async () => 'tok_ret_01' };

    updateState({
      willId: `will-${uid}`,
      userId: uid,
      currentStep: 6,
      declarationAccepted: true,
      hasNoEnforceableDebtsDeclared: true,
      hasNoLifetimeGiftsDeclared: true,
      hasNoCollationsDeclared: true,
      personal: {
        fullName: 'Kiran Kumar Reddy',
        dob: '1982-08-15',
        gender: 'Male',
        religion: 'Hindu',
        addressState: 'Telangana',
        addressCity: 'Hyderabad',
        addressPincode: '500038',
        email: 'kiran@example.com',
        pob: 'Vijayawada',
        motherName: 'Padmavathi Reddy',
        occupation: 'Software Engineer',
        maritalStatus: 'MARRIED'
      },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI Savings', value: '850000', allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Lakshmi Reddy', relation: 'Spouse', phone: '9849012345' }],
      executor: { name: 'Suresh Babu Rao', relation: 'Brother' }
    });
    await flushLocalDraftSave();
    const persistedCiphertext = localStorage.getItem('smartwill_draft');
    expect(persistedCiphertext).toBeTruthy();

    // Simulate full browser reload returning from Cashfree Sandbox checkout on same origin
    delete window.currentUser;
    _resetAuthServiceForTesting();
    resetState();
    localStorage.setItem('smartwill_draft', persistedCiphertext);

    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div class="stepper-wrapper"><div class="stepper-track"></div><div id="progressBar"></div>
        <div class="step-item" data-step="1"><span class="step-number">1</span></div>
        <div class="step-item" data-step="6"><span class="step-number">6</span></div>
      </div>
      <div id="step1" class="wizard-step active"><input id="fullName" /><input id="email" /><input id="dpdpConsentCheckbox" type="checkbox" /><div class="address-section-box"></div></div>
      <div id="step2" class="wizard-step"><div id="assetsContainer"></div></div>
      <div id="step3" class="wizard-step"><div id="beneficiariesContainer"></div></div>
      <div id="step4" class="wizard-step"><div id="allocationContainer"></div></div>
      <div id="step5" class="wizard-step"><div id="willSummaryPreview"></div><input id="confirmCheckbox" type="checkbox" /></div>
      <div id="step6" class="wizard-step">
        <div id="prePaymentState"><button id="payNowBtn" type="button">Pay Now</button></div>
        <div id="postPaymentState" class="hidden"><span id="txnId"></span></div>
      </div>
      <button id="prevBtn" type="button"></button>
      <button id="nextBtn" type="button"></button>
    `;

    delete window.location;
    window.location = {
      hostname: 'smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app',
      pathname: '/app.html',
      search: '?order_id=SW_ORD_RET_99',
      hash: '',
      href: 'https://smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app/app.html?order_id=SW_ORD_RET_99'
    };
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

    // 1. Pre-auth initStore cannot decrypt ${deviceId}_${uid} yet, so pre-auth starts at Step 1
    await initStore();
    expect(getState().currentStep).toBe(1);
    expect(getState().personal.fullName).toBe('');

    const authUser = {
      uid,
      email: 'kiran@example.com',
      emailVerified: true,
      getIdToken: async () => 'tok_ret_99'
    };
    const { firebaseMock } = buildAppCompatFirebaseMock(authUser);
    window.firebase = firebaseMock;

    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/public-firebase-config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            apiKey: 'test-staging-firebase-web-key-placeholder',
            authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
            projectId: 'smartwill-india-staging-65a7f',
            appId: '1:123456789012:web:staging123',
            messagingSenderId: '123456789012'
          })
        };
      }
      if (String(url).includes('/api/verify-payment')) {
        const body = {
          order_id: 'SW_ORD_RET_99',
          status: 'PAID',
          is_paid: true,
          amount: 299
        };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body
        };
      }
      return { ok: false, status: 404, text: async () => '{}', json: async () => ({}) };
    });

    populatePersonalFields(getState());
    initWizardRenderer();
    bindEvents();

    // Wait deterministically for Firebase Auth listener -> PBKDF2 AES-GCM decrypt -> Step 6 unlock
    await vi.waitFor(() => {
      expect(getState().personal.fullName).toBe('Kiran Kumar Reddy');
      expect(document.getElementById('fullName').value).toBe('Kiran Kumar Reddy');
      expect(getState().currentStep).toBe(6);
      expect(document.getElementById('step6').classList.contains('active')).toBe(true);
      expect(document.getElementById('prePaymentState').classList.contains('hidden')).toBe(true);
      expect(document.getElementById('postPaymentState').classList.contains('hidden')).toBe(false);
      expect(document.getElementById('txnId').textContent).toBe('TXN_SW_D_RET_99');
      expect(window.isPaymentUnlocked).toBe(true);
    }, { timeout: 6000 });
  }, 10000);

  function buildFirestoreSnapshotMock(remoteDocData) {
    let snapshotCb = null;
    const setSpy = vi.fn().mockResolvedValue({});
    const docRef = {
      onSnapshot: vi.fn((onNext) => {
        snapshotCb = onNext;
        return vi.fn();
      }),
      set: setSpy
    };
    const db = {
      collection: vi.fn(() => ({
        doc: vi.fn(() => ({
          collection: vi.fn(() => ({
            doc: vi.fn(() => docRef)
          }))
        }))
      }))
    };
    return {
      db,
      setSpy,
      emitSnapshot(data = remoteDocData) {
        snapshotCb?.({ exists: Boolean(data), data: () => data });
      }
    };
  }

  function makeStep6Draft({ fullName, updatedAtClient, draftVersion, step = 6, userId = 'usr_race_01', executorName = 'Suresh Babu' }) {
    return {
      schemaVersion: 7,
      willId: `will-${userId}`,
      userId,
      currentStep: step,
      updatedAtClient,
      draftVersion,
      personal: { fullName, dob: '1980-05-10', religion: 'Hindu', pob: 'Hyderabad', maritalStatus: 'MARRIED' },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'HDFC SB', value: 500000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Spouse One', relation: 'Spouse', phone: '9848011122' }],
      executor: { name: executorName, relation: 'Brother' }
    };
  }

  it('resolves newer local encrypted draft over older cloud draft deterministically in BOTH arrival orders', async () => {
    const uid = 'usr_race_01';
    const user = { uid, email: 'kiran@example.com' };

    // Seed local encrypted draft at T=2000, V=4
    recordConsent();
    window.currentUser = user;
    updateState(makeStep6Draft({ fullName: 'Local Newer Draft', updatedAtClient: 2000, draftVersion: 4, userId: uid }), true);
    await flushLocalDraftSave();
    const encryptedLocal = localStorage.getItem('smartwill_draft');

    const olderCloud = makeStep6Draft({
      fullName: 'Cloud Older Draft',
      updatedAtClient: 1000,
      draftVersion: 2,
      step: 2,
      userId: uid
    });

    // Order A: Local rehydration finishes FIRST, then older Cloud snapshot arrives
    delete window.currentUser;
    resetState();
    localStorage.setItem('smartwill_draft', encryptedLocal);
    await initStore();
    const mockA = buildFirestoreSnapshotMock(olderCloud);
    initCloudSync(mockA.db);
    initUserSync(user);

    const localFirst = await rehydrateDraftForUser(user);
    expect(localFirst.restored).toBe(true);
    expect(getState().personal.fullName).toBe('Local Newer Draft');
    expect(getState().currentStep).toBe(6);

    mockA.emitSnapshot(olderCloud);
    expect(getState().personal.fullName).toBe('Local Newer Draft');
    expect(getState().currentStep).toBe(6);

    // Order B: Older Cloud snapshot arrives FIRST (while state starts pristine), then Local PBKDF2 decrypt resolves
    resetState();
    localStorage.setItem('smartwill_draft', encryptedLocal);
    await initStore();
    const mockB = buildFirestoreSnapshotMock(olderCloud);
    initCloudSync(mockB.db);
    initUserSync(user);

    mockB.emitSnapshot(olderCloud);
    expect(getState().personal.fullName).toBe('Cloud Older Draft');
    expect(getState().currentStep).toBe(2);

    const localSecond = await rehydrateDraftForUser(user);
    expect(localSecond.restored).toBe(true);
    expect(getState().personal.fullName).toBe('Local Newer Draft');
    expect(getState().currentStep).toBe(6);
  });

  it('resolves newer cloud draft over older local encrypted draft deterministically in BOTH arrival orders', async () => {
    const uid = 'usr_race_02';
    const user = { uid, email: 'kiran@example.com' };

    recordConsent();
    window.currentUser = user;
    updateState(makeStep6Draft({ fullName: 'Local Stale Draft', updatedAtClient: 2000, draftVersion: 4, step: 3, userId: uid }), true);
    await flushLocalDraftSave();
    const encryptedStaleLocal = localStorage.getItem('smartwill_draft');

    const newerCloud = makeStep6Draft({
      fullName: 'Cloud Authoritative Draft',
      updatedAtClient: 3000,
      draftVersion: 6,
      step: 6,
      userId: uid
    });

    // Order A: Local finishes first, then newer Cloud supersedes it
    delete window.currentUser;
    resetState();
    localStorage.setItem('smartwill_draft', encryptedStaleLocal);
    await initStore();
    const mockA = buildFirestoreSnapshotMock(newerCloud);
    initCloudSync(mockA.db);
    initUserSync(user);

    await rehydrateDraftForUser(user);
    expect(getState().personal.fullName).toBe('Local Stale Draft');

    mockA.emitSnapshot(newerCloud);
    expect(getState().personal.fullName).toBe('Cloud Authoritative Draft');
    expect(getState().currentStep).toBe(6);

    // Order B: Newer Cloud arrives first, then stale Local decrypt stands down
    resetState();
    localStorage.setItem('smartwill_draft', encryptedStaleLocal);
    await initStore();
    const mockB = buildFirestoreSnapshotMock(newerCloud);
    initCloudSync(mockB.db);
    initUserSync(user);

    mockB.emitSnapshot(newerCloud);
    expect(getState().personal.fullName).toBe('Cloud Authoritative Draft');

    const localLost = await rehydrateDraftForUser(user);
    expect(localLost.restored).toBe(false);
    expect(getState().personal.fullName).toBe('Cloud Authoritative Draft');
    expect(getState().currentStep).toBe(6);
  });

  it('preserves live in-flight user edits when local decrypt and older cloud snapshot finish mid-edit', async () => {
    const uid = 'usr_live_edit';
    const user = { uid, email: 'kiran@example.com' };

    recordConsent();
    window.currentUser = user;
    updateState(makeStep6Draft({ fullName: 'Old Saved Draft', updatedAtClient: 1500, draftVersion: 3, userId: uid }), true);
    await flushLocalDraftSave();
    const encryptedOld = localStorage.getItem('smartwill_draft');

    delete window.currentUser;
    resetState();
    localStorage.setItem('smartwill_draft', encryptedOld);
    await initStore();
    const cloudMock = buildFirestoreSnapshotMock();
    initCloudSync(cloudMock.db);
    initUserSync(user);

    // Launch PBKDF2 local restore and immediately perform a live user edit mid-flight
    const pendingRehydrate = rehydrateDraftForUser(user);
    updateState({ personal: { fullName: 'Live User Typed Name' } });

    const res = await pendingRehydrate;
    expect(res.restored).toBe(false);
    expect(getState().personal.fullName).toBe('Live User Typed Name');

    // Older cloud snapshot arriving next also fails to clobber active in-session edit
    cloudMock.emitSnapshot(makeStep6Draft({ fullName: 'Older Cloud Snap', updatedAtClient: 1500, draftVersion: 4, userId: uid }));
    expect(getState().personal.fullName).toBe('Live User Typed Name');
  });

  it('blocks WizardController.restoreDraft(6) on incomplete, blank, or cross-user drafts on Cashfree return', async () => {
    const uid = 'usr_step6_gate';
    const user = { uid, email: 'kiran@example.com', getIdToken: async () => 'tok_gate' };

    expect(canRestoreCheckoutStep(null, user)).toBe(false);
    expect(canRestoreCheckoutStep(makeStep6Draft({ fullName: 'Ok', updatedAtClient: 1000, draftVersion: 1, step: 4, userId: uid }), user)).toBe(false);
    expect(canRestoreCheckoutStep(makeStep6Draft({ fullName: '', updatedAtClient: 1000, draftVersion: 1, step: 6, userId: uid }), user)).toBe(false);
    expect(canRestoreCheckoutStep(makeStep6Draft({ fullName: 'Ok', updatedAtClient: 1000, draftVersion: 1, step: 6, userId: uid, executorName: '' }), user)).toBe(false);
    expect(canRestoreCheckoutStep(makeStep6Draft({ fullName: 'Ok', updatedAtClient: 1000, draftVersion: 1, step: 6, userId: 'other_user' }), user)).toBe(false);
    const { userId: _omittedUid, ...missingUidDraft } = makeStep6Draft({ fullName: 'Ok', updatedAtClient: 1000, draftVersion: 1, step: 6, userId: uid });
    expect(canRestoreCheckoutStep(missingUidDraft, user)).toBe(false);
    expect(canRestoreCheckoutStep({ ...missingUidDraft, userId: '' }, user)).toBe(false);
    expect(canRestoreCheckoutStep({ ...missingUidDraft, userId: null }, user)).toBe(false);
    expect(canRestoreCheckoutStep(makeStep6Draft({ fullName: 'Ok', updatedAtClient: 1000, draftVersion: 1, step: 6, userId: uid }), user)).toBe(true);

    // Seed an INCOMPLETE Step 4 draft and return with ?order_id=...
    recordConsent();
    window.currentUser = user;
    updateState(makeStep6Draft({ fullName: 'Step Four Incomplete', updatedAtClient: 2000, draftVersion: 2, step: 4, userId: uid }), true);
    await flushLocalDraftSave();
    const encryptedStep4 = localStorage.getItem('smartwill_draft');

    delete window.currentUser;
    resetState();
    localStorage.setItem('smartwill_draft', encryptedStep4);
    await initStore();

    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div id="step1" class="wizard-step active"></div>
      <div id="step4" class="wizard-step"></div>
      <div id="step6" class="wizard-step"><div id="prePaymentState"></div><div id="postPaymentState" class="hidden"><span id="txnId"></span></div></div>
    `;
    delete window.location;
    window.location = {
      hostname: 'smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app',
      pathname: '/app.html',
      search: '?order_id=SW_ORD_GATE_01',
      hash: '',
      href: 'https://smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app/app.html?order_id=SW_ORD_GATE_01'
    };
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

    const { firebaseMock } = buildAppCompatFirebaseMock(user);
    window.firebase = firebaseMock;
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/public-firebase-config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            apiKey: 'test-staging-firebase-web-key-placeholder',
            authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
            projectId: 'smartwill-india-staging-65a7f',
            appId: '1:123456789012:web:staging123',
            messagingSenderId: '123456789012'
          })
        };
      }
      if (String(url).includes('/api/verify-payment')) {
        const body = { order_id: 'SW_ORD_GATE_01', status: 'PENDING', is_paid: false };
        return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
      }
      return { ok: false, status: 404, text: async () => '{}', json: async () => ({}) };
    });

    initWizardRenderer();
    initPaymentService();

    await vi.waitFor(() => {
      expect(getState().personal.fullName).toBe('Step Four Incomplete');
    }, { timeout: 3000 });

    // Must remain at Step 4 and NEVER jump to Step 6 on an incomplete draft
    expect(getState().currentStep).toBe(4);
    expect(document.getElementById('step6').classList.contains('active')).toBe(false);
  });

  it('handles delayed async multi-snapshot ordering and user edit between Restore 1 completing and Restore 2 finishing', async () => {
    const uid = 'usr_async_snapshots';
    const user = { uid, email: 'kiran@example.com' };

    recordConsent();
    window.currentUser = user;
    updateState(makeStep6Draft({ fullName: 'Local Async Draft', updatedAtClient: 2000, draftVersion: 4, userId: uid }), true);
    await flushLocalDraftSave();
    const encryptedLocal = localStorage.getItem('smartwill_draft');

    // Scenario A: Delayed async Cloud #1 (stale T=1500) loses to Local (T=2000), then delayed async Cloud #2 (T=3000) supersedes cleanly
    delete window.currentUser;
    resetState();
    localStorage.setItem('smartwill_draft', encryptedLocal);
    await initStore();
    const mockA = buildFirestoreSnapshotMock();
    initCloudSync(mockA.db);
    initUserSync(user);

    await rehydrateDraftForUser(user);
    expect(getState().personal.fullName).toBe('Local Async Draft');

    await new Promise(r => setTimeout(() => {
      mockA.emitSnapshot(makeStep6Draft({ fullName: 'Delayed Snap One Stale', updatedAtClient: 1500, draftVersion: 3, step: 2, userId: uid }));
      r();
    }, 20));
    expect(getState().personal.fullName).toBe('Local Async Draft');
    expect(getState().currentStep).toBe(6);

    await new Promise(r => setTimeout(() => {
      mockA.emitSnapshot(makeStep6Draft({ fullName: 'Delayed Snap Two Newer', updatedAtClient: 3000, draftVersion: 6, step: 6, userId: uid }));
      r();
    }, 20));
    expect(getState().personal.fullName).toBe('Delayed Snap Two Newer');

    // Scenario B: User edits AFTER Restore 1 completes (Cloud #1 T=1000), BEFORE in-flight PBKDF2 Local (T=2000) & delayed Cloud #2 (T=2500) finish
    resetState();
    localStorage.setItem('smartwill_draft', encryptedLocal);
    await initStore();
    const mockB = buildFirestoreSnapshotMock();
    initCloudSync(mockB.db);
    initUserSync(user);

    // 1. Restore #1 completes asynchronously
    await new Promise(r => setTimeout(() => {
      mockB.emitSnapshot(makeStep6Draft({ fullName: 'First Restore Cloud', updatedAtClient: 1000, draftVersion: 2, step: 2, userId: uid }));
      r();
    }, 10));
    expect(getState().personal.fullName).toBe('First Restore Cloud');

    // 2. Launch Restore #2 (async PBKDF2 local decrypt) AND simulate delayed Cloud #2 arriving after user edits
    const pendingRestore2 = rehydrateDraftForUser(user);
    updateState({ personal: { fullName: 'User Edit Between Restores' } });

    const res2 = await pendingRestore2;
    expect(res2.restored).toBe(false);
    await new Promise(r => setTimeout(() => {
      mockB.emitSnapshot(makeStep6Draft({ fullName: 'Delayed Cloud Two Older Than Edit', updatedAtClient: 2500, draftVersion: 5, step: 4, userId: uid }));
      r();
    }, 15));

    expect(getState().personal.fullName).toBe('User Edit Between Restores');
  });

  it('preserves a live user edit made during an active delayed cloud write even when the delayed write echoes back with a later updatedAtServer', async () => {
    const uid = 'usr_delayed_write';
    const user = { uid, email: 'kiran@example.com' };
    const devId = getDeviceId();

    let snapshotCb = null;
    const pendingWrites = [];
    const docRef = {
      onSnapshot: vi.fn((cb) => {
        snapshotCb = cb;
        return vi.fn();
      }),
      set: vi.fn((payload) => new Promise((resolve) => {
        pendingWrites.push({ payload, resolve });
      }))
    };
    const db = {
      collection: vi.fn(() => ({
        doc: vi.fn(() => ({
          collection: vi.fn(() => ({
            doc: vi.fn(() => docRef)
          }))
        }))
      }))
    };

    recordConsent();
    window.currentUser = user;
    initCloudSync(db);
    initUserSync(user);

    // 1. User makes Edit #1 and flushes it into a delayed network write (in flight)
    updateState(makeStep6Draft({ fullName: 'First Queued Edit', updatedAtClient: undefined, draftVersion: undefined, userId: uid }));
    const edit1ClientTime = getState().updatedAtClient;
    const edit1Version = getState().draftVersion;

    const prevVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    try {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(pendingWrites).toHaveLength(1);

      // 2. BEFORE delayed cloud write completes, user enters Edit #2 locally
      updateState({ personal: { fullName: 'Live Edit During Cloud Write' } });
      expect(getState().personal.fullName).toBe('Live Edit During Cloud Write');
      expect(getState().draftVersion).toBeGreaterThan(edit1Version);

      // 3. Now delayed Edit #1 finishes writing and Firestore echoes it back from THIS device with skewed future updatedAtServer
      const echoedEdit1 = {
        ...pendingWrites[0].payload,
        deviceId: devId,
        updatedAtClient: edit1ClientTime,
        draftVersion: edit1Version,
        updatedAtServer: { toMillis: () => Date.now() + 60000 }
      };
      pendingWrites[0].resolve();
      await flushAsync(10);
      snapshotCb?.({ exists: true, data: () => echoedEdit1 });

      // Edit #2 MUST NOT be clobbered by Edit #1's delayed echo despite later updatedAtServer
      expect(getState().personal.fullName).toBe('Live Edit During Cloud Write');
    } finally {
      if (prevVisibility) {
        Object.defineProperty(document, 'visibilityState', prevVisibility);
      } else {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      }
    }
  });

  it('executes single combined Cashfree return E2E sequence (delayed older cloud vs newer local restore -> Step 6 UI -> real verify-payment handler -> unlocked UI)', async () => {
    const uid = 'usr_e2e_ret_01';
    const orderId = 'SW_ORD_E2E_01';
    const user = { uid, email: 'kiran@example.com', emailVerified: true, getIdToken: async () => 'tok_e2e_01' };

    recordConsent();
    window.currentUser = user;
    updateState(makeStep6Draft({ fullName: 'Kiran E2E Local Winner', updatedAtClient: 5000, draftVersion: 5, step: 6, userId: uid }), true);
    await flushLocalDraftSave();
    const persistedCiphertext = localStorage.getItem('smartwill_draft');

    // Mock Firestore supporting BOTH drafts/latest onSnapshot (older cloud T=1000) AND real orders/SW_ORD_E2E_01 transaction
    const orderStore = new Map([[orderId, {
      orderId,
      uid,
      willId: `will-${uid}`,
      status: 'PENDING',
      amount: 299,
      expectedAmount: 299,
      currency: 'INR'
    }]]);
    let snapshotCb = null;
    const draftDocRef = {
      onSnapshot: vi.fn((cb) => {
        snapshotCb = cb;
        setTimeout(() => cb({
          exists: true,
          data: () => makeStep6Draft({ fullName: 'Stale Cloud Should Lose', updatedAtClient: 1000, draftVersion: 1, step: 2, userId: uid })
        }), 5);
        return vi.fn();
      }),
      set: vi.fn().mockResolvedValue({})
    };
    const mockDb = {
      collection: vi.fn((col) => {
        if (col === 'orders') {
          return {
            doc: vi.fn((id) => ({
              async get() {
                const data = orderStore.get(id);
                return { exists: Boolean(data), data: () => data };
              },
              async update(patch) {
                orderStore.set(id, { ...orderStore.get(id), ...patch });
              }
            }))
          };
        }
        return {
          doc: vi.fn(() => ({
            async get() { return { exists: false, data: () => null }; },
            collection: vi.fn(() => ({
              doc: vi.fn(() => ({
                async get() { return { exists: false, data: () => null }; },
                onSnapshot: draftDocRef.onSnapshot,
                set: draftDocRef.set
              }))
            }))
          }))
        };
      }),
      runTransaction: vi.fn(async (fn) => fn({
        async get(ref) { return await ref.get(); },
        async update(ref, patch) { await ref.update(patch); },
        async set() {}
      }))
    };

    // Simulate reload back from Cashfree Gateway onto matching preview branch alias
    delete window.currentUser;
    _resetAuthServiceForTesting();
    resetState();
    localStorage.setItem('smartwill_draft', persistedCiphertext);

    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div class="stepper-wrapper"><div class="stepper-track"></div><div id="progressBar"></div>
        <div class="step-item" data-step="1"><span class="step-number">1</span></div>
        <div class="step-item" data-step="6"><span class="step-number">6</span></div>
      </div>
      <div id="step1" class="wizard-step active">
        <input id="fullName" /><input id="email" /><input id="dob" /><select id="govtIdType"><option value="PAN Card">PAN</option></select>
        <input id="dpdpConsentCheckbox" type="checkbox" /><div class="address-section-box"></div>
      </div>
      <div id="step2" class="wizard-step"><div id="assetsContainer"></div></div>
      <div id="step3" class="wizard-step"><div id="beneficiariesContainer"></div></div>
      <div id="step4" class="wizard-step"><div id="allocationContainer"></div></div>
      <div id="step5" class="wizard-step"><div id="willSummaryPreview"></div><input id="confirmCheckbox" type="checkbox" /></div>
      <div id="step6" class="wizard-step">
        <div id="prePaymentState"><button id="payNowBtn" type="button">Pay Now</button></div>
        <div id="postPaymentState" class="hidden"><span id="txnId"></span></div>
      </div>
      <button id="prevBtn" type="button"></button>
      <button id="nextBtn" type="button"></button>
    `;
    delete window.location;
    window.location = {
      hostname: 'smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app',
      pathname: '/app.html',
      search: `?order_id=${orderId}`,
      hash: '',
      href: `https://smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app/app.html?order_id=${orderId}`
    };
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

    await initStore();
    expect(getState().currentStep).toBe(1);

    const { firebaseMock } = buildAppCompatFirebaseMock(user);
    firebaseMock.firestore = vi.fn(() => mockDb);
    window.firebase = firebaseMock;

    global.fetch = vi.fn(async (url, opts = {}) => {
      if (String(url).includes('/api/public-firebase-config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            apiKey: 'test-staging-firebase-web-key-placeholder',
            authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
            projectId: 'smartwill-india-staging-65a7f',
            appId: '1:123456789012:web:staging123',
            messagingSenderId: '123456789012'
          })
        };
      }
      if (String(url).includes('/api/verify-payment')) {
        const req = {
          method: 'POST',
          headers: { origin: 'https://smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app' },
          body: JSON.parse(opts.body)
        };
        let statusCode = 200;
        let resBody = null;
        const res = {
          setHeader() {},
          status(c) { statusCode = c; return this; },
          json(d) { resBody = d; return this; },
          end() { return this; }
        };
        await verifyPaymentHandler(req, res, {
          db: mockDb,
          verifyAuth: async () => ({ uid, email: 'kiran@example.com' }),
          fetch: async () => ({
            ok: true,
            status: 200,
            json: async () => ({
              order_id: orderId,
              order_status: 'PAID',
              order_amount: 299,
              order_currency: 'INR',
              customer_details: { customer_id: uid }
            })
          }),
          cashfree: {
            env: {
              VERCEL_ENV: 'preview',
              VERCEL_GIT_COMMIT_REF: 'feature/wp44-preview-download-integration',
              CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
              CASHFREE_CLIENT_ID: 'TEST_APP_123456',
              CASHFREE_SECRET_KEY: 'test_secret_key'
            },
            baseUrl: 'https://sandbox.cashfree.com',
            appId: 'TEST_APP_123456',
            secretKey: 'test_secret_key'
          },
          skipRateLimit: true
        });
        return {
          ok: statusCode >= 200 && statusCode < 300,
          status: statusCode,
          text: async () => JSON.stringify(resBody),
          json: async () => resBody
        };
      }
      return { ok: false, status: 404, text: async () => '{}', json: async () => ({}) };
    });

    populatePersonalFields(getState());
    initWizardRenderer();
    bindEvents();

    await vi.waitFor(() => {
      expect(getState().personal.fullName).toBe('Kiran E2E Local Winner');
      expect(document.getElementById('fullName').value).toBe('Kiran E2E Local Winner');
      expect(document.getElementById('stage4PlaceOfBirth').value).toBe('Hyderabad');
      expect(getState().currentStep).toBe(6);
      expect(document.getElementById('step6').classList.contains('active')).toBe(true);
      expect(document.getElementById('prePaymentState').classList.contains('hidden')).toBe(true);
      expect(document.getElementById('postPaymentState').classList.contains('hidden')).toBe(false);
      expect(document.getElementById('txnId').textContent).toBe('TXN_SW_D_E2E_01');
      expect(window.isPaymentUnlocked).toBe(true);
      expect(orderStore.get(orderId).status).toBe('PAID');
    }, { timeout: 10000 });
  }, 15000);

  it('fails closed on unbound legacy device-key drafts (missing userId or forged userId without user key provenance) across storage, store, cloud sync, and Step 6 restore', async () => {
    const userB = { uid: 'usr_victim_b', email: 'victim_b@example.com' };

    // Case 1: Legacy device-only ciphertext with NO userId at all
    delete window.currentUser;
    const { userId: _omitUid, ...unboundLegacyDraft } = makeStep6Draft({
      fullName: 'Unbound Legacy User',
      updatedAtClient: 4000,
      draftVersion: 3,
      step: 6,
      userId: 'unused'
    });
    await saveDraft(unboundLegacyDraft);
    const legacyDeviceCiphertext = localStorage.getItem('smartwill_draft');
    expect(legacyDeviceCiphertext).toBeTruthy();

    resetState();
    recordConsent();
    localStorage.setItem('smartwill_draft', legacyDeviceCiphertext);
    await initStore();

    // Pre-auth initStore loads non-account draft as untrusted_legacy and must NOT claim any userId
    expect(getState().personal.fullName).toBe('Unbound Legacy User');
    expect(getState().userId).toBeUndefined();
    expect(getDraftMetadata().ownershipProof).toBe('untrusted_legacy');

    // Once userB signs in: local account rehydrate, cloud upload Safeguard 1, and Step 6 checkout gate MUST fail closed
    const rehydrateMissingUid = await rehydrateDraftForUser(userB);
    expect(rehydrateMissingUid.restored).toBe(false);
    expect(canRestoreCheckoutStep(getState(), userB)).toBe(false);

    const cloudMock = buildFirestoreSnapshotMock(null);
    initCloudSync(cloudMock.db);
    initUserSync(userB);
    cloudMock.emitSnapshot(null);
    await new Promise(r => setTimeout(r, 20));
    expect(cloudMock.setSpy).not.toHaveBeenCalled();

    // Case 2: Tampered legacy device-only ciphertext pretending userId === userB.uid inside JSON
    delete window.currentUser;
    resetState();
    recordConsent();
    const forgedLegacyDraft = { ...unboundLegacyDraft, userId: userB.uid };
    await saveDraft(forgedLegacyDraft);
    const forgedDeviceCiphertext = localStorage.getItem('smartwill_draft');

    // Verify storage provenance proves keyScope === 'device_legacy' (NOT 'user')
    const directLoaded = await loadDraft(userB.uid);
    expect(getDraftCryptoProvenance(directLoaded)).toEqual({ keyScope: 'device_legacy', authBoundUid: null });

    resetState();
    recordConsent();
    localStorage.setItem('smartwill_draft', forgedDeviceCiphertext);
    await initStore();
    expect(getState().userId).toBeUndefined();
    expect(getDraftMetadata().ownershipProof).toBe('untrusted_legacy');
    expect((await rehydrateDraftForUser(userB)).restored).toBe(false);
    expect(canRestoreCheckoutStep({ ...forgedLegacyDraft }, userB)).toBe(false);
  });

  it('blocks Step 6 UI jump on Cashfree ?order_id return when localStorage only has an unbound legacy draft, yet allows bound user-key checkout drafts', async () => {
    const userB = { uid: 'usr_return_bound_01', email: 'bound@example.com', emailVerified: true, getIdToken: async () => 'tok_bound_01' };

    // Part A: Seed unbound legacy deviceId-only Step 6 draft (missing userId)
    delete window.currentUser;
    const { userId: _omitUid, ...unboundLegacyDraft } = makeStep6Draft({
      fullName: 'Orphan Legacy Checkout',
      updatedAtClient: 6000,
      draftVersion: 4,
      step: 6,
      userId: 'unused'
    });
    await saveDraft(unboundLegacyDraft);
    const legacyCipher = localStorage.getItem('smartwill_draft');

    resetState();
    recordConsent();
    localStorage.setItem('smartwill_draft', legacyCipher);
    document.body.innerHTML = `
      <div id="toastNotification" class="toast-notification hidden"><div id="toastIcon"></div><p id="toastTitle"></p><p id="toastMessage"></p></div>
      <div class="stepper-wrapper"><div class="stepper-track"></div><div id="progressBar"></div>
        <div class="step-item" data-step="1"><span class="step-number">1</span></div>
        <div class="step-item" data-step="6"><span class="step-number">6</span></div>
      </div>
      <div id="step1" class="wizard-step active"><input id="fullName" /><input id="email" /><input id="dob" /><input id="dpdpConsentCheckbox" type="checkbox" /><div class="address-section-box"></div></div>
      <div id="step2" class="wizard-step"><div id="assetsContainer"></div></div>
      <div id="step3" class="wizard-step"><div id="beneficiariesContainer"></div></div>
      <div id="step4" class="wizard-step"><div id="allocationContainer"></div></div>
      <div id="step5" class="wizard-step"><div id="willSummaryPreview"></div><input id="confirmCheckbox" type="checkbox" /></div>
      <div id="step6" class="wizard-step"><div id="prePaymentState"><button id="payNowBtn" type="button">Pay Now</button></div><div id="postPaymentState" class="hidden"><span id="txnId"></span></div></div>
      <button id="prevBtn" type="button"></button><button id="nextBtn" type="button"></button>
    `;
    delete window.location;
    window.location = {
      hostname: 'smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app',
      pathname: '/app.html',
      search: '?order_id=SW_ORD_LEGACY_BLOCK_01',
      hash: '',
      href: 'https://smartwill-india-git-feature-wp44-preview-215869-smartwillindia.vercel.app/app.html?order_id=SW_ORD_LEGACY_BLOCK_01'
    };
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

    await initStore();
    // Unbound legacy drafts must NEVER pre-activate Step 6 checkout on startup
    expect(getState().currentStep).toBeLessThanOrEqual(5);
    window.currentUser = userB;
    let verifyCalled = false;
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/verify-payment')) {
        verifyCalled = true;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ is_paid: true, status: 'PAID' }),
          json: async () => ({ is_paid: true, status: 'PAID' })
        };
      }
      return { ok: false, status: 404, text: async () => '{}', json: async () => ({}) };
    });

    initWizardRenderer();
    initPaymentService();
    await vi.waitFor(() => {
      expect(verifyCalled).toBe(true);
    }, { timeout: 3000 });
    await new Promise(r => setTimeout(r, 30));

    // Must fail closed and keep Wizard off Step 6
    expect(canRestoreCheckoutStep(getState(), userB)).toBe(false);
    expect(getState().currentStep).toBeLessThanOrEqual(5);
    expect(document.getElementById('step6').classList.contains('active')).toBe(false);

    // CRITICAL INVARIANT: An untrusted_legacy draft MUST NEVER become account-bound via
    // subsequent auth, post-login updateState edits, bindDraftToAuthenticatedUser, flushLocalDraftSave, or Pay Now click.
    updateState({ personal: { fullName: 'Edited Unbound Legacy' }, currentStep: 6 });
    expect(getDraftMetadata().ownershipProof).toBe('untrusted_legacy');
    expect(getState().userId).toBeUndefined();
    expect(bindDraftToAuthenticatedUser(userB.uid)).toBe(false);
    expect(await flushLocalDraftSave(userB.uid)).toBe(false);
    expect(canRestoreCheckoutStep(getState(), userB)).toBe(false);

    // Wait for async updateState -> saveDraft queue: storage ciphertext MUST stay device_legacy, NEVER user-keyed
    const recheckedDisk = await loadDraft(userB.uid);
    expect(recheckedDisk).not.toBeNull();
    expect(getDraftCryptoProvenance(recheckedDisk)).toEqual({ keyScope: 'device_legacy', authBoundUid: null });
    expect(recheckedDisk.userId).toBeUndefined();

    // Clicking #payNowBtn while untrusted_legacy is active must abort fail-closed BEFORE /api/create-order
    const createOrderCallsBefore = global.fetch.mock.calls.filter(c => String(c[0]).includes('/api/create-order')).length;
    document.getElementById('payNowBtn').click();
    await vi.waitFor(() => {
      expect(document.getElementById('toastTitle').textContent).toContain('Draft Ownership Required');
    }, { timeout: 3000 });
    const createOrderCallsAfter = global.fetch.mock.calls.filter(c => String(c[0]).includes('/api/create-order')).length;
    expect(createOrderCallsAfter).toBe(createOrderCallsBefore);

    // Part B: Contrast with a fresh authenticated session draft (no untrusted_legacy origin):
    // bindDraftToAuthenticatedUser + flushLocalDraftSave(uid) produces provable user-keyed ownership.
    resetState();
    recordConsent();
    expect(getDraftMetadata().ownershipProof).toBe('none');
    window.currentUser = userB;
    updateState({
      currentStep: 6,
      personal: { fullName: 'Fresh Session User', dob: '1982-04-12', religion: 'Hindu', pob: 'Hyderabad', maritalStatus: 'MARRIED' },
      assets: [{ id: 1, type: 'Bank Account / FD', desc: 'SBI SB', value: 600000, allocations: [{ beneficiaryId: 1, percentage: 100 }] }],
      beneficiaries: [{ id: 1, name: 'Spouse Two', relation: 'Spouse', phone: '9848022233' }],
      executor: { name: 'Ramesh Rao', relation: 'Brother' }
    });
    expect(bindDraftToAuthenticatedUser(userB.uid)).toBe(true);
    expect(await flushLocalDraftSave(userB.uid)).toBe(true);
    const boundCipher = localStorage.getItem('smartwill_draft');

    delete window.currentUser;
    resetState();
    localStorage.setItem('smartwill_draft', boundCipher);
    await initStore();
    expect(getState().currentStep).toBe(1);

    const boundRestore = await rehydrateDraftForUser(userB);
    expect(boundRestore.restored).toBe(true);
    expect(getDraftMetadata().ownershipProof).toBe('local_user_key');
    expect(getState().userId).toBe(userB.uid);
    expect(canRestoreCheckoutStep(getState(), userB)).toBe(true);
  }, 15000);

  it('preserves unreadable user-keyed ciphertext across failed rehydration and subsequent edits until verified recovery or explicit resetState()', async () => {
    const userA = { uid: 'usr_owner_a_99', email: 'ownera@example.com' };
    const userB = { uid: 'usr_other_b_99', email: 'otherb@example.com' };

    // 1. Seed User A's encrypted user-keyed draft into localStorage
    recordConsent();
    window.currentUser = userA;
    updateState(makeStep6Draft({ fullName: 'Owner A Protected Draft', updatedAtClient: 9000, draftVersion: 7, userId: userA.uid }), true);
    expect(await flushLocalDraftSave(userA.uid)).toBe(true);
    const originalCiphertext = localStorage.getItem('smartwill_draft');
    expect(originalCiphertext).toBeTruthy();

    // 2. Reload pre-auth -> initStore() cannot decrypt -> guard is active
    delete window.currentUser;
    resetState();
    recordConsent();
    localStorage.setItem('smartwill_draft', originalCiphertext);
    await initStore();
    expect(isProtectedLocalDraftPending()).toBe(true);

    // 3. Wrong user (User B) authenticates and rehydrateDraftForUser fails
    window.currentUser = userB;
    const failedRehydrate = await rehydrateDraftForUser(userB);
    expect(failedRehydrate.restored).toBe(false);
    expect(isProtectedLocalDraftPending()).toBe(true);
    expect(localStorage.getItem('smartwill_draft')).toBe(originalCiphertext);

    // 4. Subsequent edits and flush attempts in User B's session MUST NOT overwrite User A's ciphertext
    updateState({ personal: { fullName: 'User B Subsequent Edit', dob: '1991-02-02' }, currentStep: 3 });
    expect(isProtectedLocalDraftPending()).toBe(true);
    expect(await flushLocalDraftSave(userB.uid)).toBe(false);
    // Drain storage queue by calling loadDraft(userB.uid) and confirm ciphertext on disk is byte-for-byte unchanged
    expect(await loadDraft(userB.uid)).toBeNull();
    expect(localStorage.getItem('smartwill_draft')).toBe(originalCiphertext);

    // 5. WITHOUT calling resetState(), owner User A signs into the SAME dirty session and recovers
    // their protected ciphertext cleanly, superseding User B's unpersisted in-memory edits.
    const rehydratedEvents = [];
    const onRehydrated = (e) => rehydratedEvents.push(e.detail?.state);
    window.addEventListener('smartwill_draft_rehydrated', onRehydrated);
    try {
      window.currentUser = userA;
      const sameSessionOwnerRestore = await rehydrateDraftForUser(userA);
      expect(sameSessionOwnerRestore.restored).toBe(true);
      expect(isProtectedLocalDraftPending()).toBe(false);
      expect(getState().personal.fullName).toBe('Owner A Protected Draft');
      expect(getState().currentStep).toBe(6);
      expect(getState().userId).toBe(userA.uid);
      expect(getDraftMetadata().ownershipProof).toBe('local_user_key');
      expect(getDraftMetadata().localEditsActive).toBe(false);
      expect(canRestoreCheckoutStep(getState(), userA)).toBe(true);
      expect(rehydratedEvents).toHaveLength(1);
      expect(await flushLocalDraftSave(userA.uid)).toBe(true);

      // Same-owner live edits after recovery still remain protected against re-rehydration
      updateState({ personal: { fullName: 'Owner A Newer Edit' } });
      expect((await rehydrateDraftForUser(userA)).restored).toBe(false);
      expect(getState().personal.fullName).toBe('Owner A Newer Edit');
    } finally {
      window.removeEventListener('smartwill_draft_rehydrated', onRehydrated);
    }

    // 6. Explicit start-fresh action (resetState) intentionally clears both guard and ciphertext
    delete window.currentUser;
    resetState();
    recordConsent();
    localStorage.setItem('smartwill_draft', originalCiphertext);
    await initStore();
    expect(isProtectedLocalDraftPending()).toBe(true);
    resetState();
    expect(isProtectedLocalDraftPending()).toBe(false);
    expect(localStorage.getItem('smartwill_draft')).toBeNull();
  });
});
