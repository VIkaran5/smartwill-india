/**
 * SmartWill India — Shared WinAnsi / CP1252 Validator & Sanitizer
 * Single source of truth used by Goa Section 333 PDF generation and
 * pre-issuance / pre-order WinAnsi validation.
 *
 * Pure ES module with zero Node/DOM dependencies so it executes identically
 * in browser ES modules (dist/js/legal/), Vitest, and async Node API handlers.
 */

/**
 * CP1252 / WinAnsi-safe punctuation outside ISO-8859-1 that jsPDF standard
 * Helvetica encodes directly to single-byte CP1252 values.
 */
const WINANSI_CP1252_PUNCTUATION = new Set([
  0x2013, // en dash
  0x2014, // em dash
  0x2018, // left single quote
  0x2019, // right single quote
  0x201C, // left double quote
  0x201D, // right double quote
  0x2022, // bullet
  0x2026, // ellipsis
  0x20AC, // euro sign
  0x2122  // trademark
]);

function createUnsupportedCharError(cp, field) {
  const hex = cp.toString(16).toUpperCase().padStart(4, '0');
  const err = new Error(`ERR_PDF_UNSUPPORTED_CHARACTER: Unsupported character U+${hex} in field "${field}".`);
  err.code = 'ERR_PDF_UNSUPPORTED_CHARACTER';
  err.field = field;
  err.codePoint = `U+${hex}`;
  return err;
}

/**
 * Normalizes deterministic symbols/whitespace for Helvetica WinAnsi output.
 * Strict by default (allowFallback: false): any character outside the verified
 * WinAnsi/CP1252 subset fails closed with ERR_PDF_UNSUPPORTED_CHARACTER.
 * Preserves U+00A0 (NBSP) verbatim and keeps Layer 1 + Layer 2 idempotent.
 *
 * When options.normalize === false, normalizable non-WinAnsi symbols
 * (e.g. ₹, ₨, −, ≤, ≥, soft-hyphen/zero-width chars) are NOT rewritten
 * and instead fail closed as unsupported characters.
 */
export function sanitizeGoaPdfWinAnsiText(value, options = {}) {
  if (value === null || value === undefined) return '';
  const { allowFallback = false, field = 'pdf_text', normalize = true } = options;

  let normalized = String(value)
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ');

  if (normalize !== false) {
    normalized = normalized
      .replace(/\r/g, '\n')
      .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u20B9[ \t\u00A0]*/g, 'Rs.\u00A0')
      .replace(/\u20A8[ \t\u00A0]*/g, 'Rs.\u00A0')
      .replace(/\u2212/g, '-')
      .replace(/\u2264/g, '<=')
      .replace(/\u2265/g, '>=');
  }

  let out = '';
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    if (
      cp === 0x0A ||
      (cp >= 0x20 && cp <= 0x7E) ||
      (cp >= 0xA0 && cp <= 0xAC) ||
      (cp >= 0xAE && cp <= 0xFF) ||
      WINANSI_CP1252_PUNCTUATION.has(cp)
    ) {
      out += ch;
      continue;
    }
    if (!allowFallback) {
      throw createUnsupportedCharError(cp, field);
    }
    if (cp < 0x20 || (cp >= 0x7F && cp <= 0x9F)) {
      continue;
    }
    const decomposed = ch.normalize('NFKD').replace(/[\u0300-\u036F]/g, '');
    let asciiFallback = '';
    for (const dch of decomposed) {
      const dcp = dch.codePointAt(0);
      if (dcp >= 0x20 && dcp <= 0x7E) asciiFallback += dch;
    }
    out += asciiFallback || '?';
  }
  return out;
}

export const sanitizePdfWinAnsiText = sanitizeGoaPdfWinAnsiText;

function checkStringValue(val, field, options = {}) {
  if (typeof val !== 'string') return;
  try {
    sanitizeGoaPdfWinAnsiText(val, { allowFallback: false, field, normalize: options.normalize });
  } catch (err) {
    if (err && err.code === 'ERR_PDF_UNSUPPORTED_CHARACTER' && typeof options.onIssue === 'function') {
      options.onIssue({
        code: err.code,
        field: err.field || field,
        codePoint: err.codePoint || 'U+0000'
      });
      return;
    }
    throw err;
  }
}

function validateNestedWinAnsiStrings(value, basePath, seen = new Set(), options = {}) {
  if (typeof value === 'string') {
    checkStringValue(value, basePath, options);
    return;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, idx) => validateNestedWinAnsiStrings(item, `${basePath}[${idx}]`, seen, options));
    return;
  }
  for (const [, val] of Object.entries(value)) {
    validateNestedWinAnsiStrings(val, `${basePath}.<key>`, seen, options);
  }
}

function scanWinAnsiDynamicText(willData = {}, options = {}) {
  const { normalize = true, onIssue, includeTrustees = true } = options;
  const includeNonGoaOnlyFields = options.includeNonGoaOnlyFields !== undefined
    ? options.includeNonGoaOnlyFields !== false
    : includeTrustees !== false;
  const check = (val, field) => {
    checkStringValue(val, field, { normalize, onIssue });
  };
  const checkFields = (obj, base, fields) => {
    if (!obj || typeof obj !== 'object') return;
    for (const key of fields) {
      check(obj[key], `${base}.${key}`);
    }
  };

  checkFields(willData.personal, 'personal', [
    'fullName', 'fatherName', 'motherName', 'occupation', 'maritalStatus',
    'gender', 'dob', 'pob', 'fatherPob', 'motherPob',
    'addressLine1', 'addressCity', 'addressState', 'pincode', 'addressPincode', 'matrimonialRegime', 'antenuptialDeedRef',
    'govtIdType', 'govtIdDigits',
    ...(includeNonGoaOnlyFields ? ['addressLine2', 'executionPlace', 'willExecutionPlace', 'willExecutionDate'] : [])
  ]);
  checkFields(willData.executor, 'executor', [
    'name', 'relation', 'address', 'phone', 'fatherName',
    'alternateName', 'alternateRelation', 'altFatherName', 'altAge', 'altAddress'
  ]);
  if (includeNonGoaOnlyFields) {
    check(willData.executionPlace, 'executionPlace');
  }
  if (includeTrustees !== false) {
    checkFields(willData.trustees, 'trustees', ['primaryName', 'alternateName']);
  }

  (Array.isArray(willData.assets) ? willData.assets : []).forEach((asset, idx) => {
    const base = `assets[${idx}]`;
    checkFields(asset, base, [
      'type', 'desc', 'category', 'boundaries', 'titleDocType',
      'registrationNumber', 'registrationNo', 'subRegistrarOffice', 'sro', 'registrationDate', 'surveyNo'
    ]);
    if (asset && asset.details && typeof asset.details === 'object') {
      validateNestedWinAnsiStrings(asset.details, `${base}.details`, new Set(), { normalize, onIssue });
    }
  });

  (Array.isArray(willData.beneficiaries) ? willData.beneficiaries : []).forEach((ben, idx) => {
    checkFields(ben, `beneficiaries[${idx}]`, ['name', 'relation', 'relationship', 'address', 'notes', 'idType', 'idDigits']);
  });

  (Array.isArray(willData.debts) ? willData.debts : []).forEach((debt, idx) => {
    checkFields(debt, `debts[${idx}]`, ['description', 'creditorName', 'nature']);
  });

  (Array.isArray(willData.lifetimeGifts) ? willData.lifetimeGifts : []).forEach((gift, idx) => {
    checkFields(gift, `lifetimeGifts[${idx}]`, [
      'desc', 'description', 'recipientName', 'recipientRelation', 'recipient', 'date', 'giftDate'
    ]);
  });

  (Array.isArray(willData.collations) ? willData.collations : []).forEach((collation, idx) => {
    checkFields(collation, `collations[${idx}]`, [
      'beneficiaryId', 'expenseCategory', 'description', 'incurredDate', 'dispensationEvidenceReference', 'evidenceReference'
    ]);
  });

  (Array.isArray(willData.witnesses) ? willData.witnesses : []).forEach((witness, idx) => {
    checkFields(witness, `witnesses[${idx}]`, ['name', 'address', 'idProof']);
  });

  const children = willData.familyStructure?.children;
  (Array.isArray(children) ? children : []).forEach((child, idx) => {
    checkFields(child, `familyStructure.children[${idx}]`, ['name', 'relationship']);
  });

  const calc = willData.authoritativeCalculation;
  if (calc && typeof calc === 'object') {
    check(calc.legitimeDescription, 'authoritativeCalculation.legitimeDescription');
    check(calc.spousalHabitation?.dwellingHouseDesc, 'authoritativeCalculation.spousalHabitation.dwellingHouseDesc');
    if (calc.matrimonialDetermination && typeof calc.matrimonialDetermination === 'object') {
      validateNestedWinAnsiStrings(calc.matrimonialDetermination, 'authoritativeCalculation.matrimonialDetermination', new Set(), { normalize, onIssue });
    }
    (Array.isArray(calc.itemizedAssets) ? calc.itemizedAssets : []).forEach((item, idx) => {
      checkFields(item, `authoritativeCalculation.itemizedAssets[${idx}]`, ['desc', 'legalClass']);
      if (Array.isArray(item?.restrictions)) {
        item.restrictions.forEach((r, rIdx) => check(r, `authoritativeCalculation.itemizedAssets[${idx}].restrictions[${rIdx}]`));
      }
    });
    (Array.isArray(calc.legitimeDistribution?.branches) ? calc.legitimeDistribution.branches : []).forEach((branch, bIdx) => {
      check(branch?.branchName, `authoritativeCalculation.legitimeDistribution.branches[${bIdx}].branchName`);
      (Array.isArray(branch?.members) ? branch.members : []).forEach((member, mIdx) => {
        checkFields(member, `authoritativeCalculation.legitimeDistribution.branches[${bIdx}].members[${mIdx}]`, [
          'name', 'relationship', 'relationshipCode'
        ]);
      });
    });
  }
}

/**
 * Non-throwing WinAnsi validation helper for client preflight and backend gates.
 * Returns { ok: true, field: null, codePoint: null } when valid, or
 * { ok: false, code: 'ERR_PDF_UNSUPPORTED_CHARACTER', field, codePoint } without PII.
 */
export function findUnsupportedCharacter(willData = {}, options = {}) {
  const { all = false } = options;
  if (all === true) {
    const issues = [];
    scanWinAnsiDynamicText(willData, {
      ...options,
      onIssue: (issue) => issues.push(issue)
    });
    if (issues.length === 0) {
      return { ok: true, field: null, codePoint: null, issues: [] };
    }
    return {
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: issues[0].field || 'pdf_text',
      codePoint: issues[0].codePoint || 'U+0000',
      issues
    };
  }
  try {
    scanWinAnsiDynamicText(willData, options);
    return { ok: true, field: null, codePoint: null };
  } catch (err) {
    if (err && err.code === 'ERR_PDF_UNSUPPORTED_CHARACTER') {
      return {
        ok: false,
        code: err.code,
        field: err.field || 'pdf_text',
        codePoint: err.codePoint || 'U+0000'
      };
    }
    throw err;
  }
}

/**
 * Throwing B2 assertion wrapper around findUnsupportedCharacter().
 */
export function assertWinAnsiDynamicText(willData = {}, options = {}) {
  const result = findUnsupportedCharacter(willData, options);
  if (!result.ok) {
    const cp = parseInt(String(result.codePoint || 'U+0000').replace(/^U\+/i, ''), 16);
    throw createUnsupportedCharError(Number.isFinite(cp) ? cp : 0, result.field);
  }
}
