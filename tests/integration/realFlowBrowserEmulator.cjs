#!/usr/bin/env node
'use strict';

/**
 * SmartWill India — Real-Flow Browser Emulator E2E Test (Step 1 -> Sandbox Pay -> PDF Download)
 *
 * Uses:
 *  - REAL Firebase Auth, Firestore, and Storage emulators (smartwill-india-dev)
 *  - REAL built frontend served from dist/ in headless Chromium (Playwright)
 *  - REAL server handlers: api/evaluate-legal.js, api/create-order.js,
 *    api/verify-payment.js, api/generate-pdf.js
 *  - ZERO faked legal answers, ZERO direct app-state/window.currentUser injection
 *  - ONLY external boundaries are stubbed:
 *      (1) Cashfree external HTTP API (create-order POST & verify-payment GET)
 *      (2) Cashfree external browser SDK redirect simulation (window.Cashfree)
 *      (3) api.postalpincode.in external postal lookup
 *  - Firebase JS SDK is pointed at the local Auth & Firestore emulators via useEmulator().
 *
 * Run via:
 *   npx firebase emulators:exec --project smartwill-india-dev --only auth,firestore,storage "node tests/integration/realFlowBrowserEmulator.cjs"
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const admin = require('firebase-admin');
const { chromium } = require('@playwright/test');
const { initIsolatedEmulatorAdmin } = require('./_emulatorGuard.cjs');

const REPO_ROOT = path.resolve(__dirname, '../..');
const DIST_DIR = path.join(REPO_ROOT, 'dist');
const RENDERER_PATH = path.join(REPO_ROOT, 'js', 'services', 'pdfEnglish.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.map': 'application/json'
};

function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',') + '}';
}

function makeVercelRes(nodeRes) {
  let statusCode = 200;
  let capturedBody = null;
  const wrapped = {
    setHeader(k, v) { nodeRes.setHeader(k, v); return wrapped; },
    getHeader(k) { return nodeRes.getHeader(k); },
    status(code) { statusCode = code; nodeRes.statusCode = code; return wrapped; },
    json(obj) {
      capturedBody = obj;
      if (!nodeRes.getHeader('Content-Type')) {
        nodeRes.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      nodeRes.statusCode = statusCode;
      nodeRes.end(JSON.stringify(obj));
      return wrapped;
    },
    send(payload) {
      if (Buffer.isBuffer(payload) || payload instanceof Uint8Array) {
        const buf = Buffer.from(payload);
        capturedBody = { _bytes: buf.length };
        nodeRes.statusCode = statusCode;
        nodeRes.end(buf);
      } else if (typeof payload === 'object' && payload !== null) {
        return wrapped.json(payload);
      } else {
        capturedBody = payload;
        nodeRes.statusCode = statusCode;
        nodeRes.end(String(payload ?? ''));
      }
      return wrapped;
    },
    end(payload) {
      nodeRes.statusCode = statusCode;
      if (payload !== undefined) nodeRes.end(payload);
      else nodeRes.end();
      return wrapped;
    },
    get _statusCode() { return statusCode; },
    get _capturedBody() { return capturedBody; }
  };
  return wrapped;
}

function readJsonBody(nodeReq) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    nodeReq.on('data', (c) => chunks.push(c));
    nodeReq.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
    nodeReq.on('error', reject);
  });
}

async function seedEmulatorGovernance(db) {
  const v2Secret = crypto.randomBytes(32).toString('hex');
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = v2Secret;
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEYS = JSON.stringify({
    v2: { secret: v2Secret, status: 'ACTIVE_SIGN_AND_VERIFY' }
  });
  process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = String(365 * 24 * 60 * 60 * 1000);
  await db.collection('evidenceSigningKeys').doc('v2').set({ status: 'ACTIVE_SIGN_AND_VERIFY' });

  const rendererBytes = fs.readFileSync(RENDERER_PATH);
  const rendererSha256 = crypto.createHash('sha256').update(rendererBytes).digest('hex').toLowerCase();
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPemEscaped = publicKey.export({ type: 'spki', format: 'pem' }).trim().replace(/\r?\n/g, '\\n');

  const approvalId = 'APR_EMU_REAL_FLOW_01';
  const keyId = 'KEY_EMU_REAL_FLOW_01';
  const nowIso = new Date().toISOString();
  const validFrom = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const validUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const approval = {
    approvalId,
    approvedByLegal: true,
    approvedByProduct: true,
    keyAlgorithm: 'Ed25519',
    keyId,
    legalSignOff: {
      approved: true,
      approverUid: 'fake_emu_legal_uid',
      approverName: 'FAKE EMU TEST LEGAL COUNSEL',
      barEnrollmentNumber: 'TEST/0001/2026',
      writtenOpinionRef: 'EMU-TEST-OPINION-01',
      writtenOpinionSha256: crypto.createHash('sha256').update('EMU-TEST-OPINION-01').digest('hex'),
      approvedAt: nowIso
    },
    permittedRegimes: ['CHRISTIAN_CIVIL', 'HINDU', 'MUSLIM_SHARIAT_SEC3', 'MUSLIM_SHIA', 'MUSLIM_SUNNI', 'PARSI'],
    productSignOff: {
      approved: true,
      approverUid: 'fake_emu_product_uid',
      approverName: 'FAKE EMU TEST PRODUCT OWNER',
      approverRole: 'PRODUCT_OWNER',
      releaseChecklistRef: 'EMU-TEST-CHECKLIST-01',
      releaseChecklistSha256: crypto.createHash('sha256').update('EMU-TEST-CHECKLIST-01').digest('hex'),
      approvedAt: nowIso
    },
    rendererModule: 'js/services/pdfEnglish.js',
    rendererSha256,
    scope: 'NON_GOA_ENGLISH_SERVER_ISSUANCE',
    status: 'ACTIVE',
    validFrom,
    validUntil
  };
  approval.signature = crypto.sign(null, Buffer.from(canonicalJson(approval), 'utf8'), privateKey).toString('hex');
  await db.collection('releaseApprovals').doc(approvalId).set(approval);

  process.env.SMARTWILL_ROI_SELF_DECL_ENABLED = 'true';
  process.env.SMARTWILL_NON_GOA_ENGLISH_RELEASE_APPROVED = 'true';
  process.env.SMARTWILL_NON_GOA_RELEASE_APPROVAL_ID = approvalId;
  process.env.SMARTWILL_NON_GOA_ENGLISH_RENDERER_SHA256 = rendererSha256;
  process.env.SMARTWILL_NON_GOA_RELEASE_KEY_ID = keyId;
  process.env.SMARTWILL_NON_GOA_RELEASE_PUBLIC_KEY = pubPemEscaped;
  process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_UID = 'fake_emu_legal_uid';
  process.env.SMARTWILL_NON_GOA_RELEASE_LEGAL_BAR = 'TEST/0001/2026';
  process.env.SMARTWILL_NON_GOA_RELEASE_PRODUCT_UID = 'fake_emu_product_uid';

  process.env.CASHFREE_CLIENT_ID = 'TEST_EMU_CLIENT_01';
  process.env.CASHFREE_SECRET_KEY = 'TEST_EMU_SECRET_01';
  process.env.CASHFREE_BASE_URL = 'https://sandbox.cashfree.com';

  return { rendererSha256, approvalId };
}

async function main() {
  console.log('=== Real-Flow Browser Emulator Test (Step 1 -> Asset Reset -> Re-confirm -> Sandbox Pay -> PDF) ===');
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error('dist/ not found. Run npm run build first.');
  }

  const { projectId, configuredServices, db } = initIsolatedEmulatorAdmin(admin, process.env, {
    requiredServices: ['auth', 'firestore', 'storage']
  });
  const authHostPort = configuredServices.auth;
  const firestoreHostPort = configuredServices.firestore;
  const [fsHost, fsPortStr] = firestoreHostPort.split(':');
  const fsPort = Number(fsPortStr);

  await seedEmulatorGovernance(db);

  // Real production handlers (loaded AFTER env vars & emulator admin init)
  const evaluateLegalHandler = require('../../api/evaluate-legal.js');
  const createOrderHandler = require('../../api/create-order.js');
  const verifyPaymentHandler = require('../../api/verify-payment.js');
  const generatePdfHandler = require('../../api/generate-pdf.js');

  // External Cashfree gateway stub ONLY (records orders created by real create-order handler)
  const cashfreeOrders = new Map();
  const apiLog = [];
  let lastOrderId = null;

  const cashfreeStubFetch = async (url, init = {}) => {
    const urlStr = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (urlStr === 'https://sandbox.cashfree.com/pg/orders' && method === 'POST') {
      const payload = JSON.parse(String(init.body || '{}'));
      const orderId = payload.order_id;
      const sessionId = `session_emu_${orderId}`;
      cashfreeOrders.set(orderId, {
        order_id: orderId,
        order_amount: Number(payload.order_amount),
        order_currency: payload.order_currency || 'INR',
        customer_details: { customer_id: payload.customer_details?.customer_id },
        order_status: 'PAID' // Simulated completed sandbox checkout when browser redirects back
      });
      lastOrderId = orderId;
      return new Response(JSON.stringify({
        order_id: orderId,
        payment_session_id: sessionId,
        order_status: 'ACTIVE'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    const getMatch = /^https:\/\/sandbox\.cashfree\.com\/pg\/orders\/([^/?#]+)$/.exec(urlStr);
    if (getMatch && method === 'GET') {
      const orderId = decodeURIComponent(getMatch[1]);
      const stored = cashfreeOrders.get(orderId);
      if (!stored) {
        return new Response(JSON.stringify({ message: 'Order not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify(stored), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    throw new Error(`Unexpected external fetch call in Cashfree stub: ${method} ${urlStr}`);
  };

  let serverPort = 0;
  const server = http.createServer(async (nodeReq, nodeRes) => {
    try {
      const parsedUrl = new URL(nodeReq.url, `http://127.0.0.1:${serverPort}`);
      const pathname = parsedUrl.pathname;

      if (pathname === '/api/public-firebase-config' && nodeReq.method === 'GET') {
        nodeRes.setHeader('Content-Type', 'application/json; charset=utf-8');
        nodeRes.end(JSON.stringify({
          apiKey: 'AIzaSyFakeEmuKey0000000000000000000000',
          authDomain: `${projectId}.firebaseapp.com`,
          projectId,
          storageBucket: `${projectId}.appspot.com`,
          messagingSenderId: '123456789012',
          appId: '1:123456789012:web:emu123456'
        }));
        return;
      }

      if (pathname.startsWith('/api/')) {
        const body = nodeReq.method === 'POST' ? await readJsonBody(nodeReq) : {};
        nodeReq.body = body;
        nodeReq.query = Object.fromEntries(parsedUrl.searchParams.entries());
        const vRes = makeVercelRes(nodeRes);

        if (pathname === '/api/evaluate-legal') {
          await evaluateLegalHandler(nodeReq, vRes);
        } else if (pathname === '/api/create-order') {
          await createOrderHandler(nodeReq, vRes, { fetch: cashfreeStubFetch });
        } else if (pathname === '/api/verify-payment') {
          await verifyPaymentHandler(nodeReq, vRes, {
            fetch: cashfreeStubFetch,
            sendTransactionEmail: async () => ({ skipped: true, reason: 'EMU_TEST' })
          });
        } else if (pathname === '/api/generate-pdf') {
          await generatePdfHandler(nodeReq, vRes);
        } else {
          vRes.status(404).json({ error: `Unhandled API path: ${pathname}` });
        }

        const cb = vRes._capturedBody;
        const summary = {
          path: pathname,
          status: vRes._statusCode,
          code: cb && typeof cb === 'object' ? (cb.blockerCode || cb.code || cb.error || null) : null,
          message: cb && typeof cb === 'object' ? (cb.message || null) : null,
          canGenerateWill: cb && typeof cb === 'object' ? cb.canGenerateWill : undefined,
          bytes: cb && typeof cb === 'object' ? cb._bytes : undefined
        };
        apiLog.push(summary);
        console.log('[API]', JSON.stringify(summary));
        return;
      }

      // Static file server from dist/
      const relPath = pathname === '/' ? '/index.html' : (pathname === '/app' ? '/app.html' : pathname);
      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(DIST_DIR, safePath);
      if (!fs.existsSync(filePath) && !path.extname(filePath) && fs.existsSync(`${filePath}.html`)) {
        filePath = `${filePath}.html`;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        nodeRes.statusCode = 404;
        nodeRes.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      nodeRes.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
      fs.createReadStream(filePath).pipe(nodeRes);
    } catch (err) {
      console.error('[Server Error]', err);
      if (!nodeRes.headersSent) {
        nodeRes.statusCode = 500;
        nodeRes.setHeader('Content-Type', 'application/json');
        nodeRes.end(JSON.stringify({ error: err.message }));
      }
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverPort = server.address().port;
  const baseUrl = `http://127.0.0.1:${serverPort}`;
  process.env.ALLOWED_ORIGINS = `${baseUrl},http://localhost:${serverPort}`;
  console.log(`Server listening at ${baseUrl}`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
    if (msg.type() === 'warning' && msg.text().includes('Stale in-flight')) {
      console.log('[Browser WARN]', msg.text());
    }
    if (msg.type() === 'log' && msg.text().includes('Applying newer remote draft')) {
      console.log('[Browser INFO]', msg.text());
    }
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  try {
    // Only external postal lookup & external Cashfree browser SDK script stubbed in network routing
    await page.route('https://sdk.cashfree.com/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: `window.Cashfree = function CashfreeStub(cfg) {
          if (!cfg || cfg.mode !== 'sandbox') throw new Error('Expected sandbox mode, received: ' + (cfg && cfg.mode));
          return {
            checkout: async ({ paymentSessionId }) => {
              const m = /^session_emu_(.+)$/.exec(String(paymentSessionId || ''));
              if (!m) return { error: { message: 'Invalid stub session id' } };
              window.location.href = ${JSON.stringify(baseUrl)} + '/app.html?order_id=' + encodeURIComponent(m[1]);
              return { redirect: true };
            }
          };
        };`
      });
    });
    await page.route('https://api.postalpincode.in/pincode/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{
          Status: 'Success',
          PostOffice: [{ District: 'Hyderabad', State: 'Telangana' }]
        }])
      });
    });

    // Only connect Google Firebase JS SDK to local emulators + stub external window.Cashfree checkout redirect
    await page.addInitScript(({ authUrl, fsHostVal, fsPortVal, origin }) => {
      let _fb = undefined;
      Object.defineProperty(window, 'firebase', {
        configurable: true,
        enumerable: true,
        get() { return _fb; },
        set(val) {
          _fb = val;
          if (val && typeof val.initializeApp === 'function' && !val.__emuPatched) {
            val.__emuPatched = true;
            const origInit = val.initializeApp.bind(val);
            val.initializeApp = function patchedInitApp(...args) {
              const app = origInit(...args);
              try {
                if (typeof val.auth === 'function') {
                  val.auth().useEmulator(authUrl, { disableWarnings: true });
                }
                if (typeof val.firestore === 'function') {
                  val.firestore().useEmulator(fsHostVal, fsPortVal);
                }
              } catch (e) {
                console.warn('Emulator hook notice:', e && e.message);
              }
              return app;
            };
          }
        }
      });

      // External Cashfree SDK stub: simulates sandbox checkout redirect back to /app.html?order_id=...
      window.Cashfree = function CashfreeStub(cfg) {
        if (!cfg || cfg.mode !== 'sandbox') {
          throw new Error(`Expected sandbox mode, received: ${cfg && cfg.mode}`);
        }
        return {
          checkout: async ({ paymentSessionId }) => {
            const match = /^session_emu_(.+)$/.exec(String(paymentSessionId || ''));
            if (!match) {
              return { error: { message: 'Invalid stub session id' } };
            }
            const realOrderId = match[1];
            window.location.href = `${origin}/app.html?order_id=${encodeURIComponent(realOrderId)}`;
            return { redirect: true };
          }
        };
      };
    }, { authUrl: `http://${authHostPort}`, fsHostVal: fsHost, fsPortVal: fsPort, origin: baseUrl });

    // Pre-create a verified email test account in the REAL Firebase Auth Emulator
    // (or sign up through the UI; using the real Sign-In form tests the actual auth flow!)
    const testEmail = 'realflow.emu@example.com';
    const testPassword = 'TestPassword!2026';
    const userRecord = await admin.auth().createUser({
      email: testEmail,
      password: testPassword,
      displayName: 'Test User Preview',
      emailVerified: true
    });
    console.log(`Created emulator Auth user: ${userRecord.uid}`);

    // 1. Open app.html & sign in through the real Auth Modal
    await page.goto(`${baseUrl}/app.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#step1.active');

    await page.evaluate(() => {
      if (typeof window.openAuthModal === 'function') window.openAuthModal('signin');
    });
    await page.waitForSelector('#authModal:not(.hidden)');
    await page.fill('#signinEmail', testEmail);
    await page.fill('#signinPassword', testPassword);
    await page.click('#formSignin button[type="submit"]');
    await page.waitForSelector('#authModal', { state: 'hidden', timeout: 15000 });
    await page.waitForFunction(() => Boolean(window.currentUser && window.currentUser.uid), { timeout: 15000 });
    console.log('Signed in via real Auth Emulator UI.');

    // 2. STEP 1: Fill real Personal details + all 6 ROI questions = NO (NO checkbox on Step 1)
    await page.check('#dpdpConsentCheckbox');
    await page.fill('#fullName', 'Test User Preview');
    const fatherEl = page.locator('#fatherName');
    if (await fatherEl.count()) await fatherEl.fill('Test Father');
    await page.selectOption('#dob_day', '01');
    await page.selectOption('#dob_month', '01');
    await page.selectOption('#dob_year', '1985');
    await page.selectOption('#gender', 'Male');
    await page.selectOption('#religion', 'Hindu');
    await page.selectOption('#govtIdType', 'Aadhaar Card');
    await page.fill('#govtIdDigits', '1234');
    await page.selectOption('#isSpecialMarriageAct', 'NO');
    await page.fill('#phone', '9876543210');
    await page.fill('#email', testEmail);
    await page.fill('#addressLine1', '12-3-456 Test Colony, Banjara Hills');
    await page.fill('#addressPincode', '500034');
    await page.click('#btnVerifyPincode');
    await page.waitForFunction(() => (document.getElementById('pincodeStatusBadge')?.textContent || '').includes('Verified'));
    await page.fill('#addressCity', 'Hyderabad');
    await page.fill('#addressState', 'Telangana');
    await page.fill('#stage4PlaceOfBirth', 'Hyderabad, Telangana');
    await page.fill('#stage4MotherName', 'Test Mother');
    await page.fill('#stage4Occupation', 'Software Engineer');
    await page.selectOption('#stage4MaritalStatus', 'MARRIED');

    const roiStep1 = page.locator('#roiSelfDeclarationSection');
    assert.equal(await roiStep1.locator('fieldset[data-roi-question]').count(), 6, 'Step 1 must have 6 ROI questions');
    assert.equal(await roiStep1.locator('#roiSelfDeclConfirmCheckbox').count(), 0, 'Step 1 must NOT have ack checkbox');
    const noRadios = roiStep1.locator('input[type="radio"][value="NO"]');
    for (let i = 0; i < 6; i += 1) {
      await noRadios.nth(i).check();
    }

    await page.click('#nextBtn');
    await page.waitForSelector('#step2.active');
    console.log('Step 1 -> Step 2 OK');

    // 3. STEP 2: Fill Asset #1 (Bank Account)
    await page.locator('.asset-subfield[data-field="bankName"]').first().fill('State Bank of India');
    await page.locator('.asset-subfield[data-field="last4"]').first().fill('4589');
    await page.locator('.asset-subfield[data-field="branch"]').first().fill('Banjara Hills, Hyderabad');
    await page.locator('.asset-val').first().fill('500000');

    await page.click('#nextBtn');
    await page.waitForSelector('#step3.active');
    console.log('Step 2 -> Step 3 OK');

    // 4. STEP 3: Fill Beneficiary #1 (Spouse) and leave Goa debts/gifts/collation UNSET
    await page.locator('.ben-name').first().fill('Test Spouse');
    await page.locator('.ben-rel').first().selectOption('Spouse');
    await page.locator('.ben-phone').first().fill('9876543211');

    // Wait for the background evaluate-legal triggered on Step 1->2 to complete
    // NOTE: waitForFunction predicate MUST be synchronous (a Promise object is always truthy!).
    await page.evaluate(async () => {
      window.__swEmuStore = await import('/js/state/store.js');
    });
    await page.waitForFunction(() => {
      const s = window.__swEmuStore?.getState?.();
      return s?.legalEvaluation?.roiSelfDeclarationEnabled === true &&
        s?.legalEvaluationLifecycle?.status !== 'pending';
    }, undefined, { timeout: 35000 });
    await page.click('#nextBtn');
    await page.waitForSelector('#step4.active', { timeout: 10000 }).catch(async () => {
      const toastText = await page.locator('.toast, .toast-item, .toast-message').allTextContents();
      const detailsOpen = await page.locator('#stage4GoaInheritanceDeclarations details').evaluate((el) => el.open).catch(() => null);
      const debugState = await page.evaluate(async () => {
        const s = (await import('/js/state/store.js')).getState();
        const roi = await import('/js/legal/roiSelfDeclaration.js');
        return {
          currentStep: s.currentStep,
          evalLifecycle: s.legalEvaluationLifecycle,
          serverFlagOn: s.legalEvaluation?.roiSelfDeclarationEnabled,
          isStale: s.legalEvaluation?.isStale,
          allNo: roi.areAllRoiAnswersNo(s.personal || {}),
          goaSignal: roi.detectGoaDamanDiuSignals(s.personal || {}, s)
        };
      }).catch((e) => ({ err: e.message }));
      throw new Error(`BLOCKER_STEP3: Failed to advance past Step 3 without Goa declarations. details.open=${detailsOpen}; toast=${JSON.stringify(toastText)}; debug=${JSON.stringify(debugState)}; apiLog=${JSON.stringify(apiLog)}; consoleErrors=${JSON.stringify(consoleErrors)}`);
    });
    console.log('Step 3 -> Step 4 OK (Goa debts/gifts/collation exempted via real server flag!)');

    // 5. STEP 4: Allocate 100% for Asset #1 + 100% for Residuary
    await page.locator('.allocation-card button:has-text("Split Equally")').first().click();
    await page.click('#btnResiduarySplitEqual');
    await page.click('#nextBtn');
    await page.waitForSelector('#step5.active');
    console.log('Step 4 -> Step 5 OK');

    // 6. STEP 5: Fill Executor, willExecutionDate, willExecutionPlace, check ROI ack + confirmCheckbox
    await page.fill('#executorName', 'Test Executor');
    await page.selectOption('#executorRelation', 'Brother');
    await page.fill('#willExecutionDate', '2026-12-20');
    await page.fill('#willExecutionPlace', 'Hyderabad, Telangana');
    await page.fill('#witness1Name', 'Dr. Ashok Mehta');
    await page.fill('#witness1Address', 'Road No 2, Banjara Hills, Hyderabad');
    await page.fill('#witness2Name', 'Suresh Nambiar');
    await page.fill('#witness2Address', 'High Court Road, Secunderabad');
    const step5AckCb = page.locator('#roiStep5AckSection #roiSelfDeclConfirmCheckbox');
    assert.equal(await step5AckCb.isChecked(), false, 'Step 5 ROI ack checkbox must start unchecked');
    await step5AckCb.check();
    await page.check('#confirmCheckbox');
    console.log('Step 5 initial confirmation checked.');

    // 7. Required reset test: go back to Step 2, add Asset #2, allocate on Step 4, return to Step 5
    await page.click('#prevBtn'); // 4
    await page.waitForSelector('#step4.active');
    await page.click('#prevBtn'); // 3
    await page.waitForSelector('#step3.active');
    await page.click('#prevBtn'); // 2
    await page.waitForSelector('#step2.active');

    await page.click('#addAssetBtn');
    const assetTypes = page.locator('select.asset-type');
    await assetTypes.nth(1).selectOption('Property / Land');
    await page.locator('.asset-subfield[data-field="unitNo"]').last().fill('Plot 42');
    await page.locator('.asset-subfield[data-field="locality"]').last().fill('Jubilee Hills');
    await page.locator('.asset-subfield[data-field="city"]').last().fill('Hyderabad');
    await page.locator('.asset-subfield[data-field="surveyNo"]').last().fill('Survey No. 42/A');
    await page.locator('.asset-subfield[data-field="titleDocType"]').last().selectOption('REGISTERED_SALE_DEED');
    await page.locator('.asset-subfield[data-field="registrationNumber"]').last().fill('DOC-2021-4567');
    await page.locator('.asset-subfield[data-field="subRegistrarOffice"]').last().fill('SRO Banjara Hills, Hyderabad');
    await page.locator('.asset-subfield[data-field="registrationDate"]').last().fill('2021-06-15');
    await page.locator('.asset-val').nth(1).fill('2000000');

    await page.click('#nextBtn'); // 3
    await page.waitForSelector('#step3.active');
    await page.click('#nextBtn'); // 4
    await page.waitForSelector('#step4.active');
    const splitBtns = page.locator('.allocation-card button:has-text("Split Equally")');
    const splitCount = await splitBtns.count();
    for (let i = 0; i < splitCount; i += 1) {
      await splitBtns.nth(i).click();
    }
    await page.click('#nextBtn'); // 5
    await page.waitForSelector('#step5.active');

    // Assert reset message & unchecked box on Step 5
    assert.equal(await step5AckCb.isChecked(), false, 'ROI ack checkbox MUST be unticked after adding Asset #2');
    const invNotice = page.locator('#roiInvalidatedNotice');
    assert.equal(await invNotice.isVisible(), true, '#roiInvalidatedNotice MUST be visible after adding Asset #2');
    assert.equal(await invNotice.locator('a').count() > 0, true, '#roiInvalidatedNotice MUST include a link to Step 1');
    console.log('Asset-added reset notice & unchecked checkbox VERIFIED.');

    // Re-confirm on Step 5 and advance to Step 6
    await step5AckCb.check();
    await page.check('#confirmCheckbox');
    await page.click('#nextBtn');
    await page.waitForSelector('#step6.active');
    console.log('Step 5 -> Step 6 OK');

    // 8. STEP 6: Real evaluate-legal runs; verify eligible + pre-payment ROI warning
    await page.waitForFunction(() => {
      const b = document.getElementById('prePaymentEligibilityBanner');
      const btn = document.getElementById('payNowBtn');
      return b && !b.classList.contains('hidden') && b.textContent.trim().length > 0 && btn && !btn.disabled;
    }, undefined, { timeout: 30000 });
    const bannerText = await page.locator('#prePaymentEligibilityBanner').textContent();
    if (!bannerText.includes('Legal Eligibility Verified')) {
      throw new Error(`BLOCKER_STEP6_ELIGIBILITY: ${bannerText.trim()} | apiLog=${JSON.stringify(apiLog)}`);
    }
    assert.ok(bannerText.includes('not been independently verified'), 'Pre-payment ROI warning must appear on Step 6 screen');
    console.log('Step 6 real evaluate-legal eligibility VERIFIED.');

    // 9. Pay via real /api/create-order -> stubbed Cashfree sandbox redirect -> real /api/verify-payment
    await page.click('#payNowBtn');
    await page.waitForSelector('#postPaymentState:not(.hidden)', { timeout: 25000 });
    assert.ok(lastOrderId, 'Expected real create-order to produce an orderId');
    const postTitleAfterRedirect = (await page.locator('#postPaymentTitle').textContent() || '').trim();
    const postDiag = await page.evaluate(async () => {
      const s = window.__swEmuStore?.getState?.() || (await import('/js/state/store.js')).getState();
      return {
        isStale: s?.legalEvaluation?.isStale,
        lifecycle: s?.legalEvaluationLifecycle,
        evalId: s?.legalEvaluation?.evaluationId,
        evalWillId: s?.legalEvaluation?.willId,
        evalOrderId: s?.legalEvaluation?.orderId,
        paidOrderId: s?.paidOrderId,
        localEvalExists: Boolean(s?.legalEvaluation)
      };
    });
    assert.ok(/Payment Confirmed|Payment Successful/i.test(postTitleAfterRedirect), `Expected non-scary post-redirect title, got: ${postTitleAfterRedirect} | diag=${JSON.stringify(postDiag)}`);
    console.log(`Payment verified via real handlers for order ${lastOrderId} (title="${postTitleAfterRedirect}")`);

    // 10. Download PDF via real /api/generate-pdf
    const downloadPromise = page.waitForEvent('download', { timeout: 25000 });
    await page.click('#downloadPdfBtn');
    const download = await downloadPromise;
    const dlPath = await download.path();
    const pdfBuf = fs.readFileSync(dlPath);
    const pdfLatin = pdfBuf.toString('latin1');
    const inflatedChunks = [pdfLatin];
    let scanIdx = 0;
    while (scanIdx < pdfLatin.length) {
      const s = pdfLatin.indexOf('stream', scanIdx);
      if (s === -1) break;
      let d = s + 6;
      if (pdfLatin[d] === '\r' && pdfLatin[d + 1] === '\n') d += 2;
      else if (pdfLatin[d] === '\n') d += 1;
      const e = pdfLatin.indexOf('endstream', d);
      if (e === -1) break;
      try { inflatedChunks.push(zlib.inflateSync(pdfBuf.subarray(d, e)).toString('latin1')); } catch {}
      scanIdx = e + 9;
    }
    const pdfText = inflatedChunks.join('\n');
    assert.ok(pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-', 'Downloaded file must start with %PDF-');
    assert.ok(pdfLatin.includes('%%EOF'), 'Downloaded PDF must contain %%EOF');
    assert.ok(!/\[object\s+object\]/i.test(pdfText), 'Downloaded PDF must contain zero [OBJECT OBJECT] headings');
    assert.ok(pdfText.includes('SECTION I:'), 'Downloaded PDF must include proper SECTION I: heading');
    assert.ok(pdfText.includes('ATTESTATION BY TWO WITNESSES'), 'Downloaded PDF must include attestation header');
    assert.ok(pdfText.includes('Test Executor'), 'Downloaded PDF must include Test Executor (Bug B)');
    assert.ok(pdfText.includes('Dr. Ashok Mehta'), 'Downloaded PDF must contain Witness 1 name');
    assert.ok(pdfText.includes('Suresh Nambiar'), 'Downloaded PDF must contain Witness 2 name');
    assert.ok(!pdfText.includes('RESIDUARY ALLOCATION NOT SPECIFIED'), 'PDF must not contain missing residuary placeholder');
    assert.ok(!/not been independently verified|different local succession law may apply/i.test(pdfText), 'PDF must not contain screen-only warning');
    const vaAfterDownload = (await page.locator('#versionAllowanceDisplay').textContent() || '').trim();
    assert.ok(vaAfterDownload.includes('Versions used: 1 of 3'), `Expected Versions used: 1 of 3 right after download, got: "${vaAfterDownload}"`);
    console.log(`PDF downloaded & validated: ${pdfBuf.length} bytes (${download.suggestedFilename()}); UI="${vaAfterDownload}"`);

    // 11. Verify Firestore emulator records
    const orderSnap = await db.collection('orders').doc(lastOrderId).get();
    assert.equal(orderSnap.exists, true);
    const orderData = orderSnap.data();
    assert.equal(orderData.status, 'PAID');
    assert.ok(Array.isArray(orderData.versionAllowance?.issuedSnapshotHashes), 'issuedSnapshotHashes array must exist');
    assert.equal(orderData.versionAllowance.issuedSnapshotHashes.length, 1);
    assert.ok(Array.isArray(orderData.versionAllowance?.issuedVersionKeys), 'issuedVersionKeys array must exist');
    assert.equal(orderData.versionAllowance.issuedVersionKeys.length, 1);
    console.log('Firestore emulator order verified:', {
      orderId: lastOrderId,
      status: orderData.status,
      issuedSnapshotHashesCount: orderData.versionAllowance.issuedSnapshotHashes.length,
      issuedVersionKeysCount: orderData.versionAllowance.issuedVersionKeys.length
    });
    console.log('REAL_FLOW_BROWSER_EMULATOR: PASS');
  } finally {
    await browser.close();
    server.close();
    if (consoleErrors.length) {
      console.log('[Browser Console Errors]', consoleErrors);
    }
  }
}

main().catch((err) => {
  console.error('REAL_FLOW_BROWSER_EMULATOR: FAIL');
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
