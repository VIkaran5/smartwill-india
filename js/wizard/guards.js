/* Pure Side-Effect-Free Validation Guards for SmartWill Wizard
 * Returns structured validation result objects: { ok: boolean, code?: string, field?: string, meta?: object } */
import { isValidEmailFormat, getEmailTypoWarning, isValidIndianPhone, isValidIndianPincode } from '../utils/validators.js';
import { findCountry, validatePhone, cleanLocalPhone } from '../utils/countries.js';
import { isGoaDraftExemptFromNonGoaSections } from '../stage4/goaPersonalMetadata.js';
import { validateWillExecutionDetails } from '../legal/roiSelfDeclaration.js';
import { validateWitnesses } from '../legal/v1Support.js';

export const GUARD_ERROR_CODES = {
  MANDATORY_FIELDS_MISSING: 'MANDATORY_FIELDS_MISSING',
  INVALID_PHONE: 'INVALID_PHONE',
  INVALID_EMAIL: 'INVALID_EMAIL',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  EMAIL_ACCOUNT_MISMATCH: 'EMAIL_ACCOUNT_MISMATCH',
  EMAIL_TYPO_WARNING: 'EMAIL_TYPO_WARNING',
  INVALID_PINCODE: 'INVALID_PINCODE',
  PINCODE_NOT_FOUND: 'PINCODE_NOT_FOUND',
  INVALID_GOVT_ID_FORMAT: 'INVALID_GOVT_ID_FORMAT',
  BENEFICIARY_REQUIRED: 'BENEFICIARY_REQUIRED',
  BENEFICIARY_EMPTY_ROW: 'BENEFICIARY_EMPTY_ROW',
  BENEFICIARY_NAME_INVALID: 'BENEFICIARY_NAME_INVALID',
  BENEFICIARY_RELATION_INVALID: 'BENEFICIARY_RELATION_INVALID',
  BENEFICIARY_GUARDIAN_REQUIRED: 'BENEFICIARY_GUARDIAN_REQUIRED',
  BENEFICIARY_PHONE_INVALID: 'BENEFICIARY_PHONE_INVALID',
  BENEFICIARY_ID_INVALID: 'BENEFICIARY_ID_INVALID',
  BENEFICIARY_REPRESENTATION_INVALID: 'BENEFICIARY_REPRESENTATION_INVALID',
  BENEFICIARY_DUPLICATE: 'BENEFICIARY_DUPLICATE',
  ASSET_REQUIRED: 'ASSET_REQUIRED',
  ASSET_EMPTY_ROW: 'ASSET_EMPTY_ROW',
  INVALID_ASSET_LAST4: 'INVALID_ASSET_LAST4',
  INVALID_ASSET_VALUE: 'INVALID_ASSET_VALUE',
  INCOMPLETE_PROPERTY_DETAILS: 'INCOMPLETE_PROPERTY_DETAILS',
  INCOMPLETE_ASSET_IDENTIFIER: 'INCOMPLETE_ASSET_IDENTIFIER',
  ALLOCATION_INCOMPLETE: 'ALLOCATION_INCOMPLETE',
  INVALID_ALLOCATION_PERCENTAGE: 'INVALID_ALLOCATION_PERCENTAGE',
  INVALID_ALLOCATION_RECORD: 'INVALID_ALLOCATION_RECORD',
  ALLOCATION_BENEFICIARY_NOT_FOUND: 'ALLOCATION_BENEFICIARY_NOT_FOUND',
  DUPLICATE_ASSET_ALLOCATION: 'DUPLICATE_ASSET_ALLOCATION',
  DUPLICATE_BENEFICIARY_ID: 'DUPLICATE_BENEFICIARY_ID',
  EXCEEDS_MAX_BENEFICIARIES: 'EXCEEDS_MAX_BENEFICIARIES',
  DECLARATION_REQUIRED: 'DECLARATION_REQUIRED'
};

const VALID_ASSET_CATEGORIES = new Set([
  'Bank Account / FD',
  'Bank Account',
  'Bank',
  'Property / Land',
  'Mutual Funds / Stocks',
  'Gold / Jewelry',
  'Insurance Policy',
  'Vehicle',
  'Other Asset'
]);

const DEFAULT_CATEGORY_DESCS = new Set([
  'fill details above',
  'bank account / fd',
  'bank account',
  'bank',
  'gold & jewelry',
  'gold / jewelry',
  'residential flat / apartment',
  'property / land',
  'agricultural land',
  'commercial property',
  'car / 4-wheeler',
  'vehicle',
  'two-wheeler',
  'mutual funds / stocks',
  'term life insurance',
  'insurance policy',
  'other asset'
]);


/** Canonical identity key for existing numeric and string beneficiary IDs. */
export function normalizeBeneficiaryId(value) {
  if (typeof value === 'string') {
    const normalized = value.trim();
    return normalized.length > 0 ? normalized : null;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return String(value);
  }
  return null;
}

function validateAllocationRows(asset, assetIndex, beneficiariesById) {
  const allocations = asset.allocations;
  if (!Array.isArray(allocations) || allocations.length === 0) {
    return {
      ok: false,
      code: GUARD_ERROR_CODES.ALLOCATION_INCOMPLETE,
      field: 'allocations',
      meta: { assetId: asset.id, assetType: asset.type || 'Asset', totalPercentage: 0 }
    };
  }

  const seenBeneficiaries = new Set();
  let totalPercentage = 0;
  const allowedKeys = new Set([
    'beneficiaryId', 'percentage', 'isExemptFromReduction', 'reductionPriorityOrder'
  ]);

  for (let rowIndex = 0; rowIndex < allocations.length; rowIndex += 1) {
    const allocation = allocations[rowIndex];
    if (!allocation || typeof allocation !== 'object' || Array.isArray(allocation)) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD,
        field: 'allocations',
        meta: { assetId: asset.id, assetIndex, rowIndex }
      };
    }

    if (Object.keys(allocation).some(key => !allowedKeys.has(key))) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD,
        field: 'allocations',
        meta: { assetId: asset.id, assetIndex, rowIndex, reason: 'UNKNOWN_ALLOCATION_FIELD' }
      };
    }

    const beneficiaryId = normalizeBeneficiaryId(allocation.beneficiaryId);
    if (!beneficiaryId) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD,
        field: 'beneficiaryId',
        meta: { assetId: asset.id, assetIndex, rowIndex, reason: 'INVALID_BENEFICIARY_ID' }
      };
    }
    if (!beneficiariesById.has(beneficiaryId)) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.ALLOCATION_BENEFICIARY_NOT_FOUND,
        field: 'beneficiaryId',
        meta: { assetId: asset.id, assetIndex, rowIndex, beneficiaryId }
      };
    }
    if (seenBeneficiaries.has(beneficiaryId)) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.DUPLICATE_ASSET_ALLOCATION,
        field: 'beneficiaryId',
        meta: { assetId: asset.id, assetIndex, rowIndex, beneficiaryId }
      };
    }
    seenBeneficiaries.add(beneficiaryId);

    if (typeof allocation.percentage !== 'number' ||
        !Number.isInteger(allocation.percentage) ||
        allocation.percentage < 1 || allocation.percentage > 100) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_ALLOCATION_PERCENTAGE,
        field: 'percentage',
        meta: { assetId: asset.id, assetIndex, rowIndex, value: allocation.percentage }
      };
    }
    if (Object.prototype.hasOwnProperty.call(allocation, 'isExemptFromReduction') &&
        typeof allocation.isExemptFromReduction !== 'boolean') {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD,
        field: 'isExemptFromReduction',
        meta: { assetId: asset.id, assetIndex, rowIndex, reason: 'INVALID_SECTION_112_FLAG' }
      };
    }
    if (Object.prototype.hasOwnProperty.call(allocation, 'reductionPriorityOrder') &&
        (!Number.isInteger(allocation.reductionPriorityOrder) || allocation.reductionPriorityOrder <= 0)) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD,
        field: 'reductionPriorityOrder',
        meta: { assetId: asset.id, assetIndex, rowIndex, reason: 'INVALID_REDUCTION_PRIORITY' }
      };
    }
    totalPercentage += allocation.percentage;
  }

  if (totalPercentage !== 100) {
    return {
      ok: false,
      code: GUARD_ERROR_CODES.ALLOCATION_INCOMPLETE,
      field: 'allocations',
      meta: {
        assetId: asset.id,
        assetType: asset.type || 'Asset',
        assetDesc: asset.desc || 'Unspecified',
        totalPercentage
      }
    };
  }
  return { ok: true };
}

function hasUserEnteredDescription(desc, type) {
  if (typeof desc !== 'string') return false;
  const trimmed = desc.trim();
  if (trimmed.length === 0) return false;
  const lower = trimmed.toLowerCase();
  if (DEFAULT_CATEGORY_DESCS.has(lower)) return false;
  if (typeof type === 'string' && lower === type.trim().toLowerCase()) return false;
  return true;
}

export function validateAssetItem(asset, index = 0) {
  if (!asset || typeof asset !== 'object') {
    return { ok: false, code: GUARD_ERROR_CODES.ASSET_EMPTY_ROW, field: 'assets', meta: { index } };
  }

  // Handle null or non-object details safely
  const d = (asset.details && typeof asset.details === 'object' && !Array.isArray(asset.details)) ? asset.details : {};
  const rawType = typeof asset.type === 'string' ? asset.type.trim() : '';
  const rawDesc = typeof asset.desc === 'string' ? asset.desc.trim() : '';
  const rawVal = asset.value;

  // 1. Estimated value validation (Optional, but if supplied must be finite, non-negative number)
  if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== '') {
    const strVal = String(rawVal).trim();
    const num = Number(strVal);
    if (isNaN(num) || !Number.isFinite(num) || num < 0) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_ASSET_VALUE,
        field: 'value',
        meta: { index, assetId: asset.id, value: rawVal }
      };
    }
  }

  // Reject unknown or malformed category
  if (!rawType || !VALID_ASSET_CATEGORIES.has(rawType)) {
    return {
      ok: false,
      code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
      field: 'type',
      meta: { index, assetId: asset.id, category: asset.type, reason: 'invalid_or_unknown_category' }
    };
  }

  const type = rawType;

  // Reject boolean values in details across all categories
  for (const [k, v] of Object.entries(d)) {
    if (typeof v === 'boolean') {
      return {
        ok: false,
        code: type === 'Property / Land' ? GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS : GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
        field: k,
        meta: { index, assetId: asset.id, category: type, reason: 'boolean_detail_disallowed', key: k }
      };
    }
  }

  // 2. Check if the row is completely blank (untouched default placeholder)
  // Safely extract non-empty string/numeric values from details (numbers converted safely, booleans ignored)
  const detailValues = Object.values(d)
    .map(v => (typeof v === 'string' ? v.trim() : (typeof v === 'number' && Number.isFinite(v) ? String(v).trim() : '')))
    .filter(v => v.length > 0);
  const hasDetails = detailValues.length > 0;
  const hasDesc = hasUserEnteredDescription(rawDesc, type);
  const hasValue = rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== '';

  const isStructuredCategory = (type === 'Property / Land' || type === 'Mutual Funds / Stocks' || type === 'Vehicle');
  const hasFormFieldKeys = Object.keys(d).length > 0;

  if (!hasDetails && !hasDesc && !hasValue) {
    if (!isStructuredCategory || !hasFormFieldKeys) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.ASSET_EMPTY_ROW,
        field: 'assets',
        meta: { index, assetId: asset.id, type }
      };
    }
  }

  // 3. Category-specific validation
  switch (type) {
    case 'Bank Account / FD':
    case 'Bank Account':
    case 'Bank': {
      // Must be a string with at least 2 non-whitespace characters (no fallback to desc or type!)
      if (typeof d.bankName !== 'string' || d.bankName.trim().length < 2) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
          field: 'bankName',
          meta: { index, assetId: asset.id, category: type, required: 'bankName' }
        };
      }
      // last4 is optional, but if entered must be strictly 4 numeric digits string
      if (d.last4 !== undefined && d.last4 !== null && d.last4 !== '') {
        if (typeof d.last4 !== 'string' || !/^\d{4}$/.test(d.last4.trim())) {
          return {
            ok: false,
            code: GUARD_ERROR_CODES.INVALID_ASSET_LAST4,
            field: 'last4',
            meta: { index, assetId: asset.id, value: d.last4 }
          };
        }
      }
      break;
    }

    case 'Property / Land': {
      // Must have at least one location identifier: locality, city, or unitNo (string)
      const locality = typeof d.locality === 'string' ? d.locality.trim() : '';
      const city = typeof d.city === 'string' ? d.city.trim() : '';
      const unitNo = typeof d.unitNo === 'string' ? d.unitNo.trim() : '';
      const loc = [locality, city, unitNo].filter(Boolean).join('');
      if (!loc) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS,
          field: 'locality',
          meta: { index, assetId: asset.id, category: 'Property / Land' }
        };
      }
      break;
    }

    case 'Mutual Funds / Stocks': {
      const platform = typeof d.platform === 'string' ? d.platform.trim() : (typeof d.platform === 'number' ? String(d.platform).trim() : '');
      const clientId = typeof d.clientId === 'string' ? d.clientId.trim() : (typeof d.clientId === 'number' ? String(d.clientId).trim() : '');
      if (!platform && !clientId) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
          field: 'platform',
          meta: { index, assetId: asset.id, category: 'Mutual Funds / Stocks' }
        };
      }
      break;
    }

    case 'Vehicle': {
      const makeModel = typeof d.makeModel === 'string' ? d.makeModel.trim() : (typeof d.makeModel === 'number' ? String(d.makeModel).trim() : '');
      const regNo = typeof d.regNo === 'string' ? d.regNo.trim() : (typeof d.regNo === 'number' ? String(d.regNo).trim() : '');
      if (!makeModel && !regNo) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
          field: 'makeModel',
          meta: { index, assetId: asset.id, category: 'Vehicle' }
        };
      }
      break;
    }

    case 'Insurance Policy': {
      // Provider and policy number are textual identifiers; do not coerce
      // numeric/object payloads into plausible-looking legal identifiers.
      for (const field of ['provider', 'policyNo']) {
        const value = d[field];
        if (value !== undefined && value !== null && value !== '' && typeof value !== 'string') {
          return {
            ok: false,
            code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
            field,
            meta: { index, assetId: asset.id, category: type, reason: 'text_identifier_required' }
          };
        }
      }
      const provider = typeof d.provider === 'string' ? d.provider.trim() : '';
      const policyNo = typeof d.policyNo === 'string' ? d.policyNo.trim() : '';
      if (!provider && !policyNo && !hasDesc) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
          field: 'provider',
          meta: { index, assetId: asset.id, category: 'Insurance Policy' }
        };
      }
      break;
    }

    case 'Other Asset': {
      // These fields identify the asset and must remain human-readable text.
      // Numeric/object values are malformed restored/imported state, not names.
      for (const field of ['assetName', 'title', 'details']) {
        const value = d[field];
        if (value !== undefined && value !== null && value !== '' && typeof value !== 'string') {
          return {
            ok: false,
            code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
            field,
            meta: { index, assetId: asset.id, category: type, reason: 'text_identifier_required' }
          };
        }
      }
      const assetName = typeof d.assetName === 'string' ? d.assetName.trim() : '';
      const title = typeof d.title === 'string' ? d.title.trim() : '';
      const details = typeof d.details === 'string' ? d.details.trim() : '';
      if (!assetName && !title && !details && !hasDesc) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER,
          field: 'assetName',
          meta: { index, assetId: asset.id, category: 'Other Asset' }
        };
      }
      break;
    }

    case 'Gold / Jewelry':
    default: {
      break;
    }
  }

  return { ok: true };
}


const VALID_BENEFICIARY_RELATIONS = new Set([
  'Spouse',
  'Son',
  'Daughter',
  'Minor Son (Under 18)',
  'Minor Daughter (Under 18)',
  'Mother',
  'Father',
  'Brother',
  'Sister',
  'Grandchild',
  'Other'
]);

const EXPECTED_RELATION_CODES = {
  'Son': new Set(['SON']),
  'Minor Son (Under 18)': new Set(['SON']),
  'Daughter': new Set(['DAUGHTER']),
  'Minor Daughter (Under 18)': new Set(['DAUGHTER']),
  'Spouse': new Set(['SPOUSE']),
  'Brother': new Set(['BROTHER']),
  'Sister': new Set(['SISTER']),
  'Mother': new Set(['PARENT']),
  'Father': new Set(['PARENT']),
  'Grandchild': new Set(['GRANDCHILD', 'GRANDCHILD_REPRESENTING_DECEASED_CHILD']),
  'Other': new Set(['OTHER'])
};

const VALID_BENEFICIARY_ID_TYPES = new Set([
  'PAN Card',
  'Aadhaar Card',
  'Voter ID',
  'Passport'
]);

function isValidHumanName(value) {
  if (typeof value !== 'string') return false;
  const name = value.trim();
  if (!name || name.length > 200 || !/^[\p{L}\p{M} .'-]+$/u.test(name)) return false;
  const letters = name.match(/[\p{L}]/gu) || [];
  return letters.length >= 2;
}

function normalizeBeneficiaryName(value) {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-IN');
}

/**
 * Duplicate Beneficiary Identity Determination Rule (REV1.3):
 *
 * In SmartWill India, the UI and state store only partial identifiers (last 4
 * characters of PAN, Aadhaar, Voter ID, or Passport, and mobile phone numbers).
 *
 * Partial identifiers (such as differing last-four digits) or different ID types
 * DO NOT establish affirmative proof of distinct identity between same-name,
 * same-relationship records. Ambiguous same-name and same-relationship records
 * are strictly treated as duplicates.
 *
 * The ONLY statutory exemption permitted is for legitimate representative Grandchildren:
 * Under Indian succession law (stirpital representation under Section 93), two cousins
 * named after the same ancestor may share the exact same legal name and relationship ("Grandchild").
 * If and only if:
 * 1. Both records have the relation "Grandchild", AND
 * 2. Both records carry relationshipCode === "GRANDCHILD_REPRESENTING_DECEASED_CHILD", AND
 * 3. Both specify distinct, non-empty `representsChildId` strings (leftRep !== rightRep), AND
 * 4. BOTH referenced child records actually exist in domainState.familyStructure.children, AND
 * 5. BOTH referenced child records have isDeceased === true,
 * then and only then they represent distinct family branches and are recognized as distinct beneficiaries.
 *
 * If either child ID is missing from familyStructure.children or is not marked deceased,
 * or if both grandchildren point to the SAME deceased child, they CANNOT bypass duplicate detection.
 *
 * For all other relationships (e.g. Son, Daughter, Spouse, etc.), representsChildId is invalid
 * and never bypasses duplicate detection.
 */
function hasDistinctBeneficiaryIdentity(left, right, childMap) {
  const isLeftGrandchild = left && (left.relation === 'Grandchild' || left.relationship === 'Grandchild');
  const isRightGrandchild = right && (right.relation === 'Grandchild' || right.relationship === 'Grandchild');

  const leftCode = typeof left?.relationshipCode === 'string' ? left.relationshipCode.trim() : '';
  const rightCode = typeof right?.relationshipCode === 'string' ? right.relationshipCode.trim() : '';

  // Representation IDs are opaque string identifiers. Never coerce numbers,
  // objects, or other values into IDs when deciding whether two branches differ.
  const leftRep = typeof left?.representsChildId === 'string'
    ? left.representsChildId.trim()
    : '';
  const rightRep = typeof right?.representsChildId === 'string'
    ? right.representsChildId.trim()
    : '';

  if (
    isLeftGrandchild &&
    isRightGrandchild &&
    leftCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD' &&
    rightCode === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD' &&
    leftRep !== '' &&
    rightRep !== '' &&
    leftRep !== rightRep
  ) {
    if (childMap instanceof Map) {
      const leftChild = childMap.get(leftRep);
      const rightChild = childMap.get(rightRep);
      if (leftChild && leftChild.isDeceased === true && rightChild && rightChild.isDeceased === true) {
        return true;
      }
      return false;
    }
    return false;
  }

  // Under partial 4-digit identity architecture, partial ID digits, different ID types,
  // phone numbers, or unauthorized representsChildId on non-grandchildren NEVER establish distinct identity.
  return false;
}

function beneficiaryValidationError(code, beneficiary, index, fieldName, extraMeta = {}) {
  return {
    ok: false,
    code,
    field: 'beneficiaries',
    meta: {
      index,
      beneficiaryId: beneficiary && (typeof beneficiary.id === 'string' || typeof beneficiary.id === 'number')
        ? beneficiary.id
        : undefined,
      fieldName,
      ...extraMeta
    }
  };
}

export function validateBeneficiaryItem(beneficiary, index = 0, previousBeneficiaries = [], domainState = {}) {
  if (!beneficiary || typeof beneficiary !== 'object' || Array.isArray(beneficiary)) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_EMPTY_ROW, beneficiary, index, 'name');
  }

  const rawName = typeof beneficiary.name === 'string' ? beneficiary.name : '';
  const hasNameInput = beneficiary.name !== undefined && beneficiary.name !== null && beneficiary.name !== '';
  const rawPhone = beneficiary.phone;
  const rawIdType = beneficiary.idType;
  const rawIdDigits = beneficiary.idDigits;
  const rawGuardian = beneficiary.guardian;
  const hasOptionalInput = [rawPhone, rawIdType, rawIdDigits, rawGuardian].some(value =>
    value !== undefined && value !== null && (typeof value !== 'string' || value.trim() !== '')
  );
  const rawRepId = beneficiary.representsChildId;
  const hasRawRepId = rawRepId !== undefined && rawRepId !== null;
  const repId = typeof rawRepId === 'string' ? rawRepId.trim() : '';
  const hasRepresentationInput = repId !== '';
  const relationIsDefaultOrEmpty = beneficiary.relation === undefined ||
    beneficiary.relation === null || beneficiary.relation === '' || beneficiary.relation === 'Spouse';

  if (!hasNameInput && !hasOptionalInput && !hasRepresentationInput && relationIsDefaultOrEmpty) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_EMPTY_ROW, beneficiary, index, 'name');
  }

  if (!isValidHumanName(beneficiary.name)) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_NAME_INVALID, beneficiary, index, 'name');
  }

  if (typeof beneficiary.relation !== 'string' || !VALID_BENEFICIARY_RELATIONS.has(beneficiary.relation)) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID, beneficiary, index, 'relation');
  }

  // Representation references are opaque string IDs from the family-child selector.
  // Reject type coercion so values such as 1, {}, or [] cannot alias a real child ID.
  if (hasRawRepId && typeof rawRepId !== 'string') {
    return beneficiaryValidationError(
      GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
      beneficiary,
      index,
      'representsChildId',
      { relation: beneficiary.relation, reason: 'REPRESENTATION_ID_MUST_BE_STRING' }
    );
  }

  // --- REV1.4: Complete Relationship & Code Consistency Verification ---
  const relation = beneficiary.relation.trim();
  const rawCode = beneficiary.relationshipCode;
  const code = typeof rawCode === 'string'
    ? rawCode.trim()
    : (rawCode !== undefined && rawCode !== null ? String(rawCode).trim() : '');
  const hasRepCode = code === 'GRANDCHILD_REPRESENTING_DECEASED_CHILD';

  // Inspect canonical familyStructure.children for duplicate IDs BEFORE creating
  // a lookup map. A Map.set() overwrite would make the result depend on array order.
  // Child IDs are normalized only by String()+trim to preserve the existing legacy
  // string/number child-record compatibility while detecting collisions such as 1/'1'.
  const rawChildren = domainState?.familyStructure?.children;
  const familyChildren = Array.isArray(rawChildren) ? rawChildren : [];
  const seenChildIds = new Set();
  const duplicateChildIds = new Set();
  for (const child of familyChildren) {
    if (!child || (typeof child.id !== 'string' && typeof child.id !== 'number')) continue;
    const childId = String(child.id).trim();
    if (!childId) continue;
    if (seenChildIds.has(childId)) duplicateChildIds.add(childId);
    else seenChildIds.add(childId);
  }

  // Do not construct a lookup from ambiguous child records. This check is applied
  // whenever a representation claim is made, even if the duplicate ID is not the
  // particular ID selected, because the family-child identity collection is invalid.
  const childMap = new Map();
  if (duplicateChildIds.size === 0) {
    for (const child of familyChildren) {
      if (child && (typeof child.id === 'string' || typeof child.id === 'number')) {
        const childId = String(child.id).trim();
        if (childId) childMap.set(childId, child);
      }
    }
  }

  // Enforce complete relationship-to-code mapping whenever relationshipCode is supplied
  if (code !== '') {
    const expectedCodes = EXPECTED_RELATION_CODES[relation];
    if (!expectedCodes || !expectedCodes.has(code)) {
      if (hasRepCode || code === 'GRANDCHILD') {
        return beneficiaryValidationError(
          GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
          beneficiary,
          index,
          'relation',
          { relation, relationshipCode: code, reason: 'REPRESENTATION_CODE_NOT_PERMITTED_FOR_RELATION' }
        );
      }
      return beneficiaryValidationError(
        GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID,
        beneficiary,
        index,
        'relation',
        { relation, relationshipCode: code, reason: 'RELATIONSHIP_CODE_MISMATCH' }
      );
    }
  }

  // Non-Grandchild relationships CANNOT represent a deceased child
  if (relation !== 'Grandchild') {
    if (hasRepresentationInput) {
      return beneficiaryValidationError(
        GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
        beneficiary,
        index,
        'representsChildId',
        { relation, representsChildId: repId, reason: 'REPRESENTATION_ID_NOT_PERMITTED_FOR_RELATION' }
      );
    }
  } else {
    // For relation === 'Grandchild':
    // Rule B2: Grandchild representation code without valid representation ID is invalid
    if (hasRepCode && !hasRepresentationInput) {
      return beneficiaryValidationError(
        GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
        beneficiary,
        index,
        'representsChildId',
        { relation, relationshipCode: code, reason: 'MISSING_REPRESENTATION_ID' }
      );
    }

    // Rule B3: Representation ID without the representation code is invalid
    if (!hasRepCode && hasRepresentationInput) {
      return beneficiaryValidationError(
        GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
        beneficiary,
        index,
        'relationshipCode',
        { relation, representsChildId: repId, reason: 'MISSING_REPRESENTATION_CODE' }
      );
    }

    // When representation is claimed (both code and ID present):
    if (hasRepCode && hasRepresentationInput) {
      if (duplicateChildIds.size > 0) {
        return beneficiaryValidationError(
          GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
          beneficiary,
          index,
          'representsChildId',
          {
            representsChildId: repId,
            reason: 'DUPLICATE_FAMILY_CHILD_ID',
            duplicateChildIds: Array.from(duplicateChildIds)
          }
        );
      }

      const referencedChild = childMap.get(repId);
      if (!referencedChild) {
        return beneficiaryValidationError(
          GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
          beneficiary,
          index,
          'representsChildId',
          { representsChildId: repId, reason: 'REFERENCED_CHILD_NOT_FOUND' }
        );
      }
      if (referencedChild.isDeceased !== true) {
        return beneficiaryValidationError(
          GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID,
          beneficiary,
          index,
          'representsChildId',
          { representsChildId: repId, reason: 'REFERENCED_CHILD_NOT_DECEASED' }
        );
      }
    }
  }

  const isMinor = beneficiary.relation === 'Minor Son (Under 18)' ||
    beneficiary.relation === 'Minor Daughter (Under 18)';
  const guardianStr = typeof rawGuardian === 'string'
    ? rawGuardian.trim()
    : (rawGuardian === undefined || rawGuardian === null ? '' : rawGuardian);

  if (isMinor) {
    if (!isValidHumanName(guardianStr)) {
      return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_GUARDIAN_REQUIRED, beneficiary, index, 'guardian');
    }
  } else {
    // For non-minor beneficiaries, guardian is optional.
    // Whitespace-only input is treated as blank (valid). Non-empty input must be a valid human name string.
    if (guardianStr !== '' && !isValidHumanName(guardianStr)) {
      return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_GUARDIAN_REQUIRED, beneficiary, index, 'guardian');
    }
  }

  const phone = rawPhone === undefined || rawPhone === null
    ? ''
    : (typeof rawPhone === 'string' ? rawPhone.trim() : rawPhone);
  if (phone !== '' && (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone))) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_PHONE_INVALID, beneficiary, index, 'phone');
  }

  const idTypeValue = rawIdType === undefined || rawIdType === null ? '' : rawIdType;
  const idDigitsValue = rawIdDigits === undefined || rawIdDigits === null ? '' : rawIdDigits;

  if (idTypeValue !== '' && typeof idTypeValue !== 'string') {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID, beneficiary, index, 'idDigits');
  }
  if (idDigitsValue !== '' && typeof idDigitsValue !== 'string') {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID, beneficiary, index, 'idDigits');
  }

  const idType = idTypeValue.trim();
  const idDigits = idDigitsValue.trim();
  const hasIdType = idType !== '';
  const hasIdDigits = idDigits !== '';

  if (hasIdType && !VALID_BENEFICIARY_ID_TYPES.has(idType)) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID, beneficiary, index, 'idDigits', {
      idType
    });
  }

  if (!hasIdType && hasIdDigits) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID, beneficiary, index, 'idDigits');
  }

  // When both ID type and ID digits are provided, validate format.
  // (If ID type is selected but digits are left empty, it is treated as optional/blank, matching UI behavior)
  if (hasIdType && hasIdDigits) {
    const digits = idDigits.toUpperCase();
    let valid = false;
    if (idType === 'PAN Card') valid = /^\d{3}[A-Z]$/.test(digits);
    else if (idType === 'Aadhaar Card' || idType === 'Voter ID' || idType === 'Passport') {
      valid = /^\d{4}$/.test(digits);
    }
    if (!valid) {
      return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID, beneficiary, index, 'idDigits', {
        idType
      });
    }
  }

  const normalizedName = normalizeBeneficiaryName(rawName);
  const normalizedRelation = beneficiary.relation.trim().toLocaleLowerCase('en-IN');
  const duplicateIndex = previousBeneficiaries.findIndex(previous =>
    previous && typeof previous.name === 'string' &&
    normalizeBeneficiaryName(previous.name) === normalizedName &&
    typeof previous.relation === 'string' &&
    previous.relation.trim().toLocaleLowerCase('en-IN') === normalizedRelation &&
    !hasDistinctBeneficiaryIdentity(previous, beneficiary, childMap)
  );

  if (duplicateIndex !== -1) {
    return beneficiaryValidationError(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE, beneficiary, index, 'name', {
      duplicateIndex,
      duplicateBeneficiaryId: previousBeneficiaries[duplicateIndex].id
    });
  }

  return { ok: true };
}

export const STEP_GUARDS = {
  PERSONAL: (domainState) => {
    const p = domainState.personal || domainState.testator || {};
    const fullName = (p.fullName || '').trim();
    const dob = p.dob || '';
    const line1 = (p.addressLine1 || '').trim();
    const city = (p.addressCity || '').trim();
    const stateVal = (p.addressState || '').trim();
    const pincode = (p.addressPincode || '').trim();
    const digits = (p.govtIdDigits || '').trim();
    const phone = (p.phone || '').trim();
    const email = (p.email || '').trim();
    const idType = p.govtIdType || 'PAN Card';

    if (!fullName || !dob || !line1 || !city || !stateVal || !pincode || !phone || !email || !digits) {
      const missingField = !fullName ? 'fullName' :
                         !dob ? 'dob' :
                         !line1 ? 'addressLine1' :
                         !city ? 'addressCity' :
                         !stateVal ? 'addressState' :
                         !pincode ? 'addressPincode' :
                         !phone ? 'phone' :
                         !email ? 'email' : 'govtIdDigits';
      return { ok: false, code: GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING, field: missingField };
    }

    const country = findCountry(p.countryCode || '+91');
    const rawTarget = p.localPhone || p.phone || phone;
    const localPhone = cleanLocalPhone(rawTarget, country) || rawTarget;
    const phoneResult = validatePhone(localPhone, country);

    if (!phoneResult.isValid) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.INVALID_PHONE,
        field: 'phone'
      };
    }

    const typoWarn = getEmailTypoWarning(email);
    if (typoWarn) {
      return { ok: false, code: GUARD_ERROR_CODES.EMAIL_TYPO_WARNING, field: 'email', meta: { suggestion: typoWarn } };
    }

    if (!isValidEmailFormat(email)) {
      return { ok: false, code: GUARD_ERROR_CODES.INVALID_EMAIL, field: 'email' };
    }

    const authUser = domainState.authUser;

    if (!authUser?.emailVerified) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.EMAIL_NOT_VERIFIED,
        field: 'email'
      };
    }

    if (
      String(authUser.email || '').trim().toLowerCase() !==
      email.toLowerCase()
    ) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.EMAIL_ACCOUNT_MISMATCH,
        field: 'email'
      };
    }

    const isNri = Boolean(p.isNri || domainState?.isNri || (p.countryCode && p.countryCode !== '+91') || (typeof window !== 'undefined' && (sessionStorage.getItem('sw_nri_plan') === 'true' || new URLSearchParams(window.location.search).get('plan') === 'nri')));

    if (isNri) {
      if (!pincode || !/^(?=.*\d)[a-zA-Z0-9\s-]{3,10}$/.test(pincode.trim())) {
        return { ok: false, code: GUARD_ERROR_CODES.INVALID_PINCODE, field: 'addressPincode' };
      }
    } else {
      if (!isValidIndianPincode(pincode)) {
        return { ok: false, code: GUARD_ERROR_CODES.INVALID_PINCODE, field: 'addressPincode' };
      }

      if (p.pincodeValid === false || p.pincodeStatus === 'invalid') {
        return { ok: false, code: GUARD_ERROR_CODES.PINCODE_NOT_FOUND, field: 'addressPincode' };
      }
    }

    if (digits) {
      let valid = true;
      if (idType === 'Aadhaar Card' && !/^\d{4}$/.test(digits)) valid = false;
      else if (idType === 'PAN Card' && !/^\d{3}[a-zA-Z]$/.test(digits)) valid = false;
      else if ((idType === 'Passport' || idType === 'OCI Card' || idType === 'Driving License' || idType === 'Voter ID') && !/^[a-zA-Z0-9]{4}$/.test(digits)) valid = false;
      else if (!/^[a-zA-Z0-9]{4}$/.test(digits)) valid = false;

      if (!valid) {
        return { ok: false, code: GUARD_ERROR_CODES.INVALID_GOVT_ID_FORMAT, field: 'govtIdDigits', meta: { idType } };
      }
    }

    return { ok: true };
  },

  BENEFICIARIES: (domainState = {}) => {
    const list = domainState?.beneficiaries;
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, code: GUARD_ERROR_CODES.BENEFICIARY_REQUIRED, field: 'beneficiaries' };
    }
    if (list.length > 100) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.EXCEEDS_MAX_BENEFICIARIES,
        field: 'beneficiaries',
        meta: { count: list.length, max: 100 }
      };
    }

    const seenIds = new Set();
    for (let index = 0; index < list.length; index += 1) {
      const beneficiary = list[index];
      if (beneficiary && beneficiary.id !== undefined && beneficiary.id !== null) {
        const normalizedId = normalizeBeneficiaryId(beneficiary.id);
        if (!normalizedId) {
          return {
            ok: false,
            code: GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID,
            field: 'id',
            meta: { beneficiaryId: beneficiary.id, index }
          };
        }
        if (seenIds.has(normalizedId)) {
          return {
            ok: false,
            code: GUARD_ERROR_CODES.DUPLICATE_BENEFICIARY_ID,
            field: 'id',
            meta: { beneficiaryId: normalizedId, index }
          };
        }
        seenIds.add(normalizedId);
      }
    }

    const validated = [];
    for (let index = 0; index < list.length; index += 1) {
      const result = validateBeneficiaryItem(list[index], index, validated, domainState);
      if (!result.ok) return result;
      validated.push(list[index]);
    }

    return { ok: true };
  },

  ASSETS: (domainState) => {
    const list = domainState.assets || [];
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, code: GUARD_ERROR_CODES.ASSET_REQUIRED, field: 'assets' };
    }

    const isGoaDraft = isGoaDraftExemptFromNonGoaSections(domainState);
    const PRIMARY_TITLE_TYPES = new Set([
      'REGISTERED_SALE_DEED',
      'REGISTERED_PARTITION_DEED',
      'FINAL_INVENTORY_DECREE',
      'GOVERNMENT_GRANT',
      'REGISTERED_GIFT_DEED'
    ]);
    const IMMOVABLE_ASSET_RE = /\b(property|plot|land|flat|house|orchard|apartment|villa|commercial\s+shop)\b/i;
    const isStrictIsoDate = (v) => {
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return false;
      const [y, m, d] = v.trim().split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
    };

    for (let i = 0; i < list.length; i++) {
      const result = validateAssetItem(list[i], i);
      if (!result.ok) {
        return result;
      }
      if (!isGoaDraft) {
        const asset = list[i] || {};
        const d = (asset.details && typeof asset.details === 'object' && !Array.isArray(asset.details)) ? asset.details : {};
        const rawCombined = `${asset.type || ''} ${asset.desc || asset.description || ''}`;
        const isPropLand = asset.type === 'Property / Land';
        if (isPropLand || IMMOVABLE_ASSET_RE.test(rawCombined)) {
          const titleDocType = d.titleDocType ?? asset.titleDocType;
          const registrationNumber = d.registrationNumber ?? asset.registrationNumber;
          const subRegistrarOffice = d.subRegistrarOffice ?? asset.subRegistrarOffice;
          const registrationDate = d.registrationDate ?? asset.registrationDate;
          const surveyNo = d.surveyNo ?? asset.surveyNo;
          const missingFields = [];
          if (!PRIMARY_TITLE_TYPES.has(titleDocType)) missingFields.push('titleDocType');
          if (typeof registrationNumber !== 'string' || !registrationNumber.trim()) missingFields.push('registrationNumber');
          if (typeof subRegistrarOffice !== 'string' || !subRegistrarOffice.trim()) missingFields.push('subRegistrarOffice');
          if (!isStrictIsoDate(registrationDate)) missingFields.push('registrationDate');
          if (isPropLand && (typeof surveyNo !== 'string' || !surveyNo.trim())) missingFields.push('surveyNo');
          if (missingFields.length > 0) {
            return {
              ok: false,
              code: 'ERR_INCOMPLETE_TITLE_PARTICULARS',
              field: missingFields[0],
              meta: { index: i, assetId: asset.id, missingFields }
            };
          }
        }
      }
    }

    return { ok: true };
  },

  ALLOCATION: (domainState = {}) => {
    const assets = domainState.assets;
    const beneficiaries = domainState.beneficiaries;
    if (!Array.isArray(assets) || assets.length === 0) {
      return { ok: false, code: GUARD_ERROR_CODES.ASSET_REQUIRED, field: 'assets' };
    }
    if (!Array.isArray(beneficiaries) || beneficiaries.length === 0) {
      return { ok: false, code: GUARD_ERROR_CODES.BENEFICIARY_REQUIRED, field: 'beneficiaries' };
    }
    if (beneficiaries.length > 100) {
      return {
        ok: false,
        code: GUARD_ERROR_CODES.EXCEEDS_MAX_BENEFICIARIES,
        field: 'beneficiaries',
        meta: { count: beneficiaries.length, max: 100 }
      };
    }

    const beneficiariesById = new Map();
    for (let index = 0; index < beneficiaries.length; index += 1) {
      const beneficiary = beneficiaries[index];
      const id = normalizeBeneficiaryId(beneficiary?.id);
      if (!id) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID,
          field: 'id',
          meta: { index, beneficiaryId: beneficiary?.id }
        };
      }
      if (beneficiariesById.has(id)) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.DUPLICATE_BENEFICIARY_ID,
          field: 'id',
          meta: { index, beneficiaryId: id }
        };
      }
      beneficiariesById.set(id, beneficiary);
    }

    for (let index = 0; index < assets.length; index += 1) {
      const asset = assets[index];
      if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD,
          field: 'assets',
          meta: { assetIndex: index }
        };
      }
      const result = validateAllocationRows(asset, index, beneficiariesById);
      if (!result.ok) return result;
    }

    const isGoaDraft = isGoaDraftExemptFromNonGoaSections(domainState);
    if (!isGoaDraft) {
      const resAllocs = domainState?.residuary?.allocations;
      if (!Array.isArray(resAllocs) || resAllocs.length === 0) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.ALLOCATION_INCOMPLETE,
          field: 'residuary.allocations'
        };
      }
      const resResult = validateAllocationRows({ allocations: resAllocs }, -1, beneficiariesById);
      if (!resResult.ok) {
        return { ...resResult, field: 'residuary.allocations' };
      }
    }
    return { ok: true };
  },

  EXECUTOR: (domainState) => {
    if (!domainState.declarationAccepted) {
      return { ok: false, code: GUARD_ERROR_CODES.DECLARATION_REQUIRED, field: 'confirmCheckbox' };
    }
    const e = domainState.executor || {};
    const name = (e.name || '').trim();
    const relation = (e.relation || '').trim();
    if (name && !relation) {
      return { ok: false, code: GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING, field: 'executorRelation' };
    }
    if (relation && !name) {
      return { ok: false, code: GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING, field: 'executorName' };
    }
    const altName = (e.alternateName || '').trim();
    const altRelation = (e.alternateRelation || '').trim();
    if (altName && !altRelation) {
      return { ok: false, code: GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING, field: 'alternateExecutorRelation' };
    }
    if (altRelation && !altName) {
      return { ok: false, code: GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING, field: 'alternateExecutorName' };
    }
    const execCheck = validateWillExecutionDetails(domainState.personal || domainState.testator || {});
    if (!execCheck.ok) {
      return { ok: false, code: execCheck.code, field: execCheck.field, message: execCheck.message };
    }
    if (!isGoaDraftExemptFromNonGoaSections(domainState)) {
      const testatorName = (domainState.personal || domainState.testator || {}).fullName || '';
      const witnessCheck = validateWitnesses(domainState.witnesses, testatorName);
      if (!witnessCheck.ok) {
        return {
          ok: false,
          code: witnessCheck.code,
          field: witnessCheck.field,
          message: witnessCheck.message
        };
      }
    }
    return { ok: true };
  },

  PAYMENT: () => {
    return { ok: true };
  }
};

/**
 * Validates a specific step given domainState
 */
export function validateStepGuard(stepNameOrNumber, domainState) {
  const stepName = typeof stepNameOrNumber === 'number'
    ? numberToStepName(stepNameOrNumber)
    : stepNameOrNumber;

  const guard = STEP_GUARDS[stepName];
  if (!guard) return { ok: true };
  return guard(domainState);
}

function numberToStepName(num) {
  const map = { 1: 'PERSONAL', 2: 'ASSETS', 3: 'BENEFICIARIES', 4: 'ALLOCATION', 5: 'EXECUTOR', 6: 'PAYMENT' };
  return map[num] || null;
}
