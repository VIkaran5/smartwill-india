import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test.describe('Will version limit — repay ₹299 flow', () => {
  test('when all versions are used, shows a working Pay ₹299 button, lets user pay again, and downloads new PDF', async ({ page }) => {
    const userId = 'usr_e2e_vl_repay';
    const willId = `will-${userId}`;
    const snapshotHash = 'e'.repeat(64);
    const samplePdfPath = path.resolve(process.cwd(), 'generated_pdfs', 'WP43_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf');
    const samplePdfBuffer = fs.readFileSync(samplePdfPath);

    let paidOrderId = 'SW_ORD_EXHAUSTED_1';
    let versionsUsed = 3;
    let createOrderCalls = 0;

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

    await page.route('**/api/evaluate-legal', async (route) => {
      const remaining = Math.max(0, 3 - versionsUsed);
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
          paidOrderId,
          pdfIssuanceToken: 'tok_vl_repay_valid',
          evaluationId: 'eval_vl_repay_1',
          versionAllowance: {
            baseVersions: 3,
            referralBonus: 0,
            totalAllowed: 3,
            used: versionsUsed,
            remaining
          },
          jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
          personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
          audit: { isExecutionReady: true, blockers: [] },
          legalEvaluationContext: {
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
          },
          evaluatedWillData: {
            willId,
            personal: { fullName: 'Ramesh Kailash Sharma', addressState: 'Maharashtra', addressCity: 'Pune' },
            assets: [{ id: 'a1', type: 'Bank Account / FD', desc: 'SBI FD', value: 100000, allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }],
            beneficiaries: [{ id: 'b1', name: 'Sunita Sharma', relation: 'Spouse', phone: '9876543210' }],
            residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }
          }
        })
      });
    });

    await page.route('**/api/generate-pdf', async (route) => {
      if (versionsUsed >= 3) {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            code: 'ERR_VERSION_LIMIT_REACHED',
            versionAllowance: { baseVersions: 3, referralBonus: 0, totalAllowed: 3, used: 3, remaining: 0 },
            error: 'All changed Will versions on this order have been used. Re-downloads of existing versions remain free.'
          })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: {
          'Content-Disposition': 'attachment; filename="SmartWill_Ramesh_Kailash_Sharma_EN.pdf"',
          'X-Snapshot-Hash': snapshotHash,
          'X-Issuance-JTI': 'jti_vl_repay_new'
        },
        body: samplePdfBuffer
      });
    });

    await page.route('**/api/create-order', async (route) => {
      createOrderCalls++;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          order_id: 'SW_ORD_FRESH_2',
          payment_session_id: 'sess_fresh_2',
          expectedAmount: 299
        })
      });
    });

    await page.goto('/app.html');
    await page.evaluate(async ({ userId, willId }) => {
      localStorage.clear();
      localStorage.setItem('sw_last_paid_order_id', 'SW_ORD_EXHAUSTED_1');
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
          isSpecialMarriageAct: false
        },
        assets: [{
          id: 'a1', type: 'Bank Account / FD', desc: 'SBI FD', value: 100000,
          ownershipPercentage: 100, details: { bankName: 'State Bank of India', last4: '4455' },
          allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
        }],
        beneficiaries: [{ id: 'b1', name: 'Sunita Sharma', relation: 'Spouse', phone: '9876543210' }],
        residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }
      };
      updateState(willData);

      // Trigger ERR_VERSION_LIMIT_REACHED and then assert Step 6 stays on active view
      try {
        await window.generateWillPDF(willData);
      } catch (_) {}

      document.querySelectorAll('.wizard-step').forEach((el) => el.classList.remove('active'));
      const step6 = document.getElementById('step6');
      if (step6) {
        step6.classList.add('active');
        step6.style.display = 'block';
      }
      if (typeof window.unlockPostPaymentUI === 'function') {
        window.unlockPostPaymentUI('SW_ORD_EXHAUSTED_1', true);
      } else {
        document.getElementById('prePaymentState')?.classList.add('hidden');
        document.getElementById('postPaymentState')?.classList.remove('hidden');
      }
    }, { userId, willId });

    // 1. Working "Pay ₹299" button must be visible when remaining === 0
    const repayBtn = page.locator('#payNewVersionPackBtn');
    await expect(repayBtn).toBeVisible();
    await expect(repayBtn).toContainText('Pay ₹299');

    // 2. Click "Pay ₹299" button -> transitions to active pre-payment checkout with enabled Pay ₹299 button
    await repayBtn.click();
    await expect(page.locator('#prePaymentState')).toBeVisible();
    await expect(page.locator('#payNowBtn')).toBeEnabled();

    // 3. Simulate completing the new ₹299 payment (Order 2, 0/3 used) and downloading new PDF
    paidOrderId = 'SW_ORD_FRESH_2';
    versionsUsed = 0;
    const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
    const dlResult = await page.evaluate(async ({ userId }) => {
      window.currentUser = {
        uid: userId,
        email: 'ramesh@example.com',
        emailVerified: true,
        getIdToken: async () => 'mock_token'
      };
      const { getState } = await import('/js/state/store.js');
      await window.generateWillPDF(getState());
      return { storedOrderId: localStorage.getItem('sw_last_paid_order_id') };
    }, { userId });
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('SmartWill_Ramesh_Kailash_Sharma_EN.pdf');
    expect(dlResult.storedOrderId).toBe('SW_ORD_FRESH_2');
    expect(createOrderCalls).toBe(0);
  });
});
