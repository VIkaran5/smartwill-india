/* Main App Entry Point & Bootstrap for SmartWill India */
import { getState, initStore, isConsentGiven, runWithoutMarkingLocalEdit } from './state/store.js';
import { renderAssets } from './render/assets.js';
import { renderBeneficiaries } from './render/beneficiaries.js';
import { renderAllocations } from './render/allocations.js';
import { updateStepper, goToStep } from './wizard/stepper.js';
import { WizardController } from './wizard/controller.js';
import { validateCurrentStep } from './wizard/validation.js';
import { initWizardRenderer } from './wizard/renderer.js';
import { initWizardHistory } from './wizard/history.js';
import { bindEvents, populatePersonalFields } from './events/bindings.js';
import { logger } from './services/logger.js';
import { generateWillPDF as rawGenerateWillPDF } from './services/pdf.js';
import { validateDraftForPdfIssuance } from './wizard/preflightValidator.js';
import { createSecurePdfGenerator } from './wizard/securePdfGenerator.js';
import { showToast } from './ui/toast.js';
import { initReviewWidget } from './ui/reviewWidget.js';
import { trackWizardStart } from './services/analytics.js';
import { getSelectedCountry } from './ui/countryPicker.js';
import { initGoaPersonalMetadata } from './stage4/goaPersonalMetadata.js';

document.addEventListener('DOMContentLoaded', async () => {
  await initApp();
});

async function initApp() {
  try {
    logger.info('Initializing SmartWill Application');
    await initStore();

    // Check for pending mobile auth redirect snapshot to prevent resetting form
    let restoredRedirectStep = null;
    const rawRedirectSnapshot = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('sw_auth_redirect_snapshot') : null) ||
                                (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_auth_redirect_snapshot') : null);
    if (rawRedirectSnapshot) {
      try {
        const snapshot = JSON.parse(rawRedirectSnapshot);
        if (snapshot && snapshot.state && (Date.now() - snapshot.timestamp < 600000)) {
          logger.info('[App] Restoring wizard state after auth redirect to step', snapshot.step);
          updateState(snapshot.state);
          restoredRedirectStep = snapshot.step || snapshot.state.currentStep || 6;
        }
      } catch (err) {
        logger.warn('[App] Failed to parse auth redirect snapshot', err);
      } finally {
        if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('sw_auth_redirect_snapshot');
        if (typeof localStorage !== 'undefined') localStorage.removeItem('sw_auth_redirect_snapshot');
      }
    }

    const state = getState();
    runWithoutMarkingLocalEdit(() => {
      populatePersonalFields(state);
      initGoaPersonalMetadata();
      renderAssets();
      renderBeneficiaries();
      if (state.currentStep >= 4 && document.getElementById('allocationContainer')) {
        renderAllocations();
      }
    });

    const dpdpBox = document.getElementById('dpdpConsentCheckbox');
    if (dpdpBox) {
      dpdpBox.checked = isConsentGiven();
    }

    // Initialize FSM Reactive Renderer and History/Back-Button Listeners
    initWizardRenderer();
    initWizardHistory();

    bindEvents();

    // Fast-forward to saved step if returning from mobile auth redirect
    if (restoredRedirectStep && restoredRedirectStep > 1) {
      logger.info('[App] Fast-forwarding to step', restoredRedirectStep);
      setTimeout(() => {
        WizardController.restoreDraft(restoredRedirectStep);
        if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('sw_auth_redirect_snapshot');
        if (typeof localStorage !== 'undefined') localStorage.removeItem('sw_auth_redirect_snapshot');
      }, 50);
    }

    // Track Wizard Start Event for Drop-off Funnel Analytics
    trackWizardStart();

    // Wire up the PDF download button (Step 6 post-payment state)
    const downloadPdfBtn = document.getElementById('downloadPdfBtn');
    if (downloadPdfBtn) {
      downloadPdfBtn.addEventListener('click', async () => {
        try {
          downloadPdfBtn.disabled = true;
          downloadPdfBtn.textContent = '⏳ Generating PDF...';
          await secureGenerateWillPDF(getState());
          const reviewWidget = document.getElementById('willReviewWidget');
          if (reviewWidget && !localStorage.getItem('sw_user_rating')) {
            setTimeout(() => {
              reviewWidget.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }, 600);
          }
        } catch (err) {
          logger.error('PDF generation failed', err);
          showToast('error', 'PDF Generation Error', err.message || 'Unable to generate PDF document. Please try again.');
        } finally {
          if (typeof window.syncStep6EligibilityUI === 'function') {
            Promise.resolve(window.syncStep6EligibilityUI({ runServerCheck: false })).catch(() => {});
          }
          downloadPdfBtn.disabled = false;
          downloadPdfBtn.innerHTML = '<i data-lucide="download"></i> Download Will PDF Document';
          if (window.lucide) window.lucide.createIcons();
        }
      });
    }

    // Wire up WhatsApp Family Share button
    const whatsappShareBtn = document.getElementById('whatsappShareBtn');
    if (whatsappShareBtn) {
      whatsappShareBtn.addEventListener('click', () => {
        try {
          const currentUser = window.currentUser || (typeof firebase !== 'undefined' && firebase.auth ? firebase.auth().currentUser : null);
          const refLink = currentUser && currentUser.uid ? `https://www.smartwillindia.in/?ref=${currentUser.uid}` : 'https://www.smartwillindia.in';
          const shareText = encodeURIComponent(`I just created my official legal Will in 10 minutes on SmartWill India for ₹299! It was fast, clear, and valid in Indian civil courts. Make sure your family's future is protected too: ${refLink}`);
          whatsappShareBtn.href = `https://wa.me/?text=${shareText}`;

          // GA4 Viral Share Event Tracking
          if (typeof window.gtag === 'function') {
            window.gtag('event', 'share', {
              method: 'whatsapp',
              content_type: 'will_document',
              item_id: 'smartwill_legal_draft'
            });
          }
        } catch (err) {}
      });
    }

    // Initialize In-App Review & Rating Widget
    initReviewWidget();

    // Initialize NRI Mode & Pricing Sync
    initNriMode();
  } catch (error) {
    logger.error('Failed to initialize application', error);
  }
}

// Global functions attached to window for HTML inline attribute compatibility
window.goToStep = goToStep;
window.validateCurrentStep = validateCurrentStep;
export const secureGenerateWillPDF = createSecurePdfGenerator(
  rawGenerateWillPDF,
  validateDraftForPdfIssuance,
  showToast
);

// Override the raw global installed by the PDF module. Auth/payment callbacks
// and legacy inline handlers resolve this guarded function at invocation time.
window.generateWillPDF = secureGenerateWillPDF;

function initNriMode() {
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('plan') === 'nri') {
    sessionStorage.setItem('sw_nri_plan', 'true');
  }
  const isNri = sessionStorage.getItem('sw_nri_plan') === 'true';
  const nriCheckbox = document.getElementById('nriPlanCheckbox');
  if (nriCheckbox) {
    nriCheckbox.checked = isNri;
    nriCheckbox.addEventListener('change', (e) => {
      if (e.target.checked) {
        sessionStorage.setItem('sw_nri_plan', 'true');
      } else {
        sessionStorage.removeItem('sw_nri_plan');
      }
      applyNriUiState(e.target.checked);
    });
  }
  applyNriUiState(isNri);
}

function applyNriUiState(isNri) {
  const amtEl = document.getElementById('checkoutAmountDisplay');
  const strikeEl = document.getElementById('checkoutStrikeDisplay');
  const subEl = document.getElementById('nriPriceSubtext');
  const payBtnText = document.getElementById('payBtnText');
  const badgeEl = document.getElementById('complianceBadgeDisplay');
  const phoneInput = document.getElementById('phone');
  const pincodeInput = document.getElementById('addressPincode');
  const btnVerify = document.getElementById('btnVerifyPincode');
  const pincodeBadge = document.getElementById('pincodeStatusBadge');
  const nriNote = document.getElementById('nriPaymentModesNote');

  if (isNri) {
    if (amtEl) amtEl.textContent = '299';
    if (strikeEl) strikeEl.textContent = '₹4,999';
    if (subEl) {
      subEl.textContent = '~$3.50 USD • ~$4.90 CAD • Global NRI Compliant (Cross-Border Clauses Included Free)';
      subEl.classList.remove('hidden');
    }
    if (payBtnText) payBtnText.textContent = 'Pay ₹299 & Unlock NRI Legal Will PDF';
    if (badgeEl) badgeEl.innerHTML = '🇮🇳 100% Legally Binding for Indian Assets under Section 63 &bull; Global NRI Compliant';
    if (phoneInput) {
      const currentCountry = getSelectedCountry();
      phoneInput.placeholder = currentCountry?.placeholder || '98765 43210';
      phoneInput.maxLength = currentCountry?.maxDigits || 15;
    }
    if (pincodeInput) {
      pincodeInput.placeholder = 'e.g. M5V 2T6, 90210, SW1A 1AA';
      pincodeInput.maxLength = 12;
      pincodeInput.removeAttribute('pattern');
      pincodeInput.setAttribute('inputmode', 'text');
      pincodeInput.dataset.status = 'verified';
    }
    if (btnVerify) btnVerify.style.display = 'none';
    if (pincodeBadge) pincodeBadge.classList.add('hidden');
    if (nriNote) nriNote.classList.remove('hidden');
  } else {
    if (amtEl) amtEl.textContent = '299';
    if (strikeEl) strikeEl.textContent = '₹4,999';
    if (subEl) subEl.classList.add('hidden');
    if (payBtnText) payBtnText.textContent = 'Pay ₹299 & Unlock Legal Will PDF';
    if (badgeEl) badgeEl.innerHTML = '🇮🇳 Aligned with Section 63, Indian Succession Act 1925 &bull; Valid in All Indian Courts';
    if (phoneInput) {
      const currentCountry = getSelectedCountry();
      phoneInput.placeholder = currentCountry?.placeholder || '98765 43210';
      phoneInput.maxLength = currentCountry?.maxDigits || 10;
    }
    if (pincodeInput) {
      pincodeInput.placeholder = '6-digit PIN code';
      pincodeInput.maxLength = 6;
      pincodeInput.setAttribute('pattern', '[0-9]{6}');
      pincodeInput.setAttribute('inputmode', 'numeric');
      if (pincodeInput.value && !/^[1-9]\d{5}$/.test(pincodeInput.value)) {
        pincodeInput.dataset.status = '';
      }
    }
    if (btnVerify) btnVerify.style.display = '';
    if (nriNote) nriNote.classList.add('hidden');
  }
}
