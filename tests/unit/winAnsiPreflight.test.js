/**
 * SmartWill India — Stage 1 Shared WinAnsi Validator Parity & Unit Tests
 * tests/unit/winAnsiPreflight.test.js
 */

import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  sanitizeGoaPdfWinAnsiText as sharedSanitizeGoa,
  sanitizePdfWinAnsiText as sharedSanitizeGeneric,
  assertWinAnsiDynamicText as sharedAssert,
  findUnsupportedCharacter
} from '../../js/legal/winAnsiValidator.js';
import {
  sanitizeGoaPdfWinAnsiText as pdfReexportSanitize,
  assertWinAnsiDynamicText as pdfReexportAssert,
  findUnsupportedCharacter as pdfReexportFind
} from '../../js/services/pdfGoaSection333.js';

const require = createRequire(import.meta.url);

function createSampleWill(overrides = {}) {
  return {
    personal: {
      fullName: 'Dr. José Conceição Fernandes',
      fatherName: 'Antonio Fernandes',
      motherName: "Maria D'Souza",
      occupation: 'Doctor',
      maritalStatus: 'MARRIED',
      gender: 'Male',
      dob: '1964-05-15',
      pob: 'Margao, Goa',
      addressLine1: 'House 45/A, Borda',
      addressCity: 'Margao',
      pincode: '403601',
      ...(overrides.personal || {})
    },
    executor: {
      name: 'Adv. Francis Pereira',
      relation: 'Family Advocate',
      ...(overrides.executor || {})
    },
    assets: overrides.assets || [
      {
        id: 'asset_1',
        type: 'Property / Land',
        desc: 'Flat 402 — Separação & Quota Disponível',
        details: {
          registrationNumber: 'SAL-1234/2015',
          subRegistrarOffice: 'Sub-Registrar Salcete'
        }
      }
    ],
    beneficiaries: overrides.beneficiaries || [
      { id: 'b1', name: 'Kevin Fernandes', relation: 'Son' }
    ],
    witnesses: overrides.witnesses || [
      { name: 'Carlos Braganza', address: 'Panaji, Goa', idProof: 'Aadhaar XXXX-3333' }
    ],
    debts: overrides.debts || [],
    lifetimeGifts: overrides.lifetimeGifts || [],
    collations: overrides.collations || []
  };
}

describe('Stage 1 — Shared js/legal/winAnsiValidator.js Parity & Unit Suite', () => {
  it('1. pdfGoaSection333.js re-exports the exact shared functions without duplication', () => {
    expect(pdfReexportSanitize).toBe(sharedSanitizeGoa);
    expect(sharedSanitizeGeneric).toBe(sharedSanitizeGoa);
    expect(pdfReexportAssert).toBe(sharedAssert);
    expect(pdfReexportFind).toBe(findUnsupportedCharacter);
  });

  it('2. findUnsupportedCharacter defaults to normalize: true (Goa B2 semantics)', () => {
    const valid = createSampleWill({
      assets: [
        {
          type: 'Bank Account / FD',
          desc: 'SBI Account — ₹ 500000 • €100™ ‘ok’ “yes”… ≤ 10 ≥ 5 − 2',
          details: { note: '₨ 1000\u200B\u00AD\uFEFF' }
        }
      ]
    });
    expect(findUnsupportedCharacter(valid)).toEqual({
      ok: true,
      field: null,
      codePoint: null
    });
    expect(() => sharedAssert(valid)).not.toThrow();
  });

  it('3. findUnsupportedCharacter rejects ₹ and normalizable symbols when normalize: false (Non-Goa native-only gate)', () => {
    const rupeeWill = createSampleWill({
      assets: [{ type: 'Bank Account / FD', desc: 'SBI FD ₹500000', details: {} }]
    });
    expect(findUnsupportedCharacter(rupeeWill, { normalize: false })).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'assets[0].desc',
      codePoint: 'U+20B9'
    });

    const minusWill = createSampleWill({
      assets: [{ type: 'Bank Account / FD', desc: 'Balance − 500', details: {} }]
    });
    expect(findUnsupportedCharacter(minusWill, { normalize: false })).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'assets[0].desc',
      codePoint: 'U+2212'
    });

    const nativeRsWill = createSampleWill({
      assets: [{ type: 'Bank Account / FD', desc: 'SBI FD Rs. 500000', details: {} }]
    });
    expect(findUnsupportedCharacter(nativeRsWill, { normalize: false })).toEqual({
      ok: true,
      field: null,
      codePoint: null
    });
  });

  it('4. findUnsupportedCharacter & assertWinAnsiDynamicText fail closed on Devanagari, Telugu, emoji, transliteration (ā, ś, ṇ), controls, and redact nested PII keys', () => {
    const cases = [
      { will: createSampleWill({ personal: { fullName: 'डॉ. जोसेफ' } }), field: 'personal.fullName', codePoint: 'U+0921' },
      { will: createSampleWill({ personal: { fatherName: 'జోసెఫ్' } }), field: 'personal.fatherName', codePoint: 'U+0C1C' },
      { will: createSampleWill({ executor: { name: 'Advocate 😀' } }), field: 'executor.name', codePoint: 'U+1F600' },
      { will: createSampleWill({ personal: { fullName: 'Śrīnivāsa Nārāyaṇa' } }), field: 'personal.fullName', codePoint: 'U+015A' },
      { will: createSampleWill({ beneficiaries: [{ id: 'b1', name: 'Bad\x00Name', relation: 'Son' }] }), field: 'beneficiaries[0].name', codePoint: 'U+0000' }
    ];

    for (const item of cases) {
      const found = findUnsupportedCharacter(item.will);
      expect(found).toEqual({
        ok: false,
        code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
        field: item.field,
        codePoint: item.codePoint
      });
      let thrown = null;
      try {
        sharedAssert(item.will);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeTruthy();
      expect(thrown.code).toBe('ERR_PDF_UNSUPPORTED_CHARACTER');
      expect(thrown.field).toBe(item.field);
      expect(thrown.codePoint).toBe(item.codePoint);
    }

    const piiNested = createSampleWill();
    piiNested.assets[0].details['Ravi Kumar PAN-ABCDE1234F'] = 'अ';
    const res = findUnsupportedCharacter(piiNested);
    expect(res).toEqual({
      ok: false,
      code: 'ERR_PDF_UNSUPPORTED_CHARACTER',
      field: 'assets[0].details.<key>',
      codePoint: 'U+0905'
    });
    expect(() => sharedAssert(piiNested)).toThrow(/ERR_PDF_UNSUPPORTED_CHARACTER/);
    try {
      sharedAssert(piiNested);
    } catch (err) {
      expect(err.message).not.toContain('Ravi');
      expect(err.message).not.toContain('ABCDE1234F');
    }
  });

  it('5. Async CommonJS handler pattern (await import) loads js/legal/winAnsiValidator.js cleanly', async () => {
    const absUrl = pathToFileURL(path.resolve('js/legal/winAnsiValidator.js')).href;
    const loaded = await import(absUrl);
    expect(typeof loaded.findUnsupportedCharacter).toBe('function');
    expect(typeof loaded.sanitizeGoaPdfWinAnsiText).toBe('function');
    expect(typeof loaded.assertWinAnsiDynamicText).toBe('function');
    const cjsPkg = require('../../api/package.json');
    expect(cjsPkg.type).toBe('commonjs');
  });
});
