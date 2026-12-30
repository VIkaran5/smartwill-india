import { getState, updateState } from '../state/store.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';
import { getCryptographicContextVerifier, verifyServerContextToken } from '../legal/evidenceValidator.js';
import { markEvaluationStale } from '../services/legalCompliance.js';
import { currentLang } from '../i18n/index.js';
import {
  ROI_SELF_DECL_VERSION,
  ROI_SELF_DECL_QUESTIONS,
  ROI_SELF_DECL_UI_TEXT,
  CANONICAL_ROI_SELF_DECL_TEXT,
  computeLocalizedDeclarationHash,
  computeRoiContextFingerprint,
  detectGoaDamanDiuSignals,
  validateRoiSelfDeclaration,
  isProductionRoiHost
} from '../legal/roiSelfDeclaration.js';

const FIELD_ID = 'stage4GoaPersonalMetadata';
const ROI_SECTION_ID = 'roiSelfDeclarationSection';
const ROI_STEP5_ACK_HOST_ID = 'roiStep5AckHost';
const ROI_STEP5_ACK_SECTION_ID = 'roiStep5AckSection';
let roiWindowListenersBound = false;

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

  const lang = getEffectiveRoiLang();
  const metaUi = (ROI_SELF_DECL_UI_TEXT[lang] || ROI_SELF_DECL_UI_TEXT.en).additionalMeta;

  const section = document.createElement('section');
  section.id = FIELD_ID;
  section.className = 'glass-card p-3 mt-3';
  section.setAttribute('aria-labelledby', 'stage4GoaMetadataTitle');
  section.innerHTML = `
    <h3 id="stage4GoaMetadataTitle">${escapeAttribute(metaUi.title)}</h3>
    <p id="stage4GoaMetadataHelp" class="form-help-text">${escapeAttribute(metaUi.help)}</p>
    <div class="grid grid-2">
      <div class="form-group">
        <label class="form-label" for="stage4PlaceOfBirth"><span id="stage4PobLabel">${escapeAttribute(metaUi.pob)}</span> <span class="required">*</span></label>
        <input id="stage4PlaceOfBirth" type="text" class="form-control" maxlength="200" autocomplete="off" value="${escapeAttribute(personal.pob || personal.placeOfBirth)}" required>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4MotherName"><span id="stage4MotherLabel">${escapeAttribute(metaUi.motherName)}</span> <span class="required">*</span></label>
        <input id="stage4MotherName" type="text" class="form-control" maxlength="200" autocomplete="off" value="${escapeAttribute(personal.motherName)}" required>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4Occupation"><span id="stage4OccupationLabel">${escapeAttribute(metaUi.occupation)}</span> <span class="required">*</span></label>
        <input id="stage4Occupation" type="text" class="form-control" maxlength="120" autocomplete="organization-title" value="${escapeAttribute(personal.occupation)}" required>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4MaritalStatus"><span id="stage4MaritalLabel">${escapeAttribute(metaUi.maritalStatus)}</span> <span class="required">*</span></label>
        <select id="stage4MaritalStatus" class="form-select" required>
          <option value="">${escapeAttribute(metaUi.maritalPlaceholder)}</option>
          <option value="SINGLE" ${maritalStatus === 'SINGLE' || maritalStatus === 'Single' ? 'selected' : ''}>${escapeAttribute(metaUi.maritalSingle)}</option>
          <option value="MARRIED" ${maritalStatus === 'MARRIED' || maritalStatus === 'Married' ? 'selected' : ''}>${escapeAttribute(metaUi.maritalMarried)}</option>
          <option value="WIDOWED" ${maritalStatus === 'WIDOWED' || maritalStatus === 'Widowed' ? 'selected' : ''}>${escapeAttribute(metaUi.maritalWidowed)}</option>
          <option value="DIVORCED" ${maritalStatus === 'DIVORCED' || maritalStatus === 'Divorced' ? 'selected' : ''}>${escapeAttribute(metaUi.maritalDivorced)}</option>
          <option value="SEPARATED" ${maritalStatus === 'SEPARATED' || maritalStatus === 'Separated' ? 'selected' : ''}>${escapeAttribute(metaUi.maritalSeparated)}</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label" for="stage4Age" id="stage4AgeLabel">${escapeAttribute(metaUi.ageLabel)}</label>
        <input id="stage4Age" type="number" class="form-control" value="${age}" readonly aria-readonly="true">
        <small id="stage4AgeHelp" class="form-help-text">${escapeAttribute(metaUi.ageHelp)}</small>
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
  initRoiSelfDeclarationSection(section);
  return true;
}

function getEffectiveRoiLang() {
  return (currentLang === 'te' || currentLang === 'hi') ? currentLang : 'en';
}

function isRoiSelfDeclarationUiAvailable(state) {
  if (state?.legalEvaluation && typeof state.legalEvaluation.roiSelfDeclarationEnabled === 'boolean') {
    return state.legalEvaluation.roiSelfDeclarationEnabled;
  }
  return !isProductionRoiHost();
}

export function syncRoiSelfDeclarationUiFromState(state = getState()) {
  const hostSection = document.getElementById(FIELD_ID);
  if (!hostSection) return false;
  let roiEl = document.getElementById(ROI_SECTION_ID);
  if (!isRoiSelfDeclarationUiAvailable(state)) {
    if (roiEl) roiEl.remove();
    return false;
  }
  if (!roiEl) {
    roiEl = document.createElement('section');
    roiEl.id = ROI_SECTION_ID;
    roiEl.className = 'glass-card p-3 mt-3';
    roiEl.setAttribute('aria-labelledby', 'roiSelfDeclHeading');
    hostSection.insertAdjacentElement('afterend', roiEl);
  }
  renderRoiSelfDeclarationMarkup(roiEl, state);
  return true;
}

function invalidateStaleRoiDeclarationIfNeeded(nextState) {
  const decl = nextState?.personal?.roiSelfDeclaration;
  if (!decl || typeof decl !== 'object' || Array.isArray(decl)) return false;
  const signals = detectGoaDamanDiuSignals(nextState.personal || {}, nextState);
  const currentFp = computeRoiContextFingerprint(nextState.personal || {}, nextState);
  if (signals.detected) {
    updateState({ personal: { roiSelfDeclaration: null } });
    markEvaluationStale();
    return true;
  }
  if (decl.acknowledged === true && decl.contextFingerprint && decl.contextFingerprint !== currentFp) {
    updateState({
      personal: {
        roiSelfDeclaration: {
          ...decl,
          acknowledged: false,
          invalidatedByChange: true,
          invalidatedAt: new Date().toISOString(),
          contextFingerprint: currentFp,
          signedByUid: null,
          signedAt: null
        }
      }
    });
    markEvaluationStale();
    return true;
  }
  return false;
}

function renderRoiSelfDeclarationMarkup(roiEl, state, force = false) {
  const lang = getEffectiveRoiLang();
  const ui = ROI_SELF_DECL_UI_TEXT[lang] || ROI_SELF_DECL_UI_TEXT.en;
  const personal = state?.personal || {};
  const decl = (personal.roiSelfDeclaration && typeof personal.roiSelfDeclaration === 'object' && !Array.isArray(personal.roiSelfDeclaration))
    ? personal.roiSelfDeclaration
    : {};
  const answers = (decl.answers && typeof decl.answers === 'object' && !Array.isArray(decl.answers)) ? decl.answers : {};
  const signals = detectGoaDamanDiuSignals(personal, state);
  const check = validateRoiSelfDeclaration(personal, { fullWill: state, requireServerStamp: false });
  const renderKey = JSON.stringify({
    lang,
    detected: signals.detected,
    valid: check.valid,
    code: check.code || null,
    acknowledged: decl.acknowledged === true,
    answers
  });
  if (!force && roiEl.dataset && roiEl.dataset.roiRenderKey === renderKey) {
    return;
  }
  if (roiEl.dataset) {
    roiEl.dataset.roiRenderKey = renderKey;
  }

  const readyMsg = ui.readyNotice || 'All 6 questions answered "No". Please confirm the final acknowledgement on Step 5 (Review).';
  const incompleteMsg = ui.incompleteNotice || 'Complete all 6 questions above. Final confirmation is collected on Step 5 (Review).';
  const lockedTopMsg = ui.lockedTopNotice || ui.blockedNotice;

  // Inspect actual answers directly so acknowledged=false NEVER masks YES, UNSURE, or blank
  // answers under ERR_ROI_DECLARATION_NOT_ACKNOWLEDGED.
  const hasYesOrUnsure = ROI_SELF_DECL_QUESTIONS.some((q) => answers[q.id] === 'YES' || answers[q.id] === 'UNSURE');
  const allSixExplicitNo = ROI_SELF_DECL_QUESTIONS.every((q) => answers[q.id] === 'NO');

  const lockedTopHtml = signals.detected
    ? `<div id="roiSelfDeclLockedNotice" role="alert" class="p-2 mt-2 text-xs" style="background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.45);border-radius:6px;color:#b91c1c;font-weight:600;">${escapeAttribute(lockedTopMsg)}</div>`
    : '';

  let statusHtml = '';
  if (signals.detected) {
    statusHtml = `<div id="roiSelfDeclStatus" class="mt-2 p-2 text-xs" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.35);border-radius:6px;color:#b91c1c;">${escapeAttribute(ui.blockedNotice)}</div>`;
  } else if (hasYesOrUnsure) {
    statusHtml = `<div id="roiSelfDeclStatus" class="mt-2 p-2 text-xs" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.35);border-radius:6px;color:#b91c1c;">${escapeAttribute(ui.blockedNotice)}</div>`;
  } else if (allSixExplicitNo && (check.valid || check.code === 'ERR_ROI_DECLARATION_NOT_ACKNOWLEDGED')) {
    statusHtml = `<div id="roiSelfDeclStatus" class="mt-2 p-2 text-xs" style="background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.35);border-radius:6px;color:#065f46;">&#10003; ${escapeAttribute(readyMsg)}</div>`;
  } else if (Object.keys(answers).length > 0) {
    statusHtml = `<div id="roiSelfDeclStatus" class="mt-2 p-2 text-xs" style="background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.35);border-radius:6px;color:#92400e;">${escapeAttribute(incompleteMsg)}</div>`;
  } else {
    statusHtml = `<div id="roiSelfDeclStatus" class="mt-2 text-xs text-muted">${escapeAttribute(incompleteMsg)}</div>`;
  }

  const questionsHtml = ROI_SELF_DECL_QUESTIONS.map((q, idx) => {
    const qText = (q.labels && (q.labels[lang] || q.labels.en)) || q.id;
    const selected = answers[q.id] || '';
    const disabledAttr = signals.detected ? 'disabled' : '';
    const nameAttr = `roiDeclQ_${q.id}`;
    return `
      <fieldset class="mt-2 p-2" style="border:1px solid rgba(148,163,184,0.3);border-radius:6px;min-width:0;max-width:100%;box-sizing:border-box;" data-roi-question="${escapeAttribute(q.id)}">
        <legend class="text-sm font-medium" style="float:left;width:100%;margin-bottom:6px;padding:0;line-height:1.4;overflow-wrap:break-word;box-sizing:border-box;">${idx + 1}. ${escapeAttribute(qText)}</legend>
        <div style="clear:both;display:flex;gap:14px;flex-wrap:wrap;">
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="radio" name="${nameAttr}" value="NO" ${selected === 'NO' ? 'checked' : ''} ${disabledAttr}>
            <span>${escapeAttribute(ui.no)}</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="radio" name="${nameAttr}" value="YES" ${selected === 'YES' ? 'checked' : ''} ${disabledAttr}>
            <span>${escapeAttribute(ui.yes)}</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="radio" name="${nameAttr}" value="UNSURE" ${selected === 'UNSURE' ? 'checked' : ''} ${disabledAttr}>
            <span>${escapeAttribute(ui.unsure)}</span>
          </label>
        </div>
      </fieldset>`;
  }).join('');

  roiEl.innerHTML = `
    <h3 id="roiSelfDeclHeading">${escapeAttribute(ui.title)}</h3>
    <p class="form-help-text">${escapeAttribute(ui.subtitle)}</p>
    <div id="roiPrePaymentWarningNotice" class="p-2 mt-2 text-xs" style="background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);border-radius:6px;color:#92400e;">
      ${escapeAttribute(ui.prePaymentWarning)}
    </div>
    ${lockedTopHtml}
    ${questionsHtml}
    ${statusHtml}
    <div class="mt-2">
      <button type="button" id="roiSelfDeclClearBtn" class="btn btn-outline btn-sm">${escapeAttribute(ui.clearBtn)}</button>
    </div>
  `;

  const persistSelectionFromDom = () => {
    const current = getState();
    const prevDecl = (current?.personal?.roiSelfDeclaration && typeof current.personal.roiSelfDeclaration === 'object')
      ? current.personal.roiSelfDeclaration
      : {};
    const curLang = getEffectiveRoiLang();
    const nextAnswers = {};
    for (const q of ROI_SELF_DECL_QUESTIONS) {
      const checkedRadio = roiEl.querySelector(`input[name="roiDeclQ_${q.id}"]:checked`);
      if (checkedRadio && (checkedRadio.value === 'NO' || checkedRadio.value === 'YES' || checkedRadio.value === 'UNSURE')) {
        nextAnswers[q.id] = checkedRadio.value;
      }
    }
    const nextDecl = {
      version: ROI_SELF_DECL_VERSION,
      textVersion: ROI_SELF_DECL_VERSION,
      language: curLang,
      localizedTextHash: computeLocalizedDeclarationHash(curLang, ROI_SELF_DECL_VERSION),
      answers: nextAnswers,
      acknowledged: false,
      invalidatedByChange: prevDecl.acknowledged === true ? true : Boolean(prevDecl.invalidatedByChange),
      contextFingerprint: computeRoiContextFingerprint(current.personal || {}, current),
      declarationText: CANONICAL_ROI_SELF_DECL_TEXT
    };
    markEvaluationStale();
    updateState({ personal: { roiSelfDeclaration: nextDecl } });
    renderRoiSelfDeclarationMarkup(roiEl, getState());
    syncRoiStep5AcknowledgementUiFromState(getState());
  };

  roiEl.querySelectorAll('input[type="radio"]').forEach((inputEl) => {
    inputEl.addEventListener('change', persistSelectionFromDom);
  });

  roiEl.querySelector('#roiSelfDeclClearBtn')?.addEventListener('click', () => {
    markEvaluationStale();
    updateState({ personal: { roiSelfDeclaration: null } });
    renderRoiSelfDeclarationMarkup(roiEl, getState());
    syncRoiStep5AcknowledgementUiFromState(getState());
  });
}

export function syncRoiStep5AcknowledgementUiFromState(state = getState()) {
  const host = document.getElementById(ROI_STEP5_ACK_HOST_ID);
  if (!host) return false;
  let ackEl = document.getElementById(ROI_STEP5_ACK_SECTION_ID);
  if (!isRoiSelfDeclarationUiAvailable(state)) {
    if (ackEl) ackEl.remove();
    return false;
  }
  if (!ackEl) {
    ackEl = document.createElement('section');
    ackEl.id = ROI_STEP5_ACK_SECTION_ID;
    ackEl.className = 'glass-card p-3 mt-4 mb-3';
    ackEl.setAttribute('aria-labelledby', 'roiStep5AckHeading');
    host.appendChild(ackEl);
  }
  const lang = getEffectiveRoiLang();
  const ui = ROI_SELF_DECL_UI_TEXT[lang] || ROI_SELF_DECL_UI_TEXT.en;
  const personal = state?.personal || {};
  const decl = (personal.roiSelfDeclaration && typeof personal.roiSelfDeclaration === 'object' && !Array.isArray(personal.roiSelfDeclaration))
    ? personal.roiSelfDeclaration
    : {};
  const answers = (decl.answers && typeof decl.answers === 'object' && !Array.isArray(decl.answers)) ? decl.answers : {};
  const hasYesOrUnsure = ROI_SELF_DECL_QUESTIONS.some((q) => answers[q.id] === 'YES' || answers[q.id] === 'UNSURE');
  const signals = detectGoaDamanDiuSignals(personal, state);
  const currentFp = computeRoiContextFingerprint(personal, state);
  const staleByFp = Boolean(decl.contextFingerprint && decl.contextFingerprint !== currentFp);
  const isInvalidated = Boolean(decl.invalidatedByChange || (decl.acknowledged === true && staleByFp));
  const check = validateRoiSelfDeclaration(personal, { fullWill: state, requireServerStamp: false });
  const isBlockedForConfirm = signals.detected || hasYesOrUnsure;
  const confirmChecked = !isBlockedForConfirm && !staleByFp && decl.acknowledged === true ? 'checked' : '';
  const confirmDisabled = isBlockedForConfirm ? 'disabled' : '';

  const invalidatedHtml = isInvalidated
    ? `<div id="roiInvalidatedNotice" role="alert" class="p-2 mt-2 mb-2 text-xs" style="background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);border-radius:6px;color:#92400e;">
        ${escapeAttribute(ui.invalidatedNotice)}
        <a href="#roiSelfDeclarationSection" id="roiReviewStep1Link" style="text-decoration:underline;font-weight:600;margin-left:6px;color:#92400e;">${escapeAttribute(ui.reviewStep1Link)}</a>
      </div>`
    : '';

  const statusHtml = isBlockedForConfirm
    ? `<div class="mt-2 p-2 text-xs" style="background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.35);border-radius:6px;color:#b91c1c;">${escapeAttribute(signals.detected ? (ui.lockedTopNotice || ui.blockedNotice) : ui.blockedNotice)} <a href="#roiSelfDeclarationSection" id="roiReviewStep1BlockedLink" style="text-decoration:underline;font-weight:600;color:#b91c1c;">${escapeAttribute(ui.reviewStep1BlockedLink)}</a></div>`
    : (check.valid
      ? `<div class="mt-2 p-2 text-xs" style="background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.35);border-radius:6px;color:#065f46;">&#10003; ${escapeAttribute(ui.confirmedStatus)}</div>`
      : '');

  ackEl.innerHTML = `
    <h3 id="roiStep5AckHeading">${escapeAttribute(ui.title)} — ${escapeAttribute(ui.finalConfirmationSuffix)}</h3>
    <div class="p-2 mt-2 text-xs" style="background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);border-radius:6px;color:#92400e;">
      ${escapeAttribute(ui.prePaymentWarning)}
    </div>
    ${invalidatedHtml}
    <div class="mt-3">
      <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;">
        <input type="checkbox" id="roiSelfDeclConfirmCheckbox" ${confirmChecked} ${confirmDisabled}>
        <span class="text-sm">${escapeAttribute(ui.acknowledgment)}</span>
      </label>
    </div>
    ${statusHtml}
  `;

  ackEl.querySelector('#roiSelfDeclConfirmCheckbox')?.addEventListener('change', (ev) => {
    const current = getState();
    const curDecl = (current?.personal?.roiSelfDeclaration && typeof current.personal.roiSelfDeclaration === 'object')
      ? current.personal.roiSelfDeclaration
      : {};
    const curLang = getEffectiveRoiLang();
    const checked = Boolean(ev.currentTarget && ev.currentTarget.checked);
    const nextDecl = {
      ...curDecl,
      version: ROI_SELF_DECL_VERSION,
      textVersion: ROI_SELF_DECL_VERSION,
      language: curLang,
      localizedTextHash: computeLocalizedDeclarationHash(curLang, ROI_SELF_DECL_VERSION),
      answers: curDecl.answers && typeof curDecl.answers === 'object' ? { ...curDecl.answers } : {},
      acknowledged: checked,
      invalidatedByChange: false,
      contextFingerprint: computeRoiContextFingerprint(current.personal || {}, current),
      declarationText: CANONICAL_ROI_SELF_DECL_TEXT
    };
    markEvaluationStale();
    updateState({ personal: { roiSelfDeclaration: nextDecl } });
    syncRoiStep5AcknowledgementUiFromState(getState());
  });

  ackEl.querySelectorAll('#roiReviewStep1Link, #roiReviewStep1BlockedLink').forEach((link) => {
    link.addEventListener('click', (ev) => {
      ev.preventDefault();
      if (typeof window !== 'undefined' && typeof window.goToStep === 'function') {
        window.goToStep(1);
      }
      document.getElementById(ROI_SECTION_ID)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });
  });

  return true;
}

function initRoiSelfDeclarationSection() {
  syncRoiSelfDeclarationUiFromState(getState());

  if (!roiWindowListenersBound && typeof window !== 'undefined') {
    roiWindowListenersBound = true;
    window.addEventListener('languageChanged', () => {
      const st = getState();
      const decl = st?.personal?.roiSelfDeclaration;
      if (decl && typeof decl === 'object' && !Array.isArray(decl)) {
        const nextLang = getEffectiveRoiLang();
        if (decl.language !== nextLang) {
          updateState({
            personal: {
              roiSelfDeclaration: {
                ...decl,
                language: nextLang,
                textVersion: ROI_SELF_DECL_VERSION,
                localizedTextHash: computeLocalizedDeclarationHash(nextLang, ROI_SELF_DECL_VERSION),
                acknowledged: false
              }
            }
          });
        }
      }
      const nextLangNow = getEffectiveRoiLang();
      const metaUi = (ROI_SELF_DECL_UI_TEXT[nextLangNow] || ROI_SELF_DECL_UI_TEXT.en).additionalMeta;
      const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      setText('stage4GoaMetadataTitle', metaUi.title);
      setText('stage4GoaMetadataHelp', metaUi.help);
      setText('stage4PobLabel', metaUi.pob);
      setText('stage4MotherLabel', metaUi.motherName);
      setText('stage4OccupationLabel', metaUi.occupation);
      setText('stage4MaritalLabel', metaUi.maritalStatus);
      setText('stage4AgeLabel', metaUi.ageLabel);
      setText('stage4AgeHelp', metaUi.ageHelp);
      const ms = document.getElementById('stage4MaritalStatus');
      if (ms && ms.options && ms.options.length >= 6) {
        ms.options[0].textContent = metaUi.maritalPlaceholder;
        ms.options[1].textContent = metaUi.maritalSingle;
        ms.options[2].textContent = metaUi.maritalMarried;
        ms.options[3].textContent = metaUi.maritalWidowed;
        ms.options[4].textContent = metaUi.maritalDivorced;
        ms.options[5].textContent = metaUi.maritalSeparated;
      }
      syncRoiSelfDeclarationUiFromState(getState());
      syncRoiStep5AcknowledgementUiFromState(getState());
    });

    window.addEventListener('smartwill_draft_rehydrated', (e) => {
      syncRoiSelfDeclarationUiFromState(e?.detail?.state || getState());
      syncRoiStep5AcknowledgementUiFromState(e?.detail?.state || getState());
    });

    window.addEventListener('smartwill_state_change', (e) => {
      if (e?.detail?.isRemoteUpdate) {
        syncRoiSelfDeclarationUiFromState(e?.detail?.state || getState());
        syncRoiStep5AcknowledgementUiFromState(e?.detail?.state || getState());
        return;
      }
      const nextState = e?.detail?.state || getState();
      if (invalidateStaleRoiDeclarationIfNeeded(nextState)) {
        syncRoiSelfDeclarationUiFromState(getState());
        syncRoiStep5AcknowledgementUiFromState(getState());
      } else {
        const roiEl = document.getElementById(ROI_SECTION_ID);
        if (roiEl) {
          renderRoiSelfDeclarationMarkup(roiEl, nextState);
        }
        if (document.getElementById(ROI_STEP5_ACK_HOST_ID)) {
          syncRoiStep5AcknowledgementUiFromState(nextState);
        }
      }
    });
  }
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
