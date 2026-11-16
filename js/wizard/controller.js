import { getState } from '../state/store.js';
import { validateInheritanceDeclarations } from '../stage4/goaInheritanceDeclarations.js';
/* Wizard Controller Module for SmartWill India
 * Orchestrates user navigation actions, invokes pure FSM evaluation,
 * translates guard error codes into localized UI toasts, and updates state. */
import { getWizardState, updateWizardUiState } from './stateAdapter.js';
import { evaluateTransition, TRANSITION_EVENTS } from './fsm.js';
import { GUARD_ERROR_CODES } from './guards.js';
import { showToast } from '../ui/toast.js';
import { t } from '../i18n/index.js';
import { renderAllocations } from '../render/allocations.js';
import { renderSummary } from '../render/summary.js';
import { trackStepCompleted, trackStepViewed } from '../services/analytics.js';

export class WizardController {
  static next() {
    return this.handleTransition(TRANSITION_EVENTS.NEXT);
  }

  static prev() {
    return this.handleTransition(TRANSITION_EVENTS.PREVIOUS);
  }

  static goToStep(targetStep) {
    return this.handleTransition(TRANSITION_EVENTS.GO_TO_STEP, { step: targetStep });
  }

  static restoreDraft(step) {
    return this.handleTransition(TRANSITION_EVENTS.RESTORE_DRAFT, { step });
  }

  static reset() {
    return this.handleTransition(TRANSITION_EVENTS.RESET);
  }

  static canTransitionToStep(targetStep) {
    const wizardState = getWizardState();
    const currentStepNum = wizardState.uiState.currentStep;
    const domainState = wizardState.domainState;

    const result = evaluateTransition(TRANSITION_EVENTS.GO_TO_STEP, currentStepNum, domainState, { step: targetStep });
    if (!result.allowed) {
      return result;
    }

    if (targetStep >= 4 && currentStepNum < 4) {
      const state = getState();
      const lifecycle = state?.legalEvaluationLifecycle;
      if (lifecycle && lifecycle.status === 'pending') {
        return {
          allowed: false,
          nextStepName: result.nextStepName,
          nextStepNumber: currentStepNum,
          error: {
            code: 'LEGAL_EVALUATION_PENDING',
            message: 'Please wait for legal compliance evaluation to complete.'
          }
        };
      }

      const declVal = validateInheritanceDeclarations(state);
      if (!declVal.isValid) {
        return {
          allowed: false,
          nextStepName: result.nextStepName,
          nextStepNumber: currentStepNum,
          error: {
            code: 'DECLARATION_REQUIRED',
            message: declVal.errors?.[0]?.message || 'Required inheritance declarations are missing or incomplete.'
          }
        };
      }
    }

    return { allowed: true, nextStepName: result.nextStepName, nextStepNumber: targetStep };
  }

  static handleTransition(eventType, payload = {}) {
    const wizardState = getWizardState();
    const currentStepNum = wizardState.uiState.currentStep;
    const domainState = wizardState.domainState;

    const result = evaluateTransition(eventType, currentStepNum, domainState, payload);

    if (!result.allowed) {
      if (result.error) {
        this.handleGuardError(result.error);
      }
      return false;
    }

    const targetStep = result.nextStepNumber;

    // Stage 4 Enforcement: Cannot navigate forward into or beyond Step 4 without completing Step 3 declarations and evaluation
    if (targetStep >= 4 && currentStepNum < 4) {
      const state = getState();
      const lifecycle = state?.legalEvaluationLifecycle;
      if (lifecycle && lifecycle.status === 'pending') {
        if (typeof showToast === 'function') {
          showToast('info', 'Verification in progress ⏳', 'Please wait for legal compliance evaluation to complete.');
        }
        return false;
      }

      const declVal = validateInheritanceDeclarations(state);
      if (!declVal.isValid) {
        if (typeof showToast === 'function') {
          showToast('warning', declVal.errors?.[0]?.message || 'Required inheritance declarations are missing.');
        }
        return false;
      }
    }

    // Trigger child list rendering before view transition if entering specific steps
    if (targetStep >= 4 && typeof renderAllocations === 'function') {
      try { renderAllocations(); } catch (e) { console.error('Error rendering allocations:', e); }
    }
    if (targetStep >= 5 && typeof renderSummary === 'function') {
      try { renderSummary(); } catch (e) { console.error('Error rendering summary:', e); }
    }

    // Persist UI step update
    updateWizardUiState({ currentStep: targetStep });

    // Funnel Analytics Tracking: record step completion on forward progression and step view
    try {
      if (targetStep > currentStepNum) {
        const meta = {};
        if (currentStepNum === 2 && domainState && Array.isArray(domainState.assets)) {
          meta.asset_count = domainState.assets.length;
        } else if (currentStepNum === 3 && domainState && Array.isArray(domainState.beneficiaries)) {
          meta.beneficiary_count = domainState.beneficiaries.length;
        }
        trackStepCompleted(currentStepNum, meta);
      }
      trackStepViewed(targetStep);
    } catch (analyticsErr) {
      // Non-blocking
    }

    // Smooth scroll to top of wizard on transition
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    return true;
  }

  static handleGuardError(error) {
    const { code, field, meta } = error;

    let message = t('toast.mandatoryFields');

    switch (code) {
      case GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING:
        message = t('toast.mandatoryFields');
        break;
      case GUARD_ERROR_CODES.INVALID_PHONE:
        message = t('toast.invalidPhone');
        break;
      case GUARD_ERROR_CODES.INVALID_EMAIL:
        message = t('toast.invalidEmail');
        break;
      case GUARD_ERROR_CODES.EMAIL_NOT_VERIFIED:
        message = 'Please verify your email address before proceeding.';
        break;
      case GUARD_ERROR_CODES.EMAIL_ACCOUNT_MISMATCH:
        message = 'The entered email must match your verified account email.';
        break;
      case GUARD_ERROR_CODES.EMAIL_TYPO_WARNING:
        message = `${t('toast.emailTypo')} ${meta ? meta.suggestion : ''}`;
        break;
      case GUARD_ERROR_CODES.INVALID_PINCODE:
        message = t('toast.pincodeInvalid') || 'Please enter a valid 6-digit Indian PIN code (e.g. 500038).';
        break;
      case GUARD_ERROR_CODES.PINCODE_NOT_FOUND:
        message = t('toast.pincodeNotFound') || 'The entered PIN code does not exist in India. Please enter a valid PIN code.';
        break;
      case GUARD_ERROR_CODES.INVALID_GOVT_ID_FORMAT:
        if (meta && meta.idType === 'Aadhaar Card') message = t('toast.aadhaarFormat');
        else if (meta && meta.idType === 'PAN Card') message = t('toast.panFormat');
        else if (meta && meta.idType === 'Passport') message = t('toast.passportFormat');
        else if (meta && meta.idType === 'Voter ID') message = t('toast.voterFormat');
        else message = t('toast.govtIdFormat');
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_REQUIRED:
        message = t('toast.beneficiaryRequired') || 'Please add at least one beneficiary before proceeding.';
        break;
      case GUARD_ERROR_CODES.ASSET_REQUIRED:
        message = t('toast.assetRequired') || 'Please add at least one asset before proceeding.';
        break;
      case GUARD_ERROR_CODES.ASSET_EMPTY_ROW:
        message = 'Please fill in details for the declared asset or remove the empty asset card.';
        break;
      case GUARD_ERROR_CODES.INVALID_ASSET_LAST4:
        message = 'Bank account last 4 digits must be exactly 4 numbers (e.g. 4589).';
        break;
      case GUARD_ERROR_CODES.INVALID_ASSET_VALUE:
        message = 'Asset estimated value must be a valid non-negative number.';
        break;
      case GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS:
        message = 'Please provide property location details (locality, city or house/plot number).';
        break;
      case GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER:
        if (meta?.category === 'Bank Account / FD') {
          message = 'Please enter the bank name (e.g. SBI, HDFC).';
        } else if (meta?.category === 'Mutual Funds / Stocks') {
          message = 'Please enter broker/platform name or Demat client ID/folio.';
        } else if (meta?.category === 'Vehicle') {
          message = 'Please enter vehicle make/model or registration number.';
        } else {
          message = 'Please fill in identifying details for the asset.';
        }
        break;
      case GUARD_ERROR_CODES.ALLOCATION_INCOMPLETE:
        message = `${t('toast.allocationError')} "${meta ? meta.assetType : 'Asset'}": ${meta ? meta.totalPercentage : 0}%. ${t('toast.allocationMustBe100')}`;
        break;
      case GUARD_ERROR_CODES.DECLARATION_REQUIRED:
        message = t('toast.confirmDeclaration');
        break;
    }

    showToast('warning', message, '');

    // Focus / highlight offending field if specified
    if (meta && meta.assetId && typeof document !== 'undefined') {
      const card = document.getElementById(`assetFields_${meta.assetId}`) || document.getElementById(`badgeName_${meta.assetId}`)?.closest('.dynamic-row');
      if (card) {
        card.classList.add('input-error-highlight');
        setTimeout(() => card.classList.remove('input-error-highlight'), 3000);
        let targetEl = null;
        if (field) {
          targetEl = card.querySelector(`[data-field="${field}"]`) || card.querySelector(`.${field}`);
        }
        if (!targetEl) {
          targetEl = card.querySelector('input:not([type="hidden"]), select');
        }
        if (targetEl && typeof targetEl.focus === 'function') targetEl.focus();
      }
    } else if (field && typeof document !== 'undefined') {
      const el = document.getElementById(field);
      if (el) {
        el.focus();
        el.classList.add('input-error-highlight');
        setTimeout(() => el.classList.remove('input-error-highlight'), 3000);
      }
      if (field === 'dob') {
        ['dob_day', 'dob_month', 'dob_year'].forEach(id => {
          const dEl = document.getElementById(id);
          if (dEl && !dEl.value) {
            dEl.classList.add('input-error-highlight');
            setTimeout(() => dEl.classList.remove('input-error-highlight'), 3000);
          }
        });
        const firstEmpty = ['dob_day', 'dob_month', 'dob_year'].map(id => document.getElementById(id)).find(e => e && !e.value);
        if (firstEmpty) firstEmpty.focus();
      }
    }
  }
}

if (typeof window !== 'undefined') { window.WizardController = WizardController; }
