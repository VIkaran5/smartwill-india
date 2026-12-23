import { getState, updateState } from '../state/store.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import { getCryptographicContextVerifier, verifyServerContextToken } from '../legal/evidenceValidator.js';
import { markEvaluationStale } from '../services/legalCompliance.js';

const FIELD_ID = 'stage4GoaPersonalMetadata';

function calculateAge(dob, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dob || ''))) return '';
  const [year, month, day] = dob.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  let age = now.getFullYear() - year;
  const monthDelta = now.getMonth() + 1 - month;
  if (monthDelta < 0 || (monthDelta === 0 && now.getDate() < day)) age -= 1;
  return age >= 0 && age <= 120 ? age : '';
}

function escapeAttribute(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

/**
 * Authoritative single shared jurisdiction resolver
 * Strictly validates against allowed JURISDICTION_STATUS enum.
 * Missing, invalid, or undetermined results strictly fail closed to GOA_STATUS_UNDETERMINED.
 *
 * Security & Statutory Governance:
 * Client-controlled state must NEVER bypass statutory verification.
 * A jurisdiction result can ONLY be accepted as authoritative if tied to an
 * authenticated server context token (verified via verifyServerContextToken).
 * In absence of verified server context, jurisdiction strictly falls back to domain
 * evaluation via classifyGoaJurisdiction, and fails closed to GOA_STATUS_UNDETERMINED.
 */
export function resolveGoaJurisdictionStatus(state = getState()) {
  const personal = state?.personal || state?.testator || {};
  const legalEval = state?.legalEvaluation;
  const evalError = state?.legalEvaluationError;
  const lifecycle = state?.legalEvaluationLifecycle;

  // 1. Check evaluation lifecycle:
  // While evaluation is pending, failed, stale, or mismatched, do NOT allow
  // client-side fallback classification to establish an authoritative GOA_NOT_APPLICABLE result.
  if (lifecycle && typeof lifecycle === 'object') {
    if (lifecycle.status === 'pending') {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }
    if (lifecycle.status === 'failed' || lifecycle.status === 'stale') {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }
    const activeWillId = String(
      state?.willId || state?.id
      || (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_current_will_id') : null) || 'draft-will'
    ).trim();
    if (lifecycle.willId && activeWillId && lifecycle.willId !== activeWillId) {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }
  }

  // 2. If backend evaluation failed with an error, strictly fail closed
  if (evalError) {
    return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
  }

  // 2. Authoritative backend legal evaluation handling
  if (legalEval) {
    // If marked stale due to input modification, reject immediately until refreshed
    if (legalEval.isStale === true) {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    const serverContext = legalEval.authenticatedServerContext
      || legalEval.legalEvaluationContext
      || legalEval.evaluatedWillData?.authenticatedServerContext
      || state?.authenticatedServerContext
      || personal?.authenticatedServerContext
      || null;

    if (!serverContext || typeof serverContext !== 'object') {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    const claims = serverContext.claims;
    const signature = serverContext.signature;

    if (!claims || typeof claims !== 'object' || typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    // Purpose check: must be authoritative LEGAL_EVALUATION
    if (claims.purpose !== 'LEGAL_EVALUATION') {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    // Expiry check
    const exp = Number(claims.expiresAt);
    if (!exp || Number.isNaN(exp) || exp <= Date.now()) {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    // User ID binding check: reject cross-user token reuse
    const activeUserId = state?.userId
      || (typeof window !== 'undefined' && window.currentUser ? window.currentUser.uid : null)
      || (typeof firebase !== 'undefined' && firebase.auth && firebase.auth().currentUser ? firebase.auth().currentUser.uid : null);
    if (activeUserId && claims.userId && claims.userId !== activeUserId) {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    // Will ID binding check: reject cross-will token reuse
    const activeWillId = state?.willId
      || (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_current_will_id') : null);
    if (activeWillId && claims.willId && claims.willId !== activeWillId) {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    // Snapshot Hash binding check: reject token if snapshot was altered
    const evalSnapshotHash = legalEval.snapshotHash;
    if (evalSnapshotHash && claims.snapshotHash && claims.snapshotHash !== evalSnapshotHash) {
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    // Cryptographic signature check:
    // If cryptographic context verifier hook is registered (backend/server/test runner):
    const verifier = getCryptographicContextVerifier();
    const isCryptoVerified = typeof verifier === 'function';
    if (!isCryptoVerified) {
      // In client browser runtime without registered cryptographic verifier:
      // Client code cannot store HMAC secrets to verify signatures.
      // Therefore, client-held HMAC claims CANNOT be treated as cryptographically authenticated.
      // Strict fail-closed: return GOA_STATUS_UNDETERMINED.
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    try {
      verifier(serverContext, 'LEGAL_EVALUATION');
    } catch (cryptoErr) {
      // Signature verification failed: fail closed
      return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
    }

    if (claims.version === 3) {
      if (typeof claims.snapshotHash !== 'string' || !/^[a-f0-9]{64}$/i.test(claims.snapshotHash)) {
        return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
      }
      if (typeof claims.jurisdictionStatus !== 'string' || !Object.values(JURISDICTION_STATUS).includes(claims.jurisdictionStatus)) {
        return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
      }

      // Jurisdiction Status binding check:
      // Prevents tampering of state.legalEvaluation.jurisdiction.status adjacent to valid token
      const adjacentStatus = legalEval.jurisdiction?.status;
      if (adjacentStatus && claims.jurisdictionStatus !== adjacentStatus) {
        return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
      }

      return claims.jurisdictionStatus;
    }

    // Version 1 fallback: only accepted when HMAC signature was cryptographically verified above
    const adjacentStatus = legalEval.jurisdiction?.status;
    if (adjacentStatus && Object.values(JURISDICTION_STATUS).includes(adjacentStatus)) {
      return adjacentStatus;
    }

    return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
  }

  // 3. Fallback when no backend evaluation has occurred yet (e.g. initial form load before Step 1 submit)
  // Evaluate domain jurisdiction strictly based on testator personal particulars:
  const classified = classifyGoaJurisdiction(personal, null);
  if (classified && typeof classified.status === 'string' && Object.values(JURISDICTION_STATUS).includes(classified.status)) {
    return classified.status;
  }

  // Strict fail-closed fallback
  return JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED;
}

export function initGoaPersonalMetadata() {
  const addressSection = document.querySelector('#step1 .address-section-box');
  if (!addressSection) return false;
  if (document.getElementById(FIELD_ID)) return true;

  const state = getState();
  const personal = state.personal || {};
  const maritalStatus = personal.maritalStatus || state.familyStructure?.maritalStatus || '';
  const age = calculateAge(personal.dob || document.getElementById('dob')?.value);

  const section = document.createElement('section');
  section.id = FIELD_ID;
  section.className = 'glass-card p-3 mt-3';
  section.setAttribute('aria-labelledby', 'stage4GoaMetadataTitle');
  section.innerHTML = `
    <h3 id="stage4GoaMetadataTitle">Additional legal particulars</h3>
    <p class="form-help-text">Place of birth is required to determine the governing succession law. The additional parentage, occupation and marital particulars are required for the Goa Section 333 document when Goa succession law applies.</p>
    <div class="grid grid-2">
      <div class="form-group">
        <label class="form-label" for="stage4PlaceOfBirth">Place of birth <span class="required">*</span></label>
        <input id="stage4PlaceOfBirth" type="text" class="form-control" maxlength="200" autocomplete="off" value="${escapeAttribute(personal.pob || personal.placeOfBirth)}" required>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4MotherName">Mother's full legal name <span class="required">*</span></label>
        <input id="stage4MotherName" type="text" class="form-control" maxlength="200" autocomplete="off" value="${escapeAttribute(personal.motherName)}" required>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4Occupation">Occupation <span class="required">*</span></label>
        <input id="stage4Occupation" type="text" class="form-control" maxlength="120" autocomplete="organization-title" value="${escapeAttribute(personal.occupation)}" required>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4MaritalStatus">Marital status <span class="required">*</span></label>
        <select id="stage4MaritalStatus" class="form-select" required>
          <option value="">Select marital status</option>
          <option value="SINGLE" ${maritalStatus === 'SINGLE' || maritalStatus === 'Single' ? 'selected' : ''}>Single / Never married</option>
          <option value="MARRIED" ${maritalStatus === 'MARRIED' || maritalStatus === 'Married' ? 'selected' : ''}>Married</option>
          <option value="WIDOWED" ${maritalStatus === 'WIDOWED' || maritalStatus === 'Widowed' ? 'selected' : ''}>Widowed</option>
          <option value="DIVORCED" ${maritalStatus === 'DIVORCED' || maritalStatus === 'Divorced' ? 'selected' : ''}>Divorced</option>
          <option value="SEPARATED" ${maritalStatus === 'SEPARATED' || maritalStatus === 'Separated' ? 'selected' : ''}>Separated</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4Age">Age on today's date</label>
        <input id="stage4Age" type="number" class="form-control" value="${age}" readonly aria-readonly="true">
        <small class="form-help-text">Calculated from your date of birth; do not enter an estimated age.</small>
      </div>
    </div>`;
  addressSection.insertAdjacentElement('afterend', section);

  const save = () => {
    markEvaluationStale();
    const current = getState();
    const dob = document.getElementById('dob')?.value || current.personal?.dob || '';
    const nextAge = calculateAge(dob);
    const nextMaritalStatus = document.getElementById('stage4MaritalStatus')?.value || '';
    const pincode = document.getElementById('addressPincode')?.value?.trim() || current.personal?.addressPincode || '';
    const ageInput = document.getElementById('stage4Age');
    if (ageInput) ageInput.value = nextAge;
    updateState({
      personal: {
        pob: document.getElementById('stage4PlaceOfBirth')?.value?.trim() || '',
        motherName: document.getElementById('stage4MotherName')?.value?.trim() || '',
        occupation: document.getElementById('stage4Occupation')?.value?.trim() || '',
        maritalStatus: nextMaritalStatus,
        age: nextAge,
        pincode
      },
      familyStructure: { ...(current.familyStructure || {}), maritalStatus: nextMaritalStatus }
    });
  };

  ['stage4PlaceOfBirth', 'stage4MotherName', 'stage4Occupation', 'stage4MaritalStatus'].forEach(id => {
    const input = document.getElementById(id);
    input?.addEventListener('input', save);
    input?.addEventListener('change', save);
  });
  document.getElementById('dob')?.addEventListener('change', save);
  document.getElementById('addressPincode')?.addEventListener('change', save);
  save();
  return true;
}

export function validateGoaPersonalMetadata(state = getState()) {
  const p = state.personal || state.testator || {};
  const errors = [];

  const rawPob = String(p.pob || p.placeOfBirth || '').trim();
  if (!rawPob || rawPob.length < 3) {
    errors.push({ field: 'pob', elementId: 'stage4PlaceOfBirth', message: 'Place of birth is required to evaluate applicable succession law.' });
  }

  const jurStatus = resolveGoaJurisdictionStatus(state);
  // When Goa jurisdiction is applicable or undetermined, statutory metadata is mandatory.
  // When confirmed GOA_NOT_APPLICABLE (standard Indian Succession Act), it is not mandatory.
  const isGoaStatutoryMandatory = (jurStatus === JURISDICTION_STATUS.GOA_APPLICABLE || jurStatus === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED);

  if (isGoaStatutoryMandatory) {
    if (!p.motherName || !String(p.motherName).trim()) errors.push({ field: 'motherName', elementId: 'stage4MotherName', message: "Mother's full legal name is required for Goa succession." });
    if (!p.occupation || !String(p.occupation).trim()) errors.push({ field: 'occupation', elementId: 'stage4Occupation', message: 'Occupation is required for Goa succession.' });
    if (!p.maritalStatus && !state.familyStructure?.maritalStatus) errors.push({ field: 'maritalStatus', elementId: 'stage4MaritalStatus', message: 'Marital status is required for Goa succession.' });
  }

  return { isValid: errors.length === 0, errors, jurisdictionStatus: jurStatus };
}

/**
 * Single shared UI/guard/preflight predicate for hiding non-Goa-only sections
 * (Residuary Estate Allocation card & Testamentary Trustee card) and skipping
 * their client-side guard/preflight checks when Goa applies.
 * Authoritative statutory enforcement always runs on the server.
 */
export function isGoaDraftExemptFromNonGoaSections(state = getState()) {
  try {
    const resolvedStatus = resolveGoaJurisdictionStatus(state);
    if (resolvedStatus === JURISDICTION_STATUS.GOA_APPLICABLE) return true;
    if (resolvedStatus === JURISDICTION_STATUS.GOA_NOT_APPLICABLE) return false;
  } catch (_) {}
  try {
    if (classifyGoaJurisdiction(state?.personal || state?.testator || {})?.status === JURISDICTION_STATUS.GOA_APPLICABLE) {
      return true;
    }
  } catch (_) {}
  const addrState = String(state?.personal?.addressState || state?.testator?.addressState || '').trim().toLowerCase();
  return addrState === 'goa';
}
