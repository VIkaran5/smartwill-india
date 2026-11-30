/**
 * Reproducible Gate A & Gate B Runtime Verification Suite for Stage 4.2C Phase 2 (v2.4)
 * Included directly in STAGE4_2C_PHASE2_V2_3_COMPLETE.patch so external reviewers can
 * independently reproduce all assertions after applying the patch to a clean snapshot extraction.
 *
 * Usage:
 *   node scripts/verify_stage4_2c_phase2_v2_4.cjs
 * Optional (with node_modules / NODE_PATH available for zod/firebase-admin handler tests):
 *   NODE_PATH=<path-to-node_modules> node scripts/verify_stage4_2c_phase2_v2_4.cjs
 */

'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

const {
  validateExecutionReadiness,
  validateNonGoaExecutionReadiness
} = require(path.join(REPO_ROOT, 'api/_lib/validation/executionReadinessValidator.js'));
const {
  verifyNonGoaReleaseGovernance,
  deterministicCanonicalJson,
  buildApprovalClaims,
  computeRendererSha256,
  NON_GOA_AUTHORIZED_REGIMES
} = require(path.join(REPO_ROOT, 'api/_lib/validation/releaseApprovalValidator.js'));

function buildBaseWill(overrides = {}) {
  return {
    personal: {
      fullName: 'Raghavendra Rao',
      dob: '1970-05-15',
      addressCity: 'Bengaluru',
      addressState: 'Karnataka',
      religion: 'Hindu',
      willExecutionDate: '2024-06-15',
      willExecutionPlace: 'Bengaluru, Karnataka',
      ...(overrides.personal || {})
    },
    assets: overrides.assets || [
      {
        id: 'asset-bank-1',
        type: 'Bank Account / FD',
        desc: 'HDFC Bank Savings Account ****1234',
        value: 2500000,
        ownershipPercentage: 100,
        allocations: overrides.allocations || [
          { beneficiaryId: 'ben-1', percentage: 100 }
        ]
      }
    ],
    beneficiaries: overrides.beneficiaries || [
      { id: 'ben-1', name: 'Ananya Rao', relation: 'Daughter', age: 25 }
    ],
    hasNoEnforceableDebtsDeclared: true,
    hasNoLifetimeGiftsDeclared: true,
    hasNoCollationsDeclared: true,
    witnesses: 'witnesses' in overrides ? overrides.witnesses : [
      { name: 'Suresh Kulkarni', age: 45 },
      { name: 'Meenakshi Iyer', age: 42 }
    ]
  };
}

function createSignedApprovalFixture({ keyPair, keyId, rendererSha256, overrides = {} }) {
  const approval = {
    approvalId: 'rel-non-goa-en-2026-v1',
    status: 'ACTIVE',
    scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
    rendererModule: 'js/services/pdfEnglish.js',
    rendererSha256,
    permittedRegimes: [...NON_GOA_AUTHORIZED_REGIMES],
    approvedByLegal: true,
    legalSignOff: {
      approved: true,
      approverUid: 'uid-legal-counsel-01',
      approverName: 'Adv. Priya Deshmukh',
      barEnrollmentNumber: 'MAH/4521/2012',
      writtenOpinionRef: 'LEGAL-OP-NON-GOA-2026-11',
      writtenOpinionSha256: 'a'.repeat(64),
      approvedAt: '2024-06-15T06:00:00.000Z'
    },
    approvedByProduct: true,
    productSignOff: {
      approved: true,
      approverUid: 'uid-product-owner-01',
      approverName: 'Vikram Nair',
      approverRole: 'PRODUCT_OWNER',
      releaseChecklistRef: 'PROD-REL-NON-GOA-2026-11',
      releaseChecklistSha256: 'b'.repeat(64),
      approvedAt: '2024-06-15T06:15:00.000Z'
    },
    validFrom: '2024-01-01T00:00:00.000Z',
    validUntil: '2028-12-31T23:59:59.000Z',
    keyAlgorithm: 'Ed25519',
    keyId,
    ...overrides
  };
  const canonical = deterministicCanonicalJson(buildApprovalClaims(approval));
  const signature = crypto
    .sign(null, Buffer.from(canonical, 'utf8'), keyPair.privateKey)
    .toString('hex');
  return { ...approval, signature };
}

function createMockDb(initial = {}) {
  const store = {
    releaseApprovals: new Map(Object.entries(initial.releaseApprovals || {})),
    releaseRevocations: new Map(Object.entries(initial.releaseRevocations || {})),
    wills: new Map(Object.entries(initial.wills || {})),
    orders: new Map(Object.entries(initial.orders || {})),
    evaluations: new Map(Object.entries(initial.evaluations || {})),
    issuances: new Map(Object.entries(initial.issuances || {})),
    _auditLogsMap: new Map(),
    auditLogs: []
  };

  const docObj = (col, id) => {
    const targetMap = () => {
      if (col === 'auditLogs') return store._auditLogsMap;
      if (!store[col]) store[col] = new Map();
      return store[col];
    };
    const getVal = () => targetMap().get(id);
    return {
      id,
      colName: col,
      get: async () => {
        const val = getVal();
        return { exists: Boolean(val), id, data: () => (val ? JSON.parse(JSON.stringify(val)) : undefined) };
      },
      create: async (val) => {
        const m = targetMap();
        if (m.has(id)) throw new Error('6 ALREADY_EXISTS');
        const copy = JSON.parse(JSON.stringify(val));
        m.set(id, copy);
        if (col === 'auditLogs') store.auditLogs.push(copy);
      },
      set: async (val) => {
        const copy = JSON.parse(JSON.stringify(val));
        targetMap().set(id, copy);
      },
      collection: (sub) => ({
        doc: (subId) => {
          const cid = subId || ('auto_' + Math.random().toString(36).slice(2));
          if (sub === 'evaluations') return docObj('evaluations', cid);
          if (sub === 'issuances') return docObj('issuances', `${id}_${cid}`);
          return {
            id: cid,
            colName: sub,
            get: async () => ({ exists: false, id: cid, data: () => undefined }),
            create: async (v) => { store.auditLogs.push({ willId: id, auditId: cid, ...v }); }
          };
        }
      })
    };
  };

  return {
    _store: store,
    collection: (col) => ({ doc: (id) => docObj(col, id) }),
    runTransaction: async (fn) => {
      const tx = {
        get: async (ref) => ref.get(),
        create: (ref, val) => {
          if (ref.colName === 'issuances') {
            if (store.issuances.has(ref.id)) throw new Error('ERR_TOKEN_ALREADY_CONSUMED');
            store.issuances.set(ref.id, JSON.parse(JSON.stringify(val)));
          } else {
            store.auditLogs.push({ id: ref.id, ...val });
          }
        }
      };
      return fn(tx);
    }
  };
}

function createMockReqRes(body, uid = 'user-1') {
  const headers = {};
  const res = {
    statusCode: 200,
    headers,
    body: null,
    pdfBuffer: null,
    setHeader(k, v) { headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(d) { this.body = d; return this; },
    send(b) { this.pdfBuffer = b; return this; },
    end(b) { if (b) this.pdfBuffer = b; return this; }
  };
  const req = { method: 'POST', headers: { authorization: 'Bearer test' }, body, socket: { remoteAddress: '127.0.0.1' } };
  return { req, res, uid };
}

async function run() {
  let corePassed = 0;
  let handlerPassed = 0;

  const check = (name, fn) => {
    fn();
    corePassed += 1;
    console.log(`PASS [CORE]: ${name}`);
  };
  const checkAsync = async (name, fn) => {
    await fn();
    corePassed += 1;
    console.log(`PASS [CORE]: ${name}`);
  };

  // ── Part A: Core Gate A & Gate B Runtime Checks (No external node_modules required) ──
  check('W1: undefined witnesses rejected with ERR_INSUFFICIENT_WITNESSES', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: undefined }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_INSUFFICIENT_WITNESSES');
  });

  check('W2: empty [] witnesses rejected with ERR_INSUFFICIENT_WITNESSES', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: [] }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_INSUFFICIENT_WITNESSES');
  });

  check('W3: single witness rejected with ERR_INSUFFICIENT_WITNESSES', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: [{ name: 'Suresh Kulkarni', age: 45 }] }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_INSUFFICIENT_WITNESSES');
  });

  check('W4: non-array witnesses rejected with ERR_WITNESSES_MALFORMED', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: 'invalid' }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_WITNESSES_MALFORMED');
  });

  check('W5: placeholder witness rejected with ERR_WITNESSES_MALFORMED', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: [{ name: 'n/a' }, { name: 'Meenakshi Iyer' }] }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_WITNESSES_MALFORMED');
  });

  check('W6: testator self-witness rejected with ERR_TESTATOR_AS_WITNESS', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: [{ name: 'Raghavendra Rao' }, { name: 'Meenakshi Iyer' }] }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_TESTATOR_AS_WITNESS');
  });

  check('W7: duplicate witness rejected with ERR_DUPLICATE_WITNESS', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: [{ name: 'Suresh Kulkarni' }, { name: 'suresh kulkarni' }] }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_DUPLICATE_WITNESS');
  });

  check('W8: minor witness rejected with ERR_WITNESS_INCOMPETENT', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({ witnesses: [{ name: 'Suresh Kulkarni', age: 17 }, { name: 'Meenakshi Iyer', age: 40 }] }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_WITNESS_INCOMPETENT');
  });

  check('W9: 2 distinct adult witnesses pass for HINDU and CHRISTIAN_CIVIL', () => {
    assert.equal(validateNonGoaExecutionReadiness(buildBaseWill(), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c) (Post-1927 Will outside Clauses (a) & (b))', scheduleIIIApplicable: true }
    }).isValid, true);
    assert.equal(validateNonGoaExecutionReadiness(buildBaseWill({ personal: { religion: 'Christian' } }), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE', personalLaw: { regime: 'CHRISTIAN_CIVIL' }
    }).isValid, true);
  });

  check('W10: Goa validator non-regression (null calc still ERR_MISSING_AUTHORITATIVE_CALCULATION)', () => {
    const r = validateExecutionReadiness({ hasNoCollationsDeclared: true, hasNoLifetimeGiftsDeclared: true }, null, {});
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_MISSING_AUTHORITATIVE_CALCULATION');
  });

  check('W11: future willExecutionDate rejected fail-closed with ERR_MISSING_OR_INVALID_EXECUTION_DATE', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill({
      personal: { willExecutionDate: '2099-01-01' }
    }), {
      referenceDate: '2026-11-30',
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c)', scheduleIIIApplicable: true }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_MISSING_OR_INVALID_EXECUTION_DATE');
  });

  check('W12: under-18 minor testator CANNOT pass via future willExecutionDate (both future execDate and evalDate age enforced)', () => {
    const minorFuture = validateNonGoaExecutionReadiness(buildBaseWill({
      personal: { dob: '2010-05-15', willExecutionDate: '2030-06-01' }
    }), {
      referenceDate: '2026-11-30',
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      personalLaw: { regime: 'HINDU', section57Clause: 'Section 57(c)', scheduleIIIApplicable: true }
    });
    assert.equal(minorFuture.isValid, false);
    assert.equal(minorFuture.subCode, 'ERR_MISSING_OR_INVALID_EXECUTION_DATE');

    const minorToday = validateNonGoaExecutionReadiness(buildBaseWill({
      personal: { dob: '2010-05-15', willExecutionDate: undefined }
    }), {
      referenceDate: '2026-11-30',
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      personalLaw: { regime: 'CHRISTIAN_CIVIL' }
    });
    assert.equal(minorToday.isValid, false);
    assert.equal(minorToday.subCode, 'ERR_TESTATOR_MINOR_INCOMPETENT');
  });

  check('W13: HINDU rejects missing upstream Section 57 determination even when willExecutionPlace is populated', () => {
    const r = validateNonGoaExecutionReadiness(buildBaseWill(), {
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      personalLaw: { regime: 'HINDU', requiresLegalReview: false }
    });
    assert.equal(r.isValid, false);
    assert.equal(r.subCode, 'ERR_PERSONAL_LAW_REVIEW_REQUIRED');
  });

  const keyPair = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  const rendererPath = path.join(REPO_ROOT, 'js/services/pdfEnglish.js');
  const rendererSha256 = computeRendererSha256({ rendererFilePath: rendererPath });
  const keyId = 'non-goa-rel-ed25519-v1';
  const pinnedKeys = new Map([[keyId, {
    status: 'ACTIVE',
    keyAlgorithm: 'Ed25519',
    publicKeyPem,
    legalApproverUid: 'uid-legal-counsel-01',
    barEnrollmentNumber: 'MAH/4521/2012',
    productApproverUid: 'uid-product-owner-01'
  }]]);

  await checkAsync('G1: env flag ALONE fails closed with ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED', async () => {
    const r = await verifyNonGoaReleaseGovernance({
      db: createMockDb(),
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true' },
      runtimeConfig: { rendererFilePath: rendererPath },
      requiredRegime: 'HINDU'
    });
    assert.equal(r.approved, false);
    assert.equal(r.code, 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
    assert.equal(r.reasonCode, 'ERR_RELEASE_APPROVAL_ID_UNCONFIGURED');
  });

  await checkAsync('G2: env flag + approvalId without pinned keys fails closed', async () => {
    const r = await verifyNonGoaReleaseGovernance({
      db: createMockDb(),
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true', SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: 'rel-non-goa-en-2026-v1' },
      runtimeConfig: { rendererFilePath: rendererPath },
      requiredRegime: 'HINDU'
    });
    assert.equal(r.approved, false);
    assert.equal(r.reasonCode, 'ERR_RELEASE_PINNED_KEYS_MISSING');
  });

  await checkAsync('G3: valid dual-approver Ed25519 approval + signed status ACTIVE + live renderer SHA passes', async () => {
    const approval = createSignedApprovalFixture({ keyPair, keyId, rendererSha256 });
    const db = createMockDb({ releaseApprovals: { [approval.approvalId]: approval } });
    const r = await verifyNonGoaReleaseGovernance({
      db,
      env: {
        SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
        SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId,
        SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256: rendererSha256
      },
      runtimeConfig: { pinnedPublicKeys: pinnedKeys, rendererFilePath: rendererPath },
      requiredRegime: 'HINDU',
      nowMs: Date.parse('2026-11-29T12:00:00.000Z')
    });
    assert.equal(r.approved, true);
    assert.match(r.releaseApprovalHash, /^[a-f0-9]{64}$/);
  });

  await checkAsync('G4: signed REVOKED record whose status is mutated to ACTIVE fails closed on signature mismatch', async () => {
    const signedRevoked = createSignedApprovalFixture({ keyPair, keyId, rendererSha256, overrides: { status: 'REVOKED' } });
    // Attacker mutates status from REVOKED -> ACTIVE in Firestore without re-signing
    signedRevoked.status = 'ACTIVE';
    const db = createMockDb({ releaseApprovals: { [signedRevoked.approvalId]: signedRevoked } });
    const r = await verifyNonGoaReleaseGovernance({
      db,
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true', SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: signedRevoked.approvalId },
      runtimeConfig: { pinnedPublicKeys: pinnedKeys, rendererFilePath: rendererPath },
      requiredRegime: 'HINDU',
      nowMs: Date.parse('2026-11-29T12:00:00.000Z')
    });
    assert.equal(r.approved, false);
    assert.equal(r.reasonCode, 'ERR_RELEASE_SIGNATURE_INVALID');
  });

  await checkAsync('G5: revocation tombstone blocks rollback even with prior signed ACTIVE record', async () => {
    const approval = createSignedApprovalFixture({ keyPair, keyId, rendererSha256 });
    const db = createMockDb({
      releaseApprovals: { [approval.approvalId]: approval },
      releaseRevocations: { [approval.approvalId]: { approvalId: approval.approvalId, revokedAt: '2026-11-29T10:00:00.000Z' } }
    });
    const r = await verifyNonGoaReleaseGovernance({
      db,
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true', SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId },
      runtimeConfig: { pinnedPublicKeys: pinnedKeys, rendererFilePath: rendererPath },
      requiredRegime: 'HINDU',
      nowMs: Date.parse('2026-11-29T12:00:00.000Z')
    });
    assert.equal(r.approved, false);
    assert.equal(r.reasonCode, 'ERR_RELEASE_APPROVAL_REVOKED');
  });

  await checkAsync('G6: expired approval fails closed', async () => {
    const approval = createSignedApprovalFixture({
      keyPair, keyId, rendererSha256,
      overrides: { validFrom: '2025-01-01T00:00:00.000Z', validUntil: '2025-12-31T23:59:59.000Z' }
    });
    const db = createMockDb({ releaseApprovals: { [approval.approvalId]: approval } });
    const r = await verifyNonGoaReleaseGovernance({
      db,
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true', SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId },
      runtimeConfig: { pinnedPublicKeys: pinnedKeys, rendererFilePath: rendererPath },
      requiredRegime: 'HINDU',
      nowMs: Date.parse('2028-01-01T00:00:00.000Z')
    });
    assert.equal(r.approved, false);
    assert.equal(r.reasonCode, 'ERR_RELEASE_APPROVAL_EXPIRED_OR_INVALID_WINDOW');
  });

  await checkAsync('G7: mismatched rendererSha256 fails closed', async () => {
    const approval = createSignedApprovalFixture({ keyPair, keyId, rendererSha256: 'c'.repeat(64) });
    const db = createMockDb({ releaseApprovals: { [approval.approvalId]: approval } });
    const r = await verifyNonGoaReleaseGovernance({
      db,
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true', SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId },
      runtimeConfig: { pinnedPublicKeys: pinnedKeys, rendererFilePath: rendererPath },
      requiredRegime: 'HINDU',
      nowMs: Date.parse('2026-11-29T12:00:00.000Z')
    });
    assert.equal(r.approved, false);
    assert.equal(r.reasonCode, 'ERR_RELEASE_APPROVAL_RENDERER_MISMATCH');
  });

  await checkAsync('G8: self-approval conflict rejected fail-closed', async () => {
    const approval = createSignedApprovalFixture({
      keyPair, keyId, rendererSha256,
      overrides: {
        productSignOff: {
          approved: true, approverUid: 'uid-legal-counsel-01', approverName: 'Same',
          approverRole: 'PRODUCT_OWNER', releaseChecklistRef: 'P1',
          releaseChecklistSha256: 'b'.repeat(64), approvedAt: '2024-06-15T06:15:00.000Z'
        }
      }
    });
    const db = createMockDb({ releaseApprovals: { [approval.approvalId]: approval } });
    const r = await verifyNonGoaReleaseGovernance({
      db,
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true', SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId },
      runtimeConfig: { pinnedPublicKeys: pinnedKeys, rendererFilePath: rendererPath },
      requiredRegime: 'HINDU',
      nowMs: Date.parse('2026-11-29T12:00:00.000Z')
    });
    assert.equal(r.approved, false);
    assert.equal(r.reasonCode, 'ERR_RELEASE_APPROVER_CONFLICT');
  });

  await checkAsync('G9: evaluation-to-Phase-B/D hash drift fails closed', async () => {
    const approval = createSignedApprovalFixture({ keyPair, keyId, rendererSha256 });
    const db = createMockDb({ releaseApprovals: { [approval.approvalId]: approval } });
    const r = await verifyNonGoaReleaseGovernance({
      db,
      env: { SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true', SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId },
      runtimeConfig: { pinnedPublicKeys: pinnedKeys, rendererFilePath: rendererPath },
      requiredRegime: 'HINDU',
      expectedApprovalId: approval.approvalId,
      expectedReleaseApprovalHash: 'f'.repeat(64),
      nowMs: Date.parse('2026-11-29T12:00:00.000Z')
    });
    assert.equal(r.approved, false);
    assert.equal(r.reasonCode, 'ERR_RELEASE_APPROVAL_DRIFT');
  });

  // ── Part B: Full Endpoint Integration Checks (when zod / firebase-admin exist via node_modules or NODE_PATH) ──
  let hasDeps = false;
  try {
    require.resolve('zod');
    require.resolve('firebase-admin');
    hasDeps = true;
  } catch {
    hasDeps = false;
  }

  if (!hasDeps) {
    console.log('SKIP [HANDLER_INTEGRATION]: zod/firebase-admin not in NODE_PATH; ran pure-Node core suite only.');
    console.log(`CORE_CHECKS_PASSED=${corePassed}/${corePassed} | HANDLER_CHECKS=SKIPPED`);
    return;
  }

  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'test';
  }
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  }
  if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = crypto.randomBytes(32).toString('hex');
  }
  const { pathToFileURL } = require('node:url');
  const {
    createTrustedServerEvidenceFixture,
    createTestCompletenessDeclaration
  } = await import(pathToFileURL(path.join(REPO_ROOT, 'tests/fixtures/testEvidenceFixtures.js')).href);
  const { createEvaluateLegalHandler } = require(path.join(REPO_ROOT, 'api/evaluate-legal.js'));
  const { createGeneratePdfHandler } = require(path.join(REPO_ROOT, 'api/generate-pdf.js'));
  const { canonicalizeWillSnapshot } = require(path.join(REPO_ROOT, 'functions/willSnapshotSerializer.cjs'));

  const parentsRoiEvidence = createTrustedServerEvidenceFixture({
    userId: 'user-1',
    willId: 'will-en-1',
    documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
    documentRef: 'ROI-DOM-BLR-1970/001',
    issuingAuthority: 'District Magistrate of Bengaluru Urban',
    issueDate: '1970-06-01',
    verifiedParties: 'Parents Narayana Rao & Lakshmi Rao',
    claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-ROI-BLR-1',
      evidenceId: 'ev-roi-blr-1',
      statutoryFact: 'REST_OF_INDIA_DOMICILE'
    }
  });
  const completenessDecl = createTestCompletenessDeclaration({
    userId: 'user-1',
    willId: 'will-en-1',
    testatorName: 'Raghavendra Rao',
    hasNoAssets: false
  });
  const buildE2EWill = (extra = {}) => ({
    ...buildBaseWill({
      personal: {
        pob: 'Bengaluru, Karnataka',
        fatherName: 'Narayana Rao',
        fatherPob: 'Bengaluru, Karnataka',
        motherName: 'Lakshmi Rao',
        motherPob: 'Bengaluru, Karnataka',
        maritalStatus: 'Single',
        parentsPortugueseRegime: false,
        parentsRestOfIndiaGoverned: true,
        parentsRestOfIndiaEvidence: parentsRoiEvidence
      },
      ...extra
    }),
    assetInventoryDeclaration: completenessDecl,
    userId: 'user-1',
    willId: 'will-en-1'
  });

  const paidOrder = {
    uid: 'user-1',
    willId: 'will-en-1',
    status: 'PAID',
    currency: 'INR',
    amount: 499,
    amount_paid: 499,
    expectedAmount: 499,
    cashfreeOrderId: 'ord-en-1',
    cashfreeCustomerId: 'user-1',
    paidAt: '2024-06-15T05:00:00.000Z',
    verifiedAt: '2024-06-15T05:01:00.000Z'
  };

  const checkHandler = async (name, fn) => {
    await fn();
    handlerPassed += 1;
    console.log(`PASS [HANDLER]: ${name}`);
  };

  await checkHandler('E1: evaluate-legal rejects < 2 witnesses (canGenerateWill: false, blockerCode: ERR_INSUFFICIENT_WITNESSES)', async () => {
    const will = buildE2EWill({ witnesses: [{ name: 'Single Witness', age: 40 }] });
    const db = createMockDb({ wills: { 'will-en-1': will }, orders: { 'ord-en-1': paidOrder } });
    const handler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'user-1' }) });
    const { req, res } = createMockReqRes({ willId: 'will-en-1', orderId: 'ord-en-1', saveBeforeEvaluate: false });
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.canGenerateWill, false);
    assert.equal(res.body.blockerCode, 'ERR_INSUFFICIENT_WITNESSES');
    assert.equal(res.body.pdfIssuanceToken, null);
  });

  await checkHandler('E2: evaluate-legal env flag ALONE fails Gate B (token: null, nonGoaReleaseApproved: false)', async () => {
    const prevApproved = process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED;
    const prevApprovalId = process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID;
    process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED = 'true';
    delete process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID;
    try {
      const will = buildE2EWill();
      const db = createMockDb({ wills: { 'will-en-1': will }, orders: { 'ord-en-1': paidOrder } });
      const handler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'user-1' }) });
      const { req, res } = createMockReqRes({ willId: 'will-en-1', orderId: 'ord-en-1', saveBeforeEvaluate: false });
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.canGenerateWill, true);
      assert.equal(res.body.nonGoaReleaseApproved, false);
      assert.equal(res.body.blockerCode, 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
      assert.equal(res.body.pdfIssuanceToken, null);
    } finally {
      if (prevApproved === undefined) delete process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED;
      else process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED = prevApproved;
      if (prevApprovalId !== undefined) process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID = prevApprovalId;
    }
  });

  await checkHandler('E3+E4: evaluate-legal -> generate-pdf E2E passes under signed approval, replays 409, and Phase D tombstone aborts 403', async () => {
    const approval = createSignedApprovalFixture({ keyPair, keyId, rendererSha256 });
    const will = buildE2EWill();
    const db = createMockDb({
      wills: { 'will-en-1': will },
      orders: { 'ord-en-1': paidOrder },
      releaseApprovals: { [approval.approvalId]: approval }
    });
    const relCfg = {
      env: {
        SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
        SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId
      },
      pinnedPublicKeys: pinnedKeys,
      rendererFilePath: rendererPath
    };
    const evalHandler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'user-1' }), releaseGovernanceConfig: relCfg });
    const genHandler = createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: 'user-1' }),
      releaseGovernanceConfig: relCfg,
      generateEnglishPdf: async () => ({ output: () => Buffer.from('%PDF-1.4\n%%EOF', 'utf8') })
    });

    const evalCall = createMockReqRes({ willId: 'will-en-1', orderId: 'ord-en-1', saveBeforeEvaluate: false });
    await evalHandler(evalCall.req, evalCall.res);
    assert.equal(evalCall.res.statusCode, 200);
    assert.equal(evalCall.res.body.nonGoaReleaseApproved, true);
    assert.ok(evalCall.res.body.pdfIssuanceToken);

    // Gate B metadata redaction invariant: zero approver UIDs / Bar / keyId / rendererSha256 / approvalId exposed to client
    const clientGate = evalCall.res.body.releaseGate;
    assert.equal(clientGate.nonGoaEnglishReleaseApproved, true);
    assert.equal(clientGate.legalApproverUid, undefined);
    assert.equal(clientGate.legalBarEnrollment, undefined);
    assert.equal(clientGate.productApproverUid, undefined);
    assert.equal(clientGate.keyId, undefined);
    assert.equal(clientGate.rendererSha256, undefined);
    assert.equal(clientGate.approvalId, undefined);
    assert.equal(clientGate.releaseApprovalHash, undefined);
    const clientBodyJson = JSON.stringify(evalCall.res.body);
    assert.equal(clientBodyJson.includes('uid-legal-counsel-01'), false);
    assert.equal(clientBodyJson.includes('MAH/4521/2012'), false);
    assert.equal(clientBodyJson.includes('uid-product-owner-01'), false);

    // Persisted user evaluation retains only binding approvalId/releaseApprovalHash (no approver UIDs/Bar)
    const persistedEval = db._store.evaluations.get(evalCall.res.body.evaluationId);
    assert.equal(persistedEval.releaseGate.approvalId, approval.approvalId);
    assert.equal(persistedEval.releaseGate.legalApproverUid, undefined);
    assert.equal(persistedEval.releaseGate.legalBarEnrollment, undefined);
    assert.equal(persistedEval.releaseGate.productApproverUid, undefined);

    // Admin-only auditLogs retains complete governance evidence
    const auditLogRec = db._store._auditLogsMap.get(`relgate_${evalCall.res.body.evaluationId}`);
    assert.ok(auditLogRec);
    assert.equal(auditLogRec.legalApproverUid, 'uid-legal-counsel-01');
    assert.equal(auditLogRec.legalBarEnrollment, 'MAH/4521/2012');
    assert.equal(auditLogRec.productApproverUid, 'uid-product-owner-01');
    assert.equal(auditLogRec.keyId, keyId);
    assert.equal(auditLogRec.rendererSha256, rendererSha256);

    const token1 = evalCall.res.body.pdfIssuanceToken;
    const snapHash = evalCall.res.body.snapshotHash;
    assert.equal(snapHash, crypto.createHash('sha256').update(canonicalizeWillSnapshot({ ...will, willId: 'will-en-1', userId: 'user-1' }), 'utf8').digest('hex'));

    const genCall = createMockReqRes({ orderId: 'ord-en-1', willId: 'will-en-1', snapshotHash: snapHash, pdfIssuanceToken: token1, language: 'en' });
    await genHandler(genCall.req, genCall.res);
    assert.equal(genCall.res.statusCode, 200);
    assert.equal(genCall.res.pdfBuffer.toString('utf8').startsWith('%PDF-'), true);
    assert.equal(db._store.issuances.size, 1);

    // Replay returns 409 ERR_TOKEN_ALREADY_CONSUMED
    const replayCall = createMockReqRes({ orderId: 'ord-en-1', willId: 'will-en-1', snapshotHash: snapHash, pdfIssuanceToken: token1, language: 'en' });
    await genHandler(replayCall.req, replayCall.res);
    assert.equal(replayCall.res.statusCode, 409);
    assert.equal(replayCall.res.body.code, 'ERR_TOKEN_ALREADY_CONSUMED');

    // Fresh token, then Phase B/D tombstone revocation fails closed without burning token2
    const evalCall2 = createMockReqRes({ willId: 'will-en-1', orderId: 'ord-en-1', saveBeforeEvaluate: false });
    await evalHandler(evalCall2.req, evalCall2.res);
    const token2 = evalCall2.res.body.pdfIssuanceToken;
    assert.ok(token2);
    db._store.releaseRevocations.set(approval.approvalId, { approvalId: approval.approvalId, revokedAt: new Date().toISOString() });

    const revCall = createMockReqRes({ orderId: 'ord-en-1', willId: 'will-en-1', snapshotHash: snapHash, pdfIssuanceToken: token2, language: 'en' });
    await genHandler(revCall.req, revCall.res);
    assert.equal(revCall.res.statusCode, 403);
    assert.equal(revCall.res.body.code, 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED');
    assert.equal(db._store.issuances.size, 1);
  });

  await checkHandler('E5: GOA_STATUS_UNDETERMINED preserves ERR_POSITIVE_COLLATIONS_BLOCKED alongside ERR_JURISDICTION_NOT_RESOLVED', async () => {
    const undeterminedCompletenessDecl = createTestCompletenessDeclaration({
      userId: 'user-1',
      willId: 'will-und-1',
      testatorName: 'Raghavendra Rao',
      hasNoAssets: false
    });
    const undeterminedCollationWill = {
      ...buildBaseWill({
        personal: {
          pob: 'Bengaluru, Karnataka',
          fatherName: 'Narayana Rao',
          fatherPob: 'Bengaluru, Karnataka',
          motherName: 'Lakshmi Rao',
          motherPob: 'Bengaluru, Karnataka',
          maritalStatus: 'Single',
          parentsPortugueseRegime: false,
          parentsRestOfIndiaGoverned: false
        }
      }),
      hasNoCollationsDeclared: false,
      collations: [{
        collationId: 'col_1',
        beneficiaryId: 'ben-1',
        entryType: 'EXPENSE_ADVANCEMENT',
        expenseCategory: 'SETTLEMENT_IN_LIFE',
        amount: 50000,
        currency: 'INR',
        incurredDate: '2020-01-01',
        description: 'Advancement of land'
      }],
      assetInventoryDeclaration: undeterminedCompletenessDecl,
      userId: 'user-1',
      willId: 'will-und-1'
    };
    const db = createMockDb({ wills: { 'will-und-1': undeterminedCollationWill } });
    const handler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'user-1' }) });
    const { req, res } = createMockReqRes({ willId: 'will-und-1', saveBeforeEvaluate: false });
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.canGenerateWill, false);
    assert.equal(res.body.audit.isExecutionReady, false);
    const blockerCodes = (res.body.audit.blockers || []).map(b => b && (b.code || b));
    assert.ok(blockerCodes.includes('ERR_JURISDICTION_NOT_RESOLVED'));
    assert.ok(blockerCodes.includes('ERR_POSITIVE_COLLATIONS_BLOCKED'));
  });

  await checkHandler('E6: upstream personalLawRouter blocks modern presidency city Mumbai without verified OOCJ evidence', async () => {
    const mumbaiWill = {
      ...buildE2EWill(),
      personal: {
        ...buildE2EWill().personal,
        willExecutionPlace: 'Mumbai, Maharashtra',
        willExecutionDate: '2024-06-15'
      }
    };
    const db = createMockDb({ wills: { 'will-en-1': mumbaiWill }, orders: { 'ord-en-1': paidOrder } });
    const handler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'user-1' }) });
    const { req, res } = createMockReqRes({ willId: 'will-en-1', orderId: 'ord-en-1', saveBeforeEvaluate: false });
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.canGenerateWill, false);
    assert.equal(res.body.pdfIssuanceToken, null);
    assert.equal(res.body.personalLaw.regime, 'LEGAL_REVIEW_REQUIRED');
    assert.ok((res.body.personalLaw.blockers || []).some(b => String(b).includes('ERR_TERRITORIAL_JURISDICTION_AMBIGUOUS')));
  });

  await checkHandler('E7: evaluate-legal binds Hindu Sec 57(c) into persisted evaluation and generate-pdf rejects tampered DB lacking Sec 57 determination', async () => {
    const approval = createSignedApprovalFixture({ keyPair, keyId, rendererSha256 });
    const will = buildE2EWill();
    const db = createMockDb({
      wills: { 'will-en-1': will },
      orders: { 'ord-en-1': paidOrder },
      releaseApprovals: { [approval.approvalId]: approval }
    });
    const relCfg = {
      env: {
        SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED: 'true',
        SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID: approval.approvalId
      },
      pinnedPublicKeys: pinnedKeys,
      rendererFilePath: rendererPath
    };
    const evalHandler = createEvaluateLegalHandler({ db, verifyAuth: async () => ({ uid: 'user-1' }), releaseGovernanceConfig: relCfg });
    const genHandler = createGeneratePdfHandler({
      db,
      skipRateLimit: true,
      verifyAuth: async () => ({ uid: 'user-1' }),
      releaseGovernanceConfig: relCfg,
      generateEnglishPdf: async () => ({ output: () => Buffer.from('%PDF-1.4\n%%EOF', 'utf8') })
    });
    const evalCall = createMockReqRes({ willId: 'will-en-1', orderId: 'ord-en-1', saveBeforeEvaluate: false });
    await evalHandler(evalCall.req, evalCall.res);
    assert.equal(evalCall.res.statusCode, 200);
    assert.equal(evalCall.res.body.canGenerateWill, true);
    assert.ok(evalCall.res.body.personalLaw.section57Clause && evalCall.res.body.personalLaw.section57Clause.includes('Section 57(c)'));
    assert.equal(evalCall.res.body.personalLaw.scheduleIIIApplicable, true);

    const evalStored = db._store.evaluations.get(evalCall.res.body.evaluationId);
    assert.ok(evalStored);
    assert.equal(evalStored.personalLaw.section57Clause, evalCall.res.body.personalLaw.section57Clause);
    assert.equal(evalStored.personalLaw.scheduleIIIApplicable, true);

    // Strip section57Clause from stored evaluation DB record -> generate-pdf Phase B must reject 403 ERR_EXECUTION_READINESS_FAILED (0 JTI burned)
    evalStored.personalLaw.section57Clause = null;
    evalStored.personalLaw.scheduleIIIApplicable = false;
    const genCall = createMockReqRes({
      orderId: 'ord-en-1',
      willId: 'will-en-1',
      snapshotHash: evalCall.res.body.snapshotHash,
      pdfIssuanceToken: evalCall.res.body.pdfIssuanceToken,
      language: 'en'
    });
    await genHandler(genCall.req, genCall.res);
    assert.equal(genCall.res.statusCode, 403);
    assert.equal(genCall.res.body.code, 'ERR_EXECUTION_READINESS_FAILED');
    assert.equal(db._store.issuances.size, 0);
  });

  console.log(`ALL_SUITE_PASSED | CORE=${corePassed}/${corePassed} | HANDLER=${handlerPassed}/${handlerPassed}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
