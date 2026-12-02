/* Cashfree Production Payment Gateway Service for SmartWill India */
import { getState, rehydrateDraftForUser, flushLocalDraftSave, getDraftMetadata, bindDraftToAuthenticatedUser } from '../state/store.js';
import { WizardController } from '../wizard/controller.js';
import { showToast } from '../ui/toast.js';
import { logger } from './logger.js';
import { t } from '../i18n/index.js';
import { WILL_PRICE_INR } from '../config/constants.js';
import { trackBeginCheckout } from './analytics.js';
import { initAuthService } from './auth.js';

let activeOrderSession = null;
let activeOrderTimestamp = 0;
let activeReturnRehydrateCleanup = null;
const SESSION_MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Only restore Step 6 after checkout redirect when the active draft belongs to the
 * authenticated user, actually reached checkout (Step 6), and holds populated
 * testator, asset, beneficiary, and executor records.
 */
export function canRestoreCheckoutStep(state, user = null) {
  if (!state || typeof state !== 'object') return false;
  if (!user || typeof user.uid !== 'string' || !user.uid.trim()) return false;
  const expectedUid = user.uid.trim();
  // Fail closed: checkout restore requires an explicit matching account userId and
  // rejects untrusted device-only legacy drafts lacking verified user ownership.
  if (typeof state.userId !== 'string' || state.userId.trim() !== expectedUid) return false;
  const meta = getDraftMetadata();
  if (meta.ownershipProof === 'untrusted_legacy') return false;
  if (meta.ownerBoundUid && meta.ownerBoundUid !== expectedUid) return false;
  if (Number(state.currentStep || 1) < 6) return false;
  const fullName = typeof state.personal?.fullName === 'string' ? state.personal.fullName.trim() : '';
  if (!fullName) return false;
  const hasPopulatedAsset = Array.isArray(state.assets) && state.assets.some(a => {
    if (!a || typeof a !== 'object') return false;
    const hasDesc = typeof a.desc === 'string' && a.desc.trim() !== '';
    const hasVal = a.value !== undefined && a.value !== null && String(a.value).trim() !== '';
    const hasDetails = a.details && typeof a.details === 'object' && Object.values(a.details).some(v =>
      v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '')
    );
    return hasDesc || hasVal || hasDetails;
  });
  if (!hasPopulatedAsset) return false;
  const hasNamedBeneficiary = Array.isArray(state.beneficiaries) && state.beneficiaries.some(b =>
    b && typeof b.name === 'string' && b.name.trim() !== ''
  );
  if (!hasNamedBeneficiary) return false;
  const executorName = typeof state.executor?.name === 'string' ? state.executor.name.trim() : '';
  if (!executorName) return false;
  return true;
}

export function initPaymentService() {
  const payNowBtn = document.getElementById('payNowBtn');
  // Bug #3 Fix: Defer checkReturnPayment until Firebase Auth has resolved.
  // Calling it immediately at page load means the auth token is not yet available,
  // causing the verify API to return 401 even after a successful payment redirect.
  waitForAuthThenCheckReturn().catch((err) => {
    logger.warn('[Payment] Return payment check skipped:', err && (err.message || err));
  });

  if (payNowBtn) {
    payNowBtn.addEventListener('click', async () => {
      if (payNowBtn.disabled) return;

      payNowBtn.disabled = true;
      payNowBtn.innerHTML = `<i data-lucide="loader-2" class="spin"></i> ${t('toast.pincodeDetecting')}`;
      if (window.lucide) window.lucide.createIcons();

      const state = getState();
      const personal = state.personal || {};
      const customerName = personal.fullName || 'SmartWill Customer';
      const customerEmail = personal.email || 'customer@smartwill.in';
      let cleanedPhone = (personal.phone || '').replace(/\D/g, '');
      if (cleanedPhone.length === 12 && cleanedPhone.startsWith('91')) {
        cleanedPhone = cleanedPhone.slice(2);
      } else if (cleanedPhone.length === 11 && cleanedPhone.startsWith('0')) {
        cleanedPhone = cleanedPhone.slice(1);
      }
      const customerPhone = /^[6-9]\d{9}$/.test(cleanedPhone) ? cleanedPhone : '9999999999';
      const isNri = (typeof window !== 'undefined' && (sessionStorage.getItem('sw_nri_plan') === 'true' || new URLSearchParams(window.location.search).get('plan') === 'nri')) || Boolean(state?.isNri);
      const plan = isNri ? 'nri' : 'standard';
      const orderPrice = WILL_PRICE_INR || 299; // Growth-first: flat ₹299 for all users
      const uid = (typeof window.currentUser !== 'undefined' && window.currentUser) ? window.currentUser.uid : null;
      if (!uid) {
        resetPayNowBtn();
        showToast('warning', 'Authentication Required', 'Please sign in to your account before proceeding to payment.');
        return;
      }
      if (!bindDraftToAuthenticatedUser(uid)) {
        resetPayNowBtn();
        activeOrderSession = null;
        showToast('error', 'Draft Ownership Required', 'This draft has unverified legacy or cross-account ownership and cannot be used for checkout. Please start a fresh draft or load your cloud-saved draft.');
        return;
      }

      logger.info('Payment started');
      try {
        trackBeginCheckout(orderPrice);
      } catch (analyticsErr) {}

      try {
        let sessionData = getValidActiveSession();

        if (!sessionData) {
          const currentWillId = (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_current_will_id') : null) || (uid ? ('will-' + uid) : null);
          sessionData = await createCashfreeOrderSession(customerName, customerEmail, customerPhone, uid, plan, currentWillId);
          if (sessionData && sessionData.payment_session_id) {
            activeOrderSession = sessionData;
            activeOrderTimestamp = Date.now();
          }
        }

        if (sessionData && sessionData.payment_session_id) {
          await flushLocalDraftSave(uid).catch(() => {});

          // ── Android Native Path: use Capacitor Browser (Chrome Custom Tab) ──
          const nativeBridge = window.SmartWillNative;
          if (nativeBridge && nativeBridge.isAndroid && typeof nativeBridge.openPayment === 'function') {
            logger.info('Payment: Android native browser path');
            // Bug #2 Fix: Only use the real order_id from the backend — never
            // generate a client-side fallback ID for verification, as Cashfree
            // won't recognise it and verification will always fail.
            const orderId = sessionData.order_id;
            if (!orderId) {
              resetPayNowBtn();
              showToast('error', 'Payment Error', 'Could not retrieve order reference. Please try again.');
              return;
            }

            const handled = await nativeBridge.openPayment(sessionData.payment_session_id, orderId);
            if (handled) {
              resetPayNowBtn();
              activeOrderSession = null;
              // Persist orderId so we can recover if user returns manually
              // (e.g. deep-link fails or app is backgrounded during payment)
              localStorage.setItem('sw_pending_order_id', orderId);
              // Verify when browser closes — from deep-link (has orderId in detail)
              // OR from manual close (uses locally-scoped orderId as fallback)
              window.addEventListener('cashfree_browser_closed', (e) => {
                const verifyId = (e.detail && e.detail.orderId) ? e.detail.orderId : orderId;
                logger.info('Native browser closed — verifying payment', verifyId);
                verifyPaymentWithBackoff(verifyId);
              }, { once: true });
              return;
            }
          }

          // ── Web Fallback Path: standard Cashfree JS SDK ──────────────────
          // The backend selects the gateway and returns its validated mode.
          // Do not silently fall back to Production (or Sandbox) if absent.
          const checkoutMode = sessionData.cfMode;
          if (checkoutMode !== 'sandbox' && checkoutMode !== 'production') {
            resetPayNowBtn();
            activeOrderSession = null;
            showToast('error', 'Payment Configuration Error', 'Checkout environment could not be verified. Please refresh and try again.');
            logger.error('Rejected checkout session with missing or invalid cfMode');
            return;
          }

          if (typeof window.Cashfree === 'undefined') {
            resetPayNowBtn();
            showToast('error', 'Payment Gateway Error', 'Could not initialize Cashfree checkout.');
            return;
          }

          const cashfree = window.Cashfree({ mode: checkoutMode });
          cashfree.checkout({
            paymentSessionId: sessionData.payment_session_id,
            redirectTarget: '_self'
          }).then((result) => {
            resetPayNowBtn();
            if (result.error) {
              logger.info('Payment cancelled');
              if (result.error.message && result.error.message.includes('expired')) {
                activeOrderSession = null;
              }
              showToast('warning', 'Payment Cancelled', 'Payment was not completed. Please try again.');
            }
            if (result.paymentDetails) {
              logger.info('Payment success callback received');
              // Bug #7 Fix: Capture order_id before the async callback executes.
              // Using sessionData.order_id directly inside the .then() callback risks
              // a stale closure if sessionData is reassigned. The fallback Date.now()
              // was also generating an ID Cashfree doesn't know about.
              if (sessionData.order_id) {
                verifyPaymentWithBackoff(sessionData.order_id);
              } else {
                showToast('error', 'Verification Error', 'Could not retrieve order ID. Please contact support.');
              }
            }
          }).catch((chkError) => {
            resetPayNowBtn();
            activeOrderSession = null;
            logger.warn('Cashfree checkout session failed, retrying with new order', chkError);
            showToast('error', 'Checkout Error', 'Session expired. Please click Pay again.');
          });

        } else {
          resetPayNowBtn();
          const errMsg = (sessionData && sessionData.error) ? sessionData.error : 'Could not initialize Cashfree checkout.';
          showToast('error', 'Payment Gateway Error', errMsg);
        }
      } catch (err) {
        logger.error('Cashfree checkout connection error', err);
        resetPayNowBtn();
        showToast('error', 'Connection Error', 'Unable to reach payment gateway. Please check your connection.');
      }
    });
  }
}

function getValidActiveSession() {
  if (activeOrderSession && (Date.now() - activeOrderTimestamp < SESSION_MAX_AGE_MS)) {
    return activeOrderSession;
  }
  activeOrderSession = null;
  return null;
}

export function resetPayNowBtn() {
  const payNowBtn = document.getElementById('payNowBtn');
  if (payNowBtn) {
    payNowBtn.disabled = false;
    const isNri = (typeof window !== 'undefined' && (sessionStorage.getItem('sw_nri_plan') === 'true' || new URLSearchParams(window.location.search).get('plan') === 'nri'));
    const btnText = isNri ? 'Pay ₹299 & Unlock NRI Legal Will PDF' : t('form.payBtn');
    payNowBtn.innerHTML = `<i data-lucide="lock"></i> <span data-i18n="form.payBtn">${btnText}</span>`;
    if (window.lucide) window.lucide.createIcons();
  }
}

export async function getAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (window.currentUser && typeof window.currentUser.getIdToken === 'function') {
    try {
      const idToken = await window.currentUser.getIdToken();
      headers['Authorization'] = `Bearer ${idToken}`;
    } catch (e) {
      // Proceed without token if fetch fails
    }
  }
  return headers;
}

function getApiBaseUrl() {
  if (typeof window !== 'undefined' && window.location) {
    if (window.location.protocol === 'capacitor:' || window.location.protocol === 'file:' || (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())) {
      return 'https://www.smartwillindia.in';
    }
  }
  return '';
}

export async function createCashfreeOrderSession(name, email, phone, uid, plan = 'standard', willId = null) {
  const effectiveWillId = willId || (typeof localStorage !== 'undefined' ? localStorage.getItem('sw_current_will_id') : null) || (uid ? ('will-' + uid) : null);
  try {
    const headers = await getAuthHeaders();
    const apiRes = await fetch(`${getApiBaseUrl()}/api/create-order`, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ name, email, phone, uid, plan, willId: effectiveWillId })
    });

    const rawText = await apiRes.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch (parseErr) {
      logger.error('Create-order response was not valid JSON', { status: apiRes.status, rawText });
      return { error: `Server error (${apiRes.status}): ${rawText.slice(0, 120) || 'Invalid server response'}` };
    }

    if (apiRes.ok && data.payment_session_id) {
      return data;
    } else {
      logger.error('Create-order API error', data);
      return { error: data.error || 'Serverless function error' };
    }
  } catch (e) {
    // Show exact error name + message so we can diagnose on Android
    const errDetail = `${e.name}: ${e.message}`;
    logger.error('API call failed', e);
    return { error: `Network error: ${errDetail}` };
  }
}

// Bounded exponential backoff verification schedule (Attempt 1: immediate, Retry 1: +1s, Retry 2: +2s, Retry 3: +4s)
export async function verifyPaymentWithBackoff(orderId) {
  showToast('loading', 'Verifying Payment...', 'Please wait while we confirm your transaction securely.');

  const delays = [0, 1000, 2000, 4000];

  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt] > 0) {
      await new Promise(r => setTimeout(r, delays[attempt]));
    }

    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`${getApiBaseUrl()}/api/verify-payment`, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ order_id: orderId })
      });

      const rawText = await res.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch (parseErr) {
        logger.error('Verify-payment response was not valid JSON', { status: res.status, rawText });
      }

      if (res.ok && data.is_paid) {
        logger.info('Payment verified');
        unlockPostPaymentUI(orderId);
        return true;
      } else if (attempt === delays.length - 1) {
        showToast('error', 'Payment Pending / Unverified', data.error || 'Payment status could not be confirmed. Please contact support.');
        return false;
      }
    } catch (e) {
      if (attempt === delays.length - 1) {
        logger.error('Verification error max retries reached', e);
        showToast('error', 'Verification Connection Error', 'Could not reach server to verify payment. If amount was deducted, please contact support.');
        return false;
      }
    }
  }

  return false;
}

export function unlockPostPaymentUI(orderId, isSilent = false) {
  const prePaymentState = document.getElementById('prePaymentState');
  const postPaymentState = document.getElementById('postPaymentState');
  const txnIdEl = document.getElementById('txnId');

  if (prePaymentState) prePaymentState.classList.add('hidden');
  if (postPaymentState) postPaymentState.classList.remove('hidden');

  if (txnIdEl && orderId) {
    const cleanId = orderId.replace(/^SW_/, '');
    const shortRef = cleanId.slice(-8).toUpperCase();
    txnIdEl.textContent = `TXN_SW_${shortRef}`;
  }

  window.isPaymentUnlocked = true;
  localStorage.removeItem('sw_pending_order_id');
  if (orderId) {
    try {
      sessionStorage.setItem('sw_session_paid_order', orderId);
      localStorage.setItem('sw_last_paid_order_id', orderId);
      if (window.currentUser && window.currentUser.uid) {
        localStorage.setItem('sw_paid_order_' + window.currentUser.uid, JSON.stringify({ orderId, status: 'PAID' }));
      }
    } catch (e) {}
  }
  logger.info('PDF unlocked');
  if (!isSilent) {
    showToast('success', 'Payment Successful! 🎉', 'You have unlocked your official Will document. Download your PDF below.');

    // GA4 E-Commerce Purchase Conversion Event
    try {
      if (typeof window.gtag === 'function') {
        window.gtag('event', 'purchase', {
          transaction_id: orderId,
          value: 299,
          currency: 'INR',
          items: [{
            item_id: 'smartwill_legal_draft',
            item_name: 'SmartWill Legal Will Document',
            price: 299,
            quantity: 1
          }]
        });
      }
    } catch (gaErr) {
      logger.warn('GA4 purchase event tracking notice:', gaErr);
    }
  }
}

/**
 * Checks if the signed-in user already owns a paid order in Firestore or localStorage.
 * Only unlocks Step 6 UI if explicitly requested via URL (e.g. ?download=1) or if
 * paid in the current tab session to prevent false unlocks on fresh Will drafts.
 */
export async function checkExistingPaidOrder(user, allowAutoUnlock = false) {
  if (!user) return false;

  const urlParams = (typeof window !== 'undefined' && window.location) ? new URLSearchParams(window.location.search) : null;
  const isExplicitDownload = urlParams && urlParams.get('download') === '1';
  const sessionPaidOrderId = (typeof sessionStorage !== 'undefined') ? sessionStorage.getItem('sw_session_paid_order') : null;

  // 1. Authoritative check: Query Firestore orders collection (server-governed via firestore.rules)
  if (typeof window.firebase !== 'undefined' && window.firebase.firestore) {
    try {
      const db = window.firebase.firestore();
      const snap = await db.collection('orders')
        .where('uid', '==', user.uid)
        .where('status', '==', 'PAID')
        .limit(1)
        .get();

      if (!snap.empty) {
        const orderData = snap.docs[0].data();
        const orderId = orderData.orderId || snap.docs[0].id;
        try {
          localStorage.setItem('sw_paid_order_' + user.uid, JSON.stringify({ orderId, ...orderData }));
          localStorage.setItem('sw_last_paid_order_id', orderId);
        } catch (e) {}

        // Only auto-unlock Step 6 if:
        // 1. Explicit download request from dashboard (?download=1)
        // 2. The order was paid in this tab session AND matches current draft testator
        // 3. Caller explicitly requested auto-unlock
        const state = (typeof getState === 'function') ? getState() : null;
        const currentFullName = (state?.personal?.fullName || '').trim().toLowerCase();
        const orderCustomerName = (orderData.customerName || orderData.name || '').trim().toLowerCase();
        const isMatchingDraft = !orderCustomerName || !currentFullName || orderCustomerName === currentFullName;

        if (isExplicitDownload || (sessionPaidOrderId && sessionPaidOrderId === orderId && isMatchingDraft) || (allowAutoUnlock && isMatchingDraft)) {
          unlockPostPaymentUI(orderId, true);
        }
        return true;
      } else {
        // If Firestore confirms no paid order exists for this authenticated UID,
        // actively purge any spoofed or tampered localStorage keys to prevent bypass
        try {
          localStorage.removeItem('sw_paid_order_' + user.uid);
          localStorage.removeItem('sw_is_paid');
          localStorage.removeItem('sw_last_paid_order_id');
          sessionStorage.removeItem('sw_session_paid_order');
        } catch (e) {}
        return false;
      }
    } catch (err) {
      logger.warn('[Payment] Firestore check failed, fallback to verified cache:', err.message);
    }
  }

  // 2. Offline Fallback: Only used when network/Firestore is unreachable
  try {
    const cached = localStorage.getItem('sw_paid_order_' + user.uid);
    if (cached) {
      const order = JSON.parse(cached);
      if (order && order.orderId && order.status === 'PAID') {
        if (isExplicitDownload || (sessionPaidOrderId && sessionPaidOrderId === order.orderId) || allowAutoUnlock) {
          unlockPostPaymentUI(order.orderId, true);
        }
        return true;
      }
    }
  } catch (e) {}

  return false;
}

export function checkReturnPayment() {
  const urlParams = new URLSearchParams(window.location.search);
  const orderId = urlParams.get('order_id');
  if (orderId) {
    window.history.replaceState({}, document.title, window.location.pathname);
    verifyPaymentWithBackoff(orderId);
  }
}

/**
 * Wait for Firebase App + Auth readiness without throwing synchronously during startup,
 * then invoke onUser(user) or fail closed via onNoAuth() when Firebase fails to initialize.
 */
async function resolveAuthAndRun({ onUser, onNoAuth, fallbackOrderId = null, allowLegacyPoll = false }) {
  const hasWindow = typeof window !== 'undefined';
  if (hasWindow && typeof window.firebase !== 'undefined' && typeof window.firebase.auth === 'function') {
    if (!(window.firebase.apps && window.firebase.apps.length > 0)) {
      try {
        await initAuthService();
      } catch (err) {
        logger.warn('[Payment] Firebase auth initialization unavailable; skipping auth-bound payment check:', err && (err.message || err));
      }
    }

    if (!(window.firebase.apps && window.firebase.apps.length > 0)) {
      // Fail closed: Firebase SDK exists, but [DEFAULT] app is absent (config fetch failed or blocked).
      if (onNoAuth) await onNoAuth();
      return;
    }

    const authInstance = window.firebase.auth();
    if (authInstance && typeof authInstance.onAuthStateChanged === 'function') {
      let settled = false;
      let unsubscribe = null;
      unsubscribe = authInstance.onAuthStateChanged(async (user) => {
        if (settled) return;
        settled = true;
        if (typeof unsubscribe === 'function') unsubscribe();
        if (user) {
          await onUser(user);
        } else if (onNoAuth) {
          await onNoAuth();
        }
      });
      if (settled && typeof unsubscribe === 'function') {
        unsubscribe();
      }
      return;
    }
  }

  if (hasWindow && window.currentUser) {
    await onUser(window.currentUser);
    return;
  }

  if (!allowLegacyPoll) {
    return;
  }

  // Fallback for non-Firebase test/legacy DOM environments: poll for currentUser up to 5s
  let attempts = 0;
  const poll = setInterval(async () => {
    attempts++;
    if ((hasWindow && window.currentUser) || attempts >= 10) {
      clearInterval(poll);
      if (hasWindow && window.currentUser) {
        await onUser(window.currentUser);
      } else if (fallbackOrderId) {
        verifyPaymentWithBackoff(fallbackOrderId);
      } else if (onNoAuth) {
        await onNoAuth();
      }
    }
  }, 500);
}

/**
 * Wait for Firebase Auth to resolve before processing payment return or checking paid order.
 */
async function waitForAuthThenCheckReturn() {
  const urlParams = new URLSearchParams(window.location.search);
  const orderId = urlParams.get('order_id');
  const shouldDownload = urlParams.get('download') === '1';
  const targetStep = urlParams.get('step');

  if (targetStep && window.goToStep) {
    setTimeout(() => window.goToStep(Number(targetStep)), 300);
  }

  // Clear order_id and download params immediately to prevent re-triggering on reload/auth
  if (orderId || shouldDownload) {
    const cleanUrl = window.location.pathname + (window.location.hash || '');
    window.history.replaceState({}, document.title, cleanUrl);
  }

  if (activeReturnRehydrateCleanup) {
    activeReturnRehydrateCleanup();
    activeReturnRehydrateCleanup = null;
  }

  const handleResolvedUser = async (user) => {
    await rehydrateDraftForUser(user).catch(() => ({ restored: false }));
    if (orderId) {
      let checkoutRestored = false;
      const attemptRestoreStep6 = () => {
        if (checkoutRestored) return true;
        if (canRestoreCheckoutStep(getState(), user)) {
          checkoutRestored = WizardController.restoreDraft(6) !== false;
          return checkoutRestored;
        }
        return false;
      };
      attemptRestoreStep6();
      if (!checkoutRestored && typeof window !== 'undefined') {
        const onLateRehydrate = () => {
          if (attemptRestoreStep6() && activeReturnRehydrateCleanup) {
            activeReturnRehydrateCleanup();
            activeReturnRehydrateCleanup = null;
          }
        };
        window.addEventListener('smartwill_draft_rehydrated', onLateRehydrate);
        const timeoutId = setTimeout(() => {
          if (activeReturnRehydrateCleanup) {
            activeReturnRehydrateCleanup();
            activeReturnRehydrateCleanup = null;
          }
        }, 15000);
        if (typeof timeoutId?.unref === 'function') timeoutId.unref();
        activeReturnRehydrateCleanup = () => {
          clearTimeout(timeoutId);
          window.removeEventListener('smartwill_draft_rehydrated', onLateRehydrate);
        };
      }
      logger.info('Auth resolved — verifying return payment', { orderId });
      await verifyPaymentWithBackoff(orderId);
    } else {
      const isPaid = await checkExistingPaidOrder(user);
      if (isPaid && shouldDownload) {
        const state = (typeof getState === 'function') ? getState() : null;
        const fullName = (state?.personal?.fullName || '').trim();
        // Guard against generating blank draft if user signed in at Step 1 with empty state
        if (fullName && fullName.length > 2) {
          setTimeout(async () => {
            if (typeof window.generateWillPDF === 'function') {
              await window.generateWillPDF(state);
            }
          }, 800);
        } else {
          logger.info('[Payment] Skipped auto-download: testator name is blank');
        }
      }
    }
  };

  await resolveAuthAndRun({
    onUser: handleResolvedUser,
    onNoAuth: async () => {
      if (orderId) {
        showToast('warning', 'Authentication Required', 'Please sign in again to verify your payment.');
      }
    },
    fallbackOrderId: orderId,
    allowLegacyPoll: Boolean(orderId || shouldDownload)
  });
}

/**
 * Recovery: called on app start/resume.
 * If the user paid but the app didn't verify (e.g. they manually closed the
 * Chrome Custom Tab), localStorage holds the pending orderId. Re-verify it.
 */
export async function checkPendingPaymentOnResume() {
  const pendingOrderId = localStorage.getItem('sw_pending_order_id');
  if (!pendingOrderId) return;

  logger.info('Pending payment found on resume — re-verifying', { pendingOrderId });
  showToast('info', 'Verifying Payment...', 'We found a pending payment. Checking status now...');

  await resolveAuthAndRun({
    onUser: async () => {
      verifyPaymentWithBackoff(pendingOrderId);
    },
    onNoAuth: async () => {
      showToast('warning', 'Sign In Required', 'Please sign in to recover your payment.');
    },
    fallbackOrderId: pendingOrderId,
    allowLegacyPoll: true
  });
}

/**
 * Reset payment state to allow testing checkout or paying for a fresh Will
 */
export function resetPaymentState() {
  window.isPaymentUnlocked = false;
  const prePaymentState = document.getElementById('prePaymentState');
  const postPaymentState = document.getElementById('postPaymentState');
  if (prePaymentState) prePaymentState.classList.remove('hidden');
  if (postPaymentState) postPaymentState.classList.add('hidden');

  try {
    sessionStorage.removeItem('sw_session_paid_order');
    localStorage.removeItem('sw_is_paid');
    localStorage.removeItem('sw_last_paid_order_id');
    localStorage.removeItem('sw_pending_order_id');
    if (window.currentUser && window.currentUser.uid) {
      localStorage.removeItem('sw_paid_order_' + window.currentUser.uid);
    }
  } catch (e) {}

  resetPayNowBtn();
  showToast('info', 'Payment State Reset', 'You can now proceed to pay for a new Will.');
}

// Global window attachments
window.createCashfreeOrderSession = createCashfreeOrderSession;
window.verifyPaymentWithBackoff = verifyPaymentWithBackoff;
window.checkPendingPaymentOnResume = checkPendingPaymentOnResume;
window.checkExistingPaidOrder = checkExistingPaidOrder;
window.resetPaymentState = resetPaymentState;
window.unlockPostPaymentUI = unlockPostPaymentUI;
