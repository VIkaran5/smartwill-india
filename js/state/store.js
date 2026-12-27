/* Centralized State Store Module for SmartWill India
 * DPDP Act 2023 — Consent-First Architecture:
 * State changes are kept IN MEMORY ONLY until the user explicitly gives
 * DPDP consent. Once consent is recorded, encrypted persistence activates.
 */
import { loadDraft, saveDraft, clearDraft, hasStoredEncryptedDraft, getDraftCryptoProvenance } from './storage.js';
import { migrateDraft } from '../services/draftSerializer.js';

const defaultState = {
  currentStep: 1,
  personal: {
    fullName: '',
    fatherName: '',
    dob: '',
    gender: 'Male',
    religion: 'Hindu',
    govtIdType: 'PAN Card',
    govtIdDigits: '',
    phone: '',
    email: '',
    addressLine1: '',
    addressCity: '',
    addressState: '',
    addressPincode: '',
    pincode: '',
    pob: '',
    motherName: '',
    occupation: '',
    age: '',
    maritalStatus: '',
    pincodeStatus: ''
  },
  assets: [
    { id: 1, type: 'Bank Account / FD', details: {}, desc: '', value: '' }
  ],
  collations: [],
  hasNoCollationsDeclared: null,
  debts: [],
  hasNoEnforceableDebtsDeclared: null,
  lifetimeGifts: [],
  hasNoLifetimeGiftsDeclared: null,
  beneficiaries: [
    { id: 1, name: '', relation: 'Spouse', phone: '', idType: '', idDigits: '' }
  ],
  executor: { name: '', relation: '', fatherName: '', address: '', age: '', alternateName: '', alternateRelation: '', altFatherName: '', altAddress: '', altAge: '' },
  witnesses: [],
  residuary: { allocations: [] },
  trustees: { primaryName: '', alternateName: '' },
  legalEvaluation: null,
  legalEvaluationError: null,
  legalEvaluationLifecycle: {
    status: 'idle',
    willId: null,
    inputFingerprint: null,
    generation: 0,
    startedAt: null,
    completedAt: null,
    error: null
  }
};

export function deepClone(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

// In-memory state — only persisted after DPDP consent
let state = deepClone(defaultState);
let localUserEditGeneration = 0;
let suppressLocalEditDepth = 0;
let hasPendingProtectedLocalDraft = false;
let rehydrateInFlight = null;
const NON_CONTENT_PATCH_KEYS = new Set(['legalEvaluation', 'legalEvaluationError', 'legalEvaluationLifecycle', 'errors']);
let draftMetadata = {
  updatedAtClient: 0,
  draftVersion: 0,
  source: null,
  localEditsActive: false,
  ownerBoundUid: null,
  ownershipProof: 'none'
};

export function runWithoutMarkingLocalEdit(fn) {
  suppressLocalEditDepth++;
  try {
    return fn();
  } finally {
    suppressLocalEditDepth = Math.max(0, suppressLocalEditDepth - 1);
  }
}

// DPDP consent flag — set true only after user ticks the consent checkbox
let consentGiven = false;

// Check if user already gave consent in a prior session (stored in localStorage)
const CONSENT_KEY = 'sw_dpdp_consent';
function checkStoredConsent() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CONSENT_KEY) : null;
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return !!(parsed && parsed.consentGiven && parsed.consentTimestamp);
  } catch { return false; }
}

export function recordConsent() {
  consentGiven = true;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CONSENT_KEY, JSON.stringify({
        consentGiven: true,
        consentTimestamp: new Date().toISOString(),
        consentVersion: '1.0'
      }));
    }
  } catch (e) { console.warn('[SmartWill] Could not store consent record', e); }
}

export function isConsentGiven() { return consentGiven; }

function applyLoadedDraft(saved, source = 'local', provenanceOverride = null) {
  const migrated = migrateDraft(saved) || saved;
  const resolvedTs = Number(saved?.updatedAtClient || migrated?.updatedAtClient || 0);
  const resolvedVer = Number(saved?.draftVersion || migrated?.draftVersion || 0);
  const prov = provenanceOverride || getDraftCryptoProvenance(saved);
  const savedUid = typeof saved?.userId === 'string' && saved.userId.trim()
    ? saved.userId.trim()
    : (typeof migrated?.userId === 'string' && migrated.userId.trim() ? migrated.userId.trim() : null);

  let ownershipProof = 'untrusted_legacy';
  let ownerBoundUid = null;
  if (source === 'cloud' && savedUid) {
    ownershipProof = 'cloud_uid';
    ownerBoundUid = savedUid;
  } else if (prov && prov.keyScope === 'user' && prov.authBoundUid && savedUid === prov.authBoundUid) {
    ownershipProof = 'local_user_key';
    ownerBoundUid = prov.authBoundUid;
  }

  const rawStep = Number(migrated?.currentStep || 1);
  const safeStep = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
  const boundedStep = ownershipProof === 'untrusted_legacy' ? Math.min(safeStep, 5) : safeStep;

  const { userId: _untrustedSavedUserId, ...migratedWithoutUnverifiedUserId } = migrated || {};
  state = {
    ...deepClone(defaultState),
    ...migratedWithoutUnverifiedUserId,
    currentStep: boundedStep,
    ...(ownerBoundUid ? { userId: ownerBoundUid } : {}),
    ...(resolvedTs > 0 ? { updatedAtClient: resolvedTs } : {}),
    ...(resolvedVer > 0 ? { draftVersion: resolvedVer } : {}),
    personal: { ...defaultState.personal, ...(migrated.personal || {}) },
    executor: { ...defaultState.executor, ...(migrated.executor || {}) },
    witnesses: Array.isArray(migrated.witnesses) ? migrated.witnesses : [],
    residuary: (migrated.residuary && typeof migrated.residuary === 'object' && Array.isArray(migrated.residuary.allocations))
      ? { allocations: migrated.residuary.allocations }
      : { allocations: [] },
    trustees: {
      primaryName: typeof migrated.trustees?.primaryName === 'string' ? migrated.trustees.primaryName : '',
      alternateName: typeof migrated.trustees?.alternateName === 'string' ? migrated.trustees.alternateName : ''
    },
    ...(migrated.familyStructure ? { familyStructure: { ...migrated.familyStructure } } : {}),
    collations: Array.isArray(migrated.collations) ? migrated.collations : [],
    hasNoCollationsDeclared: migrated.hasNoCollationsDeclared ?? null,
    debts: Array.isArray(migrated.debts) ? migrated.debts : [],
    hasNoEnforceableDebtsDeclared: migrated.hasNoEnforceableDebtsDeclared ?? null,
    lifetimeGifts: Array.isArray(migrated.lifetimeGifts) ? migrated.lifetimeGifts : [],
    hasNoLifetimeGiftsDeclared: migrated.hasNoLifetimeGiftsDeclared ?? null,
    legalEvaluation: migrated.legalEvaluation ?? null,
    legalEvaluationError: migrated.legalEvaluationError ?? null,
    legalEvaluationLifecycle: migrated.legalEvaluationLifecycle || {
      status: 'idle',
      willId: null,
      inputFingerprint: null,
      generation: 0,
      startedAt: null,
      completedAt: null,
      error: null
    }
  };
  draftMetadata = {
    updatedAtClient: resolvedTs,
    draftVersion: resolvedVer,
    source,
    localEditsActive: false,
    ownerBoundUid,
    ownershipProof
  };
  if (state.familyStructure && !Array.isArray(state.familyStructure.children)) state.familyStructure.children = [];
  // Sanitize legacy mock dummy assets if they were saved in a prior session
  if (Array.isArray(state.assets)) {
    state.assets = state.assets.map(a => {
      if (a.desc === 'HDFC Savings Account (A/C: XXXX1234)' && (a.value === '500000' || a.value === 500000)) {
        return { ...a, desc: '', value: '', details: {} };
      }
      if (a.desc === 'Flat No 402, Green View Apartments, Hyderabad' && (a.value === '7500000' || a.value === 7500000)) {
        return { ...a, desc: '', value: '', details: {} };
      }
      return a;
    });
  }
  // Sanitize legacy mock dummy beneficiaries if present
  if (Array.isArray(state.beneficiaries)) {
    state.beneficiaries = state.beneficiaries.map(b => {
      let updated = { ...b };
      if (updated.name === 'Priya Sharma' || updated.name === 'Arjun Sharma') {
        updated.name = '';
      }
      if (updated.phone === '9876543210' || updated.phone === '9876543211') {
        updated.phone = '';
      }
      if (updated.idDigits === '5678' || updated.idDigits === '9812') {
        updated.idDigits = '';
      }
      return updated;
    });
  }
}

export function isStatePristineDefault(candidate) {
  if (!candidate || typeof candidate !== 'object') return true;
  if (Number(candidate.currentStep || 1) > 1) return false;
  const p = candidate.personal || {};
  const personalPopulated = [
    p.fullName, p.fatherName, p.dob, p.govtIdDigits, p.phone,
    p.email, p.addressLine1, p.pob, p.motherName, p.occupation, p.maritalStatus
  ].some(v => typeof v === 'string' && v.trim() !== '');
  if (personalPopulated) return false;
  const assets = Array.isArray(candidate.assets) ? candidate.assets : [];
  if (assets.length > 1) return false;
  if (assets[0] && (
    assets[0].value ||
    assets[0].desc ||
    Object.keys(assets[0].details || {}).length > 0 ||
    (Array.isArray(assets[0].allocations) && assets[0].allocations.length > 0)
  )) {
    return false;
  }
  const beneficiaries = Array.isArray(candidate.beneficiaries) ? candidate.beneficiaries : [];
  if (beneficiaries.length > 1) return false;
  if (beneficiaries[0] && Object.entries(beneficiaries[0]).some(([key, val]) => {
    if (key === 'id' || val === undefined || val === null) return false;
    if (key === 'relation' && (val === '' || val === 'Spouse')) return false;
    return typeof val !== 'string' || val.trim() !== '';
  })) {
    return false;
  }
  if (typeof candidate.executor?.name === 'string' && candidate.executor.name.trim() !== '') return false;
  if (Array.isArray(candidate.witnesses) && candidate.witnesses.some(w => w && typeof w.name === 'string' && w.name.trim() !== '')) return false;
  if (Array.isArray(candidate.residuary?.allocations) && candidate.residuary.allocations.length > 0) return false;
  if (typeof candidate.trustees?.primaryName === 'string' && candidate.trustees.primaryName.trim() !== '') return false;
  if (typeof candidate.trustees?.alternateName === 'string' && candidate.trustees.alternateName.trim() !== '') return false;
  if (Array.isArray(candidate.debts) && candidate.debts.length > 0) return false;
  if (Array.isArray(candidate.lifetimeGifts) && candidate.lifetimeGifts.length > 0) return false;
  if (Array.isArray(candidate.collations) && candidate.collations.length > 0) return false;
  if (typeof candidate.notes === 'string' && candidate.notes.trim() !== '') return false;
  return true;
}

export function isLocalSessionDirty() {
  return draftMetadata.localEditsActive;
}

export function isProtectedLocalDraftPending() {
  return hasPendingProtectedLocalDraft;
}

export function getDraftMetadata() {
  return { ...draftMetadata };
}

/**
 * Deterministic restore precedence across local encrypted drafts, Firestore
 * snapshots, and active in-session user edits:
 * 1. Active in-session user edits cannot be overwritten by local cache rehydration
 *    or older/equal remote snapshots.
 * 2. When current state is pristine default empty, any populated incoming draft applies.
 * 3. Otherwise, newer updatedAtClient wins regardless of async arrival order; ties
 *    break deterministically on higher draftVersion.
 */
export function shouldPreferIncomingDraft(incoming, current, { localEditsActive = false, incomingSource = 'remote' } = {}) {
  const inTime = Number(incoming?.updatedAtClient || 0);
  const inVer = Number(incoming?.draftVersion || 0);
  const curTime = Number(current?.updatedAtClient || 0);
  const curVer = Number(current?.draftVersion || 0);
  const curIsPristine = Boolean(current?.isPristine);

  if (localEditsActive && incomingSource === 'local') {
    return false;
  }
  if (localEditsActive && (inTime < curTime || (inTime === curTime && inVer <= curVer))) {
    return false;
  }
  if (curIsPristine && (inTime > 0 || inVer > 0 || incoming?.hasPopulatedData)) {
    return true;
  }
  if (inTime !== curTime) {
    return inTime > curTime;
  }
  return inVer > curVer;
}

/* Async initializer — must be called once at app start.
 * Loads encrypted draft from localStorage if consent was already given. */
export async function initStore() {
  hasPendingProtectedLocalDraft = false;
  if (checkStoredConsent()) {
    consentGiven = true;
    const saved = await loadDraft();
    if (saved) {
      applyLoadedDraft(saved);
    } else if (hasStoredEncryptedDraft()) {
      hasPendingProtectedLocalDraft = true;
    }
  }
  // Security (AUDIT-02): Removed window.getWillState global.
  // Full PII state must NOT be exposed to arbitrary scripts in production.
  // Dev-only access via console: import { getState } from './store.js'
  if (typeof window !== 'undefined' && typeof window.location !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    window.getWillState = getState; // Dev-only debug helper
  }
}

/**
 * Re-attempts encrypted local draft decryption once Firebase Auth has populated
 * user.uid, applying deterministic timestamp/version precedence against any
 * cloud snapshot or active in-session edits regardless of arrival order.
 */
export async function rehydrateDraftForUser(userOrUid = null) {
  if (!consentGiven && checkStoredConsent()) {
    consentGiven = true;
  }
  const explicitUid = typeof userOrUid === 'string'
    ? userOrUid.trim()
    : (userOrUid && typeof userOrUid.uid === 'string' ? userOrUid.uid.trim() : '');
  const fallbackUid = (typeof window !== 'undefined' && window.currentUser && typeof window.currentUser.uid === 'string')
    ? window.currentUser.uid.trim()
    : '';
  const targetUid = explicitUid || fallbackUid || '';

  // Fail closed for account-bound checkout/local restore without an authenticated user UID.
  if (!targetUid) {
    return { restored: false, state: getState() };
  }

  // Allow owner recovery when a protected ciphertext is pending and existing edits belong
  // to another/unverified editor rather than the authenticated owner calling rehydrate.
  const canAttemptProtectedRecovery = Boolean(
    hasPendingProtectedLocalDraft &&
    draftMetadata.ownerBoundUid !== targetUid
  );
  if (!consentGiven || (draftMetadata.localEditsActive && !canAttemptProtectedRecovery)) {
    return { restored: false, state: getState() };
  }

  if (rehydrateInFlight && rehydrateInFlight.uid === targetUid) {
    return rehydrateInFlight.promise;
  }

  const startUserEditGeneration = localUserEditGeneration;
  const run = (async () => {
    const saved = await loadDraft(targetUid);
    if (!saved) {
      // Keep hasPendingProtectedLocalDraft set when local ciphertext remains unreadable.
      return { restored: false, state: getState() };
    }
    const prov = getDraftCryptoProvenance(saved);
    const savedUid = typeof saved.userId === 'string' ? saved.userId.trim() : '';
    // Require both AES-GCM user-scoped key provenance (${deviceId}_${uid}) AND matching bound userId.
    // Unbound legacy (deviceId-only) drafts or drafts with missing/mismatched userId must fail closed.
    const isProvenAccountDraft = Boolean(
      prov &&
      prov.keyScope === 'user' &&
      prov.authBoundUid === targetUid &&
      savedUid === targetUid
    );
    if (!isProvenAccountDraft) {
      // Keep hasPendingProtectedLocalDraft set when ownership proof fails.
      return { restored: false, state: getState() };
    }
    if (localUserEditGeneration !== startUserEditGeneration) {
      return { restored: false, state: getState() };
    }
    const isRecoveringProtectedFromOtherEditor = Boolean(
      hasPendingProtectedLocalDraft &&
      draftMetadata.ownerBoundUid !== targetUid
    );
    if (draftMetadata.localEditsActive && !isRecoveringProtectedFromOtherEditor) {
      return { restored: false, state: getState() };
    }
    const localTime = Number(saved.updatedAtClient || 0);
    const localVer = Number(saved.draftVersion || 0);
    const currentTime = Math.max(Number(state.updatedAtClient || 0), Number(draftMetadata.updatedAtClient || 0));
    const currentVer = Math.max(Number(state.draftVersion || 0), Number(draftMetadata.draftVersion || 0));
    const preferLocal = isRecoveringProtectedFromOtherEditor
      ? true
      : shouldPreferIncomingDraft(
          { updatedAtClient: localTime, draftVersion: localVer, hasPopulatedData: !isStatePristineDefault(saved) },
          { updatedAtClient: currentTime, draftVersion: currentVer, isPristine: isStatePristineDefault(state) },
          { localEditsActive: draftMetadata.localEditsActive, incomingSource: 'local' }
        );
    if (!preferLocal) {
      if (
        consentGiven &&
        !isStatePristineDefault(state) &&
        draftMetadata.ownershipProof !== 'untrusted_legacy' &&
        state.userId === targetUid
      ) {
        // Same verified owner's newer cloud draft cleanly supersedes their older local draft.
        hasPendingProtectedLocalDraft = false;
        saveDraft(state, targetUid);
      }
      return { restored: false, state: getState() };
    }
    hasPendingProtectedLocalDraft = false;
    applyLoadedDraft(saved, 'local', prov);
    const snapshot = getState();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('smartwill_state_change', {
        detail: { state: deepClone(snapshot), isRemoteUpdate: true }
      }));
      window.dispatchEvent(new CustomEvent('smartwill_draft_rehydrated', {
        detail: { state: deepClone(snapshot) }
      }));
    }
    return { restored: true, state: snapshot };
  })();

  const entry = { uid: targetUid, promise: run };
  rehydrateInFlight = entry;
  try {
    return await run;
  } finally {
    if (rehydrateInFlight === entry) {
      rehydrateInFlight = null;
    }
  }
}

export function bindDraftToAuthenticatedUser(uid) {
  const targetUid = typeof uid === 'string' ? uid.trim() : '';
  if (!targetUid) return false;
  // Fail closed: never allow an untrusted legacy device-only draft to be adopted
  // into account-bound ownership through authentication or checkout actions.
  if (draftMetadata.ownershipProof === 'untrusted_legacy') return false;
  if (state.userId && String(state.userId).trim() !== targetUid) return false;
  if (draftMetadata.ownerBoundUid && draftMetadata.ownerBoundUid !== targetUid) return false;
  state = { ...state, userId: targetUid };
  draftMetadata = {
    ...draftMetadata,
    ownerBoundUid: targetUid,
    ownershipProof: draftMetadata.ownershipProof === 'none'
      ? 'session_checkout'
      : draftMetadata.ownershipProof
  };
  return true;
}

export async function flushLocalDraftSave(explicitUid = null) {
  if (!consentGiven) return false;
  if (hasPendingProtectedLocalDraft) return false;
  if (draftMetadata.ownershipProof === 'untrusted_legacy') return false;
  await saveDraft(state, explicitUid);
  return true;
}

export function getState() {
  return deepClone(state);
}

export function updateState(patch, isRemoteUpdate = false) {
  const effectiveIsRemote = Boolean(isRemoteUpdate) || suppressLocalEditDepth > 0;
  const patchKeys = (patch && typeof patch === 'object') ? Object.keys(patch) : [];
  const hasContentChange = patchKeys.some(k => !NON_CONTENT_PATCH_KEYS.has(k));
  const isNoopRestoreStep = !effectiveIsRemote && patchKeys.length === 1 && patchKeys[0] === 'currentStep' && Number(patch.currentStep) === Number(state.currentStep);
  let metaPatch = {};

  if (!effectiveIsRemote && hasContentChange && !isNoopRestoreStep) {
    localUserEditGeneration++;
    // Do NOT clear hasPendingProtectedLocalDraft on edits — unreadable user-keyed ciphertext
    // remains protected until verified recovery succeeds or the user explicitly calls resetState().
    const nextTs = Math.max(Date.now(), Number(draftMetadata.updatedAtClient || 0) + 1);
    const nextVer = Math.max(Number(state.draftVersion || 0), Number(draftMetadata.draftVersion || 0)) + 1;
    const activeAuthUid = (typeof window !== 'undefined' && window.currentUser && typeof window.currentUser.uid === 'string')
      ? window.currentUser.uid.trim()
      : '';
    const isUntrustedLegacy = draftMetadata.ownershipProof === 'untrusted_legacy';
    const existingStateUid = typeof state.userId === 'string' ? state.userId.trim() : '';
    const canBindActiveUid = Boolean(
      activeAuthUid &&
      !isUntrustedLegacy &&
      (!existingStateUid || existingStateUid === activeAuthUid) &&
      (!draftMetadata.ownerBoundUid || draftMetadata.ownerBoundUid === activeAuthUid)
    );
    const resolvedOwnerUid = isUntrustedLegacy
      ? null
      : (canBindActiveUid ? activeAuthUid : (draftMetadata.ownerBoundUid || null));
    draftMetadata = {
      updatedAtClient: nextTs,
      draftVersion: nextVer,
      source: isUntrustedLegacy ? 'local' : 'user_edit',
      localEditsActive: true,
      ownerBoundUid: resolvedOwnerUid,
      ownershipProof: isUntrustedLegacy
        ? 'untrusted_legacy'
        : (resolvedOwnerUid ? 'user_edit' : draftMetadata.ownershipProof)
    };
    metaPatch = {
      updatedAtClient: nextTs,
      draftVersion: nextVer
    };
  } else if (isRemoteUpdate && patch && (patch.updatedAtClient !== undefined || patch.draftVersion !== undefined)) {
    const remoteTs = Number(patch.updatedAtClient || 0);
    const remoteVer = Number(patch.draftVersion || 0);
    const remoteUid = (typeof patch.userId === 'string' && patch.userId.trim())
      ? patch.userId.trim()
      : (draftMetadata.ownerBoundUid || null);
    if (remoteTs > 0 || remoteVer > 0) {
      draftMetadata = {
        updatedAtClient: remoteTs,
        draftVersion: remoteVer,
        source: 'cloud',
        localEditsActive: false,
        ownerBoundUid: remoteUid,
        ownershipProof: remoteUid ? 'cloud_uid' : draftMetadata.ownershipProof
      };
    }
  }

  state = {
    ...state,
    ...patch,
    ...metaPatch,
    personal: patch.personal ? { ...state.personal, ...patch.personal } : state.personal,
    executor: patch.executor ? { ...state.executor, ...patch.executor } : state.executor,
    ...(patch.familyStructure ? { familyStructure: { ...(state.familyStructure || {}), ...patch.familyStructure } } : {})
  };

  // DPDP Consent Gate: only persist to encrypted storage AFTER consent is given, and never
  // clobber an unreadable user-keyed ciphertext before post-auth rehydrateDraftForUser finishes.
  if (consentGiven && !hasPendingProtectedLocalDraft) {
    if (draftMetadata.ownershipProof === 'untrusted_legacy') {
      // Quarantine untrusted_legacy drafts: never re-encrypt with ${deviceId}_${uid} after sign-in.
      saveDraft(state, null, { forceDeviceLegacy: true });
    } else {
      const persistUid = draftMetadata.ownerBoundUid || null;
      const diskDraft = (persistUid && !state.userId) ? { ...state, userId: persistUid } : state;
      saveDraft(diskDraft, persistUid); // async, intentionally fire-and-forget for perf
    }
  }

  if (typeof window !== 'undefined') {
    // Security (SW-07): Clone state for events — never expose the live mutable reference
    window.dispatchEvent(new CustomEvent('smartwill_state_change', {
      detail: { state: deepClone(state), isRemoteUpdate: effectiveIsRemote }
    }));
  }
  return getState();
}

export function resetState(isRemoteUpdate = false) {
  localUserEditGeneration++;
  hasPendingProtectedLocalDraft = false;
  rehydrateInFlight = null;
  draftMetadata = {
    updatedAtClient: 0,
    draftVersion: 0,
    source: null,
    localEditsActive: false,
    ownerBoundUid: null,
    ownershipProof: 'none'
  };
  state = deepClone(defaultState);
  clearDraft();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('smartwill_state_change', {
      detail: { state: deepClone(state), isRemoteUpdate }
    }));
  }
  return getState();
}
