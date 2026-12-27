import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createTrustedServerEvidenceFixture, createTestAuthContext } from '../fixtures/testEvidenceFixtures.js';

test.describe('SmartWill India — Stage 4 WP4.4 Staging Acceptance Suite', () => {

  // ───────────────────────────────────────────────────────────────────────────
  // TEST 1: DESKTOP BROWSER STAGING FLOW (GOA SECTION 333 OPEN WILL)
  // ───────────────────────────────────────────────────────────────────────────
  test('1. Desktop Browser: Complete Journey from Registration to Draft Preview, Payment, and Backend PDF Download', async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1280, height: 800 });

    // Mock staging Firebase config endpoint matching real preview/local non-prod fetch in auth.js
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

    // Mock external PIN API so Step 1 Verify action works deterministically offline
    await page.route('https://api.postalpincode.in/pincode/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{
          Status: 'Success',
          PostOffice: [{ District: 'North Goa', State: 'Goa' }]
        }])
      });
    });

    // Step 0: Mock backend API endpoints for local staging
    await page.route('**/api/evaluate-legal', async (route) => {
      const request = route.request();
      expect(request.method()).toBe('POST');
      const postData = JSON.parse(request.postData() || '{}');

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          willId: postData.willId || 'will_staging_desktop_101',
          canGenerateWill: true,
          nonGoaReleaseApproved: true,
          releaseStatus: 'ACTIVE',
          releaseGate: {
            nonGoaEnglishReleaseApproved: true,
            scope: 'GOA_SECTION_333_NOT_GATED'
          },
          snapshotHash: 'mock-hash-goa-333',
          pdfIssuanceToken: 'tok_staging_valid_desktop_token',
          evaluationId: 'eval_wp44_desktop_001',
          jurisdictionStatus: 'GOA_APPLICABLE',
          jurisdiction: {
            status: 'GOA_APPLICABLE',
            blockers: []
          },
          personalLaw: {
            requiresLegalReview: false,
            blockers: []
          },
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          evaluatedWillData: {
            willId: postData.willId || 'will_staging_desktop_101',
            paidOrderId: postData.orderId || 'SW_ORD_STAGING_TEST_101',
            personal: {
              fullName: "Dr. Joseph Patrick D'Souza-Fernandes",
              addressState: 'Goa',
              placeOfBirth: 'Panaji, Goa',
              religion: 'Christian',
              matrimonialRegime: 'COMMUNIAO_GERAL'
            },
            assets: [{ id: 'a1', desc: 'Ancestral Villa', value: 15000000 }],
            beneficiaries: [{ id: 'b1', name: 'Maria Fernandes', relation: 'Spouse' }]
          },
          legalEvaluationContext: {
            claims: {
              purpose: 'LEGAL_EVALUATION',
              userId: 'usr_staging_101',
              willId: postData.willId || 'will_staging_desktop_101',
              jurisdictionStatus: 'GOA_APPLICABLE',
              snapshotHash: 'mock-hash-goa-333',
              expiresAt: Date.now() + 60000
            },
            signature: 'a'.repeat(64)
          }
        })
      });
    });

    let generatePdfCalled = false;
    await page.route('**/api/generate-pdf', async (route) => {
      const request = route.request();
      expect(request.method()).toBe('POST');
      const postData = JSON.parse(request.postData() || '{}');
      generatePdfCalled = true;

      // Verify payload contract symmetry
      expect(postData.willId).toBe('will_staging_desktop_101');
      expect(postData.orderId).toBe('SW_ORD_STAGING_TEST_101');
      expect(postData.snapshotHash).toBe('mock-hash-goa-333');
      expect(postData.pdfIssuanceToken).toBe('tok_staging_valid_desktop_token');
      expect(postData.language).toBe('en');

      // Read reference certified PDF buffer
      const samplePdfPath = path.resolve(process.cwd(), 'generated_pdfs', 'WP43_Dr_Joseph_Fernandes_Goa_Section333.pdf');
      const pdfBuffer = fs.readFileSync(samplePdfPath);

      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: {
          'Content-Disposition': 'attachment; filename="SmartWill_Dr_Joseph_Patrick_DSouza_Fernandes_Goa_Section333_Open_Will.pdf"',
          'X-Snapshot-Hash': 'mock-hash-goa-333',
          'X-Issuance-JTI': 'mock-jti-desktop-test'
        },
        body: pdfBuffer
      });
    });

    // Step 1: Launch App & attach authenticated verified user session before Step 1 Next
    await page.goto('/app.html');
    await expect(page.locator('#step1')).toHaveClass(/active/);
    await page.evaluate(async () => {
      const authSnapshot = { email: 'joseph.fernandes@example.com', emailVerified: true };
      globalThis.__authVerificationSnapshotSpy = () => authSnapshot;
      globalThis.__reloadAuthUserSpy = async () => authSnapshot;
      window.currentUser = {
        uid: 'usr_staging_101',
        email: 'joseph.fernandes@example.com',
        emailVerified: true,
        getIdToken: async () => 'mock_firebase_id_token_12345'
      };
      const { setCryptographicContextVerifier, setCryptographicTicketVerifier } = await import('/js/legal/evidenceValidator.js');
      setCryptographicContextVerifier((ctx) => ctx.claims);
      setCryptographicTicketVerifier(() => ({ isValid: true }));
    });

    // ── STEP 1: Personal Details ──
    await page.check('#dpdpConsentCheckbox');
    await page.fill('#fullName', "Dr. Joseph Patrick D'Souza-Fernandes");
    
    // Fill Date of Birth via select dropdowns
    await page.selectOption('#dob_day', '20');
    await page.selectOption('#dob_month', '08');
    await page.selectOption('#dob_year', '1965');

    await page.selectOption('#gender', 'Male');
    await page.selectOption('#religion', 'Christian');
    await page.selectOption('#govtIdType', 'Passport');
    await page.fill('#govtIdDigits', '5678');
    await page.fill('#phone', '9876543210');
    await page.fill('#email', 'joseph.fernandes@example.com');
    await page.fill('#addressLine1', 'House No. 124, Rua de Ourem, Fontainhas');
    await page.fill('#addressPincode', '403001');

    // Execute explicit Step 1 Verify action introduced in f7199ff REV2
    await page.click('#btnVerifyPincode');
    await expect(page.locator('#pincodeStatusBadge')).toContainText('Verified');
    await expect(page.locator('#btnVerifyPincode')).toHaveClass(/is-verified/);

    await page.fill('#addressCity', 'Panaji');
    await page.selectOption('#addressState', 'Goa').catch(async () => {
      // If addressState is text input instead of select
      await page.fill('#addressState', 'Goa');
    });

    // Fill additional statutory particulars for Goa
    const pobField = page.locator('#stage4PlaceOfBirth');
    await expect(pobField).toBeVisible();
    await pobField.fill('Panaji, Goa');

    const motherField = page.locator('#stage4MotherName');
    await expect(motherField).toBeVisible();
    await motherField.fill("Late Maria D'Souza Fernandes");

    const fatherField = page.locator('#fatherName');
    if (await fatherField.isVisible()) {
      await fatherField.fill('Late Antonio Fernandes');
    }

    const occField = page.locator('#stage4Occupation');
    await expect(occField).toBeVisible();
    await occField.fill('Physician (Retired)');

    const maritalSelect = page.locator('#stage4MaritalStatus');
    await expect(maritalSelect).toBeVisible();
    await maritalSelect.selectOption('MARRIED');

    // Advance to Step 2
    await page.click('#nextBtn');
    await expect(page.locator('#step2')).toHaveClass(/active/);

    // ── STEP 2: Assets ──
    const assetTypes = page.locator('select.asset-type');
    await assetTypes.first().selectOption('Property / Land');
    const unitNo = page.locator('.asset-subfield[data-field="unitNo"]').first();
    if (await unitNo.isVisible()) {
      await unitNo.fill('House No. 124');
      await page.locator('.asset-subfield[data-field="locality"]').first().fill('Fontainhas');
      await page.locator('.asset-subfield[data-field="city"]').first().fill('Panaji');
      await page.locator('.asset-subfield[data-field="surveyNo"]').first().fill('Survey No. 124/1');
      await page.locator('.asset-subfield[data-field="titleDocType"]').first().selectOption('REGISTERED_SALE_DEED');
      await page.locator('.asset-subfield[data-field="registrationNumber"]').first().fill('GOA-1998-0124');
      await page.locator('.asset-subfield[data-field="subRegistrarOffice"]').first().fill('Ilhas Sub-Registrar, Panaji');
      await page.locator('.asset-subfield[data-field="registrationDate"]').first().fill('1998-04-15');
    }
    await page.locator('.asset-val').first().fill('15000000');

    await page.click('#nextBtn');
    await expect(page.locator('#step3')).toHaveClass(/active/);

    // ── STEP 3: Beneficiaries ──
    await page.locator('.ben-name').first().fill('Maria Fernandes');
    await page.locator('.ben-rel').first().selectOption('Spouse');
    await page.locator('.ben-phone').first().fill('9876543211');

    await page.click('#addBeneficiaryBtn');
    await page.locator('.ben-name').nth(1).fill('Carlos Fernandes');
    await page.locator('.ben-rel').nth(1).selectOption('Son');
    await page.locator('.ben-phone').nth(1).fill('9876543212');

    // Goa statutory declarations (Debt, Gift, Collation)
    await page.selectOption('#stage4DebtDeclaration', 'NONE');
    await page.selectOption('#stage4GiftDeclaration', 'NONE');
    await page.selectOption('#stage4CollationDeclaration', 'NONE');

    await page.click('#nextBtn');
    await expect(page.locator('#step4')).toHaveClass(/active/);

    // ── STEP 4: Allocations ──
    await expect(page.locator('.allocation-card').first()).toBeVisible();
    await page.locator('.allocation-card button:has-text("Split Equally")').first().click();
    await page.click('#nextBtn');
    await expect(page.locator('#step5')).toHaveClass(/active/);

    // ── STEP 5: Review, Executor & Draft Preview Modal ──
    await page.fill('#executorName', 'Adv. Francis Xavier');
    await page.selectOption('#executorRelation', 'Lawyer / Advocate');

    // Test Draft Preview Modal
    const previewBtn = page.locator('#previewDraftBtn');
    if (await previewBtn.isVisible()) {
      await previewBtn.click();
      const draftModal = page.locator('#draftPreviewModal');
      await expect(draftModal).toBeVisible();

      const draftBody = page.locator('#draftDocumentContainer');
      // WP1 safety: Goa-indicated undetermined estates must suppress non-Goa draft & show verification notice
      await expect(draftBody).toContainText('GOA JURISDICTION VERIFICATION REQUIRED — PREVIEW DISABLED');
      await expect(draftBody).not.toContainText('LAST WILL AND TESTAMENT');
      // Must NOT contain statutory Notary Endorsement block
      await expect(draftBody).not.toContainText('SPECIAL NOTARY ENDORSEMENT');

      // Close modal
      await page.click('#closeDraftModalBtn');
      await expect(draftModal).toHaveClass(/hidden/);
    }

    // Fill required Will execution date & place on Step 5
    await page.fill('#willExecutionDate', '2026-12-20');
    await page.fill('#willExecutionPlace', 'Mumbai, Maharashtra');

    // Fill 2 attesting witnesses on Step 5
    await page.fill('#witness1Name', 'Dr. Ashok Mehta');
    await page.fill('#witness1Address', 'Altinho, Panaji, Goa');
    await page.fill('#witness2Name', 'Suresh Nambiar');
    await page.fill('#witness2Address', 'Campal, Panaji, Goa');

    // Check legal confirmation
    await page.check('#confirmCheckbox');

    // Advance to Step 6
    await page.click('#nextBtn');
    await expect(page.locator('#step6')).toHaveClass(/active/);

    // ── STEP 6: Payment, Evaluation & Download ──
    await page.evaluate(() => {
      window.currentUser = {
        uid: 'usr_staging_101',
        email: 'joseph.fernandes@example.com',
        getIdToken: async () => 'mock_firebase_id_token_12345'
      };
      localStorage.setItem('sw_last_paid_order_id', 'SW_ORD_STAGING_TEST_101');

      if (typeof window.unlockPostPaymentUI === 'function') {
        window.unlockPostPaymentUI('SW_ORD_STAGING_TEST_101', true);
      } else {
        const pre = document.getElementById('prePaymentState');
        const post = document.getElementById('postPaymentState');
        if (pre) pre.classList.add('hidden');
        if (post) post.classList.remove('hidden');
      }
    });

    const postPayment = page.locator('#postPaymentState');
    await expect(postPayment).toBeVisible();

    // Set active Will ID and Order ID in wizard state
    await page.evaluate(async () => {
      const { getState, updateState } = await import('/js/state/store.js');
      const cur = getState();
      updateState({
        ...cur,
        willId: 'will_staging_desktop_101',
        paidOrderId: 'SW_ORD_STAGING_TEST_101'
      });
    });

    // Verify trigger of backend generateWillPDF via actual UI button click
    const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
    await page.click('#downloadPdfBtn');
    const download = await downloadPromise;

    expect(download).toBeDefined();
    expect(download.suggestedFilename()).toContain('Goa_Section333_Open_Will.pdf');
    expect(generatePdfCalled).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // TEST 2: MOBILE BROWSER RESPONSIVE WEB ACCEPTANCE (PIXEL 5 VIEWPORT)
  // ───────────────────────────────────────────────────────────────────────────
  test('2. Mobile Browser (Responsive): Validates UI on 390x844 Viewport, Web Share AbortError Cancellation & Fallback', async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto('/app.html');
    await expect(page.locator('#step1')).toHaveClass(/active/);

    // Verify mobile responsive container
    const step1 = page.locator('#step1');
    await expect(step1).toBeVisible();

    // Verify Web Share cancellation behavior in page context
    const cancellationTestResult = await page.evaluate(async () => {
      // Simulate touch capabilities so isMobile evaluates true
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
      window.ontouchstart = () => {};

      const { savePdfToDevice } = await import('/js/services/pdf.js');

      // Mock mobile navigator.share with canonical AbortError
      let shareCalls = 0;
      let anchorClicks = 0;

      const origCreateElement = document.createElement.bind(document);
      document.createElement = function(tag) {
        const el = origCreateElement(tag);
        if (tag === 'a') {
          el.click = () => { anchorClicks++; };
        }
        return el;
      };

      const mockBlob = new Blob(['%PDF-1.4 mock content'], { type: 'application/pdf' });

      // Scenario A: User dismisses mobile share sheet (AbortError)
      window.navigator.share = async () => {
        shareCalls++;
        const err = new Error('Share cancelled by user');
        err.name = 'AbortError';
        throw err;
      };
      window.navigator.canShare = () => true;

      await savePdfToDevice(mockBlob, 'SmartWill_Mobile_Test.pdf');

      const cancelledAnchorClicks = anchorClicks;

      // Scenario B: Non-AbortError error containing "AbortError" in message
      const errGateway = new Error('Gateway timeout: AbortError occurred on upstream proxy');
      errGateway.name = 'NetworkError';
      window.navigator.share = async () => {
        shareCalls++;
        throw errGateway;
      };

      await savePdfToDevice(mockBlob, 'SmartWill_Mobile_Test.pdf');

      const fallbackAnchorClicks = anchorClicks;

      // Restore
      document.createElement = origCreateElement;

      return {
        shareCalls,
        cancelledAnchorClicks,
        fallbackAnchorClicks
      };
    });

    // In Scenario A (AbortError), anchorClicks MUST BE 0 (cancellation suppressed)
    expect(cancellationTestResult.cancelledAnchorClicks).toBe(0);
    // In Scenario B (NetworkError), anchorClicks MUST BE > 0 (fallback triggered)
    expect(cancellationTestResult.fallbackAnchorClicks).toBeGreaterThan(0);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // TEST 3: NON-GOA REGIME GATE B SERVER-ONLY ROUTING VERIFICATION
  // ───────────────────────────────────────────────────────────────────────────
  test('3. Non-Goa Testator: Confirms Gate B server-side routing via /api/generate-pdf without calling legacy /api/verify-download', async ({ page }) => {
    test.setTimeout(60000);
    let verifyDownloadCalled = false;
    let generatePdfCalled = false;

    const nonGoaWillId = 'will_non_goa_staging_102';
    const nonGoaUserId = 'usr_staging_102';

    const testAuthContext = createTestAuthContext({
      userId: nonGoaUserId,
      willId: nonGoaWillId,
      purpose: 'LEGAL_EVALUATION',
      jurisdictionStatus: 'GOA_NOT_APPLICABLE',
      snapshotHash: 'mock-hash-non-goa'
    });
    if (testAuthContext && testAuthContext.claims) {
      testAuthContext.claims.jurisdictionStatus = 'GOA_NOT_APPLICABLE';
      testAuthContext.claims.snapshotHash = 'mock-hash-non-goa';
    }

    const parentsRoiEvidence = createTrustedServerEvidenceFixture({
      userId: nonGoaUserId,
      willId: nonGoaWillId,
      documentType: 'REST_OF_INDIA_DOMICILE_CERTIFICATE',
      documentRef: 'ROI-DOM-DEL-1976/102',
      issuingAuthority: 'District Magistrate of Delhi',
      issueDate: '1976-01-15',
      verifiedParties: 'Parents Kailash & Sunita Sharma',
      claimedStatutoryFact: 'REST_OF_INDIA_DOMICILE',
      statutoryFactEstablished: true,
      statutoryAttestation: {
        attestationId: 'ATT-ROI-DEL-102',
        evidenceId: 'ev-roi-del-102',
        statutoryFact: 'REST_OF_INDIA_DOMICILE'
      }
    });

    const validNonGoaAssets = [
      {
        id: 'a1',
        type: 'Bank Account / FD',
        desc: 'State Bank of India FD - 4455',
        value: 2500000,
        ownershipPercentage: 100,
        details: { bankName: 'State Bank of India', last4: '4455' },
        allocations: [{ beneficiaryId: 'b1', percentage: 100 }]
      }
    ];
    const validNonGoaBeneficiaries = [
      { id: 'b1', name: 'Sunita Sharma', relation: 'Spouse', phone: '9876543210' }
    ];

    await page.route('**/api/evaluate-legal', async (route) => {
      const request = route.request();
      expect(request.method()).toBe('POST');
      const postData = JSON.parse(request.postData() || '{}');

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          willId: postData.willId || nonGoaWillId,
          canGenerateWill: true,
          nonGoaReleaseApproved: true,
          releaseStatus: 'ACTIVE',
          releaseGate: {
            nonGoaEnglishReleaseApproved: true,
            reasonCode: null
          },
          snapshotHash: 'mock-hash-non-goa',
          pdfIssuanceToken: 'tok_staging_valid_non_goa_token',
          evaluationId: 'eval_wp44_non_goa_001',
          jurisdictionStatus: 'GOA_NOT_APPLICABLE',
          jurisdiction: {
            status: 'GOA_NOT_APPLICABLE',
            blockers: []
          },
          personalLaw: {
            regime: 'HINDU',
            requiresLegalReview: false,
            blockers: []
          },
          audit: {
            isExecutionReady: true,
            blockers: []
          },
          evaluatedWillData: {
            willId: postData.willId || nonGoaWillId,
            paidOrderId: postData.orderId || 'SW_ORD_NON_GOA_TEST',
            personal: {
              fullName: 'Ramesh Kailash Sharma',
              addressState: 'Maharashtra',
              addressCity: 'Pune',
              placeOfBirth: 'Delhi',
              fatherName: 'Kailash Sharma',
              fatherPob: 'Delhi',
              motherName: 'Sunita Sharma',
              motherPob: 'Delhi',
              religion: 'Hindu',
              gender: 'Male',
              dob: '1976-08-15',
              maritalStatus: 'MARRIED',
              parentsRestOfIndiaEvidence: parentsRoiEvidence,
              authenticatedServerContext: testAuthContext
            },
            assets: validNonGoaAssets,
            beneficiaries: validNonGoaBeneficiaries
          },
          legalEvaluationContext: testAuthContext
        })
      });
    });

    await page.route('**/api/verify-download', async (route) => {
      verifyDownloadCalled = true;
      await route.abort();
    });

    await page.route('**/api/generate-pdf', async (route) => {
      const request = route.request();
      expect(request.method()).toBe('POST');
      const postData = JSON.parse(request.postData() || '{}');
      generatePdfCalled = true;

      expect(postData.orderId).toBe('SW_ORD_NON_GOA_TEST');
      expect(postData.willId).toBe(nonGoaWillId);
      expect(postData.snapshotHash).toBe('mock-hash-non-goa');
      expect(postData.pdfIssuanceToken).toBe('tok_staging_valid_non_goa_token');
      expect(postData.language).toBe('en');

      const sampleNonGoaPdf = path.resolve(process.cwd(), 'generated_pdfs', 'WP43_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf');
      const pdfBuffer = fs.readFileSync(sampleNonGoaPdf);

      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: {
          'Content-Disposition': 'attachment; filename="SmartWill_Ramesh_Kailash_Sharma_EN.pdf"',
          'X-Snapshot-Hash': 'mock-hash-non-goa',
          'X-Issuance-JTI': 'mock-jti-non-goa-test'
        },
        body: pdfBuffer
      });
    });

    await page.goto('/app.html');

    const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
    const result = await page.evaluate(async ({ parentsRoiEvidence, testAuthContext, nonGoaWillId, nonGoaUserId, validNonGoaAssets, validNonGoaBeneficiaries }) => {
      window.currentUser = {
        uid: nonGoaUserId,
        email: 'ramesh@example.com',
        emailVerified: true,
        getIdToken: async () => 'mock_token'
      };
      localStorage.setItem('sw_last_paid_order_id', 'SW_ORD_NON_GOA_TEST');

      // Provide Node version simulation and verifiers for legal evaluation context in test page
      globalThis.process = { versions: { node: '20.0.0' } };
      const { setCryptographicContextVerifier, setCryptographicTicketVerifier } = await import('/js/legal/evidenceValidator.js');
      setCryptographicContextVerifier((ctx) => ctx.claims);
      setCryptographicTicketVerifier(() => ({ isValid: true }));

      const { getState, updateState } = await import('/js/state/store.js');
      const currentState = getState();

      const nonGoaWillData = {
        ...currentState,
        willId: nonGoaWillId,
        paidOrderId: 'SW_ORD_NON_GOA_TEST',
        personal: {
          ...currentState.personal,
          fullName: 'Ramesh Kailash Sharma',
          addressState: 'Maharashtra',
          addressCity: 'Pune',
          placeOfBirth: 'Delhi',
          fatherName: 'Kailash Sharma',
          fatherPob: 'Delhi',
          motherName: 'Sunita Sharma',
          motherPob: 'Delhi',
          religion: 'Hindu',
          gender: 'Male',
          dob: '1976-08-15',
          maritalStatus: 'MARRIED',
          parentsRestOfIndiaEvidence: parentsRoiEvidence,
          authenticatedServerContext: testAuthContext
        },
        assets: validNonGoaAssets,
        beneficiaries: validNonGoaBeneficiaries,
        residuary: { allocations: [{ beneficiaryId: 'b1', percentage: 100 }] }
      };

      updateState(nonGoaWillData);

      try {
        await window.generateWillPDF(nonGoaWillData);
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }, { parentsRoiEvidence, testAuthContext, nonGoaWillId, nonGoaUserId, validNonGoaAssets, validNonGoaBeneficiaries });

    if (!result.success) console.error('Test 3 generateWillPDF error:', result.error);
    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('SmartWill_Ramesh_Kailash_Sharma_EN.pdf');
    expect(generatePdfCalled).toBe(true);
    expect(verifyDownloadCalled).toBe(false);
  });

});
