import { test, expect } from '@playwright/test';

async function setupOfflineMocks(page, district = 'Pune', state = 'Maharashtra') {
  await page.route('**/api/public-firebase-config', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        apiKey: 'AIzaSyFakeStagingTestKey1234567890abcdef',
        authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
        projectId: 'smartwill-india-staging-65a7f',
        appId: '1:123456789012:web:abcdef123456',
        messagingSenderId: '123456789012'
      })
    });
  });
  await page.route('https://api.postalpincode.in/pincode/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ Status: 'Success', PostOffice: [{ District: district, State: state }] }])
    });
  });
}

async function advanceToStep4(page, {
  addressLine1 = 'Flat 402, Royal Palms, Aundh',
  pincode = '411007',
  city = 'Pune',
  stateName = 'Maharashtra',
  pob = 'Pune, Maharashtra'
} = {}) {
  await page.goto('/app.html');
  await expect(page.locator('#step1')).toHaveClass(/active/);
  await page.evaluate(() => {
    const authSnapshot = { email: 'residuary.e2e@example.com', emailVerified: true };
    globalThis.__authVerificationSnapshotSpy = () => authSnapshot;
    globalThis.__reloadAuthUserSpy = async () => authSnapshot;
    window.currentUser = {
      uid: 'usr_e2e_residuary_101',
      email: 'residuary.e2e@example.com',
      emailVerified: true,
      getIdToken: async () => 'mock_firebase_id_token_residuary'
    };
  });

  await page.check('#dpdpConsentCheckbox');
  await page.fill('#fullName', 'Venkatesh Rao');
  await page.selectOption('#dob_day', '14');
  await page.selectOption('#dob_month', '05');
  await page.selectOption('#dob_year', '1980');
  await page.selectOption('#gender', 'Male');
  await page.selectOption('#religion', 'Hindu');
  await page.selectOption('#govtIdType', 'PAN Card');
  await page.selectOption('#isSpecialMarriageAct', 'NO');
  await page.fill('#govtIdDigits', '482F');
  await page.fill('#phone', '9876543210');
  await page.fill('#email', 'residuary.e2e@example.com');
  await page.fill('#addressLine1', addressLine1);
  await page.fill('#addressPincode', pincode);
  await page.click('#btnVerifyPincode');
  await expect(page.locator('#pincodeStatusBadge')).toContainText('Verified');
  await page.fill('#addressCity', city);
  await page.fill('#addressState', stateName);
  await page.fill('#stage4PlaceOfBirth', pob);
  await page.fill('#stage4MotherName', 'Lakshmi Rao');
  await page.fill('#stage4Occupation', 'Engineer');
  await page.selectOption('#stage4MaritalStatus', 'MARRIED');
  await page.click('#nextBtn');
  await expect(page.locator('#step2')).toHaveClass(/active/);

  await page.locator('.asset-subfield[data-field="bankName"]').first().fill('HDFC Bank');
  await page.locator('.asset-subfield[data-field="last4"]').first().fill('4321');
  await page.locator('.asset-val').first().fill('1500000');
  await page.click('#nextBtn');
  await expect(page.locator('#step3')).toHaveClass(/active/);

  await page.locator('.ben-name').first().fill('Anita Rao');
  await page.locator('.ben-rel').first().selectOption('Spouse');
  await page.locator('.ben-phone').first().fill('9876543211');
  await page.click('#addBeneficiaryBtn');
  await page.locator('.ben-name').nth(1).fill('Suresh Rao');
  await page.locator('.ben-rel').nth(1).selectOption('Son');
  await page.locator('.ben-phone').nth(1).fill('9876543212');

  await page.selectOption('#stage4DebtDeclaration', 'NONE');
  await page.selectOption('#stage4GiftDeclaration', 'NONE');
  await page.selectOption('#stage4CollationDeclaration', 'NONE');
  await page.click('#nextBtn');
  await expect(page.locator('#step4')).toHaveClass(/active/);
}

test.describe('SmartWill India — Residuary Estate Allocation UI', () => {
  test('Non-Goa: blocks missing/non-100%, supports Split Equally, Clear, 70/30, reload persistence, and Step 6 payload', async ({ page }) => {
    test.setTimeout(60000);
    await setupOfflineMocks(page, 'Pune', 'Maharashtra');
    await advanceToStep4(page);

    await page.locator('.allocation-card button:has-text("Split Equally")').first().click();
    await expect(page.locator('#residuaryAllocationCard')).toBeVisible();
    await expect(page.locator('#residuary-alloc-badge')).toContainText('0%');

    // Empty residuary blocks Step 4 progression
    await page.click('#nextBtn');
    await expect(page.locator('#step4')).toHaveClass(/active/);

    // Split Equally sets 50/50 -> 100%
    await page.click('#btnResiduarySplitEqual');
    await expect(page.locator('#residuary-alloc-badge')).toContainText('100%');

    // Clear resets to empty 0% and blocks progression again
    await page.click('#btnResiduaryClear');
    await expect(page.locator('#residuary-alloc-badge')).toContainText('0%');
    await page.click('#nextBtn');
    await expect(page.locator('#step4')).toHaveClass(/active/);

    // Set invalid 60/20 -> blocked
    const resInputs = page.locator('.residuary-pct-input');
    await resInputs.nth(0).fill('60');
    await resInputs.nth(1).fill('20');
    await expect(page.locator('#residuary-alloc-badge')).toContainText('80%');
    await page.click('#nextBtn');
    await expect(page.locator('#step4')).toHaveClass(/active/);

    // Set valid 70/30 with real typing -> measure last-key-to-saved latency & immediately reload
    await resInputs.nth(0).fill('');
    await resInputs.nth(0).pressSequentially('70');
    await resInputs.nth(1).fill('');
    await resInputs.nth(1).pressSequentially('30');
    await expect(page.locator('#residuary-alloc-badge')).toContainText('100%');

    const saveLatencyMs = await page.evaluate(async () => {
      const t0 = performance.now();
      const storage = await import('/js/state/storage.js');
      while (storage.hasPendingLocalDraftWrite()) {
        await new Promise((r) => setTimeout(r, 1));
      }
      const d = await storage.loadDraft('usr_e2e_residuary_101');
      const a = d?.residuary?.allocations || [];
      return {
        ms: Math.round((performance.now() - t0) * 100) / 100,
        step: d?.currentStep,
        p0: a[0]?.percentage,
        p1: a[1]?.percentage
      };
    });
    console.log(`[RESIDUARY_SAVE_LATENCY] project=${test.info().project.name} ${JSON.stringify(saveLatencyMs)}`);
    expect(saveLatencyMs.step).toBe(4);
    expect(saveLatencyMs.p0).toBe(70);
    expect(saveLatencyMs.p1).toBe(30);

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    await page.evaluate(async () => {
      const authSnapshot = { email: 'residuary.e2e@example.com', emailVerified: true };
      globalThis.__authVerificationSnapshotSpy = () => authSnapshot;
      globalThis.__reloadAuthUserSpy = async () => authSnapshot;
      window.currentUser = {
        uid: 'usr_e2e_residuary_101',
        email: 'residuary.e2e@example.com',
        emailVerified: true,
        getIdToken: async () => 'mock_firebase_id_token_residuary'
      };
      const storeMod = await import('/js/state/store.js');
      await storeMod.rehydrateDraftForUser('usr_e2e_residuary_101');
    });
    await expect(page.locator('#step4')).toHaveClass(/active/, { timeout: 10000 });
    await expect(page.locator('.residuary-pct-input').nth(0)).toHaveValue('70');
    await expect(page.locator('.residuary-pct-input').nth(1)).toHaveValue('30');

    await page.click('#nextBtn');
    await expect(page.locator('#step5')).toHaveClass(/active/);
    await page.fill('#executorName', 'Ramesh Rao');
    await page.selectOption('#executorRelation', 'Brother');
    await expect(page.locator('#willSummaryPreview')).toContainText('70%');
    await expect(page.locator('#willSummaryPreview')).toContainText('30%');

    const evalBodies = [];
    await page.route('**/api/evaluate-legal', async (route) => {
      evalBodies.push(JSON.parse(route.request().postData() || '{}'));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          willId: 'will_e2e_residuary_101',
          evaluationId: 'eval_e2e_residuary_101',
          isProvisional: false,
          canGenerateWill: true,
          nonGoaReleaseApproved: false,
          blockerCode: 'ERR_NON_GOA_LEGAL_APPROVAL_REQUIRED',
          jurisdictionStatus: 'GOA_NOT_APPLICABLE',
          jurisdiction: { status: 'GOA_NOT_APPLICABLE', blockers: [] },
          personalLaw: { regime: 'HINDU', requiresLegalReview: false, blockers: [] },
          audit: { isExecutionReady: true, blockers: [] }
        })
      });
    });
    await page.fill('#willExecutionDate', '2026-12-20');
    await page.fill('#willExecutionPlace', 'Pune, Maharashtra');
    await page.fill('#witness1Name', 'Dr. Ashok Mehta');
    await page.fill('#witness1Address', 'Koregaon Park, Pune');
    await page.fill('#witness2Name', 'Suresh Nambiar');
    await page.fill('#witness2Address', 'Deccan Gymkhana, Pune');
    await page.check('#confirmCheckbox');
    await page.click('#nextBtn');
    await expect(page.locator('#step6')).toHaveClass(/active/);
    await expect.poll(() => evalBodies.length, { timeout: 10000 }).toBeGreaterThan(0);
    expect(evalBodies[evalBodies.length - 1].willData.residuary).toEqual({
      allocations: [
        { beneficiaryId: 1, percentage: 70 },
        { beneficiaryId: 2, percentage: 30 }
      ]
    });
  });

  test('Goa user hides the Residuary Estate Allocation card and can advance', async ({ page }) => {
    test.setTimeout(60000);
    await setupOfflineMocks(page, 'Margao', 'Goa');
    await advanceToStep4(page, {
      addressLine1: 'House 12, Borda',
      pincode: '403602',
      city: 'Margao',
      stateName: 'Goa',
      pob: 'Margao, Goa'
    });
    await expect(page.locator('#residuaryAllocationCard')).toHaveClass(/hidden/);
    await expect(page.locator('#residuaryAllocationCard')).toBeHidden();
    await page.locator('.allocation-card button:has-text("Split Equally")').first().click();
    await page.click('#nextBtn');
    await expect(page.locator('#step5')).toHaveClass(/active/);
  });
});
