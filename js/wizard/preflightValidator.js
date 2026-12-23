import { STEP_GUARDS } from './guards.js';
import { findUnsupportedCharacter } from '../legal/winAnsiValidator.js';

const INVISIBLE_CODE_POINTS = new Set([
  'U+00AD',
  'U+200B',
  'U+200C',
  'U+200D',
  'U+FEFF'
]);
const SAFE_FIELD_PATH_RE = /^[A-Za-z0-9_.\[\]<>]{1,160}$/;
const SAFE_CODE_POINT_RE = /^U\+[0-9A-F]{4,6}$/i;

export function sanitizeUnsupportedCharacterIssues(issues = []) {
  const list = Array.isArray(issues) ? issues : [issues];
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const rawField = typeof item.field === 'string' ? item.field.trim() : '';
      const rawCp = typeof item.codePoint === 'string' ? item.codePoint.trim().toUpperCase() : '';
      return {
        code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        field: SAFE_FIELD_PATH_RE.test(rawField) ? rawField : 'pdf_text',
        codePoint: SAFE_CODE_POINT_RE.test(rawCp) ? rawCp : 'U+0000'
      };
    });
}

/**
 * Formats ERR_PDF_UNSUPPORTED_CHARACTER issues using only sanitized field paths
 * and Unicode code points (never field values or user-controlled keys).
 */
export function formatUnsupportedCharacterMessage(issues = []) {
  const sanitized = sanitizeUnsupportedCharacterIssues(issues);
  if (sanitized.length === 0) {
    return 'One or more fields contain unsupported characters. Please use English letters (for example, "Srinivasa" instead of diacritics like "ā" or "ś").';
  }
  const parts = sanitized.map(({ field, codePoint }) => {
    if (INVISIBLE_CODE_POINTS.has(codePoint)) {
      return `Field "${field}" contains an invisible character (${codePoint}); please retype this field.`;
    }
    return `Field "${field}" contains an unsupported character (${codePoint}). Please use English letters (for example, "Srinivasa" instead of diacritics like "ā" or "ś").`;
  });
  return parts.join(' ');
}

/**
 * Client-side issuance pre-flight for the wizard's Step 2–4 data contract.
 * The server independently repeats the allocation and character invariants before issuance.
 */
export function validateDraftForPdfIssuance(willData) {
  if (!willData || typeof willData !== 'object' || Array.isArray(willData)) {
    return { ok: false, code: 'INVALID_WILL_DRAFT', error: 'The Will draft is missing or invalid.' };
  }

  const checks = [
    STEP_GUARDS.ASSETS(willData),
    STEP_GUARDS.BENEFICIARIES(willData),
    STEP_GUARDS.ALLOCATION(willData)
  ];
  const failure = checks.find(result => !result.ok);
  if (failure) {
    const labels = {
      ASSET_REQUIRED: 'Add and complete at least one asset.',
      BENEFICIARY_REQUIRED: 'Add at least one beneficiary.',
      ALLOCATION_INCOMPLETE: 'Every asset must have allocations totaling exactly 100%.',
      INVALID_ALLOCATION_PERCENTAGE: 'Allocation percentages must be whole numbers from 1 to 100.',
      INVALID_ALLOCATION_RECORD: 'An allocation record is invalid.',
      ALLOCATION_BENEFICIARY_NOT_FOUND: 'An allocation refers to a beneficiary that does not exist.',
      DUPLICATE_ASSET_ALLOCATION: 'A beneficiary is listed more than once for an asset.',
      DUPLICATE_BENEFICIARY_ID: 'Duplicate beneficiary IDs must be corrected.',
      EXCEEDS_MAX_BENEFICIARIES: 'SmartWill supports a maximum of 100 beneficiary records.'
    };
    return {
      ...failure,
      error: labels[failure.code] || 'The Will draft did not pass pre-flight validation.'
    };
  }

  // Lenient mode (normalize: true) so client early check is never stricter than server.
  // Never scan hidden trustee fields for Goa users.
  const evalJur = willData?.legalEvaluation?.jurisdiction?.status
    || willData?.legalEvaluation?.jurisdictionStatus
    || willData?.jurisdictionStatus
    || null;
  const skipTrusteesForGoa = evalJur === 'GOA_APPLICABLE' ||
    (evalJur !== 'GOA_NOT_APPLICABLE' && String(willData?.personal?.addressState || '').trim().toLowerCase() === 'goa');
  const charCheck = findUnsupportedCharacter(willData, {
    normalize: true,
    all: true,
    includeTrustees: !skipTrusteesForGoa
  });
  if (!charCheck.ok) {
    const issues = sanitizeUnsupportedCharacterIssues(charCheck.issues);
    return {
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: issues[0]?.field || 'pdf_text',
      codePoint: issues[0]?.codePoint || 'U+0000',
      issues,
      error: formatUnsupportedCharacterMessage(issues)
    };
  }

  return { ok: true };
}
