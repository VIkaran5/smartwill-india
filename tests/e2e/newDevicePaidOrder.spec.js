import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

function makeMockAuthContext(userId, willId, snapshotHash = 'mock-hash-nd') {
  return {
    claims: {
      purpose: 'LEGAL_EVALUATION',
      version: 3,
      userId,
      willId,
      snapshotHash,
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      expiresAt: Date.now() + 60 * 60 * 1000
    },
    signature: 'a'.repeat(64)
  };
}

async function runStep6RecoveryScenario(page, {
  initialStoredOrderId,
  serverPaidOrderId,
  expectPdfDownload = true,
  expectedEvalOrderIds = null
}) {
  const userId = 'usr_e2e_nd_101';
  const willId = `will-${userId}`;
  const snapshotHash = 'mock-hash-nd-recovery';
  const authContext = makeMockAuthContext(userId, willId, snapshotHash);
  const samplePdfPath = path.resolve(process.cwd(), 'generated_pdfs', 'WP43_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf');
  const samplePdfBuffer = fs.readFileSync(samplePdfPath);

  const seenEvalOrderIds = [];
  const seenPdfOrderIds = [];
  const seenEvalContexts = [];

  await page.route('**/api/public-firebase-config', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        apiKey: 'mock-api-key',
        authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
        projectId: 'smartwill-india-staging-65a7f',
        storageBucket: 'smartwill-india-staging-65a7f.appspot.com',
        messagingSenderId: '123456789',
        appId: '1:123456789:web:mock'
      })
    });
  });

  // Strict Option A server mock:
  // - If request sends an explicit orderId that doesn't match serverPaidOrderId -> return NO token & NO paidOrderId.
  // - If request omits orderId (null) -> return serverPaidOrderId & token (if user actually has one).
  await page.route('**/api/evaluate-legal', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    const reqOrderId = body.orderId ?? null;
    seenEvalOrderIds.push(reqOrderId);
    seenEvalContexts.push(body.legalEvaluationContext ?? body.willData?.personal?.authenticatedServerContext ?? null);
    const isMatchedOrder = Boolean(
      serverPaidOrderId &&
      (reqOrderId === null || reqOrderId === serverPaidOrderId)
    );
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        willId,
        canGenerateWill: true,
        nonGoaReleaseApproved: true,
        releaseStatus: 'ACTIVE',
        releaseGate: { nonGoaEnglishReleaseApproved: true, reasonCode: null },
        snapshotHash,
        paidOrderId: isMatchedOrder ? serverPaidOrderId : null,
        pdfIssuanceToken: isMatchedOrder ? 'tok_nd_valid_token' : null,
        evaluationId: `eval_nd_${seenEvalOrderIds.length}`,
        jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
        personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
        audit: { isExecutionReady: true, blockers: [] },
        legalEvaluationContext: authContext,
        evaluatedWillData: {
          willId,
          personal: {
            fullName: 'Ramesh Kailash Sharma',
            addressState: 'Maharashtra',
            addressCity: 'Pune'
          },
          assets: [{ id: 'a1', type: 'Bank Account / FD', desc: 'SBI FD', value: 100000, allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }],
          beneficiaries: [{ id: 'b1', name: 'Sunita Sharma', relation: 'Spouse', phone: '9876543210' }],
          residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }
        }
      })
    });
  });

  await page.route('**/api/generate-pdf', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    seenPdfOrderIds.push(body.orderId ?? null);
    await route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      headers: {
        'Content-Disposition': 'attachment; filename="SmartWill_Ramesh_Kailash_Sharma_EN.pdf"',
        'X-Snapshot-Hash': snapshotHash,
        'X-Issuance-JTI': 'jti_nd_test'
      },
      body: samplePdfBuffer
    });
  });

  await page.addInitScript(() => {
    window.__swAuthStateCount = 0;
    window.addEventListener('smartwill_auth_state_changed', () => {
      window.__swAuthStateCount += 1;
    });
  });

  await page.goto('/app.html');
  // Wait for real app-ready startup (initStore/UI + initial onAuthStateChanged) before setting mock auth & state
  // so Firebase's initial onAuthStateChanged(null) cannot overwrite window.currentUser mid-test.
  await page.waitForFunction(() =>
    window.__swAuthStateCount >= 1 &&
    typeof window.generateWillPDF === 'function' &&
    Boolean(document.getElementById('stage4PlaceOfBirth'))
  );
  const downloadPromise = expectPdfDownload ? page.waitForEvent('download', { timeout: 15000 }) : null;
  const result = await page.evaluate(async ({ initialStoredOrderId, userId, willId, authContext }) => {
    localStorage.clear();
    if (initialStoredOrderId) {
      localStorage.setItem('sw_last_paid_order_id', initialStoredOrderId);
    }
    window.currentUser = {
      uid: userId,
      email: 'ramesh@example.com',
      emailVerified: true,
      getIdToken: async () => 'mock_token'
    };
    globalThis.process = { versions: { node: '20.0.0' } };
    const { setCryptographicContextVerifier, setCryptographicTicketVerifier } = await import('/js/legal/evidenceValidator.js');
    setCryptographicContextVerifier((ctx) => ctx.claims);
    setCryptographicTicketVerifier(() => ({ isValid: true }));

    const { getState, updateState } = await import('/js/state/store.js');
    const willData = {
      ...getState(),
      willId,
      personal: {
        ...getState().personal,
        fullName: 'Ramesh Kailash Sharma',
        addressState: 'Maharashtra',
        addressCity: 'Pune',
        placeOfBirth: 'Delhi',
        fatherName: 'Kailash Sharma',
        motherName: 'Sunita Sharma',
        religion: 'Hindu',
        gender: 'Male',
        dob: '1976-08-15',
        maritalStatus: 'MARRIED',
        authenticatedServerContext: authContext
      },
      assets: [{
        id: 'a1',
        type: 'Bank Account / FD',
        desc: 'SBI FD',
        value: 100000,
        ownershipPercentage: 100,
        details: { bankName: 'State Bank of India', last4: '4455' },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      }],
      beneficiaries: [{ id: 'b1', name: 'Sunita Sharma', relation: 'Spouse', phone: '9876543210' }],
      residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }
    };
    updateState(willData);
    try {
      await window.generateWillPDF(willData);
      return { success: true, storedAfter: localStorage.getItem('sw_last_paid_order_id') };
    } catch (err) {
      return { success: false, error: err.message, storedAfter: localStorage.getItem('sw_last_paid_order_id') };
    }
  }, { initialStoredOrderId, userId, willId, authContext });

  if (expectedEvalOrderIds) {
    expect(seenEvalOrderIds, `No /api/evaluate-legal match; result=${JSON.stringify(result)}`).toEqual(expectedEvalOrderIds);
  }
  if (expectPdfDownload) {
    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('SmartWill_Ramesh_Kailash_Sharma_EN.pdf');
    expect(seenPdfOrderIds).toEqual([serverPaidOrderId]);
    expect(result.storedAfter).toBe(serverPaidOrderId);
    if (seenEvalContexts.length === 2) {
      expect(seenEvalContexts[1]).toBeNull();
    }
  } else {
    expect(result.success).toBe(false);
    expect(result.error).toContain('ERR_ISSUANCE_AUTHORIZATION_MISSING');
    expect(seenPdfOrderIds).toEqual([]);
    expect(result.storedAfter).toBeNull();
  }
}

test.describe('New-device Step 6 paid-order recovery (Option A)', () => {
  test('paid user with empty localStorage recovers server paidOrderId and downloads PDF', async ({ page }) => {
    await runStep6RecoveryScenario(page, {
      initialStoredOrderId: null,
      serverPaidOrderId: 'SW_ORD_RECOVERED_999',
      expectedEvalOrderIds: [null]
    });
  });

  test('paid user with stale localStorage orderId retries once without orderId, replaces cache, and downloads PDF', async ({ page }) => {
    await runStep6RecoveryScenario(page, {
      initialStoredOrderId: 'SW_ORD_STALE_OLD',
      serverPaidOrderId: 'SW_ORD_REAL_NEW',
      expectedEvalOrderIds: ['SW_ORD_STALE_OLD', null]
    });
  });

  test('user with stale localStorage orderId and NO paid order retries once, clears stale cache, and gets no download', async ({ page }) => {
    await runStep6RecoveryScenario(page, {
      initialStoredOrderId: 'SW_ORD_STALE_OLD',
      serverPaidOrderId: null,
      expectPdfDownload: false,
      expectedEvalOrderIds: ['SW_ORD_STALE_OLD', null]
    });
  });
});
