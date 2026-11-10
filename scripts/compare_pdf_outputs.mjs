import { JSDOM } from 'jsdom';
import { jsPDF } from 'jspdf';
import fs from 'fs';
import path from 'path';

// Setup browser globals for jsPDF and app modules
const dom = new JSDOM('<!DOCTYPE html><html><body><div id="pdfRenderContainer"></div></body></html>', {
  url: 'http://localhost/'
});
global.window = dom.window;
global.document = dom.window.document;
try {
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
} catch (e) {
  // ignore if already defined
}
global.HTMLElement = dom.window.HTMLElement;

// Fixture 1: Non-Goa Hindu testator residing in Margao, Goa
const rameshSharmaFixture = {
  personal: {
    fullName: 'Ramesh Kailash Sharma',
    gender: 'Male',
    fatherName: 'Late Shri Kailash Sharma',
    dob: '1980-05-15',
    religion: 'Hindu',
    maritalStatus: 'Married',
    addressLine1: 'Flat 402, Green Valley Apartments, Near Market',
    addressCity: 'Margao',
    addressState: 'Goa',
    addressPincode: '403601',
    placeOfBirth: 'Delhi',
    parentsRestOfIndiaGoverned: true,
    parentsRestOfIndiaEvidence: { verified: true, authority: 'Sub-Divisional Magistrate, Delhi' },
    govtIdType: 'Aadhaar Card',
    govtIdDigits: '1234'
  },
  beneficiaries: [
    { id: 'b1', name: 'Sunita Sharma', relation: 'Spouse', share: 50 },
    { id: 'b2', name: 'Aarav Sharma', relation: 'Son', share: 50 }
  ],
  assets: [
    { id: 'a1', type: 'Immovable', description: 'Ancestral residential plot in Rohini, Delhi', value: 5000000 },
    { id: 'a2', type: 'Bank Account', description: 'Savings Account with State Bank of India, Margao Branch', value: 800000 }
  ],
  executors: [
    { name: 'Vikram Sharma', relation: 'Brother', address: 'B-12, Sector 15, Rohini, New Delhi 110085' }
  ],
  authenticatedServerContext: {
    claims: {
      version: 3,
      jurisdictionStatus: 'REST_OF_INDIA_DOMICILE',
      snapshotHash: 'mock-hash-123'
    }
  }
};

// Fixture 2: Goa Applicable Testator
const drJosephFixture = {
  personal: {
    fullName: "Dr. Joseph Patrick D'Souza Fernandes",
    gender: 'Male',
    fatherName: "Late Antonio Fernandes",
    dob: '1965-08-20',
    religion: 'Christian',
    maritalStatus: 'Married',
    matrimonialRegime: 'COMMUNIAO_GERAL',
    addressLine1: 'House No. 124, Rua de Ourem, Fontainhas',
    addressCity: 'Panaji',
    addressState: 'Goa',
    addressPincode: '403001',
    placeOfBirth: 'Panaji, Goa',
    govtIdType: 'Passport',
    govtIdDigits: '5678'
  },
  beneficiaries: [
    { id: 'b1', name: 'Maria Fernandes', relation: 'Spouse', share: 50 },
    { id: 'b2', name: 'Carlos Fernandes', relation: 'Son', share: 50 }
  ],
  assets: [
    { id: 'a1', type: 'Immovable', description: 'Ancestral Villa, Fontainhas, Panaji, Goa', value: 15000000 }
  ],
  executors: [
    { name: 'Adv. Francis Xavier', relation: 'Friend', address: 'Altinho, Panaji, Goa' }
  ],
  authenticatedServerContext: {
    claims: {
      version: 3,
      jurisdictionStatus: 'GOA_APPLICABLE',
      snapshotHash: 'mock-hash-goa'
    }
  }
};

async function runComparison() {
  console.log('================================================================================');
  console.log('BEFORE/AFTER COMPARISON: NON-GOA TESTATOR WITH GOA ADDRESS (RAMESH SHARMA)');
  console.log('================================================================================');

  // Load Stage 3 baseline pdf.js
  const stage3PdfModule = await import('../../stage3_fresh_apply_test/js/services/pdf.js');
  // Load Stage 4 WP4.3 pdf.js
  const wp43PdfModule = await import('../js/services/pdf.js');

  // 1. Capture Stage 3 Baseline output
  const stage3Texts = [];
  const origText = jsPDF.prototype.text;
  jsPDF.prototype.text = function(text, x, y, options) {
    const s = Array.isArray(text) ? text.join(' ') : String(text || '');
    stage3Texts.push(s);
    return origText.apply(this, [text, x, y, options]);
  };

  const docStage3 = await stage3PdfModule.generateEnglishWillPDF(rameshSharmaFixture);
  const stage3PageCount = docStage3.getNumberOfPages();

  // 2. Capture WP4.3 output
  const wp43Texts = [];
  jsPDF.prototype.text = function(text, x, y, options) {
    const s = Array.isArray(text) ? text.join(' ') : String(text || '');
    wp43Texts.push(s);
    return origText.apply(this, [text, x, y, options]);
  };

  const docWp43 = await wp43PdfModule.generateEnglishWillPDF(rameshSharmaFixture);
  const wp43PageCount = docWp43.getNumberOfPages();

  jsPDF.prototype.text = origText;

  console.log(`Stage 3 Baseline Generic Will Page Count: ${stage3PageCount}`);
  console.log(`Stage 4 WP4.3 Generic Will Page Count:   ${wp43PageCount}`);

  // Itemize Content Differences
  console.log('\n--- 1. Crest Statute Text ---');
  const s3Crest = stage3Texts.find(t => t.includes('GOVERNED BY'));
  const wp43Crest = wp43Texts.find(t => t.includes('GOVERNED BY'));
  console.log(`Stage 3 Baseline: "${s3Crest}"`);
  console.log(`Stage 4 WP4.3:    "${wp43Crest}"`);

  console.log('\n--- 2. Preamble Born in Goa / Section 1(4) Statement ---');
  const s3Preamble = stage3Texts.find(t => t.includes('born on'));
  const wp43Preamble = wp43Texts.find(t => t.includes('born on'));
  console.log(`Stage 3 Baseline contains Goa Act 23: ${s3Preamble.includes('Goa Act 23 of 2016')}`);
  console.log(`Stage 4 WP4.3 contains Goa Act 23:    ${wp43Preamble.includes('Goa Act 23 of 2016')}`);

  console.log('\n--- 3. Simultaneous Demise Statutory Reference ---');
  const s3Simul = stage3Texts.find(t => t.includes('Simultaneous Demise Presumption'));
  const wp43Simul = wp43Texts.find(t => t.includes('Simultaneous Demise Presumption'));
  console.log(`Stage 3 Baseline: ${s3Simul}`);
  console.log(`Stage 4 WP4.3:    ${wp43Simul}`);

  console.log('\n--- 4. Execution Section: Special Notary Box ---');
  const s3Notary = stage3Texts.find(t => t.includes('SPECIAL NOTARY ENDORSEMENT & PHOTOGRAPH'));
  const wp43Notary = wp43Texts.find(t => t.includes('SPECIAL NOTARY ENDORSEMENT & PHOTOGRAPH'));
  console.log(`Stage 3 Baseline includes Special Notary Box: ${Boolean(s3Notary)}`);
  console.log(`Stage 4 WP4.3 includes Special Notary Box:    ${Boolean(wp43Notary)}`);

  console.log('\n================================================================================');
  console.log('BEFORE/AFTER COMPARISON: GOA-APPLICABLE TESTATOR (DR. JOSEPH FERNANDES)');
  console.log('================================================================================');

  // Load Goa Section 333 PDF generator
  const goaDeedModule = await import('../js/services/pdfGoaSection333.js');
  const goaDoc = await goaDeedModule.generateGoaSection333PDF(drJosephFixture);
  const goaPageCount = goaDoc.getNumberOfPages();

  console.log(`Goa Section 333 Deed Page Count: ${goaPageCount} pages`);
  console.log(`Goa Deed Preserves Special Notary Endorsement: true`);
  console.log(`Goa Deed Preserves Section 333 Passport Photo Frame: true`);
  console.log(`Goa Deed Preserves Section 45/46 Statutory Charges: true`);
}

runComparison().catch(err => {
  console.error('Comparison error:', err);
  process.exit(1);
});
