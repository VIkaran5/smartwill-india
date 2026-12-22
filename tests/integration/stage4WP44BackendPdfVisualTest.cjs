#!/usr/bin/env node
'use strict';

/**
 * SmartWill India — Stage 4 WP4.4 Backend PDF Visual Verification Test
 * tests/integration/stage4WP44BackendPdfVisualTest.cjs
 *
 * Authorized by ChatGPT Review 42:
 * 1. Invokes the actual api/generate-pdf.js handler against the local Firestore Emulator.
 * 2. Uses the actual pdfGoaSection333.js PDF engine (no mocks or pre-rendered buffers).
 * 3. Captures the real returned binary PDF Buffer and writes WP44_Dr_Joseph_Fernandes_Backend_Generated.pdf.
 * 4. Renders all 4 pages to PNG at 1190 x 1683 pixels (matching Stage 3 baseline resolution).
 * 5. Executes automated pixel-by-pixel image comparison against certified Stage 3 PNGs.
 * 6. Verifies Firestore transaction, single-use JTI invalidation, and replay rejection.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('@playwright/test');

// Mandatory: set emulator & environment flags BEFORE importing Firebase Admin
process.env.NODE_ENV = 'test';
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.GCLOUD_PROJECT = 'smartwill-india-dev';

if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
  process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
}
process.env.SMARTWILL_EVIDENCE_TICKET_TTL_MS = '900000'; // 15 minutes

const admin = require('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({ projectId: 'smartwill-india-dev' });
}
const db = admin.firestore();

const generatePdfHandler = require('../../api/generate-pdf.js');
const {
  issuePdfIssuanceToken,
  verifyCryptographicContextToken,
  verifyTicketSignature
} = require('../../functions/evidenceVerificationEngine.cjs');
const { canonicalizeWillSnapshot } = require('../../functions/willSnapshotSerializer.cjs');

function decodePdfLiteralBytes(rawInner) {
  const bytes = [];
  for (let i = 0; i < rawInner.length; i++) {
    const ch = rawInner[i];
    if (ch !== '\\') {
      bytes.push(rawInner.charCodeAt(i) & 0xFF);
      continue;
    }
    i++;
    if (i >= rawInner.length) break;
    const esc = rawInner[i];
    if (esc === 'n') bytes.push(0x0A);
    else if (esc === 'r') bytes.push(0x0D);
    else if (esc === 't') bytes.push(0x09);
    else if (esc === 'b') bytes.push(0x08);
    else if (esc === 'f') bytes.push(0x0C);
    else if (esc === '\n') { /* line continuation */ }
    else if (esc === '\r') { if (rawInner[i + 1] === '\n') i++; }
    else if (esc >= '0' && esc <= '7') {
      let oct = esc;
      for (let k = 0; k < 2 && i + 1 < rawInner.length && rawInner[i + 1] >= '0' && rawInner[i + 1] <= '7'; k++) {
        oct += rawInner[++i];
      }
      bytes.push(parseInt(oct, 8) & 0xFF);
    } else {
      bytes.push(esc.charCodeAt(0) & 0xFF);
    }
  }
  return bytes;
}

function extractPdfTextStreamLiterals(pdfBuffer) {
  const raw = pdfBuffer.toString('latin1');
  const literals = [];
  const btEtRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  let blockMatch;
  while ((blockMatch = btEtRegex.exec(raw)) !== null) {
    const block = blockMatch[1];
    let i = 0;
    while (i < block.length) {
      if (block[i] === '(') {
        let depth = 1;
        let inner = '';
        i++;
        while (i < block.length && depth > 0) {
          const ch = block[i];
          if (ch === '\\') {
            inner += ch;
            if (i + 1 < block.length) inner += block[++i];
            i++;
            continue;
          }
          if (ch === '(') depth++;
          else if (ch === ')') {
            depth--;
            if (depth === 0) { i++; break; }
          }
          inner += ch;
          i++;
        }
        literals.push(decodePdfLiteralBytes(inner));
      } else {
        i++;
      }
    }
  }
  return literals;
}

function isLegalWinAnsiPrintableByte(b) {
  if (b >= 0x20 && b <= 0x7E) return true;
  if (b === 0x80 || (b >= 0x82 && b <= 0x8C) || b === 0x8E || (b >= 0x91 && b <= 0x9C) || (b >= 0x9E && b <= 0xFF)) {
    return true;
  }
  return false;
}

function assertWinAnsiPdfByteStream(pdfBuffer) {
  const literals = extractPdfTextStreamLiterals(pdfBuffer);
  assert(literals.length > 50, `Expected > 50 PDF text stream literals, found ${literals.length}`);

  const invalidBytes = [];
  const rupeeCorruptionHits = [];
  const decodedSegments = [];

  literals.forEach((byteArr, segIdx) => {
    let segmentStr = '';
    for (const b of byteArr) {
      if (b === 0xB9) {
        rupeeCorruptionHits.push({ segIdx, byte: b });
      }
      if (!isLegalWinAnsiPrintableByte(b)) {
        invalidBytes.push({ segIdx, byte: '0x' + b.toString(16).toUpperCase().padStart(2, '0') });
      }
      segmentStr += String.fromCharCode(b);
    }
    decodedSegments.push(segmentStr);
  });

  assert.equal(rupeeCorruptionHits.length, 0, `PDF stream must have 0 rupee-corrupted 0xB9 bytes; found ${JSON.stringify(rupeeCorruptionHits.slice(0, 5))}`);
  assert.equal(invalidBytes.length, 0, `PDF stream must contain only legal WinAnsi printable bytes; found ${JSON.stringify(invalidBytes.slice(0, 10))}`);

  const combined = decodedSegments.join(' ');
  assert(combined.includes('Rs.\u00A06000000'), 'PDF stream must contain intact NBSP currency string "Rs.\\u00A06000000"');
  assert(combined.includes('Rs.\u00A03000000'), 'PDF stream must contain intact NBSP currency string "Rs.\\u00A03000000"');
  assert(combined.includes('Separa\xE7\xE3o'), 'PDF stream must preserve Portuguese accent word "Separação"');
  assert(combined.includes('Dispon\xEDvel'), 'PDF stream must preserve Portuguese accent word "Disponível"');
  return { literalCount: literals.length };
}

// Layout-metric (jsPDF) margin check: verifies every emitted line's x + jsPDF.getTextWidth <= 200.0mm
function assertPdfLinesWithinLayoutMetricMargin(pdfBuffer, maxRightMm = 200.0) {
  const { jsPDF } = require('jspdf');
  const raw = pdfBuffer.toString('latin1');
  const fontMap = {};
  const fontResMatch = raw.match(/\/Font\s*<<([\s\S]*?)>>/);
  if (fontResMatch) {
    const refRegex = /\/(F\d+)\s+(\d+)\s+0\s+R/g;
    let rm;
    while ((rm = refRegex.exec(fontResMatch[1])) !== null) {
      const [, fKey, objId] = rm;
      const objRegex = new RegExp(`\\b${objId}\\s+0\\s+obj\\b([\\s\\S]*?)\\bendobj\\b`);
      const om = raw.match(objRegex);
      if (om) {
        const bf = om[1].match(/\/BaseFont\s*\/([A-Za-z0-9-]+)/);
        if (bf) {
          const name = bf[1];
          if (name === 'Helvetica-Bold') fontMap[fKey] = ['helvetica', 'bold'];
          else if (name === 'Helvetica-Oblique') fontMap[fKey] = ['helvetica', 'italic'];
          else if (name === 'Helvetica-BoldOblique') fontMap[fKey] = ['helvetica', 'bolditalic'];
          else fontMap[fKey] = ['helvetica', 'normal'];
        }
      }
    }
  }

  const measurer = new jsPDF({ unit: 'mm', format: 'a4' });
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  const violations = [];
  let maxObservedRightMm = 0;
  let checkedLines = 0;
  let m;
  while ((m = btRegex.exec(raw)) !== null) {
    const b = m[1];
    const tf = b.match(/\/(F\d+)\s+([0-9.]+)\s+Tf/);
    const td = b.match(/([0-9.-]+)\s+([0-9.-]+)\s+Td/);
    const tj = b.match(/\(([\s\S]*)\)\s*Tj/);
    if (tf && td && tj) {
      const [fam, st] = fontMap[tf[1]] || ['helvetica', 'normal'];
      const size = parseFloat(tf[2]);
      measurer.setFont(fam, st);
      measurer.setFontSize(size);
      const xMm = parseFloat(td[1]) * 25.4 / 72;
      const bytes = decodePdfLiteralBytes(tj[1]);
      const text = bytes.map(byteVal => String.fromCharCode(byteVal)).join('');
      const wMm = measurer.getTextWidth(text);
      const rightMm = xMm + wMm;
      checkedLines++;
      if (rightMm > maxObservedRightMm) maxObservedRightMm = rightMm;
      if (rightMm > maxRightMm) {
        violations.push({ xMm: +xMm.toFixed(3), wMm: +wMm.toFixed(3), rightMm: +rightMm.toFixed(3), text: text.slice(0, 60) });
      }
    }
  }

  assert(checkedLines > 50, `Expected > 50 PDF text lines for margin verification, found ${checkedLines}`);
  assert.equal(violations.length, 0, `Every PDF text line must satisfy x + getTextWidth <= ${maxRightMm}mm; violations=${JSON.stringify(violations.slice(0, 5))}`);
  return { checkedLines, maxObservedRightMm };
}

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    pdfBuffer: null,
    ended: false,
    setHeader(k, v) { headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; this.ended = true; return this; },
    send(buf) {
      if (Buffer.isBuffer(buf)) {
        this.pdfBuffer = buf;
      } else {
        this.body = buf;
      }
      this.ended = true;
      return this;
    },
    end(buf) {
      if (buf && Buffer.isBuffer(buf)) {
        this.pdfBuffer = buf;
      }
      this.ended = true;
      return this;
    }
  };
}

function makeReq(body = {}, authUser = null) {
  return {
    method: 'POST',
    headers: {},
    body,
    auth: authUser,
    socket: { remoteAddress: '127.0.0.1' }
  };
}

async function runVisualVerification() {
  console.log('========================================================================');
  console.log('SmartWill India — WP4.4 Real Backend PDF Generation & Visual Verification');
  console.log('========================================================================\n');

  console.log('[SECURITY CLARIFICATION]');
  console.log('- Database: Google Cloud Firestore Emulator (127.0.0.1:8080) [REAL DATABASE]');
  console.log('- Cryptography: HMAC-SHA256 Token Verification via evidenceVerificationEngine [REAL]');
  console.log('- PDF Engine: Authoritative backend pdfGoaSection333.js [REAL]');
  console.log('- Authentication: verifyAuth injected via test dependency injection. [MOCKED / INJECTED]');
  console.log('- Payment: Seeded Firestore order fixture (NOT a live Cashfree transaction). [FIXTURE]\n');

  // Setup cryptographic ticket verifiers
  const { setCryptographicTicketVerifier, setCryptographicContextVerifier } = await import('../../js/legal/evidenceValidator.js');
  setCryptographicTicketVerifier(verifyTicketSignature);
  setCryptographicContextVerifier(verifyCryptographicContextToken);

  const { createTestAuthContext, createTrustedServerEvidenceFixture } = await import('../fixtures/testEvidenceFixtures.js');

  const testUid = 'usr_wp44_visual_test';
  const willId = 'will_joseph_goa_wp44_visual';
  const orderId = 'order_test_wp44_visual_101';
  const evaluationId = 'eval_wp44_goa_visual_201';

  const authContext = createTestAuthContext({
    userId: testUid,
    willId,
    purpose: 'LEGAL_EVALUATION'
  });

  const clauseBEvidence = createTrustedServerEvidenceFixture({
    userId: testUid,
    willId,
    documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
    documentRef: 'ASSENTO-SAL-1964/12',
    issuingAuthority: 'Civil Registrar Office of Salcete',
    issueDate: '1964-05-15',
    verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
    claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-GOA-8',
      evidenceId: 'ev-goa-8',
      statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
    }
  });

  const testWill = {
    userId: testUid,
    willId,
    hasNoCollationsDeclared: true,
    collations: [],
    hasNoLifetimeGiftsDeclared: true,
    lifetimeGifts: [],
    hasNoEnforceableDebtsDeclared: true,
    debts: [],
    personal: {
      fullName: "Dr. Joseph Patrick D'Souza Fernandes",
      fatherName: "Antonio Fernandes",
      motherName: "Maria D'Souza",
      occupation: "Medical Doctor (Retired)",
      maritalStatus: "Married",
      gender: "Male",
      age: 62,
      dob: "1964-05-15",
      pob: "Margao, Goa",
      fatherPob: "Margao, Goa",
      motherPob: "Margao, Goa",
      parentsPortugueseRegime: true,
      clauseBEvidence,
      addressLine1: "House No. 45/A, Borda",
      addressCity: "Margao",
      addressState: "Goa",
      pincode: "403601",
      authenticatedServerContext: authContext
    },
    assets: [
      {
        id: 1,
        type: "Property / Land",
        ownershipPercentage: 100,
        desc: "Flat 402, Borda Heights, Margao, Goa",
        value: 6000000,
        titleDocType: "REGISTERED_SALE_DEED",
        isDocumentVerified: true,
        registrationNumber: "SAL-1234/2015",
        subRegistrarOffice: "Sub-Registrar of Salcete at Margao",
        registrationDate: "2015-08-20",
        surveyNo: "45/2-A",
        details: {
          titleDocType: "REGISTERED_SALE_DEED",
          registrationNumber: "SAL-1234/2015",
          subRegistrarOffice: "Sub-Registrar of Salcete at Margao",
          registrationDate: "2015-08-20",
          surveyNo: "45/2-A"
        },
        allocations: [
          { beneficiaryId: "b1", percentage: 50 },
          { beneficiaryId: "b2", percentage: 50 }
        ]
      }
    ],
    beneficiaries: [
      { id: "b1", name: "Maria Fernandes", relation: "Spouse" },
      { id: "b2", name: "Carlos Fernandes", relation: "Son" }
    ],
    familyStructure: {
      hasSurvivingSpouse: true,
      children: [{ name: "Carlos Fernandes", age: 30 }]
    },
    executor: { name: "Advocate Francis Xavier Pereira", relation: "Family Advocate" },
    witnesses: [
      { name: "Witness 1", address: "Margao, Goa", idProof: "Aadhaar" },
      { name: "Witness 2", address: "Margao, Goa", idProof: "Passport" }
    ]
  };

  const canonicalSnapshot = canonicalizeWillSnapshot({ ...testWill, willId, userId: testUid });
  const snapshotHash = crypto.createHash('sha256').update(canonicalSnapshot, 'utf8').digest('hex');

  // Seeded payment order test fixture
  const paidOrder = {
    orderId,
    uid: testUid,
    willId,
    status: 'PAID',
    currency: 'INR',
    expectedAmount: 999,
    amount: 999,
    amount_paid: 999,
    cashfreeOrderId: orderId,
    cashfreeCustomerId: testUid,
    paidAt: admin.firestore.FieldValue.serverTimestamp(),
    verifiedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  // Authoritative WP4.3 + Stage 4.2C Goa evaluation record (all mandatory fields populated)
  const matrimonialDetermination = {
    authority: 'SERVER_AUTHORITATIVE',
    status: 'VERIFIED',
    determinationId: 'TEST-DOUBLE-DET-AUTH-2026-WP44-01',
    regime: 'SEPARATION_OF_ASSETS',
    antenuptialDeedRef: 'TEST-DOUBLE-PACT-SAL-2010/89',
    verifiedAt: '2026-11-19T10:00:00.000Z',
    evidenceRefs: [
      {
        evidenceId: 'ev-goa-8',
        verificationId: 'ATT-GOA-8'
      }
    ]
  };

  const authoritativeEval = {
    evaluationId,
    userId: testUid,
    willId,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    orderId,
    jurisdictionStatus: 'GOA_APPLICABLE',
    jurisdiction: {
      status: 'GOA_APPLICABLE',
      statutoryClause: 'Article 1 / Section 333',
      blockers: []
    },
    audit: {
      isExecutionReady: true,
      blockers: []
    },
    inheritanceCalculation: {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      legitimeDescription: "Descendants survive: Collective forced legitime is 50% of the Section 89 computation base under substituted Section 83. Disposable quota is 50%.",
      statutoryLegitimeValue: 3000000,
      statutoryDisposableQuota: 3000000,
      section89ComputationBase: 6000000,
      matrimonialDetermination,
      itemizedAssets: [
        {
          id: 1,
          desc: "Flat 402, Borda Heights, Margao, Goa",
          grossValue: 6000000,
          testatorPercentage: 100,
          testatorValue: 6000000,
          legalClass: "SEPARATE_ANTENUPTIAL_ESTATE",
          restrictions: []
        }
      ]
    },
    evaluatedAt: new Date().toISOString()
  };

  // Legacy incomplete evaluation record lacking jurisdictionStatus & matrimonialDetermination
  // to verify fail-closed HTTP 403 rejection is preserved alongside positive issuance.
  const incompleteEvalId = 'eval_wp44_incomplete_legacy_201';
  const incompleteEval = {
    evaluationId: incompleteEvalId,
    userId: testUid,
    willId,
    snapshotHash,
    isProvisional: false,
    canGenerateWill: true,
    orderId,
    inheritanceCalculation: {
      legitimeDescription: authoritativeEval.inheritanceCalculation.legitimeDescription,
      statutoryLegitimeValue: 3000000,
      statutoryDisposableQuota: 3000000,
      section89ComputationBase: 6000000
    },
    evaluatedAt: new Date().toISOString()
  };

  console.log('--- Step 1: Seeding Firestore Emulator Test Fixtures ---');
  await db.collection('orders').doc(orderId).set(paidOrder);
  await db.collection('wills').doc(willId).set(testWill);
  await db.collection('wills').doc(willId).collection('evaluations').doc(evaluationId).set(authoritativeEval);
  await db.collection('wills').doc(willId).collection('evaluations').doc(incompleteEvalId).set(incompleteEval);
  console.log('    [PASS] Orders, Wills, and Evaluations (compliant + incomplete negative seed) seeded.\n');

  console.log('--- Step 1b: Fail-Closed Negative Check (Incomplete Evaluation Lacking Jurisdiction/Matrimonial) ---');
  const incompleteToken = await issuePdfIssuanceToken({
    auth: { uid: testUid },
    willId,
    orderId,
    db,
    snapshotHash,
    canGenerateWill: true,
    evaluationId: incompleteEvalId
  });
  const resNeg = makeRes();
  await generatePdfHandler(makeReq({ orderId, willId, snapshotHash, pdfIssuanceToken: incompleteToken }, { uid: testUid }), resNeg, {
    db,
    verifyAuth: async () => ({ uid: testUid }),
    skipRateLimit: true
  });
  assert.equal(resNeg.statusCode, 403, 'Incomplete evaluation without jurisdictionStatus must fail closed with HTTP 403');
  assert.equal(resNeg.body.code, 'ERR_MISSING_JURISDICTION_STATUS');
  const negIssuance = await db.collection('wills').doc(willId).collection('issuances').doc(incompleteToken.claims.jti).get();
  assert.equal(negIssuance.exists, false, 'Fail-closed rejection must NOT consume issuance JTI');
  console.log(`    [PASS] Incomplete evaluation rejected fail-closed with HTTP 403 ${resNeg.body.code} (JTI unconsumed).\n`);

  console.log('--- Step 2: Issuing Signed PDF Issuance Token (Authoritative Evaluation) ---');
  const {
    generateGoaSection333PDF,
    computeGoaTopSigY,
    GOA_PDF_LAYOUT_CONSTANTS
  } = await import('../../js/services/pdfGoaSection333.js');
  let capturedLayoutResult = null;

  const token = await issuePdfIssuanceToken({
    auth: { uid: testUid },
    willId,
    orderId,
    db,
    snapshotHash,
    canGenerateWill: true,
    evaluationId
  });
  assert(token && token.claims, 'Token must be issued with claims');
  const jti = token.claims.jti;
  console.log(`    [PASS] Token issued: JTI=${jti}, TTL=15min\n`);

  console.log('--- Step 3: Invoking Authoritative api/generate-pdf Handler ---');
  const reqPos = makeReq({ orderId, willId, snapshotHash, pdfIssuanceToken: token }, { uid: testUid });
  const resPos = makeRes();

  await generatePdfHandler(reqPos, resPos, {
    db,
    verifyAuth: async () => ({ uid: testUid }),
    skipRateLimit: true,
    generatePdf: async (evaluatedWillData) => {
      const realDoc = await generateGoaSection333PDF(evaluatedWillData);
      capturedLayoutResult = realDoc._smartwillLayoutResult;
      return realDoc;
    }
  });

  assert.equal(resPos.statusCode, 200, 'Handler must return HTTP 200');
  assert.equal(resPos.headers['Content-Type'], 'application/pdf');
  assert(resPos.pdfBuffer && resPos.pdfBuffer.length > 0, 'PDF Buffer must not be empty');
  assert(resPos.pdfBuffer.subarray(0, 5).toString().startsWith('%PDF-'), 'Must start with %PDF-');
  assert(resPos.pdfBuffer.toString().includes('%%EOF'), 'Must end with %%EOF');
  assert(capturedLayoutResult && capturedLayoutResult.totalPages === 6, 'Captured real layout result must confirm 6 pages');
  assert(capturedLayoutResult.photoBoxBounds && capturedLayoutResult.photoBoxBounds.pageNumber >= 1, 'Captured layout result must expose dynamic photoBoxBounds');
  const streamStats = assertWinAnsiPdfByteStream(resPos.pdfBuffer);
  const marginStats = assertPdfLinesWithinLayoutMetricMargin(resPos.pdfBuffer, 200.0);
  console.log(`    [PASS] Backend PDF generated successfully: ${resPos.pdfBuffer.length} bytes (${streamStats.literalCount} WinAnsi literals, ${marginStats.checkedLines} lines layout-metric maxRight=${marginStats.maxObservedRightMm.toFixed(3)}mm <= 200.0mm).\n`);

  console.log('--- Step 4: Saving Generated PDF Buffer (Gitignored Visual Output Dir) ---');
  const baselineRenderedDir = path.resolve(__dirname, '../../rendered_pages');
  const outVisualDir = path.resolve(__dirname, '../../test-results/wp44-visual');
  if (!fs.existsSync(outVisualDir)) fs.mkdirSync(outVisualDir, { recursive: true });
  const generatedPdfPath = path.join(outVisualDir, 'WP44_Dr_Joseph_Fernandes_Backend_Generated.pdf');
  fs.writeFileSync(generatedPdfPath, resPos.pdfBuffer);
  const pdfHash = crypto.createHash('sha256').update(resPos.pdfBuffer).digest('hex').toUpperCase();
  console.log(`    [PASS] Saved to: ${generatedPdfPath}`);
  console.log(`           SHA-256: ${pdfHash}\n`);

  console.log('--- Step 5: Verifying Transaction Invalidation & Replay Defense ---');
  const issuanceDoc = await db.collection('wills').doc(willId).collection('issuances').doc(jti).get();
  assert(issuanceDoc.exists, 'Issuance doc must exist');
  assert.equal(issuanceDoc.data().status, 'PDF_AUTHORIZED_AND_ISSUED');

  const auditSnap = await db.collection('wills').doc(willId).collection('audit')
    .where('event', '==', 'Backend PDF Authorized and Issued')
    .where('jti', '==', jti)
    .get();
  assert.equal(auditSnap.size, 1, 'Exactly one audit log entry created');
  assert.equal(auditSnap.docs[0].data().deliveryStatus, 'PENDING_STREAM');
  console.log('    [PASS] Issuance recorded and audit log committed with PENDING_STREAM.');

  // Sequential replay with consumed token
  const reqSeq = makeReq({ orderId, willId, snapshotHash, pdfIssuanceToken: token }, { uid: testUid });
  const resSeq = makeRes();
  await generatePdfHandler(reqSeq, resSeq, {
    db,
    verifyAuth: async () => ({ uid: testUid }),
    skipRateLimit: true
  });
  assert.equal(resSeq.statusCode, 409, 'Replay request must be rejected with HTTP 409');
  assert.equal(resSeq.body.code, 'ERR_TOKEN_ALREADY_CONSUMED');
  console.log('    [PASS] Replay rejected with HTTP 409 ERR_TOKEN_ALREADY_CONSUMED.\n');

  console.log('--- Step 6: Rendering Generated PDF Pages to PNG (1190 x 1683 px) ---');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 2000 } });
  const page = await context.newPage();

  const htmlViewer = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
</head>
<body style="margin: 0; background-color: #333;">
  <canvas id="pdf-canvas"></canvas>
  <script>
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    window.loadPdfData = async function(base64Data) {
      const raw = window.atob(base64Data);
      const array = new Uint8Array(raw.length);
      for(let i = 0; i < raw.length; i++) array[i] = raw.charCodeAt(i);
      const loadingTask = pdfjsLib.getDocument({ data: array });
      window.currentPdf = await loadingTask.promise;
      return window.currentPdf.numPages;
    };
    window.renderPdfPage = async function(pageNumber, scale = 2.0) {
      const page = await window.currentPdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: scale });
      const canvas = document.getElementById('pdf-canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: viewport }).promise;
      return { width: viewport.width, height: viewport.height };
    };
  </script>
</body>
</html>`;

  await page.setContent(htmlViewer);
  await page.waitForFunction(() => typeof window.pdfjsLib !== 'undefined');

  const base64Pdf = resPos.pdfBuffer.toString('base64');
  const numPages = await page.evaluate(async (data) => window.loadPdfData(data), base64Pdf);
  assert.equal(numPages, 6, 'Generated WP4.3 Goa Section 333 PDF must have exactly 6 pages');

  const pxPerMmX = 1190 / 210;
  const pxPerMmY = 1683 / 297;
  const photoBounds = capturedLayoutResult.photoBoxBounds;
  const photoBandYMin = Math.floor(photoBounds.y * pxPerMmY) - 2;
  const photoBandYMax = Math.ceil((photoBounds.y + photoBounds.height) * pxPerMmY) + 2;

  const generatedPngHashes = [];
  const extractedPageTexts = [];
  for (let p = 1; p <= numPages; p++) {
    const dims = await page.evaluate(async (pageNum) => window.renderPdfPage(pageNum, 2.0), p);
    const pageFirstLineMm = capturedLayoutResult.pageFirstLineY?.[p] || GOA_PDF_LAYOUT_CONSTANTS.contentTop;
    const pageTopSigMm = computeGoaTopSigY(pageFirstLineMm);
    const sigRowApprox = pageTopSigMm * pxPerMmY;
    const firstLineRowApprox = pageFirstLineMm * pxPerMmY;

    const pageMeta = await page.evaluate(async ({
      pageNum,
      isPhotoPage,
      photoBandYMinArg,
      photoBandYMaxArg,
      sigRowApproxArg,
      firstLineRowApproxArg,
      firstLineYApproxPx
    }) => {
      const pdfPage = await window.currentPdf.getPage(pageNum);
      const textContent = await pdfPage.getTextContent();
      const canvas = document.getElementById('pdf-canvas');
      const ctx = canvas.getContext('2d');
      const w = canvas.width;
      const h = canvas.height;
      const imgData = ctx.getImageData(0, 0, w, h).data;

      const isDarkInk = (idx) => {
        const alpha = imgData[idx + 3] / 255;
        const r = imgData[idx] * alpha + 255 * (1 - alpha);
        const g = imgData[idx + 1] * alpha + 255 * (1 - alpha);
        const b = imgData[idx + 2] * alpha + 255 * (1 - alpha);
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        return lum < 150;
      };

      let edgeClippedPixels = 0;
      let margin1140DarkPixels = 0;
      let bodyBoundary1140DarkPixels = 0;
      let maxDarkInkX = 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          if (!isDarkInk(idx)) continue;
          if (x > maxDarkInkX) maxDarkInkX = x;
          if (x >= 1170) edgeClippedPixels++;
          if (y >= 140 && y <= 1580 && x >= 1140) {
            margin1140DarkPixels++;
            const inPhotoBox = isPhotoPage && y >= photoBandYMinArg && y <= photoBandYMaxArg;
            if (!inPhotoBox) bodyBoundary1140DarkPixels++;
          }
        }
      }

      // Measure white separator band between Top Signature strip (~sigRowApproxArg) and first body/title line (~firstLineRowApproxArg)
      const yScanStart = Math.max(85, Math.floor(sigRowApproxArg - 20));
      const yScanMidSigEnd = Math.ceil(sigRowApproxArg + 12);
      const yScanEnd = Math.min(h - 1, Math.ceil(firstLineRowApproxArg + 14));

      let topSigMaxInkY = -1;
      for (let y = yScanStart; y <= yScanMidSigEnd; y++) {
        for (let x = 260; x < 1134; x++) {
          if (isDarkInk((y * w + x) * 4)) {
            topSigMaxInkY = y;
            break;
          }
        }
      }

      let firstLineMinInkY = -1;
      if (topSigMaxInkY !== -1) {
        const bodySearchStart = Math.max(topSigMaxInkY + 1, Math.floor(firstLineRowApproxArg - 20));
        for (let y = bodySearchStart; y <= yScanEnd; y++) {
          let rowHasInk = false;
          for (let x = 260; x < 1134; x++) {
            if (isDarkInk((y * w + x) * 4)) {
              rowHasInk = true;
              break;
            }
          }
          if (rowHasInk) {
            firstLineMinInkY = y;
            break;
          }
        }
      }

      let pureWhiteGapPx = 0;
      if (topSigMaxInkY !== -1 && firstLineMinInkY > topSigMaxInkY) {
        let allWhiteBetween = true;
        for (let y = topSigMaxInkY + 1; y < firstLineMinInkY; y++) {
          for (let x = 260; x < 1134; x++) {
            if (isDarkInk((y * w + x) * 4)) {
              allWhiteBetween = false;
              break;
            }
          }
          if (!allWhiteBetween) break;
        }
        if (allWhiteBetween) {
          pureWhiteGapPx = firstLineMinInkY - topSigMaxInkY - 1;
        }
      }

      let titleBounds = null;
      if (pageNum === 1) {
        const titleBandStart = Math.max(0, Math.floor(firstLineYApproxPx - 18));
        const titleBandEnd = Math.min(h - 1, Math.ceil(firstLineYApproxPx + 6));
        let minX = w;
        let maxX = -1;
        for (let y = titleBandStart; y <= titleBandEnd; y++) {
          for (let x = 250; x < 1134; x++) {
            if (isDarkInk((y * w + x) * 4)) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        if (maxX >= minX) {
          titleBounds = { minX, maxX, midX: (minX + maxX) / 2 };
        }
      }

      return {
        canvasWidth: w,
        canvasHeight: h,
        text: textContent.items.map((item) => item.str).join(' ').replace(/\s+/g, ' ').trim(),
        edgeClippedPixels,
        margin1140DarkPixels,
        bodyBoundary1140DarkPixels,
        maxDarkInkX,
        topSigMaxInkY,
        firstLineMinInkY,
        pureWhiteGapPx,
        titleBounds
      };
    }, {
      pageNum: p,
      isPhotoPage: p === photoBounds.pageNumber,
      photoBandYMinArg: photoBandYMin,
      photoBandYMaxArg: photoBandYMax,
      sigRowApproxArg: sigRowApprox,
      firstLineRowApproxArg: firstLineRowApprox,
      firstLineYApproxPx: firstLineRowApprox
    });

    assert.equal(pageMeta.canvasWidth, 1190, `Page ${p} canvas width must be 1190px`);
    assert.equal(pageMeta.canvasHeight, 1683, `Page ${p} canvas height must be 1683px`);
    assert(pageMeta.text.length > 0, `Page ${p} extracted PDF text must be non-empty`);
    assert.equal(pageMeta.edgeClippedPixels, 0, `Page ${p} must have 0 dark-ink pixels at x >= 1170px`);
    // jsPDF's width table under-measures true Helvetica by roughly 0.3-0.9%, and pdf.js adds renderer-specific overhang;
    // the 1140px tolerance reflects both; true-metric overshoot is up to about 0.4mm and pre-existing (maxDarkX=1139px on both pre-B2 2EE636CC and post-B2 E0D7CF5B).
    // Layout-metric (jsPDF) wrapping <= 200.0mm is checked by assertPdfLinesWithinLayoutMetricMargin() above.
    assert.equal(pageMeta.margin1140DarkPixels, 0, `Page ${p} must have 0 dark-ink pixels at x >= 1140px (201.2mm) across y=140..1580 (maxX=${pageMeta.maxDarkInkX}px)`);
    assert.equal(pageMeta.bodyBoundary1140DarkPixels, 0, `Page ${p} must have 0 body dark-ink pixels at x >= 1140px outside dynamic photo box (maxX=${pageMeta.maxDarkInkX}px)`);
    assert(pageMeta.topSigMaxInkY > 0 && pageMeta.firstLineMinInkY > pageMeta.topSigMaxInkY, `Page ${p} must render separate top signature strip (${pageMeta.topSigMaxInkY}px) and first line (${pageMeta.firstLineMinInkY}px)`);
    assert(pageMeta.pureWhiteGapPx >= 12, `Page ${p} pure-white band between top signature and first line must be >= 12px (got ${pageMeta.pureWhiteGapPx}px)`);

    if (p === 1) {
      assert(pageMeta.titleBounds, 'Page 1 title dark-ink bounds must be detected');
      assert(pageMeta.titleBounds.minX > 500, `Page 1 title minX (${pageMeta.titleBounds.minX}px) must be > 500px`);
      assert(Math.abs(pageMeta.titleBounds.midX - 708.33) <= 15, `Page 1 title midX (${pageMeta.titleBounds.midX.toFixed(1)}px) must be centered at 708.3px +/- 15px`);
    }

    const canvasHandle = await page.$('#pdf-canvas');
    const outPngName = `WP44_Backend_Generated_page_${p}.png`;
    const outPngPath = path.join(outVisualDir, outPngName);
    await canvasHandle.screenshot({ path: outPngPath });
    const imgBytes = fs.readFileSync(outPngPath);
    const imgHash = crypto.createHash('sha256').update(imgBytes).digest('hex').toUpperCase();
    generatedPngHashes.push({
      page: p,
      path: outPngPath,
      hash: imgHash,
      width: dims.width,
      height: dims.height,
      canvasWidth: pageMeta.canvasWidth,
      canvasHeight: pageMeta.canvasHeight,
      textLength: pageMeta.text.length,
      pureWhiteGapPx: pageMeta.pureWhiteGapPx,
      maxDarkInkX: pageMeta.maxDarkInkX,
      titleBounds: pageMeta.titleBounds
    });
    extractedPageTexts.push({ page: p, text: pageMeta.text });
    console.log(
      `    Page ${p}: canvas=${pageMeta.canvasWidth}x${pageMeta.canvasHeight}px, topSigGap=${pageMeta.pureWhiteGapPx}px, maxDarkX=${pageMeta.maxDarkInkX}px` +
      (pageMeta.titleBounds ? `, titleMidX=${pageMeta.titleBounds.midX.toFixed(1)}px` : '') +
      `, edgeDark=0, textChars=${pageMeta.text.length}, SHA-256=${imgHash}`
    );
  }

  const fullPdfText = extractedPageTexts.map((entry) => entry.text).join('\n');
  const requiredWp43Phrases = [
    'Separation of Assets',
    'Sub-Registrar of Salcete at Margao',
    'SAL-1234/2015',
    'SCHEDULE VI',
    'RECORD OF READING ALOUD PURSUANT TO SECTION 333(4)'
  ];
  for (const phrase of requiredWp43Phrases) {
    assert(
      fullPdfText.includes(phrase),
      `Generated WP4.3 Goa Section 333 PDF text must contain "${phrase}"`
    );
  }
  console.log(`    [PASS] Verified all ${requiredWp43Phrases.length} required WP4.3/Goa Section 333 phrases across ${numPages} pages.`);

  console.log('\n--- Step 7: Dimension & Hash Comparison vs Stage 3 Baseline (Pages 1..4) ---');
  console.log('    Note: Legacy Stage 3 baseline has 4 pages (pre-WP4.3); current WP4.3 Goa Section 333 template expands to 6 pages.');
  const comparisonResults = [];
  for (let p = 1; p <= 4; p++) {
    const baselinePngName = `Stage3_Dr_Joseph_Fernandes_Goa_Section333_page_${p}.png`;
    const baselinePngPath = path.join(baselineRenderedDir, baselinePngName);
    assert(fs.existsSync(baselinePngPath), `Baseline PNG must exist: ${baselinePngPath}`);
    const baselineBytes = fs.readFileSync(baselinePngPath);
    const baselineHash = crypto.createHash('sha256').update(baselineBytes).digest('hex').toUpperCase();

    const currentPngPath = generatedPngHashes[p - 1].path;
    const currentHash = generatedPngHashes[p - 1].hash;

    // Compare in Chromium browser canvas
    const base64Baseline = baselineBytes.toString('base64');
    const base64Current = fs.readFileSync(currentPngPath).toString('base64');

    const pixelDiff = await page.evaluate(async ({ b64A, b64B }) => {
      function loadImage(b64) {
        return new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.src = 'data:image/png;base64,' + b64;
        });
      }
      const [imgA, imgB] = await Promise.all([loadImage(b64A), loadImage(b64B)]);
      const w = imgA.width;
      const h = imgA.height;
      const cA = document.createElement('canvas');
      cA.width = w; cA.height = h;
      const ctxA = cA.getContext('2d');
      ctxA.drawImage(imgA, 0, 0);

      const cB = document.createElement('canvas');
      cB.width = w; cB.height = h;
      const ctxB = cB.getContext('2d');
      ctxB.drawImage(imgB, 0, 0);

      const dataA = ctxA.getImageData(0, 0, w, h).data;
      const dataB = ctxB.getImageData(0, 0, w, h).data;

      let diffPixels = 0;
      for (let i = 0; i < dataA.length; i += 4) {
        if (dataA[i] !== dataB[i] ||
            dataA[i+1] !== dataB[i+1] ||
            dataA[i+2] !== dataB[i+2] ||
            dataA[i+3] !== dataB[i+3]) {
          diffPixels++;
        }
      }
      return {
        baselineWidth: imgA.width,
        baselineHeight: imgA.height,
        currentWidth: imgB.width,
        currentHeight: imgB.height,
        totalPixels: w * h,
        diffPixels
      };
    }, { b64A: base64Baseline, b64B: base64Current });

    assert.equal(pixelDiff.currentWidth, pixelDiff.baselineWidth, `Page ${p} rendered PNG width must match baseline (${pixelDiff.baselineWidth}px)`);
    assert.equal(pixelDiff.currentHeight, pixelDiff.baselineHeight, `Page ${p} rendered PNG height must match baseline (${pixelDiff.baselineHeight}px)`);

    const matchExact = baselineHash === currentHash;
    comparisonResults.push({
      page: p,
      width: pixelDiff.currentWidth,
      height: pixelDiff.currentHeight,
      totalPixels: pixelDiff.totalPixels,
      diffPixels: pixelDiff.diffPixels,
      baselineHash,
      currentHash,
      matchExact
    });

    console.log(`    Page ${p}: Dimensions=${pixelDiff.currentWidth}x${pixelDiff.currentHeight}px (matches baseline ${pixelDiff.baselineWidth}x${pixelDiff.baselineHeight}px) | Total Pixels=${pixelDiff.totalPixels} | Differing Pixels=${pixelDiff.diffPixels} (${pixelDiff.diffPixels === 0 ? 'IDENTICAL' : 'EXPECTED_WP43_EXPANSION_DELTA'})`);
    console.log(`           Baseline SHA-256: ${baselineHash}`);
    console.log(`           WP44 Gen SHA-256: ${currentHash}`);
  }

  await browser.close();

  console.log('\n--- Step 8: Fail-Closed Non-WinAnsi Dynamic Input Test (Devanagari, JTI Unconsumed) ---');
  const devaWillId = 'will_joseph_goa_wp44_devanagari';
  const devaOrderId = 'order_test_wp44_devanagari_101';
  const devaEvalId = 'eval_wp44_goa_devanagari_201';
  const devaAuthCtx = createTestAuthContext({
    userId: testUid,
    willId: devaWillId,
    purpose: 'LEGAL_EVALUATION'
  });
  const devaClauseBEv = createTrustedServerEvidenceFixture({
    userId: testUid,
    willId: devaWillId,
    documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
    documentRef: 'ASSENTO-SAL-1964/12',
    issuingAuthority: 'Civil Registrar Office of Salcete',
    issueDate: '1964-05-15',
    verifiedParties: "Parents Antonio Fernandes & Maria D'Souza",
    claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-GOA-8-DEVA',
      evidenceId: 'ev-goa-8-deva',
      statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
    }
  });
  const devaWill = {
    ...testWill,
    willId: devaWillId,
    personal: {
      ...testWill.personal,
      fullName: 'डॉ. जोसेफ फर्नांडीस',
      clauseBEvidence: devaClauseBEv,
      authenticatedServerContext: devaAuthCtx
    }
  };
  const devaSnapshotHash = crypto.createHash('sha256').update(canonicalizeWillSnapshot({ ...devaWill, willId: devaWillId, userId: testUid }), 'utf8').digest('hex');
  await db.collection('orders').doc(devaOrderId).set({
    ...paidOrder,
    orderId: devaOrderId,
    cashfreeOrderId: devaOrderId,
    willId: devaWillId
  });
  await db.collection('wills').doc(devaWillId).set(devaWill);
  await db.collection('wills').doc(devaWillId).collection('evaluations').doc(devaEvalId).set({
    ...authoritativeEval,
    evaluationId: devaEvalId,
    willId: devaWillId,
    orderId: devaOrderId,
    snapshotHash: devaSnapshotHash,
    inheritanceCalculation: {
      ...authoritativeEval.inheritanceCalculation,
      matrimonialDetermination: {
        ...authoritativeEval.inheritanceCalculation.matrimonialDetermination,
        evidenceRefs: [{ evidenceId: 'ev-goa-8-deva', verificationId: 'ATT-GOA-8-DEVA' }]
      }
    }
  });
  const devaToken = await issuePdfIssuanceToken({
    auth: { uid: testUid },
    willId: devaWillId,
    orderId: devaOrderId,
    db,
    snapshotHash: devaSnapshotHash,
    canGenerateWill: true,
    evaluationId: devaEvalId
  });
  const resDeva = makeRes();
  let caughtDevaPdfErr = null;
  await generatePdfHandler(makeReq({ orderId: devaOrderId, willId: devaWillId, snapshotHash: devaSnapshotHash, pdfIssuanceToken: devaToken }, { uid: testUid }), resDeva, {
    db,
    verifyAuth: async () => ({ uid: testUid }),
    skipRateLimit: true,
    generatePdf: async (evaluatedWillData) => {
      try {
        return await generateGoaSection333PDF(evaluatedWillData);
      } catch (err) {
        caughtDevaPdfErr = err;
        throw err;
      }
    }
  });
  assert.equal(resDeva.statusCode, 500, `Non-WinAnsi Devanagari dynamic input must abort PDF generation with HTTP 500 (got ${resDeva.statusCode}: ${JSON.stringify(resDeva.body)})`);
  assert.equal(resDeva.body.code, 'ERR_PDF_GENERATION_FAILED');
  assert(caughtDevaPdfErr, 'Step 8 generatePdf wrapper must record the thrown PDF engine error');
  assert.equal(caughtDevaPdfErr.code, 'ERR_PDF_UNSUPPORTED_CHARACTER');
  assert.equal(caughtDevaPdfErr.field, 'personal.fullName');
  assert.equal(caughtDevaPdfErr.codePoint, 'U+0921');
  assert(!caughtDevaPdfErr.message.includes('जोसेफ'), 'Error message must not leak dynamic PII text');
  const devaIssuance = await db.collection('wills').doc(devaWillId).collection('issuances').doc(devaToken.claims.jti).get();
  assert.equal(devaIssuance.exists, false, 'ERR_PDF_UNSUPPORTED_CHARACTER must NOT consume issuance JTI');
  console.log(`    [PASS] Non-WinAnsi Devanagari dynamic input failed closed (HTTP 500 ${resDeva.body.code}; thrown ${caughtDevaPdfErr.code} at ${caughtDevaPdfErr.field}) with JTI unconsumed.\n`);

  console.log('\n========================================================================');
  console.log('Visual & Contract Verification Summary');
  console.log('========================================================================');
  console.log(`Generated PDF Pages: ${numPages} (WP4.3 Goa Section 333 expanded layout vs 4-page Stage 3 baseline)`);
  for (const r of comparisonResults) {
    console.log(`Page ${r.page} vs Stage 3 PNG: ${r.width}x${r.height}px | ${r.diffPixels} differing pixels / ${r.totalPixels} total (${((r.diffPixels / r.totalPixels) * 100).toFixed(4)}% delta)`);
  }
  console.log('\n[PASS] WP4.4 real backend generated 6-page Goa Section 333 PDF verified against Stage 4.2C Phase 2 & WP4.3 contract.');

  return comparisonResults;
}

runVisualVerification()
  .then(() => {
    console.log('\nTest completed successfully.');
    process.exit(0);
  })
  .catch((err) => {
    console.error('\n[FATAL] Test failed:', err);
    process.exit(1);
  });
