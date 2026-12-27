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

    // Persist UI step update (mark draft restore transitions as non-user-edit updates)
    updateWizardUiState({ currentStep: targetStep }, eventType === TRANSITION_EVENTS.RESTORE_DRAFT);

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
      case GUARD_ERROR_CODES.BENEFICIARY_EMPTY_ROW:
        message = 'Please complete the empty beneficiary card or remove it before proceeding.';
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_NAME_INVALID:
        message = 'Enter the beneficiary’s full legal name using letters, spaces, apostrophes, periods or hyphens.';
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID:
        if (meta?.reason === 'RELATIONSHIP_CODE_MISMATCH') {
          message = 'The selected beneficiary relationship does not match its relationship code.';
        } else {
          message = 'Select a valid beneficiary relationship from the available options.';
        }
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_GUARDIAN_REQUIRED:
        message = 'Enter the full name of the appointed guardian or trustee for this minor beneficiary.';
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_PHONE_INVALID:
        message = 'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8 or 9, or leave it blank.';
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID:
        if (meta?.idType === 'PAN Card') message = 'Enter the last 4 PAN characters as 3 digits followed by 1 letter (e.g. 567A).';
        else if (meta?.idType) message = `Enter the last 4 ${meta.idType} characters as 4 digits.`;
        else message = 'Select a government ID type and enter its valid last 4 characters, or leave both fields blank.';
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID:
        if (meta?.reason === 'REFERENCED_CHILD_NOT_FOUND') {
          message = 'The referenced child could not be found in your family details. Please verify the family structure.';
        } else if (meta?.reason === 'REFERENCED_CHILD_NOT_DECEASED') {
          message = 'Only grandchildren representing a deceased child can be selected. The referenced child is not marked deceased.';
        } else if (meta?.reason === 'DUPLICATE_FAMILY_CHILD_ID') {
          message = 'Your family details contain duplicate child records. Correct the family structure before continuing.';
        } else if (meta?.reason === 'REPRESENTATION_ID_MUST_BE_STRING') {
          message = 'Select the deceased child from the family details list. The child reference is invalid.';
        } else if (meta?.reason === 'REPRESENTATION_CODE_NOT_PERMITTED_FOR_RELATION' || meta?.reason === 'REPRESENTATION_ID_NOT_PERMITTED_FOR_RELATION') {
          message = 'Representation of a deceased child is only permitted for grandchildren.';
        } else {
          message = 'Invalid grandchild representation. A valid deceased child link and representation code are required.';
        }
        break;
      case GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE:
        message = 'This beneficiary appears to duplicate an existing entry. Check the name, relationship and identifying details.';
        break;
      case GUARD_ERROR_CODES.DUPLICATE_BENEFICIARY_ID:
        message = 'Two beneficiary records have the same ID. Please correct the duplicate beneficiary records.';
        break;
      case GUARD_ERROR_CODES.EXCEEDS_MAX_BENEFICIARIES:
        message = 'SmartWill supports a maximum of 100 beneficiary records. Please consolidate records before continuing.';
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
      case GUARD_ERROR_CODES.INVALID_ALLOCATION_PERCENTAGE:
        message = 'Each asset share must be a whole-number percentage between 1 and 100.';
        break;
      case GUARD_ERROR_CODES.INVALID_ALLOCATION_RECORD:
        message = 'An asset allocation entry is malformed. Review the allocations and try again.';
        break;
      case GUARD_ERROR_CODES.ALLOCATION_BENEFICIARY_NOT_FOUND:
        message = 'An asset allocation refers to a beneficiary who is no longer in the beneficiary list.';
        break;
      case GUARD_ERROR_CODES.DUPLICATE_ASSET_ALLOCATION:
        message = 'A beneficiary can appear only once in each asset allocation.';
        break;
      case GUARD_ERROR_CODES.DECLARATION_REQUIRED:
        message = t('toast.confirmDeclaration');
        break;
      case 'ERR_INCOMPLETE_TITLE_PARTICULARS':
        message = 'Please complete all required property title details (Survey/Khata No., Primary Title Document Type, Registration Number, Sub-Registrar Office, and Registration Date).';
        break;
      case 'ERR_WILL_EXECUTION_DATE_REQUIRED':
      case 'ERR_WILL_EXECUTION_DATE_INVALID':
      case 'ERR_WILL_EXECUTION_DATE_FUTURE':
      case 'ERR_WILL_EXECUTION_UNDERAGE':
      case 'ERR_INSUFFICIENT_WITNESSES':
      case 'ERR_WITNESSES_MALFORMED':
      case 'ERR_TESTATOR_AS_WITNESS':
      case 'ERR_DUPLICATE_WITNESS':
      case 'ERR_WITNESS_INCOMPETENT':
        message = error.message || t('toast.mandatoryFields');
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
    } else if (meta?.beneficiaryId !== undefined && typeof document !== 'undefined') {
      const card = document.getElementById(`benCard_${meta.beneficiaryId}`);
      if (card) {
        card.classList.add('input-error-highlight');
        setTimeout(() => card.classList.remove('input-error-highlight'), 3000);
        const fieldClasses = {
          name: '.ben-name',
          relation: '.ben-rel',
          guardian: '.ben-guardian',
          phone: '.ben-phone',
          idDigits: '.ben-id-digits',
          representsChildId: '.ben-representation-child',
          relationshipCode: '.ben-representation-child'
        };
        const selector = fieldClasses[meta.fieldName];
        if (selector) {
          const target = Array.from(card.querySelectorAll(selector)).find(el =>
            String(el.dataset?.id) === String(meta.beneficiaryId)
          );
          if (target && typeof target.focus === 'function') target.focus();
        }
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
