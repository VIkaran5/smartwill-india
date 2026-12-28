/* UI Event Listeners & Input Bindings Module */
import { getState, updateState, resetState, recordConsent, isConsentGiven, runWithoutMarkingLocalEdit } from '../state/store.js';
import { renderAssets, addNewAsset } from '../render/assets.js';
import { renderBeneficiaries } from '../render/beneficiaries.js';
import { renderAllocations } from '../render/allocations.js';
import { renderSummary, updateTestamentaryTrusteeSection } from '../render/summary.js';
import { updateStepper, goToStep } from '../wizard/stepper.js';
import { validateCurrentStep } from '../wizard/validation.js';
import { WizardController } from '../wizard/controller.js';
import { cleanAddressField } from '../utils/formatters.js';
import { isValidEmailFormat, getEmailTypoWarning, validateGovtId, isValidIndianPincode } from '../utils/validators.js';
import { escapeHTML } from '../utils/sanitizer.js';
import { initPaymentService } from '../services/payment.js';
import { initI18n, currentLang } from '../i18n/index.js';
import { renderLanguageSelector } from '../ui/langSelector.js';
import { initAuthService, getAuthVerificationSnapshot, reloadAuthUser } from '../services/auth.js';
import { showToast } from '../ui/toast.js';
import { initDraftPreview, updateDraftContainer } from '../render/draftPreview.js';
import { initCountryPicker, setSelectedCountry, getSelectedCountry } from '../ui/countryPicker.js';
import { cleanLocalPhone, validatePhone } from '../utils/countries.js';
import { validateGoaPersonalMetadata, initGoaPersonalMetadata, syncRoiSelfDeclarationUiFromState, syncRoiStep5AcknowledgementUiFromState } from '../stage4/goaPersonalMetadata.js';
import { validateInheritanceDeclarations } from '../stage4/goaInheritanceDeclarations.js';
import { evaluateWillLegalCompliance, markEvaluationStale } from '../services/legalCompliance.js';
import { validateWitnesses, findBeneficiaryWitnessWarnings, detectPresidencyCitySignal } from '../legal/v1Support.js';

function updateEarlyV1Notices(state = getState()) {
  const relEl = document.getElementById('religion');
  const muslimNote = document.getElementById('muslimLawNote');
  if (muslimNote) {
    const relVal = relEl ? relEl.value : (state?.personal?.religion || '');
    muslimNote.classList.toggle('hidden', relVal !== 'Muslim');
  }

  const smaEl = document.getElementById('isSpecialMarriageAct');
  const smaNotice = document.getElementById('smaUnsupportedNotice');
  if (smaNotice) {
    const p = state?.personal || {};
    const isSma = smaEl
      ? smaEl.value === 'YES'
      : (p.isSpecialMarriageAct === true || p.civilMarriage === true);
    smaNotice.classList.toggle('hidden', !isSma);
  }

  const cityEl = document.getElementById('addressCity');
  const cityNotice = document.getElementById('presidencyCityNotice');
  if (cityNotice) {
    const cityVal = cityEl ? cityEl.value : (state?.personal?.addressCity || '');
    cityNotice.classList.toggle('hidden', !detectPresidencyCitySignal(cityVal).detected);
  }

  const execPlaceEl = document.getElementById('willExecutionPlace');
  const execNotice = document.getElementById('willExecutionPresidencyNotice');
  if (execNotice) {
    const execVal = execPlaceEl ? execPlaceEl.value : (state?.personal?.willExecutionPlace || '');
    execNotice.classList.toggle('hidden', !detectPresidencyCitySignal(execVal).detected);
  }
}

function updateWitnessValidationNotice(state = getState(), { forceShowError = false } = {}) {
  const warnEl = document.getElementById('witnessBeneficiaryWarnMsg');
  const errEl = document.getElementById('witnessValidationMsg');
  const witnesses = Array.isArray(state?.witnesses) ? state.witnesses : [];
  if (warnEl) {
    const activeLang = typeof currentLang === 'function' ? currentLang() : (currentLang || 'en');
    const benWarnings = findBeneficiaryWitnessWarnings(witnesses, state?.beneficiaries, activeLang);
    if (benWarnings.length > 0) {
      warnEl.textContent = benWarnings.join(' ');
      warnEl.classList.remove('hidden');
    } else {
      warnEl.textContent = '';
      warnEl.classList.add('hidden');
    }
  }
  if (errEl) {
    const hasAnyInput = witnesses.some((w) => w && typeof w.name === 'string' && w.name.trim());
    if (!forceShowError && !hasAnyInput) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
      return;
    }
    const res = validateWitnesses(witnesses, state?.personal?.fullName || '');
    if (res.ok) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    } else {
      errEl.textContent = res.message || '';
      errEl.classList.remove('hidden');
    }
  }
}

export function bindEvents() {
  initI18n();
  renderLanguageSelector();

  window.addEventListener('smartwill_step_rendered', (e) => {
    if (e?.detail?.step === 4) {
      const allocContainer = document.getElementById('allocationContainer');
      const resCard = document.getElementById('residuaryAllocationCard');
      if (allocContainer && !allocContainer.hasChildNodes() && (!resCard || !resCard.hasChildNodes())) {
        renderAllocations();
      }
    }
    if (e?.detail?.step === 5) {
      updateTestamentaryTrusteeSection(getState());
      syncRoiStep5AcknowledgementUiFromState(getState());
      updateWitnessValidationNotice(getState());
      updateEarlyV1Notices(getState());
    }
  });

  window.addEventListener('smartwill_draft_rehydrated', (e) => {
    const restored = (e && e.detail && e.detail.state) ? e.detail.state : getState();
    runWithoutMarkingLocalEdit(() => {
      populatePersonalFields(restored);
      try { initGoaPersonalMetadata(); } catch (_) {}
      renderAssets();
      renderBeneficiaries();
      if (document.getElementById('allocationContainer')) {
        renderAllocations();
      }
      if (document.getElementById('willSummaryPreview') || document.getElementById('reviewSection') || document.getElementById('summaryAssetsList')) {
        renderSummary();
      }
      updateTestamentaryTrusteeSection(restored);
      updateStepper();
    });
  });

  initAuthService().catch(() => {});
  initPaymentService();
  initDraftPreview();
  initCountryPicker();

  // Re-render dynamic modules immediately whenever the user switches language
  window.addEventListener('languageChanged', (e) => {
    const newLang = e.detail?.lang || 'en';
    updateState({ lang: newLang });
    renderAssets();
    renderBeneficiaries();
    if (document.getElementById('allocationContainer')) {
      renderAllocations();
    }
    if (document.getElementById('willSummaryPreview') || document.getElementById('reviewSection') || document.getElementById('summaryAssetsList')) {
      renderSummary();
    }
    const draftModal = document.getElementById('draftPreviewModal');
    if (draftModal && !draftModal.classList.contains('hidden')) {
      updateDraftContainer();
    }
  });

  const nextBtn = document.getElementById('nextBtn');
  const prevBtn = document.getElementById('prevBtn');
  const addAssetBtn = document.getElementById('addAssetBtn');
  const addBeneficiaryBtn = document.getElementById('addBeneficiaryBtn');
  const resetDataBtn = document.getElementById('resetDataBtn');

  // Step 1 Input listeners
  const personalInputs = ['fullName', 'fatherName', 'dob', 'gender', 'religion', 'govtIdType', 'govtIdDigits', 'phone', 'email', 'addressLine1', 'addressCity', 'addressState', 'addressPincode'];
  personalInputs.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => {
        markEvaluationStale();
        saveCurrentStepInputs();
      });
      el.addEventListener('change', () => {
        markEvaluationStale();
        saveCurrentStepInputs();
      });
    }
  });

  const religionEl = document.getElementById('religion');
  if (religionEl) {
    religionEl.addEventListener('change', () => updateEarlyV1Notices());
  }

  const smaEl = document.getElementById('isSpecialMarriageAct');
  if (smaEl) {
    smaEl.addEventListener('change', () => {
      markEvaluationStale();
      const val = smaEl.value;
      const personalPatch = val === 'YES'
        ? { isSpecialMarriageAct: true, civilMarriage: true }
        : (val === 'NO'
            ? { isSpecialMarriageAct: false, civilMarriage: false }
            : { isSpecialMarriageAct: undefined, civilMarriage: undefined });
      updateState({ personal: personalPatch });
      updateEarlyV1Notices();
    });
  }

  const addressCityEl = document.getElementById('addressCity');
  if (addressCityEl) {
    addressCityEl.addEventListener('input', () => updateEarlyV1Notices());
    addressCityEl.addEventListener('change', () => updateEarlyV1Notices());
  }
  updateEarlyV1Notices();

  const countryCodeEl = document.getElementById('countryCode');
  if (countryCodeEl) {
    countryCodeEl.addEventListener('change', () => {
      saveCurrentStepInputs();
    });
  }

  // Blur address cleaning
  ['addressLine1', 'addressCity', 'addressState'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('blur', () => {
        if (el.value) {
          el.value = cleanAddressField(el.value);
          saveCurrentStepInputs();
        }
      });
    }
  });

  const execInputIds = [
    'executorName', 'executorRelation', 'executorFatherName', 'executorAddress', 'executorAge',
    'alternateExecutorName', 'alternateExecutorRelation', 'altExecutorFatherName', 'altExecutorAddress', 'altExecutorAge'
  ];
  execInputIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => {
        markEvaluationStale();
        saveCurrentStepInputs();
        renderSummary();
      });
      el.addEventListener('change', () => {
        markEvaluationStale();
        saveCurrentStepInputs();
        renderSummary();
      });
    }
  });

  ['trusteePrimaryName', 'trusteeAlternateName'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => {
        markEvaluationStale();
        saveCurrentStepInputs();
        updateTestamentaryTrusteeSection(getState());
        renderSummary();
      });
      el.addEventListener('change', () => {
        markEvaluationStale();
        saveCurrentStepInputs();
        updateTestamentaryTrusteeSection(getState());
        renderSummary();
      });
    }
  });

  ['willExecutionDate', 'willExecutionPlace'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      const handler = () => {
        markEvaluationStale();
        const val = el.value.trim();
        updateState({ personal: { [id]: val } });
        updateEarlyV1Notices();
        renderSummary();
      };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    }
  });

  ['witness1Name', 'witness1Address', 'witness2Name', 'witness2Address'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      const handler = () => {
        markEvaluationStale();
        const cur = getState();
        const prev = Array.isArray(cur.witnesses) ? cur.witnesses : [];
        const w1 = {
          ...(prev[0] && typeof prev[0] === 'object' ? prev[0] : {}),
          name: document.getElementById('witness1Name')?.value?.trim() || '',
          address: document.getElementById('witness1Address')?.value?.trim() || ''
        };
        const w2 = {
          ...(prev[1] && typeof prev[1] === 'object' ? prev[1] : {}),
          name: document.getElementById('witness2Name')?.value?.trim() || '',
          address: document.getElementById('witness2Address')?.value?.trim() || ''
        };
        const witnesses = [w1, w2];
        updateState({ witnesses });
        updateWitnessValidationNotice(getState());
        renderSummary();
      };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    }
  });

  const confirmCheckbox = document.getElementById('confirmCheckbox');
  if (confirmCheckbox) {
    confirmCheckbox.addEventListener('change', () => {
      saveCurrentStepInputs();
    });
  }

  setupPincodeAutoLookup();
  setupGovtIdValidation();
  setupMobileAndEmailValidation();
  setupDobPicker();

  if (addAssetBtn) {
    addAssetBtn.addEventListener('click', () => {
      addNewAsset();
    });
  }

  if (addBeneficiaryBtn) {
    addBeneficiaryBtn.addEventListener('click', () => {
      const state = getState();
      const currentBeneficiaries = Array.isArray(state.beneficiaries) ? state.beneficiaries : [];
      if (currentBeneficiaries.length >= 100) {
        showToast('warning', 'Maximum Beneficiaries Reached', 'SmartWill supports a maximum of 100 beneficiary records.');
        return;
      }
      const numericIds = currentBeneficiaries
        .map(beneficiary => beneficiary.id)
        .filter(id => typeof id === 'number' && Number.isSafeInteger(id));
      const usedIds = new Set(currentBeneficiaries.map(beneficiary => String(beneficiary?.id ?? '').trim()));
      let newId = (numericIds.length ? Math.max(...numericIds) : 0) + 1;
      while (usedIds.has(String(newId))) newId += 1;
      const beneficiaries = [...currentBeneficiaries, { id: newId, name: '', relation: 'Spouse', phone: '', idType: '', idDigits: '' }];
      updateState({ beneficiaries });
      renderBeneficiaries();
    });
  }

  if (resetDataBtn) {
    resetDataBtn.addEventListener('click', () => {
      if (confirm('Are you sure you want to clear all entered details and start fresh?')) {
        const state = resetState();
        if (typeof resetPaymentState === 'function') resetPaymentState();
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem('sw_auth_redirect_snapshot');
          sessionStorage.removeItem('sw_session_paid_order');
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem('sw_auth_redirect_snapshot');
          localStorage.removeItem('sw_last_paid_order_id');
          localStorage.removeItem('sw_is_paid');
        }
        populatePersonalFields(state);
        renderAssets();
        renderBeneficiaries();
        updateStepper();
      }
    });
  }

  // DPDP Act 2023: Consent Checkbox Binding
  const dpdpBox = document.getElementById('dpdpConsentCheckbox');
  if (dpdpBox) {
    dpdpBox.checked = isConsentGiven();
    dpdpBox.addEventListener('change', () => {
      if (dpdpBox.checked) {
        recordConsent();
        saveCurrentStepInputs();
      } else {
        localStorage.removeItem('sw_dpdp_consent');
        localStorage.removeItem('smartwill_draft');
      }
    });
  }

  // DPDP Act 2023: Data Rights (Section 11 & 12)
  const btnDownloadData = document.getElementById('btnDownloadMyData');
  if (btnDownloadData) {
    btnDownloadData.addEventListener('click', () => {
      const data = getState();
      const exportPayload = {
        meta: {
          exporter: 'SmartWill India',
          compliance: 'DPDP Act 2023 (Section 11 - Right to Access)',
          exportedAt: new Date().toISOString()
        },
        userData: data
      };
      const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `smartwill-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('success', 'Data Exported! 📥', 'Your complete data has been downloaded as a JSON file.');
    });
  }

  const btnDeleteAccount = document.getElementById('btnDeleteMyAccount');
  if (btnDeleteAccount) {
    btnDeleteAccount.addEventListener('click', async () => {
      const firstConfirm = confirm('Are you sure you want to permanently delete your account and all stored Will data? This action cannot be undone.');
      if (!firstConfirm) return;
      const secondConfirm = confirm('FINAL CONFIRMATION: Your encrypted local draft and any cloud data will be permanently wiped.');
      if (!secondConfirm) return;

      try {
        localStorage.removeItem('smartwill_draft');
        localStorage.removeItem('sw_dpdp_consent');
        localStorage.removeItem('sw_pending_order_id');
        resetState();

        if (window.firebase && window.firebase.auth) {
          const user = window.firebase.auth().currentUser;
          if (user) {
            if (window.firebaseDb) {
              try {
                await window.firebaseDb.collection('users').doc(user.uid).delete();
              } catch (_) {}
            }
            try {
              await user.delete();
            } catch (_) {}
          }
        }

        showToast('success', 'Account & Data Deleted', 'All your stored information has been permanently removed.');
        setTimeout(() => { window.location.href = '/'; }, 1200);
      } catch (err) {
        console.error('Account deletion error', err);
        showToast('error', 'Deletion Notice', 'Local data cleared. For cloud profile deletion, email support@smartwillindia.in');
      }
    });
  }

  if (nextBtn) {
    nextBtn.addEventListener('click', async () => {
      const current = getState().currentStep;
      if (current === 1) {
        // Explicitly reload auth user to ensure latest verification state from Firebase is read
        await reloadAuthUser().catch(() => {});

        const box = document.getElementById('dpdpConsentCheckbox');
        if (box && !box.checked) {
          showToast('error', 'Consent Required 🛡️', 'Please tick the DPDP Act 2023 Consent checkbox at the top to proceed.');
          box.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }

        const isNri = (typeof window !== 'undefined' && (sessionStorage.getItem('sw_nri_plan') === 'true' || document.getElementById('nriPlanCheckbox')?.checked));
        const pinInput = document.getElementById('addressPincode');
        if (pinInput) {
          if (isNri) {
            const pinVal = pinInput.value.trim();
            if (!pinVal) {
              showToast('warning', t('toast.mandatoryFields'));
              pinInput.focus();
              pinInput.classList.add('input-error-highlight');
              setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
              return;
            }
            if (!/^(?=.*\d)[a-zA-Z0-9\s-]{3,10}$/.test(pinVal)) {
              showToast('warning', 'Please enter a valid postal / ZIP code with digits (e.g. 90210, M5V 2T6, SW1A 1AA).');
              pinInput.focus();
              pinInput.classList.add('input-error-highlight');
              setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
              return;
            }
          } else {
            const pinVal = pinInput.value.trim().replace(/\D/g, '');
            if (!pinVal) {
              showToast('warning', t('toast.mandatoryFields'));
              pinInput.focus();
              pinInput.classList.add('input-error-highlight');
              setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
              return;
            }
            if (pinVal.startsWith('0')) {
              showToast('warning', t('toast.pincodeZero'));
              pinInput.focus();
              pinInput.classList.add('input-error-highlight');
              setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
              return;
            }
            if (pinVal.length !== 6) {
              showToast('warning', t('toast.pincodeIncomplete'));
              pinInput.focus();
              pinInput.classList.add('input-error-highlight');
              setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
              return;
            }
            if (pinInput.dataset.status === 'invalid') {
              showToast('error', 'Invalid PIN Code', t('toast.pincodeNotFound'));
              pinInput.focus();
              pinInput.classList.add('input-error-highlight');
              setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
              return;
            }
            if (!pinInput.dataset.status || pinInput.dataset.status === 'incomplete') {
              const verifiedOk = await verifyPincode(false);
              if (!verifiedOk && pinInput.dataset.status === 'invalid') {
                showToast('error', 'Invalid PIN Code', t('toast.pincodeNotFound'));
                pinInput.focus();
                pinInput.classList.add('input-error-highlight');
                setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
                return;
              }
            }
          }
        }

        const phoneInput = document.getElementById('phone');
        if (phoneInput) {
          const country = getSelectedCountry();
          const rawPhone = phoneInput.value.trim();
          const cleanDigits = cleanLocalPhone(rawPhone, country);
          const validation = validatePhone(cleanDigits, country);
          if (!validation.isValid) {
            showToast('warning', validation.message || 'Please enter a valid mobile number.');
            phoneInput.focus();
            phoneInput.classList.add('input-error-highlight');
            setTimeout(() => phoneInput.classList.remove('input-error-highlight'), 3000);
            return;
          }
        }
      }
      saveCurrentStepInputs();

      if (current === 1) {
        const personalVal = validateGoaPersonalMetadata(getState());
        if (!personalVal.isValid) {
          showToast('warning', personalVal.errors[0].message);
          const el = document.getElementById(personalVal.errors[0].elementId);
          if (el) {
            el.focus();
            el.classList.add('input-error-highlight');
            setTimeout(() => el.classList.remove('input-error-highlight'), 3000);
          }
          return;
        }

        // Production Wizard-to-Backend Integration:
        // Initiate legal compliance evaluation upon completing Step 1 personal particulars
        // so that Step 3 declarations consume authoritative server context without blocking UI navigation.
        evaluateWillLegalCompliance({ willData: getState() }).catch(() => {});
      }

      if (current === 3) {
        const lifecycle = getState().legalEvaluationLifecycle;
        if (lifecycle && lifecycle.status === 'pending') {
          showToast('info', 'Verification in progress ⏳', 'Please wait a moment while legal compliance is being verified...');
          const el = document.getElementById('stage4GoaInheritanceDeclarations');
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          return;
        }

        const declVal = validateInheritanceDeclarations(getState());
        if (!declVal.isValid) {
          showToast('warning', declVal.errors[0].message);
          const declSection = document.getElementById('stage4GoaInheritanceDeclarations');
          const detailsEl = declSection ? declSection.querySelector('details') : null;
          if (detailsEl) detailsEl.open = true;
          const el = document.getElementById(declVal.errors[0].elementId);
          if (el) {
            el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            el.focus();
            el.classList.add('input-error-highlight');
            setTimeout(() => el.classList.remove('input-error-highlight'), 3000);
          }
          return;
        }
      }

      WizardController.next();
      updateEmailTargetDisplay();
    });
  }

  if (prevBtn) {
    prevBtn.addEventListener('click', () => {
      saveCurrentStepInputs();
      WizardController.prev();
    });
  }

  // Stepper Header Direct Click Navigation
  document.querySelectorAll('.step-item').forEach(el => {
    el.addEventListener('click', () => {
      const stepNum = Number(el.dataset.step);
      const current = getState().currentStep;
      if (stepNum > current && stepNum >= 4) {
        const lifecycle = getState().legalEvaluationLifecycle;
        if (lifecycle && lifecycle.status === 'pending') {
          showToast('info', 'Verification in progress ⏳', 'Please wait for legal compliance evaluation to complete.');
          return;
        }
        const declVal = validateInheritanceDeclarations(getState());
        if (!declVal.isValid) {
          showToast('warning', declVal.errors[0].message);
          return;
        }
      }
      saveCurrentStepInputs();
      WizardController.goToStep(stepNum);
    });
  });
}

export function saveCurrentStepInputs() {
  const state = getState();
  if (state.currentStep === 1) {
    const countryCode = document.getElementById('countryCode')?.value || '+91';
    const localPhone = document.getElementById('phone')?.value?.trim() || '';
    const fullPhone = localPhone ? `${countryCode} ${localPhone}` : '';
    const smaVal = document.getElementById('isSpecialMarriageAct')?.value || '';
    const smaPatch = smaVal === 'YES'
      ? { isSpecialMarriageAct: true, civilMarriage: true }
      : (smaVal === 'NO' ? { isSpecialMarriageAct: false, civilMarriage: false } : {});

    updateState({
      personal: {
        fullName: document.getElementById('fullName')?.value?.trim() || '',
        fatherName: document.getElementById('fatherName')?.value?.trim() || '',
        dob: document.getElementById('dob')?.value || '',
        gender: document.getElementById('gender')?.value || 'Male',
        religion: document.getElementById('religion')?.value || 'Hindu',
        govtIdType: document.getElementById('govtIdType')?.value || 'PAN Card',
        govtIdDigits: document.getElementById('govtIdDigits')?.value?.trim() || '',
        countryCode: countryCode,
        localPhone: localPhone,
        phone: fullPhone,
        email: document.getElementById('email')?.value?.trim() || '',
        addressLine1: document.getElementById('addressLine1')?.value?.trim() || '',
        addressCity: document.getElementById('addressCity')?.value?.trim() || '',
        addressState: document.getElementById('addressState')?.value?.trim() || '',
        addressPincode: document.getElementById('addressPincode')?.value?.trim() || '',
        pincode: document.getElementById('addressPincode')?.value?.trim() || '',
        pob: document.getElementById('stage4PlaceOfBirth')?.value?.trim() || state.personal?.pob || '',
        motherName: document.getElementById('stage4MotherName')?.value?.trim() || state.personal?.motherName || '',
        occupation: document.getElementById('stage4Occupation')?.value?.trim() || state.personal?.occupation || '',
        maritalStatus: document.getElementById('stage4MaritalStatus')?.value || state.personal?.maritalStatus || '',
        age: state.personal?.age ?? '',
        pincodeStatus: document.getElementById('addressPincode')?.dataset?.status || '',
        ...smaPatch
      }
    });
  }

  const confirmEl = document.getElementById('confirmCheckbox');
  const trusteePrimaryEl = document.getElementById('trusteePrimaryName');
  const trusteeAlternateEl = document.getElementById('trusteeAlternateName');
  // Only harvest Step 5 inputs while actually on Step 5; otherwise SPA hidden inputs
  // (e.g. during post-auth / reload calls to saveCurrentStepInputs) overwrite populated
  // state.executor, state.trustees, and state.declarationAccepted with empty values.
  if (state.currentStep === 5) {
    const updateObj = {
      executor: {
        name: document.getElementById('executorName')?.value?.trim() || '',
        relation: document.getElementById('executorRelation')?.value?.trim() || '',
        fatherName: document.getElementById('executorFatherName')?.value?.trim() || '',
        address: document.getElementById('executorAddress')?.value?.trim() || '',
        age: document.getElementById('executorAge')?.value?.trim() || '',
        alternateName: document.getElementById('alternateExecutorName')?.value?.trim() || '',
        alternateRelation: document.getElementById('alternateExecutorRelation')?.value?.trim() || '',
        altFatherName: document.getElementById('altExecutorFatherName')?.value?.trim() || '',
        altAddress: document.getElementById('altExecutorAddress')?.value?.trim() || '',
        altAge: document.getElementById('altExecutorAge')?.value?.trim() || ''
      }
    };
    if (trusteePrimaryEl || trusteeAlternateEl) {
      updateObj.trustees = {
        primaryName: trusteePrimaryEl?.value?.trim() || '',
        alternateName: trusteeAlternateEl?.value?.trim() || ''
      };
    }
    if (confirmEl) {
      updateObj.declarationAccepted = Boolean(confirmEl.checked);
    }
    if (state.currentStep === 5) {
      const w1El = document.getElementById('witness1Name');
      const w1AddrEl = document.getElementById('witness1Address');
      const w2El = document.getElementById('witness2Name');
      const w2AddrEl = document.getElementById('witness2Address');
      if (w1El || w2El) {
        const prev = Array.isArray(state.witnesses) ? state.witnesses : [];
        updateObj.witnesses = [
          {
            ...(prev[0] && typeof prev[0] === 'object' ? prev[0] : {}),
            name: w1El?.value?.trim() || '',
            address: w1AddrEl?.value?.trim() || ''
          },
          {
            ...(prev[1] && typeof prev[1] === 'object' ? prev[1] : {}),
            name: w2El?.value?.trim() || '',
            address: w2AddrEl?.value?.trim() || ''
          }
        ];
      }
    }
    updateState(updateObj);
  }
}

export function populatePersonalFields(state) {
  const p = state.personal || {};

  // Restore Country Code and Mobile Number
  if (p.countryCode) {
    setSelectedCountry(p.countryCode, false);
  } else if (p.phone && p.phone.startsWith('+')) {
    const parts = p.phone.split(' ');
    if (parts.length > 0) {
      setSelectedCountry(parts[0], false);
    }
  }

  const personalFields = [
    'fullName', 'fatherName', 'dob', 'gender', 'religion', 'govtIdType', 'govtIdDigits',
    'email', 'addressLine1', 'addressCity', 'addressState', 'addressPincode'
  ];
  personalFields.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = p[id] || '';
  });

  const stage4PobEl = document.getElementById('stage4PlaceOfBirth');
  if (stage4PobEl) stage4PobEl.value = p.pob || p.placeOfBirth || '';
  const stage4MotherEl = document.getElementById('stage4MotherName');
  if (stage4MotherEl) stage4MotherEl.value = p.motherName || '';
  const stage4OccEl = document.getElementById('stage4Occupation');
  if (stage4OccEl) stage4OccEl.value = p.occupation || '';
  const stage4MaritalEl = document.getElementById('stage4MaritalStatus');
  if (stage4MaritalEl) stage4MaritalEl.value = p.maritalStatus || state.familyStructure?.maritalStatus || '';
  const stage4AgeEl = document.getElementById('stage4Age');
  if (stage4AgeEl && p.age !== undefined && p.age !== '') stage4AgeEl.value = p.age;

  const phoneEl = document.getElementById('phone');
  if (phoneEl) {
    phoneEl.value = p.localPhone || (p.phone ? p.phone.replace(/^\+\d+\s*/, '') : '');
  }

  // Sync Date of Birth dropdowns & Govt ID inputmode from populated state without
  // flagging synthetic initialization dispatches as interactive user edits.
  runWithoutMarkingLocalEdit(() => {
    const dobEl = document.getElementById('dob');
    if (dobEl) {
      if (p.dob) dobEl.value = p.dob;
      setupDobPicker();
      if (dobEl.value) {
        dobEl.dispatchEvent(new Event('change'));
      }
    }
    const typeSelect = document.getElementById('govtIdType');
    if (typeSelect) {
      typeSelect.dispatchEvent(new Event('change'));
    }
  });

  // Restore Pincode Verification State if already present
  const pinInput = document.getElementById('addressPincode');
  const btnVerify = document.getElementById('btnVerifyPincode');
  const badge = document.getElementById('pincodeStatusBadge');
  if (pinInput && p.addressPincode && /^[1-9]\d{5}$/.test(p.addressPincode)) {
    pinInput.dataset.status = p.pincodeStatus || 'unverified_offline';
    if (pinInput.dataset.status === 'verified') {
      if (btnVerify) {
        btnVerify.classList.add('is-verified');
        btnVerify.textContent = t('form.verifiedBtn') || '✓ Verified';
      }
      if (badge && p.addressCity && p.addressState) {
        badge.classList.remove('hidden');
        badge.style.color = '#10b981';
        badge.innerHTML = `✓ PIN ${escapeHTML(p.addressPincode)} Verified: <strong>${escapeHTML(p.addressCity)}, ${escapeHTML(p.addressState)}</strong>`;
      }
    } else if (pinInput.dataset.status === 'unverified_offline' || pinInput.dataset.status === 'unverified_fallback') {
      if (btnVerify) {
        btnVerify.classList.remove('is-verified');
        btnVerify.textContent = t('form.verifyBtn') || 'Verify';
      }
      if (badge) {
        badge.classList.remove('hidden');
        badge.style.color = '#f59e0b';
        badge.textContent = '⚠️ Unable to verify online — please check manually';
      }
    }
  }

  syncRoiSelfDeclarationUiFromState(state);
  syncRoiStep5AcknowledgementUiFromState(state);

  const willExecDateEl = document.getElementById('willExecutionDate');
  if (willExecDateEl) willExecDateEl.value = typeof p.willExecutionDate === 'string' ? p.willExecutionDate : '';
  const willExecPlaceEl = document.getElementById('willExecutionPlace');
  if (willExecPlaceEl) willExecPlaceEl.value = typeof p.willExecutionPlace === 'string' ? p.willExecutionPlace : '';

  const smaSelectEl = document.getElementById('isSpecialMarriageAct');
  if (smaSelectEl) {
    smaSelectEl.value = (p.isSpecialMarriageAct === true || p.civilMarriage === true)
      ? 'YES'
      : (p.isSpecialMarriageAct === false ? 'NO' : '');
  }

  const ws = Array.isArray(state.witnesses) ? state.witnesses : [];
  const w1NameEl = document.getElementById('witness1Name');
  const w1AddrEl = document.getElementById('witness1Address');
  const w2NameEl = document.getElementById('witness2Name');
  const w2AddrEl = document.getElementById('witness2Address');
  if (w1NameEl) w1NameEl.value = typeof ws[0]?.name === 'string' ? ws[0].name : '';
  if (w1AddrEl) w1AddrEl.value = typeof ws[0]?.address === 'string' ? ws[0].address : '';
  if (w2NameEl) w2NameEl.value = typeof ws[1]?.name === 'string' ? ws[1].name : '';
  if (w2AddrEl) w2AddrEl.value = typeof ws[1]?.address === 'string' ? ws[1].address : '';
  updateWitnessValidationNotice(state);

  const e = state.executor || {};
  const executorFields = {
    executorName: 'name',
    executorRelation: 'relation',
    executorFatherName: 'fatherName',
    executorAddress: 'address',
    executorAge: 'age',
    alternateExecutorName: 'alternateName',
    alternateExecutorRelation: 'alternateRelation',
    altExecutorFatherName: 'altFatherName',
    altExecutorAddress: 'altAddress',
    altExecutorAge: 'altAge'
  };
  Object.entries(executorFields).forEach(([elId, key]) => {
    const el = document.getElementById(elId);
    if (el) el.value = e[key] || '';
  });

  const tr = state.trustees || {};
  const trusteePrimaryEl = document.getElementById('trusteePrimaryName');
  if (trusteePrimaryEl) trusteePrimaryEl.value = typeof tr.primaryName === 'string' ? tr.primaryName : '';
  const trusteeAlternateEl = document.getElementById('trusteeAlternateName');
  if (trusteeAlternateEl) trusteeAlternateEl.value = typeof tr.alternateName === 'string' ? tr.alternateName : '';
  updateTestamentaryTrusteeSection(state);

  updateEarlyV1Notices(state);

  const confirmCheckbox = document.getElementById('confirmCheckbox');
  if (confirmCheckbox && state.declarationAccepted !== undefined) {
    confirmCheckbox.checked = Boolean(state.declarationAccepted);
  }
}

function updateEmailTargetDisplay() {
  const state = getState();
  const targetEmailEl = document.getElementById('targetEmail');
  if (targetEmailEl) {
    targetEmailEl.textContent = (state.personal && state.personal.email) ? state.personal.email : 'your email address';
  }
}

let pincodeRequestGeneration = 0;

export async function verifyPincode(isExplicit = false) {
  const isNri = (typeof window !== 'undefined' && (sessionStorage.getItem('sw_nri_plan') === 'true' || document.getElementById('nriPlanCheckbox')?.checked));
  if (isNri) return true;
  const pinInput = document.getElementById('addressPincode');
  const cityInput = document.getElementById('addressCity');
  const stateInput = document.getElementById('addressState');
  const badge = document.getElementById('pincodeStatusBadge');
  const btnVerify = document.getElementById('btnVerifyPincode');

  if (!pinInput) return false;

  const rawPin = pinInput.value.trim();
  const pin = rawPin.replace(/\D/g, '').slice(0, 6);
  if (pinInput.value !== pin) pinInput.value = pin;

  const requestId = ++pincodeRequestGeneration;
  const requestedPin = pin;

  if (!pin) {
    if (badge) badge.classList.add('hidden');
    if (btnVerify) {
      btnVerify.classList.remove('is-verified');
      btnVerify.disabled = false;
      btnVerify.textContent = t('form.verifyBtn') || 'Verify';
    }
    pinInput.dataset.status = '';
    return false;
  }

  if (pin.startsWith('0')) {
    if (badge) {
      badge.classList.remove('hidden');
      badge.style.color = '#f43f5e';
      badge.textContent = t('toast.pincodeZero') || '⚠️ Indian PIN codes cannot start with 0.';
    }
    if (btnVerify) {
      btnVerify.classList.remove('is-verified');
      btnVerify.disabled = false;
      btnVerify.textContent = t('form.verifyBtn') || 'Verify';
    }
    pinInput.dataset.status = 'invalid';
    return false;
  }

  if (pin.length < 6) {
    if (badge) {
      badge.classList.remove('hidden');
      badge.style.color = '#f59e0b';
      badge.textContent = t('toast.pincodeIncomplete') || '⚠️ PIN code must be 6 digits (e.g. 500038).';
    }
    if (btnVerify) {
      btnVerify.classList.remove('is-verified');
      btnVerify.disabled = false;
      btnVerify.textContent = t('form.verifyBtn') || 'Verify';
    }
    pinInput.dataset.status = 'incomplete';
    return false;
  }

  // Show loading state
  if (badge) {
    badge.classList.remove('hidden');
    badge.style.color = '#f59e0b';
    badge.textContent = `⏳ ${t('toast.pincodeDetecting') || 'Verifying PIN'} ${pin}...`;
  }
  if (btnVerify) {
    btnVerify.disabled = true;
    btnVerify.textContent = '⏳...';
  }
  pinInput.dataset.status = 'checking';

  let detectedDistrict = '';
  let detectedState = '';
  let primaryApiInvalid = false;
  let usedFallbackApi = false;

  // ── Primary API: api.postalpincode.in ──
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`, { signal: controller.signal });
    clearTimeout(timeoutId);
    const data = await res.json();

    if (data && data[0]) {
      if (data[0].Status === 'Success' && data[0].PostOffice && data[0].PostOffice.length > 0) {
        const po = data[0].PostOffice[0];
        detectedDistrict = po.District || po.Region || po.Division || '';
        detectedState = po.State || '';
        usedFallbackApi = false;
      } else if (data[0].Status === 'Error' || data[0].Status === 'No records') {
        primaryApiInvalid = true;
      }
    }
  } catch (err) {
    console.warn('[Pincode] Primary API timeout/error, trying fallback...', err?.message);
  }

  // ── Fallback API: zippopotam.us ──
  if (!detectedState && !primaryApiInvalid) {
    try {
      const res2 = await fetch(`https://api.zippopotam.us/IN/${pin}`);
      if (res2.ok) {
        const data2 = await res2.json();
        if (data2 && data2.places && data2.places.length > 0) {
          detectedDistrict = data2.places[0]['place name'] || '';
          detectedState = data2.places[0]['state'] || '';
          usedFallbackApi = true;
        }
      } else if (res2.status === 404) {
        primaryApiInvalid = true;
      }
    } catch (err2) {
      console.warn('[Pincode] Fallback API error:', err2?.message);
    }
  }

  // Stale-response race condition check
  if (requestId !== pincodeRequestGeneration || pinInput.value.trim() !== requestedPin) {
    return false;
  }

  if (btnVerify) btnVerify.disabled = false;

  // ── Display Result ──
  if (detectedState) {
    if (usedFallbackApi) {
      pinInput.dataset.status = 'unverified_fallback';

      if (badge) {
        badge.classList.remove('hidden');
        badge.style.color = '#f59e0b';
        badge.textContent = '⚠️ Unable to verify online — please check manually';
      }

      if (cityInput && detectedDistrict) {
        cityInput.value = detectedDistrict;
      }

      if (stateInput) {
        stateInput.value = detectedState;
      }

      if (btnVerify) {
        btnVerify.classList.remove('is-verified');
        btnVerify.textContent = t('form.verifyBtn') || 'Verify';
      }

      saveCurrentStepInputs();
      return true;
    }

    // Primary India Post API Success
    if (stateInput) stateInput.value = detectedState;
    if (cityInput && detectedDistrict) cityInput.value = detectedDistrict;
    pinInput.dataset.status = 'verified';

    if (badge) {
      badge.classList.remove('hidden');
      badge.style.color = '#10b981';
      badge.innerHTML = `✓ PIN ${escapeHTML(pin)} Verified: <strong>${detectedDistrict ? escapeHTML(detectedDistrict) + ', ' : ''}${escapeHTML(detectedState)}</strong>`;
    }
    if (btnVerify) {
      btnVerify.classList.add('is-verified');
      btnVerify.textContent = t('form.verifiedBtn') || '✓ Verified';
    }
    if (isExplicit) {
      showToast('success', t('toast.pincodeVerified') || 'PIN Verified', `${detectedDistrict ? detectedDistrict + ', ' : ''}${detectedState}`);
    }
    saveCurrentStepInputs();
    return true;
  } else if (primaryApiInvalid) {
    pinInput.dataset.status = 'invalid';
    if (badge) {
      badge.classList.remove('hidden');
      badge.style.color = '#f43f5e';
      badge.textContent = `❌ PIN ${pin} is invalid. This PIN code does not exist in India. Please check.`;
    }
    if (btnVerify) {
      btnVerify.classList.remove('is-verified');
      btnVerify.textContent = t('form.verifyBtn') || 'Verify';
    }
    if (isExplicit) {
      showToast('error', 'Invalid PIN Code', t('toast.pincodeNotFound') || 'This PIN code does not exist in India.');
    }
    saveCurrentStepInputs();
    return false;
  } else {
    // Network / API offline fallback
    pinInput.dataset.status = 'unverified_offline';
    if (badge) {
      badge.classList.remove('hidden');
      badge.style.color = '#f59e0b';
      badge.textContent = '⚠️ Unable to verify online — please check manually';
    }
    if (btnVerify) {
      btnVerify.classList.remove('is-verified');
      btnVerify.textContent = t('form.verifyBtn') || 'Verify';
    }
    saveCurrentStepInputs();
    return true;
  }
}

function setupPincodeAutoLookup() {
  const pinInput = document.getElementById('addressPincode');
  const btnVerify = document.getElementById('btnVerifyPincode');
  const badge = document.getElementById('pincodeStatusBadge');

  if (!pinInput) return;

  pinInput.addEventListener('input', () => {
    pincodeRequestGeneration++;
    const isNri = (typeof window !== 'undefined' && (sessionStorage.getItem('sw_nri_plan') === 'true' || document.getElementById('nriPlanCheckbox')?.checked));
    if (isNri) {
      const raw = pinInput.value.replace(/[^a-zA-Z0-9\s-]/g, '').slice(0, 12);
      if (pinInput.value !== raw) pinInput.value = raw;
      if (btnVerify) btnVerify.style.display = 'none';
      const trimmed = raw.trim();
      const hasDigit = /\d/.test(trimmed);
      const isValidFormat = /^(?=.*\d)[a-zA-Z0-9\s-]{3,10}$/.test(trimmed);

      if (!trimmed) {
        if (badge) badge.classList.add('hidden');
        pinInput.dataset.status = '';
        return;
      }

      if (badge) {
        if (!hasDigit && trimmed.length >= 2) {
          badge.classList.remove('hidden');
          badge.style.color = '#f59e0b';
          badge.textContent = '⚠️ Postal codes must include numbers (e.g. 90210, M5V 2T6, SW1A 1AA)';
          pinInput.dataset.status = 'invalid';
        } else if (isValidFormat) {
          badge.classList.remove('hidden');
          badge.style.color = '#10b981';
          badge.textContent = `✓ Valid Overseas Postal Format (${trimmed})`;
          pinInput.dataset.status = 'verified';
        } else {
          badge.classList.add('hidden');
          pinInput.dataset.status = 'incomplete';
        }
      }
      return;
    }
    const raw = pinInput.value.replace(/\D/g, '').slice(0, 6);
    if (pinInput.value !== raw) pinInput.value = raw;

    if (btnVerify) {
      btnVerify.classList.remove('is-verified');
      btnVerify.textContent = t('form.verifyBtn') || 'Verify';
    }

    if (raw.length === 0) {
      if (badge) badge.classList.add('hidden');
      pinInput.dataset.status = '';
      return;
    }

    if (raw.startsWith('0')) {
      if (badge) {
        badge.classList.remove('hidden');
        badge.style.color = '#f43f5e';
        badge.textContent = t('toast.pincodeZero') || '⚠️ Indian PIN codes cannot start with 0.';
      }
      pinInput.dataset.status = 'invalid';
      return;
    }

    if (raw.length < 6) {
      if (badge) {
        badge.classList.remove('hidden');
        badge.style.color = '#f59e0b';
        badge.textContent = t('toast.pincodeIncomplete') || '⚠️ PIN code must be 6 digits (e.g. 500038).';
      }
      pinInput.dataset.status = 'incomplete';
      return;
    }

    // Exact 6 digits reached: auto lookup!
    verifyPincode(false);
  });

  pinInput.addEventListener('blur', () => {
    const raw = pinInput.value.replace(/\D/g, '').slice(0, 6);
    if (raw.length === 6 && pinInput.dataset.status !== 'verified') {
      verifyPincode(false);
    }
  });

  if (btnVerify) {
    btnVerify.addEventListener('click', () => {
      const pin = pinInput.value.trim();
      if (!pin || pin.length < 6 || pin.startsWith('0')) {
        pinInput.focus();
        pinInput.classList.add('input-error-highlight');
        setTimeout(() => pinInput.classList.remove('input-error-highlight'), 3000);
        showToast('warning', pin.startsWith('0') ? t('toast.pincodeZero') : t('toast.pincodeIncomplete'));
        return;
      }
      verifyPincode(true);
    });
  }
}

function setupGovtIdValidation() {
  const typeSelect = document.getElementById('govtIdType');
  const digitsInput = document.getElementById('govtIdDigits');
  const badge = document.getElementById('govtIdStatusBadge');

  if (!typeSelect || !digitsInput) return;

  function syncGovtIdInputMode() {
    const type = typeSelect.value;
    if (type === 'PAN Card') {
      digitsInput.setAttribute('inputmode', 'text');
      digitsInput.setAttribute('autocapitalize', 'characters');
      digitsInput.placeholder = 'e.g. 719M or 482F';
    } else if (type === 'Aadhaar Card') {
      digitsInput.setAttribute('inputmode', 'numeric');
      digitsInput.removeAttribute('autocapitalize');
      digitsInput.placeholder = 'e.g. 9812';
    } else {
      // Voter ID, Passport
      digitsInput.setAttribute('inputmode', 'text');
      digitsInput.setAttribute('autocapitalize', 'characters');
      digitsInput.placeholder = 'e.g. 1234 or 567A';
    }
  }

  function validate() {
    syncGovtIdInputMode();
    const type = typeSelect.value;
    let val = digitsInput.value.trim();

    if (type !== 'Aadhaar Card' && val) {
      val = val.toUpperCase();
      if (digitsInput.value !== val) digitsInput.value = val;
    }

    if (!val) {
      if (badge) badge.classList.add('hidden');
      return;
    }

    const result = validateGovtId(type, val);
    if (badge) {
      badge.classList.remove('hidden');
      badge.style.color = result.isValid ? '#10b981' : '#f43f5e';
      badge.textContent = result.isValid
        ? '✓ Format Valid (Last 4)'
        : result.message;
    }
  }

  digitsInput.addEventListener('input', validate);
  typeSelect.addEventListener('change', () => {
    syncGovtIdInputMode();
    validate();
  });
  syncGovtIdInputMode();
}

function setupDobPicker() {
  const dobInput = document.getElementById('dob');
  const daySelect = document.getElementById('dob_day');
  const monthSelect = document.getElementById('dob_month');
  const yearSelect = document.getElementById('dob_year');
  const badge = document.getElementById('dobStatusBadge');

  if (!dobInput || !daySelect || !monthSelect || !yearSelect) return;

  // 1. Populate Day options (01 to 31) if needed
  if (daySelect.options.length <= 1) {
    for (let d = 1; d <= 31; d++) {
      const val = d < 10 ? '0' + d : String(d);
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      daySelect.appendChild(opt);
    }
  }

  // 2. Populate Year options (from 2008 down to 1930 — 18+ years old)
  if (yearSelect.options.length <= 1) {
    const currentYear = new Date().getFullYear();
    const maxYear = currentYear - 18;
    const minYear = 1930;
    for (let y = maxYear; y >= minYear; y--) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = String(y);
      yearSelect.appendChild(opt);
    }
  }

  function syncDropdownsToInput() {
    const day = daySelect.value;
    const month = monthSelect.value;
    const year = yearSelect.value;

    if (day && month && year) {
      // Validate days in month (e.g. Feb, April, June, Sept, Nov)
      const maxDaysInMonth = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();
      if (parseInt(day, 10) > maxDaysInMonth) {
        daySelect.value = String(maxDaysInMonth < 10 ? '0' + maxDaysInMonth : maxDaysInMonth);
      }
      const finalDay = daySelect.value;
      const isoDate = year + '-' + month + '-' + finalDay;
      if (dobInput.value !== isoDate) {
        dobInput.value = isoDate;
        dobInput.dispatchEvent(new Event('input', { bubbles: true }));
        dobInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (badge) {
        const birthDate = new Date(isoDate);
        const ageDifMs = Date.now() - birthDate.getTime();
        const ageDate = new Date(ageDifMs);
        const age = Math.abs(ageDate.getUTCFullYear() - 1970);
        badge.classList.remove('hidden');
        badge.style.color = age >= 18 ? '#10b981' : '#f43f5e';
        badge.textContent = age >= 18
          ? '✓ Age: ' + age + ' years (Eligible to make a Will)'
          : '⚠️ Age: ' + age + ' years. Must be 18+ under Indian Succession Act.';
      }
    } else {
      if (badge) badge.classList.add('hidden');
    }
  }

  function syncInputToDropdowns() {
    const val = dobInput.value ? dobInput.value.trim() : '';
    if (val && val.includes('-')) {
      const parts = val.split('-');
      if (parts.length === 3) {
        const [y, m, d] = parts;
        if (yearSelect.value !== y) yearSelect.value = y;
        if (monthSelect.value !== m) monthSelect.value = m;
        if (daySelect.value !== d) daySelect.value = d;
        syncDropdownsToInput();
      }
    }
  }

  daySelect.addEventListener('change', syncDropdownsToInput);
  monthSelect.addEventListener('change', syncDropdownsToInput);
  yearSelect.addEventListener('change', syncDropdownsToInput);

  dobInput.addEventListener('change', syncInputToDropdowns);
  dobInput.addEventListener('input', syncInputToDropdowns);

  syncInputToDropdowns();
}

function setupMobileAndEmailValidation() {
  const phoneInput = document.getElementById('phone');
  const emailInput = document.getElementById('email');
  const phoneBadge = document.getElementById('phoneStatusBadge');
  const emailBadge = document.getElementById('emailStatusBadge');

  if (phoneInput && phoneBadge) {
    phoneInput.addEventListener('input', () => {
      const country = getSelectedCountry();
      const raw = phoneInput.value;
      const cleaned = cleanLocalPhone(raw, country);
      if (phoneInput.value !== cleaned) {
        phoneInput.value = cleaned;
      }

      if (!cleaned) {
        phoneBadge.classList.add('hidden');
        return;
      }

      phoneBadge.classList.remove('hidden');
      const result = validatePhone(cleaned, country);

      if (result.isValid) {
        phoneBadge.style.color = '#10b981';
        phoneBadge.textContent = '✓ Format Valid';
      } else {
        phoneBadge.style.color = '#f43f5e';
        phoneBadge.textContent = result.message;
      }
    });
  }

  function renderEmailStatus() {
    const val = emailInput?.value.trim() || '';

    if (!val) {
      emailBadge?.classList.add('hidden');
      return;
    }

    if (emailBadge) {
      emailBadge.classList.remove('hidden');

      const typoWarning = getEmailTypoWarning(val);
      if (typoWarning) {
        emailBadge.style.color = '#f59e0b';
        emailBadge.textContent = `⚠️ Typo Detected: ${typoWarning}`;
        return;
      }

      if (!isValidEmailFormat(val)) {
        emailBadge.style.color = '#f43f5e';
        emailBadge.textContent = 'Invalid email format';
        return;
      }

      const user = getAuthVerificationSnapshot();
      if (
        user &&
        user.emailVerified &&
        String(user.email || '').trim().toLowerCase() === val.toLowerCase()
      ) {
        emailBadge.style.cursor = 'default';
        emailBadge.onclick = null;
        emailBadge.style.color = '#10b981';
        emailBadge.textContent = '✓ Email Ownership Verified';
        return;
      }

      if (
        user &&
        !user.emailVerified &&
        String(user.email || '').trim().toLowerCase() === val.toLowerCase()
      ) {
        emailBadge.style.color = '#f59e0b';
        emailBadge.textContent = '✓ Format Valid — Email ownership not verified (Click to refresh)';
        emailBadge.style.cursor = 'pointer';
        emailBadge.onclick = async () => {
          emailBadge.textContent = '⏳ Checking verification with Firebase...';
          await reloadAuthUser().catch(() => {});
          renderEmailStatus();
        };
        return;
      }

      emailBadge.style.cursor = 'default';
      emailBadge.onclick = null;
      emailBadge.style.color = '#f59e0b';
      emailBadge.textContent = '✓ Format Valid — Email ownership not verified';
    }
  }

  if (emailInput && emailBadge) {
    emailInput.addEventListener('input', renderEmailStatus);
    if (typeof window !== 'undefined') {
      window.addEventListener('smartwill_auth_state_changed', renderEmailStatus);
      window.addEventListener('focus', () => {
        reloadAuthUser().then(() => renderEmailStatus()).catch(() => {});
      });
    }
    renderEmailStatus();
  }
}

if (typeof window !== 'undefined') { window.saveCurrentStepInputs = saveCurrentStepInputs; }
