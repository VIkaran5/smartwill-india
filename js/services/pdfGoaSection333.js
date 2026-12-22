/**
 * SmartWill India — Legal Engine 2.1
 * Dedicated Section 333 Printed Open Will PDF Generator (Goa Act 23 of 2016)
 *
 * Implements the full statutory procedural lifecycle under Section 333(1) to (8):
 * 1. Physical Layout: ISO A4 (210 x 297mm), Left 50mm, Top 30mm, Bottom 30mm, Right 10mm margins.
 * 2. Spacing & Typography: Strict double line spacing throughout with font state preservation.
 * 3. Section 333(2): Signatures of Testator and 2 Witnesses positioned IMMEDIATELY
 *    ABOVE the first line and IMMEDIATELY BELOW the last line on EVERY page.
 * 4. Words for Numbers & Dates (Section 333(1)(b)): All legal dates, ages, monetary amounts,
 *    fractions, and percentages written out in words.
 * 5. Pre-flight Guard: Fatal blockers on missing mandatory parentage/occupation metadata (no dummy placeholders).
 * 6. Section 333(3) & (4): Continuous, uninterrupted Special Notary presentation and reading aloud record.
 * 7. Section 333(5): Official 35mm x 45mm passport photograph box with cross-signature line.
 * 8. Section 333(7): Documented District Special Notary administrative 200-sheet binding workflow.
 * 9. Section 333(8): Language rejection statutory protocol and public-Will alternative.
 * 10. Watermarked: DRAFT FOR SPECIAL NOTARY EXECUTION (UNEXECUTED).
 *
 * Powered by Stage 4.2A Dynamic Two-Pass PDF Layout Engine.
 */

import { CALCULATION_STATUS } from '../legal/inheritanceCalculator.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import { generateNominationClause } from '../legal/nominationRules.js';
import { generateStatutoryDebtHierarchy } from '../legal/trusteeMinorRules.js';
import { verifyPropertyTitle } from '../legal/titleVerification.js';
import {
  renderDocument,
  TextBlock,
  HeaderBlock,
  CompoundBlock,
  CustomRenderBlock
} from './pdfLayoutEngine.js';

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

const WINANSI_TEXT_SINK_METHODS = ['text', 'splitTextToSize', 'getTextWidth'];

export const GOA_PDF_LAYOUT_CONSTANTS = Object.freeze({
  contentTop: 38,
  contentBottom: 253,
  watermarkBaselineY: 10,
  titleHeight: 10.5,
  titleSpacingAfter: 2.5,
  titleSubtitleOffsetY: 6.0,
  titleColor: Object.freeze([15, 23, 42]),
  topSignatureOffsetMm: 6.5,
  topSignatureMinY: 16
});

export function computeGoaTopSigY(firstLineY = GOA_PDF_LAYOUT_CONSTANTS.contentTop) {
  const baseline = Number(firstLineY);
  const effectiveFirstLine = Number.isFinite(baseline) && baseline > 0
    ? baseline
    : GOA_PDF_LAYOUT_CONSTANTS.contentTop;
  return Math.max(
    GOA_PDF_LAYOUT_CONSTANTS.topSignatureMinY,
    effectiveFirstLine - GOA_PDF_LAYOUT_CONSTANTS.topSignatureOffsetMm
  );
}

export function createGoaTitleBlock() {
  return new CustomRenderBlock((guardedDoc, x, y, width, context) => {
    const centerX = x + (width / 2);
    const [r, g, b] = GOA_PDF_LAYOUT_CONSTANTS.titleColor;
    guardedDoc.setFont("helvetica", "bold");
    guardedDoc.setFontSize(10.5);
    guardedDoc.setTextColor(r, g, b);
    guardedDoc.text("LAST WILL AND TESTAMENT", centerX, y, { align: "center" });

    guardedDoc.setFont("helvetica", "normal");
    guardedDoc.setFontSize(8.0);
    guardedDoc.setTextColor(r, g, b);
    guardedDoc.text("(Formal Printed Open Will under Section 333 of Goa Act 23 of 2016)", centerX, y + GOA_PDF_LAYOUT_CONSTANTS.titleSubtitleOffsetY, { align: "center" });

    if (context && typeof context.recordLine === 'function') {
      context.recordLine(y);
      context.recordLine(y + GOA_PDF_LAYOUT_CONSTANTS.titleHeight);
    }
  }, GOA_PDF_LAYOUT_CONSTANTS.titleHeight, {
    type: 'TitleBlock',
    enforceBounds: true,
    spacingAfter: GOA_PDF_LAYOUT_CONSTANTS.titleSpacingAfter
  });
}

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
 */
export function sanitizeGoaPdfWinAnsiText(value, options = {}) {
  if (value === null || value === undefined) return '';
  const { allowFallback = false, field = 'pdf_text' } = options;

  const normalized = String(value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u20B9[ \t\u00A0]*/g, 'Rs.\u00A0')
    .replace(/\u20A8[ \t\u00A0]*/g, 'Rs.\u00A0')
    .replace(/\u2212/g, '-')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=');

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

function validateNestedWinAnsiStrings(value, basePath, seen = new Set()) {
  if (typeof value === 'string') {
    sanitizeGoaPdfWinAnsiText(value, { allowFallback: false, field: basePath });
    return;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, idx) => validateNestedWinAnsiStrings(item, `${basePath}[${idx}]`, seen));
    return;
  }
  for (const [, val] of Object.entries(value)) {
    validateNestedWinAnsiStrings(val, `${basePath}.<key>`, seen);
  }
}

export function assertWinAnsiDynamicText(willData = {}) {
  const check = (val, field) => {
    if (typeof val === 'string') {
      sanitizeGoaPdfWinAnsiText(val, { allowFallback: false, field });
    }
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
    'addressLine1', 'addressCity', 'pincode', 'matrimonialRegime', 'antenuptialDeedRef'
  ]);
  checkFields(willData.executor, 'executor', ['name', 'relation', 'address', 'phone']);

  (Array.isArray(willData.assets) ? willData.assets : []).forEach((asset, idx) => {
    const base = `assets[${idx}]`;
    checkFields(asset, base, [
      'type', 'desc', 'category', 'boundaries', 'titleDocType',
      'registrationNumber', 'subRegistrarOffice', 'registrationDate', 'surveyNo'
    ]);
    if (asset && asset.details && typeof asset.details === 'object') {
      validateNestedWinAnsiStrings(asset.details, `${base}.details`);
    }
  });

  (Array.isArray(willData.beneficiaries) ? willData.beneficiaries : []).forEach((ben, idx) => {
    checkFields(ben, `beneficiaries[${idx}]`, ['name', 'relation', 'relationship', 'address', 'notes']);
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
      'expenseCategory', 'description', 'incurredDate', 'dispensationEvidenceReference', 'evidenceReference'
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
      validateNestedWinAnsiStrings(calc.matrimonialDetermination, 'authoritativeCalculation.matrimonialDetermination');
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

export function sanitizeBlockTreeForWinAnsi(blocks) {
  if (!Array.isArray(blocks)) return blocks;
  const walk = (block, path) => {
    if (!block || typeof block !== 'object') return;
    if (typeof block.text === 'string') {
      block.text = sanitizeGoaPdfWinAnsiText(block.text, { allowFallback: false, field: `${path}.text` });
    }
    if (typeof block.tag === 'string') {
      block.tag = sanitizeGoaPdfWinAnsiText(block.tag, { allowFallback: false, field: `${path}.tag` });
    }
    if (typeof block.title === 'string') {
      block.title = sanitizeGoaPdfWinAnsiText(block.title, { allowFallback: false, field: `${path}.title` });
    }
    if (Array.isArray(block.children)) {
      block.children.forEach((child, cIdx) => walk(child, `${path}.children[${cIdx}]`));
    }
  };
  blocks.forEach((block, idx) => walk(block, `blockTree[${idx}]`));
  return blocks;
}

function sanitizeSinkTextArg(arg, field) {
  if (typeof arg === 'string') {
    return sanitizeGoaPdfWinAnsiText(arg, { allowFallback: false, field });
  }
  if (Array.isArray(arg)) {
    return arg.map((item, idx) => (typeof item === 'string'
      ? sanitizeGoaPdfWinAnsiText(item, { allowFallback: false, field: `${field}[${idx}]` })
      : item));
  }
  return arg;
}

function createTextGuardUnavailableError(method, detail, cause) {
  const err = new Error(`ERR_PDF_TEXT_GUARD_UNAVAILABLE: Cannot enforce WinAnsi text-sink guard on doc.${method} (${detail}).`);
  err.code = 'ERR_PDF_TEXT_GUARD_UNAVAILABLE';
  err.method = method;
  if (cause) err.cause = cause;
  return err;
}

export async function withWinAnsiTextSinkGuard(doc, fn) {
  if (!doc || typeof doc !== 'object') {
    throw createTextGuardUnavailableError('document', 'invalid jsPDF document object');
  }
  const specs = [];
  for (const m of WINANSI_TEXT_SINK_METHODS) {
    const origFn = doc[m];
    if (typeof origFn !== 'function') {
      throw createTextGuardUnavailableError(m, 'method missing or non-function');
    }
    const ownDesc = Object.getOwnPropertyDescriptor(doc, m);
    if (ownDesc) {
      if (ownDesc.configurable !== true || ownDesc.writable !== true) {
        throw createTextGuardUnavailableError(m, 'own descriptor must be configurable and writable');
      }
    } else if (!Object.isExtensible(doc)) {
      throw createTextGuardUnavailableError(m, 'object is non-extensible for inherited method wrapping');
    }
    specs.push({ m, ownDesc, origFn });
  }

  const applied = [];
  try {
    for (const { m, ownDesc, origFn } of specs) {
      const wrapped = function (...args) {
        const nextArgs = [...args];
        if (nextArgs.length > 0 && (typeof nextArgs[0] === 'string' || Array.isArray(nextArgs[0]))) {
          nextArgs[0] = sanitizeSinkTextArg(nextArgs[0], `doc.${m}`);
        }
        return origFn.apply(this, nextArgs);
      };
      try {
        Object.defineProperty(doc, m, {
          value: wrapped,
          writable: ownDesc ? ownDesc.writable : true,
          configurable: ownDesc ? ownDesc.configurable : true,
          enumerable: ownDesc ? ownDesc.enumerable : false
        });
      } catch (defineErr) {
        throw createTextGuardUnavailableError(m, 'property redefinition failed', defineErr);
      }
      applied.push({ m, ownDesc });
    }
    return await fn();
  } finally {
    for (let i = applied.length - 1; i >= 0; i--) {
      const { m, ownDesc } = applied[i];
      if (ownDesc) {
        Object.defineProperty(doc, m, ownDesc);
      } else {
        delete doc[m];
      }
    }
  }
}

/**
 * Converts integers to formal Indian English words.
 */
export function numberToWords(num) {
  if (num === 0) return 'zero';
  if (!num || isNaN(num)) return String(num);

  const a = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const b = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

  function toWords(n) {
    if (n < 20) return a[n];
    if (n < 100) return b[Math.floor(n / 10)] + (n % 10 !== 0 ? ' ' + a[n % 10] : '');
    if (n < 1000) return a[Math.floor(n / 100)] + ' hundred' + (n % 100 !== 0 ? ' and ' + toWords(n % 100) : '');
    if (n < 100000) return toWords(Math.floor(n / 1000)) + ' thousand' + (n % 1000 !== 0 ? ' ' + toWords(n % 1000) : '');
    if (n < 10000000) return toWords(Math.floor(n / 100000)) + ' lakh' + (n % 100000 !== 0 ? ' ' + toWords(n % 100000) : '');
    return toWords(Math.floor(n / 10000000)) + ' crore' + (n % 10000000 !== 0 ? ' ' + toWords(n % 10000000) : '');
  }

  return toWords(Math.floor(num));
}

/**
 * Converts calendar dates into formal legal words (Section 333(1)(b)).
 * e.g., "1964-05-15" -> "fifteenth day of May nineteen hundred and sixty-four"
 */
export function formatDateToFormalWords(dateStr) {
  if (!dateStr) return 'date unrecorded';
  const clean = String(dateStr).trim();
  let year, month, day;

  if (clean.includes('-')) {
    const parts = clean.split('-');
    if (parts.length === 3) {
      year = parseInt(parts[0], 10);
      month = parseInt(parts[1], 10);
      day = parseInt(parts[2], 10);
    }
  }

  if (!year || !month || !day) return clean;

  const ordinals = [
    '', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
    'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth',
    'twenty-first', 'twenty-second', 'twenty-third', 'twenty-fourth', 'twenty-fifth', 'twenty-sixth', 'twenty-seventh', 'twenty-eighth', 'twenty-ninth', 'thirtieth', 'thirty-first'
  ];

  const months = [
    '', 'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const dayWord = ordinals[day] || `${day}th`;
  const monthWord = months[month] || `Month ${month}`;

  let yearWord = '';
  if (year >= 1900 && year < 2000) {
    const rem = year - 1900;
    yearWord = `nineteen hundred and ${numberToWords(rem)}`;
  } else if (year >= 2000 && year < 2100) {
    const rem = year - 2000;
    yearWord = rem === 0 ? 'two thousand' : `two thousand and ${numberToWords(rem)}`;
  } else {
    yearWord = numberToWords(year);
  }

  return `${dayWord} day of ${monthWord} ${yearWord}`;
}

/**
 * Masks sensitive account numbers, folios, and policy identifiers.
 * Displays only the last 4 characters preceded by XXXX-.
 */
export function maskSensitiveIdentifier(raw) {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (str.includes('X') || str.includes('x') || str.includes('*')) return str;
  if (str.length <= 4) return `XXXX-${str}`;
  return `XXXX-${str.slice(-4)}`;
}

/**
 * Categorizes an asset as Immovable Property (real estate, land, flat, etc.)
 * vs Movable Property (bank accounts, shares, demat, insurance, jewelry, etc.).
 */
export function isImmovableAsset(asset = {}) {
  if (asset.isImmovable === true || asset.immovable === true || asset.immovableProperty === true) return true;
  if (asset.isImmovable === false) return false;
  const rawType = (asset.type || '').toLowerCase();
  const rawDesc = (asset.desc || '').toLowerCase();
  const propType = (asset.details?.propType || '').toLowerCase();
  const cat = (asset.category || '').toLowerCase();

  // If clearly financial / movable, reject early
  if (
    rawType.includes('bank') || rawType.includes('deposit') || rawType.includes('fd') ||
    rawType.includes('mutual') || rawType.includes('stock') || rawType.includes('share') ||
    rawType.includes('demat') || rawType.includes('gold') || rawType.includes('jewel') ||
    rawType.includes('insurance') || rawType.includes('vehicle') || rawType.includes('car') ||
    rawType.includes('ppf') || rawType.includes('pf') || rawType.includes('cash')
  ) {
    return false;
  }

  const combined = `${rawType} ${propType} ${cat} ${rawDesc}`;
  return (
    combined.includes('property') ||
    combined.includes('land') ||
    combined.includes('flat') ||
    combined.includes('apartment') ||
    combined.includes('house') ||
    combined.includes('plot') ||
    combined.includes('residential') ||
    combined.includes('commercial') ||
    combined.includes('orchard') ||
    combined.includes('agricultural') ||
    combined.includes('building') ||
    combined.includes('villa') ||
    combined.includes('bens imóveis') ||
    combined.includes('bens imoveis') ||
    combined.includes('immovable')
  );
}

/**
 * Resolves asset ownership only from the server-authoritative inheritance
 * calculation. Client asset fields and matrimonial defaults are not a source
 * of testamentary ownership percentages.
 */
export function resolveAssetOwnership(asset = {}, authoritativeCalculation = {}, originalIndex = -1) {
  const itemizedAssets = authoritativeCalculation?.itemizedAssets;
  const unresolved = {
    ownershipType: 'UNRESOLVED_AUTHORITATIVE_CALCULATION',
    testatorPct: null,
    testatorValue: null,
    classificationLine: '• Ownership Classification: [UNRESOLVED: No matching server-authoritative asset ownership calculation is available; no ownership percentage is inferred]',
    isCommunity: null,
    isDispositionProhibited: false,
    isUnresolved: true
  };

  if (!Array.isArray(itemizedAssets)) return unresolved;

  const expectedId = asset.id !== undefined && asset.id !== null ? String(asset.id) : String(originalIndex);
  const matches = itemizedAssets.filter(item => item && String(item.id) === expectedId);
  if (matches.length !== 1) return unresolved;

  const calculated = matches[0];
  const percentage = Number(calculated.testatorPercentage);
  const value = Number(calculated.testatorValue);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100 ||
      !Number.isFinite(value) || value < 0 || typeof calculated.legalClass !== 'string' ||
      !calculated.legalClass.trim()) {
    return unresolved;
  }

  const restrictions = Array.isArray(calculated.restrictions)
    ? calculated.restrictions.filter(item => typeof item === 'string' && item.trim())
    : [];
  const isSection219Prohibited = calculated.legalClass === 'COMMUNITY_SPECIFIC_ASSET_RESTRICTED';

  if (isSection219Prohibited) {
    return {
      ownershipType: calculated.legalClass,
      testatorPct: percentage,
      testatorValue: value,
      classificationLine: `• Ownership Classification: [SECTION 219 RESTRICTION: The authoritative inheritance calculation records no disposable share for this specific community asset. ${restrictions.join(' ')}]`,
      isCommunity: true,
      isDispositionProhibited: true,
      isUnresolved: false
    };
  }

  return {
    ownershipType: calculated.legalClass,
    testatorPct: percentage,
    testatorValue: value,
    classificationLine: `• Ownership Classification: Server-calculated asset classification ${calculated.legalClass}; testator's calculated disposable share is ${percentage}%.${restrictions.length ? ` Restrictions: ${restrictions.join(' ')}` : ''}`,
    isCommunity: calculated.legalClass.includes('COMMUNITY'),
    isDispositionProhibited: false,
    isUnresolved: false
  };
}

export async function generateGoaSection333PDF(willData = {}) {
  // Check 0: Strict Snapshot Hash Binding against Server Context Token (WP4.2-C fail-closed)
  if (!willData.snapshotHash || typeof willData.snapshotHash !== 'string' || !willData.snapshotHash.trim()) {
    throw new Error("ERR_MISSING_SNAPSHOT_HASH: willData.snapshotHash is mandatory for Section 333 PDF generation.");
  }
  if (!willData.authenticatedServerContext || typeof willData.authenticatedServerContext !== 'object') {
    throw new Error("ERR_MISSING_SERVER_CONTEXT: Authenticated server context (authenticatedServerContext) is mandatory for Section 333 PDF generation.");
  }
  const claims = willData.authenticatedServerContext.claims;
  if (!claims || typeof claims !== 'object') {
    throw new Error("ERR_MISSING_CONTEXT_CLAIMS: Authenticated server context token claims are mandatory for Section 333 PDF generation.");
  }
  if (!claims.snapshotHash || typeof claims.snapshotHash !== 'string' || !claims.snapshotHash.trim()) {
    throw new Error("ERR_MISSING_CLAIMS_SNAPSHOT_HASH: Authenticated server context claims must contain a valid snapshotHash.");
  }
  if (claims.snapshotHash !== willData.snapshotHash) {
    throw new Error("ERR_SNAPSHOT_HASH_MISMATCH: Snapshot hash on willData does not match authenticated server context token claim.");
  }

  const p = willData.personal || {};

  // Check 1: Mandatory Jurisdiction Validation
  const serverCtx = willData.authenticatedServerContext;
  const jur = classifyGoaJurisdiction(p, serverCtx);
  if (jur.status !== JURISDICTION_STATUS.GOA_ACT_APPLICABLE) {
    throw new Error(`CANNOT_GENERATE_GOA_SECTION_333_PDF: Testator jurisdiction is classified as ${jur.status}. Section 333 Open Will is strictly available only where Goa Act 23 of 2016 applies.`);
  }

  // Check 2: Mandatory Personal Data Validation (Strictly NO invented fallback defaults)
  if (!p.fullName || !p.fullName.trim()) {
    throw new Error("PREFLIGHT_ERROR: Testator full name is mandatory under Section 333(1)(b).");
  }
  if (!p.fatherName || !p.fatherName.trim()) {
    throw new Error("PREFLIGHT_ERROR: Testator father's name is mandatory for statutory parentage identification under Section 333(1)(b).");
  }
  if (!p.motherName || !p.motherName.trim()) {
    throw new Error("PREFLIGHT_ERROR: Testator mother's name is mandatory for statutory parentage identification under Section 333(1)(b).");
  }
  if (!p.occupation || !p.occupation.trim()) {
    throw new Error("PREFLIGHT_ERROR: Testator occupation is mandatory under Section 333(1)(b).");
  }
  if (!p.maritalStatus || !p.maritalStatus.trim()) {
    throw new Error("PREFLIGHT_ERROR: Testator marital status is mandatory under Section 333(1)(b).");
  }

  // Safeguard 1: Gender neutral / supported values validation
  const rawGender = String(p.gender || '').trim().toLowerCase();
  let sonDaughter;
  if (!rawGender || rawGender === 'unspecified' || rawGender === 'non-binary' || rawGender === 'other') {
    sonDaughter = 'child';
  } else if (rawGender === 'male') {
    sonDaughter = 'son';
  } else if (rawGender === 'female') {
    sonDaughter = 'daughter';
  } else {
    throw new Error(`PREFLIGHT_ERROR: Unsupported gender value "${p.gender}". Expected "Male", "Female", or neutral/unspecified.`);
  }

  if (p.age === undefined || p.age === null || isNaN(Number(p.age))) {
    throw new Error("PREFLIGHT_ERROR: Testator age is mandatory under Section 333(1)(b).");
  }
  if (!p.dob) {
    throw new Error("PREFLIGHT_ERROR: Testator date of birth is mandatory under Section 333(1)(b).");
  }
  if (!p.addressLine1 || !p.addressCity || !p.pincode) {
    throw new Error("PREFLIGHT_ERROR: Complete residential address (address line, city, pincode) is mandatory under Section 333(1).");
  }
  if (!willData.executor || !willData.executor.name || !willData.executor.name.trim()) {
    throw new Error("PREFLIGHT_ERROR: Appointment of a named Executor is mandatory for Section 333 Open Will.");
  }

  // Pre-flight statutory blocker audit (WP4.2-C Server-Authoritative Contract)
  const audit = willData.audit;
  if (!audit || typeof audit !== 'object' || !Array.isArray(audit.blockers)) {
    throw new Error("ERR_MISSING_SERVER_AUDIT: Section 333 Open Will generation requires a verified server-authoritative audit object (willData.audit). Local fallback audit is strictly prohibited.");
  }
  if (audit.isExecutionReady !== true || audit.blockers.length > 0) {
    const errSummary = audit.blockers.map(b => `• [${b.code || b}] ${b.clause || 'Statutory Blocker'}: ${b.errorDescription || b.message || b}`).join('\n');
    throw new Error(`LEGAL_BLOCKERS_PREVENT_GENERATION:\n${errSummary}`);
  }

  // Section 83/89 Authoritative Calculation Verification (WP4.2-C)
  const calc = willData.authoritativeCalculation;
  if (!calc || typeof calc !== 'object') {
    throw new Error("ERR_MISSING_AUTHORITATIVE_CALCULATION: Section 333 Open Will generation requires a verified server-authoritative calculation object (willData.authoritativeCalculation). Independent recalculation is strictly prohibited.");
  }

  // Validate calculation status
  if (!calc.status || typeof calc.status !== 'string' || !calc.status.trim()) {
    throw new Error("ERR_CALCULATION_STATUS_MISSING: Authoritative calculation must contain an explicit status.");
  }
  if (!calc.mathematicalStatus || typeof calc.mathematicalStatus !== 'string' || !calc.mathematicalStatus.trim()) {
    throw new Error("ERR_CALCULATION_MATHEMATICAL_STATUS_MISSING: Authoritative calculation must contain an explicit mathematicalStatus.");
  }
  if (calc.status === CALCULATION_STATUS.PROVISIONAL_ADVISORY_PENDING_COUNSEL || calc.requiresCounselVerification === true) {
    throw new Error("ERR_CALCULATION_REQUIRES_COUNSEL: Authoritative calculation is provisional and pending counsel review. Execution-ready Section 333 Will deed cannot be generated.");
  }
  if (calc.status === CALCULATION_STATUS.INOFFICIOUS_BREACH || calc.mathematicalStatus === CALCULATION_STATUS.INOFFICIOUS_BREACH) {
    throw new Error("ERR_CALCULATION_INOFFICIOUS_BREACH: Authoritative calculation identifies an inofficious legitime breach. Execution-ready Section 333 Will deed cannot be generated.");
  }
  if (calc.status === CALCULATION_STATUS.ESTATE_INSOLVENT || calc.mathematicalStatus === CALCULATION_STATUS.ESTATE_INSOLVENT) {
    throw new Error("ERR_CALCULATION_ESTATE_INSOLVENT: Authoritative calculation indicates estate is insolvent (enforceable debts exceed computation base).");
  }
  if (calc.status !== CALCULATION_STATUS.COMPLIANT || calc.mathematicalStatus !== CALCULATION_STATUS.COMPLIANT) {
    throw new Error(`ERR_CALCULATION_NOT_COMPLIANT: Authoritative calculation status is not compliant: status='${calc.status}', mathematicalStatus='${calc.mathematicalStatus}'.`);
  }

  // WP4.3 SECURITY HOLD: renderer independently rejects missing/unverified server matrimonial evidence
  const authoritativeMatrimonial = calc.matrimonialDetermination;
  const hasServerMatrimonialDetermination = authoritativeMatrimonial &&
    typeof authoritativeMatrimonial === 'object' && !Array.isArray(authoritativeMatrimonial) &&
    authoritativeMatrimonial.authority === 'SERVER_AUTHORITATIVE' &&
    authoritativeMatrimonial.status === 'VERIFIED' &&
    typeof authoritativeMatrimonial.determinationId === 'string' &&
    authoritativeMatrimonial.determinationId.trim().length > 0 &&
    typeof authoritativeMatrimonial.verifiedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T/.test(authoritativeMatrimonial.verifiedAt) &&
    Array.isArray(authoritativeMatrimonial.evidenceRefs) &&
    authoritativeMatrimonial.evidenceRefs.length > 0 &&
    authoritativeMatrimonial.evidenceRefs.every(ref => ref && typeof ref === 'object' && !Array.isArray(ref) &&
      typeof ref.evidenceId === 'string' && ref.evidenceId.trim().length > 0 &&
      typeof ref.verificationId === 'string' && ref.verificationId.trim().length > 0);

  if (!hasServerMatrimonialDetermination) {
    throw new Error('ERR_MATRIMONIAL_DETERMINATION_MISSING: Client matrimonial declarations cannot establish a verified regime, inventory decree, partition, or antenuptial contract. Execution-ready PDF generation is blocked.');
  }

  // Validate required numerical and descriptive properties
  const legitimeVal = Number(calc.statutoryLegitimeValue);
  const disposableQuota = Number(calc.statutoryDisposableQuota);
  const compBase = Number(calc.section89ComputationBase);
  if (
    !Number.isFinite(legitimeVal) || legitimeVal < 0 ||
    !Number.isFinite(disposableQuota) || disposableQuota < 0 ||
    !Number.isFinite(compBase) || compBase < 0 ||
    !calc.legitimeDescription || typeof calc.legitimeDescription !== 'string'
  ) {
    throw new Error("ERR_MALFORMED_AUTHORITATIVE_CALCULATION: Authoritative calculation object lacks required statutory fields (section89ComputationBase, statutoryLegitimeValue, statutoryDisposableQuota, legitimeDescription).");
  }

  // Safeguard 2: Witness count validation in Execution Preparation Mode
  const mode = String(willData.mode || 'DRAFT_REVIEW').trim().toUpperCase();
  const isExecutionPrep = mode === 'EXECUTION_PREPARATION';
  const witnesses = Array.isArray(willData.witnesses) ? willData.witnesses : [];
  if (isExecutionPrep && witnesses.length !== 2) {
    throw new Error(`PREFLIGHT_ERROR: Execution Preparation Mode requires exactly two witnesses under Section 333(1). Received ${witnesses.length}.`);
  }

  // Fail-closed WinAnsi validation on all dynamic user/server strings before jsPDF initialization
  assertWinAnsiDynamicText(willData);

  // Load real jsPDF engine
  let JsPDFClass;
  if (typeof window !== 'undefined' && window.jspdf && window.jspdf.jsPDF) {
    JsPDFClass = window.jspdf.jsPDF;
  } else {
    const jspdfModule = await import('jspdf');
    JsPDFClass = jspdfModule.jsPDF || jspdfModule.default?.jsPDF || jspdfModule.default;
  }

  const doc = new JsPDFClass({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  const safeFullName = p.fullName.trim();
  const testatorUpper = safeFullName.toUpperCase();
  const motherName = p.motherName.trim();
  const fatherName = p.fatherName.trim();
  const occupation = p.occupation.trim();
  const maritalStatus = p.maritalStatus.trim();
  const fullAddr = `${p.addressLine1.trim()}, ${p.addressCity.trim()}, Goa ${p.pincode.trim()}`;

  // ── BUILD DECLARATIVE BLOCK TREE ────────────────────────────
  const blockTree = [];

  // Title (centered within printable printable margins x .. x + width, preserving [15, 23, 42])
  blockTree.push(createGoaTitleBlock());

  // Preamble
  const ageInWords = numberToWords(p.age);
  const dobInWords = formatDateToFormalWords(p.dob);
  const preambleText = `I, ${testatorUpper}, ${sonDaughter} of ${fatherName} and ${motherName}, aged about ${ageInWords} years (born on the ${dobInWords}), by occupation a ${occupation}, of ${maritalStatus.toLowerCase()} marital status, residing at ${fullAddr}, an Indian citizen, being a person governed in matters of succession by the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012 (Goa Act 23 of 2016) pursuant to Section 1(4) thereof, being of sound disposing mind, memory, and understanding, and acting of my own free choice, volition, and without any coercion, undue influence, or fraud, do hereby make, publish, and declare this writing to be my Last Will and Testament, executed for presentation before the Special Notary under Section 333 of the said Act in the presence of two witnesses.`;
  blockTree.push(new TextBlock(preambleText, {
    font: "helvetica",
    fontStyle: "normal",
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  }));

  // SECTION I: REVOCATION
  const sec1Header = new HeaderBlock("SECTION I", "Revocation of All Former Wills and Codicils", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 18,
    spacingAfter: 0.5
  });
  const sec1Body = new TextBlock("I hereby revoke, cancel, and annul all prior Wills, Codicils, testaments, and dispositions of every nature whatsoever made by me at any time heretofore, and declare this instrument to be my sole, exclusive, and operative Last Will and Testament.", {
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  });
  blockTree.push(new CompoundBlock([sec1Header, sec1Body], { keepTogether: false, spacingAfter: 0 }));

  // SECTION II: TESTAMENTARY CAPACITY
  const sec2Header = new HeaderBlock("SECTION II", "Declaration of Sound Mental Health and Capacity", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 18,
    spacingAfter: 0.5
  });
  const sec2Body = new TextBlock("I declare that I am executing this Will in full possession of my mental faculties and understanding. I fully comprehend the nature, extent, and value of all my movable and immovable assets, and the natural claims of those persons who are the lawful objects of my affection and bounty.", {
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  });
  blockTree.push(new CompoundBlock([sec2Header, sec2Body], { keepTogether: false, spacingAfter: 0 }));

  // SECTION III: TITLE, LEGITIME & MATRIMONIAL MOIETY
  const maritalStatusLower = (p.maritalStatus || '').trim().toLowerCase();
  const matrimonial = authoritativeMatrimonial;
  const rawRegime = (matrimonial.regime || '').trim().toUpperCase();

  const isSeparationOfAssets = (
    rawRegime === 'SEPARATION_OF_ASSETS' ||
    rawRegime === 'SEPARATION_OF_PROPERTY' ||
    rawRegime === 'SEPARACAO_BENS'
  );

  const isCommunityOfProperty = (
    rawRegime === 'COMMUNITY_OF_PROPERTY' ||
    rawRegime === 'COMUNHAO_GERAL_BENS' ||
    rawRegime === 'COMUNHAO_GERAL'
  );

  const isSingleOrUnmarried = (maritalStatusLower === 'single' || maritalStatusLower === 'unmarried');
  const isWidowed = (maritalStatusLower === 'widowed');
  const isDivorced = (maritalStatusLower === 'divorced');
  const isMarried = (maritalStatusLower === 'married' || matrimonial.isMarried === true);

  const declaredAssets = Array.isArray(willData.assets) ? willData.assets : [];
  const hasUnresolvedAssetOwnership = declaredAssets.length === 0 || declaredAssets.some((a, idx) => {
    const cl = resolveAssetOwnership(a, calc, idx);
    return cl.isUnresolved === true;
  });

  let matrimonialOwnershipRecital = "";

  if (isSingleOrUnmarried) {
    matrimonialOwnershipRecital = `I declare that my stated marital status is ${maritalStatusLower}. This declaration alone does not determine ownership, matrimonial-property rights, or the extent of my disposable interest. Testamentary dispositions under this Will are limited to the lawful disposable interest established by the authoritative calculation and itemized in the statutory schedules hereto.`;
  } else if (isWidowed) {
    const priorResolved = Boolean(
      matrimonial.priorMatrimonialResolved === true ||
      matrimonial.hasInventoryDecree === true ||
      matrimonial.hasPartitionDeed === true ||
      (matrimonial.isPriorMarriageDissolved === true && (matrimonial.hasPartitionDeed === true || isSeparationOfAssets))
    );

    if (priorResolved) {
      matrimonialOwnershipRecital = `I declare that I am of widowed marital status, with property rights following dissolution of prior marriage determined under registered partition or inventory proceedings pursuant to Goa Act 23 of 2016. My testamentary dispositions herein are made strictly out of my separate estate (bens próprios) and lawful disposable interest as itemized in the statutory schedules hereto.`;
    } else {
      if (willData.strictExecution === true || willData.requireAuthoritativeResolution === true) {
        throw new Error("ERR_UNRESOLVED_PRIOR_MATRIMONIAL_REGIME: Testator of widowed marital status has an unresolved prior matrimonial regime. Title and disposition under Goa Act 23 of 2016 require verified inventory proceedings or partition of prior community estate.");
      }
      matrimonialOwnershipRecital = `I declare that I am of widowed marital status. Any property rights or community claims arising from the prior matrimonial regime remain subject to inventory proceedings under Goa Act 23 of 2016, and testamentary dispositions herein are made strictly out of my lawful disposable interest as itemized in the statutory schedules hereto.`;
    }
  } else if (isDivorced) {
    const priorResolved = Boolean(
      matrimonial.priorMatrimonialResolved === true ||
      matrimonial.hasPartitionDeed === true ||
      matrimonial.hasDecreeOfDivorceWithPartition === true ||
      (matrimonial.isPriorMarriageDissolved === true && (matrimonial.hasPartitionDeed === true || isSeparationOfAssets))
    );

    if (priorResolved) {
      matrimonialOwnershipRecital = `I declare that I am of divorced marital status, with property rights following dissolution of marriage determined under registered partition or decree pursuant to Goa Act 23 of 2016. My testamentary dispositions herein are made strictly out of my separate estate (bens próprios) and lawful disposable interest as itemized in the statutory schedules hereto.`;
    } else {
      if (willData.strictExecution === true || willData.requireAuthoritativeResolution === true) {
        throw new Error("ERR_UNRESOLVED_PRIOR_MATRIMONIAL_REGIME: Testator of divorced marital status has an unresolved prior matrimonial regime. Title and disposition under Goa Act 23 of 2016 require verified partition or decree of distribution of former community estate.");
      }
      matrimonialOwnershipRecital = `I declare that I am of divorced marital status. Any property rights or community claims arising from the prior marriage remain subject to partition proceedings under Goa Act 23 of 2016, and testamentary dispositions herein are made strictly out of my lawful disposable interest as itemized in the statutory schedules hereto.`;
    }
  } else if (isMarried && isSeparationOfAssets) {
    const pactRef = matrimonial.antenuptialDeedRef || matrimonial.registrationNumber || p.antenuptialDeedRef;
    const hasAntenuptialDeed = Boolean(matrimonial.hasAntenuptialDeed || pactRef);

    if (!hasAntenuptialDeed && (willData.strictExecution === true || willData.requireAuthoritativeResolution === true)) {
      throw new Error("ERR_ANTENUPTIAL_DEED_MISSING: Matrimonial regime of Separation of Assets (Separação de Bens) strictly requires a registered Antenuptial Contract (Escritura de Convenção Antenupcial) reference under Goa Act 23 of 2016.");
    }

    const pactText = pactRef
      ? ` pursuant to registered Antenuptial Contract (Escritura de Convenção Antenupcial) registered under Deed Reference ${pactRef}`
      : ` pursuant to registered Antenuptial Contract (Escritura de Convenção Antenupcial)`;

    matrimonialOwnershipRecital = `I declare that I am married under the matrimonial regime of Separation of Assets (Separação de Bens)${pactText}. In accordance with Exception 2 under Section 219(b) of Goa Act 23 of 2016, my testamentary dispositions are made out of my separate estate (bens próprios) and individual disposable property as itemized in the statutory schedules hereto, free from any community property claims.`;
  } else if (isMarried && isCommunityOfProperty) {
    if (hasUnresolvedAssetOwnership) {
      if (willData.strictExecution === true || willData.requireAuthoritativeResolution === true) {
        throw new Error("ERR_COMMUNITY_ASSET_OWNERSHIP_UNRESOLVED: Testator is married under Communion of Assets, but one or more assets lack an authoritative server-calculated ownership determination. Section 219 of Goa Act 23 of 2016 prohibits disposition of specific community assets prior to partition.");
      }
      matrimonialOwnershipRecital = `I declare that I am married under the matrimonial regime of Communion of Assets (Comunhão Geral de Bens). Pursuant to Section 219 of Goa Act 23 of 2016, disposition of community assets prior to partition remains subject to statutory exceptions and pending authoritative asset-level ownership determination as recorded in the schedules hereto.`;
    } else {
      matrimonialOwnershipRecital = `I declare that I am married under the matrimonial regime of Communion of Assets (Comunhão Geral de Bens). Pursuant to Section 219 of Goa Act 23 of 2016, my testamentary dispositions are made out of my separate estate (bens próprios) and my lawful disposable share or undivided community moiety (meação) strictly in accordance with statutory exceptions and individual asset title determinations as itemized in the statutory schedules hereto.`;
    }
  } else if (isMarried) {
    if (willData.strictExecution === true || willData.requireAuthoritativeResolution === true) {
      if (!rawRegime || rawRegime === 'UNKNOWN') {
        throw new Error("ERR_MATRIMONIAL_REGIME_UNRESOLVED: Married testator lacks a verified authoritative matrimonial regime determination (COMMUNITY_OF_PROPERTY or SEPARATION_OF_ASSETS). Defaulting to Comunhão Geral de Bens without authoritative determination is prohibited.");
      } else {
        throw new Error(`ERR_MATRIMONIAL_REGIME_UNSUPPORTED: Matrimonial regime '${rawRegime}' is unsupported under Goa Act 23 of 2016. Only authoritative COMMUNITY_OF_PROPERTY or SEPARATION_OF_ASSETS are recognized for automated execution.`);
      }
    }
    const regimeLabel = rawRegime && rawRegime !== 'UNKNOWN'
      ? `under an unverified matrimonial regime (${rawRegime})`
      : 'with matrimonial regime pending authoritative determination';
    matrimonialOwnershipRecital = `I declare that I am married ${regimeLabel}. In accordance with Goa Act 23 of 2016, testamentary dispositions herein remain subject to statutory matrimonial restrictions and inventory proceedings as itemized in the statutory schedules hereto.`;
  } else {
    matrimonialOwnershipRecital = `I declare that I am of ${maritalStatusLower || 'unspecified'} marital status. In matters of succession under Goa Act 23 of 2016, testamentary dispositions herein are made strictly out of my lawful disposable interest as itemized in the statutory schedules hereto.`;
  }

  const disposablePctVal = Math.round((calc.statutoryDisposableQuota / (calc.section89ComputationBase || 1)) * 100);
  const disposablePctWord = numberToWords(disposablePctVal);

  let spouseHabitationClause = "";
  const spousalHabitation = calc.spousalHabitation;
  const family = willData.familyStructure || {};
  const hasSurvivingSpouse = Boolean(family.hasSurvivingSpouse || family.spouse || family.spouseDetails || (willData.beneficiaries || []).some(b => (b.relation && b.relation.toLowerCase().includes('spouse')) || b.relationshipCode === 'SPOUSE'));

  if (spousalHabitation && spousalHabitation.isApplicable === true) {
    if (!hasSurvivingSpouse) {
      throw new Error("ERR_INVALID_HABITATION_CLAIM: Spousal habitation right is claimed applicable, but no surviving spouse exists in family structure.");
    }
    if (spousalHabitation.hasConflictingOwnership === true) {
      throw new Error("ERR_CONFLICTING_HABITATION_OWNERSHIP: Spousal habitation right cannot be confirmed due to conflicting or unverified dwelling house ownership.");
    }
    const dwellingDesc = spousalHabitation.dwellingHouseDesc || "the family dwelling house";
    spouseHabitationClause = ` In accordance with Section 82 of Goa Act 23 of 2016, this instrument explicitly preserves my surviving spouse's preferential statutory right of habitation in ${dwellingDesc} and the use of household movables.`;
  } else if (spousalHabitation && spousalHabitation.isApplicable === false) {
    spouseHabitationClause = "";
  } else if (hasSurvivingSpouse) {
    spouseHabitationClause = " (Statutory Reservation on Spousal Habitation: Any preferential right of habitation in the family dwelling house pursuant to Section 82 of Goa Act 23 of 2016 remains subject to authoritative inventory determination and title verification during estate administration.)";
  }

  const sec3Text = `${matrimonialOwnershipRecital} In strict compliance with substituted Section 83 of the Goa Succession Act (as substituted by the Goa Succession, Special Notaries and Inventory Proceeding (Amendment) Act, 2023 — Goa Act 35 of 2023), I expressly recognize the statutory forced legitime (quota legítima) which reserves ${calc.legitimeDescription}. Affirming that the testamentary bequests herein are made strictly out of my lawful disposable quota (quota disponível) of ${disposablePctWord} percent (${disposablePctVal} percent).${spouseHabitationClause}`;

  const sec3Header = new HeaderBlock("SECTION III", "Declaration of Ownership, Legitime and Matrimonial Moiety", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 25,
    spacingAfter: 0.5
  });
  const sec3Body = new TextBlock(sec3Text, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 });
  blockTree.push(new CompoundBlock([sec3Header, sec3Body], { keepTogether: false, spacingAfter: 0 }));

  // SECTION IV: APPOINTMENT OF EXECUTOR & STATUTORY CHARGES
  const execName = willData.executor.name.trim();
  const execRel = willData.executor.relation ? ` (${willData.executor.relation.trim()})` : '';
  const execText = `I hereby nominate, constitute, and appoint ${execName}${execRel} as the sole Executor of this my Last Will and Testament, conferring full authority to represent my estate, manage assets, and assent to bequests. In accordance with Section 45 of Goa Act 23 of 2016, my estate answers for the charges on inheritance in statutory order: first, funeral and last-rites expenses according to my station in life; second, executorship and management burdens, including notarial, inventory, and judicial administration expenses; and third, enforceable debts of the deceased. Pursuant to Section 46 of the said Act, inheritance creditors hold absolute statutory priority over all legatees, and all enforceable liabilities shall be satisfied in full prior to the delivery or satisfaction of any bequest under this Will.`;

  const sec4Header = new HeaderBlock("SECTION IV", "Appointment of Executor and Statutory Charges on Inheritance", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });
  const sec4Body = new TextBlock(execText, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 });
  blockTree.push(new CompoundBlock([sec4Header, sec4Body], { keepTogether: false, spacingAfter: 0 }));

  // SCHEDULE I: IMMOVABLE PROPERTIES (BENS IMÓVEIS)
  const sched1Header = new HeaderBlock("SCHEDULE I", "Schedule of Immovable Properties (Bens Imóveis)", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });
  const immovableAssets = (willData.assets || []).filter(isImmovableAsset);

  if (immovableAssets.length === 0) {
    const emptyImmovable = new TextBlock("No immovable properties are specifically scheduled under this instrument. All real property of every description belonging to me at my demise shall pass pursuant to the Residuary Clause.", {
      fontSize: 8.5,
      lineHeight: 6.8,
      spacingAfter: 0
    });
    blockTree.push(new CompoundBlock([sched1Header, emptyImmovable], { keepTogether: false, spacingAfter: 0 }));
  } else {
    blockTree.push(sched1Header);
    immovableAssets.forEach((asset, idx) => {
      const idxWord = numberToWords(idx + 1);
      const typeStr = asset.type || asset.details?.propType || 'Immovable Property';
      const descStr = asset.desc || 'Real property description unrecorded';
      const valNum = Number(asset.value) || 0;
      const valWords = valNum > 0 ? `rupees ${numberToWords(valNum)}` : 'unspecified';
      const valText = valNum > 0 ? ` (Declared Valuation: ${valWords} / Rs.\u00A0${valNum})` : '';

      const ownership = resolveAssetOwnership(asset, calc, (willData.assets || []).indexOf(asset));

      let moietyText = '';
      if (ownership.testatorPct !== null && ownership.testatorPct > 0 && valNum > 0 && ownership.testatorValue !== null) {
        moietyText = ` [Server-calculated testator share (${ownership.testatorPct}%): rupees ${numberToWords(ownership.testatorValue)} (Rs.\u00A0${ownership.testatorValue})]`;
      } else if (ownership.isDispositionProhibited) {
        moietyText = ' [No testamentary disposition of this specific community asset is recognized by the authoritative calculation]';
      }

      const itemBlocks = [];
      itemBlocks.push(new TextBlock(`Property Item ${idxWord} [${typeStr}]: ${descStr}${valText}.${moietyText}`, {
        fontStyle: "bold",
        fontSize: 8.5,
        lineHeight: 6.8,
        spacingAfter: 0
      }));

      const titleAudit = verifyPropertyTitle(asset, { isGoa: true });
      const det = asset.details || {};
      const titleDoc = det.titleDocType || asset.titleDocType || det.titleVerificationRecord?.documentType || null;
      const regNo = det.registrationNumber || det.registrationNo || asset.registrationNumber || asset.registrationNo || null;
      const sro = det.subRegistrarOffice || det.sro || asset.subRegistrarOffice || asset.sro || null;
      const regDate = det.registrationDate || det.registrationYear || asset.registrationDate || null;
      const surveyNo = det.surveyNo || det.surveyNumber || det.chaltaNo || det.ptSheetNo || asset.surveyNo || null;

      const regNoText = regNo ? regNo : '[MANDATORY STATUTORY FIELD UNRESOLVED: Title deed registration reference required for execution]';
      const sroText = sro ? sro : '[MANDATORY STATUTORY FIELD UNRESOLVED: Sub-Registrar Office required for execution]';
      const regDateText = regDate ? (String(regDate).includes('-') ? formatDateToFormalWords(regDate) : `year ${regDate}`) : '[MANDATORY STATUTORY FIELD UNRESOLVED: Registration date required for execution]';
      const surveyNoText = surveyNo ? surveyNo : '[MANDATORY STATUTORY FIELD UNRESOLVED: Cadastral/Survey identifier required for land/flat identification]';

      const hasAllMandatoryParticulars = Boolean(regNo && sro && regDate && surveyNo && titleDoc);
      let verificationStatus;
      if (hasAllMandatoryParticulars && titleAudit.isValidTitle) {
        verificationStatus = 'DECLARED — NOT INDEPENDENTLY VERIFIED';
      } else {
        const blockerMsg = (titleAudit.blockers && titleAudit.blockers.length)
          ? titleAudit.blockers.join('; ')
          : 'Mandatory title particulars unresolved';
        verificationStatus = `[UNVERIFIED: Root deed unverified under Goa Act 23 of 2016 — ${blockerMsg}]`;
      }

      const titleParticulars = [
        `• Registered Title Document: ${titleDoc || '[MANDATORY FIELD UNRECORDED: Root deed category required]'}`,
        `• Title Deed / Registration Number: ${regNoText}`,
        `• Sub-Registrar Office (SRO): ${sroText}`,
        `• Date of Registration: ${regDateText}`,
        `• Cadastral / Survey / Chalta Identifier: ${surveyNoText}`,
        `• Root Title Verification: ${verificationStatus}`,
        ownership.classificationLine
      ];

      if (det.boundaries || asset.boundaries) {
        titleParticulars.push(`• Boundary Confrontations / Easements: ${det.boundaries || asset.boundaries}`);
      } else {
        titleParticulars.push('• Boundary Confrontations / Easements: [Optional descriptive detail not recorded in draft]');
      }

      const isApartment = typeStr.toLowerCase().includes('flat') || typeStr.toLowerCase().includes('apartment');
      if (isApartment) {
        titleParticulars.push('• Agricultural Land / Chalta Record: [Not applicable to residential apartment unit]');
      }

      const hasMissingMandatory = !regNo || !sro || !regDate || !surveyNo || !titleDoc;
      if (hasMissingMandatory || !titleAudit.isValidTitle || ownership.isUnresolved || ownership.isDispositionProhibited) {
        titleParticulars.push('• Statutory Execution Status: [CONTROLLED INCOMPLETE STATE: Missing mandatory title particulars or unverified ownership — draft is not execution-ready for Special Notary]');
      }

      titleParticulars.forEach(tp => {
        itemBlocks.push(new TextBlock(tp, { fontSize: 8.0, lineHeight: 6.4, spacingAfter: 0 }));
      });

      blockTree.push(new CompoundBlock(itemBlocks, { keepTogether: false, spacingAfter: 0.5 }));
    });
  }

  // SCHEDULE II: MOVABLE PROPERTIES (BENS MÓVEIS)
  const sched2Header = new HeaderBlock("SCHEDULE II", "Schedule of Movable Properties (Bens Móveis)", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });
  const movableAssets = (willData.assets || []).filter(a => !isImmovableAsset(a));

  if (movableAssets.length === 0) {
    const emptyMovable = new TextBlock("No movable properties are specifically scheduled under this instrument. All movable assets of every description shall pass pursuant to the Residuary Clause.", {
      fontSize: 8.5,
      lineHeight: 6.8,
      spacingAfter: 0
    });
    blockTree.push(new CompoundBlock([sched2Header, emptyMovable], { keepTogether: false, spacingAfter: 0 }));
  } else {
    blockTree.push(sched2Header);
    movableAssets.forEach((asset, idx) => {
      const idxWord = numberToWords(idx + 1);
      const typeStr = asset.type || 'Movable Property';
      const descStr = asset.desc || 'Movable asset description unrecorded';
      const valNum = Number(asset.value) || 0;
      const valWords = valNum > 0 ? `rupees ${numberToWords(valNum)}` : 'unspecified';
      const valText = valNum > 0 ? ` (Declared Valuation: ${valWords} / Rs.\u00A0${valNum})` : '';

      const ownership = resolveAssetOwnership(asset, calc, (willData.assets || []).indexOf(asset));

      let moietyText = '';
      if (ownership.testatorPct !== null && ownership.testatorPct > 0 && valNum > 0 && ownership.testatorValue !== null) {
        moietyText = ` [Server-calculated testator share (${ownership.testatorPct}%): rupees ${numberToWords(ownership.testatorValue)} (Rs.\u00A0${ownership.testatorValue})]`;
      } else if (ownership.isDispositionProhibited) {
        moietyText = ' [No testamentary disposition of this specific community asset is recognized by the authoritative calculation]';
      }

      const itemBlocks = [];
      itemBlocks.push(new TextBlock(`Item ${idxWord} [${typeStr}]: ${descStr}${valText}.${moietyText}`, {
        fontStyle: "bold",
        fontSize: 8.5,
        lineHeight: 6.8,
        spacingAfter: 0
      }));

      const det = asset.details || {};
      const institution = det.bankName || det.institution || det.fundHouse || det.depository || det.insurer || det.company || null;
      const rawAcc = det.accountNumber || det.accountNo || det.accNo || det.folioNo || det.policyNo || det.last4 || null;
      const maskedAcc = maskSensitiveIdentifier(rawAcc);
      const branch = det.branch || null;

      const lines = [];
      if (institution) lines.push(`• Financial Institution / Entity: ${institution}`);
      if (maskedAcc) lines.push(`• Account / Folio / Policy Reference: ${maskedAcc}`);
      if (branch) lines.push(`• Branch / Office: ${branch}`);
      if (det.weight) lines.push(`• Declared Weight / Purity: ${det.weight}`);
      if (det.vehicleNo || det.regNo) lines.push(`• Vehicle Registration Number: ${det.vehicleNo || det.regNo}`);
      lines.push(ownership.classificationLine);

      if (lines.length === 1) {
        lines.unshift('• Account / Holding Particulars: Recorded as described in primary title');
      }
      lines.forEach(l => itemBlocks.push(new TextBlock(l, { fontSize: 8.0, lineHeight: 6.4, spacingAfter: 0 })));

      blockTree.push(new CompoundBlock(itemBlocks, { keepTogether: false, spacingAfter: 0.5 }));
    });
  }

  // SCHEDULE III: CHARGES ON INHERITANCE & DEBTS
  const sched3Header = new HeaderBlock("SCHEDULE III", "Schedule of Charges on Inheritance and Enforceable Debts", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });
  const sched3Intro = new TextBlock("Pursuant to Section 45 of Goa Act 23 of 2016, my estate answers for the charges on inheritance in strict statutory priority: first, funeral and last-rites expenses according to my station in life; second, executorship and administration burdens, including notarial, inventory, and judicial administration expenses; and third, enforceable debts of the deceased. In accordance with Section 46, inheritance creditors hold absolute statutory priority over all legatees, and all enforceable liabilities shall be fully discharged before any bequest is satisfied.", {
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  });

  const sched3Blocks = [sched3Header, sched3Intro];
  const debts = willData.debts || [];

  if (debts.length > 0 && willData.hasNoEnforceableDebtsDeclared === true) {
    throw new Error("ERR_INCONSISTENT_DEBT_DECLARATION: Cannot affirmatively declare zero debts when enforceable debt records are present in draft.");
  }

  if (debts.length > 0) {
    sched3Blocks.push(new TextBlock("Itemized Enforceable Debts and Liabilities:", {
      fontStyle: "bold",
      fontSize: 8.5,
      lineHeight: 6.8,
      spacingAfter: 0
    }));
    let totalDebtVal = 0;
    debts.forEach((debt, idx) => {
      if (!debt || typeof debt !== 'object') {
        throw new Error(`ERR_INVALID_DEBT_RECORD: Debt record ${idx + 1} must be a valid object.`);
      }
      const dDesc = debt.description || debt.creditorName || debt.nature;
      if (!dDesc || typeof dDesc !== 'string' || !dDesc.trim()) {
        throw new Error(`ERR_INVALID_DEBT_RECORD: Debt record ${idx + 1} lacks a valid description or creditor identifier.`);
      }
      const dAmt = Number(debt.amount);
      if (!Number.isFinite(dAmt) || dAmt <= 0) {
        throw new Error(`ERR_INVALID_DEBT_RECORD: Debt record ${idx + 1} (${dDesc}) must have a positive numeric liability amount.`);
      }

      totalDebtVal += dAmt;
      const dIdx = numberToWords(idx + 1);
      const dWords = `rupees ${numberToWords(dAmt)}`;
      sched3Blocks.push(new TextBlock(`• Debt ${dIdx}: ${dDesc.trim()} — Outstanding Liability: ${dWords} (Rs.\u00A0${dAmt}).`, {
        fontSize: 8.0,
        lineHeight: 6.4,
        spacingAfter: 0
      }));
    });

    if (calc.totalDebts !== undefined && calc.totalDebts !== null) {
      if (Number(calc.totalDebts) !== totalDebtVal) {
        throw new Error(`ERR_DEBT_SNAPSHOT_MISMATCH: Declared debts sum (₹${totalDebtVal}) does not match authoritative calculation totalDebts (₹${calc.totalDebts}). Potential draft snapshot tampering detected.`);
      }
    }

    const totalDebtWords = numberToWords(totalDebtVal);
    sched3Blocks.push(new TextBlock(`Total Declared Enforceable Liabilities: rupees ${totalDebtWords} (Rs.\u00A0${totalDebtVal}). All such debts shall be satisfied in full prior to any legatee distribution.`, {
      fontStyle: "bold",
      fontSize: 8.5,
      lineHeight: 6.8,
      spacingAfter: 0
    }));
  } else if (willData.hasNoEnforceableDebtsDeclared === true) {
    sched3Blocks.push(new TextBlock("AFFIRMATIVE STATUTORY ZERO-DEBT DECLARATION (Sections 45 & 89): The Testator formally and affirmatively declares that there are no outstanding enforceable debts, liabilities, or encumbrances answering for charges on the inheritance at the time of execution of this Will.", {
      fontStyle: "bold",
      fontSize: 8.5,
      lineHeight: 6.8,
      spacingAfter: 0
    }));
  } else {
    sched3Blocks.push(new TextBlock("[STATUTORY SCHEDULE INCOMPLETE: Enforceable debt declaration is unrecorded in draft. Under Sections 45 & 89 of Goa Act 23 of 2016, an affirmative debt declaration (either itemized debts or affirmative zero-debt declaration) is mandatory before execution-ready issuance.]", {
      fontSize: 8.0,
      lineHeight: 6.4,
      spacingAfter: 0
    }));
  }
  blockTree.push(new CompoundBlock(sched3Blocks, { keepTogether: false, spacingAfter: 0.5 }));

  // SCHEDULE IV: LIFETIME DISPOSITIONS & COLLATIONS (SECTIONS 89 & 97)
  const sched4Header = new HeaderBlock("SCHEDULE IV", "Schedule of Lifetime Dispositions and Collations (Sections 89 & 97)", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });
  const sched4Blocks = [sched4Header];

  sched4Blocks.push(new TextBlock("Part A: Lifetime Gifts and Donations Inter Vivos (Section 89(2)):", {
    fontStyle: "bold",
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  }));
  const gifts = willData.lifetimeGifts || [];

  if (willData.hasNoLifetimeGiftsDeclared === true && gifts.length > 0) {
    throw new Error("ERR_INCONSISTENT_LIFETIME_GIFT_DECLARATION: Cannot declare no lifetime gifts when gift records are present in draft.");
  }

  if (gifts.length > 0) {
    gifts.forEach((g, idx) => {
      const gIdx = numberToWords(idx + 1);
      const gDesc = g.desc || g.description || `Lifetime gift ${idx + 1}`;
      const gVal = Number(g.value || g.amount);
      if (!Number.isFinite(gVal) || gVal <= 0) {
        throw new Error(`ERR_INVALID_LIFETIME_GIFT_RECORD: Lifetime gift ${idx + 1} lacks a valid positive valuation.`);
      }
      const gValWords = `rupees ${numberToWords(gVal)}`;
      const recipient = g.recipientName || g.recipientRelation || g.recipient || 'Named Recipient';
      const gDate = g.date || g.giftDate ? ` on date ${g.date || g.giftDate}` : '';
      sched4Blocks.push(new TextBlock(`• Gift ${gIdx}: ${gDesc} in favour of ${recipient} — Declared Valuation: ${gValWords} (Rs.\u00A0${gVal})${gDate}.`, {
        fontSize: 8.0,
        lineHeight: 6.4,
        spacingAfter: 0
      }));
    });
  } else if (willData.hasNoLifetimeGiftsDeclared === true) {
    sched4Blocks.push(new TextBlock("AFFIRMATIVE DECLARATION: Pursuant to Section 89(2) of Goa Act 23 of 2016, the Testator affirmatively declares having made no lifetime gifts or donations inter vivos subject to fictitious collation under the estate computation base.", {
      fontSize: 8.0,
      lineHeight: 6.4,
      spacingAfter: 0
    }));
  } else {
    sched4Blocks.push(new TextBlock("No lifetime gifts or donations inter vivos recorded under this instrument.", {
      fontSize: 8.0,
      lineHeight: 6.4,
      spacingAfter: 0
    }));
  }

  sched4Blocks.push(new TextBlock("Part B: Descendant Collation Advancements (Section 97):", {
    fontStyle: "bold",
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  }));
  const collations = willData.collations || [];

  if (willData.hasNoCollationsDeclared === true && collations.length > 0) {
    throw new Error("ERR_INCONSISTENT_COLLATION_DECLARATION: Cannot declare no collations when collation records exist.");
  }
  if (willData.hasNoCollationsDeclared === false && collations.length === 0) {
    throw new Error("ERR_MISSING_COLLATION_RECORDS: You declared having descendant collation advancements, but no collation records were provided.");
  }

  const validCollationCategories = new Set([
    'HIGHER_STUDIES',
    'SETTLEMENT_IN_LIFE',
    'PAYMENT_OF_DEBTS',
    'ORDINARY_MAINTENANCE_EDUCATION',
    'EXPENSE_FOR_PARENT',
    'REMUNERATORY',
    'PARENTAL_EMBEZZLEMENT_COMPENSATION',
    'OTHER'
  ]);

  if (collations.length > 0) {
    collations.forEach((c, idx) => {
      const cIdx = numberToWords(idx + 1);
      const cAmt = Number(c.amount);
      if (!Number.isFinite(cAmt) || cAmt <= 0) {
        throw new Error(`ERR_INVALID_COLLATION_RECORD: Collation record ${c.collationId || idx + 1} lacks a valid positive numeric amount.`);
      }
      if (!c.expenseCategory || !validCollationCategories.has(c.expenseCategory)) {
        throw new Error(`ERR_AMBIGUOUS_COLLATION_CATEGORY: Collation record "${c.collationId || idx + 1}" contains unknown or ambiguous expenseCategory "${c.expenseCategory}". Valid statutory category is required.`);
      }

      const cAmtWords = `rupees ${numberToWords(cAmt)}`;
      const benRecord = (willData.beneficiaries || []).find(b => String(b.id) === String(c.beneficiaryId)) ||
                        (willData.familyStructure?.children || []).find(ch => String(ch.id) === String(c.beneficiaryId));
      const benName = benRecord ? `${benRecord.name} (${benRecord.relation || benRecord.relationship || 'Descendant'})` : `Beneficiary ID: ${c.beneficiaryId}`;
      const cDesc = c.description ? ` (${c.description})` : '';
      const dateText = c.incurredDate ? ` incurred on ${c.incurredDate}` : '';

      let dispStatus = "subject to mandatory collation under Section 97";
      if (c.dispensationDeclared === true) {
        const refText = c.dispensationEvidenceReference ? ` [Deed Ref: ${c.dispensationEvidenceReference}]` : '';
        dispStatus = `with express statutory dispensation under Section 97(3)${refText}`;
      }

      const evRefText = c.evidenceReference ? ` [Evidence: ${c.evidenceReference}]` : '';

      sched4Blocks.push(new TextBlock(`• Collation ${cIdx} [Category: ${c.expenseCategory}]: Advancement of ${cAmtWords} (Rs.\u00A0${cAmt}) to descendant ${benName}${cDesc}${dateText}${evRefText}, ${dispStatus}.`, {
        fontSize: 8.0,
        lineHeight: 6.4,
        spacingAfter: 0
      }));
    });
  } else if (willData.hasNoCollationsDeclared === true) {
    sched4Blocks.push(new TextBlock("AFFIRMATIVE DECLARATION: Pursuant to Section 97 of Goa Act 23 of 2016, the Testator affirmatively declares that no descendant expense advancements subject to statutory collation were made.", {
      fontSize: 8.0,
      lineHeight: 6.4,
      spacingAfter: 0
    }));
  } else if (willData.hasNoCollationsDeclared === null || willData.hasNoCollationsDeclared === undefined) {
    sched4Blocks.push(new TextBlock("[STATUTORY ADVISORY: Collation declaration is unrecorded in draft. Mandatory verification required prior to notarial execution.]", {
      fontSize: 8.0,
      lineHeight: 6.4,
      spacingAfter: 0
    }));
  } else {
    sched4Blocks.push(new TextBlock("No descendant collation advancements recorded under this instrument.", {
      fontSize: 8.0,
      lineHeight: 6.4,
      spacingAfter: 0
    }));
  }
  blockTree.push(new CompoundBlock(sched4Blocks, { keepTogether: false, spacingAfter: 0.5 }));

  // SCHEDULE V: FORCED HEIRS & LEGITIME ALLOCATION (QUOTA LEGÍTIMA)
  const sched5Header = new HeaderBlock("SCHEDULE V", "Schedule of Forced Heirs and Legitime Allocation (Quota Legítima)", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });
  const compBaseVal = Number(calc.section89ComputationBase) || 0;
  const legitimeTotalVal = Number(calc.statutoryLegitimeValue) || 0;
  const compBaseWords = numberToWords(compBaseVal);
  const legitimeTotalWords = numberToWords(legitimeTotalVal);

  const sched5Blocks = [sched5Header];
  sched5Blocks.push(new TextBlock(`Section 89 Estate Net Computation Base: rupees ${compBaseWords} (Rs.\u00A0${compBaseVal}).`, {
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  }));
  sched5Blocks.push(new TextBlock(`Statutory Legitime Reservation (Substituted Section 83): ${calc.legitimeDescription}. Total Compulsory Legitime Value: rupees ${legitimeTotalWords} (Rs.\u00A0${legitimeTotalVal}).`, {
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  }));

  const dist = calc.legitimeDistribution;
  if (dist && Array.isArray(dist.branches) && dist.branches.length > 0) {
    sched5Blocks.push(new TextBlock("Itemized Legitime Partition Among Compulsory Heirs:", {
      fontStyle: "bold",
      fontSize: 8.5,
      lineHeight: 6.8,
      spacingAfter: 0
    }));
    dist.branches.forEach((branch, bIdx) => {
      const bName = branch.branchName || `Branch ${bIdx + 1}`;
      const bShare = Number(branch.branchShare) || 0;
      sched5Blocks.push(new TextBlock(`[Branch ${numberToWords(bIdx + 1)}: ${bName} — Collective Branch Share: rupees ${numberToWords(Math.round(bShare))} (Rs.\u00A0${bShare})]:`, {
        fontStyle: "bold",
        fontSize: 8.0,
        lineHeight: 6.4,
        spacingAfter: 0
      }));

      const members = branch.members || [];
      if (members.length > 0) {
        members.forEach(member => {
          const mName = member.name || 'Compulsory Heir';
          const mRel = member.relationship || member.relationshipCode || 'Forced Heir';
          const mShare = Number(member.netShareAfterCollation ?? member.share ?? 0);
          const mShareWords = numberToWords(Math.round(mShare));
          sched5Blocks.push(new TextBlock(`• ${mName} (${mRel}): Net Statutory Legitime Share of rupees ${mShareWords} (Rs.\u00A0${mShare}).`, {
            fontSize: 8.0,
            lineHeight: 6.4,
            spacingAfter: 0
          }));
        });
      }
    });
  } else {
    sched5Blocks.push(new TextBlock(`Compulsory Legitime Entitlement: Reserved rateably for all lawful compulsory heirs pursuant to ${calc.legitimeDescription} to the total extent of rupees ${legitimeTotalWords} (Rs.\u00A0${legitimeTotalVal}).`, {
      fontSize: 8.0,
      lineHeight: 6.4,
      spacingAfter: 0
    }));
  }
  blockTree.push(new CompoundBlock(sched5Blocks, { keepTogether: false, spacingAfter: 0.5 }));

  // SCHEDULE VI: TESTAMENTARY BEQUESTS & DISPOSABLE QUOTA (QUOTA DISPONÍVEL)
  const sched6Header = new HeaderBlock("SCHEDULE VI", "Schedule of Testamentary Bequests and Disposable Quota (Quota Disponível)", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });
  const dispQuotaVal = Number(calc.statutoryDisposableQuota) || 0;
  const dispQuotaWords = numberToWords(dispQuotaVal);

  const sched6Blocks = [sched6Header];
  sched6Blocks.push(new TextBlock(`Testator's Lawful Disposable Quota (Quota Disponível): rupees ${dispQuotaWords} (Rs.\u00A0${dispQuotaVal}). All bequests set forth below are made strictly out of this disposable quota without encroaching upon the compulsory legitime.`, {
    fontSize: 8.5,
    lineHeight: 6.8,
    spacingAfter: 0
  }));

  const beneficiaries = willData.beneficiaries || [];
  const allAssets = willData.assets || [];

  allAssets.forEach((asset, aIdx) => {
    const allocs = asset.allocations || [];
    allocs.forEach(al => {
      const ben = beneficiaries.find(b => String(b.id) === String(al.beneficiaryId));
      if (!ben || !ben.name || !ben.name.trim()) {
        throw new Error(`ERR_UNMAPPED_BENEFICIARY_ALLOCATION: Asset allocation for asset "${asset.desc || `Asset ${aIdx + 1}`}" references unmapped or missing beneficiaryId "${al.beneficiaryId}". Anonymous or unmapped testamentary bequests are strictly void under Section 67 of Goa Act 23 of 2016.`);
      }
    });
  });

  if (allAssets.length === 0) {
    sched6Blocks.push(new TextBlock("No specific asset bequests are scheduled. The entire disposable quota shall devolve pursuant to the Residuary Clause.", {
      fontSize: 8.5,
      lineHeight: 6.8,
      spacingAfter: 0
    }));
  } else {
    allAssets.forEach((asset, idx) => {
      const idxWord = numberToWords(idx + 1);
      const typeStr = asset.type || 'Asset';
      const descStr = asset.desc || 'Documented asset';
      const valNum = Number(asset.value) || 0;
      const valStr = valNum > 0 ? ` (Declared Valuation: rupees ${numberToWords(valNum)} / Rs.\u00A0${valNum})` : '';

      sched6Blocks.push(new TextBlock(`Bequest Item ${idxWord} [${typeStr}]: ${descStr}${valStr}.`, {
        fontStyle: "bold",
        fontSize: 8.5,
        lineHeight: 6.8,
        spacingAfter: 0
      }));

      const allocs = asset.allocations || [];
      if (allocs.length === 0) {
        sched6Blocks.push(new TextBlock("• Bequeathed to designated legal heirs in equal shares.", {
          fontSize: 8.0,
          lineHeight: 6.4,
          spacingAfter: 0
        }));
      } else {
        allocs.forEach(al => {
          const ben = beneficiaries.find(b => String(b.id) === String(al.beneficiaryId));
          const bName = `${ben.name} (${ben.relation || ben.relationship || 'Beneficiary'})`;
          const pctVal = Number(al.percentage) || 0;
          const pctWord = numberToWords(pctVal);
          sched6Blocks.push(new TextBlock(`• Share of ${pctWord} percent (${pctVal} percent) bequeathed to ${bName}.`, {
            fontSize: 8.0,
            lineHeight: 6.4,
            spacingAfter: 0
          }));
        });
      }
    });
  }
  blockTree.push(new CompoundBlock(sched6Blocks, { keepTogether: false, spacingAfter: 0.5 }));

  // SECTION V: ASSET-SPECIFIC NOMINATION DIRECTIVES
  const nomLife = generateNominationClause('insurance');
  const nomBank = generateNominationClause('bank');
  const nomDemat = generateNominationClause('demat');
  const nomPPF = generateNominationClause('ppf');

  const sec5Header = new HeaderBlock("SECTION V", "Asset-Specific Nomination and Judicial Precedents", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 20,
    spacingAfter: 0.5
  });
  const sec5Blocks = [
    sec5Header,
    new TextBlock(`(a) ${nomLife.legalText}`, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 }),
    new TextBlock(`(b) ${nomBank.legalText}`, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 }),
    new TextBlock(`(c) ${nomDemat.legalText}`, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 }),
    new TextBlock(`(d) ${nomPPF.legalText}`, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 })
  ];
  blockTree.push(new CompoundBlock(sec5Blocks, { keepTogether: false, spacingAfter: 0 }));

  // SECTION VI: RESIDUARY ESTATE & SIMULTANEOUS DEATH
  const bens = willData.beneficiaries || [];
  const benNamesStr = bens.map(b => b.name).join(', ') || 'my named primary beneficiaries';
  const sec6Text = `Any other property, asset, claim, or investment belonging to me at my demise not specifically detailed herein (comprising my entire residuary estate) shall devolve rateably among my surviving primary beneficiaries (${benNamesStr}) in equal shares. In the event of simultaneous demise in a common calamity where the order of death cannot be established, simultaneous death is presumed pursuant to Section 7 of the Goa Succession Act, 2012, with no inter-se transmission of property between such deceased persons.`;

  const sec6Header = new HeaderBlock("SECTION VI", "Residuary Estate and Simultaneous Death Presumption", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 20,
    spacingAfter: 0.5
  });
  const sec6Body = new TextBlock(sec6Text, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 });
  blockTree.push(new CompoundBlock([sec6Header, sec6Body], { keepTogether: false, spacingAfter: 0 }));

  // SECTION VII: MINOR TESTAMENTARY TRUST
  const trustText = "Where any beneficiary's entitlement vests while below eighteen years of age, their share shall be held in trust by the designated Testamentary Trustee under the Indian Trusts Act, 1882, with investment powers strictly restricted pursuant to Section 20 of said Act to securities authorised by this testamentary instrument or specified by the Central Government by official notification, prioritizing capital preservation, with mandatory annual accounts rendered.";

  const sec7Header = new HeaderBlock("SECTION VII", "Testamentary Trust for Minor Beneficiaries", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 20,
    spacingAfter: 0.5
  });
  const sec7Body = new TextBlock(trustText, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 });
  blockTree.push(new CompoundBlock([sec7Header, sec7Body], { keepTogether: false, spacingAfter: 0 }));

  // ATTESTATION BY TWO WITNESSES (Safeguard 2)
  const attestHeader = new HeaderBlock("ATTESTATION", "Attestation by Two Witnesses", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 20,
    spacingAfter: 0.5
  });
  const attestText = "Signed, published, and declared by the Testator as the Testator's Last Will and Testament, in our continuous presence, who at the Testator's request, in the Testator's presence, and in the presence of each other, all being present at the same time, have subscribed our names as attesting witnesses. We confirm that we are witnesses possessing legal capacity and are neither beneficiaries nor spouses of beneficiaries under this instrument.";
  const attestBlocks = [attestHeader, new TextBlock(attestText, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 0 })];

  if (isExecutionPrep) {
    const w1 = witnesses[0] || {};
    const w2 = witnesses[1] || {};
    const w1Lines = [
      `WITNESS 1:`,
      `Full Name: ${w1.name || '____________________________'}`,
      `Address: ${w1.address || '______________________________'}`,
      `ID / Proof: ${w1.idProof || '___________________________'}`,
      `Signature: ____________________________`
    ].join('\n');
    const w2Lines = [
      `WITNESS 2:`,
      `Full Name: ${w2.name || '____________________________'}`,
      `Address: ${w2.address || '______________________________'}`,
      `ID / Proof: ${w2.idProof || '___________________________'}`,
      `Signature: ____________________________`
    ].join('\n');

    attestBlocks.push(new TextBlock(`${w1Lines}\n\n${w2Lines}`, { fontSize: 7.5, lineHeight: 5.5, spacingAfter: 0 }));
    attestBlocks.push(new TextBlock("(Execution Preparation: Supplied witness particulars for identification before Special Notary; physical signatures must be subscribed in the presence of the Special Notary)", {
      fontSize: 6.8,
      color: [100, 116, 139],
      spacingAfter: 0
    }));
  } else {
    const blankWitnessBlock = [
      "WITNESS 1: ____________________________      WITNESS 2: ____________________________",
      "Full Name: ____________________________      Full Name: ____________________________",
      "Address: ______________________________      Address: ______________________________",
      "ID / Proof: ___________________________      ID / Proof: ___________________________",
      "Signature: ____________________________      Signature: ____________________________"
    ].join('\n');
    attestBlocks.push(new TextBlock(blankWitnessBlock, { fontSize: 7.5, lineHeight: 5.5, spacingAfter: 0 }));
    attestBlocks.push(new TextBlock("(Draft Review Mode: Blank witness areas for physical execution before the Special Notary)", {
      fontSize: 6.8,
      color: [100, 116, 139],
      spacingAfter: 0
    }));
  }
  blockTree.push(new CompoundBlock(attestBlocks, { keepTogether: false, spacingAfter: 0 }));

  // CONTINUOUS SPECIAL NOTARY RECORD (Section 333(3), (4), (5), (6), (8))
  const notaryHeader = new HeaderBlock("SPECIAL NOTARY ENDORSEMENT", "Record of Presentation, Reading & Registration (Section 333(3)–(8)) [Statutory Template for Execution by Special Notary]", {
    fontSize: 9.0,
    lineHeight: 6.5,
    minNextHeight: 22,
    spacingAfter: 0.5
  });

  const notaryTemplateHeader = "OFFICIAL RECORD OF PRESENTATION PURSUANT TO SECTION 333(3) OF GOA ACT 23 OF 2016:\n" +
    "On this _______ day of ________________ 20___, before me, ____________________________________, Special Notary for the District of ________________, State of Goa, personally appeared:\n" +
    "(1) The Testator: _____________________________________________________________________\n" +
    "(2) Attesting Witness 1: _______________________________________________________________\n" +
    "(3) Attesting Witness 2: _______________________________________________________________\n" +
    "and presented this instrument, declaring it to be the Testator's Printed Open Will.";

  const notaryReadingTemplate = "RECORD OF READING ALOUD PURSUANT TO SECTION 333(4) OF THE ACT:\n" +
    "I, the Special Notary, hereby certify that upon presentation, I have read this Last Will and Testament aloud in its entirety to the Testator in the simultaneous presence and continuous hearing of the said two witnesses, and the Testator thereupon confirmed and ratified the dispositions herein contained in the presence of all.";

  const langNote = "Section 333(8) Language Verification: Verified that this Open Will is drawn in a permitted official language. (If tendered in an unauthorized language, Section 333(8) statutorily mandates rejection and execution via Public Will).";
  const adminNote = "Notarial Administrative Note: Pursuant to Section 333(7), original printed open wills are periodically bound into books of not more than two hundred sheets by the District Special Notary, with certified photostat copies retained.";

  const notaryBlocks = [
    notaryHeader,
    new TextBlock(notaryTemplateHeader, { fontSize: 7.8, lineHeight: 6.2, spacingAfter: 0 }),
    new TextBlock(notaryReadingTemplate, { fontSize: 7.8, lineHeight: 6.2, spacingAfter: 0 }),
    new TextBlock(langNote, { fontSize: 7.5, lineHeight: 6.0, spacingAfter: 0 }),
    new TextBlock(adminNote, { fontSize: 7.5, lineHeight: 6.0, spacingAfter: 0 })
  ];
  blockTree.push(new CompoundBlock(notaryBlocks, { keepTogether: false, spacingAfter: 0 }));

  // Passport Photograph Box (35mm x 45mm) and Notary Certification
  // Facade Boundary Rule: Callback uses ONLY guardedDoc, NEVER raw outer doc
  let photoBoxBounds = null;
  const photoBlock = new CustomRenderBlock((guardedDoc, x, y, width, context) => {
    const photoW = 35;
    const photoH = 45;
    const photoX = x + width - photoW;
    const photoY = y;
    photoBoxBounds = {
      pageNumber: context?.pageNumber || null,
      x: photoX,
      y: photoY,
      width: photoW,
      height: photoH
    };

    guardedDoc.setDrawColor(148, 163, 184);
    guardedDoc.rect(photoX, photoY, photoW, photoH);
    guardedDoc.setFontSize(6.5);
    guardedDoc.setTextColor(100, 116, 139);
    guardedDoc.text("Passport Photograph", photoX + (photoW / 2), photoY + 12, { align: "center" });
    guardedDoc.text("of Testator", photoX + (photoW / 2), photoY + 16, { align: "center" });
    guardedDoc.text("(Special Notary cross-", photoX + (photoW / 2), photoY + 28, { align: "center" });
    guardedDoc.text("signature & seal", photoX + (photoW / 2), photoY + 32, { align: "center" });
    guardedDoc.text("Sec 333(5))", photoX + (photoW / 2), photoY + 36, { align: "center" });

    guardedDoc.setFont("helvetica", "normal");
    guardedDoc.setFontSize(7.0);
    guardedDoc.setTextColor(15, 23, 42);
    const notaryDetails = [
      "Book of Open Wills Entry: Volume: ____________ Page: ____________ Entry: ____________",
      "Special Notary Registration Number: ________________________ Date: ________________",
      "Special Notary Office Jurisdiction: Margao / Panaji / Mapusa, State of Goa.",
      "Total Certified Sheets: ________________ (without unauthenticated interlineations).",
      "Official Seal & Signature of Special Notary: ____________________________________"
    ];
    let notaryY = y + 6;
    const notaryTextWidth = width - photoW - 8;
    notaryDetails.forEach(detail => {
      // Capability Facade: Use guardedDoc.splitTextToSize
      const detailLines = guardedDoc.splitTextToSize(detail, notaryTextWidth);
      detailLines.forEach(detailLine => {
        guardedDoc.text(detailLine, x, notaryY);
        notaryY += 4;
      });
    });

    if (context && typeof context.recordLine === 'function') {
      context.recordLine(photoY + photoH);
    }
  }, 50, {
    type: 'NotaryPhotoBoxBlock',
    enforceBounds: true,
    spacingAfter: 0
  });
  blockTree.push(photoBlock);

  // ── TWO-PASS DYNAMIC RENDERING EXECUTION ────────────────────
  const config = {
    pageWidth: 210,
    pageHeight: 297,
    margins: { left: 50, right: 10, top: 30, bottom: 30 },
    contentTop: GOA_PDF_LAYOUT_CONSTANTS.contentTop,
    contentBottom: GOA_PDF_LAYOUT_CONSTANTS.contentBottom,
    callbacks: {
      afterPageRender: (cbDoc, pageNumber, totalPages, metrics) => {
        // Watermark Header
        cbDoc.setFont("helvetica", "bold");
        cbDoc.setFontSize(7.0);
        cbDoc.setTextColor(148, 163, 184);
        cbDoc.text("DRAFT FOR SPECIAL NOTARY EXECUTION (UNEXECUTED) — SECTION 333, GOA ACT 23 OF 2016", 105, GOA_PDF_LAYOUT_CONSTANTS.watermarkBaselineY, { align: "center" });

        // Section 333(2) Top Signatures (Positioned IMMEDIATELY ABOVE first line of text)
        const topSigY = computeGoaTopSigY(metrics.firstLineY);
        cbDoc.setFont("helvetica", "normal");
        cbDoc.setFontSize(6.2);
        cbDoc.setTextColor(71, 85, 105);
        cbDoc.text("[Testator Sig]: ____________________", 50, topSigY);
        cbDoc.text("[Witness 1]: ____________________", 100, topSigY);
        cbDoc.text("[Witness 2]: ____________________", 150, topSigY);

        // Section 333(2) Bottom Signatures (Positioned IMMEDIATELY BELOW last line of text)
        const lastLine = metrics.lastLineY || 253;
        const bottomSigY = Math.min(285, lastLine + 5.0);
        cbDoc.text("[Testator Sig]: ____________________", 50, bottomSigY);
        cbDoc.text("[Witness 1]: ____________________", 100, bottomSigY);
        cbDoc.text("[Witness 2]: ____________________", 150, bottomSigY);

        // Running Page Number Footer
        cbDoc.setFontSize(6.5);
        cbDoc.setTextColor(148, 163, 184);
        cbDoc.text(`Page ${pageNumber} of ${totalPages} — Open Will (Section 333, State of Goa)`, 105, 291, { align: "center" });
      }
    }
  };

  sanitizeBlockTreeForWinAnsi(blockTree);
  const renderResult = await withWinAnsiTextSinkGuard(doc, () => renderDocument(doc, config, blockTree));
  doc._smartwillLayoutResult = {
    ...renderResult,
    photoBoxBounds
  };

  // Safeguard 3: Strict jsPDF return contract
  return doc;
}
