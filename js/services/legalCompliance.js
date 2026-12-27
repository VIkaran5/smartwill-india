/**
 * SmartWill India — Production Legal Compliance Service (Client Runtime)
 *
 * Orchestrates backend legal evaluation (/api/evaluate-legal) during the wizard lifecycle.
 * Ensures the wizard receives authoritative, server-authenticated jurisdiction classification,
 * personal law regime routing, and pre-flight statutory blocker audits before
 * Step 3 inheritance declarations and Will generation.
 *
 * Implements strict request deduplication, generation tracking, canonical input fingerprinting,
 * freshness validation, cache invalidation on legally relevant input changes, and fail-closed error handling.
 *
 * Version: 2.1.6 (Revision 14.1 Forensic Standard)
 */

import { getState, updateState } from '../state/store.js';
import { getAuthHeaders } from './payment.js';
import { logger } from './logger.js';
import { showToast } from '../ui/toast.js';
import { flushAndAwaitCloudSync, acquireCloudSyncHold, awaitInFlightCloudWritesOnly } from './cloudSync.js';

function clearLegalEvalRetryNotice() {
  if (typeof document === 'undefined') return;
  document.getElementById('legalEvalRetryNotice')?.remove();
}

function showLegalEvalRetryNotice(message) {
  if (typeof document === 'undefined') return;
  clearLegalEvalRetryNotice();
  const host =
    document.getElementById('stage4GoaInheritanceDeclarations') ||
    document.getElementById('prePaymentEligibilityBanner') ||
    document.getElementById('toastContainer') ||
    document.body;
  if (!host) return;
  const notice = document.createElement('div');
  notice.id = 'legalEvalRetryNotice';
  notice.setAttribute('role', 'alert');
  notice.className = 'p-3 mt-2 mb-2 text-sm';
  notice.style.cssText = 'background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);border-radius:8px;color:#92400e;';
  const textSpan = document.createElement('span');
  textSpan.textContent = message || 'Your draft was still syncing during legal verification. Please retry.';
  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.id = 'retryLegalEvalBtn';
  retryBtn.dataset.action = 'retry-legal-eval';
  retryBtn.className = 'btn btn-outline btn-sm';
  retryBtn.style.marginLeft = '10px';
  retryBtn.textContent = 'Retry Verification';
  retryBtn.addEventListener('click', () => {
    clearLegalEvalRetryNotice();
    evaluateWillLegalCompliance({ willData: getState(), force: true }).catch(() => {});
  });
  notice.appendChild(textSpan);
  notice.appendChild(retryBtn);
  host.appendChild(notice);
}

export const EVALUATION_LIFECYCLE = {
  IDLE: 'idle',
  PENDING: 'pending',
  COMPLETED: 'completed',
  FAILED: 'failed',
  STALE: 'stale'
};

let currentEvaluationGeneration = 0;
let activeEvaluationTask = null;

/**
 * Computes a deterministic canonical fingerprint of legally relevant inputs.
 * Used to detect in-flight state mutations and verify cached evaluation freshness.
 *
 * @param {Object} willData
 * @returns {string}
 */
export function computeEvaluationInputFingerprint(willData) {
  if (!willData || typeof willData !== 'object') return '';
  const p = willData.personal || willData.testator || {};
  const fam = willData.familyStructure || {};
  const willId = String(willData.willId || willData.id || '').trim();
  const userId = String(willData.userId || '').trim();
  const dob = String(p.dob || '').trim();
  const pob = String(p.pob || p.placeOfBirth || '').trim().toLowerCase();
  const motherName = String(p.motherName || '').trim().toLowerCase();
  const occupation = String(p.occupation || '').trim().toLowerCase();
  const maritalStatus = String(p.maritalStatus || fam.maritalStatus || '').trim().toUpperCase();
  const religion = String(p.religion || '').trim().toLowerCase();
  const gender = String(p.gender || '').trim().toLowerCase();
  const roiDecl = p.roiSelfDeclaration && typeof p.roiSelfDeclaration === 'object'
    ? {
        acknowledged: p.roiSelfDeclaration.acknowledged === true,
        language: p.roiSelfDeclaration.language || null,
        textVersion: p.roiSelfDeclaration.textVersion || null,
        contextFingerprint: p.roiSelfDeclaration.contextFingerprint || null,
        answers: p.roiSelfDeclaration.answers || null
      }
    : null;

  return JSON.stringify({
    willId,
    userId,
    dob,
    pob,
    motherName,
    occupation,
    maritalStatus,
    religion,
    gender,
    ...(roiDecl ? { roiDecl } : {})
  });
}

const SEEDED_PLACEHOLDER_BENEFICIARY_KEYS = new Set(['id', 'name', 'relation', 'phone', 'idType', 'idDigits']);

function isEmptyPlaceholderBeneficiary(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  if (item.name !== undefined && item.name !== null) {
    if (typeof item.name !== 'string' || item.name.trim() !== '') return false;
  }
  const relationIsDefaultOrEmpty = item.relation === undefined ||
    item.relation === null || item.relation === '' || item.relation === 'Spouse';
  if (!relationIsDefaultOrEmpty) return false;
  for (const key of Object.keys(item)) {
    const value = item[key];
    if (value === undefined || value === null) continue;
    if (!SEEDED_PLACEHOLDER_BENEFICIARY_KEYS.has(key)) return false;
    if (key === 'id') {
      if (typeof value !== 'number' && typeof value !== 'string') return false;
      continue;
    }
    if (key === 'phone' || key === 'idType' || key === 'idDigits') {
      if (typeof value !== 'string' || value.trim() !== '') return false;
    }
  }
  return true;
}

function canonicalizeForDigest(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value === undefined ? null : value;
  }
  if (Array.isArray(value)) {
    return value.map(item => canonicalizeForDigest(item));
  }
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) {
      sorted[key] = canonicalizeForDigest(value[key]);
    }
  }
  return sorted;
}

/**
 * Normalizes UI wizard state into a clean API payload without mutating store state.
 * Strips strictly empty placeholder beneficiary rows seeded at Step 1 and omits
 * cleared optional empty-string fields rejected by strict backend Zod string bounds.
 *
 * @param {Object} rawWillData
 * @returns {Object}
 */
export function prepareWillDataForEvaluation(rawWillData) {
  if (!rawWillData || typeof rawWillData !== 'object' || Array.isArray(rawWillData)) {
    return rawWillData;
  }

  const prepared = { ...rawWillData };

  if (Array.isArray(rawWillData.beneficiaries)) {
    prepared.beneficiaries = rawWillData.beneficiaries
      .filter(item => !isEmptyPlaceholderBeneficiary(item))
      .map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const next = { ...item };
        if (next.guardian === '') delete next.guardian;
        if (next.representsChildId === '') delete next.representsChildId;
        return next;
      });
  }

  if (Array.isArray(rawWillData.assets)) {
    prepared.assets = rawWillData.assets.map(asset => {
      if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return asset;
      const next = { ...asset };
      if (next.titleDocType === '') delete next.titleDocType;
      if (next.details && typeof next.details === 'object' && !Array.isArray(next.details)) {
        const nextDetails = { ...next.details };
        if (nextDetails.titleDocType === '') delete nextDetails.titleDocType;
        next.details = nextDetails;
      }
      return next;
    });
  }

  // Preserve explicit residuary key (including empty allocations array on Clear)
  // so server distinguishes explicit Clear from omitted legacy payloads.
  if (Object.prototype.hasOwnProperty.call(rawWillData, 'residuary')) {
    const rawRes = rawWillData.residuary;
    const isResObj = rawRes && typeof rawRes === 'object' && !Array.isArray(rawRes);
    prepared.residuary = {
      allocations: isResObj && Array.isArray(rawRes.allocations)
        ? rawRes.allocations.map(item => (item && typeof item === 'object'
            ? { beneficiaryId: item.beneficiaryId, percentage: item.percentage }
            : item))
        : []
    };
  }

  // Preserve explicit trustees key (with empty strings when cleared) so the server
  // distinguishes user clears from omitted legacy payloads (Item 3).
  if (Object.prototype.hasOwnProperty.call(rawWillData, 'trustees')) {
    const rawTr = rawWillData.trustees;
    const isObj = rawTr && typeof rawTr === 'object' && !Array.isArray(rawTr);
    prepared.trustees = {
      primaryName: isObj && typeof rawTr.primaryName === 'string' ? rawTr.primaryName.trim() : '',
      alternateName: isObj && typeof rawTr.alternateName === 'string' ? rawTr.alternateName.trim() : ''
    };
  }

  return prepared;
}

function normalizeTrusteesForDigest(trustees) {
  if (!trustees || typeof trustees !== 'object' || Array.isArray(trustees)) return null;
  const out = {};
  if (typeof trustees.primaryName === 'string' && trustees.primaryName.trim() !== '') {
    out.primaryName = trustees.primaryName.trim();
  }
  if (typeof trustees.alternateName === 'string' && trustees.alternateName.trim() !== '') {
    out.alternateName = trustees.alternateName.trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}

function computeEvaluationPayloadDigest(willData, orderId = null) {
  if (!willData || typeof willData !== 'object') return '';
  return JSON.stringify(canonicalizeForDigest({
    orderId: orderId || null,
    personal: willData.personal || null,
    familyStructure: willData.familyStructure || null,
    matrimonial: willData.matrimonial || null,
    assetInventoryDeclaration: willData.assetInventoryDeclaration || null,
    assets: willData.assets || null,
    debts: willData.debts || null,
    hasNoEnforceableDebtsDeclared: willData.hasNoEnforceableDebtsDeclared ?? null,
    lifetimeGifts: willData.lifetimeGifts || null,
    hasNoLifetimeGiftsDeclared: willData.hasNoLifetimeGiftsDeclared ?? null,
    collations: willData.collations || null,
    hasNoCollationsDeclared: willData.hasNoCollationsDeclared ?? null,
    beneficiaries: willData.beneficiaries || null,
    residuary: (willData.residuary && Array.isArray(willData.residuary.allocations) && willData.residuary.allocations.length > 0)
      ? willData.residuary
      : null,
    trustees: normalizeTrusteesForDigest(willData.trustees),
    executor: willData.executor || null,
    witnesses: willData.witnesses || null,
    schemaVersion: willData.schemaVersion ?? null,
    notes: willData.notes ?? null
  }));
}

/**
 * Returns the current evaluation generation counter.
 *
 * @returns {number}
 */
export function getCurrentEvaluationGeneration() {
  return currentEvaluationGeneration;
}

/**
 * Returns the current evaluation lifecycle state.
 *
 * @param {Object} [state=getState()]
 * @returns {Object}
 */
export function getEvaluationLifecycle(state = getState()) {
  const lifecycle = state?.legalEvaluationLifecycle;
  if (!lifecycle || typeof lifecycle !== 'object') {
    return {
      status: EVALUATION_LIFECYCLE.IDLE,
      willId: null,
      inputFingerprint: null,
      generation: currentEvaluationGeneration,
      startedAt: null,
      completedAt: null,
      error: null
    };
  }
  return lifecycle;
}

/**
 * Checks whether the current state contains a fresh, unexpired, and unstale
 * backend legal evaluation matching the active inputs.
 *
 * @param {Object} [state=getState()]
 * @returns {boolean}
 */
export function isEvaluationCurrent(state = getState()) {
  const legalEval = state?.legalEvaluation;
  if (!legalEval || typeof legalEval !== 'object') return false;
  if (legalEval.isStale === true) return false;

  const lifecycle = state?.legalEvaluationLifecycle;
  if (lifecycle && lifecycle.status !== EVALUATION_LIFECYCLE.COMPLETED) {
    return false;
  }

  const context = legalEval.authenticatedServerContext || legalEval.legalEvaluationContext;
  if (!context || !context.claims) return false;

  const expiresAt = Number(context.claims.expiresAt);
  if (!expiresAt || Number.isNaN(expiresAt) || expiresAt <= Date.now()) {
    return false;
  }

  if (legalEval.inputFingerprint) {
    const currentFingerprint = computeEvaluationInputFingerprint(state);
    if (legalEval.inputFingerprint !== currentFingerprint) {
      return false;
    }
  }

  return true;
}

/**
 * Marks the active legal evaluation as stale when legally relevant inputs
 * (e.g. date of birth, place of birth, religion, marital status) are modified.
 * Increments generation counter to invalidate any pending in-flight response.
 */
export function markEvaluationStale() {
  currentEvaluationGeneration++;
  const state = getState();
  const currentLifecycle = getEvaluationLifecycle(state);
  const patch = {
    legalEvaluationLifecycle: {
      ...currentLifecycle,
      status: EVALUATION_LIFECYCLE.STALE,
      generation: currentEvaluationGeneration
    }
  };
  if (state?.legalEvaluation && state.legalEvaluation.isStale !== true) {
    patch.legalEvaluation = {
      ...state.legalEvaluation,
      isStale: true
    };
  }
  updateState(patch);
}

/**
 * Completely invalidates and removes the stored legal evaluation.
 */
export function invalidateLegalEvaluation() {
  currentEvaluationGeneration++;
  activeEvaluationTask = null;
  updateState({
    legalEvaluation: null,
    legalEvaluationError: null,
    legalEvaluationLifecycle: {
      status: EVALUATION_LIFECYCLE.IDLE,
      willId: null,
      inputFingerprint: null,
      generation: currentEvaluationGeneration,
      startedAt: null,
      completedAt: null,
      error: null
    }
  });
}

/**
 * Evaluates statutory legal compliance via backend API (/api/evaluate-legal)
 * and populates the wizard state (state.legalEvaluation) with the authoritative result.
 *
 * Deduplicates concurrent requests, detects in-flight input modifications via generation tracking,
 * handles network/server errors fail-closed, and binds the evaluated Version 3 context token.
 *
 * @param {Object} [options={}]
 * @param {Object} [options.willData=null]
 * @param {string|null} [options.orderId=null]
 * @param {boolean} [options.force=false]
 * @returns {Promise<Object>} Authoritative legalEvaluation response
 */
function resolveActiveWillId(candidateState) {
  const s = candidateState || getState();
  const user = (typeof window !== 'undefined' && window.currentUser)
    || (typeof firebase !== 'undefined' && firebase.auth ? firebase.auth().currentUser : null);
  return String(
    s?.willId || s?.id || (user ? `will-${user.uid}` : null)
    || (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_current_will_id') : null) || 'draft-will'
  ).trim();
}

/**
 * Validates request identity, generation counter, and input fingerprint
 * before permitting any asynchronous state mutation.
 *
 * Enforces:
 * 1. Active Will ID in store matches request targetWillId.
 * 2. Store lifecycle willId and generation match request targetWillId and requestGeneration.
 * 3. Store lifecycle inputFingerprint matches requestFingerprint.
 * 4. Current computed state fingerprint matches requestFingerprint.
 */
function getStaleReason({
  targetWillId,
  requestGeneration,
  requestFingerprint,
  candidateState = null
}) {
  const latestState = candidateState || getState();
  const latestLifecycle = getEvaluationLifecycle(latestState);
  const latestWillId = resolveActiveWillId(latestState);
  const latestFingerprint = computeEvaluationInputFingerprint(latestState);

  let reason = null;
  if (latestWillId !== targetWillId) reason = 'willId_mismatch';
  else if (latestLifecycle.willId !== targetWillId) reason = 'lifecycle_willId_mismatch';
  else if (latestLifecycle.generation !== requestGeneration) reason = 'generation_mismatch';
  else if (latestLifecycle.inputFingerprint !== requestFingerprint) reason = 'lifecycle_fingerprint_mismatch';
  else if (latestFingerprint !== requestFingerprint) reason = 'state_fingerprint_mismatch';

  return {
    stale: reason !== null,
    reason,
    targetWillId,
    latestWillId,
    lifecycleWillId: latestLifecycle.willId,
    requestGeneration,
    latestGeneration: latestLifecycle.generation,
    requestFingerprint,
    lifecycleFingerprint: latestLifecycle.inputFingerprint,
    latestFingerprint
  };
}

function isRequestCurrentAndActive(params) {
  return !getStaleReason(params).stale;
}

/**
 * Evaluates statutory legal compliance via backend API (/api/evaluate-legal)
 * and populates the wizard state (state.legalEvaluation) with the authoritative result.
 *
 * Strictly single-flight: only ONE /api/evaluate-legal call may be in flight at a time.
 * Callers arriving while an evaluation is running await it first and reuse its result
 * only when the draft is unchanged (matching willId, orderId, fingerprint, digest) and
 * allowed (!force || reuseIfUnchanged); otherwise they evaluate again sequentially.
 */
export async function evaluateWillLegalCompliance({
  willData = null,
  orderId = null,
  force = false,
  reuseIfUnchanged = false
} = {}) {
  const normalizedOrderId = orderId || null;

  // Wait sequentially for any running evaluate-legal call; never launch two concurrently.
  while (activeEvaluationTask) {
    const running = activeEvaluationTask;
    let settledOk = false;
    let settledResult = null;
    try {
      settledResult = await running.promise;
      settledOk = true;
    } catch (_) {
      settledOk = false;
    }

    const postState = willData || getState();
    const liveState = getState();
    const postPrepared = prepareWillDataForEvaluation(postState);
    const livePrepared = prepareWillDataForEvaluation(liveState);
    const postWillId = resolveActiveWillId(postState);
    const postFingerprint = computeEvaluationInputFingerprint(postState);
    const liveFingerprint = computeEvaluationInputFingerprint(liveState);
    const postDigest = computeEvaluationPayloadDigest(postPrepared, normalizedOrderId);
    const liveDigest = computeEvaluationPayloadDigest(livePrepared, normalizedOrderId);

    const draftUnchanged =
      running.willId === postWillId &&
      running.orderId === normalizedOrderId &&
      running.fingerprint === postFingerprint &&
      running.fingerprint === liveFingerprint &&
      running.digest === postDigest &&
      running.digest === liveDigest;

    if (
      settledOk &&
      draftUnchanged &&
      (!force || reuseIfUnchanged) &&
      settledResult &&
      settledResult.isStale !== true &&
      settledResult.legalEvaluationContext &&
      settledResult.legalEvaluationContext.claims &&
      settledResult.legalEvaluationContext.signature
    ) {
      return settledResult;
    }
    if (activeEvaluationTask === running) {
      // Defensive guard against re-entrancy loops if finally hasn't cleared yet
      break;
    }
  }

  const state = getState();
  const effectiveWillData = willData || state;
  const targetWillId = resolveActiveWillId(effectiveWillData);
  const preparedWillData = prepareWillDataForEvaluation(effectiveWillData);
  const requestFingerprint = computeEvaluationInputFingerprint(effectiveWillData);
  const requestPayloadDigest = computeEvaluationPayloadDigest(preparedWillData, normalizedOrderId);

  // Freshness check: when orderId is omitted and neither personal metadata nor complete payload changed, reuse cache
  if (!force && !normalizedOrderId && isEvaluationCurrent(state)) {
    const cachedFingerprint = computeEvaluationInputFingerprint(state);
    const cachedDigest = state.legalEvaluation?.payloadDigest;
    if (
      cachedFingerprint === requestFingerprint &&
      cachedDigest !== undefined &&
      cachedDigest === requestPayloadDigest
    ) {
      return state.legalEvaluation;
    }
  }

  const requestGeneration = ++currentEvaluationGeneration;

  // Set pending lifecycle before backend request begins
  updateState({
    legalEvaluationLifecycle: {
      status: EVALUATION_LIFECYCLE.PENDING,
      willId: targetWillId,
      inputFingerprint: requestFingerprint,
      generation: requestGeneration,
      startedAt: Date.now(),
      completedAt: null,
      error: null
    }
  });

  let taskEntry = null;
  const thisPromise = (async () => {
    let releaseCloudHold = null;
    try {
      let headers = {};
      try {
        headers = await getAuthHeaders();
      } catch (authErr) {
        logger.warn('[Legal Compliance] Auth headers unavailable; proceeding with public headers', authErr.message);
      }

      const apiBase = (typeof window !== 'undefined' && window.location && (window.location.protocol === 'capacitor:' || window.location.protocol === 'file:' || (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())))
        ? 'https://www.smartwillindia.in' : '';

      let response = null;
      let responseData = {};
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await flushAndAwaitCloudSync({ timeoutMs: 15000 });
        releaseCloudHold = acquireCloudSyncHold({ timeoutMs: 15000 });
        await awaitInFlightCloudWritesOnly({ timeoutMs: 15000 });

        response = await fetch(`${apiBase}/api/evaluate-legal`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...headers
          },
          body: JSON.stringify({
            willId: targetWillId,
            orderId,
            willData: preparedWillData,
            saveBeforeEvaluate: true
          })
        });

        responseData = await response.json().catch(() => ({}));
        const attemptCode = responseData.blockerCode || responseData.error || '';
        const isConcurrent409 = response.status === 409 && attemptCode === 'ERR_CONCURRENT_WILL_MODIFICATION';
        if (isConcurrent409 && attempt === 0) {
          releaseCloudHold();
          releaseCloudHold = null;
          logger.warn('[Legal Compliance] Draft changed concurrently (409); re-syncing and retrying once.');
          continue;
        }
        break;
      }

      if (releaseCloudHold) {
        releaseCloudHold();
        releaseCloudHold = null;
      }

      if (!response.ok || !responseData.success) {
        const errCode = responseData.blockerCode || 'ERR_LEGAL_EVALUATION_FAILED';
        const errMsg = responseData.error || 'Server-side legal evaluation failed.';
        logger.error('[Legal Compliance] Evaluation request failed:', errCode, errMsg);

        const latestState = getState();
        const latestLifecycle = getEvaluationLifecycle(latestState);

        if (isRequestCurrentAndActive({
          targetWillId,
          requestGeneration,
          requestFingerprint,
          candidateState: latestState
        })) {
          updateState({
            legalEvaluation: null,
            legalEvaluationError: errCode,
            legalEvaluationLifecycle: {
              status: EVALUATION_LIFECYCLE.FAILED,
              willId: targetWillId,
              inputFingerprint: requestFingerprint,
              generation: requestGeneration,
              startedAt: latestLifecycle.startedAt,
              completedAt: Date.now(),
              error: errCode
            }
          });

          if (response.status === 409 && errCode === 'ERR_CONCURRENT_WILL_MODIFICATION') {
            showLegalEvalRetryNotice('Your draft changed while legal verification was running. Click Retry Verification to check again.');
          }

          if (typeof showToast === 'function') {
            showToast('error', 'Legal Verification Failed', errMsg);
          }
        } else {
          logger.warn('[Legal Compliance] Discarding evaluation failure for inactive will/stale generation/outdated inputs:', {
            targetWillId,
            requestGeneration,
            requestFingerprint
          });
        }

        const error = new Error(`[${errCode}] ${errMsg}`);
        error.blockerCode = errCode;
        error.details = responseData.details;
        throw error;
      }
      clearLegalEvalRetryNotice();

      // Validate required response contracts
      const contextToken = responseData.legalEvaluationContext;
      if (!contextToken || !contextToken.claims || !contextToken.signature) {
        const err = new Error('[ERR_MALFORMED_EVALUATION_RESPONSE] Backend response missing legalEvaluationContext token.');
        err.blockerCode = 'ERR_MALFORMED_EVALUATION_RESPONSE';
        const latestState = getState();
        const latestLifecycle = getEvaluationLifecycle(latestState);

        if (isRequestCurrentAndActive({
          targetWillId,
          requestGeneration,
          requestFingerprint,
          candidateState: latestState
        })) {
          updateState({
            legalEvaluation: null,
            legalEvaluationError: err.blockerCode,
            legalEvaluationLifecycle: {
              status: EVALUATION_LIFECYCLE.FAILED,
              willId: targetWillId,
              inputFingerprint: requestFingerprint,
              generation: requestGeneration,
              startedAt: latestLifecycle.startedAt,
              completedAt: Date.now(),
              error: err.blockerCode
            }
          });
        } else {
          logger.warn('[Legal Compliance] Discarding malformed response error for inactive will/stale generation/outdated inputs:', {
            targetWillId,
            requestGeneration,
            requestFingerprint
          });
        }
        throw err;
      }

      // Check whether state changed or will changed while the request was in flight
      const latestState = getState();
      const staleCheck = getStaleReason({
        targetWillId,
        requestGeneration,
        requestFingerprint,
        candidateState: latestState
      });
      if (staleCheck.stale) {
        logger.warn('[Legal Compliance] Stale in-flight evaluation response discarded', staleCheck);
        const latestLifecycle = getEvaluationLifecycle(latestState);
        const latestWillId = resolveActiveWillId(latestState);
        const latestFingerprint = computeEvaluationInputFingerprint(latestState);
        if (
          isRequestCurrentAndActive({
            targetWillId,
            requestGeneration,
            requestFingerprint,
            candidateState: latestState
          }) &&
          latestLifecycle.status === EVALUATION_LIFECYCLE.PENDING
        ) {
          const patch = {};
          if (latestState?.legalEvaluation && latestState.legalEvaluation.isStale !== true) {
            patch.legalEvaluation = {
              ...latestState.legalEvaluation,
              isStale: true
            };
          }
          patch.legalEvaluationLifecycle = {
            ...latestLifecycle,
            status: EVALUATION_LIFECYCLE.STALE,
            completedAt: Date.now()
          };
          updateState(patch);
        } else {
          logger.warn('[Legal Compliance] Discarding stale evaluation response without mutating active state/lifecycle for outdated inputs or inactive will:', {
            targetWillId,
            requestGeneration,
            requestFingerprint,
            latestWillId,
            latestGeneration: latestLifecycle.generation,
            latestFingerprint
          });
        }
        const staleErr = new Error('[ERR_EVALUATION_STALE] In-flight evaluation discarded due to subsequent input modification.');
        staleErr.blockerCode = 'ERR_EVALUATION_STALE';
        staleErr.isStale = true;
        throw staleErr;
      }

      // Store authoritative backend-authenticated legal evaluation
      const legalEvaluationPayload = {
        ...responseData,
        authenticatedServerContext: contextToken,
        evaluatedAt: Date.now(),
        inputFingerprint: requestFingerprint,
        payloadDigest: requestPayloadDigest,
        isStale: false
      };

      const latestLifecycle = getEvaluationLifecycle(getState());
      if (isRequestCurrentAndActive({
        targetWillId,
        requestGeneration,
        requestFingerprint
      })) {
        updateState({
          legalEvaluation: legalEvaluationPayload,
          legalEvaluationError: null,
          legalEvaluationLifecycle: {
            status: EVALUATION_LIFECYCLE.COMPLETED,
            willId: targetWillId,
            inputFingerprint: requestFingerprint,
            generation: requestGeneration,
            startedAt: latestLifecycle.startedAt || Date.now(),
            completedAt: Date.now(),
            error: null
          }
        });
      } else {
        logger.warn('[Legal Compliance] Discarding successful evaluation payload for inactive will/stale generation/outdated inputs:', {
          targetWillId,
          requestGeneration,
          requestFingerprint
        });
      }

      return legalEvaluationPayload;
    } catch (err) {
      const latestState = getState();
      const latestLifecycle = getEvaluationLifecycle(latestState);
      if (
        isRequestCurrentAndActive({
          targetWillId,
          requestGeneration,
          requestFingerprint,
          candidateState: latestState
        }) &&
        latestLifecycle.status === EVALUATION_LIFECYCLE.PENDING
      ) {
        updateState({
          legalEvaluationLifecycle: {
            status: err.isStale ? EVALUATION_LIFECYCLE.STALE : EVALUATION_LIFECYCLE.FAILED,
            willId: targetWillId,
            inputFingerprint: requestFingerprint,
            generation: requestGeneration,
            startedAt: latestLifecycle.startedAt,
            completedAt: Date.now(),
            error: err.blockerCode || err.message
          }
        });
      }
      throw err;
    } finally {
      if (releaseCloudHold) {
        releaseCloudHold();
        releaseCloudHold = null;
      }
      if (activeEvaluationTask === taskEntry) {
        activeEvaluationTask = null;
      }
    }
  })();

  taskEntry = {
    promise: thisPromise,
    willId: targetWillId,
    orderId: normalizedOrderId,
    fingerprint: requestFingerprint,
    digest: requestPayloadDigest
  };
  activeEvaluationTask = taskEntry;
  return thisPromise;
}
