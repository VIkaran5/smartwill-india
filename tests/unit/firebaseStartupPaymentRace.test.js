/**
 * tests/unit/firebaseStartupPaymentRace.test.js
 *
 * Regression tests for the non-production Firebase startup race where
 * initAuthService() yields on async GET /api/public-firebase-config before
 * window.firebase.initializeApp(), while initPaymentService() previously called
 * window.firebase.auth() synchronously inside bindEvents(), throwing app-compat/no-app
 * and aborting Step 1 DOM listener attachment.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { bindEvents } from '../../js/events/bindings.js';
import {
  initAuthService,
  ensureFirebaseAuthReady,
  _resetAuthServiceForTesting
} from '../../js/services/auth.js';
import { initPaymentService, checkPendingPaymentOnResume } from '../../js/services/payment.js';
import { resetState } from '../../js/state/store.js';

const VALID_STAGING_CONFIG = {
  apiKey: 'AIzaSyStagingKeyForStartupRaceTest123',
  authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
  projectId: 'smartwill-india-staging-65a7f',
  storageBucket: 'smartwill-india-staging-65a7f.firebasestorage.app',
  messagingSenderId: '1234567890',
  appId: '1:1234567890:web:staging123'
};

function createAppCompatMockFirebase({ onAuthUser = null, onAuthChangeSpy = null } = {}) {
  const apps = [];
  const authInstance = {
    currentUser: onAuthUser,
    getRedirectResult: vi.fn().mockResolvedValue(null),
    onAuthStateChanged: vi.fn((cb) => {
      if (onAuthChangeSpy) onAuthChangeSpy(cb);
      Promise.resolve().then(() => cb(onAuthUser));
      return vi.fn();
    })
  };

  const firebaseMock = {
    apps,
    initializeApp: vi.fn((cfg) => {
      const app = { name: '[DEFAULT]', options: { ...cfg } };
      apps.push(app);
      return app;
    }),
    app: vi.fn(() => {
      if (apps.length === 0) {
        const err = new Error("Firebase: No Firebase App '[DEFAULT]' has been created - call initializeApp() first (app-compat/no-app).");
        err.code = 'app-compat/no-app';
        throw err;
      }
      return apps[0];
    }),
    auth: vi.fn(() => {
      if (apps.length === 0) {
        const err = new Error("Firebase: No Firebase App '[DEFAULT]' has been created - call initializeApp() first (app-compat/no-app).");
        err.code = 'app-compat/no-app';
        throw err;
      }
      return authInstance;
    })
  };

  return { firebaseMock, authInstance };
}

function flushMicrotasksAndShortTimers() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

describe('Firebase Async Config Startup vs Payment Listener Race Regression', () => {
  const originalLocation = window.location;
  const originalFetch = global.fetch;

  beforeEach(() => {
    _resetAuthServiceForTesting();
    resetState();
    delete window.SMARTWILL_FIREBASE_CONFIG;
    delete window.firebase;
    delete window.currentUser;
    localStorage.clear();
    sessionStorage.clear();

    delete window.location;
    window.location = {
      hostname: 'smartwill-preview-race.vercel.app',
      pathname: '/app.html',
      search: '',
      hash: '',
      href: 'https://smartwill-preview-race.vercel.app/app.html'
    };

    document.body.innerHTML = `
      <div id="toast-container"></div>
      <div id="wizardContainer">
        <div id="step1" class="wizard-step active">
          <input id="addressPincode" value="403001" />
          <div id="pincodeStatusBadge" class="hidden"></div>
          <button id="btnVerifyPincode" type="button">Verify</button>
        </div>
        <div id="step2" class="wizard-step hidden">
          <div id="assetsContainer"></div>
          <button id="addAssetBtn" type="button">Add Asset</button>
        </div>
        <button id="nextBtn" type="button">Next</button>
        <button id="prevBtn" type="button">Back</button>
        <button id="payNowBtn" type="button">Pay Now</button>
      </div>
    `;
  });

  afterEach(() => {
    _resetAuthServiceForTesting();
    delete window.SMARTWILL_FIREBASE_CONFIG;
    delete window.firebase;
    delete window.currentUser;
    global.fetch = originalFetch;
    window.location = originalLocation;
    vi.restoreAllMocks();
  });

  it('deduplicates concurrent initAuthService() calls during async /api/public-firebase-config fetch', async () => {
    const { firebaseMock } = createAppCompatMockFirebase();
    window.firebase = firebaseMock;

    let resolveFetch;
    const deferredFetch = new Promise((res) => { resolveFetch = res; });
    global.fetch = vi.fn().mockImplementation((url) => {
      if (url === '/api/public-firebase-config') {
        return deferredFetch;
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    const p1 = initAuthService();
    const p2 = initAuthService();
    const p3 = ensureFirebaseAuthReady();

    expect(global.fetch).toHaveBeenCalledTimes(1);

    resolveFetch({
      ok: true,
      status: 200,
      json: async () => ({ ...VALID_STAGING_CONFIG })
    });

    const [, , ready] = await Promise.all([p1, p2, p3]);
    expect(ready).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(firebaseMock.initializeApp).toHaveBeenCalledTimes(1);
    expect(firebaseMock.apps).toHaveLength(1);
  });

  it('allows bindEvents() to attach Step 1 listeners synchronously while async config fetch initializes Firebase cleanly for payment.js', async () => {
    const onAuthChangeSpy = vi.fn();
    const { firebaseMock } = createAppCompatMockFirebase({ onAuthChangeSpy });
    window.firebase = firebaseMock;

    let resolveConfig;
    const configFetchPromise = new Promise((res) => { resolveConfig = res; });

    global.fetch = vi.fn().mockImplementation((url) => {
      if (url === '/api/public-firebase-config') {
        return configFetchPromise;
      }
      if (String(url).startsWith('https://api.postalpincode.in/pincode/')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [{ Status: 'Success', PostOffice: [{ District: 'North Goa', State: 'Goa' }] }]
        });
      }
      return Promise.reject(new Error(`Unexpected fetch URL: ${url}`));
    });

    // Must not throw app-compat/no-app synchronously even though firebase.apps is empty right now
    expect(() => bindEvents()).not.toThrow();

    // window.firebase.auth() must NOT have been called before apps[0] existed
    expect(firebaseMock.auth).not.toHaveBeenCalled();

    // Step 1 listeners (e.g. #btnVerifyPincode) must already work BEFORE Firebase config resolves
    document.getElementById('btnVerifyPincode').click();
    await flushMicrotasksAndShortTimers();

    expect(document.getElementById('pincodeStatusBadge').textContent).toContain('Verified');
    expect(document.getElementById('btnVerifyPincode').classList.contains('is-verified')).toBe(true);

    // Resolve async /api/public-firebase-config now
    resolveConfig({
      ok: true,
      status: 200,
      json: async () => ({ ...VALID_STAGING_CONFIG })
    });

    await flushMicrotasksAndShortTimers();

    expect(firebaseMock.initializeApp).toHaveBeenCalledTimes(1);
    expect(firebaseMock.apps).toHaveLength(1);
    // Called once by initAuthService() and once by waitForAuthThenCheckReturn() AFTER initializeApp()
    expect(firebaseMock.auth).toHaveBeenCalled();
    expect(onAuthChangeSpy).toHaveBeenCalled();
  });

  it('preserves fail-closed rejection and keeps DOM listeners operational when /api/public-firebase-config returns HTTP 500', async () => {
    const { firebaseMock } = createAppCompatMockFirebase();
    window.firebase = firebaseMock;
    delete window.location;
    window.location = {
      hostname: 'smartwill-preview-race.vercel.app',
      pathname: '/app.html',
      search: '?order_id=SW_ORD_TEST_500',
      hash: '',
      href: 'https://smartwill-preview-race.vercel.app/app.html?order_id=SW_ORD_TEST_500'
    };

    const verifyPaymentFetchCalls = [];
    global.fetch = vi.fn().mockImplementation((url) => {
      if (url === '/api/public-firebase-config') {
        return Promise.resolve({ ok: false, status: 500, statusText: 'Internal Server Error' });
      }
      if (String(url).includes('/api/verify-payment')) {
        verifyPaymentFetchCalls.push(url);
      }
      if (String(url).startsWith('https://api.postalpincode.in/pincode/')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [{ Status: 'Success', PostOffice: [{ District: 'North Goa', State: 'Goa' }] }]
        });
      }
      return Promise.reject(new Error(`Unexpected fetch URL: ${url}`));
    });

    expect(() => bindEvents()).not.toThrow();
    await flushMicrotasksAndShortTimers();

    // Fail-closed: app was never initialized, and firebase.auth() was never invoked uninitialized
    expect(firebaseMock.initializeApp).not.toHaveBeenCalled();
    expect(firebaseMock.auth).not.toHaveBeenCalled();
    expect(verifyPaymentFetchCalls).toHaveLength(0);

    // Step 1 UI buttons remain bound and functional
    document.getElementById('btnVerifyPincode').click();
    await flushMicrotasksAndShortTimers();
    expect(document.getElementById('pincodeStatusBadge').textContent).toContain('Verified');

    // Direct initAuthService() & ensureFirebaseAuthReady() continue to fail closed cleanly
    await expect(initAuthService()).rejects.toThrow(/ERR_CLIENT_CONFIG_FETCH_FAILED.*500/);
    expect(await ensureFirebaseAuthReady()).toBe(false);
  });

  it('recovers cleanly on sequential retry after transient fetch failure and guards checkPendingPaymentOnResume()', async () => {
    const { firebaseMock } = createAppCompatMockFirebase({ onAuthUser: null });
    window.firebase = firebaseMock;

    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Service Unavailable' })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ...VALID_STAGING_CONFIG }) });

    await expect(initAuthService()).rejects.toThrow(/ERR_CLIENT_CONFIG_FETCH_FAILED.*503/);
    expect(firebaseMock.apps).toHaveLength(0);

    // Reset simulated app state cleanly for checkPendingPaymentOnResume with pending order
    localStorage.setItem('sw_pending_order_id', 'SW_ORD_PENDING_RESUME_1');
    await expect(checkPendingPaymentOnResume()).resolves.toBeUndefined();

    await flushMicrotasksAndShortTimers();

    expect(firebaseMock.initializeApp).toHaveBeenCalledTimes(1);
    expect(firebaseMock.auth).toHaveBeenCalled();
    // Unauthenticated user on resume must prompt Sign In instead of verifying payment unauthenticated
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('supports initPaymentService() without throwing when app[0] already exists', async () => {
    const { firebaseMock } = createAppCompatMockFirebase();
    firebaseMock.initializeApp({ ...VALID_STAGING_CONFIG });
    window.firebase = firebaseMock;

    expect(() => initPaymentService()).not.toThrow();
    await flushMicrotasksAndShortTimers();
    expect(firebaseMock.auth).toHaveBeenCalled();
  });
});
