/**
 * SmartWill India — Stage 4.2C Phase 2 Gate B Release Governance Validator (v2.4)
 *
 * Fail-closed verification of formal Legal Counsel + Product Owner release approval
 * for server-side Rest-of-India English (GOA_NOT_APPLICABLE) PDF issuance.
 *
 * Environment flags alone NEVER constitute approval. Authorization requires:
 * 1. Production configuration activation (SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED === 'true'
 *    and valid SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID + out-of-band pinned Ed25519 root key)
 * 2. Live SHA-256 verification of the deployed Non-Goa renderer (js/services/pdfEnglish.js)
 * 3. No revocation tombstone at releaseRevocations/{approvalId}
 * 4. Active, non-expired Firestore approval record (releaseApprovals/{approvalId}) whose
 *    signed Ed25519 claims explicitly bind `status: 'ACTIVE'`, rendererSha256, permittedRegimes,
 *    distinct Legal Counsel + Product Owner sign-offs, and validity window.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const NON_GOA_AUTHORIZED_REGIMES = Object.freeze([
  'HINDU',
  'CHRISTIAN_CIVIL',
  'PARSI',
  'MUSLIM_SUNNI',
  'MUSLIM_SHIA',
  'MUSLIM_SHARIAT_SEC3'
]);
const NON_GOA_REGIME_SET = new Set(NON_GOA_AUTHORIZED_REGIMES);
const PRODUCT_APPROVER_ROLES = new Set(['PRODUCT_OWNER', 'FOUNDER', 'HEAD_OF_PRODUCT']);
const STRICT_UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const BAR_ENROLLMENT_RE = /^[A-Z]{2,8}\/\d{1,6}\/\d{4}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const HEX128_RE = /^[a-f0-9]{128}$/i;
const APPROVAL_ID_RE = /^[A-Za-z0-9_-]{3,128}$/;
const DEFAULT_RENDERER_PATH = path.resolve(__dirname, '../../../js/services/pdfEnglish.js');

function isPlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseStrictUtcIsoMs(value) {
  if (typeof value !== 'string' || !STRICT_UTC_ISO_RE.test(value)) return NaN;
  return Date.parse(value);
}

function deterministicCanonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(deterministicCanonicalJson).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => `${JSON.stringify(k)}:${deterministicCanonicalJson(value[k])}`).join(',') + '}';
}

function normalizePem(rawPem) {
  if (typeof rawPem !== 'string') return '';
  return rawPem.replace(/\\n/g, '\n').trim();
}

function parsePinnedPublicKeys({ env = process.env, runtimeConfig = null } = {}) {
  const cfg = isPlainRecord(runtimeConfig) ? runtimeConfig : {};
  const map = new Map();

  const rawSource = cfg.pinnedPublicKeys !== undefined ? cfg.pinnedPublicKeys : env.SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEYS;
  if (rawSource !== undefined && rawSource !== null && rawSource !== '') {
    let parsed = rawSource;
    if (typeof rawSource === 'string') {
      try {
        parsed = JSON.parse(rawSource);
      } catch {
        return { errorCode: 'ERR_RELEASE_PINNED_KEYS_MALFORMED', keys: map };
      }
    }
    if (parsed instanceof Map) {
      for (const [k, v] of parsed.entries()) {
        if (isNonEmptyString(k) && isPlainRecord(v)) map.set(k.trim(), v);
      }
    } else if (isPlainRecord(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (isNonEmptyString(k) && isPlainRecord(v)) map.set(k.trim(), v);
      }
    } else {
      return { errorCode: 'ERR_RELEASE_PINNED_KEYS_MALFORMED', keys: map };
    }
    return { errorCode: null, keys: map };
  }

  const singleKeyId = isNonEmptyString(env.SMARTWILL_NON_GOA_RELEASE_KEY_ID)
    ? env.SMARTWILL_NON_GOA_RELEASE_KEY_ID.trim()
    : '';
  const singlePem = normalizePem(env.SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY);
  if (singleKeyId && singlePem) {
    map.set(singleKeyId, {
      status: 'ACTIVE',
      keyAlgorithm: 'Ed25519',
      publicKeyPem: singlePem,
      legalApproverUid: isNonEmptyString(env.SMARTWILL_NON_GOA_RELEASE_LEGAL_UID)
        ? env.SMARTWILL_NON_GOA_RELEASE_LEGAL_UID.trim() : '',
      barEnrollmentNumber: isNonEmptyString(env.SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR)
        ? env.SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR.trim() : '',
      productApproverUid: isNonEmptyString(env.SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID)
        ? env.SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID.trim() : ''
    });
  }
  return { errorCode: null, keys: map };
}

function computeRendererSha256(runtimeConfig = null) {
  const cfg = isPlainRecord(runtimeConfig) ? runtimeConfig : {};
  const targetPath = isNonEmptyString(cfg.rendererFilePath) ? cfg.rendererFilePath : DEFAULT_RENDERER_PATH;
  const bytes = fs.readFileSync(targetPath);
  if (!bytes || bytes.length === 0) {
    throw new Error('Empty renderer file');
  }
  return crypto.createHash('sha256').update(bytes).digest('hex').toLowerCase();
}

/**
 * Builds deterministic canonical payload covered by the Ed25519 approval signature.
 * Explicitly binds `status` so mutating `status` (e.g. REVOKED <-> ACTIVE) invalidates
 * signatures unless originally signed for that exact status.
 */
function buildApprovalClaims(approval) {
  return {
    approvalId: approval.approvalId,
    approvedByLegal: Boolean(approval.approvedByLegal),
    approvedByProduct: Boolean(approval.approvedByProduct),
    keyAlgorithm: approval.keyAlgorithm,
    keyId: approval.keyId,
    legalSignOff: approval.legalSignOff,
    permittedRegimes: [...approval.permittedRegimes].sort(),
    productSignOff: approval.productSignOff,
    rendererModule: approval.rendererModule,
    rendererSha256: approval.rendererSha256,
    scope: approval.scope,
    status: approval.status,
    validFrom: approval.validFrom,
    validUntil: approval.validUntil
  };
}

function failGate(reasonCode, reason, extra = {}) {
  return {
    approved: false,
    code: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
    reasonCode,
    reason,
    approvalId: extra.approvalId || null,
    releaseApprovalHash: extra.releaseApprovalHash || null,
    keyId: extra.keyId || null,
    rendererSha256: extra.rendererSha256 || null,
    legalApproverUid: extra.legalApproverUid || null,
    legalBarEnrollment: extra.legalBarEnrollment || null,
    productApproverUid: extra.productApproverUid || null,
    verifiedAt: null
  };
}

/**
 * Verifies complete Gate B governance before authorizing Rest-of-India English issuance.
 */
async function verifyNonGoaReleaseGovernance({
  db = null,
  approvalDoc = null,
  revocationDoc = null,
  env = process.env,
  runtimeConfig = null,
  requiredRegime = null,
  expectedApprovalId = null,
  expectedReleaseApprovalHash = null,
  nowMs = Date.now()
} = {}) {
  const cfg = isPlainRecord(runtimeConfig) ? runtimeConfig : {};
  const effectiveEnv = isPlainRecord(cfg.env) ? cfg.env : env;

  if (effectiveEnv.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED !== 'true') {
    return failGate(
      'ERR_RELEASE_FLAG_DISABLED',
      'Rest-of-India English server PDF issuance is disabled pending operational release activation.'
    );
  }

  const configuredApprovalId = isNonEmptyString(cfg.approvalId)
    ? cfg.approvalId.trim()
    : (isNonEmptyString(effectiveEnv.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID)
        ? effectiveEnv.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID.trim()
        : '');
  if (!APPROVAL_ID_RE.test(configuredApprovalId)) {
    return failGate(
      'ERR_RELEASE_APPROVAL_ID_UNCONFIGURED',
      'Environment activation flag alone cannot authorize release; SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID is missing or malformed.'
    );
  }

  if (expectedApprovalId && expectedApprovalId !== configuredApprovalId) {
    return failGate(
      'ERR_RELEASE_APPROVAL_ID_MISMATCH',
      `Configured approvalId '${configuredApprovalId}' disagrees with evaluation releaseGate.approvalId '${expectedApprovalId}'.`,
      { approvalId: configuredApprovalId }
    );
  }

  const { errorCode: pinnedKeyErr, keys: pinnedKeys } = parsePinnedPublicKeys({ env: effectiveEnv, runtimeConfig: cfg });
  if (pinnedKeyErr || pinnedKeys.size === 0) {
    return failGate(
      pinnedKeyErr || 'ERR_RELEASE_PINNED_KEYS_MISSING',
      'Out-of-band pinned Ed25519 release governance public keys are required.',
      { approvalId: configuredApprovalId }
    );
  }

  let runtimeRendererSha256;
  try {
    runtimeRendererSha256 = computeRendererSha256(cfg);
  } catch {
    return failGate(
      'ERR_RELEASE_RENDERER_UNAVAILABLE',
      'Unable to compute SHA-256 of deployed js/services/pdfEnglish.js renderer.',
      { approvalId: configuredApprovalId }
    );
  }

  const envExpectedRendererSha = isNonEmptyString(effectiveEnv.SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256)
    ? effectiveEnv.SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256.trim().toLowerCase()
    : null;
  if (envExpectedRendererSha && (!HEX64_RE.test(envExpectedRendererSha) || envExpectedRendererSha !== runtimeRendererSha256)) {
    return failGate(
      'ERR_RELEASE_CONFIG_RENDERER_MISMATCH',
      'Deployed js/services/pdfEnglish.js SHA-256 does not match SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  // Check revocation tombstone BEFORE accepting any approval record (prevents rollback to prior signed ACTIVE doc)
  let resolvedRevocationDoc = revocationDoc;
  if (!resolvedRevocationDoc) {
    if (!db || typeof db.collection !== 'function') {
      return failGate(
        'ERR_RELEASE_REVOCATION_CHECK_UNAVAILABLE',
        'Firestore database unavailable to verify releaseRevocations tombstone.',
        { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
      );
    }
    try {
      resolvedRevocationDoc = await db.collection('releaseRevocations').doc(configuredApprovalId).get();
    } catch {
      return failGate(
        'ERR_RELEASE_REVOCATION_LOOKUP_FAILED',
        'Failed to verify Firestore releaseRevocations tombstone.',
        { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
      );
    }
  }
  if (!resolvedRevocationDoc || typeof resolvedRevocationDoc.exists !== 'boolean') {
    return failGate(
      'ERR_RELEASE_REVOCATION_CHECK_UNAVAILABLE',
      'Invalid revocation snapshot returned when checking releaseRevocations.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }
  if (resolvedRevocationDoc.exists) {
    return failGate(
      'ERR_RELEASE_APPROVAL_REVOKED',
      `Release approval '${configuredApprovalId}' has been revoked via releaseRevocations tombstone.`,
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  let resolvedDoc = approvalDoc;
  if (!resolvedDoc) {
    if (!db || typeof db.collection !== 'function') {
      return failGate(
        'ERR_RELEASE_GOVERNANCE_DB_UNAVAILABLE',
        'Firestore database unavailable to verify releaseApprovals governance record.',
        { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
      );
    }
    try {
      resolvedDoc = await db.collection('releaseApprovals').doc(configuredApprovalId).get();
    } catch {
      return failGate(
        'ERR_RELEASE_APPROVAL_LOOKUP_FAILED',
        'Failed to read Firestore releaseApprovals governance record.',
        { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
      );
    }
  }

  if (!resolvedDoc || !resolvedDoc.exists) {
    return failGate(
      'ERR_RELEASE_APPROVAL_RECORD_MISSING',
      `Formal Firestore releaseApprovals/${configuredApprovalId} record is missing.`,
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  const approval = typeof resolvedDoc.data === 'function' ? resolvedDoc.data() : null;
  if (!isPlainRecord(approval) || approval.approvalId !== configuredApprovalId) {
    return failGate(
      'ERR_RELEASE_APPROVAL_DOC_MISMATCH',
      'Firestore approval document ID mismatch.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (approval.scope !== 'NON_GOA_ENGLISH_SERVER_ISSUANCE' || approval.rendererModule !== 'js/services/pdfEnglish.js') {
    return failGate(
      'ERR_RELEASE_APPROVAL_SCOPE_MISMATCH',
      'Release approval scope or rendererModule does not authorize Non-Goa English server issuance.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (typeof approval.rendererSha256 !== 'string' || !HEX64_RE.test(approval.rendererSha256) ||
      approval.rendererSha256 !== runtimeRendererSha256) {
    return failGate(
      'ERR_RELEASE_APPROVAL_RENDERER_MISMATCH',
      'Approved rendererSha256 does not match deployed js/services/pdfEnglish.js bytes.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (!Array.isArray(approval.permittedRegimes) || approval.permittedRegimes.length === 0 ||
      !approval.permittedRegimes.every(r => typeof r === 'string' && NON_GOA_REGIME_SET.has(r))) {
    return failGate(
      'ERR_RELEASE_APPROVAL_REGIMES_INVALID',
      'Release approval permittedRegimes must be a non-empty list of supported Non-Goa regimes.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (requiredRegime && !approval.permittedRegimes.includes(requiredRegime)) {
    return failGate(
      'ERR_RELEASE_APPROVAL_REGIME_NOT_PERMITTED',
      `Evaluated regime '${requiredRegime}' is not authorized by approval '${configuredApprovalId}'.`,
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  const legal = approval.legalSignOff;
  const product = approval.productSignOff;
  if (approval.approvedByLegal !== true || !isPlainRecord(legal) || legal.approved !== true ||
      !isNonEmptyString(legal.approverUid) || !isNonEmptyString(legal.approverName) ||
      !isNonEmptyString(legal.barEnrollmentNumber) || !BAR_ENROLLMENT_RE.test(legal.barEnrollmentNumber.trim()) ||
      !isNonEmptyString(legal.writtenOpinionRef) ||
      typeof legal.writtenOpinionSha256 !== 'string' || !HEX64_RE.test(legal.writtenOpinionSha256) ||
      Number.isNaN(parseStrictUtcIsoMs(legal.approvedAt))) {
    return failGate(
      'ERR_RELEASE_LEGAL_SIGNOFF_INVALID',
      'Valid signed legal counsel sign-off (UID, name, Bar enrollment, written opinion SHA-256) is required.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (approval.approvedByProduct !== true || !isPlainRecord(product) || product.approved !== true ||
      !isNonEmptyString(product.approverUid) || !isNonEmptyString(product.approverName) ||
      !PRODUCT_APPROVER_ROLES.has(product.approverRole) ||
      !isNonEmptyString(product.releaseChecklistRef) ||
      typeof product.releaseChecklistSha256 !== 'string' || !HEX64_RE.test(product.releaseChecklistSha256) ||
      Number.isNaN(parseStrictUtcIsoMs(product.approvedAt))) {
    return failGate(
      'ERR_RELEASE_PRODUCT_SIGNOFF_INVALID',
      'Valid signed Product Owner release sign-off (UID, name, role, checklist SHA-256) is required.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (legal.approverUid.trim() === product.approverUid.trim()) {
    return failGate(
      'ERR_RELEASE_APPROVER_CONFLICT',
      'Separation of duties violated: Legal and Product approvers must be distinct identities.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  const fromMs = parseStrictUtcIsoMs(approval.validFrom);
  const untilMs = parseStrictUtcIsoMs(approval.validUntil);
  if (Number.isNaN(fromMs) || Number.isNaN(untilMs) || fromMs >= untilMs || nowMs < fromMs || nowMs > untilMs) {
    return failGate(
      'ERR_RELEASE_APPROVAL_EXPIRED_OR_INVALID_WINDOW',
      'Release approval is outside its effective UTC validity window.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (approval.keyAlgorithm !== 'Ed25519' || !isNonEmptyString(approval.keyId)) {
    return failGate(
      'ERR_RELEASE_KEY_ALGORITHM_UNAUTHORIZED',
      'Release approval must declare keyAlgorithm Ed25519 and valid keyId.',
      { approvalId: configuredApprovalId, rendererSha256: runtimeRendererSha256 }
    );
  }

  const pinnedKey = pinnedKeys.get(approval.keyId.trim());
  if (!pinnedKey || pinnedKey.status !== 'ACTIVE' || pinnedKey.keyAlgorithm !== 'Ed25519' ||
      !isNonEmptyString(pinnedKey.publicKeyPem)) {
    return failGate(
      'ERR_RELEASE_PINNED_KEY_NOT_FOUND',
      `Trusted active pinned Ed25519 key '${approval.keyId}' not found.`,
      { approvalId: configuredApprovalId, keyId: approval.keyId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (pinnedKey.legalApproverUid !== legal.approverUid.trim() ||
      pinnedKey.barEnrollmentNumber !== legal.barEnrollmentNumber.trim() ||
      pinnedKey.productApproverUid !== product.approverUid.trim()) {
    return failGate(
      'ERR_RELEASE_KEY_IDENTITY_BINDING_MISMATCH',
      'Pinned governance key identities do not match approval legal/product approvers.',
      { approvalId: configuredApprovalId, keyId: approval.keyId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (typeof approval.signature !== 'string' || !HEX128_RE.test(approval.signature)) {
    return failGate(
      'ERR_RELEASE_SIGNATURE_MALFORMED',
      'Release approval signature must be a 128-char hex Ed25519 signature.',
      { approvalId: configuredApprovalId, keyId: approval.keyId, rendererSha256: runtimeRendererSha256 }
    );
  }

  const canonicalJson = deterministicCanonicalJson(buildApprovalClaims(approval));
  const releaseApprovalHash = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex').toLowerCase();

  let signatureValid = false;
  try {
    signatureValid = crypto.verify(
      null,
      Buffer.from(canonicalJson, 'utf8'),
      normalizePem(pinnedKey.publicKeyPem),
      Buffer.from(approval.signature, 'hex')
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    return failGate(
      'ERR_RELEASE_SIGNATURE_INVALID',
      'Cryptographic Ed25519 verification of release approval record failed.',
      { approvalId: configuredApprovalId, keyId: approval.keyId, rendererSha256: runtimeRendererSha256 }
    );
  }

  // Require signed ACTIVE status AFTER signature check so a record signed as REVOKED and flipped to ACTIVE fails with ERR_RELEASE_SIGNATURE_INVALID
  if (approval.status !== 'ACTIVE') {
    return failGate(
      'ERR_RELEASE_APPROVAL_NOT_ACTIVE',
      `Release approval '${configuredApprovalId}' status is '${String(approval.status)}' (must be ACTIVE).`,
      { approvalId: configuredApprovalId, keyId: approval.keyId, rendererSha256: runtimeRendererSha256 }
    );
  }

  if (expectedReleaseApprovalHash && releaseApprovalHash !== expectedReleaseApprovalHash) {
    return failGate(
      'ERR_RELEASE_APPROVAL_DRIFT',
      'Release approval claims hash drifted since evaluation; re-evaluation required.',
      { approvalId: configuredApprovalId, keyId: approval.keyId, rendererSha256: runtimeRendererSha256 }
    );
  }

  return {
    approved: true,
    code: null,
    reasonCode: null,
    reason: null,
    approvalId: configuredApprovalId,
    releaseApprovalHash,
    keyId: approval.keyId.trim(),
    rendererSha256: runtimeRendererSha256,
    legalApproverUid: legal.approverUid.trim(),
    legalBarEnrollment: legal.barEnrollmentNumber.trim(),
    productApproverUid: product.approverUid.trim(),
    verifiedAt: new Date(nowMs).toISOString()
  };
}

exports.NON_GOA_AUTHORIZED_REGIMES = NON_GOA_AUTHORIZED_REGIMES;
exports.verifyNonGoaReleaseGovernance = verifyNonGoaReleaseGovernance;
exports.deterministicCanonicalJson = deterministicCanonicalJson;
exports.parsePinnedPublicKeys = parsePinnedPublicKeys;
exports.computeRendererSha256 = computeRendererSha256;
exports.buildApprovalClaims = buildApprovalClaims;
