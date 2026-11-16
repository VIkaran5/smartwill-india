/* Pure Side-Effect-Free Validation Guards for SmartWill Wizard
 * Returns structured validation result objects: { ok: boolean, code?: string, field?: string, meta?: object } */
import { isValidEmailFormat, getEmailTypoWarning, isValidIndianPhone, isValidIndianPincode } from '../utils/validators.js';
import { findCountry, validatePhone, cleanLocalPhone } from '../utils/countries.js';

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
  ASSET_REQUIRED: 'ASSET_REQUIRED',
  ASSET_EMPTY_ROW: 'ASSET_EMPTY_ROW',
  INVALID_ASSET_LAST4: 'INVALID_ASSET_LAST4',
  INVALID_ASSET_VALUE: 'INVALID_ASSET_VALUE',
  INCOMPLETE_PROPERTY_DETAILS: 'INCOMPLETE_PROPERTY_DETAILS',
  INCOMPLETE_ASSET_IDENTIFIER: 'INCOMPLETE_ASSET_IDENTIFIER',
  ALLOCATION_INCOMPLETE: 'ALLOCATION_INCOMPLETE',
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

  BENEFICIARIES: (domainState) => {
    const list = domainState.beneficiaries || [];
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, code: GUARD_ERROR_CODES.BENEFICIARY_REQUIRED, field: 'beneficiaries' };
    }
    return { ok: true };
  },

  ASSETS: (domainState) => {
    const list = domainState.assets || [];
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, code: GUARD_ERROR_CODES.ASSET_REQUIRED, field: 'assets' };
    }

    for (let i = 0; i < list.length; i++) {
      const result = validateAssetItem(list[i], i);
      if (!result.ok) {
        return result;
      }
    }

    return { ok: true };
  },

  ALLOCATION: (domainState) => {
    const assets = domainState.assets || [];
    for (const asset of assets) {
      const allocations = asset.allocations || [];
      const totalPct = allocations.reduce((sum, a) => sum + (Number(a.percentage) || 0), 0);
      if (Math.abs(totalPct - 100) > 0.01) {
        return {
          ok: false,
          code: GUARD_ERROR_CODES.ALLOCATION_INCOMPLETE,
          field: 'allocations',
          meta: {
            assetId: asset.id,
            assetType: asset.type || 'Asset',
            assetDesc: asset.desc || 'Unspecified',
            totalPercentage: totalPct
          }
        };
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
