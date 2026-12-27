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

async function advanceToStep5WithMinorBeneficiary(page, {
  addressLine1 = 'Flat 402, Royal Palms, Aundh',
  pincode = '411007',
  city = 'Pune',
  stateName = 'Maharashtra',
  pob = 'Pune, Maharashtra'
} = {}) {
  await page.goto('/app.html');
  await expect(page.locator('#step1')).toHaveClass(/active/);
  await page.evaluate(() => {
    const authSnapshot = { email: 'trustee.e2e@example.com', emailVerified: true };
    globalThis.__authVerificationSnapshotSpy = () => authSnapshot;
    globalThis.__reloadAuthUserSpy = async () => authSnapshot;
    window.currentUser = {
      uid: 'usr_e2e_trustee_101',
      email: 'trustee.e2e@example.com',
      emailVerified: true,
      getIdToken: async () => 'mock_firebase_id_token_trustee'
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
  await page.fill('#email', 'trustee.e2e@example.com');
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
  await page.locator('.ben-name').nth(1).fill('Kiran Rao');
  await page.locator('.ben-rel').nth(1).selectOption('Minor Son (Under 18)');
  await page.locator('.ben-phone').nth(1).fill('9876543212');
  await page.locator('.ben-guardian').nth(1).fill('Anita Rao');

  await page.selectOption('#stage4DebtDeclaration', 'NONE');
  await page.selectOption('#stage4GiftDeclaration', 'NONE');
  await page.selectOption('#stage4CollationDeclaration', 'NONE');
  await page.click('#nextBtn');
  await expect(page.locator('#step4')).toHaveClass(/active/);

  await expect(page.locator('.allocation-card').first()).toBeVisible();
  await page.locator('.allocation-card button:has-text("Split Equally")').first().click();
  if (await page.locator('#btnResiduarySplitEqual').isVisible()) {
    await page.click('#btnResiduarySplitEqual');
  }
  await page.waitForTimeout(150);
  await page.click('#nextBtn');
  await expect(page.locator('#step5')).toHaveClass(/active/, { timeout: 10000 });
}

test.describe('SmartWill India — Testamentary Trustee UI (Non-Goa vs Goa)', () => {
  test('Non-Goa minor beneficiary flow: shows warning, accepts explicit trustees, rejects invalid/placeholder, and clears cleanly', async ({ page }) => {
    test.setTimeout(60000);
    await setupOfflineMocks(page, 'Pune', 'Maharashtra');
    await advanceToStep5WithMinorBeneficiary(page);

    await page.fill('#executorName', 'Suresh Rao');
    await page.selectOption('#executorRelation', 'Brother');

    const trusteeBox = page.locator('#testamentaryTrusteeBox');
    await expect(trusteeBox).toBeVisible();
    await expect(page.locator('#trusteeMinorNotice')).toBeVisible();

    // Placeholder rejected in inline validation AND Draft Preview
    await page.fill('#trusteePrimaryName', 'TBD');
    await expect(page.locator('#trusteeValidationMsg')).toBeVisible();
    await page.click('#previewDraftBtn');
    await expect(page.locator('#draftDocumentContainer')).toContainText('[TESTAMENTARY TRUSTEE NOT SPECIFIED]');
    await page.click('#closeDraftModalBtn');

    // Valid primary + alternate trustee -> clears warning, shows in summary & Draft Preview
    await page.fill('#trusteePrimaryName', 'Adv. Priya Rao');
    await page.fill('#trusteeAlternateName', 'Karthik Rao');
    await expect(page.locator('#trusteeMinorNotice')).toHaveClass(/hidden/);
    await expect(page.locator('#trusteeValidationMsg')).toHaveClass(/hidden/);
    await expect(page.locator('#willSummaryPreview')).toContainText('Adv. Priya Rao');
    await expect(page.locator('#willSummaryPreview')).toContainText('Karthik Rao');

    await page.click('#previewDraftBtn');
    await expect(page.locator('#draftDocumentContainer')).toContainText('ADV. PRIYA RAO');
    await expect(page.locator('#draftDocumentContainer')).toContainText('KARTHIK RAO');
    await page.click('#closeDraftModalBtn');

    // Wait for async encrypted draft save, reload page, restore auth session via production rehydrateDraftForUser,
    // and confirm both trustee names persist across reload
    await page.waitForFunction(async () => {
      const storage = await import('/js/state/storage.js');
      const d = await storage.loadDraft('usr_e2e_trustee_101');
      return d?.currentStep === 5 &&
        d?.trustees?.primaryName === 'Adv. Priya Rao' &&
        d?.trustees?.alternateName === 'Karthik Rao';
    }, null, { timeout: 15000 });
    await page.reload({ waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      const authSnapshot = { email: 'trustee.e2e@example.com', emailVerified: true };
      globalThis.__authVerificationSnapshotSpy = () => authSnapshot;
      globalThis.__reloadAuthUserSpy = async () => authSnapshot;
      window.currentUser = {
        uid: 'usr_e2e_trustee_101',
        email: 'trustee.e2e@example.com',
        emailVerified: true,
        getIdToken: async () => 'mock_firebase_id_token_trustee'
      };
      const storeMod = await import('/js/state/store.js');
      await storeMod.rehydrateDraftForUser('usr_e2e_trustee_101');
    });
    await expect(page.locator('#step5')).toHaveClass(/active/, { timeout: 10000 });
    await expect(page.locator('#trusteePrimaryName')).toHaveValue('Adv. Priya Rao');
    await expect(page.locator('#trusteeAlternateName')).toHaveValue('Karthik Rao');

    // Capture Step 6 /api/evaluate-legal payloads
    const evalBodies = [];
    await page.route('**/api/evaluate-legal', async (route) => {
      const raw = route.request().postData() || '{}';
      evalBodies.push(JSON.parse(raw));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          willId: 'will_e2e_trustee_101',
          evaluationId: 'eval_e2e_trustee_101',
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
    await page.fill('#willExecutionPlace', 'Hyderabad, Telangana');
    await page.fill('#witness1Name', 'Dr. Ashok Mehta');
    await page.fill('#witness1Address', 'Road No 2, Banjara Hills, Hyderabad');
    await page.fill('#witness2Name', 'Suresh Nambiar');
    await page.fill('#witness2Address', 'High Court Road, Secunderabad');
    await page.check('#confirmCheckbox');
    await page.click('#nextBtn');
    await expect(page.locator('#step6')).toHaveClass(/active/);
    await expect.poll(() => evalBodies.length, { timeout: 10000 }).toBeGreaterThan(0);
    expect(evalBodies[evalBodies.length - 1].willData.trustees).toEqual({
      primaryName: 'Adv. Priya Rao',
      alternateName: 'Karthik Rao'
    });

    // Navigate back to Step 5, clear trustee fields -> restores warning and removes name from preview & summary
    await page.click('#prevBtn');
    await expect(page.locator('#step5')).toHaveClass(/active/);
    await page.fill('#trusteePrimaryName', '');
    await page.fill('#trusteeAlternateName', '');
    await expect(page.locator('#trusteeMinorNotice')).toBeVisible();
    await expect(page.locator('#willSummaryPreview')).not.toContainText('Adv. Priya Rao');
    await page.click('#previewDraftBtn');
    await expect(page.locator('#draftDocumentContainer')).toContainText('[TESTAMENTARY TRUSTEE NOT SPECIFIED]');
    await page.click('#closeDraftModalBtn');

    // Re-enter Step 6 and verify explicit empty trustees key is sent (so server deletes wills/{id}.trustees)
    const countBeforeClear = evalBodies.length;
    await page.click('#nextBtn');
    await expect(page.locator('#step6')).toHaveClass(/active/);
    await expect.poll(() => evalBodies.length, { timeout: 10000 }).toBeGreaterThan(countBeforeClear);
    expect(evalBodies[evalBodies.length - 1].willData.trustees).toEqual({
      primaryName: '',
      alternateName: ''
    });
  });

  test('Duplicate primary/alternate and minor-recipient trustee trigger inline error', async ({ page }) => {
    test.setTimeout(60000);
    await setupOfflineMocks(page, 'Pune', 'Maharashtra');
    await advanceToStep5WithMinorBeneficiary(page);

    await page.fill('#trusteePrimaryName', 'Kiran Rao');
    await expect(page.locator('#trusteeValidationMsg')).toContainText('minor beneficiary');

    await page.fill('#trusteePrimaryName', 'Adv. Priya Rao');
    await page.fill('#trusteeAlternateName', 'adv. priya rao');
    await expect(page.locator('#trusteeValidationMsg')).toContainText('cannot be the same person');
  });

  test('Goa user hides the Testamentary Trustee card', async ({ page }) => {
    test.setTimeout(60000);
    await setupOfflineMocks(page, 'Margao', 'Goa');
    await advanceToStep5WithMinorBeneficiary(page, {
      addressLine1: 'House 12, Borda',
      pincode: '403602',
      city: 'Margao',
      stateName: 'Goa',
      pob: 'Margao, Goa'
    });
    await expect(page.locator('#testamentaryTrusteeBox')).toHaveClass(/hidden/);
    await expect(page.locator('#testamentaryTrusteeBox')).toBeHidden();
  });
});
