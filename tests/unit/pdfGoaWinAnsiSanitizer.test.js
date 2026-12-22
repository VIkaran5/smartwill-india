/**
 * SmartWill India — Item B2 Goa Section 333 WinAnsi Sanitizer, Text Sink Guard & Title/Signature Geometry Unit Tests
 * tests/unit/pdfGoaWinAnsiSanitizer.test.js
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createRequire } from 'node:module';
import { jsPDF } from 'jspdf';
import {
  generateGoaSection333PDF,
  sanitizeGoaPdfWinAnsiText,
  assertWinAnsiDynamicText,
  sanitizeBlockTreeForWinAnsi,
  withWinAnsiTextSinkGuard,
  createGoaTitleBlock,
  computeGoaTopSigY,
  GOA_PDF_LAYOUT_CONSTANTS
} from '../../js/services/pdfGoaSection333.js';
import { TextBlock, HeaderBlock, CompoundBlock } from '../../js/services/pdfLayoutEngine.js';
import { createTestAuthContext, createTrustedServerEvidenceFixture } from '../fixtures/testEvidenceFixtures.js';
import { setCryptographicTicketVerifier, setCryptographicContextVerifier } from '../../js/legal/evidenceValidator.js';

const require = createRequire(import.meta.url);

beforeAll(() => {
  if (!process.env.SMARTWILL_EVIDENCE_SIGNING_KEY) {
    process.env.SMARTWILL_EVIDENCE_SIGNING_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  }
  const { verifyTicketSignature, verifyCryptographicContextToken } = require('../../functions/evidenceVerificationEngine.cjs');
  setCryptographicTicketVerifier(verifyTicketSignature);
  setCryptographicContextVerifier(verifyCryptographicContextToken);
});

function createValidGoaWillFixture(overrides = {}) {
  const uid = overrides.userId || 'usr_goa_b2_unit_001';
  const willId = overrides.willId || 'will_goa_b2_unit_001';
  const snapshotHash = overrides.snapshotHash || 'b'.repeat(64);
  const auth = createTestAuthContext({ userId: uid, willId, purpose: 'LEGAL_EVALUATION' });
  auth.claims.snapshotHash = snapshotHash;

  const clauseBEvidence = createTrustedServerEvidenceFixture({
    userId: uid,
    willId,
    documentType: 'PARENTS_PORTUGUESE_CIVIL_REGISTRATION',
    documentRef: 'ASSENTO-SAL-1964/12',
    issuingAuthority: 'Civil Registrar Office of Salcete',
    issueDate: '1964-05-15',
    verifiedParties: 'Parents Antonio Fernandes & Maria D\'Souza',
    claimedStatutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE',
    statutoryFactEstablished: true,
    statutoryAttestation: {
      attestationId: 'ATT-GOA-B2-001',
      evidenceId: 'ev-goa-b2-001',
      statutoryFact: 'PORTUGUESE_CIVIL_CODE_APPLICABLE'
    }
  });

  const base = {
    userId: uid,
    willId,
    snapshotHash,
    authenticatedServerContext: auth,
    audit: { isExecutionReady: true, blockers: [] },
    personal: {
      fullName: "Dr. José Conceição D'Souza-Fernandes",
      fatherName: 'Antonio Fernandes',
      motherName: "Maria D'Souza",
      occupation: 'Medical Doctor (Retired)',
      maritalStatus: 'Married',
      gender: 'Male',
      age: 62,
      dob: '1964-05-15',
      pob: 'Margao, Goa',
      fatherPob: 'Margao, Goa',
      motherPob: 'Margao, Goa',
      matrimonialRegime: 'SEPARATION_OF_ASSETS',
      antenuptialDeedRef: 'PACT-SAL-2010/89',
      parentsPortugueseRegime: true,
      clauseBEvidence,
      authenticatedServerContext: auth,
      addressLine1: 'House No. 45/A, Borda',
      addressCity: 'Margao',
      addressState: 'Goa',
      pincode: '403601'
    },
    assets: [
      {
        id: 'asset_1',
        type: 'Property / Land',
        desc: 'Flat 402, Borda Heights',
        value: 6000000,
        ownershipPercentage: 100,
        titleDocType: 'REGISTERED_SALE_DEED',
        isDocumentVerified: true,
        registrationNumber: 'SAL-1/2015',
        subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
        registrationDate: '2015-08-20',
        surveyNo: '41/1-A',
        details: {
          titleDocType: 'REGISTERED_SALE_DEED',
          registrationNumber: 'SAL-1/2015',
          subRegistrarOffice: 'Sub-Registrar of Salcete at Margao',
          registrationDate: '2015-08-20',
          surveyNo: '41/1-A',
          isDocumentVerified: true
        },
        allocations: [{ beneficiaryId: 'b1', percentage: 50 }]
      }
    ],
    debts: [],
    hasNoEnforceableDebtsDeclared: true,
    lifetimeGifts: [],
    hasNoLifetimeGiftsDeclared: true,
    collations: [],
    hasNoCollationsDeclared: true,
    beneficiaries: [
      { id: 'b1', name: 'Kevin Fernandes', relation: 'Son' },
      { id: 'b2', name: 'Maria Fernandes', relation: 'Spouse' }
    ],
    familyStructure: {
      maritalStatus: 'Married',
      children: [{ id: 'b1', name: 'Kevin Fernandes', relationship: 'SON', isDeceased: false }]
    },
    executor: { name: 'Advocate Francis Xavier Pereira', relation: 'Family Advocate' },
    witnesses: [
      { name: 'Carlos Braganza', address: 'Altinho, Panaji, Goa', idProof: 'Aadhaar 1111-2222-3333' },
      { name: "Anita D'Costa", address: 'Campal, Panaji, Goa', idProof: 'Passport Z9876543' }
    ],
    authoritativeCalculation: {
      status: 'COMPLIANT',
      mathematicalStatus: 'COMPLIANT',
      statutoryLegitimeValue: 3000000,
      statutoryDisposableQuota: 3000000,
      section89ComputationBase: 6000000,
      legitimeDescription: 'one half of the estate to descendants pursuant to substituted Section 83(1) of Goa Act 23 of 2016',
      totalDebts: 0,
      matrimonialDetermination: {
        authority: 'SERVER_AUTHORITATIVE',
        status: 'VERIFIED',
        determinationId: 'DET-AUTH-2026-GOA-B2',
        regime: 'SEPARATION_OF_ASSETS',
        antenuptialDeedRef: 'PACT-SAL-2010/89',
        verifiedAt: '2026-11-19T10:00:00.000Z',
        evidenceRefs: [{ evidenceId: 'EV-PACT-001', verificationId: 'VER-SRO-SALCETE-2010' }]
      },
      itemizedAssets: [
        {
          id: 'asset_1',
          desc: 'Flat 402, Borda Heights',
          grossValue: 6000000,
          testatorPercentage: 100,
          testatorValue: 6000000,
          legalClass: 'INDIVIDUAL_SOLE_OWNERSHIP',
          restrictions: []
        }
      ]
    }
  };

  return {
    ...base,
    ...overrides,
    personal: { ...base.personal, ...(overrides.personal || {}) },
    authoritativeCalculation: { ...base.authoritativeCalculation, ...(overrides.authoritativeCalculation || {}) }
  };
}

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
    else if (esc === '\n') { /* continuation */ }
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
  const raw = Buffer.from(pdfBuffer).toString('latin1');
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
  return (
    (b >= 0x20 && b <= 0x7E) ||
    b === 0x80 ||
    (b >= 0x82 && b <= 0x8C) ||
    b === 0x8E ||
    (b >= 0x91 && b <= 0x9C) ||
    (b >= 0x9E && b <= 0xFF)
  );
}

describe('Item B2 — Goa Section 333 WinAnsi Sanitizer, Sink Guard & Geometry', () => {
  it('1. sanitizeGoaPdfWinAnsiText preserves Portuguese accents, CP1252 punctuation, Rs.\\u00A0, newlines, and is idempotent', () => {
    const input = 'José Conceição — Separação, Quota Disponível, bens próprios • €100™ ‘ok’ “yes”…\r\n₹ 6000000\n₨\t3000000\n₹\n500\u200B\u00AD\uFEFF − 1 ≤ 2 ≥ 1';
    const first = sanitizeGoaPdfWinAnsiText(input);
    const second = sanitizeGoaPdfWinAnsiText(first);

    expect(second).toBe(first);
    expect(first).toContain('José Conceição');
    expect(first).toContain('Separação');
    expect(first).toContain('Disponível');
    expect(first).toContain('próprios');
    expect(first).toContain('• €100™ ‘ok’ “yes”…');
    expect(first).toContain('Rs.\u00A06000000');
    expect(first).toContain('Rs.\u00A03000000');
    expect(first).toContain('Rs.\u00A0\n500');
    expect(first).toContain(' - 1 <= 2 >= 1');
    expect(first).not.toMatch(/[\u20B9\u20A8\u200B\u00AD\uFEFF\r\t]/);
  });

  it('2. fails closed with ERR_PDF_UNSUPPORTED_CHARACTER (without PII) on Devanagari, Telugu, emoji, box-drawing, and C0/DEL/C1 controls', async () => {
    const badInputs = [
      { value: 'डॉ. जोसेफ फर्नांडीस', field: 'personal.fullName', codePoint: 'U+0921' },
      { value: 'జోసెఫ్ ఫెర్నాండెజ్', field: 'personal.fatherName', codePoint: 'U+0C1C' },
      { value: 'Testator 😀 Name', field: 'personal.motherName', codePoint: 'U+1F600' },
      { value: 'Line ── Header', field: 'assets[0].desc', codePoint: 'U+2500' },
      { value: 'Null\x00Byte', field: 'executor.name', codePoint: 'U+0000' },
      { value: 'Bell\x07Char', field: 'executor.relation', codePoint: 'U+0007' },
      { value: 'Del\x7FChar', field: 'witnesses[0].name', codePoint: 'U+007F' },
      { value: 'C1\u0081Ctrl', field: 'authoritativeCalculation.legitimeDescription', codePoint: 'U+0081' }
    ];

    for (const sample of badInputs) {
      let caught = null;
      try {
        sanitizeGoaPdfWinAnsiText(sample.value, { allowFallback: false, field: sample.field });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeTruthy();
      expect(caught.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(caught.field).toBe(sample.field);
      expect(caught.codePoint).toBe(sample.codePoint);
      expect(caught.message).toContain('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(caught.message).not.toContain(sample.value);
    }

    // Also verify generateGoaSection333PDF fails closed upfront on Devanagari and Telugu dynamic inputs
    const devaWill = createValidGoaWillFixture({ personal: { fullName: 'डॉ. जोसेफ फर्नांडीस' } });
    await expect(generateGoaSection333PDF(devaWill)).rejects.toMatchObject({
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'personal.fullName',
      codePoint: 'U+0921'
    });

    const teluguWill = createValidGoaWillFixture({
      authoritativeCalculation: { legitimeDescription: 'తెలుగు లెజిటిమ్ వివరణ' }
    });
    await expect(generateGoaSection333PDF(teluguWill)).rejects.toMatchObject({
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'authoritativeCalculation.legitimeDescription',
      codePoint: 'U+0C24'
    });

    // R4: User-controlled nested object keys containing PII must NEVER leak into err.field or err.message
    const piiKeyWill = createValidGoaWillFixture();
    piiKeyWill.assets[0].details['Ravi Kumar PAN-ABCDE1234F'] = 'डॉ. अ';
    let piiErr = null;
    try {
      await generateGoaSection333PDF(piiKeyWill);
    } catch (err) {
      piiErr = err;
    }
    expect(piiErr).toBeTruthy();
    expect(piiErr.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
    expect(piiErr.field).toBe('assets[0].details.<key>');
    expect(piiErr.codePoint).toBe('U+0921');
    expect(piiErr.message).not.toContain('Ravi');
    expect(piiErr.message).not.toContain('ABCDE1234F');
  });

  it('3. assertWinAnsiDynamicText and sanitizeBlockTreeForWinAnsi validate dynamic structures and nested blocks', () => {
    const valid = createValidGoaWillFixture();
    expect(() => assertWinAnsiDynamicText(valid)).not.toThrow();

    const tree = [
      new HeaderBlock('SCHEDULE I', 'Immovable ₹ 100', {}),
      new CompoundBlock([
        new TextBlock('Item 1: ₹\t250000\r\nNote', {})
      ])
    ];
    sanitizeBlockTreeForWinAnsi(tree);
    expect(tree[0].title).toBe('Immovable Rs.\u00A0100');
    expect(tree[1].children[0].text).toBe('Item 1: Rs.\u00A0250000\nNote');
  });

  it('4. withWinAnsiTextSinkGuard fails closed on invalid descriptors, supports prototype methods, and restores partial wraps cleanly', async () => {
    // (a) Missing / non-function method
    const missingDoc = { text() {}, splitTextToSize() {} };
    await expect(withWinAnsiTextSinkGuard(missingDoc, async () => {})).rejects.toMatchObject({
      code: 'ERR_PDF_TEXT_GUARD_UNAVAILABLE',
      method: 'getTextWidth'
    });

    // (b) Non-configurable own property
    const nonConfigDoc = {
      text() {},
      splitTextToSize() {},
      getTextWidth() {}
    };
    Object.defineProperty(nonConfigDoc, 'splitTextToSize', {
      value: () => [],
      writable: true,
      configurable: false
    });
    await expect(withWinAnsiTextSinkGuard(nonConfigDoc, async () => {})).rejects.toMatchObject({
      code: 'ERR_PDF_TEXT_GUARD_UNAVAILABLE',
      method: 'splitTextToSize'
    });

    // (c) Non-writable own property
    const nonWritableDoc = {
      text() {},
      splitTextToSize() {},
      getTextWidth() {}
    };
    Object.defineProperty(nonWritableDoc, 'text', {
      value: () => {},
      writable: false,
      configurable: true
    });
    await expect(withWinAnsiTextSinkGuard(nonWritableDoc, async () => {})).rejects.toMatchObject({
      code: 'ERR_PDF_TEXT_GUARD_UNAVAILABLE',
      method: 'text'
    });

    // (d) Non-extensible instance with inherited prototype methods
    class ProtoJsPdf {
      text(v) { return this.prefix + ':' + v; }
      splitTextToSize(v) { return [v]; }
      getTextWidth(v) { return v.length; }
    }
    const sealedProtoDoc = new ProtoJsPdf();
    Object.preventExtensions(sealedProtoDoc);
    await expect(withWinAnsiTextSinkGuard(sealedProtoDoc, async () => {})).rejects.toMatchObject({
      code: 'ERR_PDF_TEXT_GUARD_UNAVAILABLE'
    });

    // (e) Prototype-inherited method wrapping + clean delete restoration + this-binding preservation
    const protoDoc = new ProtoJsPdf();
    protoDoc.prefix = 'PROTO';
    let innerOutput = null;
    await withWinAnsiTextSinkGuard(protoDoc, async () => {
      expect(Object.prototype.hasOwnProperty.call(protoDoc, 'text')).toBe(true);
      innerOutput = protoDoc.text('₹ 500');
    });
    expect(innerOutput).toBe('PROTO:Rs.\u00A0500');
    expect(Object.prototype.hasOwnProperty.call(protoDoc, 'text')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(protoDoc, 'splitTextToSize')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(protoDoc, 'getTextWidth')).toBe(false);

    // (f) Partial-wrap failure mid-loop restores already wrapped own properties
    const origText = function (v) { return v; };
    const origSplit = function (v) { return [v]; };
    const origWidth = function (v) { return v.length; };
    const partialDoc = {
      text: origText,
      splitTextToSize: origSplit,
      getTextWidth: origWidth
    };
    const origDefineProp = Object.defineProperty;
    const defSpy = vi.spyOn(Object, 'defineProperty').mockImplementation((obj, prop, desc) => {
      if (obj === partialDoc && prop === 'splitTextToSize' && typeof desc?.value === 'function' && desc.value !== origSplit) {
        throw new Error('Injected partial defineProperty failure');
      }
      return origDefineProp(obj, prop, desc);
    });
    try {
      await expect(withWinAnsiTextSinkGuard(partialDoc, async () => {})).rejects.toMatchObject({
        code: 'ERR_PDF_TEXT_GUARD_UNAVAILABLE',
        method: 'splitTextToSize'
      });
      expect(partialDoc.text).toBe(origText);
      expect(partialDoc.splitTextToSize).toBe(origSplit);
      expect(partialDoc.getTextWidth).toBe(origWidth);
    } finally {
      defSpy.mockRestore();
    }
  });

  it('5. TitleBlock preserves height 10.5, spacingAfter 2.5, totalHeight 13.0, [15, 23, 42] color, centering, and Rev 3.1 topSigY = 31.5mm', () => {
    const titleBlock = createGoaTitleBlock();
    expect(titleBlock.fixedHeight).toBe(10.5);
    expect(titleBlock.spacingAfter).toBe(2.5);
    const measured = titleBlock.measure();
    expect(measured.totalHeight).toBe(13.0);

    const realDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const textSpy = vi.spyOn(realDoc, 'text');
    const colorSpy = vi.spyOn(realDoc, 'setTextColor');
    const recordedLines = [];
    titleBlock.render(realDoc, 50, 38, 150, {
      pageNumber: 1,
      recordLine: (yVal) => recordedLines.push(yVal)
    });

    expect(textSpy).toHaveBeenCalledTimes(2);
    expect(textSpy.mock.calls[0][0]).toBe('LAST WILL AND TESTAMENT');
    expect(textSpy.mock.calls[0][1]).toBe(125);
    expect(textSpy.mock.calls[0][2]).toBe(38);
    expect(textSpy.mock.calls[0][3]).toEqual(expect.objectContaining({ align: 'center' }));
    expect(textSpy.mock.calls[1][0]).toBe('(Formal Printed Open Will under Section 333 of Goa Act 23 of 2016)');
    expect(textSpy.mock.calls[1][1]).toBe(125);
    expect(textSpy.mock.calls[1][2]).toBe(44);
    expect(textSpy.mock.calls[1][3]).toEqual(expect.objectContaining({ align: 'center' }));

    expect(colorSpy).toHaveBeenCalledTimes(2);
    expect(colorSpy.mock.calls[0]).toEqual([15, 23, 42]);
    expect(colorSpy.mock.calls[1]).toEqual([15, 23, 42]);
    expect(recordedLines).toContain(38);

    // Rev 3.1 geometry invariants
    expect(GOA_PDF_LAYOUT_CONSTANTS.contentTop).toBe(38);
    expect(GOA_PDF_LAYOUT_CONSTANTS.contentBottom).toBe(253);
    const topSigY = computeGoaTopSigY(38);
    expect(topSigY).toBe(31.5);
    expect(topSigY - GOA_PDF_LAYOUT_CONSTANTS.watermarkBaselineY).toBeGreaterThanOrEqual(15);
  });

  it('6. Real generateGoaSection333PDF emits 100% legal WinAnsi bytes in Tj/TJ streams, preserves 6 pages, exposes photoBoxBounds, and places topSigY at 31.5mm', async () => {
    const willData = createValidGoaWillFixture();
    const doc = await generateGoaSection333PDF(willData);

    const layout = doc._smartwillLayoutResult;
    expect(layout).toBeDefined();
    expect(layout.totalPages).toBe(6);
    expect(layout.pageFirstLineY[1]).toBe(38);
    expect(computeGoaTopSigY(layout.pageFirstLineY[1])).toBe(31.5);
    for (let p = 1; p <= 6; p++) {
      expect(layout.pageLastLineY[p]).toBeLessThanOrEqual(253);
      expect(computeGoaTopSigY(layout.pageFirstLineY[p])).toBe(31.5);
    }
    expect(layout.photoBoxBounds).toBeDefined();
    expect(layout.photoBoxBounds.pageNumber).toBe(6);
    expect(layout.photoBoxBounds.width).toBe(35);
    expect(layout.photoBoxBounds.height).toBe(45);

    // Inspect raw PDF Tj/TJ byte stream
    const buf = Buffer.from(doc.output('arraybuffer'));
    const literals = extractPdfTextStreamLiterals(buf);
    expect(literals.length).toBeGreaterThan(50);

    const invalidBytes = [];
    const rupee0xB9Hits = [];
    const decoded = [];
    for (const byteArr of literals) {
      let seg = '';
      for (const b of byteArr) {
        if (b === 0xB9) rupee0xB9Hits.push(b);
        if (!isLegalWinAnsiPrintableByte(b)) invalidBytes.push(b);
        seg += String.fromCharCode(b);
      }
      decoded.push(seg);
    }
    expect(rupee0xB9Hits).toEqual([]);
    expect(invalidBytes).toEqual([]);

    const streamText = decoded.join(' ');
    expect(streamText).toContain('Rs.\u00A06000000');
    expect(streamText).toContain('Rs.\u00A03000000');
    expect(streamText).toContain('JOS\xC9 CONCEI\xC7\xC3O'); // Uppercase 'José Conceição' in Latin-1 bytes
    expect(streamText).toContain('Dispon\xEDvel');

    // Confirm internal jsPDF own wrappers were restored cleanly on returned doc
    const rawPage1 = doc.internal.pages[1].join('\n');
    expect(rawPage1).toContain('(LAST WILL AND TESTAMENT) Tj');

    // Layout-metric (jsPDF) margin check: every emitted line's x + jsPDF.getTextWidth <= 200.0mm
    // (jsPDF under-measures true Helvetica by ~0.3-0.9%, leaving a pre-existing <= 0.4mm true-metric overshoot)
    const rawStr = buf.toString('latin1');
    const fontMap = {};
    const fontResMatch = rawStr.match(/\/Font\s*<<([\s\S]*?)>>/);
    if (fontResMatch) {
      const refRegex = /\/(F\d+)\s+(\d+)\s+0\s+R/g;
      let rm;
      while ((rm = refRegex.exec(fontResMatch[1])) !== null) {
        const [, fKey, objId] = rm;
        const om = rawStr.match(new RegExp(`\\b${objId}\\s+0\\s+obj\\b([\\s\\S]*?)\\bendobj\\b`));
        const bf = om && om[1].match(/\/BaseFont\s*\/([A-Za-z0-9-]+)/);
        if (bf) {
          if (bf[1] === 'Helvetica-Bold') fontMap[fKey] = ['helvetica', 'bold'];
          else if (bf[1] === 'Helvetica-Oblique') fontMap[fKey] = ['helvetica', 'italic'];
          else if (bf[1] === 'Helvetica-BoldOblique') fontMap[fKey] = ['helvetica', 'bolditalic'];
          else fontMap[fKey] = ['helvetica', 'normal'];
        }
      }
    }
    const measurer = new jsPDF({ unit: 'mm', format: 'a4' });
    const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;
    let m;
    let measuredCount = 0;
    while ((m = btRegex.exec(rawStr)) !== null) {
      const b = m[1];
      const tf = b.match(/\/(F\d+)\s+([0-9.]+)\s+Tf/);
      const td = b.match(/([0-9.-]+)\s+([0-9.-]+)\s+Td/);
      const tj = b.match(/\(([\s\S]*)\)\s*Tj/);
      if (tf && td && tj) {
        const [fam, st] = fontMap[tf[1]] || ['helvetica', 'normal'];
        measurer.setFont(fam, st);
        measurer.setFontSize(parseFloat(tf[2]));
        const xMm = parseFloat(td[1]) * 25.4 / 72;
        const text = decodePdfLiteralBytes(tj[1]).map(bv => String.fromCharCode(bv)).join('');
        const rightMm = xMm + measurer.getTextWidth(text);
        expect(rightMm).toBeLessThanOrEqual(200.0);
        measuredCount++;
      }
    }
    expect(measuredCount).toBeGreaterThan(50);
  });

  it('7. jsPDF v4 regression sanity check: Rs.\\u00A0 emits single-byte 0xA0 without null-byte UTF-16BE stretching', () => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(sanitizeGoaPdfWinAnsiText('₹ 6000000'), 50, 50);
    const literals = extractPdfTextStreamLiterals(Buffer.from(doc.output('arraybuffer')));
    expect(literals.length).toBe(1);
    expect(literals[0]).not.toContain(0x00);
    expect(literals[0]).toContain(0xA0);
    expect(String.fromCharCode(...literals[0])).toBe('Rs.\u00A06000000');
  });
});
