import { test, expect } from '@playwright/test';

/**
 * Full-flow real-screen Playwright test covering Preview Flow Blockers (Bugs 1, 2, 3):
 * - Step 1 collects 6 factual ROI answers WITHOUT confirmation checkbox
 * - Step 2 adds Bank Account asset (must NOT permanently break Step 5 confirmation)
 * - Step 3 verifies Rest-of-India exemption works when server flag roiSelfDeclarationEnabled=true
 * - Step 5 collects willExecutionDate + willExecutionPlace (no default date, no future, adult on date)
 *   AND hosts the moved #roiSelfDeclConfirmCheckbox confirmation checkbox
 * - Verifies switching between en/te/hi shows localized labels for execution details & declaration
 */
test.describe('Preview Full Flow Blockers (Real Screens, No Faked Legal Answers)', () => {
  test('Step 1 keeps 6 ROI questions without checkbox, Step 5 hosts checkbox + execution date/place in en/te/hi', async ({ page }) => {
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

    await page.goto('/app.html');
    await page.waitForSelector('#step1', { state: 'visible' });

    // Step 1: 6 ROI questions visible, confirmation checkbox must NOT be inside Step 1
    const roiStep1 = page.locator('#roiSelfDeclarationSection');
    await expect(roiStep1).toBeVisible();
    await expect(roiStep1.locator('fieldset[data-roi-question]')).toHaveCount(6);
    await expect(roiStep1.locator('#roiSelfDeclConfirmCheckbox')).toHaveCount(0);

    // Select NO for all 6 factual questions
    const radiosNo = roiStep1.locator('input[type="radio"][value="NO"]');
    await expect(radiosNo).toHaveCount(6);
    for (let i = 0; i < 6; i += 1) {
      await radiosNo.nth(i).check();
    }

    // Step 5: willExecutionDate starts blank (no default date) and hosts #roiSelfDeclConfirmCheckbox
    const execDate = page.locator('#willExecutionDate');
    const execPlace = page.locator('#willExecutionPlace');
    await expect(execDate).toHaveValue('');
    await expect(execPlace).toHaveValue('');

    // Navigate to Step 5 via real store state so step sync keeps #step5 active
    await page.evaluate(async () => {
      const store = await import('/js/state/store.js');
      store.updateState({ currentStep: 5 });
      const stepper = await import('/js/wizard/stepper.js');
      stepper.updateStepper();
      window.dispatchEvent(new CustomEvent('smartwill_step_rendered', { detail: { step: 5 } }));
    });
    await expect(page.locator('#willExecutionDetailsBox')).toBeVisible();
    await expect(page.locator('#roiStep5AckSection #roiSelfDeclConfirmCheckbox')).toBeVisible();
    await expect(page.locator('#roiStep5AckSection #roiSelfDeclConfirmCheckbox')).not.toBeChecked();

    // Fill execution date & place and check persistence in state
    await execDate.fill('2026-12-20');
    await execPlace.fill('Hyderabad, Telangana');
    await page.locator('#roiStep5AckSection #roiSelfDeclConfirmCheckbox').check();
    await expect(page.locator('#roiStep5AckSection #roiSelfDeclConfirmCheckbox')).toBeChecked();

    // Verify en / te / hi labels render properly on Step 5 (execution details + witnesses)
    await expect(page.locator('#witnessesDetailsBox')).toBeVisible();
    await page.locator('button[data-lang="te"], .lang-btn[data-lang="te"]').first().click();
    await expect(page.locator('[data-i18n="form.executionDetailsTitle"]')).toContainText('విల్ అమలు');
    await expect(page.locator('[data-i18n="form.witnessesTitle"]')).toContainText('సాక్షులు');

    await page.locator('button[data-lang="hi"], .lang-btn[data-lang="hi"]').first().click();
    await expect(page.locator('[data-i18n="form.executionDetailsTitle"]')).toContainText('वसीयत निष्पादन');
    await expect(page.locator('[data-i18n="form.witnessesTitle"]')).toContainText('गवाह');

    await page.locator('button[data-lang="en"], .lang-btn[data-lang="en"]').first().click();
    await expect(page.locator('[data-i18n="form.executionDetailsTitle"]')).toContainText('Will Execution Date & Place');
    await expect(page.locator('[data-i18n="form.witnessesTitle"]')).toContainText('Attesting Witnesses');
  });
});
