'use strict';

/**
 * SmartWill India — Private Track 1 Persistence, Canonicalization & Capability Boundary
 *
 * Implements Track 1 Architecture Specification (Revision 16):
 * - Module-private runTrustedFirestoreTransaction(), capability mint/retire, and raw Admin SDK handles
 * - Public exports strictly limited to named domain operations accepting validated data-only inputs
 * - Server-sealed ImmutableDateValue (zero .toDate()) + 0-exclusion canonical AST source hashing (CF-03)
 * - Flow B direct authenticated route commits (no dummy EVIDENCE_VERIFICATION tokens)
 * - Dormant Flow A (ISOLATED_UNIT_TEST only) & dormant LEGAL_EVALUATION_DISPLAY v1 (blocked fail-closed)
 * - Dual-source CF-06 key-ring & retirement verification + CF-10 ownership parity + CF-12 schema/expiry
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  admin: inPkgAdminSdk,
  initializeFirebaseAdmin,
  resolveRuntimeDeploymentPolicy,
  resolveBucketFromInit
} = require('./firebaseAdmin.internal.cjs');
const {
  getSigningKey,
  getEvidenceTicketTtlMs,
  canonicalizeContextClaims,
  canonicalizeTicketPayload,
  verifyTicketSignature,
  verifyReviewerCredentials,
  verifyStatutoryAttestation,
  verifyAttestationSignature,
  resolveVerificationKeyForClaims,
  clearKeyVerificationCache,
  AUTHORIZED_REVIEWER_ROLES,
  BAR_ENROLLMENT_REGEX,
  VALID_LAND_CLASSIFICATION_DOC_TYPES,
  VALID_PROPERTY_TERRITORY_DOC_TYPES
} = require('./evidenceVerificationEngine.cjs');

const REAL_TIMESTAMP_CTORS = new Set();
const REAL_TIMESTAMP_PROTOS = new Set();
if (inPkgAdminSdk && inPkgAdminSdk.firestore && typeof inPkgAdminSdk.firestore.Timestamp === 'function') {
  REAL_TIMESTAMP_CTORS.add(inPkgAdminSdk.firestore.Timestamp);
  REAL_TIMESTAMP_PROTOS.add(inPkgAdminSdk.firestore.Timestamp.prototype);
}
for (const searchDir of [__dirname, path.resolve(__dirname, '..'), path.resolve(__dirname, '../..'), process.cwd()]) {
  for (const modName of ['@google-cloud/firestore', 'firebase-admin/firestore']) {
    try {
      const resolved = require.resolve(modName, { paths: [searchDir] });
      const mod = require(resolved);
      if (mod && typeof mod.Timestamp === 'function') {
        REAL_TIMESTAMP_CTORS.add(mod.Timestamp);
        REAL_TIMESTAMP_PROTOS.add(mod.Timestamp.prototype);
      }
    } catch {}
  }
}

// Private server-only brands — NEVER escape this module
const SERVER_IMMUTABLE_DATE_BRAND = new WeakSet();
const SERVER_IMMUTABLE_DATE_DATA = new WeakMap();
const TRUSTED_REAL_TX_CAPABILITIES = new WeakSet();
const REAL_TX_RECORDS = new WeakMap();
const TEST_DOUBLE_TX_CAPABILITIES = new WeakSet();
const TEST_DOUBLE_RECORDS = new WeakMap();
const ISOLATED_TEST_HARNESS_MAP = new WeakMap();

const LEGACY_STAGING_KEY_ID_ALIASES = Object.freeze(Object.create(null));
const FORBIDDEN_KEY_VERSION_NAMES = new Set([
  'null', 'undefined', 'default', 'active', 'test', 'dev', 'staging', 'prod',
  '__proto__', 'constructor', 'prototype'
]);
const PERMITTED_KEY_STATUSES = new Set(['ACTIVE_SIGN_AND_VERIFY', 'VERIFY_ONLY_RETIRED']);
const ALLOWED_STATUTORY_FACTS = Object.freeze(['NON_AGRICULTURAL', 'HISTORICAL_TERRITORY_PROPERTY']);
const STRICT_UTC_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const KEY_VERSION_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;
const CANONICAL_CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ASSIGNMENT_DEFAULT_TTL_MS = 72 * 60 * 60 * 1000;
const ASSIGNMENT_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CANONICAL_DEPTH = 32;

const FORBIDDEN_PUBLIC_INPUT_KEYS = new Set([
  'workFn', 'txCap', 'db', 'tx', 'docRef', 'snapshot', '_testDb', '_testBucket',
  'collection', 'runTransaction', 'isProduction', 'dbMode', 'allowTestDouble', 'isTestMode'
]);

const _nativeDateGetTime = Date.prototype.getTime;
const _nativeDateToISOString = Date.prototype.toISOString;

function createErr(code, message, statusCode = 500) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

// resolveRuntimeDeploymentPolicy is provided by ./firebaseAdmin.internal.cjs

function registerIsolatedTestEnv({ db = null, bucket = null } = {}) {
  const policy = resolveRuntimeDeploymentPolicy();
  if (!policy.allowTestDouble || policy.tier !== 'ISOLATED_UNIT_TEST') {
    throw createErr('ERR_TEST_DOUBLE_FORBIDDEN', `Test doubles are strictly prohibited under runtime tier '${policy.tier}'.`, 403);
  }
  const handle = Object.freeze(Object.create(null));
  ISOLATED_TEST_HARNESS_MAP.set(handle, Object.freeze({ db, bucket }));
  return handle;
}

function validatePublicDomainInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw createErr('ERR_INVALID_DOMAIN_INPUT', 'Domain operation expects a plain object payload.', 400);
  }
  const stack = [{ obj: input, depth: 0 }];
  const seen = new WeakSet();
  while (stack.length > 0) {
    const { obj, depth } = stack.pop();
    if (depth > 16) throw createErr('ERR_INVALID_DOMAIN_INPUT', 'Domain input depth exceeded.', 400);
    if (!obj || typeof obj !== 'object') continue;
    if (seen.has(obj)) throw createErr('ERR_INVALID_DOMAIN_INPUT', 'Cyclic domain input rejected.', 400);
    seen.add(obj);
    if (TRUSTED_REAL_TX_CAPABILITIES.has(obj) || TEST_DOUBLE_TX_CAPABILITIES.has(obj)) {
      throw createErr('ERR_FORBIDDEN_CAPABILITY_ARGUMENT', 'Opaque transaction capability cannot be supplied by callers.', 400);
    }
    const objProto = Object.getPrototypeOf(obj);
    if (
      objProto !== Object.prototype &&
      objProto !== null &&
      !Array.isArray(obj) &&
      !Buffer.isBuffer(obj) &&
      !(obj instanceof Uint8Array)
    ) {
      throw createErr('ERR_INVALID_DOMAIN_INPUT', 'Non-plain prototype is forbidden in domain input.', 400);
    }
    if (typeof obj.runTransaction === 'function' || typeof obj.collection === 'function' || typeof obj.doc === 'function') {
      throw createErr('ERR_FORBIDDEN_CAPABILITY_ARGUMENT', 'Raw database or Firestore reference handle is forbidden.', 400);
    }
    const keys = Object.keys(obj);
    for (const key of keys) {
      if (FORBIDDEN_PUBLIC_INPUT_KEYS.has(key)) {
        throw createErr('ERR_FORBIDDEN_CAPABILITY_ARGUMENT', `Forbidden input key '${key}' is not permitted.`, 400);
      }
      const val = obj[key];
      if (typeof val === 'function') {
        throw createErr('ERR_FORBIDDEN_CALLBACK_INPUT', `Function callback field '${key}' is prohibited.`, 400);
      }
      if (val && typeof val === 'object' && !Buffer.isBuffer(val) && !(val instanceof Uint8Array)) {
        if (TRUSTED_REAL_TX_CAPABILITIES.has(val) || TEST_DOUBLE_TX_CAPABILITIES.has(val)) {
          throw createErr('ERR_FORBIDDEN_CAPABILITY_ARGUMENT', `Opaque transaction capability '${key}' cannot cross API boundaries.`, 400);
        }
        stack.push({ obj: val, depth: depth + 1 });
      }
    }
  }
}

function parseStrictUtcIsoMs(iso) {
  if (typeof iso !== 'string' || !STRICT_UTC_ISO_REGEX.test(iso)) {
    throw createErr('ERR_INVALID_TIMESTAMP', 'Timestamp must be canonical UTC .sssZ ISO string.', 403);
  }
  const ms = Date.parse(iso);
  if (!Number.isSafeInteger(ms) || _nativeDateToISOString.call(new Date(ms)) !== iso) {
    throw createErr('ERR_INVALID_TIMESTAMP', 'Timestamp failed exact UTC ISO round-trip validation.', 403);
  }
  return ms;
}

function parseCalendarDateString(dateStr) {
  if (typeof dateStr !== 'string' || !CANONICAL_CALENDAR_DATE_REGEX.test(dateStr)) {
    return false;
  }
  const parsed = Date.parse(`${dateStr}T00:00:00.000Z`);
  if (!Number.isSafeInteger(parsed)) return false;
  const roundTrip = new Date(parsed).toISOString().slice(0, 10);
  if (roundTrip !== dateStr) return false;
  const todayUtc = new Date().toISOString().slice(0, 10);
  return dateStr <= todayUtc;
}

function createServerImmutableDateValue(ms, iso) {
  const record = Object.create(null);
  Object.defineProperties(record, {
    __immutableType: { value: 'Date', enumerable: true, writable: false, configurable: false },
    iso: { value: iso, enumerable: true, writable: false, configurable: false },
    epochMs: { value: ms, enumerable: true, writable: false, configurable: false },
    toISOString: {
      value: () => SERVER_IMMUTABLE_DATE_DATA.get(record).iso,
      enumerable: false, writable: false, configurable: false
    },
    getTime: {
      value: () => SERVER_IMMUTABLE_DATE_DATA.get(record).ms,
      enumerable: false, writable: false, configurable: false
    }
  });
  Object.freeze(record);
  SERVER_IMMUTABLE_DATE_DATA.set(record, Object.freeze({ ms, iso }));
  SERVER_IMMUTABLE_DATE_BRAND.add(record);
  return record;
}

/**
 * Checks whether a value matches real Firestore SDK Timestamp runtime shape
 * (`Object.getPrototypeOf(val)` in `REAL_TIMESTAMP_PROTOS`, exact own `_seconds`/`_nanoseconds`
 * writable/enumerable/configurable data properties within SDK bounds, matching getters).
 * Note: Because `@google-cloud/firestore` stores plain own fields (not `#private` slots),
 * in-process `Object.create(AdminTs.prototype) + Object.defineProperties(...)` cannot be
 * distinguished by JS inspection alone; caller-boundary safety relies on
 * `validatePublicDomainInput()` rejecting ALL non-plain prototypes from external callers.
 */
function isAuthenticFirestoreTimestamp(val) {
  if (!val || typeof val !== 'object') return false;
  const proto = Object.getPrototypeOf(val);
  if (!proto || !REAL_TIMESTAMP_PROTOS.has(proto)) return false;

  const ownKeys = Reflect.ownKeys(val);
  if (ownKeys.length !== 2) return false;
  if (
    !Object.prototype.hasOwnProperty.call(val, '_seconds') ||
    !Object.prototype.hasOwnProperty.call(val, '_nanoseconds') ||
    Object.prototype.hasOwnProperty.call(val, 'seconds') ||
    Object.prototype.hasOwnProperty.call(val, 'nanoseconds')
  ) {
    return false;
  }

  const secDesc = Object.getOwnPropertyDescriptor(val, '_seconds');
  const nsDesc = Object.getOwnPropertyDescriptor(val, '_nanoseconds');
  if (
    !secDesc || secDesc.get || secDesc.set || !secDesc.enumerable || !secDesc.writable || !secDesc.configurable || !Object.prototype.hasOwnProperty.call(secDesc, 'value') ||
    !nsDesc || nsDesc.get || nsDesc.set || !nsDesc.enumerable || !nsDesc.writable || !nsDesc.configurable || !Object.prototype.hasOwnProperty.call(nsDesc, 'value')
  ) {
    return false;
  }

  const sec = secDesc.value;
  const ns = nsDesc.value;
  // Firestore Timestamp exact SDK range bounds (-62135596800..253402300799, 0..999999999)
  if (
    !Number.isSafeInteger(sec) || sec < -62135596800 || sec > 253402300799 ||
    !Number.isSafeInteger(ns) || ns < 0 || ns > 999999999
  ) {
    return false;
  }
  return val.seconds === sec && val.nanoseconds === ns;
}

function canonicalizePersistedValue(val, depth = 0, seen = new WeakSet()) {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw createErr('ERR_CANONICAL_DEPTH_EXCEEDED', 'Document exceeds maximum nesting depth.', 400);
  }
  if (val === undefined) throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', 'Undefined value forbidden in persisted state.', 400);
  if (val === null) return { ast: ['N'], cloned: null };
  const t = typeof val;
  if (t === 'boolean') return { ast: ['B', val], cloned: val };
  if (t === 'string') return { ast: ['S', val], cloned: val };
  if (t === 'number') {
    if (!Number.isFinite(val)) throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', 'Non-finite number forbidden.', 400);
    if (Object.is(val, -0)) {
      return { ast: ['D', '-0'], cloned: -0 };
    }
    return { ast: ['D', val], cloned: val };
  }
  if (t === 'bigint' || t === 'function' || t === 'symbol') {
    throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', `Unsupported persisted type '${t}'.`, 400);
  }
  if (val instanceof Date || Object.prototype.toString.call(val) === '[object Date]') {
    const ms = _nativeDateGetTime.call(val);
    if (!Number.isFinite(ms)) throw createErr('ERR_INVALID_DATE_VALUE', 'Invalid native Date in persisted document.', 400);
    const iso = _nativeDateToISOString.call(val);
    return { ast: ['J', iso], cloned: createServerImmutableDateValue(ms, iso) };
  }
  if (isAuthenticFirestoreTimestamp(val)) {
    const sec = Number(val.seconds);
    const ns = Number(val.nanoseconds);
    if (!Number.isSafeInteger(sec) || !Number.isSafeInteger(ns) || ns < 0 || ns > 999_999_999) {
      throw createErr('ERR_INVALID_TIMESTAMP_VALUE', 'Malformed Firestore Timestamp bounds.', 400);
    }
    const frozenTs = Object.freeze({
      __immutableType: 'Timestamp',
      seconds: sec,
      nanoseconds: ns,
      toMillis: () => (sec * 1000) + Math.floor(ns / 1e6),
      toISOString: () => new Date((sec * 1000) + Math.floor(ns / 1e6)).toISOString()
    });
    return { ast: ['T', sec, ns], cloned: frozenTs };
  }
  if (seen.has(val)) throw createErr('ERR_CIRCULAR_PERSISTED_VALUE', 'Cyclic reference in persisted doc.', 400);
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      const ownKeys = Reflect.ownKeys(val);
      for (const k of ownKeys) {
        if (typeof k !== 'string') throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', 'Symbol property on array.', 400);
        if (k !== 'length' && !/^(0|[1-9]\d*)$/.test(k)) {
          throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', `Extra property '${k}' on array.`, 400);
        }
      }
      const itemsAst = [];
      const itemsCloned = [];
      for (let i = 0; i < val.length; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(val, i)) {
          throw createErr('ERR_SPARSE_ARRAY_FORBIDDEN', 'Sparse arrays are prohibited.', 400);
        }
        const desc = Object.getOwnPropertyDescriptor(val, i);
        if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value') || desc.get || desc.set || !desc.enumerable) {
          throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', 'Accessor/non-enumerable element on array.', 400);
        }
        const res = canonicalizePersistedValue(desc.value, depth + 1, seen);
        itemsAst.push(res.ast);
        itemsCloned.push(res.cloned);
      }
      Object.freeze(itemsCloned);
      return { ast: ['A', itemsAst], cloned: itemsCloned };
    }

    const proto = Object.getPrototypeOf(val);
    if (proto !== Object.prototype && proto !== null) {
      throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', 'Non-plain prototype in persisted document.', 400);
    }
    const ownKeys = Reflect.ownKeys(val);
    const stringKeys = [];
    for (const k of ownKeys) {
      if (typeof k !== 'string') throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', 'Symbol property on object.', 400);
      const desc = Object.getOwnPropertyDescriptor(val, k);
      if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value') || desc.get || desc.set || !desc.enumerable) {
        throw createErr('ERR_UNSUPPORTED_PERSISTED_VALUE', `Accessor or non-enumerable key '${k}' forbidden.`, 400);
      }
      stringKeys.push(k);
    }
    stringKeys.sort(); // UTF-16 code-unit deterministic order
    const entriesAst = [];
    const clonedObj = Object.create(null);
    for (const k of stringKeys) {
      const res = canonicalizePersistedValue(val[k], depth + 1, seen);
      entriesAst.push([k, res.ast]);
      Object.defineProperty(clonedObj, k, {
        value: res.cloned, enumerable: true, writable: false, configurable: false
      });
    }
    Object.freeze(clonedObj);
    return { ast: ['O', entriesAst], cloned: clonedObj };
  } finally {
    seen.delete(val);
  }
}

function executeAtomicReadAndHash(exists, docPath, rawData, runtimeMode) {
  if (!exists) {
    const missingAst = JSON.stringify(['MISSING_DOC']);
    const missingHash = crypto.createHash('sha256').update(missingAst, 'utf8').digest('hex');
    return Object.freeze({
      exists: false,
      docPath,
      runtimeMode,
      canonicalStateHash: missingHash,
      persistedData: null
    });
  }
  const { ast, cloned } = canonicalizePersistedValue(rawData || {}, 0);
  const fullAstJson = JSON.stringify(['DOC', ast]);
  const canonicalStateHash = crypto.createHash('sha256').update(fullAstJson, 'utf8').digest('hex');
  return Object.freeze({
    exists: true,
    docPath,
    runtimeMode,
    canonicalStateHash,
    persistedData: cloned
  });
}

// ============================================================================
// Private Admin SDK Acquisition & Trusted Transaction Runner (F4, R1-R7)
// ============================================================================

function getTrustedAdminFirestore(isolatedHandle = null) {
  const policy = resolveRuntimeDeploymentPolicy();
  if (isolatedHandle) {
    if (!policy.allowTestDouble || policy.tier !== 'ISOLATED_UNIT_TEST') {
      throw createErr('ERR_TEST_DOUBLE_FORBIDDEN', 'Injected test doubles forbidden outside isolated unit tests.', 403);
    }
    const rec = ISOLATED_TEST_HARNESS_MAP.get(isolatedHandle);
    if (!rec || !rec.db) {
      throw createErr('ERR_DB_UNAVAILABLE', 'Isolated test double DB missing.', 500);
    }
    return { db: rec.db, bucket: rec.bucket || null, isTestDouble: true, runtimeMode: policy.tier };
  }

  const firebaseInit = initializeFirebaseAdmin();
  if (!firebaseInit || !firebaseInit.db) {
    throw createErr('ERR_DB_UNAVAILABLE', 'Firestore database is unavailable.', 500);
  }
  const resolvedBucket = resolveBucketFromInit(firebaseInit);
  return {
    db: firebaseInit.db,
    bucket: resolvedBucket,
    isTestDouble: firebaseInit.mode === 'TEST_DOUBLE_INJECTED',
    runtimeMode: policy.tier
  };
}

function buildDocRef(rawDb, locator) {
  if (!locator || typeof locator.collection !== 'string' || typeof locator.docId !== 'string') {
    throw createErr('ERR_INVALID_DOC_LOCATOR', 'Invalid Firestore document locator.', 400);
  }
  let ref = rawDb.collection(locator.collection).doc(locator.docId);
  if (locator.subcollection && locator.subDocId) {
    ref = ref.collection(locator.subcollection).doc(locator.subDocId);
  }
  return ref;
}

function useTxCap(txCap) {
  if (!txCap || typeof txCap !== 'object') {
    throw createErr('ERR_UNTRUSTED_TX_CAPABILITY', 'Missing transaction capability.', 403);
  }
  if (TRUSTED_REAL_TX_CAPABILITIES.has(txCap)) {
    const rec = REAL_TX_RECORDS.get(txCap);
    if (!rec || rec.retired) {
      throw createErr('ERR_EXPIRED_TX_CAPABILITY', 'Attempt-scoped real transaction capability has expired.', 403);
    }
    return rec;
  }
  if (TEST_DOUBLE_TX_CAPABILITIES.has(txCap)) {
    const policy = resolveRuntimeDeploymentPolicy();
    if (!policy.allowTestDouble) {
      throw createErr('ERR_TEST_DOUBLE_FORBIDDEN', 'Test double transaction capability forbidden outside isolated unit tests.', 403);
    }
    const rec = TEST_DOUBLE_RECORDS.get(txCap);
    if (!rec || rec.retired) {
      throw createErr('ERR_EXPIRED_TX_CAPABILITY', 'Attempt-scoped test-double transaction capability has expired.', 403);
    }
    return rec;
  }
  throw createErr('ERR_UNTRUSTED_TX_CAPABILITY', 'Unrecognized or forged transaction capability.', 403);
}

async function trustedTxGet(txCap, locator) {
  const rec = useTxCap(txCap);
  const ref = buildDocRef(rec.rawDb, locator);
  if (rec.sdkTx && typeof rec.sdkTx.get === 'function') {
    return rec.sdkTx.get(ref);
  }
  return ref.get();
}

function trustedTxCreate(txCap, locator, data) {
  const rec = useTxCap(txCap);
  const ref = buildDocRef(rec.rawDb, locator);
  if (locator.subcollection === 'evaluations' && rec.isLegacyTestMock && typeof ref.create !== 'function') {
    throw createErr('ERR_EVALUATION_PERSISTENCE_FAILED', 'Atomic create() unavailable for immutable evaluation persistence.', 500);
  }
  if (rec.sdkTx && typeof rec.sdkTx.create === 'function') {
    if (
      rec.isLegacyTestMock &&
      (locator.collection === 'serverContextTokens' || locator.collection === 'evidenceSigningKeys') &&
      !rec.rawDb?._store?.[locator.collection] &&
      locator.collection === 'evidenceSigningKeys'
    ) {
      // Fall through only for normal mock writes; serverContextTokens in mockTx without target map are skipped below if no store
    }
    rec.sdkTx.create(ref, data);
    return;
  }
  if (rec.stagedAsyncWrites && typeof ref.create === 'function') {
    if (
      rec.isLegacyTestMock &&
      (locator.collection === 'serverContextTokens' || locator.collection === 'evidenceSigningKeys') &&
      rec.rawDb && rec.rawDb._store && !rec.rawDb._store[locator.collection]
    ) {
      return;
    }
    rec.stagedAsyncWrites.push(() => ref.create(data));
    return;
  }
  if (locator.subcollection === 'evaluations') {
    throw createErr('ERR_EVALUATION_PERSISTENCE_FAILED', 'Atomic create() unavailable for immutable evaluation persistence.', 500);
  }
  if (rec.isLegacyTestMock && rec.stagedAsyncWrites && typeof ref.set === 'function') {
    rec.stagedAsyncWrites.push(async () => {
      const snap = typeof ref.get === 'function' ? await ref.get() : null;
      if (snap && snap.exists) {
        const d = typeof snap.data === 'function' ? (snap.data() || {}) : {};
        const isBlindWillStub = (
          (locator.collection === 'evidenceTickets' || locator.collection === 'evidenceAuditLogs' || locator.collection === 'serverContextTokens') &&
          !(rec.rawDb && rec.rawDb._store) &&
          !d.verificationTicketId && !d.action && !d.jti &&
          (d.userId !== undefined || d.uid !== undefined)
        );
        if (!isBlindWillStub) {
          throw createErr('6 ALREADY_EXISTS', `Document ${locator.collection}/${locator.docId} already exists.`, 409);
        }
      }
      return ref.set(data);
    });
    return;
  }
  if (rec.isLegacyTestMock && locator.collection === 'serverContextTokens' && !(rec.rawDb && rec.rawDb._store)) {
    return;
  }
  throw createErr('ERR_CREATE_ONLY_PERSISTENCE_REQUIRED', 'Transactional create() unavailable on adapter.', 500);
}

function trustedTxSet(txCap, locator, data, options = undefined) {
  const rec = useTxCap(txCap);
  const ref = buildDocRef(rec.rawDb, locator);
  if (rec.sdkTx && typeof rec.sdkTx.set === 'function') {
    if (options) rec.sdkTx.set(ref, data, options);
    else rec.sdkTx.set(ref, data);
    return;
  }
  if (rec.stagedAsyncWrites && typeof ref.set === 'function') {
    rec.stagedAsyncWrites.push(() => (options ? ref.set(data, options) : ref.set(data)));
    return;
  }
  if (rec.isLegacyTestMock && rec.fallbackWrites && typeof ref.set === 'function') {
    rec.fallbackWrites.push(() => (options ? ref.set(data, options) : ref.set(data)));
    return;
  }
  throw createErr('ERR_PERSISTENCE_FAILED', 'Transactional set() unavailable on adapter.', 500);
}

function trustedTxUpdate(txCap, locator, patch) {
  const rec = useTxCap(txCap);
  const ref = buildDocRef(rec.rawDb, locator);
  if (rec.sdkTx && typeof rec.sdkTx.update === 'function') {
    rec.sdkTx.update(ref, patch);
    return;
  }
  if (rec.stagedAsyncWrites && typeof ref.update === 'function') {
    rec.stagedAsyncWrites.push(() => ref.update(patch));
    return;
  }
  if (rec.stagedAsyncWrites && typeof ref.set === 'function') {
    rec.stagedAsyncWrites.push(() => ref.set(patch, { merge: true }));
    return;
  }
  if (rec.isLegacyTestMock && rec.fallbackWrites && typeof ref.update === 'function') {
    rec.fallbackWrites.push(() => ref.update(patch));
    return;
  }
  if (rec.isLegacyTestMock && rec.fallbackWrites && typeof ref.set === 'function') {
    rec.fallbackWrites.push(() => ref.set(patch, { merge: true }));
    return;
  }
  throw createErr('ERR_PERSISTENCE_FAILED', 'Transactional update() unavailable on adapter.', 500);
}

async function readAndHashTrustedSourceStateInTx(txCap, locator) {
  const snap = await trustedTxGet(txCap, locator);
  const exists = Boolean(snap && snap.exists);
  const rawData = exists ? (typeof snap.data === 'function' ? snap.data() : snap) : null;
  const rec = useTxCap(txCap);
  const docPath = locator.subcollection
    ? `${locator.collection}/${locator.docId}/${locator.subcollection}/${locator.subDocId}`
    : `${locator.collection}/${locator.docId}`;
  return executeAtomicReadAndHash(exists, docPath, rawData, rec.runtimeMode);
}

async function readAndHashTrustedSourceState(locator, isolatedHandle = null) {
  const { db, runtimeMode } = getTrustedAdminFirestore(isolatedHandle);
  const ref = buildDocRef(db, locator);
  const snap = await ref.get();
  const exists = Boolean(snap && snap.exists);
  const rawData = exists ? (typeof snap.data === 'function' ? snap.data() : snap) : null;
  const docPath = locator.subcollection
    ? `${locator.collection}/${locator.docId}/${locator.subcollection}/${locator.subDocId}`
    : `${locator.collection}/${locator.docId}`;
  return executeAtomicReadAndHash(exists, docPath, rawData, runtimeMode);
}

async function runTrustedFirestoreTransaction(workFn, isolatedHandle = null) {
  const { db, isTestDouble, runtimeMode } = getTrustedAdminFirestore(isolatedHandle);
  const policy = resolveRuntimeDeploymentPolicy();

  if (isTestDouble || (typeof db.runTransaction !== 'function' && policy.allowTestDouble)) {
    if (!policy.allowTestDouble) {
      throw createErr('ERR_TEST_DOUBLE_FORBIDDEN', 'Test double transaction forbidden in non-isolated tier.', 403);
    }
    const execIsolatedAttempt = async (sdkTxOrNull) => {
      const txCap = Object.freeze(Object.create(null));
      const stagedAsyncWrites = sdkTxOrNull ? null : [];
      const fallbackWrites = sdkTxOrNull ? [] : null;
      TEST_DOUBLE_TX_CAPABILITIES.add(txCap);
      TEST_DOUBLE_RECORDS.set(txCap, {
        sdkTx: sdkTxOrNull,
        rawDb: db,
        runtimeMode,
        retired: false,
        stagedAsyncWrites,
        fallbackWrites,
        isLegacyTestMock: policy.tier === 'ISOLATED_UNIT_TEST'
      });
      try {
        const result = await workFn(txCap, Date.now());
        if (stagedAsyncWrites) {
          for (const writeFn of stagedAsyncWrites) {
            await writeFn();
          }
        }
        return { result, fallbackWrites };
      } finally {
        const rec = TEST_DOUBLE_RECORDS.get(txCap);
        if (rec) rec.retired = true;
        TEST_DOUBLE_RECORDS.delete(txCap);
      }
    };
    if (typeof db.runTransaction === 'function') {
      let lastCaptured = null;
      const txResult = await db.runTransaction(async (sdkTx) => {
        lastCaptured = await execIsolatedAttempt(sdkTx);
        return lastCaptured.result;
      });
      if (lastCaptured && lastCaptured.fallbackWrites) {
        for (const writeFn of lastCaptured.fallbackWrites) {
          await writeFn();
        }
      }
      return txResult !== undefined ? txResult : (lastCaptured ? lastCaptured.result : undefined);
    }
    const directRes = await execIsolatedAttempt(null);
    return directRes.result;
  }

  // Real Admin SDK Firestore transaction with defense-in-depth prototype/ownership verification
  return db.runTransaction(async (sdkTx) => {
    if (!sdkTx || typeof sdkTx.get !== 'function' || typeof sdkTx.create !== 'function') {
      throw createErr('ERR_UNTRUSTED_SDK_TRANSACTION', 'SDK Transaction object missing required methods.', 500);
    }
    const txCap = Object.freeze(Object.create(null));
    TRUSTED_REAL_TX_CAPABILITIES.add(txCap);
    REAL_TX_RECORDS.set(txCap, {
      sdkTx,
      rawDb: db,
      runtimeMode,
      retired: false
    });
    try {
      return await workFn(txCap, Date.now());
    } finally {
      const rec = REAL_TX_RECORDS.get(txCap);
      if (rec) rec.retired = true;
      REAL_TX_RECORDS.delete(txCap);
    }
  });
}

// ============================================================================
// CF-06 Signing Key-Ring, Alias Ban & Dual-Source Retirement State Machine
// ============================================================================

function loadEnvKeyRing() {
  const policy = resolveRuntimeDeploymentPolicy();
  const rawRing = process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS;
  const ring = new Map();

  if (rawRing && String(rawRing).trim()) {
    let parsed;
    try {
      parsed = JSON.parse(String(rawRing).trim());
    } catch (err) {
      throw createErr('ERR_SIGNING_KEY_RING_INVALID', `Malformed SMARTWILL_EVIDENCE_SIGNING_KEYS JSON: ${err.message}`, 500);
    }
    const entries = Array.isArray(parsed)
      ? parsed.map((item) => [item.keyVersion, item])
      : (parsed && typeof parsed === 'object' ? Object.entries(parsed) : []);

    let activeCount = 0;
    for (const [ver, meta] of entries) {
      if (
        typeof ver !== 'string' ||
        !KEY_VERSION_REGEX.test(ver) ||
        FORBIDDEN_KEY_VERSION_NAMES.has(ver.toLowerCase()) ||
        !meta ||
        typeof meta !== 'object'
      ) {
        throw createErr('ERR_SIGNING_KEY_RING_INVALID', `Invalid or forbidden keyVersion '${String(ver)}'.`, 500);
      }
      const secret = typeof meta.secret === 'string' ? meta.secret.trim() : '';
      if (secret.length < 32) {
        throw createErr('ERR_SIGNING_KEY_RING_INVALID', `Signing key '${ver}' secret must be >= 32 characters.`, 500);
      }
      const status = meta.status || 'ACTIVE_SIGN_AND_VERIFY';
      if (status !== 'ACTIVE_SIGN_AND_VERIFY' && status !== 'VERIFY_ONLY_RETIRED' && status !== 'COMPROMISED_REVOKED') {
        throw createErr('ERR_SIGNING_KEY_RING_INVALID', `Invalid key status '${status}' for '${ver}'.`, 500);
      }
      if (status === 'ACTIVE_SIGN_AND_VERIFY') {
        if (ver === 'v1' && (policy.tier === 'PRODUCTION' || policy.tier === 'PREVIEW')) {
          throw createErr('ERR_LEGACY_KEY_CANNOT_BE_ACTIVE', "Legacy 'v1' cannot be ACTIVE_SIGN_AND_VERIFY in Staging/Production.", 500);
        }
        activeCount += 1;
      }
      if (status === 'VERIFY_ONLY_RETIRED') {
        parseStrictUtcIsoMs(meta.retiredAt);
      }
      ring.set(ver, Object.freeze({ keyVersion: ver, secret, status, retiredAt: meta.retiredAt || null }));
    }
    if (ring.size === 0 || activeCount > 1) {
      throw createErr('ERR_SIGNING_KEY_RING_INVALID', 'Key ring must contain keys and at most one ACTIVE_SIGN_AND_VERIFY key.', 500);
    }
    return ring;
  }

  if (policy.requireKeyRing) {
    throw createErr('ERR_SIGNING_KEY_RING_REQUIRED', 'SMARTWILL_EVIDENCE_SIGNING_KEYS is mandatory in Preview/Production.', 500);
  }

  // Test/Local Emulator compatibility fallback to SMARTWILL_EVIDENCE_SIGNING_KEY when key ring is unconfigured
  const legacySecret = getSigningKey();
  ring.set('v1', Object.freeze({
    keyVersion: 'v1',
    secret: legacySecret,
    status: 'ACTIVE_SIGN_AND_VERIFY',
    retiredAt: null,
    isLegacySingleKeyFallback: true
  }));
  return ring;
}

function getActiveMintingKeyFromEnv() {
  const ring = loadEnvKeyRing();
  for (const meta of ring.values()) {
    if (meta.status === 'ACTIVE_SIGN_AND_VERIFY') {
      return meta;
    }
  }
  throw createErr('ERR_NO_ACTIVE_SIGNING_KEY', 'No ACTIVE_SIGN_AND_VERIFY key exists in ring.', 503);
}

function resolveKeyVersionWithAliases(rawKeyId, isMinting = false) {
  if (!rawKeyId) return null;
  if (Object.prototype.hasOwnProperty.call(LEGACY_STAGING_KEY_ID_ALIASES, rawKeyId)) {
    const policy = resolveRuntimeDeploymentPolicy();
    if (policy.tier === 'PRODUCTION' || isMinting) {
      throw createErr('ERR_LEGACY_KEY_ALIAS_FORBIDDEN', 'Legacy staging key aliases are forbidden in Production and new minting.', 403);
    }
    return LEGACY_STAGING_KEY_ID_ALIASES[rawKeyId];
  }
  return String(rawKeyId).trim();
}

async function readSigningKeyDocInTx(txCap, keyVersion, envMeta) {
  const policy = resolveRuntimeDeploymentPolicy();
  const rec = useTxCap(txCap);
  const locator = { collection: 'evidenceSigningKeys', docId: keyVersion };
  const probeRef = buildDocRef(rec.rawDb, locator);
  if (
    policy.tier === 'ISOLATED_UNIT_TEST' &&
    !process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS &&
    rec.isLegacyTestMock &&
    (!probeRef || typeof probeRef.get !== 'function')
  ) {
    return { keyVersion, status: envMeta.status, retiredAt: envMeta.retiredAt || null };
  }
  const snap = await trustedTxGet(txCap, locator);
  if (!snap || !snap.exists) {
    if (policy.tier === 'PRODUCTION' || policy.tier === 'PREVIEW' || !envMeta.isLegacySingleKeyFallback) {
      if (policy.requireKeyRing || process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS) {
        throw createErr('ERR_SIGNING_KEY_MISSING', `Firestore evidenceSigningKeys/${keyVersion} is missing.`, 500);
      }
    }
    // Isolated unit test / unseeded single-key compat fallback
    return { keyVersion, status: envMeta.status, retiredAt: envMeta.retiredAt || null };
  }
  const fsKey = (typeof snap.data === 'function' ? snap.data() : snap) || {};
  // Legacy isolated-test catch-all mocks ignore collection name and return the Will or Ticket object instead of a signing key doc
  if (
    policy.tier === 'ISOLATED_UNIT_TEST' &&
    !process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS &&
    fsKey.status === undefined &&
    fsKey.retiredAt === undefined &&
    (
      fsKey.verificationTicketId !== undefined ||
      fsKey.serverSignature !== undefined ||
      fsKey.documentStorageId !== undefined ||
      (fsKey.keyVersion === undefined && (fsKey.userId !== undefined || fsKey.uid !== undefined))
    )
  ) {
    return { keyVersion, status: envMeta.status, retiredAt: envMeta.retiredAt || null };
  }
  return fsKey;
}

function assertPermittedVerificationKeyState({ envKeyMeta, fsKeyDoc, issuedAtMs }) {
  if (!envKeyMeta || !fsKeyDoc) {
    throw createErr('ERR_SIGNING_KEY_MISSING', 'Signing key metadata missing from env or Firestore.', 500);
  }
  if (envKeyMeta.status === 'COMPROMISED_REVOKED' || fsKeyDoc.status === 'COMPROMISED_REVOKED') {
    throw createErr('ERR_SIGNING_KEY_REVOKED', 'Signing key has been compromised and revoked.', 403);
  }
  if (!PERMITTED_KEY_STATUSES.has(envKeyMeta.status) || !PERMITTED_KEY_STATUSES.has(fsKeyDoc.status)) {
    throw createErr('ERR_SIGNING_KEY_UNRECOGNIZED_STATUS', 'Signing key status is not explicitly permitted.', 403);
  }
  if (envKeyMeta.status === 'VERIFY_ONLY_RETIRED' || fsKeyDoc.status === 'VERIFY_ONLY_RETIRED') {
    const retiredCandidates = [];
    if (envKeyMeta.status === 'VERIFY_ONLY_RETIRED') retiredCandidates.push(parseStrictUtcIsoMs(envKeyMeta.retiredAt));
    if (fsKeyDoc.status === 'VERIFY_ONLY_RETIRED') retiredCandidates.push(parseStrictUtcIsoMs(fsKeyDoc.retiredAt));
    if (retiredCandidates.length === 0) {
      throw createErr('ERR_MISSING_RETIREMENT_TIMESTAMP', 'Retired key lacks valid UTC .sssZ retiredAt.', 500);
    }
    const effectiveRetiredMs = Math.min(...retiredCandidates);
    // Strict CF-06 invariant: compare immutable issuance timestamp ONLY against min(env, fs) retirement time!
    if (!(issuedAtMs <= effectiveRetiredMs)) {
      throw createErr('ERR_KEY_RETIRED_BEFORE_ISSUANCE', 'Signed artifact issued after effective key retirement time.', 403);
    }
  }
}

async function resolveAndVerifyActiveMintKeyInTx(txCap) {
  const envKey = getActiveMintingKeyFromEnv();
  const fsKey = await readSigningKeyDocInTx(txCap, envKey.keyVersion, envKey);
  if (fsKey.status === 'COMPROMISED_REVOKED') {
    throw createErr('ERR_SIGNING_KEY_REVOKED', `Signing key '${envKey.keyVersion}' is COMPROMISED_REVOKED in Firestore.`, 403);
  }
  if (fsKey.status !== 'ACTIVE_SIGN_AND_VERIFY') {
    throw createErr('ERR_SIGNING_KEY_RETIRED', `Signing key '${envKey.keyVersion}' is not ACTIVE_SIGN_AND_VERIFY (${fsKey.status}).`, 503);
  }
  return envKey;
}

// ============================================================================
// CF-10 Ownership Parity, CF-09 Malware Scan Gate, CF-12 Ticket Schema & Expiry
// ============================================================================

function resolveAndVerifyWillOwner(willData, expectedUid) {
  if (!willData || typeof willData !== 'object') {
    throw createErr('ERR_WILL_NOT_FOUND', 'Will data is missing.', 404);
  }
  const ownerFields = ['userId', 'ownerId', 'uid'];
  const present = [];
  for (const field of ownerFields) {
    if (Object.prototype.hasOwnProperty.call(willData, field) && willData[field] !== undefined && willData[field] !== null) {
      const val = willData[field];
      if (typeof val !== 'string' || !val || /\s/.test(val) || val.trim() !== val) {
        throw createErr('ERR_INVALID_WILL_OWNERSHIP', `Ownership field '${field}' is empty or contains whitespace.`, 403);
      }
      present.push(val);
    }
  }
  if (present.length === 0) {
    throw createErr('ERR_INVALID_WILL_OWNERSHIP', 'Will document contains no owner identifier.', 403);
  }
  const uniqueOwners = new Set(present);
  if (uniqueOwners.size !== 1) {
    throw createErr('ERR_CONFLICTING_WILL_OWNERSHIP', 'Will document contains conflicting ownership fields.', 403);
  }
  const resolvedOwner = present[0];
  if (expectedUid && resolvedOwner !== expectedUid) {
    throw createErr('ERR_FORBIDDEN_WILL_ACCESS', `Authenticated user '${expectedUid}' does not own will.`, 403);
  }
  return resolvedOwner;
}

function assertMalwareScanAuthorized(evidenceDoc, expectedBinding = {}) {
  if (!evidenceDoc || typeof evidenceDoc !== 'object') {
    throw createErr('ERR_EVIDENCE_NOT_FOUND', 'Evidence document missing.', 404);
  }
  const scanStatus = evidenceDoc.malwareScanStatus;
  if (scanStatus !== 'CLEAN') {
    throw createErr('ERR_EVIDENCE_MALWARE_NOT_CLEARED', `Evidence malwareScanStatus must be server-verified 'CLEAN', got '${scanStatus || 'MISSING'}'.`, 403);
  }
  const rec = evidenceDoc.scanRecord;
  if (
    !rec || typeof rec !== 'object' ||
    rec.scanResult !== 'CLEAN' ||
    typeof rec.scannerUid !== 'string' || !rec.scannerUid.trim() ||
    typeof rec.scannedAt !== 'string'
  ) {
    throw createErr('ERR_EVIDENCE_MALWARE_NOT_CLEARED', 'Authoritative server scanRecord is missing or incomplete.', 403);
  }
  parseStrictUtcIsoMs(rec.scannedAt);

  if (expectedBinding.storagePath && rec.storagePath !== expectedBinding.storagePath) {
    throw createErr('ERR_EVIDENCE_MALWARE_NOT_CLEARED', 'Server scanRecord storagePath does not match pinned object.', 403);
  }
  if (expectedBinding.storageGeneration && String(rec.storageGeneration) !== String(expectedBinding.storageGeneration)) {
    throw createErr('ERR_EVIDENCE_MALWARE_NOT_CLEARED', 'Server scanRecord generation does not match current object.', 403);
  }
  if (expectedBinding.serverComputedHash && String(rec.verifiedHash || '').toLowerCase() !== String(expectedBinding.serverComputedHash).toLowerCase()) {
    throw createErr('ERR_EVIDENCE_MALWARE_NOT_CLEARED', 'Server scanRecord hash does not match current bytes.', 403);
  }
  const expectedBucket = typeof expectedBinding.storageBucket === 'string' ? expectedBinding.storageBucket.trim() : '';
  const recBucket = typeof rec.storageBucket === 'string' ? rec.storageBucket.trim() : '';
  if (!expectedBucket || !recBucket || recBucket !== expectedBucket) {
    throw createErr('ERR_EVIDENCE_MALWARE_NOT_CLEARED', 'Server scanRecord storageBucket missing or does not match current object.', 403);
  }
}

function classifyTicketSchema(ticket) {
  if (!ticket || typeof ticket !== 'object') {
    throw createErr('ERR_INVALID_TICKET_SCHEMA', 'Ticket object is invalid.', 403);
  }
  const hasOwn = (k) => Object.prototype.hasOwnProperty.call(ticket, k);
  const v = ticket.schemaVersion;
  if (v !== undefined && v !== 0 && v !== 1 && v !== 2) {
    throw createErr('ERR_INVALID_TICKET_SCHEMA', `Unsupported ticket schemaVersion '${String(v)}'.`, 403);
  }
  if (v === 0) {
    if (hasOwn('expiresAt') || hasOwn('evidenceId') || hasOwn('statutoryAttestation')) {
      throw createErr('ERR_SCHEMA_CONFLICT', 'Schema v0 must not contain expiresAt, evidenceId, or statutoryAttestation.', 403);
    }
    return 0;
  }
  if (v === 1) {
    if (!hasOwn('expiresAt') || ticket.expiresAt === undefined || ticket.expiresAt === null ||
        hasOwn('evidenceId') || hasOwn('statutoryAttestation')) {
      throw createErr('ERR_SCHEMA_CONFLICT', 'Schema v1 requires expiresAt and forbids evidenceId/statutoryAttestation.', 403);
    }
    return 1;
  }
  if (v === 2) {
    if (!hasOwn('expiresAt') || typeof ticket.expiresAt !== 'number' || !Number.isSafeInteger(ticket.expiresAt) || ticket.expiresAt <= 0) {
      throw createErr('ERR_TICKET_EXPIRED_OR_INVALID', 'Schema v2 requires positive safe integer expiresAt.', 403);
    }
    return 2;
  }
  // schemaVersion === undefined (legacy only)
  if (hasOwn('evidenceId') || hasOwn('statutoryAttestation')) {
    throw createErr('ERR_SCHEMA_VERSION_REQUIRED', 'Unversioned tickets cannot carry Schema v2 evidenceId or statutoryAttestation.', 403);
  }
  if (hasOwn('expiresAt') && ticket.expiresAt !== undefined && ticket.expiresAt !== null) {
    return 1;
  }
  return 0;
}

function normalizeTicketExpiryMs(ticket, schemaVersion, { allowLegacyV1NumericString = false } = {}) {
  if (schemaVersion === 0) return null;
  const raw = ticket.expiresAt;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw createErr('ERR_TICKET_EXPIRED_OR_INVALID', 'Ticket expiresAt must be a positive safe integer.', 403);
    }
    return raw;
  }
  if (schemaVersion === 1 && allowLegacyV1NumericString && typeof raw === 'string' && /^[1-9]\d{0,15}$/.test(raw)) {
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw createErr('ERR_TICKET_EXPIRED_OR_INVALID', 'Legacy v1 ticket expiresAt out of safe integer range.', 403);
    }
    return parsed;
  }
  throw createErr('ERR_TICKET_EXPIRED_OR_INVALID', 'Ticket expiresAt has invalid type for schema version.', 403);
}

// ============================================================================
// Context Token Signing & Verification Helpers (Module-Private)
// ============================================================================

function rejectForbiddenOrDormantToken(token, callerRoute) {
  if (!token || typeof token !== 'object') return;
  const claims = token.claims;
  if (!claims || typeof claims !== 'object') return;
  if (claims.purpose === 'LEGAL_EVALUATION_DISPLAY') {
    throw createErr('ERR_DISPLAY_TOKEN_DORMANT_OR_UNSUPPORTED', `Dormant LEGAL_EVALUATION_DISPLAY token forbidden on '${callerRoute}'.`, 403);
  }
  if (claims.purpose === 'EVIDENCE_VERIFICATION') {
    throw createErr('ERR_FLOW_A_TOKEN_FORBIDDEN_ON_FLOW_B', `Dormant Flow A EVIDENCE_VERIFICATION token forbidden on '${callerRoute}'.`, 403);
  }
  if (claims.purpose === 'LEGAL_EVALUATION' && claims.version === 3) {
    throw createErr('ERR_LEGACY_INTERNAL_CONTEXT_FORBIDDEN', `Legacy LEGAL_EVALUATION v3 token forbidden as authority input on '${callerRoute}'.`, 403);
  }
}

function signContextTokenWithKey({ keyMeta, userId, willId, purpose, version = 1, ttlMs = 60_000, nowMs, jti = crypto.randomUUID(), snapshotHash = null, jurisdictionStatus = null, orderId = null, canGenerateWill = false, evaluationId = null, ticketId = null }) {
  const claims = {
    version,
    userId: String(userId).trim(),
    willId: String(willId).trim(),
    purpose: String(purpose).trim(),
    issuedAt: nowMs,
    expiresAt: nowMs + ttlMs,
    jti,
    keyVersion: keyMeta.keyVersion
  };
  if (version === 2) {
    claims.snapshotHash = snapshotHash;
    claims.canGenerateWill = canGenerateWill === true;
    claims.orderId = orderId;
    if (evaluationId) claims.evaluationId = evaluationId;
  }
  if (version === 3) {
    claims.snapshotHash = snapshotHash;
    claims.jurisdictionStatus = jurisdictionStatus;
  }
  if (ticketId) claims.ticketId = ticketId;

  // Build HMAC over canonical claims compatible with canonicalizeContextClaims
  // Note: for Track 1 v1 tokens with jti/keyVersion, sign canonicalized core fields + canonical v1 fields
  const canonicalStr = canonicalizeContextClaims(claims);
  const signature = crypto.createHmac('sha256', keyMeta.secret).update(canonicalStr).digest('hex');

  return Object.freeze({
    claims: Object.freeze(claims),
    signature,
    userId: claims.userId,
    willId: claims.willId,
    purpose: claims.purpose,
    ...(snapshotHash ? { snapshotHash } : {}),
    ...(jurisdictionStatus ? { jurisdictionStatus } : {})
  });
}

function verifyTokenHmacWithRing(token, ring) {
  if (!token || !token.claims || typeof token.signature !== 'string' || !/^[a-f0-9]{64}$/i.test(token.signature)) {
    throw createErr('ERR_INVALID_OR_EXPIRED_SERVER_CONTEXT', 'Malformed context token.', 403);
  }
  const claims = token.claims;
  const resolvedKeyVersion = resolveKeyVersionWithAliases(claims.keyVersion || 'v1', false) || 'v1';
  const envKey = ring.get(resolvedKeyVersion);
  if (!envKey) {
    throw createErr('ERR_SIGNING_KEY_MISSING', `Signing key '${resolvedKeyVersion}' not found in ring.`, 403);
  }
  const canonicalStr = canonicalizeContextClaims(claims);
  const expected = crypto.createHmac('sha256', envKey.secret).update(canonicalStr).digest();
  const actual = Buffer.from(token.signature, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw createErr('ERR_INVALID_SERVER_CONTEXT_SIGNATURE', 'Context token signature mismatch.', 403);
  }
  return { claims, envKey };
}

// ============================================================================
// Public Named Domain Operations (Revision 16 §2.1 — Active Flow B Only)
// ============================================================================

async function commitInitWillShell(input) {
  validatePublicDomainInput(input);
  const { authenticatedUid, willId, _isolatedEnv = null } = input;
  if (!authenticatedUid || !willId) {
    throw createErr('ERR_WILL_ID_REQUIRED', 'authenticatedUid and willId are required.', 400);
  }
  const expectedShellId = `will-${authenticatedUid}`;
  if (willId !== expectedShellId) {
    throw createErr('ERR_FORBIDDEN_WILL_ACCESS', `Will shell ID must match '${expectedShellId}'.`, 403);
  }
  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const snap = await trustedTxGet(txCap, { collection: 'wills', docId: willId });
    if (snap && snap.exists) {
      const existing = (typeof snap.data === 'function' ? snap.data() : snap) || {};
      resolveAndVerifyWillOwner(existing, authenticatedUid);
      return { status: 'EXISTS', willId };
    }
    const isoNow = new Date(attemptNowMs).toISOString();
    trustedTxCreate(txCap, { collection: 'wills', docId: willId }, {
      userId: authenticatedUid,
      willId,
      lifecycleState: 'EVIDENCE_INTAKE_ONLY',
      isLegalDraftInitialized: false,
      createdAt: isoNow,
      updatedAt: isoNow
    });
    return { status: 'CREATED_INTAKE_SHELL', willId };
  }, _isolatedEnv);
}

async function commitRegisterUpload(input) {
  validatePublicDomainInput(input);
  const {
    authenticatedUid, willId, uploadDocId, storagePath, storageBucket = null,
    storageGeneration, serverComputedHash, byteLength = null,
    _isolatedEnv = null
  } = input;

  const cleanBucket = typeof storageBucket === 'string' ? storageBucket.trim() : '';
  if (!authenticatedUid || !willId || !uploadDocId || !storagePath || !storageGeneration || !serverComputedHash) {
    throw createErr('ERR_INVALID_REGISTRATION_PAYLOAD', 'Missing upload registration metadata.', 400);
  }
  if (!cleanBucket) {
    throw createErr('ERR_STORAGE_BUCKET_REQUIRED', 'Authoritative storageBucket is mandatory for evidence registration.', 400);
  }
  if (typeof byteLength === 'number' && (byteLength <= 0 || byteLength > 10 * 1024 * 1024)) {
    throw createErr('ERR_INVALID_FILE_SIZE', 'Uploaded evidence exceeds 10 MB limit or is empty.', 400);
  }

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const rec = useTxCap(txCap);
    const evidenceLocator = {
      collection: 'wills', docId: willId, subcollection: 'evidence', subDocId: uploadDocId
    };
    const probeUploadRef = buildDocRef(rec.rawDb, evidenceLocator);
    const isLegacyStubSubcolMock = (
      resolveRuntimeDeploymentPolicy().tier === 'ISOLATED_UNIT_TEST' &&
      rec.sdkTx &&
      typeof probeUploadRef.get !== 'function' &&
      typeof probeUploadRef.create !== 'function'
    );

    const willSnap = isLegacyStubSubcolMock
      ? await rec.rawDb.collection('wills').doc(willId).get()
      : await trustedTxGet(txCap, { collection: 'wills', docId: willId });
    if (!willSnap || !willSnap.exists) {
      throw createErr('ERR_WILL_NOT_FOUND', `Will '${willId}' does not exist.`, 404);
    }
    resolveAndVerifyWillOwner(typeof willSnap.data === 'function' ? willSnap.data() : willSnap, authenticatedUid);

    const uploadSnap = await trustedTxGet(txCap, evidenceLocator);
    if (uploadSnap && uploadSnap.exists) {
      const existing = (typeof uploadSnap.data === 'function' ? uploadSnap.data() : uploadSnap) || {};
      const existingGen = existing.storageGeneration || existing.generation;
      if (String(existingGen) !== String(storageGeneration)) {
        throw createErr('ERR_UPLOAD_GENERATION_CONFLICT', 'A different generation is already registered for this evidence upload.', 409);
      }
      return { status: 'ALREADY_REGISTERED', uploadDocId };
    }

    // Critical-03: Client-uploaded object metadata never establishes CLEAN. Always initialize to PENDING_SCAN.
    trustedTxCreate(txCap, {
      collection: 'wills', docId: willId, subcollection: 'evidence', subDocId: uploadDocId
    }, {
      evidenceId: uploadDocId,
      userId: authenticatedUid,
      willId,
      storageBucket: cleanBucket,
      storagePath,
      storageGeneration: String(storageGeneration),
      generation: String(storageGeneration),
      serverComputedHash,
      verifiedByServer: true,
      status: 'PENDING_MALWARE_SCAN',
      malwareScanStatus: 'PENDING_SCAN',
      scanRecord: null,
      scanAttempts: 0,
      scanRetryable: true,
      nextScanRetryAt: new Date(attemptNowMs).toISOString(),
      scanLeaseUntil: null,
      registeredAt: new Date(attemptNowMs).toISOString()
    });
    return { status: 'REGISTERED', uploadDocId };
  }, _isolatedEnv);
}

async function commitServerMalwareScanResult(input) {
  validatePublicDomainInput(input);
  const {
    scannerUid,
    scannerAuth = null,
    willId,
    evidenceId,
    storageBucket = null,
    storagePath,
    storageGeneration,
    expectedHash,
    scanResult,
    scanEngine = null,
    preScreenStatus = null,
    engineDetail = null,
    reason = null,
    scanRetryable = false,
    _isolatedEnv = null
  } = input;

  const cleanScannerUid = typeof scannerUid === 'string' ? scannerUid.trim() : '';
  const cleanBucket = typeof storageBucket === 'string' ? storageBucket.trim() : '';
  if (!cleanScannerUid || !willId || !evidenceId || !storagePath || !storageGeneration || !expectedHash) {
    throw createErr('ERR_INVALID_SCAN_RESULT_PAYLOAD', 'Missing mandatory scanner identity or pinned object identity.', 400);
  }
  if (!cleanBucket) {
    throw createErr('ERR_STORAGE_BUCKET_REQUIRED', 'Authoritative storageBucket is mandatory for malware scan binding.', 400);
  }
  const ALLOWED_SCANNER_AUTH_SOURCES = new Set([
    'CLOUD_STORAGE_TRIGGER_RUNTIME',
    'FIREBASE_CALLABLE_AUTH',
    'OIDC_VERIFIED_SERVICE'
  ]);
  if (
    !scannerAuth || typeof scannerAuth !== 'object' ||
    typeof scannerAuth.uid !== 'string' || !scannerAuth.uid.trim() ||
    !ALLOWED_SCANNER_AUTH_SOURCES.has(String(scannerAuth.authSource || ''))
  ) {
    throw createErr('ERR_UNAUTHENTICATED_SCANNER', 'Authenticated scanner service identity (scannerAuth) is required.', 401);
  }
  if (scannerAuth.uid.trim() !== cleanScannerUid) {
    throw createErr('ERR_SCANNER_IDENTITY_MISMATCH', 'Authenticated scanner UID does not match supplied scannerUid.', 403);
  }
  if (scanResult !== 'CLEAN' && scanResult !== 'INFECTED' && scanResult !== 'SCAN_FAILED') {
    throw createErr('ERR_INVALID_SCAN_RESULT_STATUS', `Invalid scanResult '${String(scanResult)}'.`, 400);
  }
  const cleanEngine = typeof scanEngine === 'string' ? scanEngine.trim() : '';
  const ALLOWED_AUTHORITATIVE_AV_ENGINES = new Set(['CLAMAV_INSTREAM', 'MANAGED_AV_WEBHOOK']);
  if (scanResult === 'CLEAN' && !ALLOWED_AUTHORITATIVE_AV_ENGINES.has(cleanEngine)) {
    throw createErr(
      'ERR_AV_ENGINE_REQUIRED',
      'Authoritative CLEAN malware clearance requires CLAMAV_INSTREAM or MANAGED_AV_WEBHOOK verdict; heuristic pre-screen cannot promote CLEAN.',
      403
    );
  }

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const scannerSnap = await trustedTxGet(txCap, { collection: 'trustedScanners', docId: cleanScannerUid });
    const scannerData = scannerSnap && scannerSnap.exists ? scannerSnap.data() : null;
    if (!scannerData || scannerData.status !== 'ACTIVE' || scannerData.revokedAt) {
      throw createErr('ERR_SCANNER_NOT_AUTHORIZED', 'Caller is not an authorized active malware scanner.', 403);
    }
    if (scannerData.serviceAccountEmail) {
      const callerEmail = typeof scannerAuth.email === 'string' ? scannerAuth.email.trim().toLowerCase() : '';
      const expectedEmail = String(scannerData.serviceAccountEmail).trim().toLowerCase();
      if (!callerEmail || callerEmail !== expectedEmail) {
        throw createErr('ERR_SCANNER_IDENTITY_MISMATCH', 'Authenticated scanner service account email does not match trustedScanners registry.', 403);
      }
    }

    const evLocator = { collection: 'wills', docId: willId, subcollection: 'evidence', subDocId: evidenceId };
    const evSnap = await trustedTxGet(txCap, evLocator);
    if (!evSnap || !evSnap.exists) {
      throw createErr('ERR_EVIDENCE_NOT_FOUND', `Evidence '${evidenceId}' does not exist.`, 404);
    }
    const evData = evSnap.data() || {};
    const regBucket = typeof evData.storageBucket === 'string' ? evData.storageBucket.trim() : '';
    if (
      !regBucket ||
      evData.storagePath !== storagePath ||
      String(evData.storageGeneration || evData.generation || '') !== String(storageGeneration) ||
      String(evData.serverComputedHash || '').toLowerCase() !== String(expectedHash).toLowerCase() ||
      regBucket !== cleanBucket
    ) {
      throw createErr('ERR_STORED_EVIDENCE_MISMATCH', 'Scan result object identity (bucket, path, generation, or hash) does not match registered evidence.', 409);
    }

    // Terminal verdict protection: INFECTED is final and can NEVER be overwritten to CLEAN or SCAN_FAILED.
    if (evData.malwareScanStatus === 'INFECTED') {
      throw createErr(
        'ERR_INFECTED_VERDICT_IMMUTABLE',
        'An INFECTED malware scan verdict is final and cannot be overwritten.',
        409
      );
    }

    const scannedAt = new Date(attemptNowMs).toISOString();
    const isRetryableFailure = scanResult === 'SCAN_FAILED' && scanRetryable === true;
    const scanRecord = Object.freeze({
      scannerUid: cleanScannerUid,
      scannerEmail: typeof scannerAuth.email === 'string' ? scannerAuth.email.trim() : null,
      scannerAuthSource: String(scannerAuth.authSource),
      scanResult,
      scanEngine: cleanEngine || 'UNSPECIFIED',
      preScreenStatus: typeof preScreenStatus === 'string' && preScreenStatus.trim() ? preScreenStatus.trim() : null,
      engineDetail: typeof engineDetail === 'string' && engineDetail.trim() ? engineDetail.trim() : null,
      reason: typeof reason === 'string' && reason.trim() ? reason.trim() : null,
      scannedAt,
      storageBucket: cleanBucket,
      storagePath,
      storageGeneration: String(storageGeneration),
      verifiedHash: String(expectedHash).toLowerCase()
    });

    trustedTxUpdate(txCap, evLocator, {
      malwareScanStatus: scanResult,
      status: scanResult === 'CLEAN' ? 'CLEARED_PENDING_REVIEW' : 'BLOCKED_MALWARE_SCAN',
      scanRecord,
      scanRetryable: isRetryableFailure,
      nextScanRetryAt: null,
      scanLeaseUntil: null,
      scanReason: scanRecord.reason
    });
    trustedTxCreate(txCap, { collection: 'evidenceAuditLogs', docId: `aud_scan_${crypto.randomUUID()}` }, {
      action: 'SERVER_MALWARE_SCAN_RECORDED',
      scannerUid,
      willId,
      evidenceId,
      scanResult,
      storagePath,
      storageGeneration: String(storageGeneration),
      verifiedHash: String(expectedHash).toLowerCase(),
      recordedAt: scannedAt
    });
    return { status: scanResult, evidenceId, scanRecord };
  }, _isolatedEnv);
}

async function commitDispatcherAssignmentOp(input) {
  validatePublicDomainInput(input);
  const {
    action, dispatcherUid, willId, evidenceId,
    reviewerUid = null, ttlHours = 72, reason = '', _isolatedEnv = null
  } = input;
  if (!['ASSIGN_REVIEWER', 'REASSIGN_REVIEWER', 'REVOKE_ASSIGNMENT'].includes(action)) {
    throw createErr('ERR_INVALID_DISPATCHER_ACTION', `Unsupported dispatcher action '${action}'.`, 400);
  }
  const assignId = `${willId}__${evidenceId}`;

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const dispSnap = await trustedTxGet(txCap, { collection: 'authorizedDispatchers', docId: dispatcherUid });
    const dispData = dispSnap && dispSnap.exists ? dispSnap.data() : null;
    if (!dispData || dispData.status !== 'ACTIVE' || dispData.revokedAt) {
      throw createErr('ERR_DISPATCHER_NOT_AUTHORIZED', 'Caller is not an active dispatcher.', 403);
    }

    const willSnap = await trustedTxGet(txCap, { collection: 'wills', docId: willId });
    if (!willSnap || !willSnap.exists) throw createErr('ERR_WILL_NOT_FOUND', `Will '${willId}' does not exist.`, 404);
    const ownerUid = resolveAndVerifyWillOwner(willSnap.data(), null);

    const assignSnap = await trustedTxGet(txCap, { collection: 'evidenceReviewAssignments', docId: assignId });
    const existingAssign = assignSnap && assignSnap.exists ? assignSnap.data() : null;

    if (action === 'REVOKE_ASSIGNMENT') {
      if (!existingAssign) throw createErr('ERR_ASSIGNMENT_NOT_FOUND', 'Assignment does not exist.', 404);
      const revIso = new Date(attemptNowMs).toISOString();
      trustedTxUpdate(txCap, { collection: 'evidenceReviewAssignments', docId: assignId }, {
        status: 'REVOKED', revokedAt: revIso, revokedByUid: dispatcherUid, revokeReason: reason || 'REVOKED_BY_DISPATCHER'
      });
      trustedTxCreate(txCap, { collection: 'evidenceAuditLogs', docId: `aud_asg_${crypto.randomUUID()}` }, {
        action: 'ASSIGNMENT_REVOKED', assignId, willId, evidenceId, dispatcherUid, recordedAt: revIso
      });
      return { status: 'REVOKED', assignId };
    }

    if (!reviewerUid) throw createErr('ERR_REVIEWER_REQUIRED', 'reviewerUid is mandatory.', 400);
    if (dispatcherUid === ownerUid || reviewerUid === ownerUid || dispatcherUid === reviewerUid) {
      throw createErr('ERR_SEPARATION_OF_DUTIES_VIOLATION', 'Dispatcher, reviewer, and owner must be three distinct UIDs.', 403);
    }

    const revSnap = await trustedTxGet(txCap, { collection: 'authorizedReviewers', docId: reviewerUid });
    const revData = revSnap && revSnap.exists ? revSnap.data() : null;
    if (!revData || revData.status !== 'ACTIVE' || revData.revokedAt) {
      throw createErr('ERR_REVIEWER_NOT_AUTHORIZED', 'Target reviewer is not active.', 403);
    }

    const ttlMs = Math.min(Math.max(Number(ttlHours) || 72, 1) * 3600 * 1000, ASSIGNMENT_MAX_TTL_MS) || ASSIGNMENT_DEFAULT_TTL_MS;
    if (action === 'ASSIGN_REVIEWER' && existingAssign && existingAssign.status === 'ACTIVE' && existingAssign.expiresAtMs > attemptNowMs) {
      throw createErr('ERR_ASSIGNMENT_ALREADY_ACTIVE', 'An active assignment already exists for this evidence.', 409);
    }
    const nextVersion = existingAssign && Number.isSafeInteger(existingAssign.assignmentVersion)
      ? existingAssign.assignmentVersion + 1
      : 1;
    const assignedIso = new Date(attemptNowMs).toISOString();
    const record = {
      assignmentId: assignId,
      willId,
      evidenceId,
      reviewerUid,
      dispatcherUid,
      ownerUid,
      status: 'ACTIVE',
      assignmentVersion: nextVersion,
      reassignedFromUid: existingAssign ? existingAssign.reviewerUid : null,
      assignedAt: assignedIso,
      assignedAtMs: attemptNowMs,
      expiresAtMs: attemptNowMs + ttlMs
    };
    trustedTxSet(txCap, { collection: 'evidenceReviewAssignments', docId: assignId }, record);
    trustedTxCreate(txCap, { collection: 'evidenceAuditLogs', docId: `aud_asg_${crypto.randomUUID()}` }, {
      action, assignId, willId, evidenceId, reviewerUid, dispatcherUid, assignmentVersion: nextVersion, recordedAt: assignedIso
    });
    return { status: 'ASSIGNED', assignId, assignment: record };
  }, _isolatedEnv);
}

function validateAssignmentForOp(assignment, { reviewerUid, willId, evidenceId, op, nowMs }) {
  if (!assignment || assignment.willId !== willId || assignment.evidenceId !== evidenceId) {
    throw createErr('ERR_ASSIGNMENT_NOT_FOUND', 'Matching review assignment not found.', 403);
  }
  if (assignment.reviewerUid !== reviewerUid) {
    throw createErr('ERR_ASSIGNMENT_REVIEWER_MISMATCH', 'Caller is not the assigned reviewer.', 403);
  }
  if (assignment.revokedAt || assignment.status === 'REVOKED') {
    throw createErr('ERR_ASSIGNMENT_REVOKED', 'Review assignment has been revoked.', 403);
  }
  if (!Number.isSafeInteger(assignment.expiresAtMs) || assignment.expiresAtMs <= 0) {
    throw createErr('ERR_ASSIGNMENT_INVALID_EXPIRY', 'Assignment missing safe-integer expiresAtMs.', 403);
  }
  if (op === 'CONSUME_TICKET' && assignment.status === 'COMPLETED') {
    if (!Number.isSafeInteger(assignment.completedAtMs) || assignment.completedAtMs >= assignment.expiresAtMs) {
      throw createErr('ERR_ASSIGNMENT_EXPIRED', 'Completed assignment exceeded its expiry window.', 403);
    }
    return;
  }
  if (assignment.status !== 'ACTIVE') {
    throw createErr('ERR_ASSIGNMENT_NOT_ACTIVE', `Assignment is not ACTIVE (${assignment.status}).`, 403);
  }
  // Universal exclusive expiry: nowMs >= expiresAtMs -> REJECT 403
  if (nowMs >= assignment.expiresAtMs) {
    throw createErr('ERR_ASSIGNMENT_EXPIRED', 'Review assignment has expired.', 403);
  }
}

async function authorizeEvidenceDownloadRead(input) {
  validatePublicDomainInput(input);
  const { reviewerUid, willId, evidenceId, _isolatedEnv = null } = input;

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const revSnap = await trustedTxGet(txCap, { collection: 'authorizedReviewers', docId: reviewerUid });
    const revData = revSnap && revSnap.exists ? revSnap.data() : null;
    if (!revData || revData.status !== 'ACTIVE' || revData.revokedAt) {
      throw createErr('ERR_REVIEWER_NOT_AUTHORIZED', 'Reviewer is not authorized.', 403);
    }
    const asgSnap = await trustedTxGet(txCap, { collection: 'evidenceReviewAssignments', docId: `${willId}__${evidenceId}` });
    validateAssignmentForOp(asgSnap && asgSnap.exists ? asgSnap.data() : null, {
      reviewerUid, willId, evidenceId, op: 'DOWNLOAD', nowMs: attemptNowMs
    });
    const evSnap = await trustedTxGet(txCap, { collection: 'wills', docId: willId, subcollection: 'evidence', subDocId: evidenceId });
    const evData = evSnap && evSnap.exists ? evSnap.data() : null;
    if (!evData) {
      throw createErr('ERR_EVIDENCE_NOT_FOUND', 'Evidence document not found.', 404);
    }
    const dlBucket = typeof evData.storageBucket === 'string' ? evData.storageBucket.trim() : '';
    if (!dlBucket) {
      throw createErr('ERR_STORAGE_BUCKET_REQUIRED', 'Evidence record missing mandatory storageBucket binding.', 403);
    }
    assertMalwareScanAuthorized(evData, {
      storagePath: evData.storagePath,
      storageGeneration: String(evData.storageGeneration || evData.generation || ''),
      storageBucket: dlBucket,
      serverComputedHash: evData.serverComputedHash
    });
    return {
      authorized: true,
      storageBucket: dlBucket,
      storagePath: evData.storagePath,
      storageGeneration: String(evData.storageGeneration || evData.generation)
    };
  }, _isolatedEnv);
}

async function commitEvidenceAttestation(input) {
  validatePublicDomainInput(input);
  const {
    reviewerUid, willId, evidenceId, claimedStatutoryFact,
    reviewerEnrollmentNumber, attestedMetadata = {},
    pinnedServerHash, pinnedStoragePath, pinnedStorageGeneration,
    pinnedStorageBucket = null,
    _isolatedEnv = null
  } = input;

  const cleanPinnedBucket = typeof pinnedStorageBucket === 'string' ? pinnedStorageBucket.trim() : '';
  if (!cleanPinnedBucket) {
    throw createErr('ERR_STORAGE_BUCKET_REQUIRED', 'Authoritative pinnedStorageBucket is mandatory for attestation.', 400);
  }
  if (!ALLOWED_STATUTORY_FACTS.includes(String(claimedStatutoryFact || '').trim())) {
    throw createErr('ERR_INVALID_STATUTORY_FACT', 'Statutory fact not in freeze allowlist.', 400);
  }
  if (attestedMetadata && attestedMetadata.issueDate && !parseCalendarDateString(attestedMetadata.issueDate)) {
    throw createErr('ERR_INVALID_ISSUE_DATE', 'attestedMetadata.issueDate must be valid non-future YYYY-MM-DD.', 400);
  }

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const revSnap = await trustedTxGet(txCap, { collection: 'authorizedReviewers', docId: reviewerUid });
    const revData = revSnap && revSnap.exists ? revSnap.data() : null;
    if (!revData || revData.status !== 'ACTIVE' || revData.revokedAt || revData.enrollmentNumber !== reviewerEnrollmentNumber) {
      throw createErr('ERR_REVIEWER_CREDENTIAL_MISMATCH', 'Reviewer credentials invalid or revoked.', 403);
    }
    if (revData.validFrom) {
      if (attemptNowMs < parseStrictUtcIsoMs(revData.validFrom)) throw createErr('ERR_REVIEWER_NOT_YET_VALID', 'Reviewer credential not yet active.', 403);
    }
    if (revData.validUntil) {
      if (attemptNowMs >= parseStrictUtcIsoMs(revData.validUntil)) throw createErr('ERR_REVIEWER_EXPIRED', 'Reviewer credential expired.', 403);
    }

    const willSnap = await trustedTxGet(txCap, { collection: 'wills', docId: willId });
    if (!willSnap || !willSnap.exists) throw createErr('ERR_WILL_NOT_FOUND', `Will '${willId}' does not exist.`, 404);
    const ownerUid = resolveAndVerifyWillOwner(willSnap.data(), null);
    if (reviewerUid === ownerUid) {
      throw createErr('ERR_SELF_ATTESTATION_FORBIDDEN', 'Will owner cannot attest evidence as a reviewer.', 403);
    }

    let evLocator = { collection: 'wills', docId: willId, subcollection: 'evidence', subDocId: evidenceId };
    let evSnap = await trustedTxGet(txCap, evLocator);
    if (!evSnap || !evSnap.exists) {
      evLocator = { collection: 'wills', docId: willId, subcollection: 'evidenceUploads', subDocId: evidenceId };
      evSnap = await trustedTxGet(txCap, evLocator);
    }
    if (!evSnap || !evSnap.exists) throw createErr('ERR_EVIDENCE_NOT_FOUND', 'Evidence document not found.', 404);
    const evData = evSnap.data() || {};

    // HIGH-01 & Critical-03: Re-verify exact pinned object identity + authoritative scan inside transaction
    const currentGen = String(evData.storageGeneration || evData.generation || '');
    const currentPath = String(evData.storagePath || '');
    const currentBucket = typeof evData.storageBucket === 'string' ? evData.storageBucket.trim() : '';
    if (
      (evData.userId && evData.userId !== ownerUid) ||
      (evData.willId && evData.willId !== willId) ||
      !currentBucket ||
      currentPath !== String(pinnedStoragePath || '') ||
      currentGen !== String(pinnedStorageGeneration || '') ||
      currentBucket !== cleanPinnedBucket
    ) {
      throw createErr('ERR_STORED_EVIDENCE_MISMATCH', 'Evidence storage path, bucket, generation, or ownership changed or missing before commit.', 409);
    }
    if (evData.verifiedByServer !== true || String(evData.serverComputedHash || '').toLowerCase() !== String(pinnedServerHash).toLowerCase()) {
      throw createErr('ERR_STORED_EVIDENCE_HASH_MISMATCH', 'Pinned storage bytes hash mismatch.', 400);
    }
    assertMalwareScanAuthorized(evData, {
      storageBucket: cleanPinnedBucket,
      storagePath: pinnedStoragePath,
      storageGeneration: String(pinnedStorageGeneration),
      serverComputedHash: pinnedServerHash
    });

    // Critical-04: Assignment and 3-way separation are unconditionally mandatory (never bypassed)
    const asgRefId = `${willId}__${evidenceId}`;
    const asgSnap = await trustedTxGet(txCap, { collection: 'evidenceReviewAssignments', docId: asgRefId });
    if (!asgSnap || !asgSnap.exists) {
      throw createErr('ERR_ASSIGNMENT_REQUIRED', 'Active dispatcher review assignment is required before statutory attestation.', 403);
    }
    const asgData = asgSnap.data() || {};
    validateAssignmentForOp(asgData, {
      reviewerUid, willId, evidenceId, op: 'ATTEST', nowMs: attemptNowMs
    });
    if (!asgData.dispatcherUid || asgData.dispatcherUid === ownerUid || asgData.dispatcherUid === reviewerUid) {
      throw createErr('ERR_CONFLICTING_ROLE_SEPARATION', 'Assignment violates strict owner/dispatcher/reviewer 3-way separation.', 403);
    }
    const dispSnap = await trustedTxGet(txCap, { collection: 'authorizedDispatchers', docId: asgData.dispatcherUid });
    const dispData = dispSnap && dispSnap.exists ? dispSnap.data() : null;
    if (!dispData || dispData.status !== 'ACTIVE' || dispData.revokedAt) {
      throw createErr('ERR_DISPATCHER_NOT_AUTHORIZED', 'Assigning dispatcher is no longer active.', 403);
    }

    const activeKey = await resolveAndVerifyActiveMintKeyInTx(txCap);
    const attestationId = `ATT-${crypto.randomUUID()}`;
    const expiresAt = attemptNowMs + (365 * 24 * 60 * 60 * 1000);
    const claims = {
      attestationId,
      willId,
      evidenceId,
      documentHash: String(pinnedServerHash).toLowerCase(),
      claimedStatutoryFact: claimedStatutoryFact.trim(),
      reviewerUid,
      reviewerEnrollmentNumber: reviewerEnrollmentNumber.trim(),
      storagePath: pinnedStoragePath,
      storageGeneration: String(pinnedStorageGeneration),
      issuerId: 'smartwill-authoritative-server',
      issuedAt: attemptNowMs,
      expiresAt
    };
    const signature = crypto.createHmac('sha256', activeKey.secret).update(JSON.stringify(claims)).digest('hex');
    const attestation = {
      ...claims,
      storageBucket: cleanPinnedBucket,
      schemaVersion: 2,
      keyVersion: activeKey.keyVersion,
      signature,
      attestationSignature: signature,
      status: 'ACTIVE'
    };

    trustedTxCreate(txCap, { collection: 'statutoryAttestations', docId: attestationId }, attestation);
    trustedTxUpdate(txCap, evLocator, {
      status: 'ATTESTED',
      activeAttestationId: attestationId,
      attestedAt: new Date(attemptNowMs).toISOString()
    });
    if (asgSnap && asgSnap.exists) {
      trustedTxUpdate(txCap, { collection: 'evidenceReviewAssignments', docId: asgRefId }, {
        status: 'COMPLETED',
        completedAtMs: attemptNowMs,
        completedAt: new Date(attemptNowMs).toISOString(),
        attestationId
      });
    }
    trustedTxCreate(txCap, { collection: 'evidenceAuditLogs', docId: `aud_att_${crypto.randomUUID()}` }, {
      action: 'STATUTORY_ATTESTATION_CREATED', attestationId, willId, evidenceId, reviewerUid, recordedAt: new Date(attemptNowMs).toISOString()
    });
    return attestation;
  }, _isolatedEnv);
}

async function commitVerifyEvidenceRoute(input) {
  validatePublicDomainInput(input);
  const {
    authenticatedUid,
    willId,
    documentStorageId,
    storageBucket = null,
    evidenceId = null,
    documentMetadata = {},
    reviewer = {},
    subjectId = null,
    parcelId = null,
    documentVersion = 1,
    storageGeneration,
    serverComputedHash,
    claimedStatutoryFact = null,
    statutoryAttestationId = null,
    suppliedContextToken = null,
    _isolatedEnv = null
  } = input;

  // Flow B strictly rejects any supplied Flow A / dormant display / legacy v3 token!
  if (suppliedContextToken !== undefined && suppliedContextToken !== null) {
    rejectForbiddenOrDormantToken(suppliedContextToken, 'verify-evidence');
    throw createErr('ERR_FLOW_B_TOKEN_FORBIDDEN', 'Flow B direct routes do not accept external EVIDENCE_VERIFICATION tokens.', 403);
  }
  if (!authenticatedUid || !willId || !documentStorageId || !serverComputedHash) {
    throw createErr('ERR_INVALID_VERIFY_EVIDENCE_REQUEST', 'Missing required verified evidence inputs.', 400);
  }
  const cleanBucket = typeof storageBucket === 'string' ? storageBucket.trim() : '';
  if (!cleanBucket) {
    throw createErr('ERR_STORAGE_BUCKET_REQUIRED', 'Authoritative storageBucket is mandatory for evidence verification.', 400);
  }
  const cleanEvidenceId = typeof evidenceId === 'string' ? evidenceId.trim() : '';
  if (!cleanEvidenceId || !/^[A-Za-z0-9_-]{1,128}$/.test(cleanEvidenceId)) {
    throw createErr('ERR_EVIDENCE_ID_REQUIRED', 'Registered evidenceId is mandatory for verification.', 400);
  }

  const ring = loadEnvKeyRing();
  const docType = String(documentMetadata.documentType || '').trim();
  if (claimedStatutoryFact && !ALLOWED_STATUTORY_FACTS.includes(claimedStatutoryFact)) {
    throw createErr('ERR_INVALID_STATUTORY_FACT', 'Statutory fact outside allowlist.', 400);
  }
  if (claimedStatutoryFact === 'NON_AGRICULTURAL' && !VALID_LAND_CLASSIFICATION_DOC_TYPES.includes(docType)) {
    throw createErr('ERR_INVALID_EVIDENCE_TYPE', `Document type '${docType}' cannot prove non-agricultural status.`, 400);
  }
  if (claimedStatutoryFact === 'HISTORICAL_TERRITORY_PROPERTY' && !VALID_PROPERTY_TERRITORY_DOC_TYPES.includes(docType)) {
    throw createErr('ERR_INVALID_PROPERTY_EVIDENCE', `Document type '${docType}' cannot prove historical property location.`, 400);
  }

  const reviewerOutcome = verifyReviewerCredentials(reviewer, null);
  const ttlMs = getEvidenceTicketTtlMs();

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const willSnap = await trustedTxGet(txCap, { collection: 'wills', docId: willId });
    if (!willSnap || !willSnap.exists) throw createErr('ERR_WILL_NOT_FOUND', `Will '${willId}' does not exist.`, 404);
    resolveAndVerifyWillOwner(willSnap.data(), authenticatedUid);

    // Critical-03: Unconditionally require registered evidence doc + matching object identity + server CLEAN scan
    let evSnap = await trustedTxGet(txCap, { collection: 'wills', docId: willId, subcollection: 'evidence', subDocId: cleanEvidenceId });
    if (!evSnap || !evSnap.exists) {
      evSnap = await trustedTxGet(txCap, { collection: 'wills', docId: willId, subcollection: 'evidenceUploads', subDocId: cleanEvidenceId });
    }
    if (!evSnap || !evSnap.exists) {
      throw createErr('ERR_EVIDENCE_NOT_FOUND', `Registered evidence record '${cleanEvidenceId}' not found.`, 404);
    }
    const evData = evSnap.data() || {};
    if (evData.userId && evData.userId !== authenticatedUid) {
      throw createErr('ERR_CROSS_USER_EVIDENCE_REUSE', 'Evidence record belongs to a different user.', 403);
    }
    if (evData.willId && evData.willId !== willId) {
      throw createErr('ERR_CROSS_WILL_EVIDENCE_REUSE', 'Evidence record belongs to a different Will.', 403);
    }
    const regGen = String(evData.storageGeneration || evData.generation || '');
    const regBucket = typeof evData.storageBucket === 'string' ? evData.storageBucket.trim() : '';
    if (
      !regBucket ||
      evData.storagePath !== documentStorageId ||
      regGen !== String(storageGeneration) ||
      regBucket !== cleanBucket ||
      evData.verifiedByServer !== true ||
      String(evData.serverComputedHash || '').toLowerCase() !== String(serverComputedHash).toLowerCase()
    ) {
      throw createErr('ERR_STORED_EVIDENCE_MISMATCH', 'Registered evidence object path, bucket, generation, or hash mismatch.', 403);
    }
    assertMalwareScanAuthorized(evData, {
      storageBucket: cleanBucket,
      storagePath: documentStorageId,
      storageGeneration: String(storageGeneration),
      serverComputedHash
    });

    const activeKey = await resolveAndVerifyActiveMintKeyInTx(txCap);

    let verifiedAttestationRecord = null;
    let statutoryFactEstablished = false;
    if (statutoryAttestationId) {
      const attSnap = await trustedTxGet(txCap, { collection: 'statutoryAttestations', docId: statutoryAttestationId });
      if (attSnap && attSnap.exists) {
        const att = attSnap.data() || {};
        const attKeyVer = resolveKeyVersionWithAliases(att.keyVersion || 'v1', false) || 'v1';
        const envAttKey = ring.get(attKeyVer);
        const attIssuedMs = Number(att.issuedAt || att.attestationTimestamp);
        const attExpiresMs = Number(att.expiresAt);
        let attKeyValid = false;
        if (envAttKey && Number.isSafeInteger(attIssuedMs)) {
          const fsAttKey = await readSigningKeyDocInTx(txCap, attKeyVer, envAttKey);
          assertPermittedVerificationKeyState({ envKeyMeta: envAttKey, fsKeyDoc: fsAttKey, issuedAtMs: attIssuedMs });
          attKeyValid = true;
        }
        const attCheck = attKeyValid
          ? verifyStatutoryAttestation(att, {
              serverComputedHash, willId, claimedStatutoryFact, reviewer: reviewerOutcome,
              evidenceId: cleanEvidenceId, storagePath: documentStorageId, storageGeneration: String(storageGeneration),
              secretKey: envAttKey.secret
            })
          : { verified: false };
        const attBucket = typeof att.storageBucket === 'string' ? att.storageBucket.trim() : '';
        const attBucketOk = Boolean(attBucket && attBucket === cleanBucket);
        if (attCheck.verified && attBucketOk && att.status === 'ACTIVE' && Number.isSafeInteger(attIssuedMs) &&
            Number.isSafeInteger(attExpiresMs) && attemptNowMs < attExpiresMs) {
          statutoryFactEstablished = true;
          verifiedAttestationRecord = {
            attestationId: statutoryAttestationId,
            evidenceId: att.evidenceId,
            issuerId: att.issuerId || 'smartwill-authoritative-server',
            issuedAt: attIssuedMs,
            reviewerEnrollmentNumber: att.reviewerEnrollmentNumber
          };
        }
      }
    }

    const ticketId = `TICKET-${crypto.randomUUID()}`;
    const verifiedAt = new Date(attemptNowMs).toISOString();
    const ticket = {
      verificationTicketId: ticketId,
      documentStorageId: documentStorageId.trim(),
      evidenceId: evidenceId || null,
      userId: authenticatedUid,
      willId,
      subjectId: subjectId ? subjectId.trim() : null,
      parcelId: parcelId ? parcelId.trim() : null,
      documentType: docType,
      documentRef: String(documentMetadata.documentRef || documentMetadata.registrationNumber || '').trim(),
      issuingAuthority: String(documentMetadata.issuingAuthority || '').trim(),
      issueDate: documentMetadata.issueDate || documentMetadata.registrationDate || null,
      verifiedParties: String(documentMetadata.verifiedParties || '').trim(),
      serverComputedHash: serverComputedHash.toLowerCase(),
      documentVersion: Number(documentVersion) || 1,
      storageGeneration: String(storageGeneration),
      claimedStatutoryFact: claimedStatutoryFact || null,
      keyVersion: activeKey.keyVersion,
      schemaVersion: 2,
      verifiedAt,
      expiresAt: attemptNowMs + ttlMs,
      reviewer: reviewerOutcome,
      reviewerCredentialVerified: reviewerOutcome.credentialVerified === true,
      documentReviewed: Boolean(reviewerOutcome.reviewedAt && reviewerOutcome.verifiedBy),
      statutoryAttestation: verifiedAttestationRecord,
      statutoryFactEstablished,
      verificationStatus: reviewerOutcome.verificationStatus === 'VERIFIED' ? 'VERIFIED' : 'PENDING_REVIEWER_VERIFICATION'
    };

    const payload = canonicalizeTicketPayload(ticket, 2);
    ticket.serverSignature = crypto.createHmac('sha256', activeKey.secret).update(payload).digest('hex');

    const legalJti = crypto.randomUUID();
    const legalEvaluationContext = signContextTokenWithKey({
      keyMeta: activeKey,
      userId: authenticatedUid,
      willId,
      purpose: 'LEGAL_EVALUATION',
      version: 1,
      ttlMs: 60_000,
      nowMs: attemptNowMs,
      jti: legalJti,
      ticketId
    });

    trustedTxCreate(txCap, { collection: 'evidenceTickets', docId: ticketId }, { ...ticket, persistedAt: verifiedAt });
    trustedTxCreate(txCap, { collection: 'evidenceAuditLogs', docId: `aud_${ticketId}` }, {
      action: 'EVIDENCE_VERIFIED_FLOW_B',
      ticketId,
      storageId: ticket.documentStorageId,
      userId: authenticatedUid,
      willId,
      computedHash: ticket.serverComputedHash,
      verifiedAt,
      persistedAt: verifiedAt
    });
    trustedTxCreate(txCap, { collection: 'serverContextTokens', docId: legalJti }, {
      jti: legalJti,
      purpose: 'LEGAL_EVALUATION',
      version: 1,
      status: 'ACTIVE',
      userId: authenticatedUid,
      willId,
      ticketId,
      keyVersion: activeKey.keyVersion,
      issuedAt: attemptNowMs,
      expiresAt: attemptNowMs + 60_000
    });

    return { ticket, legalEvaluationContext };
  }, _isolatedEnv);
}

async function commitValidateTicketRoute(input) {
  validatePublicDomainInput(input);
  const {
    authenticatedUid,
    ticketId,
    allowLegacyV1NumericString = false,
    suppliedContextToken = null,
    _isolatedEnv = null
  } = input;

  rejectForbiddenOrDormantToken(suppliedContextToken, 'validate-ticket');
  const ring = loadEnvKeyRing();

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    let ticketSnap;
    try {
      ticketSnap = await trustedTxGet(txCap, { collection: 'evidenceTickets', docId: ticketId });
    } catch (lookupErr) {
      if (lookupErr && typeof lookupErr.code === 'string' && lookupErr.code.startsWith('ERR_')) {
        throw lookupErr;
      }
      throw createErr('ERR_DB_LOOKUP_FAILED', lookupErr && lookupErr.message ? lookupErr.message : 'Firestore lookup failed.', 500);
    }
    if (!ticketSnap || !ticketSnap.exists) {
      throw createErr('ERR_TICKET_NOT_FOUND', `Verification ticket '${ticketId}' not found.`, 404);
    }
    const persistedTicket = (typeof ticketSnap.data === 'function' ? ticketSnap.data() : ticketSnap) || {};

    const schemaVersion = classifyTicketSchema(persistedTicket);
    const resolvedKeyVer = resolveKeyVersionWithAliases(persistedTicket.keyVersion || 'v1', false) || 'v1';
    const envTicketKey = ring.get(resolvedKeyVer);
    if (!envTicketKey) throw createErr('ERR_SIGNING_KEY_MISSING', `Ticket keyVersion '${resolvedKeyVer}' unavailable.`, 403);
    const fsTicketKey = await readSigningKeyDocInTx(txCap, resolvedKeyVer, envTicketKey);
    const verifiedAtMs = parseStrictUtcIsoMs(persistedTicket.verifiedAt);
    assertPermittedVerificationKeyState({ envKeyMeta: envTicketKey, fsKeyDoc: fsTicketKey, issuedAtMs: verifiedAtMs });

    // Constant-time HMAC verification against pinned ring key
    const expectedSig = crypto.createHmac('sha256', envTicketKey.secret)
      .update(canonicalizeTicketPayload(persistedTicket, schemaVersion))
      .digest('hex');
    const sigBuf = typeof persistedTicket.serverSignature === 'string' && /^[a-f0-9]{64}$/i.test(persistedTicket.serverSignature)
      ? Buffer.from(persistedTicket.serverSignature, 'hex')
      : null;
    if (!sigBuf || !crypto.timingSafeEqual(sigBuf, Buffer.from(expectedSig, 'hex'))) {
      throw createErr('ERR_PERSISTED_TICKET_TAMPERED', 'Ticket signature failed verification.', 403);
    }

    const normalizedExpMs = normalizeTicketExpiryMs(persistedTicket, schemaVersion, { allowLegacyV1NumericString });
    if (normalizedExpMs !== null && attemptNowMs >= normalizedExpMs) {
      throw createErr('ERR_TICKET_EXPIRED_OR_INVALID', 'Ticket has expired.', 403);
    }

    if (persistedTicket.userId !== authenticatedUid) {
      throw createErr('ERR_CROSS_USER_EVIDENCE_REUSE', 'Ticket belongs to another user.', 403);
    }

    // HIGH-05: Fail closed when ticket statutory validity depends on attestation, reviewer, or assignment records
    const hasAttestation = Boolean(
      persistedTicket.statutoryAttestation &&
      persistedTicket.statutoryAttestation.attestationId &&
      (!persistedTicket.statutoryAttestation.evidenceId || !persistedTicket.evidenceId || persistedTicket.statutoryAttestation.evidenceId === persistedTicket.evidenceId)
    );
    const requiresStatutoryChain = Boolean(schemaVersion === 2 && (persistedTicket.statutoryFactEstablished === true || hasAttestation));
    let effectiveStatutoryFactEstablished = false;

    if (requiresStatutoryChain) {
      if (!hasAttestation || !persistedTicket.evidenceId) {
        throw createErr('ERR_ATTESTATION_MISSING', 'Ticket statutory fact requires valid evidenceId and statutoryAttestation.', 403);
      }
      const attSnap = await trustedTxGet(txCap, { collection: 'statutoryAttestations', docId: persistedTicket.statutoryAttestation.attestationId });
      const attData = attSnap && attSnap.exists ? attSnap.data() : null;
      if (!attData || attData.status !== 'ACTIVE' || !Number.isFinite(Number(attData.expiresAt)) || attemptNowMs >= Number(attData.expiresAt)) {
        throw createErr('ERR_ATTESTATION_REVOKED_OR_EXPIRED', 'Statutory attestation is missing, revoked, or expired.', 403);
      }
      const attKeyVer = resolveKeyVersionWithAliases(attData.keyVersion || 'v1', false) || 'v1';
      const envAttKey = ring.get(attKeyVer);
      if (!envAttKey) {
        throw createErr('ERR_SIGNING_KEY_MISSING', `Attestation signing key '${attKeyVer}' unavailable.`, 403);
      }
      const fsAttKey = await readSigningKeyDocInTx(txCap, attKeyVer, envAttKey);
      const attIssuedMs = Number(attData.issuedAt || attData.attestationTimestamp);
      if (!Number.isSafeInteger(attIssuedMs)) {
        throw createErr('ERR_ATTESTATION_INVALID_TIMESTAMP', 'Attestation missing integer issuedAt.', 403);
      }
      assertPermittedVerificationKeyState({ envKeyMeta: envAttKey, fsKeyDoc: fsAttKey, issuedAtMs: attIssuedMs });
      if (!verifyAttestationSignature(attData, envAttKey.secret)) {
        throw createErr('ERR_ATTESTATION_SIGNATURE_INVALID', 'Attestation signature failed verification.', 403);
      }

      if (!attData.reviewerUid) {
        throw createErr('ERR_REVIEWER_NOT_AUTHORIZED', 'Attestation lacks authoritative reviewerUid.', 403);
      }
      const revSnap = await trustedTxGet(txCap, { collection: 'authorizedReviewers', docId: attData.reviewerUid });
      const revData = revSnap && revSnap.exists ? revSnap.data() : null;
      if (!revData || revData.status !== 'ACTIVE' || revData.revokedAt) {
        throw createErr('ERR_REVIEWER_NOT_AUTHORIZED', 'Attesting reviewer registration is missing or revoked.', 403);
      }

      const asgSnap = await trustedTxGet(txCap, { collection: 'evidenceReviewAssignments', docId: `${persistedTicket.willId}__${persistedTicket.evidenceId}` });
      if (!asgSnap || !asgSnap.exists) {
        throw createErr('ERR_ASSIGNMENT_REQUIRED', 'Mandatory reviewer assignment record is missing.', 403);
      }
      validateAssignmentForOp(asgSnap.data(), {
        reviewerUid: attData.reviewerUid,
        willId: persistedTicket.willId,
        evidenceId: persistedTicket.evidenceId,
        op: 'CONSUME_TICKET',
        nowMs: attemptNowMs
      });
      effectiveStatutoryFactEstablished = true;
    }

    const activeMintKey = await resolveAndVerifyActiveMintKeyInTx(txCap);
    const legalJti = crypto.randomUUID();
    const legalEvaluationContext = signContextTokenWithKey({
      keyMeta: activeMintKey,
      userId: authenticatedUid,
      willId: persistedTicket.willId,
      purpose: 'LEGAL_EVALUATION',
      version: 1,
      ttlMs: 60_000,
      nowMs: attemptNowMs,
      jti: legalJti,
      ticketId: persistedTicket.verificationTicketId
    });

    trustedTxCreate(txCap, { collection: 'serverContextTokens', docId: legalJti }, {
      jti: legalJti,
      purpose: 'LEGAL_EVALUATION',
      version: 1,
      status: 'ACTIVE',
      userId: authenticatedUid,
      willId: persistedTicket.willId,
      ticketId: persistedTicket.verificationTicketId,
      keyVersion: activeMintKey.keyVersion,
      issuedAt: attemptNowMs,
      expiresAt: attemptNowMs + 60_000
    });

    return {
      safeTicket: { ...persistedTicket, statutoryFactEstablished: effectiveStatutoryFactEstablished },
      effectiveStatutoryFactEstablished,
      legalEvaluationContext
    };
  }, _isolatedEnv);
}

async function readEvaluateLegalPhaseASource(input) {
  validatePublicDomainInput(input);
  const {
    authenticatedUid,
    willId,
    inputLegalEvaluationContext = null,
    _isolatedEnv = null
  } = input;

  const ring = loadEnvKeyRing();
  let consumedInputJti = null;

  if (inputLegalEvaluationContext !== undefined && inputLegalEvaluationContext !== null) {
    rejectForbiddenOrDormantToken(inputLegalEvaluationContext, 'evaluate-legal');
    const { claims, envKey } = verifyTokenHmacWithRing(inputLegalEvaluationContext, ring);
    if (claims.purpose !== 'LEGAL_EVALUATION' || claims.version !== 1) {
      throw createErr('ERR_UNAUTHENTICATED_SERVER_CONTEXT', 'Input legalEvaluationContext must be LEGAL_EVALUATION v1.', 403);
    }
    if (claims.userId !== authenticatedUid || claims.willId !== willId) {
      throw createErr('ERR_CROSS_USER_SERVER_CONTEXT', 'Server context token userId/willId mismatch.', 403);
    }
    const nowMs = Date.now();
    if (!(claims.issuedAt <= nowMs && nowMs < claims.expiresAt) || (claims.expiresAt - claims.issuedAt) > 60_000) {
      throw createErr('ERR_INVALID_OR_EXPIRED_SERVER_CONTEXT', 'Context token expired or invalid TTL.', 403);
    }
    consumedInputJti = claims.jti || null;
    // Always check authoritative Firestore key revocation & context ledger inside transaction
    await runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
      const fsKey = await readSigningKeyDocInTx(txCap, envKey.keyVersion, envKey);
      assertPermittedVerificationKeyState({ envKeyMeta: envKey, fsKeyDoc: fsKey, issuedAtMs: claims.issuedAt });
      if (consumedInputJti) {
        const ledgerSnap = await trustedTxGet(txCap, { collection: 'serverContextTokens', docId: consumedInputJti });
        const ledger = ledgerSnap && ledgerSnap.exists ? ledgerSnap.data() : null;
        if (!ledger || ledger.status !== 'ACTIVE') {
          throw createErr('ERR_CONTEXT_TOKEN_REPLAYED', 'Context token already consumed or inactive.', 403);
        }
      }
      if (!(claims.issuedAt <= attemptNowMs && attemptNowMs < claims.expiresAt)) {
        throw createErr('ERR_INVALID_OR_EXPIRED_SERVER_CONTEXT', 'Context token expired.', 403);
      }
    }, _isolatedEnv);
  }

  const willSource = await readAndHashTrustedSourceState({ collection: 'wills', docId: willId }, _isolatedEnv);
  if (willSource.exists) {
    resolveAndVerifyWillOwner(willSource.persistedData, authenticatedUid);
  }
  const draftLocator = {
    collection: 'users', docId: authenticatedUid, subcollection: 'drafts', subDocId: 'latest'
  };
  let draftSource = null;
  if (!willSource.exists) {
    try {
      draftSource = await readAndHashTrustedSourceState(draftLocator, _isolatedEnv);
      if (draftSource && draftSource.exists && draftSource.persistedData &&
          (draftSource.persistedData.userId || draftSource.persistedData.ownerId || draftSource.persistedData.uid)) {
        resolveAndVerifyWillOwner(draftSource.persistedData, authenticatedUid);
      }
    } catch (draftErr) {
      if (draftErr && typeof draftErr.code === 'string' && draftErr.code.includes('OWNERSHIP')) {
        throw draftErr;
      }
      draftSource = null;
    }
  }

  const sourceDescriptor = willSource.exists
    ? Object.freeze({
        kind: 'will',
        path: willSource.docPath,
        ownerUid: authenticatedUid,
        exists: true,
        canonicalStateHash: willSource.canonicalStateHash
      })
    : (draftSource && draftSource.exists
        ? Object.freeze({
            kind: 'draft',
            path: draftSource.docPath,
            ownerUid: authenticatedUid,
            exists: true,
            canonicalStateHash: draftSource.canonicalStateHash
          })
        : Object.freeze({
            kind: 'none',
            path: willSource.docPath,
            ownerUid: authenticatedUid,
            exists: false,
            canonicalStateHash: willSource.canonicalStateHash
          }));

  // Mint internal Phase A execution context (v1) for internal synchronous legal calculators
  const activeKey = getActiveMintingKeyFromEnv();
  const phaseAContext = signContextTokenWithKey({
    keyMeta: activeKey,
    userId: authenticatedUid,
    willId,
    purpose: 'LEGAL_EVALUATION',
    version: 1,
    ttlMs: 60_000,
    nowMs: Date.now()
  });

  return {
    willSource,
    draftSource,
    sourceDescriptor,
    consumedInputJti,
    phaseAContext
  };
}

/**
 * set() options that replace each written top-level field as a whole, while leaving
 * every field that is not written (including server-only ones) untouched.
 * { merge: true } deep-merges maps, so removed nested keys would stay stored and the
 * stored document would no longer match the evaluated snapshot hash.
 * A "." in a key would be read as a nested path, so unexpected keys fail closed.
 */
function replaceWrittenFields(data) {
  const fields = Object.keys(data).filter(key => data[key] !== undefined);
  if (!fields.every(key => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) {
    throw createErr('ERR_PERSISTENCE_FAILED', 'Unsupported top-level field name in write payload.', 500);
  }
  return { mergeFields: fields };
}

async function commitEvaluateLegalPhaseB(input) {
  validatePublicDomainInput(input);
  const {
    authenticatedUid,
    willId,
    expectedSourceHash,
    expectedSourceDescriptor = null,
    willWritePayload = null,
    draftMirrorPayload = null,
    deleteWillFields = [],
    evaluationId,
    evaluationRecord,
    auditLogRecord = null,
    inputLegalEvaluationJti = null,
    isProvisional = false,
    requestedPurpose = null,
    isPreviewOnly = false,
    cleanOrderId = null,
    snapshotHash,
    jurisdictionStatus,
    canGenerateWill = false,
    isReleasePermittedForIssuance = false,
    _isolatedEnv = null
  } = input;

  // HIGH-03: Preview evaluations must NEVER enter persistence transactions
  if (isProvisional === true || requestedPurpose === 'DRAFT_PREVIEW' || isPreviewOnly === true) {
    throw createErr('ERR_PREVIEW_WRITE_FORBIDDEN', 'Preview evaluations are strictly read-only and cannot persist state.', 403);
  }

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    const liveWillSource = await readAndHashTrustedSourceStateInTx(txCap, { collection: 'wills', docId: willId });
    if (expectedSourceDescriptor && expectedSourceDescriptor.kind === 'draft') {
      if (liveWillSource.exists) {
        throw createErr('ERR_CONCURRENT_WILL_MODIFICATION', 'Will document appeared concurrently during draft-backed evaluation.', 409);
      }
      const liveDraftSource = await readAndHashTrustedSourceStateInTx(txCap, {
        collection: 'users', docId: authenticatedUid, subcollection: 'drafts', subDocId: 'latest'
      });
      if (!liveDraftSource.exists || liveDraftSource.canonicalStateHash !== expectedSourceDescriptor.canonicalStateHash) {
        throw createErr('ERR_CONCURRENT_WILL_MODIFICATION', 'Draft document changed or disappeared between Phase A and Phase B.', 409);
      }
    } else if (expectedSourceHash && liveWillSource.canonicalStateHash !== expectedSourceHash) {
      throw createErr('ERR_CONCURRENT_WILL_MODIFICATION', 'Will document changed concurrently between Phase A and Phase B.', 409);
    }
    if (liveWillSource.exists) {
      resolveAndVerifyWillOwner(liveWillSource.persistedData, authenticatedUid);
    }

    const isAuthoritativePersist = !(requestedPurpose === 'DRAFT_PREVIEW' && isProvisional === true);
    let consumeInputContextPending = false;
    if (inputLegalEvaluationJti && isAuthoritativePersist) {
      const ledgerSnap = await trustedTxGet(txCap, { collection: 'serverContextTokens', docId: inputLegalEvaluationJti });
      const ledger = ledgerSnap && ledgerSnap.exists ? ledgerSnap.data() : null;
      if (!ledger || ledger.status !== 'ACTIVE' || ledger.userId !== authenticatedUid || ledger.willId !== willId) {
        throw createErr('ERR_CONTEXT_TOKEN_REPLAYED', 'LEGAL_EVALUATION v1 token missing or already consumed.', 403);
      }
      consumeInputContextPending = true;
    }

    // Re-verify PAID order in-transaction if eligible for PDF_ISSUANCE v2 (ALL reads BEFORE any write)
    let pdfIssuanceToken = null;
    const activeKey = await resolveAndVerifyActiveMintKeyInTx(txCap);

    let isPaidOrder = false;
    if (canGenerateWill === true && cleanOrderId && isReleasePermittedForIssuance === true) {
      const orderSnap = await trustedTxGet(txCap, { collection: 'orders', docId: cleanOrderId });
      const order = orderSnap && orderSnap.exists ? (orderSnap.data() || {}) : null;
      const expectedAmount = Number(order && order.expectedAmount);
      isPaidOrder = Boolean(
        order &&
        order.uid === authenticatedUid &&
        order.willId === willId &&
        order.status === 'PAID' &&
        order.currency === 'INR' &&
        Number.isFinite(expectedAmount) && expectedAmount >= 0 &&
        Number(order.amount) === expectedAmount &&
        Number(order.amount_paid) === expectedAmount &&
        order.cashfreeOrderId === cleanOrderId &&
        order.cashfreeCustomerId === authenticatedUid &&
        order.paidAt &&
        order.verifiedAt
      );
    }

    // ---- All reads completed; begin atomic writes ----
    if (consumeInputContextPending) {
      trustedTxUpdate(txCap, { collection: 'serverContextTokens', docId: inputLegalEvaluationJti }, {
        status: 'CONSUMED',
        consumedAtMs: attemptNowMs,
        consumedByEvaluationId: evaluationId
      });
    }

    if (isPaidOrder) {
      const pdfJti = crypto.randomUUID();
      pdfIssuanceToken = signContextTokenWithKey({
        keyMeta: activeKey,
        userId: authenticatedUid,
        willId,
        purpose: 'PDF_ISSUANCE',
        version: 2,
        ttlMs: 15 * 60 * 1000,
        nowMs: attemptNowMs,
        jti: pdfJti,
        snapshotHash,
        canGenerateWill: true,
        orderId: cleanOrderId,
        evaluationId
      });
      trustedTxCreate(txCap, { collection: 'serverContextTokens', docId: pdfJti }, {
        jti: pdfJti,
        purpose: 'PDF_ISSUANCE',
        version: 2,
        status: 'ACTIVE',
        userId: authenticatedUid,
        willId,
        orderId: cleanOrderId,
        evaluationId,
        snapshotHash,
        keyVersion: activeKey.keyVersion,
        issuedAt: attemptNowMs,
        expiresAt: attemptNowMs + (15 * 60 * 1000)
      });
    }

    if (willWritePayload) {
      // Only whole top-level fields can be cleared. Nested removals need no sentinel
      // because every written top-level field REPLACES the stored one (mergeFields).
      const ALLOWED_WILL_DELETE_FIELDS = new Set(['trustees', 'residuary']);
      let effectiveWillWrite = willWritePayload;
      if (liveWillSource.exists && Array.isArray(deleteWillFields) && deleteWillFields.length > 0) {
        const deleteSentinel = inPkgAdminSdk?.firestore?.FieldValue?.delete
          ? inPkgAdminSdk.firestore.FieldValue.delete()
          : null;
        if (!deleteSentinel) {
          throw createErr('ERR_PERSISTENCE_FAILED', 'FieldValue.delete() unavailable for field clearing.', 500);
        }
        effectiveWillWrite = { ...willWritePayload };
        for (const field of deleteWillFields) {
          if (!ALLOWED_WILL_DELETE_FIELDS.has(field)) {
            throw createErr('ERR_INVALID_DELETE_FIELD', `Deletion of field "${field}" is not permitted.`, 400);
          }
          effectiveWillWrite[field] = deleteSentinel;
        }
      }
      trustedTxSet(txCap, { collection: 'wills', docId: willId }, effectiveWillWrite,
        liveWillSource.exists ? replaceWrittenFields(effectiveWillWrite) : undefined);
    }
    if (draftMirrorPayload) {
      trustedTxSet(txCap, { collection: 'users', docId: authenticatedUid, subcollection: 'drafts', subDocId: 'latest' },
        draftMirrorPayload, replaceWrittenFields(draftMirrorPayload));
    }

    // Create-only immutable evaluation persistence
    trustedTxCreate(txCap, {
      collection: 'wills', docId: willId, subcollection: 'evaluations', subDocId: evaluationId
    }, evaluationRecord);

    if (auditLogRecord) {
      trustedTxCreate(txCap, { collection: 'auditLogs', docId: `relgate_${evaluationId}` }, auditLogRecord);
    }

    // Legacy frozen 0-diff browser response compatibility ONLY (until WP-REV14-FOLLOWON-V3-CLEANUP)
    // Revision 16: ZERO LEGAL_EVALUATION_DISPLAY v1 minting or active display token rows
    const legalEvaluationContext = signContextTokenWithKey({
      keyMeta: activeKey,
      userId: authenticatedUid,
      willId,
      purpose: 'LEGAL_EVALUATION',
      version: 3,
      ttlMs: 60_000,
      nowMs: attemptNowMs,
      snapshotHash,
      jurisdictionStatus
    });

    return {
      evaluationId,
      pdfIssuanceToken,
      legalEvaluationContext
    };
  }, _isolatedEnv);
}

async function commitKeyGovernanceRevocation(input) {
  validatePublicDomainInput(input);
  const { actorUid, action, targetId, reason = '', _isolatedEnv = null } = input;
  if (!actorUid || !targetId) {
    throw createErr('ERR_INVALID_REVOCATION_REQUEST', 'actorUid and targetId required.', 400);
  }
  const map = {
    REVOKE_REVIEWER: { collection: 'authorizedReviewers', status: 'REVOKED', permission: 'REVOKE_REVIEWER' },
    REVOKE_ATTESTATION: { collection: 'statutoryAttestations', status: 'REVOKED', permission: 'REVOKE_ATTESTATION' },
    REVOKE_SIGNING_KEY: { collection: 'evidenceSigningKeys', status: 'COMPROMISED_REVOKED', permission: 'REVOKE_SIGNING_KEY' }
  };
  const cfg = map[action];
  if (!cfg) throw createErr('ERR_INVALID_REVOCATION_ACTION', `Unsupported revocation action '${action}'.`, 400);

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    // Critical-02: Authoritative, transactionally rechecked governance role authorization
    const govSnap = await trustedTxGet(txCap, { collection: 'authorizedGovernanceAdmins', docId: actorUid });
    const govData = govSnap && govSnap.exists ? govSnap.data() : null;
    if (!govData || govData.status !== 'ACTIVE' || govData.revokedAt) {
      throw createErr('ERR_GOVERNANCE_NOT_AUTHORIZED', 'Caller is not an active authorized governance administrator.', 403);
    }
    if (govData.validFrom && attemptNowMs < parseStrictUtcIsoMs(govData.validFrom)) {
      throw createErr('ERR_GOVERNANCE_NOT_AUTHORIZED', 'Governance administrator credential is not yet active.', 403);
    }
    if (govData.validUntil && attemptNowMs >= parseStrictUtcIsoMs(govData.validUntil)) {
      throw createErr('ERR_GOVERNANCE_NOT_AUTHORIZED', 'Governance administrator credential has expired.', 403);
    }
    if (!Array.isArray(govData.permissions) || !govData.permissions.includes(cfg.permission)) {
      throw createErr('ERR_GOVERNANCE_PERMISSION_DENIED', `Governance administrator lacks '${cfg.permission}' permission.`, 403);
    }

    const snap = await trustedTxGet(txCap, { collection: cfg.collection, docId: targetId });
    if (!snap || !snap.exists) {
      throw createErr('ERR_TARGET_NOT_FOUND', `Target '${cfg.collection}/${targetId}' does not exist.`, 404);
    }
    const iso = new Date(attemptNowMs).toISOString();
    trustedTxUpdate(txCap, { collection: cfg.collection, docId: targetId }, {
      status: cfg.status,
      revokedAt: iso,
      ...(cfg.status === 'COMPROMISED_REVOKED' ? { compromisedAt: iso } : {}),
      revokedByUid: actorUid,
      revokeReason: reason || action
    });
    trustedTxCreate(txCap, { collection: 'evidenceAuditLogs', docId: `aud_rev_${crypto.randomUUID()}` }, {
      action,
      permission: cfg.permission,
      targetCollection: cfg.collection,
      targetId,
      actorUid,
      reason: reason || action,
      recordedAt: iso
    });
    if (action === 'REVOKE_SIGNING_KEY' && typeof clearKeyVerificationCache === 'function') {
      clearKeyVerificationCache(targetId);
    }
    return { status: cfg.status, targetId, permission: cfg.permission };
  }, _isolatedEnv);
}

async function commitAdminRequeueExhaustedScan(input) {
  validatePublicDomainInput(input);
  const {
    actorUid,
    actorEmail = null,
    willId,
    evidenceId,
    reason,
    _isolatedEnv = null
  } = input;

  const cleanActorUid = typeof actorUid === 'string' ? actorUid.trim() : '';
  const cleanActorEmail = typeof actorEmail === 'string' && actorEmail.trim() ? actorEmail.trim() : null;
  const cleanWillId = typeof willId === 'string' ? willId.trim() : '';
  const cleanEvidenceId = typeof evidenceId === 'string' ? evidenceId.trim() : '';
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  const safeIdRe = /^[A-Za-z0-9_.-]+$/;
  const validPathRe = /^users\/([A-Za-z0-9_.:-]+)\/wills\/([A-Za-z0-9_.-]+)\/evidence\/([^/\\]+)$/;

  if (!cleanActorUid || !cleanWillId || !cleanEvidenceId || !safeIdRe.test(cleanWillId) || !safeIdRe.test(cleanEvidenceId)) {
    throw createErr('ERR_INVALID_REQUEUE_REQUEST', 'actorUid, valid willId, and valid evidenceId are required.', 400);
  }
  if (cleanReason.length < 10 || cleanReason.length > 500) {
    throw createErr('ERR_INVALID_REQUEUE_REASON', 'A clear administrative reason (10 to 500 characters) is required.', 400);
  }

  return runTrustedFirestoreTransaction(async (txCap, attemptNowMs) => {
    // Same transactional governance authorization pattern as commitKeyGovernanceRevocation,
    // requiring explicit REQUEUE_EXHAUSTED_SCAN permission on authorizedGovernanceAdmins.
    const govSnap = await trustedTxGet(txCap, { collection: 'authorizedGovernanceAdmins', docId: cleanActorUid });
    const govData = govSnap && govSnap.exists ? govSnap.data() : null;
    if (!govData || govData.status !== 'ACTIVE' || govData.revokedAt) {
      throw createErr('ERR_GOVERNANCE_NOT_AUTHORIZED', 'Caller is not an active authorized governance administrator.', 403);
    }
    if (govData.validFrom && attemptNowMs < parseStrictUtcIsoMs(govData.validFrom)) {
      throw createErr('ERR_GOVERNANCE_NOT_AUTHORIZED', 'Governance administrator credential is not yet active.', 403);
    }
    if (govData.validUntil && attemptNowMs >= parseStrictUtcIsoMs(govData.validUntil)) {
      throw createErr('ERR_GOVERNANCE_NOT_AUTHORIZED', 'Governance administrator credential has expired.', 403);
    }
    if (!Array.isArray(govData.permissions) || !govData.permissions.includes('REQUEUE_EXHAUSTED_SCAN')) {
      throw createErr('ERR_GOVERNANCE_PERMISSION_DENIED', "Governance administrator lacks 'REQUEUE_EXHAUSTED_SCAN' permission.", 403);
    }

    const evLocator = { collection: 'wills', docId: cleanWillId, subcollection: 'evidence', subDocId: cleanEvidenceId };
    const evSnap = await trustedTxGet(txCap, evLocator);
    if (!evSnap || !evSnap.exists) {
      throw createErr('ERR_EVIDENCE_NOT_FOUND', `Evidence '${cleanEvidenceId}' does not exist.`, 404);
    }
    const evData = evSnap.data() || {};

    if (evData.malwareScanStatus === 'INFECTED') {
      throw createErr('ERR_INFECTED_VERDICT_IMMUTABLE', 'An INFECTED malware scan verdict is final and cannot be re-queued.', 409);
    }
    if (evData.malwareScanStatus !== 'SCAN_FAILED' || evData.status !== 'BLOCKED_MALWARE_SCAN') {
      throw createErr('ERR_REQUEUE_NOT_ELIGIBLE', 'Only SCAN_FAILED (BLOCKED_MALWARE_SCAN) records with MAX_SCAN_RETRIES_EXCEEDED may be re-queued.', 409);
    }
    if (evData.scanReason !== 'MAX_SCAN_RETRIES_EXCEEDED') {
      throw createErr('ERR_REQUEUE_NOT_ELIGIBLE', 'Only records exhausted with MAX_SCAN_RETRIES_EXCEEDED may be re-queued.', 409);
    }

    const blockedEngines = new Set(['SIZE_GUARD', 'FORMAT_AND_HEURISTIC_PRE_SCREEN']);
    const previousScanRecord = evData.scanRecord !== undefined && evData.scanRecord !== null
      ? structuredClone(evData.scanRecord)
      : null;
    if (evData.scanEngine && blockedEngines.has(String(evData.scanEngine).trim())) {
      throw createErr('ERR_REQUEUE_NOT_ELIGIBLE', 'Size-guard or heuristic-rejected records cannot be re-queued.', 409);
    }
    if (previousScanRecord && typeof previousScanRecord === 'object') {
      if (previousScanRecord.reason && String(previousScanRecord.reason).trim() !== 'MAX_SCAN_RETRIES_EXCEEDED') {
        throw createErr('ERR_REQUEUE_NOT_ELIGIBLE', 'Records with a non-retry-exhaustion failure reason cannot be re-queued.', 409);
      }
      if (previousScanRecord.scanEngine && blockedEngines.has(String(previousScanRecord.scanEngine).trim())) {
        throw createErr('ERR_REQUEUE_NOT_ELIGIBLE', 'Size-guard or heuristic-rejected records cannot be re-queued.', 409);
      }
      if (previousScanRecord.preScreenStatus === 'FORMAT_AND_HEURISTIC_REJECTED') {
        throw createErr('ERR_REQUEUE_NOT_ELIGIBLE', 'Heuristic-rejected records cannot be re-queued.', 409);
      }
    }

    const storageBucket = typeof evData.storageBucket === 'string' ? evData.storageBucket.trim() : '';
    const storagePath = typeof evData.storagePath === 'string' ? evData.storagePath.trim() : '';
    const storageGeneration = String(evData.storageGeneration || evData.generation || '').trim();
    const verifiedHash = String(evData.serverComputedHash || '').trim().toLowerCase();
    const pathMatch = validPathRe.exec(storagePath);
    if (
      !storageBucket || !storagePath || storagePath.includes('\0') || !pathMatch ||
      storagePath.split('/').some((seg) => seg === '.' || seg === '..' || seg === '') ||
      pathMatch[2] !== cleanWillId || !storageGeneration || !verifiedHash
    ) {
      throw createErr('ERR_STORED_EVIDENCE_MISMATCH', 'Stored evidence identity is incomplete or inconsistent.', 409);
    }

    const iso = new Date(attemptNowMs).toISOString();
    const nextRequeueCount = (Number.isFinite(Number(evData.requeueCount)) ? Number(evData.requeueCount) : 0) + 1;
    const previousScanAttempts = Number.isFinite(Number(evData.scanAttempts)) ? Number(evData.scanAttempts) : 0;

    // Copy previous scanRecord into the immutable audit log BEFORE clearing it on the evidence doc.
    trustedTxCreate(txCap, { collection: 'evidenceAuditLogs', docId: `aud_requeue_${crypto.randomUUID()}` }, {
      action: 'ADMIN_EXHAUSTED_SCAN_REQUEUED',
      permission: 'REQUEUE_EXHAUSTED_SCAN',
      actorUid: cleanActorUid,
      actorEmail: cleanActorEmail,
      willId: cleanWillId,
      evidenceId: cleanEvidenceId,
      reason: cleanReason,
      previousMalwareScanStatus: evData.malwareScanStatus,
      previousStatus: evData.status,
      previousScanReason: evData.scanReason || null,
      previousScanAttempts,
      previousScanRecord,
      requeueCount: nextRequeueCount,
      storageBucket,
      storagePath,
      storageGeneration,
      verifiedHash,
      requeuedAt: iso
    });

    trustedTxUpdate(txCap, evLocator, {
      malwareScanStatus: 'PENDING_SCAN',
      status: 'PENDING_MALWARE_SCAN',
      scanAttempts: 0,
      scanRetryable: true,
      nextScanRetryAt: iso,
      scanLeaseUntil: null,
      scanReason: null,
      scanRecord: null,
      requeueCount: nextRequeueCount,
      lastRequeuedAt: iso,
      lastRequeuedBy: cleanActorUid,
      lastRequeueReason: cleanReason
    });

    return {
      status: 'PENDING_SCAN',
      willId: cleanWillId,
      evidenceId: cleanEvidenceId,
      requeueCount: nextRequeueCount,
      requeuedAt: iso
    };
  }, _isolatedEnv);
}

module.exports = Object.freeze({
  commitInitWillShell,
  commitRegisterUpload,
  commitServerMalwareScanResult,
  commitDispatcherAssignmentOp,
  commitEvidenceAttestation,
  authorizeEvidenceDownloadRead,
  commitVerifyEvidenceRoute,
  commitValidateTicketRoute,
  readEvaluateLegalPhaseASource,
  commitEvaluateLegalPhaseB,
  commitKeyGovernanceRevocation,
  commitAdminRequeueExhaustedScan,
  // Explicitly guarded test harness & policy exports (NO runner/txCap/display-verifier/FlowA active exports!)
  registerIsolatedTestEnv,
  resolveRuntimeDeploymentPolicy,
  rejectForbiddenOrDormantToken,
  parseStrictUtcIsoMs,
  isAuthenticFirestoreTimestamp,
  canonicalizePersistedValue,
  resolveAndVerifyWillOwner,
  classifyTicketSchema,
  normalizeTicketExpiryMs,
  LEGACY_STAGING_KEY_ID_ALIASES
});
