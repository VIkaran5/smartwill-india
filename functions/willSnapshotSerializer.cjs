'use strict';

const SNAPSHOT_FIELDS = Object.freeze([
  'personal',
  'familyStructure',
  'matrimonial',
  'assetInventoryDeclaration',
  'assets',
  'debts',
  'hasNoEnforceableDebtsDeclared',
  'lifetimeGifts',
  'hasNoLifetimeGiftsDeclared',
  'beneficiaries',
  'residuary',
  'trustees',
  'executor',
  'witnesses'
]);

const WP21B_SNAPSHOT_FIELDS = Object.freeze([
  ...SNAPSHOT_FIELDS,
  'collations',
  'hasNoCollationsDeclared'
]);

const TRANSIENT_KEYS = new Set([
  'authenticatedServerContext',
  'backendEvaluation',
  'isBrowserContext',
  'snapshotHash',
  'pdfIssuanceToken',
  'legalEvaluationContext'
]);

function normalizeValue(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('ERR_UNSUPPORTED_SERIALIZATION_TYPE: Non-finite number.');
    return value;
  }
  if (typeof value === 'undefined') return undefined;
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    throw new Error('ERR_UNSUPPORTED_SERIALIZATION_TYPE');
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error('ERR_INVALID_SNAPSHOT_DATE');
    return value.toISOString();
  }
  // Firestore Timestamp instances expose toDate(); normalize only actual Timestamp-like values.
  if (value && typeof value.toDate === 'function' &&
      Number.isFinite(value.seconds) && Number.isFinite(value.nanoseconds)) {
    const date = value.toDate();
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new Error('ERR_INVALID_SNAPSHOT_DATE');
    return date.toISOString();
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error('ERR_CIRCULAR_SNAPSHOT_VALUE');
    seen.add(value);
    const result = value.map(item => {
      const normalized = normalizeValue(item, seen);
      return normalized === undefined ? null : normalized;
    });
    seen.delete(value);
    return result;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) throw new Error('ERR_CIRCULAR_SNAPSHOT_VALUE');
    seen.add(value);
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error('ERR_UNSUPPORTED_SERIALIZATION_TYPE');
    }
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      if (TRANSIENT_KEYS.has(key)) continue;
      const normalized = normalizeValue(value[key], seen);
      if (normalized !== undefined) result[key] = normalized;
    }
    seen.delete(value);
    return result;
  }
  throw new Error('ERR_UNSUPPORTED_SERIALIZATION_TYPE');
}

/**
 * Produces canonical JSON for statutory Will content. Object keys are sorted;
 * array order and all user-entered strings are preserved exactly.
 * Transient authentication/evaluation metadata is excluded at every depth.
 */
function canonicalizeWillSnapshot(willData, schemaVersion = 2) {
  if (!willData || typeof willData !== 'object' || Array.isArray(willData)) {
    throw new Error('ERR_INVALID_WILL_SNAPSHOT');
  }
  if (schemaVersion !== 2) throw new Error('ERR_UNSUPPORTED_SNAPSHOT_SCHEMA');

  const willId = String(willData.willId || willData.id || '');
  const userId = String(willData.userId || willData.uid || '');
  if (!willId || !userId) throw new Error('ERR_INVALID_WILL_SNAPSHOT_IDENTITY');
  const payload = {
    schemaVersion: 2,
    willId,
    userId
  };
  for (const field of WP21B_SNAPSHOT_FIELDS) {
    if (field === 'collations' && Array.isArray(willData.collations) &&
        willData.collations.length === 0 &&
        (willData.hasNoCollationsDeclared === null || willData.hasNoCollationsDeclared === undefined)) {
      continue;
    }
    if (field === 'hasNoCollationsDeclared' && willData.hasNoCollationsDeclared === null) {
      continue;
    }
    if (field === 'trustees') {
      const rawTrustees = willData.trustees;
      if (!rawTrustees || typeof rawTrustees !== 'object' || Array.isArray(rawTrustees)) {
        continue;
      }
      const normalizedTrustees = {};
      for (const key of ['primaryName', 'alternateName']) {
        const val = rawTrustees[key];
        if (typeof val === 'string' && val.trim() !== '') {
          normalizedTrustees[key] = val.trim();
        }
      }
      if (Object.keys(normalizedTrustees).length === 0) {
        continue;
      }
      payload.trustees = normalizedTrustees;
      continue;
    }
    if (willData[field] !== undefined) payload[field] = willData[field];
  }
  return JSON.stringify(normalizeValue(payload));
}

/**
 * Canonical JSON used strictly for version-limit slot counting (NOT for security
 * snapshot hashing). Excludes only `personal.willExecutionDate` and
 * `personal.willExecutionPlace` so changing the signing date or place alone does
 * not consume a paid Will version slot while the full audit `snapshotHash` continues
 * to bind both fields.
 */
function canonicalizeVersionLimitKey(willData, schemaVersion = 2) {
  if (!willData || typeof willData !== 'object' || Array.isArray(willData)) {
    throw new Error('ERR_INVALID_WILL_SNAPSHOT');
  }
  const personal = (willData.personal && typeof willData.personal === 'object' && !Array.isArray(willData.personal))
    ? { ...willData.personal }
    : willData.personal;
  if (personal && typeof personal === 'object' && !Array.isArray(personal)) {
    delete personal.willExecutionDate;
    delete personal.willExecutionPlace;
  }
  return canonicalizeWillSnapshot({ ...willData, personal }, schemaVersion);
}

module.exports = {
  canonicalizeWillSnapshot,
  canonicalizeVersionLimitKey,
  SNAPSHOT_FIELDS,
  WP21B_SNAPSHOT_FIELDS
};
