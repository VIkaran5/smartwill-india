import { test, expect } from '@playwright/test';

async function attachVerifiedAuthSession(page, email) {
  await page.evaluate((userEmail) => {
    const authSnapshot = { email: userEmail, emailVerified: true };
    globalThis.__authVerificationSnapshotSpy = () => authSnapshot;
    globalThis.__reloadAuthUserSpy = async () => authSnapshot;
    window.currentUser = {
      uid: 'usr_e2e_will_creation',
      email: userEmail,
      emailVerified: true,
      getIdToken: async () => 'mock_firebase_id_token_wc'
    };
  }, email);
}

test.describe('SmartWill India — Full Will Creation & FSM Workflow', () => {
  test.beforeEach(async ({ page }) => {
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
        body: JSON.stringify([{ Status: 'Success', PostOffice: [{ District: 'Mumbai', State: 'Maharashtra' }] }])
      });
    });
    await page.goto('/app.html');
  });

  test('should display Step 1 (Personal Details) on launch', async ({ page }) => {
    await expect(page.locator('#step1')).toHaveClass(/active/);
    await expect(page.locator('#fullName')).toBeVisible();
  });

  test('should block Step 1 progression when mandatory fields are missing', async ({ page }) => {
    await page.click('#nextBtn');
    // Toast warning should be visible
    await expect(page.locator('#toastNotification')).toBeVisible();
    // Should remain on Step 1
    await expect(page.locator('#step1')).toHaveClass(/active/);
  });

  test('should validate invalid mobile phone number', async ({ page }) => {
    await attachVerifiedAuthSession(page, 'ramesh@gmail.com');
    await page.check('#dpdpConsentCheckbox');
    await page.fill('#fullName', 'Ramesh Sharma');
    await page.selectOption('#dob_day', '15');
    await page.selectOption('#dob_month', '05');
    await page.selectOption('#dob_year', '1985');
    await page.selectOption('#govtIdType', 'PAN Card');
    await page.fill('#govtIdDigits', '123A');
    await page.fill('#addressLine1', '123 MG Road');
    await page.fill('#addressCity', 'Mumbai');
    await page.fill('#addressState', 'Maharashtra');
    await page.fill('#addressPincode', '400001');
    await page.fill('#email', 'ramesh@gmail.com');
    await page.fill('#phone', '1234567890'); // Invalid phone

    await page.click('#nextBtn');
    await expect(page.locator('#toastNotification')).toBeVisible();
    await expect(page.locator('#step1')).toHaveClass(/active/);
  });

  test('should seamlessly transition Step 1 -> Step 2 -> Step 3 with valid input', async ({ page }) => {
    await attachVerifiedAuthSession(page, 'ramesh@gmail.com');
    await page.check('#dpdpConsentCheckbox');
    await page.fill('#fullName', 'Ramesh Sharma');
    await page.selectOption('#dob_day', '15');
    await page.selectOption('#dob_month', '05');
    await page.selectOption('#dob_year', '1985');
    await page.selectOption('#govtIdType', 'PAN Card');
    await page.fill('#govtIdDigits', '123A');
    await page.fill('#addressLine1', '123 MG Road');
    await page.fill('#addressPincode', '400001');
    await page.click('#btnVerifyPincode');
    await expect(page.locator('#pincodeStatusBadge')).toContainText('Verified');
    await page.fill('#addressCity', 'Mumbai');
    await page.fill('#addressState', 'Maharashtra');
    await page.fill('#phone', '9876543210');
    await page.fill('#email', 'ramesh@gmail.com');
    await page.fill('#stage4PlaceOfBirth', 'Mumbai, Maharashtra');
    await page.fill('#stage4MotherName', 'Sunita Sharma');
    await page.fill('#stage4Occupation', 'Engineer');
    await page.selectOption('#stage4MaritalStatus', 'MARRIED');

    await page.click('#nextBtn');
    await expect(page.locator('#step2')).toHaveClass(/active/);

    // Step 2 requires at least one valid structured asset before Step 3 transition
    await page.locator('.asset-subfield[data-field="bankName"]').first().fill('HDFC Bank');
    await page.locator('.asset-subfield[data-field="last4"]').first().fill('3482');
    await page.locator('.asset-subfield[data-field="branch"]').first().fill('Fort, Mumbai');
    await page.locator('.asset-val').first().fill('2500000');

    // Step 2 -> Step 3
    await page.click('#nextBtn');
    await expect(page.locator('#step3')).toHaveClass(/active/);
  });

  test('should handle browser back button smoothly via popstate', async ({ page }) => {
    await attachVerifiedAuthSession(page, 'ramesh@gmail.com');
    await page.check('#dpdpConsentCheckbox');
    await page.fill('#fullName', 'Ramesh Sharma');
    await page.selectOption('#dob_day', '15');
    await page.selectOption('#dob_month', '05');
    await page.selectOption('#dob_year', '1985');
    await page.selectOption('#govtIdType', 'PAN Card');
    await page.fill('#govtIdDigits', '123A');
    await page.fill('#addressLine1', '123 MG Road');
    await page.fill('#addressPincode', '400001');
    await page.click('#btnVerifyPincode');
    await expect(page.locator('#pincodeStatusBadge')).toContainText('Verified');
    await page.fill('#addressCity', 'Mumbai');
    await page.fill('#addressState', 'Maharashtra');
    await page.fill('#phone', '9876543210');
    await page.fill('#email', 'ramesh@gmail.com');
    await page.fill('#stage4PlaceOfBirth', 'Mumbai, Maharashtra');
    await page.fill('#stage4MotherName', 'Sunita Sharma');
    await page.fill('#stage4Occupation', 'Engineer');
    await page.selectOption('#stage4MaritalStatus', 'MARRIED');

    await page.click('#nextBtn');
    await expect(page.locator('#step2')).toHaveClass(/active/);

    // Click browser back
    await page.goBack();
    await expect(page.locator('#step1')).toHaveClass(/active/);
  });
});
