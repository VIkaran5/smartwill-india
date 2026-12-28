/**
 * SmartWill India — Legal Engine 2.1
 * Dedicated Dynamic English / Rest-of-India Will PDF Generator
 * (Governed by Indian Succession Act, 1925 & Personal Law Frameworks)
 *
 * Implements authoritative dynamic two-pass layout for English Wills:
 * 1. Physical Layout: ISO A4 (210 x 297mm), Left 16mm, Right 16mm, Top 16mm, Bottom 17mm margins.
 * 2. Two-Pass Layout Engine: Measured pagination via Stage 4.2A pdfLayoutEngine.js.
 * 3. 100% Orphan Heading Suppression: HeaderBlock lookahead with minNextHeight constraint.
 * 4. Atomic Execution Block: Testator signature, LTI box, attestation clause, and dual witness
 *    boxes held together in a non-splittable CompoundBlock (moved to next page if space is insufficient).
 * 5. Statutory drafting: neutral personal-law wording unless a validated legal-regime
 *    determination is supplied by the trusted server-side legal evaluation contract.
 * 6. Strict Fail-Closed Jurisdiction Gate: Goa residents (Goa Act 23 of 2016) and undetermined
 *    jurisdictions are rejected unconditionally (fail closed).
 * 7. Zero Synthetic Fallbacks: No dummy parentage/address placeholders fabricated.
 * 8. Running Headers & Footers: Accurate "Page X of Y", initials, and unexecuted draft watermark.
 */

import { computeAssetDesc } from '../render/assets.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import {
  buildDraftPdfRoiRecitalParagraph,
  validateRoiSelfDeclaration
} from '../legal/roiSelfDeclaration.js';
import {
  renderDocument,
  TextBlock,
  HeaderBlock,
  CompoundBlock,
  CustomRenderBlock
} from './pdfLayoutEngine.js';
import { assertWinAnsiDynamicText } from '../legal/winAnsiValidator.js';
import {
  sanitizeBlockTreeForWinAnsi,
  withWinAnsiTextSinkGuard
} from './pdfWinAnsiGuard.js';

/**
 * Converts ISO date string (YYYY-MM-DD) to standard Indian DD/MM/YYYY format.
 */
export function formatIndianDob(dobStr) {
  if (dobStr === null || dobStr === undefined || String(dobStr).trim() === '') {
    return '[DATE OF BIRTH TO BE COMPLETED]';
  }

  const value = String(dobStr).trim();
  let year, month, day;
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const indian = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (iso) {
    [, year, month, day] = iso;
  } else if (indian) {
    [, day, month, year] = indian;
  } else {
    return '[INVALID DATE OF BIRTH - CORRECT BEFORE EXECUTION]';
  }

  const y = Number(year), m = Number(month), d = Number(day);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  const isRealDate = parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d;
  if (!isRealDate || y < 1000) {
    return '[INVALID DATE OF BIRTH - CORRECT BEFORE EXECUTION]';
  }
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${String(y).padStart(4, '0')}`;
}

/**
 * Deduplicates and formats address fields into a clean string.
 */
export function formatCleanAddress(p) {
  if (!p) return '[RESIDENTIAL ADDRESS TO BE COMPLETED]';
  const rawParts = [
    p.addressLine1,
    p.addressLine2,
    p.addressCity,
    p.addressState,
    p.addressPincode ? `PIN: ${p.addressPincode}` : (p.pincode ? `PIN: ${p.pincode}` : '')
  ].filter(Boolean);
  const fullStr = rawParts.join(', ');

  const tokens = fullStr.split(/,\s*/);
  const uniqueTokens = [];
  tokens.forEach(tok => {
    const trimmed = tok.trim();
    if (trimmed && !uniqueTokens.some(t => t.toLowerCase() === trimmed.toLowerCase())) {
      uniqueTokens.push(trimmed);
    }
  });
  return uniqueTokens.join(', ') || '[RESIDENTIAL ADDRESS TO BE COMPLETED]';
}

/**
 * Retrieves human-readable asset description from asset object.
 */
export function getAssetDisplay(a, fallbackType = 'Asset') {
  if (!a) return fallbackType;
  return (a.desc && a.desc.trim()) || computeAssetDesc(a.type || fallbackType, a.details) || a.type || fallbackType;
}

/**
 * Formats a single beneficiary allocation line with optional ID particulars.
 */
export function formatBeneficiaryShare(al, beneficiaries = []) {
  const b = beneficiaries.find(x => x && String(x.id) === String(al.beneficiaryId));
  let bStr = 'Beneficiary';
  if (b) {
    const namePart = (b.name || '').trim() || (b.relation || 'Beneficiary');
    const relPart = (b.name && b.relation) ? ` (${b.relation})` : '';
    const idPart = (b.idType && b.idDigits) ? ` [${b.idType}: XXXX-${b.idDigits}]` : '';
    bStr = `${namePart}${relPart}${idPart}`;
  }
  return `• ${al.percentage}% absolute share bequeathed to ${bStr}`;
}

/**
 * Formats a beneficiary display label preserving identity, relation, and masked ID.
 */
function formatBeneficiaryLabel(ben) {
  if (!ben || typeof ben !== 'object') return 'Beneficiary';
  const namePart = String(ben.name || '').trim() || String(ben.relation || 'Beneficiary').trim();
  const relPart = (ben.name && ben.relation) ? ` (${String(ben.relation).trim()})` : '';
  const idPart = (ben.idType && ben.idDigits) ? ` [${ben.idType}: XXXX-${ben.idDigits}]` : '';
  return `${namePart}${relPart}${idPart}`;
}

/**
 * Validates an allocation row array against declared beneficiaries and returns
 * deterministically ordered normalized items only when distinct positive shares sum to 100% (±0.01).
 */
function validateAllocationRows(rows, beneficiaries) {
  const namedBens = Array.isArray(beneficiaries)
    ? beneficiaries.filter(b => b && b.name && String(b.name).trim())
    : [];
  if (namedBens.length === 0 || !Array.isArray(rows) || rows.length === 0) return null;

  const benById = new Map();
  const benOrderById = new Map();
  namedBens.forEach((b, index) => {
    if (b.id !== undefined && b.id !== null && String(b.id) !== '') {
      const key = String(b.id);
      benById.set(key, b);
      benOrderById.set(key, index);
    }
  });

  const seen = new Set();
  const items = [];
  let total = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') return null;
    const benId = String(row.beneficiaryId ?? '');
    const ben = benById.get(benId);
    const pct = Number(row.percentage);
    if (!ben || seen.has(benId) || !Number.isFinite(pct) || pct <= 0 || pct > 100) {
      return null;
    }
    seen.add(benId);
    total += pct;
    items.push({ beneficiary: ben, percentage: pct });
  }
  if (Math.abs(total - 100) > 0.01) return null;
  items.sort((a, b) => (benOrderById.get(String(a.beneficiary.id)) ?? 0) - (benOrderById.get(String(b.beneficiary.id)) ?? 0));
  return items;
}

/**
 * Resolves explicit residuary allocations strictly from `willData.residuary.allocations`.
 * Returns null whenever no valid explicit 100% residuary instruction exists.
 */
function resolveExplicitResiduaryAllocations(residuary, beneficiaries) {
  if (!residuary || typeof residuary !== 'object' || !Array.isArray(residuary.allocations)) return null;
  const items = validateAllocationRows(residuary.allocations, beneficiaries);
  if (!items || items.length === 0) return null;
  let total = 0;
  for (const item of items) {
    if (!Number.isInteger(item.percentage) || item.percentage < 1 || item.percentage > 100) {
      return null;
    }
    total += item.percentage;
  }
  return total === 100 ? items : null;
}

function validateEnglishResiduaryRequirement(willData = {}) {
  const beneficiaries = Array.isArray(willData?.beneficiaries) ? willData.beneficiaries : [];
  const resolved = resolveExplicitResiduaryAllocations(willData?.residuary, beneficiaries);
  if (!resolved || resolved.length === 0) {
    throw new Error(
      'ERR_RESIDUARY_ALLOCATION_REQUIRED: Explicit residuary estate allocations totaling exactly 100% (whole numbers 1-100 for unique beneficiaries) are required before English Will PDF generation.'
    );
  }
  return resolved;
}

/**
 * Resolves only expressly supplied primary and alternate Testamentary Trustee names.
 * Never infers trustee appointments from executor or beneficiary fields.
 */
function resolveExplicitTrustees(trusteeData) {
  if (!trusteeData || typeof trusteeData !== 'object' || Array.isArray(trusteeData)) {
    return { primary: '', alternate: '' };
  }
  const isPlaceholder = (val) => !val || /^(nominated\s+trustee|testamentary\s+trustee|appointed\s+trustee|guardian|executor|tbd|n\/a|na|none|null|undefined|test|sample|dummy)$/i.test(val);
  const pickNonEmpty = (...vals) => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  const rawPrimary = pickNonEmpty(trusteeData.primaryName, trusteeData.primary, trusteeData.name);
  const rawAlternate = pickNonEmpty(trusteeData.alternateName, trusteeData.alternate);
  return {
    primary: isPlaceholder(rawPrimary) ? '' : rawPrimary,
    alternate: isPlaceholder(rawAlternate) ? '' : rawAlternate
  };
}

const MINOR_RELATION_RE = /\bminor\b|under\s*18|మైనర్|नाबालिग/i;

function normalizeEnglishBeneficiaryId(rawId) {
  if (typeof rawId === 'string') {
    const trimmed = rawId.trim();
    return trimmed ? trimmed : '';
  }
  if (typeof rawId === 'number' && Number.isSafeInteger(rawId)) {
    return String(rawId);
  }
  return '';
}

function isMinorBeneficiary(ben) {
  if (!ben || typeof ben !== 'object' || Array.isArray(ben)) return false;
  if (ben.isMinor === true) return true;
  if (ben.age !== undefined && ben.age !== null && String(ben.age).trim() !== '') {
    const parsedAge = Number(ben.age);
    if (Number.isFinite(parsedAge) && parsedAge >= 0 && parsedAge < 18) return true;
  }
  const rel = typeof ben.relation === 'string'
    ? ben.relation
    : (typeof ben.relationship === 'string' ? ben.relationship : '');
  return MINOR_RELATION_RE.test(rel);
}

function findMinorRecipientsInWill(willData) {
  const bens = Array.isArray(willData?.beneficiaries) ? willData.beneficiaries : [];
  const minorIds = new Set();
  for (const ben of bens) {
    if (!isMinorBeneficiary(ben)) continue;
    const key = normalizeEnglishBeneficiaryId(ben.id);
    if (key) minorIds.add(key);
  }
  if (minorIds.size === 0) return [];

  const recipients = new Set();
  const scanRows = (rows) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const pct = Number(row.percentage);
      if (!Number.isFinite(pct) || pct <= 0) continue;
      const refKey = normalizeEnglishBeneficiaryId(row.beneficiaryId);
      if (refKey && minorIds.has(refKey)) recipients.add(refKey);
    }
  };
  for (const asset of (Array.isArray(willData?.assets) ? willData.assets : [])) {
    if (asset && typeof asset === 'object') scanRows(asset.allocations);
  }
  if (willData?.residuary && typeof willData.residuary === 'object') {
    scanRows(willData.residuary.allocations);
  }
  return Array.from(recipients);
}

function normalizeTrusteeComparisonName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function validateEnglishMinorTrusteeRequirement(willData = {}) {
  const explicitTrustees = resolveExplicitTrustees(willData?.trustees || willData?.trustee);
  if (explicitTrustees.primary && explicitTrustees.alternate &&
      normalizeTrusteeComparisonName(explicitTrustees.primary) === normalizeTrusteeComparisonName(explicitTrustees.alternate)) {
    throw new Error(
      'ERR_TESTAMENTARY_TRUSTEE_INVALID: Alternate Testamentary Trustee cannot be the same person as the Primary Testamentary Trustee.'
    );
  }
  const minorRecipients = findMinorRecipientsInWill(willData);
  if (minorRecipients.length === 0) return;
  if (!explicitTrustees.primary) {
    throw new Error(
      'ERR_TESTAMENTARY_TRUSTEE_REQUIRED: Minor beneficiaries allocated a bequest require an expressly appointed Primary Testamentary Trustee (explicitly typed by the testator; not inferred from Guardian, Executor, or Spouse) and legal verification before PDF generation.'
    );
  }
  const minorIdSet = new Set(minorRecipients);
  const minorNames = new Set(
    (Array.isArray(willData?.beneficiaries) ? willData.beneficiaries : [])
      .filter(ben => ben && typeof ben === 'object' && minorIdSet.has(normalizeEnglishBeneficiaryId(ben.id)))
      .map(ben => normalizeTrusteeComparisonName(ben.name))
      .filter(Boolean)
  );
  if (minorNames.has(normalizeTrusteeComparisonName(explicitTrustees.primary))) {
    throw new Error(
      'ERR_TESTAMENTARY_TRUSTEE_INVALID: A minor beneficiary receiving a bequest cannot be appointed as Primary Testamentary Trustee.'
    );
  }
  if (explicitTrustees.alternate && minorNames.has(normalizeTrusteeComparisonName(explicitTrustees.alternate))) {
    throw new Error(
      'ERR_TESTAMENTARY_TRUSTEE_INVALID: A minor beneficiary receiving a bequest cannot be appointed as Alternate Testamentary Trustee.'
    );
  }
}

/**
 * Strict Fail-Closed Jurisdiction Guard for English / Rest-of-India Will.
 * Enforces that Goa residents or testators with undetermined jurisdiction
 * cannot be processed by the generic Indian Succession Act generator.
 */
export function validateEnglishWillJurisdiction(willData = {}, authContextOrOptions = {}) {
  const p = willData?.personal || {};
  const serverCtx = (authContextOrOptions && authContextOrOptions.claims)
    ? authContextOrOptions
    : (authContextOrOptions?.authContext || willData?.authenticatedServerContext || p?.authenticatedServerContext || null);

  // 1. Mandatory personal data pre-flight check
  if (!p || typeof p !== 'object' || !p.fullName || !p.fullName.trim()) {
    throw new Error('ERR_MISSING_TESTATOR_PARTICULARS: Testator full name is mandatory for English Will generation.');
  }

  // 2. Require server-evaluated context and matching snapshot identifiers.
  // This is only a client-side consistency check, not HMAC or expiry verification;
  // the backend download-verification endpoint remains the security boundary.
  if (!serverCtx || typeof serverCtx !== 'object' || !serverCtx.claims || typeof serverCtx.claims !== 'object') {
    throw new Error('ERR_AUTHENTICATED_CONTEXT_REQUIRED: A server-evaluated context is required.');
  }
  if (typeof willData.snapshotHash !== 'string' || !willData.snapshotHash.trim() ||
      typeof serverCtx.claims.snapshotHash !== 'string' || !serverCtx.claims.snapshotHash.trim()) {
    throw new Error('ERR_SNAPSHOT_HASH_REQUIRED: Both evaluated snapshot and server context hashes are required.');
  }
  if (willData.snapshotHash !== serverCtx.claims.snapshotHash) {
    throw new Error('ERR_SNAPSHOT_HASH_MISMATCH: willData.snapshotHash does not match authenticatedServerContext.claims.snapshotHash.');
  }
  {
    const serverJur = serverCtx.claims.jurisdictionStatus;
    if (serverJur === 'GOA_APPLICABLE' || serverJur === 'GOA_ACT_APPLICABLE') {
      throw new Error(`ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA: Server context specifies '${serverJur}'. English Will generation is strictly prohibited.`);
    }
    if (serverJur === 'GOA_STATUS_UNDETERMINED' || serverJur === 'LEGAL_REVIEW_REQUIRED') {
      throw new Error(`ERR_GOA_STATUS_UNDETERMINED: Server context specifies undetermined jurisdiction status '${serverJur}'.`);
    }

  }

  // 3. Classify jurisdiction using production classifyGoaJurisdiction
  const allowRoiDecl = Boolean(
    authContextOrOptions &&
    typeof authContextOrOptions === 'object' &&
    authContextOrOptions.allowRoiSelfDeclaration === true
  );
  const jur = classifyGoaJurisdiction(p, allowRoiDecl
    ? { ...serverCtx, allowRoiSelfDeclaration: true, fullWillData: willData, requireServerStamp: true }
    : serverCtx);

  // 4. Strict fail-closed on undetermined or missing jurisdiction
  if (!jur || !jur.status || jur.status === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED) {
    const reason = (jur?.blockers && jur.blockers[0]) || 'Goa jurisdiction status is undetermined. Official statutory evidence verification is mandatory.';
    throw new Error(`ERR_GOA_STATUS_UNDETERMINED: ${reason}`);
  }

  // 5. Strict fail-closed on Goa applicable regimes
  if (jur.status === JURISDICTION_STATUS.GOA_APPLICABLE || jur.status === JURISDICTION_STATUS.GOA_ACT_APPLICABLE) {
    throw new Error(
      `ERR_CANNOT_GENERATE_ENGLISH_WILL_FOR_GOA: Testator jurisdiction is classified as ${jur.status}. ` +
      'English / Indian Succession Act Will is prohibited for Goa testators. A Section 333 Open Will under Goa Act 23 of 2016 is required.'
    );
  }

  return jur;
}

/**
 * Builds the declarative block hierarchy for an English / Rest-of-India Will.
 */
export function buildEnglishWillBlockTree(willData = {}, doc, config) {
  validateEnglishResiduaryRequirement(willData);
  validateEnglishMinorTrusteeRequirement(willData);
  const blockTree = [];
  const p = willData.personal || {};
  const safeFullName = (p.fullName || 'TESTATOR').trim();
  const testatorUpper = safeFullName.toUpperCase();
  const executionPlace = String(p.willExecutionPlace || p.executionPlace || willData.executionPlace || '').trim();

  // Only explicit, supported values select a personal-law drafting branch.
  // Missing/unsupported values receive neutral wording and no personal-law assertion.
  // Religion is not a reliable legal-regime determination. Until the trusted
  // legal-evaluation contract supplies a validated personal-law decision, keep
  // every personal-law-specific recital and statutory branch disabled.
  const isMuslim = false;
  const isChristianParsi = false;
  const isHinduGroup = false;

  const fullAddrStr = formatCleanAddress(p);
  const beneficiaries = willData.beneficiaries || [];
  const spouse = beneficiaries.find(b => b && b.relation && b.relation.toLowerCase().includes('spouse'));
  const spouseName = (spouse && spouse.name && spouse.name.trim()) ? spouse.name.trim() : '';
  const spouseDisplayName = spouseName ? `My spouse, ${spouseName}` : 'My spouse';
  const spousePossessive = spouseName ? `${spouseName}'s` : "my spouse's";

  const children = beneficiaries.filter(b => b && b.relation && (
    b.relation.toLowerCase().includes('son') ||
    b.relation.toLowerCase().includes('daughter') ||
    b.relation.toLowerCase().includes('child')
  ));
  const childrenNames = children.map(c => (c.name || '').trim()).filter(Boolean);
  const childrenNeitherNorStr = childrenNames.length > 1 ? childrenNames.join(' nor ') : (childrenNames[0] || 'the children');

  // Asset filtering & conditional rules
  const allAssets = willData.assets || [];
  const assets = allAssets.filter(a => {
    if (!a) return false;
    const hasDesc = Boolean((a.desc && a.desc.trim()) || (a.details && Object.values(a.details).some(v => v && String(v).trim())));
    const hasVal = Boolean(a.value && String(a.value).trim());
    return hasDesc || hasVal;
  });
  const hasImmovable = assets.some(a => {
    const t = (a.type || '').toLowerCase();
    return t.includes('property') || t.includes('land') || t.includes('flat') || t.includes('house') || t.includes('apartment');
  });
  const hasSecurities = assets.some(a => {
    const t = (a.type || '').toLowerCase();
    return t.includes('stock') || t.includes('mutual') || t.includes('share') || t.includes('demat') || t.includes('bond') || t.includes('fund');
  });
  const nonSpouseBeneficiaries = beneficiaries.filter(b => b && b.relation && !b.relation.toLowerCase().includes('spouse'));
  const shouldIncludeSpouseResidence = hasImmovable && Boolean(spouse) && nonSpouseBeneficiaries.length > 0;
  const shouldIncludeSecuritiesRules = hasSecurities && beneficiaries.length > 1;

  // Executor particulars (Zero synthetic Ramesh/Suresh Sharma fallbacks)
  const exec = willData.executor || {};
  const rawExecName = (exec.name || '').trim();
  const hasExec = Boolean(rawExecName && rawExecName.toLowerCase() !== 'nominated executor');
  const execName = hasExec ? rawExecName : '';
  const execRel = (exec.relation || '').trim();
  const execFather = (exec.fatherName || '').trim();
  const execAge = exec.age ? String(exec.age).trim() : '';
  const execAddress = (exec.address || '').trim();

  const altExecName = (exec.alternateName || willData.alternateExecutor?.name || '').trim();
  const altExecRel = (exec.alternateRelation || willData.alternateExecutor?.relation || '').trim();
  const altExecFather = (exec.altFatherName || willData.alternateExecutor?.fatherName || '').trim();
  const altExecAge = (exec.altAge || willData.alternateExecutor?.age) ? String(exec.altAge || willData.alternateExecutor?.age).trim() : '';
  const altExecAddress = (exec.altAddress || willData.alternateExecutor?.address || '').trim();

  const execKYC = `${execName}${execRel ? ' (' + execRel + ')' : ''}${execFather ? ', S/o ' + execFather : ''}${execAge ? ', aged about ' + execAge + ' years' : ''}${execAddress ? ', residing at ' + execAddress : ''}`;
  const altExecKYC = altExecName
    ? `${altExecName}${altExecRel ? ' (' + altExecRel + ')' : ''}${altExecFather ? ', S/o ' + altExecFather : ''}${altExecAge ? ', aged about ' + altExecAge + ' years' : ''}${altExecAddress ? ', residing at ' + altExecAddress : ''}`
    : '';

  // ──────────────────────────────────────────────────────────
  // TOP DOCUMENT HEADER & CREST (CustomRenderBlock)
  // ──────────────────────────────────────────────────────────
  const crestStatute = isMuslim
    ? "SUBJECT TO APPLICABLE INDIAN SUCCESSION LAW & MUSLIM PERSONAL LAW"
    : isChristianParsi
      ? "SUBJECT TO APPLICABLE PROVISIONS OF THE INDIAN SUCCESSION ACT, 1925"
      : isHinduGroup
        ? "SUBJECT TO APPLICABLE INDIAN SUCCESSION LAW & HINDU SUCCESSION ACT, 1956"
        : "SUBJECT TO THE PERSONAL LAW AND SUCCESSION LAW APPLICABLE TO THE TESTATOR";

  const crestBlock = new CustomRenderBlock(
    (guardedDoc, x, y, width, context) => {
      const centerX = x + (width / 2);
      guardedDoc.setFont("helvetica", "bold");
      guardedDoc.setFontSize(9.5);
      guardedDoc.setTextColor(133, 93, 20);
      guardedDoc.text("LEGAL TESTAMENTARY INSTRUMENT", centerX, y + 4, { align: "center" });

      guardedDoc.setFontSize(7.2);
      guardedDoc.setTextColor(100, 116, 139);
      guardedDoc.text(crestStatute, centerX, y + 8, { align: "center" });

      guardedDoc.setDrawColor(133, 93, 20);
      guardedDoc.setLineWidth(0.35);
      guardedDoc.line(centerX - 35, y + 10, centerX + 35, y + 10);

      guardedDoc.setFont("helvetica", "bold");
      guardedDoc.setFontSize(13.5);
      guardedDoc.setTextColor(15, 23, 42);
      guardedDoc.text("LAST WILL AND TESTAMENT", centerX, y + 15.5, { align: "center" });

      guardedDoc.setFontSize(7.8);
      guardedDoc.setFont("helvetica", "italic");
      guardedDoc.setTextColor(71, 85, 105);
      guardedDoc.text("(Formal Testamentary Disposition under Indian Succession Law)", centerX, y + 20, { align: "center" });
    },
    23,
    { spacingAfter: 3 }
  );
  blockTree.push(crestBlock);

  // ──────────────────────────────────────────────────────────
  // PREAMBLE CALLOUT CARD (CustomRenderBlock)
  // ──────────────────────────────────────────────────────────
  const parentage = (p.fatherName && p.fatherName.trim())
    ? `, child of ${p.fatherName.trim()}`
    : '';
  const idDocStr = (p.govtIdType && p.govtIdDigits) ? ` [Identity Doc: ${p.govtIdType} Ending in XXXX-${p.govtIdDigits}]` : '';
  const executionPlaceText = executionPlace ? `, executed at ${executionPlace}, India` : ', executed at ____________________, India';
  const religionText = ''; // Do not place sensitive religion data in the testamentary recital.
  const preambleText = `I, ${testatorUpper}${parentage}${idDocStr}, residing at ${fullAddrStr}, born on ${formatIndianDob(p.dob)}${religionText}, being of sound disposing mind, memory, and understanding, having read over and fully understood the contents hereof in a language known to me and having approved the same, and acting of my own free choice, volition, and without any coercion, undue influence, fraud, or misrepresentation from any person whatsoever, do hereby make, publish, and declare this writing to be my Last Will and Testament${executionPlaceText}.`;

  // Pre-calculate wrapped lines for exact height allocation
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.0);
  const preWrapWidth = config.contentWidth - 12;
  const preLines = doc.splitTextToSize(preambleText, preWrapWidth);
  const preLineHeight = 3.8;
  const preBoxHeight = (preLines.length * preLineHeight) + 6;

  const preambleBlock = new CustomRenderBlock(
    (guardedDoc, x, y, width, context) => {
      const boxHeight = context?.declaredHeight || preBoxHeight;
      guardedDoc.setFillColor(253, 252, 249);
      guardedDoc.setDrawColor(226, 232, 240);
      guardedDoc.rect(x, y, width, boxHeight, 'FD');

      guardedDoc.setFillColor(133, 93, 20);
      guardedDoc.rect(x, y, 1.5, boxHeight, 'F');

      guardedDoc.setFont("helvetica", "normal");
      guardedDoc.setFontSize(8.0);
      guardedDoc.setTextColor(15, 23, 42);

      let curY = y + 4.8;
      for (let i = 0; i < preLines.length; i++) {
        guardedDoc.text(preLines[i], x + 5, curY);
        curY += preLineHeight;
      }
    },
    preBoxHeight,
    { spacingAfter: 4 }
  );
  blockTree.push(preambleBlock);

  // Helper for consistent section header styling
  const createSectionHeader = (tag, title, minNextHeight = 18) => {
    return new HeaderBlock(
      tag,
      title,
      {
        fontSize: 9.0,
        fontStyle: 'bold',
        textColor: [133, 93, 20],
        lineHeight: 4.5,
        minNextHeight,
        divider: true,
        dividerColor: [226, 232, 240],
        spacingAfter: 3
      }
    );
  };

  // ──────────────────────────────────────────────────────────
  // SECTION I: REVOCATION OF ALL FORMER WILLS & CODICILS
  // ──────────────────────────────────────────────────────────
  blockTree.push(createSectionHeader("SECTION I", "REVOCATION OF ALL FORMER WILLS & CODICILS"));
  const sec1Text = "I hereby revoke, cancel, and annul all prior Wills, Codicils, Testaments, and testamentary dispositions of every nature whatsoever made by me at any time heretofore, and declare this to be my sole, exclusive, and operative Last Will and Testament.";
  blockTree.push(new TextBlock(sec1Text, { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 4 }));

  // ──────────────────────────────────────────────────────────
  // SECTION II: DECLARATION OF SOUND HEALTH AND CAPACITY
  // ──────────────────────────────────────────────────────────
  blockTree.push(createSectionHeader("SECTION II", "DECLARATION OF SOUND HEALTH AND TESTAMENTARY CAPACITY"));
  const sec2Text = "I hereby declare that I am executing this Will in sound disposing mental faculties, memory, and understanding. I fully comprehend and appreciate the nature, extent, and value of all my movable and immovable properties, and the natural claims of those persons who are the objects of my affection and bounty.";
  blockTree.push(new TextBlock(sec2Text, { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 4 }));

  // ──────────────────────────────────────────────────────────
  // SECTION III: TITLE & PERSONAL LAW DECLARATIONS
  // ──────────────────────────────────────────────────────────
  blockTree.push(createSectionHeader("SECTION III", "DECLARATION OF TESTATOR'S INTEREST & TESTAMENTARY DISPOSITION", 22));
  const personalLawQualification = isMuslim
    ? " Any disposition is subject to the applicable principles of Muslim testamentary law, including restrictions concerning bequests to non-heirs and the one-third rule, where applicable."
    : isChristianParsi
      ? " The applicable provisions of Part VI of the Indian Succession Act, 1925, including its capacity, execution, attestation and bequest provisions, remain controlling."
      : isHinduGroup
        ? " Any disposition governed by the Hindu Succession Act, 1956, including Section 30 and applicable statutory restrictions, remains subject to those provisions."
        : " The applicable personal law and succession law must be determined independently; this document does not make that determination.";
  const sec3Text = "I declare that the assets and interests described in this Will are stated by me to the best of my knowledge. I intend to dispose only of such right, title and interest as I lawfully own and am legally entitled to dispose of by testamentary instrument. No statement in this Will independently verifies title, source of funds, sole ownership, self-acquisition, absence of encumbrances, or absence of co-owners, coparceners, creditors or other third-party rights. Any ownership percentage or share stated in an asset schedule is my declaration and remains subject to documentary title verification and applicable law." + personalLawQualification;
  blockTree.push(new TextBlock(sec3Text, { fontSize: 7.9, lineHeight: 3.7, spacingAfter: 4 }));

  // SECTION III-A: DRAFT factual recital ONLY when Rest-of-India jurisdiction was established via ROI self-declaration.
  // Intentionally contains NO "unverified / another law may apply" disclaimer (shown pre-payment on screen) and NO invented Act number.
  const hasRoiSelfDeclRecital = Boolean(
    willData._roiSelfDeclActive === true ||
    (p.roiSelfDeclaration && validateRoiSelfDeclaration(p, { fullWill: willData, requireServerStamp: true }).valid)
  );
  if (hasRoiSelfDeclRecital && p.roiSelfDeclaration) {
    blockTree.push(createSectionHeader("SECTION III-A", "TESTATOR'S FACTUAL JURISDICTIONAL DECLARATION", 16));
    blockTree.push(new TextBlock(
      buildDraftPdfRoiRecitalParagraph(p.roiSelfDeclaration),
      { fontSize: 7.9, lineHeight: 3.7, spacingAfter: 4 }
    ));
  }

  // ──────────────────────────────────────────────────────────
  // SECTION IV: APPOINTMENT & OPERATIONAL POWERS OF EXECUTOR
  // ──────────────────────────────────────────────────────────
  const sec4Blocks = [];
  sec4Blocks.push(createSectionHeader("SECTION IV", "APPOINTMENT & OPERATIONAL POWERS OF EXECUTOR", 25));

  if (hasExec) {
    let execApptText = `I hereby nominate, constitute, and appoint ${execKYC} as the sole Executor of this my Last Will and Testament.`;
    if (altExecName) {
      execApptText += ` In the event that ${execName} is unable, unwilling, or predeceases me, I hereby nominate and appoint ${altExecKYC} as the Alternate Executor of this Will with identical powers and duties.`;
    }
    sec4Blocks.push(new TextBlock(execApptText, { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 3 }));

    // Avoid unverified section-by-section priority summaries in the PDF.
    sec4Blocks.push(new TextBlock(
      "Settlement of Funeral, Testamentary and Administration Expenses and Enforceable Debts:",
      { fontSize: 8.2, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 3.8, spacingAfter: 1.5 }
    ));
    sec4Blocks.push(new TextBlock(
      "My Executor shall identify and settle lawful funeral expenses, testamentary and administration expenses, taxes and enforceable debts from the estate in the order and manner required by the applicable succession and other governing laws before distributing the net estate. This clause does not create or alter any statutory priority.",
      { fontSize: 7.8, lineHeight: 3.5, indent: 3, spacingAfter: 0.8 }
    ));

    // Administrative Powers
    sec4Blocks.push(new TextBlock(
      "Administrative Powers Conferred Upon Executor:",
      { fontSize: 8.2, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 3.8, spacingBefore: 2, spacingAfter: 1.5 }
    ));

    const powers = [
      "(a) Possession & Custody: To take possession of all movable and immovable estate, title deeds, bank passbooks, and certificates.",
      "(b) Representation & Mutation: To represent the estate before all revenue authorities, municipal bodies, banks, and sub-registrars.",
      "(c) Tax Discharges: To prepare, verify, and file all final Income Tax Returns (ITR) and discharge lawful tax liabilities under the Income-tax Act, 1961 and Income-tax Act, 2025.",
      "(d) Assent & Transmission: To assent to specific bequests and execute formal deeds of conveyance or transmission.",
      "(e) Reimbursement of Expenses: To be reimbursed for actual out-of-pocket administration expenses without remuneration.",
      "(f) Encumbrance Rule & Lender Protection: Encumbered properties pass subject to liabilities without personal recourse against other beneficiaries, preserving all lender mortgage security and statutory remedies.",
      "(g) Judicial Representation: To apply for Probate or Letters of Administration with Will annexed whenever prudent or required.",
      "(h) Section 307 Statutory Authority: To dispose of property strictly to discharge debts, estate expenses, or taxes in accordance with Section 307 of the Indian Succession Act, 1925.",
      "(i) Section 302 High Court Directions: To apply to the High Court for directions upon grant of probate or letters of administration."
    ];
    powers.forEach(pwr => {
      sec4Blocks.push(new TextBlock(pwr, { fontSize: 7.6, lineHeight: 3.4, indent: 3, spacingAfter: 0.6 }));
    });
  } else {
    const noExecText = "Under the provisions of the Indian Succession Act, 1925, I have not nominated a private Executor. My estate shall be administered jointly by my designated beneficiaries or by an administrator appointed by a court of competent jurisdiction under Letters of Administration.";
    sec4Blocks.push(new TextBlock(noExecText, { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 4 }));
  }

  blockTree.push(new CompoundBlock(sec4Blocks, { isSplittable: true, spacingAfter: 4 }));

  // ──────────────────────────────────────────────────────────
  // SECTION V: SCHEDULE OF ASSETS & BENEFICIARY ALLOCATIONS
  // ──────────────────────────────────────────────────────────
  const sec5Blocks = [];
  sec5Blocks.push(createSectionHeader("SECTION V", "SCHEDULE OF BEQUEST OF ASSETS & BENEFICIARY ALLOCATIONS", 25));

  const sec5Preamble = "I give and bequeath only my right, title and interest, if any, that I lawfully own and am entitled to dispose of in the assets described below. Any declared share is my statement and is not a verification of title or ownership. Each disposition remains subject to co-ownership, encumbrances, charges, third-party rights and applicable law.";
  sec5Blocks.push(new TextBlock(sec5Preamble, { fontSize: 8.0, lineHeight: 3.7, spacingAfter: 3.5 }));

  if (assets.length === 0) {
    sec5Blocks.push(new TextBlock(
      "No specific assets documented. All properties, claims, and estate shall pass in accordance with Section VII (Residuary Estate).",
      { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 4 }
    ));
  } else {
    assets.forEach((asset, idx) => {
      const assetCards = [];
      const assetType = asset.type || 'Asset';
      const assetDisplay = getAssetDisplay(asset, assetType);
      const isAssetImmovable = (assetType.toLowerCase().includes('property') || assetType.toLowerCase().includes('land') || assetType.toLowerCase().includes('flat') || assetType.toLowerCase().includes('house') || assetType.toLowerCase().includes('apartment'));
      const validatedAllocs = validateAllocationRows(asset.allocations, beneficiaries);

      // Ownership percentage notice (User-declared title, strictly avoiding synthetic verified claim)
      const declaredShareNotice = Number.isFinite(Number(asset.ownershipPercentage)) && asset.ownershipPercentage !== ''
        ? ` [Testator-declared share: ${asset.ownershipPercentage}%; not independently title-verified]`
        : ' [Ownership interest as declared by testator; not independently title-verified]';

      assetCards.push(new TextBlock(
        `Asset #${idx + 1} [${assetType}]: ${assetDisplay}${declaredShareNotice}`,
        { fontSize: 8.4, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 4.0, spacingAfter: 1.5 }
      ));

      if (!validatedAllocs) {
        assetCards.push(new TextBlock(
          "• [ASSET ALLOCATION NOT ESTABLISHED]: Explicit 100% beneficiary allocations were not validly specified for this asset and require testator instructions before execution.",
          { fontSize: 7.8, lineHeight: 3.5, indent: 3, spacingAfter: 0.8 }
        ));
      } else {
        validatedAllocs.forEach(item => {
          let formattedShare = formatBeneficiaryShare(
            { beneficiaryId: item.beneficiary.id, percentage: item.percentage },
            beneficiaries
          );
          if (isAssetImmovable) {
            formattedShare = formattedShare.replace('absolute share', 'undivided ownership share');
          }
          assetCards.push(new TextBlock(formattedShare, { fontSize: 7.8, lineHeight: 3.5, indent: 3, spacingAfter: 0.8 }));
        });
      }

      // Residence Protection Covenants (Dwelling houses)
      const dwellingRegex = /\b(flat|apartment|house|villa|bungalow|dwelling|residence|residential)\b/i;
      const isResidentialDwelling = Boolean(dwellingRegex.test(assetType) || (asset.desc && dwellingRegex.test(asset.desc)));

      const spouseAlloc = (validatedAllocs || []).find(item =>
        item.beneficiary?.relation && item.beneficiary.relation.toLowerCase().includes('spouse')
      );
      const spouseShare = spouseAlloc ? (Number(spouseAlloc.percentage) || 0) : 0;
      const isSpouseSole100 = (spouseShare === 100);

      if (isResidentialDwelling && Boolean(spouse)) {
        if (isSpouseSole100) {
          assetCards.push(new TextBlock(
            "Special Title Affirmation & Peaceful Possession for Spouse:",
            { fontSize: 8.0, fontStyle: 'bold', textColor: [133, 93, 20], lineHeight: 3.6, spacingBefore: 1.5, spacingAfter: 1.0 }
          ));
          const absClause = `The residential premises above are bequeathed to my spouse, ${spouseName || 'my spouse'}, to the extent of my lawful and disposable interest, subject to existing co-ownership, encumbrances, third-party rights and applicable law.`;
          assetCards.push(new TextBlock(absClause, { fontSize: 7.6, lineHeight: 3.4, indent: 2, spacingAfter: 2 }));
        } else if (nonSpouseBeneficiaries.length > 0) {
          assetCards.push(new TextBlock(
            "Special Protective Covenants & Lifetime Residence Safeguard for Spouse:",
            { fontSize: 8.0, fontStyle: 'bold', textColor: [133, 93, 20], lineHeight: 3.6, spacingBefore: 1.5, spacingAfter: 1.0 }
          ));

          const resClauses = [
            `(i) Undisturbed Exclusive Lifetime Right of Residence: ${spouseDisplayName} is granted an absolute, exclusive, unhindered, and irrevocable lifetime right to reside in, occupy, and enjoy the entirety of the residential premises, free from payment of rent or eviction.`,
            `(ii) Legal Character, Assent & Protection of Lifetime Residence: Co-owners (${childrenNeitherNorStr}) shall not seek physical partition or separate possession during ${spousePossessive} lifetime. Remainder transfers remain subordinate to this lifetime right. The Executor shall register a Deed of Assent incorporating this covenant under Sections 332-333 ISA.`,
            `(iii) Property Taxes, Society Dues & Structural Outgoings: Routine utility charges borne by ${spouseName || 'my spouse'}; statutory property taxes, society charges, and structural repairs shared rateably by co-owners.`,
            `(iv) Substitute Accommodation & Shortfall Funding: If the property is damaged, acquired, or sold by mutual consent, substitute accommodation shall be provided, with any shortfall funded from liquid estate.`,
            `(v) Voluntary Surrender: This right terminates only upon natural demise or voluntary registered surrender deed.`,
            `(vi) Non-Recursive Ultimate Devolution: Upon demise of ${spouseName || 'my spouse'}, her right terminates and the property devolves unencumbered upon surviving designated co-owners without further recursive life interests.`
          ];
          resClauses.forEach(rc => {
            assetCards.push(new TextBlock(rc, { fontSize: 7.4, lineHeight: 3.4, indent: 2, spacingAfter: 0.8 }));
          });
        }
      }

      // Group each individual asset into an atomic compound card to prevent internal severance
      sec5Blocks.push(new CompoundBlock(assetCards, { isSplittable: false, spacingAfter: 2.5 }));
    });
  }

  // Securities valuation rules
  if (shouldIncludeSecuritiesRules) {
    const secRulesBlocks = [];
    secRulesBlocks.push(new TextBlock(
      "Securities Valuation, Transmission, and Equalization Rules:",
      { fontSize: 8.2, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 3.8, spacingBefore: 2, spacingAfter: 1.5 }
    ));

    const secRules = [
      "(a) In-Kind Distribution: Demat securities and mutual funds shall be transferred in specie to the extent feasible, valued using the official closing market quotation on the common distribution date.",
      "(b) Independent Valuation Safeguard: Where securities lack a reliable market quotation, valuation shall be conducted by an independent Registered Valuer in the IBBI Securities or Financial Assets category.",
      "(c) Indivisible Lots & Equalization: To prevent forced distress sales, whole shares shall be allocated and fraction differences balanced through cash-balancing adjustments.",
      "(d) 15-Day Inspection Period: The Executor shall provide certified holding statements to all beneficiaries at least fifteen (15) calendar days prior to execution of transmissions.",
      "(e) Corporate Actions & Dividends: All interim corporate actions, dividends, and bonus issues declared prior to distribution shall follow the corpus and accrue to respective beneficiaries rateably."
    ];
    secRules.forEach(sr => {
      secRulesBlocks.push(new TextBlock(sr, { fontSize: 7.6, lineHeight: 3.5, indent: 2, spacingAfter: 0.8 }));
    });
    sec5Blocks.push(new CompoundBlock(secRulesBlocks, { isSplittable: true, spacingAfter: 2.5 }));
  }

  blockTree.push(new CompoundBlock(sec5Blocks, { isSplittable: true, spacingAfter: 4 }));

  // ──────────────────────────────────────────────────────────
  // SECTION VI: INSTITUTIONAL NOMINATIONS & BENEFICIAL FRAMEWORK
  // ──────────────────────────────────────────────────────────
  const sec6Blocks = [];
  sec6Blocks.push(createSectionHeader("SECTION VI", "INSTITUTIONAL NOMINATIONS & BENEFICIAL OWNERSHIP FRAMEWORK", 25));
  sec6Blocks.push(new TextBlock(
    "I hereby expressly clarify and direct the legal and beneficial framework governing institutional nominations across all assets comprising my estate:",
    { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 2.5 }
  ));

  sec6Blocks.push(new TextBlock(
    "Statutory Allocation of Beneficial Title vs Custodial Transmission:",
    { fontSize: 8.2, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 3.8, spacingAfter: 1.5 }
  ));

  const precedents = [
    "• Statutory Beneficial Nominees in Life Insurance (Section 39(7), Insurance Act, 1938): In accordance with Section 39(7) of the Insurance Act, 1938 (as amended by Insurance Laws Amendment Act, 2015), where any life insurance policy taken on my life nominates my spouse, child, or parent, such nominees are recognized by statute as 'Beneficial Nominees' entitled to beneficially receive and own the policy proceeds, and the bequests in this Will stand harmonized with and confirm said statutory beneficial entitlement.",
    "• Custodial Nominees in Banking & Securities (Supreme Court Precedents): Under binding Supreme Court precedents — Sarbati Devi v. Usha Devi (1984 1 SCC 424), Ram Chander Talwar v. Devender Kumar Talwar (2010 10 SCC 671), and Shakti Yezdani v. Jayanand Jayant Salgaonkar (2023 SCC OnLine SC 1679) — nominations in bank accounts, fixed deposits, Demat securities, mutual funds, and shares operate strictly for procedural transmission and discharge. Such nominees hold the funds/securities purely as fiduciary custodians in trust for the testamentary beneficiaries named under this Will.",
    "• Paramount Operational Direction: All financial institutions, banks, depository participants, and company registrars are directed to transfer and release assets to the beneficial legatees designated in this Will in their specified proportions."
  ];
  precedents.forEach(pr => {
    sec6Blocks.push(new TextBlock(pr, { fontSize: 7.6, lineHeight: 3.5, indent: 2, spacingAfter: 0.8 }));
  });

  const soleBen = beneficiaries.length === 1 ? beneficiaries[0] : null;
  const soleBenName = soleBen ? (soleBen.name || 'my sole designated beneficiary') : '';
  const sec6Text2 = soleBen
    ? `Pursuant to these binding precedents, any nominee receiving estate assets (other than statutory beneficial nominees under Section 39(7) of the Insurance Act, 1938) holds the same strictly as a fiduciary trustee and custodian for the sole beneficial owner, ${soleBenName}, designated under this Will. Entire beneficial ownership vests exclusively in said beneficiary, and financial institutions are requested to transmit and release assets in accordance with this testamentary instrument.`
    : "Pursuant to these binding precedents, any nominee receiving estate assets (other than statutory beneficial nominees under Section 39(7) of the Insurance Act, 1938) holds the same strictly as a fiduciary trustee and custodian for the beneficial owners designated under this Will. Entire beneficial ownership vests exclusively in the beneficiaries named herein, and financial institutions are requested to transmit and release assets in accordance with this testamentary instrument.";
  sec6Blocks.push(new TextBlock(sec6Text2, { fontSize: 8.0, lineHeight: 3.8, spacingBefore: 1.5, spacingAfter: 3.5 }));

  blockTree.push(new CompoundBlock(sec6Blocks, { isSplittable: true, spacingAfter: 4 }));

  // ──────────────────────────────────────────────────────────
  // SECTION VII: RESIDUARY ESTATE & TRUSTEESHIP CLAUSE
  // ──────────────────────────────────────────────────────────
  const sec7Blocks = [];
  sec7Blocks.push(createSectionHeader("SECTION VII", "RESIDUARY ESTATE & TRUSTEESHIP CLAUSE", 25));

  const resolvedResiduary = validateEnglishResiduaryRequirement(willData);
  if (resolvedResiduary.length === 1) {
    const soleRes = resolvedResiduary[0];
    const soleLabel = formatBeneficiaryLabel(soleRes.beneficiary);
    sec7Blocks.push(new TextBlock(
      `Any other property, asset, claim, refund, dividend, or investment belonging to me at my demise not specifically detailed in this Will (comprising my entire residuary estate) shall devolve 100% upon my expressly designated residuary beneficiary, ${soleLabel}, to the complete exclusion of partial intestacy.`,
      { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 3 }
    ));
  } else {
    sec7Blocks.push(new TextBlock(
      "Any other property, asset, claim, refund, dividend, or investment belonging to me at my demise not specifically detailed in this Will (comprising my entire residuary estate) shall devolve strictly in the express percentages specified below, to the complete exclusion of partial intestacy:",
      { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 1.5 }
    ));
    resolvedResiduary.forEach(item => {
      sec7Blocks.push(new TextBlock(
        `• ${item.percentage}% share of the residuary estate to ${formatBeneficiaryLabel(item.beneficiary)}`,
        { fontSize: 7.8, lineHeight: 3.5, indent: 3, spacingAfter: 1.0 }
      ));
    });
  }

  // Anti-lapse & Survivorship
  sec7Blocks.push(new TextBlock(
    "Survivorship & Statutory Anti-Lapse Framework (Sections 105 & 109 ISA):",
    { fontSize: 8.2, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 3.8, spacingAfter: 1.5 }
  ));

  const antiLapseItems = [
    "(a) Section 109 ISA (Lineal Descendants Anti-Lapse): Pursuant to Section 109 of the Indian Succession Act, 1925, where a bequest is made to any child or lineal descendant who predeceases me leaving issue surviving me, such bequest shall not lapse but shall take effect as if the death of said legatee had happened immediately after my demise, devolving upon their surviving issue per stirpes.",
    "(b) Section 105 ISA (Other Beneficiaries & Accretion): Pursuant to Section 105 of the Indian Succession Act, 1925, if any non-lineal beneficiary predeceases me or fails to survive me by thirty (30) days without leaving a specifically named substitute legatee, their lapsed share shall fall into the residuary estate and devolve strictly in accordance with the testator's express residuary directions under this Will and applicable law.",
    isHinduGroup
      ? "(c) 30-Day Survivorship & Simultaneous Demise Presumption: Every beneficiary must survive me by thirty (30) clear calendar days to acquire a vested testamentary interest. In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to Section 21 of the Hindu Succession Act, 1956 (with the elder presumed to have predeceased the younger), with no inter-se transmission of property between such simultaneously deceased persons."
      : "(c) 30-Day Survivorship & Simultaneous Demise Presumption: Every beneficiary must survive me by thirty (30) clear calendar days to acquire a vested testamentary interest. In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to established statutory principles of survivorship under Indian law, with no inter-se transmission of property between such simultaneously deceased persons.",
    "(d) Adopted & Conceived Descendants: Legally adopted children and any child conceived before my demise and born alive thereafter qualify fully within the definition of lineal descendants."
  ];
  antiLapseItems.forEach(ai => {
    sec7Blocks.push(new TextBlock(ai, { fontSize: 7.6, lineHeight: 3.5, indent: 2, spacingAfter: 0.8 }));
  });

  // Minority Protection
  const minTitle = isHinduGroup
    ? "Minority Protection & Statutory Capacity Separation (HMGA Section 8):"
    : "Minority Protection & Statutory Capacity Separation (Guardians and Wards Act, 1890):";
  sec7Blocks.push(new TextBlock(minTitle, { fontSize: 8.2, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 3.8, spacingBefore: 1.5, spacingAfter: 1.0 }));

  const guardianshipStatute = isHinduGroup
    ? "Section 8 of the Hindu Minority and Guardianship Act, 1956 and Sections 27 to 29 of the Guardians and Wards Act, 1890 with prior court permission where mandated by law."
    : "Sections 27 to 29 of the Guardians and Wards Act, 1890 and applicable personal law with prior court permission where mandated by law.";
  const explicitTrustees = resolveExplicitTrustees(willData.trustees || willData.trustee);
  const primaryGuardianPhrase = 'their lawfully entitled natural or court-appointed Guardian';
  const minorityText = explicitTrustees.primary
    ? `If any beneficiary is a minor (under 18) at my demise, their person and custody shall remain under ${primaryGuardianPhrase} as Guardian, while their bequest corpus shall be held in trust and administered by my expressly designated Primary Testamentary Trustee, ${explicitTrustees.primary}${explicitTrustees.alternate ? ` (failing whom, Alternate Testamentary Trustee ${explicitTrustees.alternate})` : ''}, without remuneration, invested prudently in scheduled bank deposits or government securities until said minor attains eighteen (18) years of age. Dealing with minor's immovable property shall strictly comply with ${guardianshipStatute}`
    : `No minor beneficiary receives an allocated bequest under this Will, and no separate Testamentary Trustee has been designated in this instrument. Should any beneficiary be a minor (under 18) when a bequest would otherwise vest or become distributable, administration of any minor's property shall require separate lawful arrangement and competent legal verification under applicable law until said minor attains eighteen (18) years of age. Dealing with any minor's immovable property shall strictly comply with ${guardianshipStatute}`;
  sec7Blocks.push(new TextBlock(minorityText, { fontSize: 7.6, lineHeight: 3.5, indent: 2, spacingAfter: 2 }));

  // Charitable Fallback
  sec7Blocks.push(new TextBlock("Ultimate Charitable Fallback Hierarchy:", { fontSize: 8.2, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 3.8, spacingAfter: 1.0 }));
  const fallbackText = "In the extraordinary event that all named beneficiaries and lineal descendants fail to survive the survival period, my entire net estate shall devolve upon: (1) Prime Minister's National Relief Fund (PMNRF), New Delhi; failing which (2) PM CARES Fund, New Delhi; failing which (3) Indian Red Cross Society; failing which (4) HelpAge India; to the absolute exclusion of intestacy.";
  sec7Blocks.push(new TextBlock(fallbackText, { fontSize: 7.6, lineHeight: 3.5, indent: 2, spacingAfter: 3.5 }));

  blockTree.push(new CompoundBlock(sec7Blocks, { isSplittable: true, spacingAfter: 4 }));

  // ──────────────────────────────────────────────────────────
  // ATOMIC EXECUTION BLOCK: SECTION VIII & ATTESTATION
  // Consolidated into non-splittable CompoundBlock (Zero Severance)
  // ──────────────────────────────────────────────────────────
  const executionChildren = [];

  // Section VIII Heading and Text
  executionChildren.push(createSectionHeader("SECTION VIII", "EXCLUSION OF UNINTENDED HEIRS & THIRD PARTIES", 15));
  const sec8Text = "Having fully provided for my beloved family in accordance with my judgment, I declare that no other relative, heir, or third party shall have any right, title, or interest whatsoever in my estate save as expressly bequeathed under this Will, to the maximum extent permitted by law.";
  executionChildren.push(new TextBlock(sec8Text, { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 4 }));

  // In Witness Whereof
  executionChildren.push(new TextBlock("IN WITNESS WHEREOF", { fontSize: 8.8, fontStyle: 'bold', textColor: [15, 23, 42], lineHeight: 4.0, spacingAfter: 1.5 }));
  const inWitText = `I, ${testatorUpper}, the Testator above named, have signed and set my hand and seal to this my Last Will and Testament, at ${executionPlace || "____________________"}, India, on this _____ day of ____________, 20____, in sound disposing mind and in the presence of the attesting witnesses whose signatures appear hereunder.`;
  executionChildren.push(new TextBlock(inWitText, { fontSize: 8.2, lineHeight: 3.8, spacingAfter: 5 }));

  // Testator Signature Block + Left Thumb Impression (LTI) Card
  const sigBoxBlock = new CustomRenderBlock(
    (guardedDoc, x, y, width) => {
      // Signature line on left
      guardedDoc.setDrawColor(15, 23, 42);
      guardedDoc.setLineWidth(0.3);
      guardedDoc.line(x, y + 10, x + 70, y + 10);

      guardedDoc.setFont("helvetica", "bold");
      guardedDoc.setFontSize(8.0);
      guardedDoc.setTextColor(15, 23, 42);
      guardedDoc.text("Signature / Seal of Testator", x, y + 14);

      guardedDoc.setFont("helvetica", "normal");
      guardedDoc.text(`Name: ${safeFullName}`, x, y + 18);

      // LTI Box on right
      const ltiW = 50;
      const ltiH = 22;
      const ltiX = x + width - ltiW;
      guardedDoc.setDrawColor(148, 163, 184);
      guardedDoc.setLineDashPattern([1.5, 1.5], 0);
      guardedDoc.rect(ltiX, y, ltiW, ltiH);
      guardedDoc.setLineDashPattern([], 0);

      guardedDoc.setFontSize(7.0);
      guardedDoc.setTextColor(100, 116, 139);
      guardedDoc.text("Left Thumb Impression (LTI)", ltiX + (ltiW / 2), y + 10, { align: "center" });
      guardedDoc.text("of Testator", ltiX + (ltiW / 2), y + 14, { align: "center" });
    },
    25,
    { spacingAfter: 4 }
  );
  executionChildren.push(sigBoxBlock);

  // Attestation Section Header
  executionChildren.push(new HeaderBlock('', "ATTESTATION BY TWO WITNESSES", {
    fontSize: 8.8,
    fontStyle: 'bold',
    textColor: [133, 93, 20],
    lineHeight: 4.2,
    divider: true,
    dividerColor: [226, 232, 240],
    spacingAfter: 3
  }));

  const witPreamble = "Signed, published, and declared by the Testator as and for their Last Will and Testament, in the presence of us, who at their request, in their presence, and in the presence of each other, all being present at the same time, have subscribed our names as attesting witnesses. The statutory requirements for execution and attestation must be complied with in the physical execution of this Will. Under Section 67 of the Indian Succession Act, 1925, a bequest to an attesting witness or that witness’s spouse is void to the extent provided by that section; this does not, by itself, state that the act of attestation is invalid.";
  executionChildren.push(new TextBlock(witPreamble, { fontSize: 7.8, lineHeight: 3.6, spacingAfter: 4 }));

  // Side-by-Side Dual Witness Signature Boxes
  const rawWitnesses = Array.isArray(willData.witnesses) ? willData.witnesses : [];
  const witnessBoxesBlock = new CustomRenderBlock(
    (guardedDoc, x, y, width) => {
      const boxW = (width - 6) / 2; // ~86mm
      const boxH = 39;

      guardedDoc.setDrawColor(148, 163, 184);
      guardedDoc.rect(x, y, boxW, boxH);
      guardedDoc.rect(x + boxW + 6, y, boxW, boxH);

      const drawWitnessBox = (label, witness, bx) => {
        const wName = witness && typeof witness.name === 'string' ? witness.name.trim() : '';
        const wAddr = witness && typeof witness.address === 'string' ? witness.address.trim() : '';

        guardedDoc.setFont("helvetica", "bold");
        guardedDoc.setFontSize(8.0);
        guardedDoc.setTextColor(133, 93, 20);
        guardedDoc.text(label, bx + 4, y + 4.5);

        guardedDoc.setFont("helvetica", "normal");
        guardedDoc.setFontSize(7.2);
        guardedDoc.setTextColor(15, 23, 42);
        guardedDoc.text("Signature: ____________________________________", bx + 4, y + 10);

        const maxTextW = boxW - 8;
        const nameLine = wName ? `Full Name: ${wName}` : "Full Name: ___________________________________";
        const nameLines = guardedDoc.splitTextToSize(nameLine, maxTextW);
        guardedDoc.text(nameLines[0], bx + 4, y + 15);
        if (nameLines.length > 1) {
          guardedDoc.text(nameLines.slice(1).join(' '), bx + 4, y + 18.2);
        }

        guardedDoc.text("S/o, D/o, W/o: ________________________________", bx + 4, y + 22);

        const addrLine = wAddr
          ? `Residential Address: ${wAddr}`
          : "Residential Address: __________________________";
        const addrLines = guardedDoc.splitTextToSize(addrLine, maxTextW);
        guardedDoc.text(addrLines[0], bx + 4, y + 27);
        if (addrLines.length > 1) {
          guardedDoc.text(addrLines.slice(1, 2)[0], bx + 4, y + 30.5);
        }
        guardedDoc.text("City / State / PIN: ____________________________", bx + 4, y + 35.5);
      };

      drawWitnessBox("WITNESS 1", rawWitnesses[0], x);
      drawWitnessBox("WITNESS 2", rawWitnesses[1], x + boxW + 6);
    },
    40,
    { spacingAfter: 0 }
  );
  executionChildren.push(witnessBoxesBlock);

  // Wrap all execution & attestation elements into non-splittable CompoundBlock
  const atomicExecutionCompound = new CompoundBlock(executionChildren, {
    isSplittable: false, // Ensures signature and witness blocks are never severed
    spacingAfter: 0
  });
  blockTree.push(atomicExecutionCompound);

  return blockTree;
}

/**
 * Main Dynamic Generator for English / Rest-of-India Will PDF.
 * Powered by Stage 4.2A pdfLayoutEngine.js.
 *
 * @param {Object} willData - Input will data model
 * @param {Object} [authContextOrOptions={}] - AuthContext object directly or options bag ({ authContext })
 * @returns {Promise<jsPDF>} - Resolves with decorated jsPDF document instance
 */
export async function generateEnglishWillPDFDynamic(willData = {}, authContextOrOptions = {}) {
  // Build a new normalized view; never mutate caller-owned willData or nested objects.
  const suppliedPersonal = willData?.personal && typeof willData.personal === 'object' ? willData.personal : {};
  const serverCtx = (authContextOrOptions && authContextOrOptions.claims)
    ? authContextOrOptions
    : (authContextOrOptions?.authContext || willData?.authenticatedServerContext || suppliedPersonal?.authenticatedServerContext || null);
  const renderData = {
    ...willData,
    personal: { ...suppliedPersonal, ...(serverCtx ? { authenticatedServerContext: serverCtx } : {}) },
    ...(serverCtx ? { authenticatedServerContext: serverCtx } : {})
  };

  // 1. Mandatory fail-closed pre-flight jurisdiction, residuary & minor-trustee validation
  const validatedJur = validateEnglishWillJurisdiction(renderData, authContextOrOptions);
  if (validatedJur && validatedJur.classificationMethod === 'ROI_SELF_DECLARATION') {
    renderData._roiSelfDeclActive = true;
  }
  validateEnglishResiduaryRequirement(renderData);
  validateEnglishMinorTrusteeRequirement(renderData);

  const p = renderData.personal || {};
  const safeFullName = (p.fullName || 'TESTATOR').trim();
  const testatorUpper = safeFullName.toUpperCase();

  // 2. Load jsPDF class across browser and Node.js environments
  let JsPDFClass;
  if (typeof globalThis !== 'undefined' && globalThis.window && globalThis.window.jspdf && globalThis.window.jspdf.jsPDF) {
    JsPDFClass = globalThis.window.jspdf.jsPDF;
  } else if (typeof window !== 'undefined' && window.jspdf && window.jspdf.jsPDF) {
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

  // 3. Layout engine configuration (A4 dimensions with exact margins)
  const config = {
    pageWidth: 210,
    pageHeight: 297,
    margins: { left: 16, right: 16, top: 16, bottom: 17 },
    contentWidth: 178, // 210 - 16 - 16
    contentTop: 18,
    contentBottom: 280,
    callbacks: {
      beforePageRender: (cbDoc, pageNumber, totalPages) => {
        // Watermark: unexecuted draft protection
        cbDoc.setFont("helvetica", "bold");
        cbDoc.setFontSize(7.0);
        cbDoc.setTextColor(148, 163, 184);
        cbDoc.text("DRAFT - UNEXECUTED TESTAMENTARY INSTRUMENT UNDER INDIAN SUCCESSION ACT, 1925", 105, 7.5, { align: "center" });

        // Running Document Header
        cbDoc.setFont("helvetica", "normal");
        cbDoc.setFontSize(6.8);
        cbDoc.setTextColor(100, 116, 139);
        cbDoc.text("SMARTWILL INDIA", 16, 11.5);
        cbDoc.text(`TESTATOR: ${testatorUpper}`, 210 - 16, 11.5, { align: "right" });

        cbDoc.setDrawColor(226, 232, 240);
        cbDoc.setLineWidth(0.2);
        cbDoc.line(16, 13, 210 - 16, 13);
      },
      afterPageRender: (cbDoc, pageNumber, totalPages, metrics) => {
        // Footer Divider Line
        cbDoc.setDrawColor(203, 213, 225);
        cbDoc.setLineWidth(0.2);
        cbDoc.line(16, 283, 210 - 16, 283);

        // Page Number & Initials
        cbDoc.setFontSize(7.2);
        cbDoc.setFont("helvetica", "normal");
        cbDoc.setTextColor(71, 85, 105);
        cbDoc.text(`Page ${pageNumber} of ${totalPages}`, 16, 287.5);
        cbDoc.text("Testator Initial: [ _______ ]", 105 - 20, 287.5);
        cbDoc.text("Witness 1 Initial: [ _______ ]   Witness 2 Initial: [ _______ ]", 210 - 16, 287.5, { align: "right" });

        // Statutory Footnote
        cbDoc.setFontSize(6.8);
        cbDoc.setTextColor(148, 163, 184);
        cbDoc.text("SmartWill India • Statutory Testamentary Instrument under Indian Succession Act, 1925", 105, 291.5, { align: "center" });
      }
    }
  };

  // 4. Construct declarative block tree & enforce fail-closed WinAnsi safeguards
  //    (mirrors Goa Section 333: pre-flight dynamic check + Layer 1 block tree + Layer 2 sink guard).
  assertWinAnsiDynamicText(renderData, { normalize: true });
  const blockTree = buildEnglishWillBlockTree(renderData, doc, config);
  sanitizeBlockTreeForWinAnsi(blockTree);

  // 5. Execute two-pass virtual measurement & concrete render under WinAnsi sink guard
  const renderResult = await withWinAnsiTextSinkGuard(doc, () => renderDocument(doc, config, blockTree));
  doc._smartwillLayoutResult = renderResult;

  // 6. Return decorated jsPDF instance (Preserving caller's download responsibilities)
  return doc;
}
