/**
 * SmartWill India — Stage 4 WP4.3 execution-readiness preflight.
 *
 * This validator is deliberately fail-closed. It consumes the canonical
 * persisted Will shape and the server-generated inheritance calculation.
 * It does not perform legal calculations or infer ownership from prose.
 */

const SUPPORTED_LEGAL_CLASSES = Object.freeze([
  'INDIVIDUAL_SOLE_OWNERSHIP',
  'SEPARATE_ANTENUPTIAL_ESTATE',
  'PARTITIONED_SPECIFIC_ALLOTMENT',
  'SEPARATE_ASSET_OUTSIDE_COMMUNITY',
  'COMMUNITY_ASSET_DISPOSED_TO_SPOUSE',
  'COMMUNITY_ASSET_NOTARIAL_CONSENT'
]);

// Percentages are expressed in percentage points. This tolerance only absorbs
// floating-point representation noise; it is not a legal ownership allowance.
const PERCENTAGE_TOLERANCE = 0.001;

function percentagesEqual(left, right) {
  return Math.abs(left - right) <= PERCENTAGE_TOLERANCE;
}

const { validateAssetAllocations, normalizeBeneficiaryId } = require('./assetAllocationValidator.cjs');

const RESTRICTED_LEGAL_CLASS = 'COMMUNITY_SPECIFIC_ASSET_RESTRICTED';
const KNOWN_ASSET_TYPES = new Set([
  'Bank Account / FD', 'Bank Account', 'Bank', 'Property / Land',
  'Mutual Funds / Stocks', 'Gold / Jewelry', 'Insurance Policy', 'Vehicle', 'Other Asset'
]);
const PRIMARY_TITLE_DOCUMENT_TYPES = new Set([
  'REGISTERED_SALE_DEED',
  'REGISTERED_PARTITION_DEED',
  'FINAL_INVENTORY_DECREE',
  'GOVERNMENT_GRANT',
  'REGISTERED_GIFT_DEED'
]);
const NON_GOA_AUTHORIZED_REGIMES = new Set([
  'HINDU',
  'CHRISTIAN_CIVIL',
  'PARSI',
  'MUSLIM_SUNNI',
  'MUSLIM_SHIA',
  'MUSLIM_SHARIAT_SEC3'
]);
const PLACEHOLDER_STRINGS = new Set(['n/a', 'na', 'none', 'null', 'undefined', 'tbd', 'test', 'sample', 'dummy']);
const TRUSTEE_PLACEHOLDER_RE = /^(?:nominated\s+trustee|testamentary\s+trustee|appointed\s+trustee|guardian|executor|tbd|n\/a|na|none|null|undefined|test|sample|dummy)$/i;
const MINOR_RELATION_RE = /\bminor\b|under\s*18|మైనర్|नाबालिग/i;
const IMMOVABLE_ASSET_RE = /\b(property|plot|land|flat|house|orchard|apartment|villa|commercial\s+shop)\b/i;

function failure(subCode, error, details = []) {
  return {
    isValid: false,
    code: 'ERR_EXECUTION_READINESS_FAILED',
    subCode,
    error,
    details
  };
}

function isPlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

// The live wizard currently uses positive safe-integer asset IDs. Historical
// drafts/tests may contain non-empty string IDs. Preserve type identity: 7
// and "7" are different IDs and must never be made equivalent by coercion.
function getAssetIdentity(value) {
  if (typeof value === 'string') {
    const normalized = value.trim();
    return normalized ? { key: `string:${normalized}`, type: 'string', value: normalized } : null;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return { key: `number:${value}`, type: 'number', value };
  }
  return null;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isImmovableAsset(asset) {
  // `type` is the canonical category emitted by the wizard. Do not rely on
  // free-text descriptions to classify an asset as movable/immovable.
  return asset.type === 'Property / Land';
}

function isSubstantiveString(value) {
  return isNonEmptyString(value) && !PLACEHOLDER_STRINGS.has(value.trim().toLowerCase());
}

function computeWholeYearsBetweenIsoDates(dobIso, refIso) {
  const [dy, dm, dd] = dobIso.split('-').map(Number);
  const [ry, rm, rd] = refIso.split('-').map(Number);
  let age = ry - dy;
  if (rm < dm || (rm === dm && rd < dd)) age -= 1;
  return age;
}

function parsePositiveAssetValue(rawValue) {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue > 0 ? rawValue : null;
  }
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) && num > 0 ? num : null;
  }
  return null;
}

function parseStrictNonNegativeAge(rawAge) {
  if (typeof rawAge === 'number') {
    return Number.isInteger(rawAge) && rawAge >= 0 ? rawAge : null;
  }
  if (typeof rawAge === 'string') {
    const trimmed = rawAge.trim();
    if (!/^\d{1,3}$/.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isInteger(num) && num >= 0 ? num : null;
  }
  return null;
}

function validateImmovableTitleParticulars(asset, index, requireAllFields = true) {
  const details = isPlainRecord(asset.details) ? asset.details : {};
  const titleDocType = details.titleDocType ?? asset.titleDocType;
  const registrationNumber = details.registrationNumber ?? asset.registrationNumber;
  const subRegistrarOffice = details.subRegistrarOffice ?? asset.subRegistrarOffice;
  const registrationDate = details.registrationDate ?? asset.registrationDate;
  const surveyNo = details.surveyNo ?? asset.surveyNo;

  const rawDesc = `${asset.desc || asset.description || ''} ${asset.type || ''}`.toLowerCase();
  const isInheritedOrAncestral = Boolean(asset.isInherited || details.isInherited || /\bancestral\b/i.test(rawDesc));
  const hasRegisteredPartition = Boolean(
    details.hasPartitionDeed ||
    asset.hasRegisteredPartitionDeed ||
    titleDocType === 'REGISTERED_PARTITION_DEED' ||
    titleDocType === 'FINAL_INVENTORY_DECREE'
  );
  if (asset.isPartitioned === false || (isInheritedOrAncestral && !hasRegisteredPartition)) {
    return failure('ERR_UNPARTITIONED_INHERITANCE',
      `Immovable asset at index ${index} cannot be specifically bequeathed without a verified registered partition.`,
      [{ field: `assets[${index}].isPartitioned` }]);
  }

  const missing = [];
  if (!PRIMARY_TITLE_DOCUMENT_TYPES.has(titleDocType)) missing.push('titleDocType');
  if (!isNonEmptyString(registrationNumber)) missing.push('registrationNumber');
  if (!isNonEmptyString(subRegistrarOffice)) missing.push('subRegistrarOffice');
  if (!isValidIsoDate(registrationDate)) missing.push('registrationDate');
  if (requireAllFields && !isNonEmptyString(surveyNo)) missing.push('surveyNo');

  if (missing.length) {
    return failure('ERR_INCOMPLETE_TITLE_PARTICULARS',
      `Immovable asset at index ${index} is missing complete registered title particulars: ${missing.join(', ')}.`,
      [{ field: `assets[${index}]`, missingFields: missing }]);
  }
  return null;
}


function validateExecutionReadiness(willData, calculation, options = {}) {
  if (!isPlainRecord(willData)) {
    return failure('ERR_INVALID_WILL_DATA', 'Persisted Will data must be a plain object.', [
      { field: 'willData', issue: 'Expected a plain object' }
    ]);
  }

  if (
    options.purpose === 'DRAFT_PREVIEW' ||
    options.isProvisional === true ||
    willData.purpose === 'DRAFT_PREVIEW' ||
    willData.isProvisional === true ||
    (isPlainRecord(calculation) && (calculation.purpose === 'DRAFT_PREVIEW' || calculation.isProvisional === true))
  ) {
    return failure('ERR_DRAFT_PREVIEW_CANNOT_BE_ISSUED',
      'Document generation is not permitted for draft previews. An execution-ready Will requires an authoritative evaluation.',
      [{ field: 'purpose', issue: 'Draft preview cannot be issued' }]);
  }

  // Gate 1 — WP2.1B canonical collation contract. Do not use alias fields.
  if (willData.collations !== undefined && !Array.isArray(willData.collations)) {
    return failure('ERR_MALFORMED_COLLATION_DECLARATION',
      'Collations must be an array when provided.',
      [{ field: 'collations', issue: 'Expected array' }]);
  }
  const collations = willData.collations === undefined ? [] : willData.collations;
  if (collations.length > 0) {
    return failure(willData.hasNoCollationsDeclared === true
      ? 'ERR_CONTRADICTORY_COLLATION_DECLARATION'
      : 'ERR_POSITIVE_COLLATIONS_BLOCKED',
    'Positive Section 97 collations require qualified advocate inventory review and cannot be issued through automated self-service.',
    [{ field: 'collations', count: collations.length }]);
  }
  if (willData.hasNoCollationsDeclared !== true) {
    return failure('ERR_INCOMPLETE_COLLATION_DECLARATION',
      'Affirmative hasNoCollationsDeclared === true is mandatory for automated execution.',
      [{ field: 'hasNoCollationsDeclared', issue: 'Must be strictly true' }]);
  }

  // Gate 2 — canonical Section 89 declaration; positive gifts remain counsel-gated.
  if (willData.lifetimeGifts !== undefined && !Array.isArray(willData.lifetimeGifts)) {
    return failure('ERR_MALFORMED_LIFETIME_GIFT_DECLARATION',
      'Lifetime gifts must be an array when provided.',
      [{ field: 'lifetimeGifts', issue: 'Expected array' }]);
  }
  const lifetimeGifts = willData.lifetimeGifts === undefined ? [] : willData.lifetimeGifts;
  if (lifetimeGifts.length > 0) {
    return failure(willData.hasNoLifetimeGiftsDeclared === true
      ? 'ERR_CONTRADICTORY_LIFETIME_GIFT_DECLARATION'
      : 'ERR_LIFETIME_GIFTS_BLOCKED',
    'Lifetime gifts under Section 89 require valuation and qualified counsel review; automated self-service issuance is blocked.',
    [{ field: 'lifetimeGifts', count: lifetimeGifts.length }]);
  }
  if (willData.hasNoLifetimeGiftsDeclared !== true) {
    return failure('ERR_INCOMPLETE_LIFETIME_GIFT_DECLARATION',
      'Affirmative hasNoLifetimeGiftsDeclared === true is mandatory for automated execution.',
      [{ field: 'hasNoLifetimeGiftsDeclared', issue: 'Must be strictly true' }]);
  }

  // Gate 3 — authoritative server calculation.
  if (!isPlainRecord(calculation)) {
    return failure('ERR_MISSING_AUTHORITATIVE_CALCULATION',
      'Authoritative inheritance calculation object is missing or invalid.',
      [{ field: 'calculation', issue: 'Expected a plain object' }]);
  }
  if (calculation.status !== 'COMPLIANT' || calculation.mathematicalStatus !== 'COMPLIANT' ||
      calculation.requiresCounselVerification === true) {
    const code = calculation.status === 'ESTATE_INSOLVENT'
      ? 'ERR_CALCULATION_ESTATE_INSOLVENT'
      : calculation.requiresCounselVerification === true
        ? 'ERR_CALCULATION_REQUIRES_COUNSEL'
        : 'ERR_CALCULATION_NOT_COMPLIANT';
    return failure(code,
      `Inheritance calculation is not execution-compliant (status: ${String(calculation.status)}).`,
      [{ field: 'calculation.status', status: calculation.status, mathematicalStatus: calculation.mathematicalStatus }]);
  }

  // WP4.3 SECURITY HOLD: client declarations cannot establish matrimonial facts.
  // This object must be produced by the server-side inheritance calculation,
  // never copied from willData.matrimonial, personal fields, or client flags.
  // Until the evidence-backed server contract is implemented, fail closed.
  const matrimonialDetermination = calculation.matrimonialDetermination;
  const hasServerMatrimonialDetermination = isPlainRecord(matrimonialDetermination) &&
    matrimonialDetermination.authority === 'SERVER_AUTHORITATIVE' &&
    matrimonialDetermination.status === 'VERIFIED' &&
    typeof matrimonialDetermination.determinationId === 'string' &&
    matrimonialDetermination.determinationId.trim().length > 0 &&
    typeof matrimonialDetermination.verifiedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T/.test(matrimonialDetermination.verifiedAt) &&
    Array.isArray(matrimonialDetermination.evidenceRefs) &&
    matrimonialDetermination.evidenceRefs.length > 0 &&
    matrimonialDetermination.evidenceRefs.every(ref =>
      isPlainRecord(ref) &&
      typeof ref.evidenceId === 'string' && ref.evidenceId.trim().length > 0 &&
      typeof ref.verificationId === 'string' && ref.verificationId.trim().length > 0
    );

  if (!hasServerMatrimonialDetermination) {
    return failure('ERR_MATRIMONIAL_DETERMINATION_MISSING',
      'Execution-ready generation is blocked because no server-authoritative, evidence-backed matrimonial determination is available. Client declarations and document references cannot establish matrimonial ownership or prior-marriage partition.',
      [{ field: 'calculation.matrimonialDetermination', issue: 'Missing or unverified server determination' }]);
  }

  if (!Array.isArray(willData.assets) || willData.assets.length === 0) {
    return failure('ERR_DECLARED_ASSETS_MISSING',
      'At least one valid declared asset is required; missing, malformed and empty asset collections cannot be issued.',
      [{ field: 'assets', issue: 'Expected a non-empty array' }]);
  }
  if (!Array.isArray(calculation.itemizedAssets) || calculation.itemizedAssets.length === 0) {
    return failure('ERR_CALCULATION_ITEMIZED_ASSETS_MISSING',
      'The authoritative calculation must contain a non-empty itemizedAssets array.',
      [{ field: 'calculation.itemizedAssets', issue: 'Expected a non-empty array' }]);
  }

  // Gate 4 — exact, type-preserving 1:1 identity mapping.
  const declaredById = new Map();
  for (let index = 0; index < willData.assets.length; index += 1) {
    const asset = willData.assets[index];
    if (!isPlainRecord(asset)) {
      return failure('ERR_DECLARED_ASSET_INVALID',
        `Declared asset at index ${index} must be a plain object.`,
        [{ field: `assets[${index}]`, issue: 'Invalid asset record' }]);
    }
    const identity = getAssetIdentity(asset.id);
    if (!identity) {
      return failure('ERR_ASSET_ID_INVALID',
        `Declared asset at index ${index} must have a positive safe-integer ID or a non-empty string ID.`,
        [{ field: `assets[${index}].id`, value: asset.id }]);
    }
    if (declaredById.has(identity.key)) {
      return failure('ERR_DUPLICATE_DECLARED_ASSET_ID',
        `Declared asset ID at index ${index} is duplicated.`,
        [{ field: `assets[${index}].id`, value: asset.id }]);
    }
    declaredById.set(identity.key, { asset, identity, index });
  }

  const calculatedById = new Map();
  for (let index = 0; index < calculation.itemizedAssets.length; index += 1) {
    const calculated = calculation.itemizedAssets[index];
    if (!isPlainRecord(calculated)) {
      return failure('ERR_CALCULATED_ASSET_INVALID',
        `Calculated asset at index ${index} must be a plain object.`,
        [{ field: `itemizedAssets[${index}]`, issue: 'Invalid calculated record' }]);
    }
    const identity = getAssetIdentity(calculated.id);
    if (!identity) {
      return failure('ERR_CALCULATED_ASSET_ID_INVALID',
        `Calculated asset at index ${index} has an invalid ID.`,
        [{ field: `itemizedAssets[${index}].id`, value: calculated.id }]);
    }
    if (calculatedById.has(identity.key)) {
      return failure('ERR_DUPLICATE_CALCULATED_ASSET_ID',
        `Calculated asset ID at index ${index} is duplicated.`,
        [{ field: `itemizedAssets[${index}].id`, value: calculated.id }]);
    }
    calculatedById.set(identity.key, calculated);
  }

  for (const [key, declared] of declaredById) {
    if (!calculatedById.has(key)) {
      return failure('ERR_ASSET_CALCULATION_UNRESOLVED',
        `Declared asset at index ${declared.index} has no exact-type authoritative calculation match.`,
        [{ field: `assets[${declared.index}].id`, value: declared.asset.id }]);
    }
  }
  for (const [key, calculated] of calculatedById) {
    if (!declaredById.has(key)) {
      return failure('ERR_EXTRA_CALCULATED_ASSET',
        'The authoritative calculation contains an asset not present in the persisted Will.',
        [{ field: 'calculation.itemizedAssets', value: calculated.id }]);
    }
  }
  if (declaredById.size !== calculatedById.size) {
    return failure('ERR_CALCULATION_ASSET_COUNT_MISMATCH',
      'Declared and calculated asset counts do not match.', []);
  }

  // Gate 5 — authoritative classification and calculated disposable interest.
  for (const [key, declared] of declaredById) {
    const { asset, index } = declared;
    const calculated = calculatedById.get(key);

    if (typeof asset.type !== 'string' || !KNOWN_ASSET_TYPES.has(asset.type)) {
      return failure('ERR_ASSET_TYPE_UNSUPPORTED',
        `Asset at index ${index} has no recognized canonical wizard category.`,
        [{ field: `assets[${index}].type`, value: asset.type }]);
    }
    // The generic Other Asset category does not distinguish movable from
    // immovable property. It cannot safely pass an execution preflight.
    if (asset.type === 'Other Asset') {
      return failure('ERR_ASSET_TYPE_CLASSIFICATION_UNRESOLVED',
        `Asset at index ${index} uses the ambiguous Other Asset category. Reclassify it into a supported specific category before issuance.`,
        [{ field: `assets[${index}].type`, value: asset.type }]);
    }

    const legalClass = calculated.legalClass;

    if (legalClass === RESTRICTED_LEGAL_CLASS) {
      return failure('ERR_ASSET_DISPOSITION_PROHIBITED',
        `Asset at index ${index} is restricted under Section 219 and cannot be included in automated specific disposition.`,
        [{ field: `assets[${index}]`, legalClass }]);
    }
    if (typeof legalClass !== 'string' || !SUPPORTED_LEGAL_CLASSES.includes(legalClass)) {
      return failure('ERR_UNSUPPORTED_LEGAL_CLASS',
        `Asset at index ${index} has an unsupported or unverified legal classification.`,
        [{ field: `assets[${index}]`, legalClass }]);
    }

    // The frozen calculator's testatorPercentage is actually its calculated
    // disposablePercentage. It is NOT evidence of the underlying title share.
    if (typeof calculated.testatorPercentage !== 'number' ||
        !Number.isFinite(calculated.testatorPercentage) ||
        calculated.testatorPercentage <= 0 || calculated.testatorPercentage > 100) {
      return failure('ERR_INVALID_DISPOSABLE_PERCENTAGE',
        `Asset at index ${index} has no positive, finite calculated disposable interest.`,
        [{ field: `itemizedAssets[${index}].testatorPercentage`, value: calculated.testatorPercentage }]);
    }

    // Require an explicit underlying ownership declaration separately from
    // the calculator's disposable percentage. This declaration is not
    // documentary proof of title; the current frozen serializer does not
    // persist this field, so existing records fail closed until the ownership
    // capture/persistence contract is formally revised.
    if (typeof asset.ownershipPercentage !== 'number' ||
        !Number.isFinite(asset.ownershipPercentage) ||
        asset.ownershipPercentage < 0 || asset.ownershipPercentage > 100) {
      return failure('ERR_UNDERLYING_OWNERSHIP_UNVERIFIED',
        `Asset at index ${index} lacks a valid separately declared underlying ownership percentage.`,
        [{ field: `assets[${index}].ownershipPercentage`, value: asset.ownershipPercentage }]);
    }
    if (asset.ownershipPercentage === 0) {
      return failure('ERR_ZERO_DECLARED_OWNERSHIP',
        `Asset at index ${index} declares zero underlying ownership.`,
        [{ field: `assets[${index}].ownershipPercentage`, value: 0 }]);
    }

    // Invariant A: the server-calculated disposable interest cannot exceed
    // the separately declared underlying ownership interest.
    if (calculated.testatorPercentage > asset.ownershipPercentage + PERCENTAGE_TOLERANCE) {
      return failure('ERR_DISPOSABLE_EXCEEDS_OWNERSHIP',
        `Asset at index ${index}: calculated disposable percentage (${calculated.testatorPercentage}%) exceeds declared underlying ownership percentage (${asset.ownershipPercentage}%).`,
        [{ field: `assets[${index}].ownershipPercentage`, declared: asset.ownershipPercentage,
          calculated: calculated.testatorPercentage }]);
    }

    // Invariant B: this classification is emitted for unmarried testators by
    // the frozen calculator as a 100% result. Fractional declared co-ownership
    // is not modelled by that calculator and must not pass execution readiness.
    if (legalClass === 'INDIVIDUAL_SOLE_OWNERSHIP' &&
        !percentagesEqual(asset.ownershipPercentage, 100)) {
      return failure('ERR_SOLE_OWNERSHIP_MISMATCH',
        `Asset at index ${index}: INDIVIDUAL_SOLE_OWNERSHIP requires a declared 100% ownership interest; fractional co-ownership is not supported for automated issuance.`,
        [{ field: `assets[${index}].ownershipPercentage`, value: asset.ownershipPercentage, legalClass }]);
    }

    // Invariant C: the frozen calculator directly derives disposable interest
    // from ownershipPercentage for these two Section 219(b) classes. Require
    // exact agreement within floating-point tolerance.
    if ((legalClass === 'SEPARATE_ANTENUPTIAL_ESTATE' ||
         legalClass === 'SEPARATE_ASSET_OUTSIDE_COMMUNITY') &&
        !percentagesEqual(calculated.testatorPercentage, asset.ownershipPercentage)) {
      return failure('ERR_OWNERSHIP_CALCULATION_MISMATCH',
        `Asset at index ${index}: declared ownership (${asset.ownershipPercentage}%) does not match the calculated disposable percentage (${calculated.testatorPercentage}%).`,
        [{ field: `assets[${index}].ownershipPercentage`, declared: asset.ownershipPercentage,
          calculated: calculated.testatorPercentage, legalClass }]);
    }

    if (typeof calculated.testatorValue !== 'number' ||
        !Number.isFinite(calculated.testatorValue) || calculated.testatorValue < 0) {
      return failure('ERR_INVALID_CALCULATED_VALUE',
        `Asset at index ${index} has an invalid calculated disposable value.`,
        [{ field: `itemizedAssets[${index}].testatorValue`, value: calculated.testatorValue }]);
    }

    // Canonical category comes from the wizard's controlled asset.type field.
    // Free-text descriptions cannot turn an ambiguous category into a known one.
    if (asset.type === 'Property / Land') {
      const details = isPlainRecord(asset.details) ? asset.details : {};
      const titleDocType = details.titleDocType ?? asset.titleDocType;
      const registrationNumber = details.registrationNumber ?? asset.registrationNumber;
      const subRegistrarOffice = details.subRegistrarOffice ?? asset.subRegistrarOffice;
      const registrationDate = details.registrationDate ?? asset.registrationDate;
      const surveyNo = details.surveyNo ?? asset.surveyNo;
      const missing = [];

      if (!PRIMARY_TITLE_DOCUMENT_TYPES.has(titleDocType)) missing.push('titleDocType');
      if (!isNonEmptyString(registrationNumber)) missing.push('registrationNumber');
      if (!isNonEmptyString(subRegistrarOffice)) missing.push('subRegistrarOffice');
      if (!isValidIsoDate(registrationDate)) missing.push('registrationDate');
      if (!isNonEmptyString(surveyNo)) missing.push('surveyNo');

      if (missing.length) {
        return failure('ERR_INCOMPLETE_TITLE_PARTICULARS',
          `Immovable asset at index ${index} is missing complete registered title particulars: ${missing.join(', ')}.`,
          [{ field: `assets[${index}]`, missingFields: missing }]);
      }
    }
  }

  return { isValid: true, code: null, subCode: null, error: null, details: [] };
}

function validateNonGoaTestatorAndDomicile(willData, options) {
  const personal = willData.personal;
  if (!isPlainRecord(personal) || !isSubstantiveString(personal.fullName)) {
    return failure('ERR_MISSING_TESTATOR_PARTICULARS',
      'Testator full name is mandatory for Rest-of-India English Will generation.',
      [{ field: 'personal.fullName', issue: 'Must be a valid non-placeholder string' }]);
  }

  if (personal.soundMind === false || personal.isSoundMind === false ||
      personal.contractCompetent === false || personal.isMinor === true) {
    return failure('ERR_TESTATOR_LACKS_TESTAMENTARY_CAPACITY',
      'Testator fails statutory testamentary capacity or soundness of mind prerequisites under Section 59 of the Indian Succession Act, 1925.',
      [{ field: 'personal', issue: 'Testamentary incapacity declared' }]);
  }

  if (!isValidIsoDate(personal.dob)) {
    return failure('ERR_INVALID_TESTATOR_DOB',
      'Valid testator date of birth (YYYY-MM-DD) is mandatory for Rest-of-India English Will generation.',
      [{ field: 'personal.dob', value: personal.dob }]);
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const evalDateIso = isValidIsoDate(options.referenceDate) ? options.referenceDate : todayIso;
  if (personal.dob > evalDateIso) {
    return failure('ERR_INVALID_TESTATOR_DOB',
      'Testator date of birth cannot be in the future.',
      [{ field: 'personal.dob', value: personal.dob, evalDateIso }]);
  }

  if (personal.willExecutionDate !== undefined && personal.willExecutionDate !== null && personal.willExecutionDate !== '') {
    if (!isValidIsoDate(personal.willExecutionDate) ||
        personal.willExecutionDate > evalDateIso ||
        personal.willExecutionDate < personal.dob) {
      return failure('ERR_MISSING_OR_INVALID_EXECUTION_DATE',
        'Will execution date must be a valid ISO date (YYYY-MM-DD) between testator DOB and evaluation date; future execution dates are rejected.',
        [{ field: 'personal.willExecutionDate', value: personal.willExecutionDate, evalDateIso }]);
    }
    if (computeWholeYearsBetweenIsoDates(personal.dob, personal.willExecutionDate) < 18) {
      return failure('ERR_TESTATOR_MINOR_INCOMPETENT',
        'Testator must be at least 18 years of age at the Will execution date under Section 59 of the Indian Succession Act, 1925.',
        [{ field: 'personal.dob', referenceDate: personal.willExecutionDate }]);
    }
  }

  // Always enforce testator capacity (>= 18) as of current evaluation date, independent of willExecutionDate.
  if (computeWholeYearsBetweenIsoDates(personal.dob, evalDateIso) < 18) {
    return failure('ERR_TESTATOR_MINOR_INCOMPETENT',
      'Testator must be at least 18 years of age under Section 59 of the Indian Succession Act, 1925.',
      [{ field: 'personal.dob', referenceDate: evalDateIso }]);
  }

  if (!isNonEmptyString(personal.addressCity) || !isNonEmptyString(personal.addressState)) {
    return failure('ERR_MISSING_TESTATOR_ADDRESS',
      'Testator addressCity and addressState are mandatory for Rest-of-India English Will generation.',
      [{ field: 'personal.address', missingFields: ['addressCity', 'addressState'] }]);
  }

  if (personal.parentsPortugueseRegime === true && personal.parentsRestOfIndiaGoverned !== true) {
    return failure('ERR_JURISDICTION_REGIME_CONTRADICTION',
      'Will data contains unresolved Goa Portuguese Civil Code parental lineage markers that contradict GOA_NOT_APPLICABLE.',
      [{ field: 'personal.parentsPortugueseRegime', value: true }]);
  }

  return null;
}

function validateNonGoaPersonalLawBoundary(willData, options) {
  const personal = willData.personal;
  const personalLaw = options.personalLaw;
  const requirePersonalLaw = options.requirePersonalLaw !== false;

  if (requirePersonalLaw) {
    if (!isPlainRecord(personalLaw) || !isNonEmptyString(personalLaw.regime)) {
      return failure('ERR_PERSONAL_LAW_REVIEW_REQUIRED',
        'Authoritative personal law classification is mandatory for Rest-of-India English Will issuance.',
        [{ field: 'personalLaw', issue: 'Missing authoritative personal law classification' }]);
    }
    if (personalLaw.regime === 'GOA_UCC') {
      return failure('ERR_JURISDICTION_REGIME_CONTRADICTION',
        'Personal law regime GOA_UCC cannot be issued as a Rest-of-India English Will.',
        [{ field: 'personalLaw.regime', value: personalLaw.regime }]);
    }
    if (personalLaw.requiresLegalReview === true ||
        personalLaw.regime === 'LEGAL_REVIEW_REQUIRED' ||
        (Array.isArray(personalLaw.blockers) && personalLaw.blockers.length > 0) ||
        !NON_GOA_AUTHORIZED_REGIMES.has(personalLaw.regime)) {
      return failure('ERR_PERSONAL_LAW_REVIEW_REQUIRED',
        'Testator personal law regime requires independent advocate review and cannot proceed to automated issuance.',
        [{ field: 'personalLaw.regime', value: personalLaw.regime }]);
    }
  }

  const isSMA = personal.marriageRegime === 'SPECIAL_MARRIAGE_ACT_1954' ||
    personal.isSpecialMarriageAct === true ||
    personal.marriageAct === 'SPECIAL_MARRIAGE_ACT';
  if (personal.civilMarriage === true && !isSMA) {
    return failure('ERR_CIVIL_MARRIAGE_REGIME_UNCONFIRMED',
      'Generic civil marriage declaration without explicit Special Marriage Act, 1954 verification cannot proceed.',
      [{ field: 'personal.civilMarriage', value: true }]);
  }
  if (!isSMA && personal.isSpecialMarriageAct !== false) {
    return failure('ERR_V1_SMA_ANSWER_REQUIRED',
      'Please answer the Special Marriage Act, 1954 question in Step 1 (Yes or No) before proceeding.',
      [{ field: 'personal.isSpecialMarriageAct', value: personal.isSpecialMarriageAct ?? null }]);
  }
  if (!isNonEmptyString(personal.religion) && !isSMA) {
    return failure('ERR_MISSING_PERSONAL_LAW_DECLARATION',
      'Testator religion or verified Special Marriage Act, 1954 declaration is required.',
      [{ field: 'personal.religion' }]);
  }

  const regime = personalLaw && personalLaw.regime ? personalLaw.regime : null;
  const relLower = (personal.religion || '').trim().toLowerCase();

  if (regime === 'HINDU') {
    if (!/hindu|buddhist|buddhism|jain|sikh/i.test(relLower)) {
      return failure('ERR_PERSONAL_LAW_REGIME_MISMATCH',
        'Declared religion contradicts HINDU statutory regime.',
        [{ field: 'personal.religion', regime }]);
    }
    const todayIsoHindu = new Date().toISOString().slice(0, 10);
    const evalDateIsoHindu = isValidIsoDate(options.referenceDate) ? options.referenceDate : todayIsoHindu;
    if (!isValidIsoDate(personal.willExecutionDate) ||
        personal.willExecutionDate < '1870-09-01' ||
        personal.willExecutionDate > evalDateIsoHindu) {
      return failure('ERR_MISSING_OR_INVALID_EXECUTION_DATE',
        'Valid non-future ISO willExecutionDate on or after 1870-09-01 is required for Hindu/Buddhist/Jain/Sikh wills under Section 57.',
        [{ field: 'personal.willExecutionDate', value: personal.willExecutionDate, evalDateIso: evalDateIsoHindu }]);
    }
    const execPlace = personal.willExecutionPlace || personal.placeOfExecution || personal.historicalTerritoryCode;
    if (!isNonEmptyString(execPlace)) {
      return failure('ERR_MISSING_EXECUTION_PLACE',
        'willExecutionPlace (or verified historicalTerritoryCode) is required for Section 57 territorial determination.',
        [{ field: 'personal.willExecutionPlace' }]);
    }
    if (personal.isTerritoryAmbiguous === true) {
      return failure('ERR_TERRITORIAL_JURISDICTION_AMBIGUOUS',
        'Territorial boundary ambiguity blocks Section 57 automated issuance.',
        [{ field: 'personal.isTerritoryAmbiguous', value: true }]);
    }
    // Bind upstream authoritative Section 57(a)/(b)/(c) territorial determination derived by resolvePersonalLawRegime().
    if (requirePersonalLaw && (!isNonEmptyString(personalLaw.section57Clause) || personalLaw.scheduleIIIApplicable !== true)) {
      return failure('ERR_PERSONAL_LAW_REVIEW_REQUIRED',
        'Authoritative Section 57(a)/(b)/(c) territorial determination (section57Clause and scheduleIIIApplicable) must be derived and persisted for Hindu issuance.',
        [{ field: 'personalLaw.section57Clause', section57Clause: personalLaw.section57Clause || null, scheduleIIIApplicable: personalLaw.scheduleIIIApplicable === true }]);
    }
  } else if (regime === 'MUSLIM_SUNNI' || regime === 'MUSLIM_SHIA' || regime === 'MUSLIM_SHARIAT_SEC3') {
    if (!/muslim|islam/i.test(relLower)) {
      return failure('ERR_PERSONAL_LAW_REGIME_MISMATCH',
        'Declared religion contradicts Muslim Shariat statutory regime.',
        [{ field: 'personal.religion', regime }]);
    }
    const sect = (personal.sect || personal.subSect || '').trim().toLowerCase();
    if (!sect || /ismaili|bohra|dawoodi/i.test(sect)) {
      return failure('ERR_MUSLIM_SCHOOL_UNVERIFIED',
        'Recognized non-Ismaili/non-Bohra school of Muslim jurisprudence is mandatory.',
        [{ field: 'personal.sect', value: personal.sect || personal.subSect || null }]);
    }
    if (personal.shariatSec3Declaration !== true || !isPlainRecord(personal.shariatDeclarationRecord)) {
      return failure('ERR_SHARIAT_SEC3_DEFECTIVE',
        'Verified Shariat Act Section 3 declaration record is mandatory for Muslim testamentary issuance.',
        [{ field: 'personal.shariatSec3Declaration' }]);
    }
    if (personal.hasAgriculturalLand === true || personal.involvesAgriculturalLand === true) {
      return failure('ERR_AGRICULTURAL_LAND_SHARIAT_EXCLUSION',
        'Agricultural land is excluded from automated Section 2/Section 3 Shariat Act Will generation.',
        [{ field: 'personal.hasAgriculturalLand', value: true }]);
    }
    if (personalLaw.shariatApplicable === false) {
      return failure('ERR_SHARIAT_SEC3_DEFECTIVE',
        'Authoritative personalLaw record indicates Shariat Act applicability is false.',
        [{ field: 'personalLaw.shariatApplicable', value: false }]);
    }
  } else if (regime === 'CHRISTIAN_CIVIL') {
    if (!/christian|jewish|judaism/i.test(relLower) && !isSMA) {
      return failure('ERR_PERSONAL_LAW_REGIME_MISMATCH',
        'Declared religion contradicts CHRISTIAN_CIVIL / Special Marriage Act regime.',
        [{ field: 'personal.religion', regime }]);
    }
  } else if (regime === 'PARSI') {
    if (!/parsi|zoroastrian/i.test(relLower)) {
      return failure('ERR_PERSONAL_LAW_REGIME_MISMATCH',
        'Declared religion contradicts PARSI statutory regime.',
        [{ field: 'personal.religion', regime }]);
    }
  }

  return null;
}

function validateNonGoaAssetsAndTitles(willData, regime) {
  if (!Array.isArray(willData.assets) || willData.assets.length === 0) {
    return failure('ERR_DECLARED_ASSETS_MISSING',
      'At least one valid declared asset is required; empty asset collections cannot be issued.',
      [{ field: 'assets', issue: 'Expected a non-empty array' }]);
  }

  const seenAssetIds = new Set();
  const isMuslimRegime = regime === 'MUSLIM_SUNNI' || regime === 'MUSLIM_SHIA' || regime === 'MUSLIM_SHARIAT_SEC3';

  for (let index = 0; index < willData.assets.length; index += 1) {
    const asset = willData.assets[index];
    if (!isPlainRecord(asset)) {
      return failure('ERR_DECLARED_ASSET_INVALID',
        `Declared asset at index ${index} must be a plain object.`,
        [{ field: `assets[${index}]`, issue: 'Invalid asset record' }]);
    }
    const identity = getAssetIdentity(asset.id);
    if (!identity) {
      return failure('ERR_ASSET_ID_INVALID',
        `Declared asset at index ${index} must have a positive safe-integer ID or non-empty string ID.`,
        [{ field: `assets[${index}].id`, value: asset.id }]);
    }
    if (seenAssetIds.has(identity.key)) {
      return failure('ERR_DUPLICATE_DECLARED_ASSET_ID',
        `Declared asset ID at index ${index} is duplicated.`,
        [{ field: `assets[${index}].id`, value: asset.id }]);
    }
    seenAssetIds.add(identity.key);

    if (!isNonEmptyString(asset.type)) {
      return failure('ERR_DECLARED_ASSET_INVALID',
        `Declared asset at index ${index} must specify a valid asset type.`,
        [{ field: `assets[${index}].type`, value: asset.type }]);
    }
    const assetDesc = isNonEmptyString(asset.desc) ? asset.desc : asset.description;
    if (!isSubstantiveString(assetDesc)) {
      return failure('ERR_DECLARED_ASSET_DESC_MISSING',
        `Declared asset at index ${index} must provide a non-empty description.`,
        [{ field: `assets[${index}].desc` }]);
    }
    if (parsePositiveAssetValue(asset.value) === null) {
      return failure('ERR_ASSET_VALUE_INVALID',
        `Declared asset at index ${index} must carry a finite positive monetary value.`,
        [{ field: `assets[${index}].value`, value: asset.value }]);
    }
    if (asset.ownershipPercentage !== undefined &&
        (typeof asset.ownershipPercentage !== 'number' ||
         !Number.isFinite(asset.ownershipPercentage) ||
         asset.ownershipPercentage <= 0 ||
         asset.ownershipPercentage > 100)) {
      return failure('ERR_INVALID_OWNERSHIP_PERCENTAGE',
        `Declared asset at index ${index} has invalid ownershipPercentage '${asset.ownershipPercentage}'.`,
        [{ field: `assets[${index}].ownershipPercentage`, value: asset.ownershipPercentage }]);
    }

    const rawCombined = `${asset.type} ${assetDesc}`;
    if (isMuslimRegime && (asset.isAgricultural === true || /\bagricultur/i.test(rawCombined))) {
      return failure('ERR_AGRICULTURAL_LAND_SHARIAT_EXCLUSION',
        `Asset at index ${index} involves agricultural land excluded under Muslim Shariat automated Will rules.`,
        [{ field: `assets[${index}]` }]);
    }

    if (asset.type === 'Property / Land' || IMMOVABLE_ASSET_RE.test(rawCombined)) {
      const titleErr = validateImmovableTitleParticulars(asset, index, asset.type === 'Property / Land');
      if (titleErr) return titleErr;
    }
  }

  return null;
}

function isMinorBeneficiary(ben) {
  if (!isPlainRecord(ben)) return false;
  if (ben.isMinor === true) return true;
  if (ben.age !== undefined && ben.age !== null && ben.age !== '') {
    const parsedAge = parseStrictNonNegativeAge(ben.age);
    if (parsedAge !== null && parsedAge < 18) return true;
  }
  const rel = typeof ben.relation === 'string'
    ? ben.relation
    : (typeof ben.relationship === 'string' ? ben.relationship : '');
  return MINOR_RELATION_RE.test(rel);
}

function normalizeTrusteeComparisonName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function resolveExplicitTrusteesForValidation(willData) {
  if (!isPlainRecord(willData)) return { primary: '', alternate: '' };
  const trusteeData = isPlainRecord(willData.trustees)
    ? willData.trustees
    : (isPlainRecord(willData.trustee) ? willData.trustee : null);
  if (!trusteeData) return { primary: '', alternate: '' };

  let primary = '';
  for (const field of ['primaryName', 'primary', 'name']) {
    const val = trusteeData[field];
    if (typeof val === 'string' && val.trim()) {
      const trimmed = val.trim();
      if (!isSubstantiveString(trimmed) || TRUSTEE_PLACEHOLDER_RE.test(trimmed)) {
        primary = '';
      } else {
        primary = trimmed;
      }
      break;
    }
  }

  let alternate = '';
  for (const field of ['alternateName', 'alternate']) {
    const val = trusteeData[field];
    if (typeof val === 'string' && val.trim()) {
      const trimmed = val.trim();
      if (!isSubstantiveString(trimmed) || TRUSTEE_PLACEHOLDER_RE.test(trimmed)) {
        alternate = '';
      } else {
        alternate = trimmed;
      }
      break;
    }
  }

  return { primary, alternate };
}

function resolveExplicitPrimaryTrusteeName(willData) {
  return resolveExplicitTrusteesForValidation(willData).primary;
}

function findMinorBeneficiariesReceivingBequest(willData) {
  if (!isPlainRecord(willData) || !Array.isArray(willData.beneficiaries)) return [];
  const minorIds = new Set();
  for (const ben of willData.beneficiaries) {
    if (!isMinorBeneficiary(ben)) continue;
    const idKey = normalizeBeneficiaryId(ben.id);
    if (idKey) minorIds.add(idKey);
  }
  if (minorIds.size === 0) return [];

  const recipientIds = new Set();
  const collectAllocRows = (rows) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!isPlainRecord(row)) continue;
      const pct = Number(row.percentage);
      if (!Number.isFinite(pct) || pct <= 0) continue;
      const refId = normalizeBeneficiaryId(row.beneficiaryId);
      if (refId && minorIds.has(refId)) recipientIds.add(refId);
    }
  };

  if (Array.isArray(willData.assets)) {
    for (const asset of willData.assets) {
      if (isPlainRecord(asset)) collectAllocRows(asset.allocations);
    }
  }
  if (isPlainRecord(willData.residuary)) {
    collectAllocRows(willData.residuary.allocations);
  }
  return Array.from(recipientIds);
}

function validateNonGoaBeneficiariesAndResiduary(willData) {
  if (!Array.isArray(willData.beneficiaries) || willData.beneficiaries.length === 0) {
    return failure('ERR_BENEFICIARIES_REQUIRED',
      'At least one beneficiary is required for Rest-of-India English Will generation.',
      [{ field: 'beneficiaries', issue: 'Expected a non-empty array' }]);
  }

  const childMap = new Map();
  if (willData.familyStructure && Array.isArray(willData.familyStructure.children)) {
    for (const child of willData.familyStructure.children) {
      if (child && child.id !== undefined && child.id !== null) {
        childMap.set(String(child.id), child);
      }
    }
  }

  const beneficiaryKeys = new Set();
  let adultNonCharityCount = 0;

  for (let index = 0; index < willData.beneficiaries.length; index += 1) {
    const ben = willData.beneficiaries[index];
    if (!isPlainRecord(ben)) {
      return failure('ERR_BENEFICIARY_INVALID',
        `Beneficiary at index ${index} must be a plain object.`,
        [{ field: `beneficiaries[${index}]` }]);
    }
    const idKey = normalizeBeneficiaryId(ben.id);
    if (!idKey) {
      return failure('ERR_BENEFICIARY_ID_INVALID',
        `Beneficiary at index ${index} must have a valid identifier.`,
        [{ field: `beneficiaries[${index}].id`, value: ben.id }]);
    }
    if (beneficiaryKeys.has(idKey)) {
      return failure('ERR_DUPLICATE_BENEFICIARY_ID',
        `Duplicate beneficiary ID at index ${index}.`,
        [{ field: `beneficiaries[${index}].id`, value: ben.id }]);
    }
    beneficiaryKeys.add(idKey);

    if (!isSubstantiveString(ben.name)) {
      return failure('ERR_BENEFICIARY_NAME_MISSING',
        `Beneficiary at index ${index} must provide a valid non-empty name.`,
        [{ field: `beneficiaries[${index}].name` }]);
    }
    if (!isNonEmptyString(ben.relation)) {
      return failure('ERR_BENEFICIARY_RELATION_MISSING',
        `Beneficiary at index ${index} must specify relationship to testator.`,
        [{ field: `beneficiaries[${index}].relation` }]);
    }
    let parsedBenAge = null;
    if (ben.age !== undefined && ben.age !== '') {
      parsedBenAge = parseStrictNonNegativeAge(ben.age);
      if (parsedBenAge === null) {
        return failure('ERR_BENEFICIARY_INVALID',
          `Beneficiary at index ${index} has invalid age.`,
          [{ field: `beneficiaries[${index}].age`, value: ben.age }]);
      }
    }
    if (ben.relationshipCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD') {
      const parentChild = ben.representsChildId ? childMap.get(String(ben.representsChildId)) : null;
      if (!parentChild || parentChild.isDeceased !== true) {
        return failure('ERR_BENEFICIARY_REPRESENTATION_INVALID',
          `Grandchild beneficiary '${ben.name}' must reference a deceased child via representsChildId.`,
          [{ field: `beneficiaries[${index}].representsChildId`, value: ben.representsChildId || null }]);
      }
    }

    const relLower = ben.relation.toLowerCase();
    const isMinor = isMinorBeneficiary(ben);
    if (!isMinor && !relLower.includes('trust') && !relLower.includes('charity')) {
      adultNonCharityCount += 1;
    }
  }

  const allocationValidation = validateAssetAllocations(willData);
  if (!allocationValidation.ok) {
    return failure('ERR_INVALID_ASSET_ALLOCATIONS',
      allocationValidation.error || 'Every asset must be 100% allocated to declared beneficiaries.',
      [{ field: 'assets', issue: allocationValidation.error }]);
  }

  if (willData.residuary === undefined || willData.residuary === null) {
    return failure(
      'ERR_RESIDUARY_ALLOCATION_REQUIRED',
      'Explicit residuary estate allocations totaling exactly 100% are required for Rest-of-India English Will generation.',
      [{ field: 'residuary.allocations' }]
    );
  }
  if (!isPlainRecord(willData.residuary)) {
    return failure('ERR_RESIDUARY_MALFORMED',
      'Residuary configuration must be a plain object.',
      [{ field: 'residuary' }]);
  }
  if (!Array.isArray(willData.residuary.allocations) || willData.residuary.allocations.length === 0) {
    return failure(
      'ERR_RESIDUARY_ALLOCATION_REQUIRED',
      'Explicit residuary estate allocations totaling exactly 100% are required for Rest-of-India English Will generation.',
      [{ field: 'residuary.allocations' }]
    );
  }
  {
    let residuaryTotal = 0;
    const seenResiduaryIds = new Set();
    for (let i = 0; i < willData.residuary.allocations.length; i += 1) {
      const alloc = willData.residuary.allocations[i];
      const refId = isPlainRecord(alloc) ? normalizeBeneficiaryId(alloc.beneficiaryId) : null;
      const pct = isPlainRecord(alloc) && typeof alloc.percentage === 'number' ? alloc.percentage : NaN;
      if (!refId || !beneficiaryKeys.has(refId) || seenResiduaryIds.has(refId) ||
          !Number.isInteger(pct) || pct < 1 || pct > 100) {
        return failure('ERR_RESIDUARY_ALLOCATION_MISMATCH',
          `Residuary allocation at index ${i} must reference a unique existing beneficiary with a whole-number percentage (1-100).`,
          [{ field: `residuary.allocations[${i}]` }]);
      }
      seenResiduaryIds.add(refId);
      residuaryTotal += pct;
    }
    if (residuaryTotal !== 100) {
      return failure('ERR_RESIDUARY_ALLOCATION_MISMATCH',
        `Residuary allocations sum to ${residuaryTotal}%, which must equal exactly 100%.`,
        [{ field: 'residuary.allocations', total: residuaryTotal }]);
    }
  }

  const explicitTrustees = resolveExplicitTrusteesForValidation(willData);
  if (explicitTrustees.primary && explicitTrustees.alternate &&
      normalizeTrusteeComparisonName(explicitTrustees.primary) === normalizeTrusteeComparisonName(explicitTrustees.alternate)) {
    return failure(
      'ERR_TESTAMENTARY_TRUSTEE_INVALID',
      'Alternate Testamentary Trustee cannot be the same person as the Primary Testamentary Trustee.',
      [{ field: 'trustees.alternateName' }]
    );
  }

  const minorBequestRecipients = findMinorBeneficiariesReceivingBequest(willData);
  if (minorBequestRecipients.length > 0) {
    if (!explicitTrustees.primary) {
      return failure(
        'ERR_TESTAMENTARY_TRUSTEE_REQUIRED',
        'A minor beneficiary is allocated a bequest in this Will, which requires an expressly appointed Primary Testamentary Trustee (explicitly typed by the testator; not inferred from Guardian, Executor, or Spouse) and legal verification before an execution-ready PDF can be generated.',
        [{ field: 'trustees.primaryName', minorBeneficiaryIds: minorBequestRecipients }]
      );
    }
    const minorIdSet = new Set(minorBequestRecipients);
    const minorRecipientNames = new Set(
      (Array.isArray(willData.beneficiaries) ? willData.beneficiaries : [])
        .filter(ben => isPlainRecord(ben) && minorIdSet.has(normalizeBeneficiaryId(ben.id)))
        .map(ben => normalizeTrusteeComparisonName(ben.name))
        .filter(Boolean)
    );
    if (minorRecipientNames.has(normalizeTrusteeComparisonName(explicitTrustees.primary))) {
      return failure(
        'ERR_TESTAMENTARY_TRUSTEE_INVALID',
        'A minor beneficiary receiving a bequest cannot be appointed as Primary Testamentary Trustee.',
        [{ field: 'trustees.primaryName', minorBeneficiaryIds: minorBequestRecipients }]
      );
    }
    if (explicitTrustees.alternate &&
        minorRecipientNames.has(normalizeTrusteeComparisonName(explicitTrustees.alternate))) {
      return failure(
        'ERR_TESTAMENTARY_TRUSTEE_INVALID',
        'A minor beneficiary receiving a bequest cannot be appointed as Alternate Testamentary Trustee.',
        [{ field: 'trustees.alternateName', minorBeneficiaryIds: minorBequestRecipients }]
      );
    }
  }

  return null;
}

function validateNonGoaExecutorAndWitnesses(willData) {
  if (willData.executor !== undefined && willData.executor !== null) {
    if (!isPlainRecord(willData.executor)) {
      return failure('ERR_EXECUTOR_MALFORMED',
        'Executor record must be a plain object.',
        [{ field: 'executor' }]);
    }
    if (isNonEmptyString(willData.executor.name)) {
      if (willData.executor.name.trim().toLowerCase() === 'nominated executor') {
        return failure('ERR_EXECUTOR_PLACEHOLDER',
          'Placeholder executor name "Nominated Executor" is prohibited.',
          [{ field: 'executor.name' }]);
      }
      if (willData.executor.age !== undefined && willData.executor.age !== '') {
        const execAge = parseStrictNonNegativeAge(willData.executor.age);
        if (execAge === null || execAge < 18) {
          return failure('ERR_EXECUTOR_INCOMPETENT',
            'Named Executor must be at least 18 years of age.',
            [{ field: 'executor.age', value: willData.executor.age }]);
        }
      }
    }
  }

  if (willData.witnesses === undefined || willData.witnesses === null) {
    return failure('ERR_INSUFFICIENT_WITNESSES',
      'Section 63(c) of the Indian Succession Act, 1925 mandates at least two attesting witnesses for an execution-ready Will.',
      [{ field: 'witnesses', count: 0 }]);
  }
  if (!Array.isArray(willData.witnesses)) {
    return failure('ERR_WITNESSES_MALFORMED',
      'witnesses must be an array.',
      [{ field: 'witnesses' }]);
  }
  if (willData.witnesses.length < 2) {
    return failure('ERR_INSUFFICIENT_WITNESSES',
      'Section 63(c) of the Indian Succession Act, 1925 mandates at least two attesting witnesses for an execution-ready Will.',
      [{ field: 'witnesses', count: willData.witnesses.length }]);
  }
  const testatorLower = willData.personal.fullName.trim().toLowerCase();
  const seenWitnessNames = new Set();
  for (let i = 0; i < willData.witnesses.length; i += 1) {
    const w = willData.witnesses[i];
    if (!isPlainRecord(w) || !isSubstantiveString(w.name)) {
      return failure('ERR_WITNESSES_MALFORMED',
        `Witness at index ${i} must provide a valid non-empty non-placeholder name.`,
        [{ field: `witnesses[${i}]` }]);
    }
    const witLower = w.name.trim().toLowerCase();
    if (witLower === testatorLower) {
      return failure('ERR_TESTATOR_AS_WITNESS',
        'Testator cannot act as their own attesting witness under Section 63(c).',
        [{ field: `witnesses[${i}].name` }]);
    }
    if (seenWitnessNames.has(witLower)) {
      return failure('ERR_DUPLICATE_WITNESS',
        `Duplicate witness name at index ${i}; two distinct independent witnesses are required.`,
        [{ field: `witnesses[${i}].name` }]);
    }
    seenWitnessNames.add(witLower);
    if (w.age !== undefined && w.age !== null && w.age !== '') {
      const witAge = parseStrictNonNegativeAge(w.age);
      if (witAge === null || witAge < 18) {
        return failure('ERR_WITNESS_INCOMPETENT',
          `Witness at index ${i} must be an adult at least 18 years of age.`,
          [{ field: `witnesses[${i}].age`, value: w.age }]);
      }
    }
  }

  return null;
}

/**
 * Authoritative Rest-of-India English (`GOA_NOT_APPLICABLE`) execution-readiness validator.
 * Enforces regime-wide and regime-specific legal, asset, beneficiary, allocation,
 * residuary, executor, and witness invariants at both evaluation and issuance boundaries.
 */
function validateNonGoaExecutionReadiness(willData, options = {}) {
  if (!isPlainRecord(willData)) {
    return failure('ERR_INVALID_WILL_DATA', 'Persisted Will data must be a plain object.', [
      { field: 'willData', issue: 'Expected a plain object' }
    ]);
  }

  if (options.purpose === 'DRAFT_PREVIEW' ||
      options.isProvisional === true ||
      willData.purpose === 'DRAFT_PREVIEW' ||
      willData.isProvisional === true) {
    return failure('ERR_DRAFT_PREVIEW_CANNOT_BE_ISSUED',
      'Document generation is not permitted for draft previews. An execution-ready Will requires an authoritative evaluation.',
      [{ field: 'purpose', issue: 'Draft preview cannot be issued' }]);
  }

  if (options.jurisdictionStatus !== undefined && options.jurisdictionStatus !== 'GOA_NOT_APPLICABLE') {
    return failure('ERR_JURISDICTION_NOT_NON_GOA',
      `Non-Goa execution readiness requires canonical status 'GOA_NOT_APPLICABLE', received '${options.jurisdictionStatus}'.`,
      [{ field: 'jurisdictionStatus', value: options.jurisdictionStatus }]);
  }

  const testatorErr = validateNonGoaTestatorAndDomicile(willData, options);
  if (testatorErr) return testatorErr;

  const personalLawErr = validateNonGoaPersonalLawBoundary(willData, options);
  if (personalLawErr) return personalLawErr;

  const regime = options.personalLaw && options.personalLaw.regime ? options.personalLaw.regime : null;
  const assetsErr = validateNonGoaAssetsAndTitles(willData, regime);
  if (assetsErr) return assetsErr;

  const beneficiariesErr = validateNonGoaBeneficiariesAndResiduary(willData);
  if (beneficiariesErr) return beneficiariesErr;

  const execWitnessErr = validateNonGoaExecutorAndWitnesses(willData);
  if (execWitnessErr) return execWitnessErr;

  return { isValid: true, code: null, subCode: null, error: null, details: [] };
}

// api/ is a CommonJS package; expose statically discoverable named exports.
exports.validateExecutionReadiness = validateExecutionReadiness;
exports.validateNonGoaExecutionReadiness = validateNonGoaExecutionReadiness;
