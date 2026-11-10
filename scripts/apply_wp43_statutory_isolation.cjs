const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');

// ─────────────────────────────────────────────────────────────────────────────
// 1. Update js/services/pdf.js
// ─────────────────────────────────────────────────────────────────────────────
const pdfPath = path.join(repoRoot, 'js/services/pdf.js');
let pdfCode = fs.readFileSync(pdfPath, 'utf8').replace(/\r\n/g, '\n');

// 1.a Remove isGoaDomicile calculation
const pdfAddrTarget = `  const fullAddrStr = formatCleanAddress(p);
  const addrLower = (fullAddrStr + ' ' + (p.addressCity || '') + ' ' + (p.addressState || '')).toLowerCase();
  const isGoaDomicile = addrLower.includes('goa') || addrLower.includes('margao') || addrLower.includes('panaji') || addrLower.includes('vasco') || addrLower.includes('mapusa');`;
const pdfAddrRepl = `  const fullAddrStr = formatCleanAddress(p);`;

if (!pdfCode.includes(pdfAddrTarget)) {
  console.error('ERROR: Could not find pdfAddrTarget in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfAddrTarget, pdfAddrRepl);

// 1.b Clean crestStatute
const pdfCrestTarget = `  const crestStatute = isMuslim
    ? "GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 & MUSLIM PERSONAL LAW (SHARIAT)"
    : isGoaDomicile
      ? "GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 & GOA SUCCESSION ACT, 2012"
      : isChristianParsi
        ? "GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 (PART VI)"
        : "GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 & HINDU SUCCESSION ACT, 1956";`;
const pdfCrestRepl = `  const crestStatute = isMuslim
    ? "GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 & MUSLIM PERSONAL LAW (SHARIAT)"
    : isChristianParsi
      ? "GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 (PART VI)"
      : "GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 & HINDU SUCCESSION ACT, 1956";`;

if (!pdfCode.includes(pdfCrestTarget)) {
  console.error('ERROR: Could not find pdfCrestTarget in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfCrestTarget, pdfCrestRepl);

// 1.c Clean preamble (remove goaJurisdictionStr)
const pdfPreambleTarget = `  const goaJurisdictionStr = isGoaDomicile
    ? \`, Indian citizen, born in Goa, married status, governed under Section 1(4) of the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012 (Goa Act 23 of 2016)\`
    : '';

  const preambleText = \`I, \${testatorUpper}\${parentage}\${idDocStr}, residing at \${fullAddrStr}, born on \${formatIndianDob(p.dob)}\${goaJurisdictionStr}, professing \${p.religion || 'Hindu'} faith, being of sound disposing mind, memory, and understanding, having read over and fully understood the contents hereof in a language known to me and having approved the same, and acting of my own free choice, volition, and without any coercion, undue influence, fraud, or misrepresentation from any person whatsoever, do hereby make, publish, and declare this writing to be my Last Will and Testament, executed at \${executionPlace}, India.\`;`;
const pdfPreambleRepl = `  const preambleText = \`I, \${testatorUpper}\${parentage}\${idDocStr}, residing at \${fullAddrStr}, born on \${formatIndianDob(p.dob)}, professing \${p.religion || 'Hindu'} faith, being of sound disposing mind, memory, and understanding, having read over and fully understood the contents hereof in a language known to me and having approved the same, and acting of my own free choice, volition, and without any coercion, undue influence, fraud, or misrepresentation from any person whatsoever, do hereby make, publish, and declare this writing to be my Last Will and Testament, executed at \${executionPlace}, India.\`;`;

if (!pdfCode.includes(pdfPreambleTarget)) {
  console.error('ERROR: Could not find pdfPreambleTarget in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfPreambleTarget, pdfPreambleRepl);

// 1.d Clean Section III Christian/Parsi property declaration
const pdfSec3Target = `    : isChristianParsi
      ? (isGoaDomicile
          ? \`I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially, historically, or descriptively styled with the word 'Ancestral' or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable legal title thereto by valid grant, purchase, partition, or deed, and no other co-heir or third-party claimant possesses any unpartitioned right, title, or interest therein. Pursuant to Part VI of the Indian Succession Act, 1925 and the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012 (Goa Act 23 of 2016) as amended by Goa Act 35 of 2023 (substituting Section 83 governing legitime and the disposable quota / quota disponivel, and Section 219 governing disposition of community property and individual moieties), I declare that the testamentary dispositions herein comprise my lawful disposable portion (quota disponivel) and separate estate/moiety capable of testamentary disposition; and without prejudice to statutory legitime / reserved portions of descendants under Section 83 or spousal residential protections under Section 82, this Will shall take effect to the fullest extent permissible under law, with the Executor empowered to present this instrument for registration before the Special Notary under Section 333 of Goa Act 23 of 2016 or competent court under applicable Goa succession procedures.\`
          : \`I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially or descriptively styled with the word 'Ancestral' or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable title thereto, and no other person possesses any coparcenary claim or undivided interest therein. Pursuant to Part VI of the Indian Succession Act, 1925 (applicable to persons professing \${p.religion || 'Christian'} faith in India), I hold full testamentary power to bequeath and dispose of my lawful right, title, and interest in the estate described herein, subject to Sections 59 and 63 (capacity and attestation requirements), Section 105 (anti-lapse provisions), Sections 119 and 131 (vesting and conditional gifts), and all other applicable provisions of Part VI; without prejudice to genuine third-party ownership or statutory rights that cannot legally be displaced.\`)`;
const pdfSec3Repl = `    : isChristianParsi
      ? \`I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially or descriptively styled with the word 'Ancestral' or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable title thereto, and no other person possesses any coparcenary claim or undivided interest therein. Pursuant to Part VI of the Indian Succession Act, 1925 (applicable to persons professing \${p.religion || 'Christian'} faith in India), I hold full testamentary power to bequeath and dispose of my lawful right, title, and interest in the estate described herein, subject to Sections 59 and 63 (capacity and attestation requirements), Section 105 (anti-lapse provisions), Sections 119 and 131 (vesting and conditional gifts), and all other applicable provisions of Part VI; without prejudice to genuine third-party ownership or statutory rights that cannot legally be displaced.\``;

if (!pdfCode.includes(pdfSec3Target)) {
  console.error('ERROR: Could not find pdfSec3Target in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfSec3Target, pdfSec3Repl);

// 1.e Clean Section IV Debt Hierarchy
const pdfDebtTarget = `    const debtTitle = isGoaDomicile
      ? "Statutory Debt Settlement Hierarchy (Sections 45 & 46, Goa Succession Act, 2012 & ISA 1925):"
      : "Statutory Debt Settlement Hierarchy (Sections 320 to 325, Indian Succession Act, 1925):";
    doc.text(debtTitle, margin, y);
    y += 3.5;

    const debts = isGoaDomicile
      ? [
          "(i) Section 45 Goa Act: Funeral, death-bed, and medical expenses according to my station in life paid in priority to all debts.",
          "(ii) Judicial, inventory, and administration expenses incurred in proving and registering this testamentary instrument.",
          "(iii) Wages of labourers, artisans, or domestic staff rendered within statutory limitation periods.",
          "(iv) Section 46 Goa Act: All remaining enforceable debts and public taxes discharged rateably out of estate assets prior to the satisfaction or transmission of any legacy or bequest."
        ]
      : [
          "(i) Section 320: Funeral and death-bed expenses according to my station in life paid in priority to all debts.",
          "(ii) Section 321: Expenses of obtaining Probate or Letters of Administration, and judicial administration expenses.",
          "(iii) Section 322: Wages of labourers, artisans, or domestic servants rendered within three months preceding demise, followed by other debts according to statutory priority.",
          "(iv) Section 323: Other enforceable debts paid equally and rateably out of the estate assets.",
          "(v) Section 325: Debts of every description settled before any legacy or bequest is paid or satisfied."
        ];`;
const pdfDebtRepl = `    const debtTitle = "Statutory Debt Settlement Hierarchy (Sections 320 to 325, Indian Succession Act, 1925):";
    doc.text(debtTitle, margin, y);
    y += 3.5;

    const debts = [
      "(i) Section 320: Funeral and death-bed expenses according to my station in life paid in priority to all debts.",
      "(ii) Section 321: Expenses of obtaining Probate or Letters of Administration, and judicial administration expenses.",
      "(iii) Section 322: Wages of labourers, artisans, or domestic servants rendered within three months preceding demise, followed by other debts according to statutory priority.",
      "(iv) Section 323: Other enforceable debts paid equally and rateably out of the estate assets.",
      "(v) Section 325: Debts of every description settled before any legacy or bequest is paid or satisfied."
    ];`;

if (!pdfCode.includes(pdfDebtTarget)) {
  console.error('ERROR: Could not find pdfDebtTarget in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfDebtTarget, pdfDebtRepl);

// 1.f Clean Simultaneous Demise in antiLapseItems (c)
const pdfSimulTarget = `    "(c) 30-Day Survivorship & Simultaneous Demise Presumption: Every beneficiary must survive me by thirty (30) clear calendar days to acquire a vested testamentary interest. In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to Section 7 of the Goa Succession Act, 2012 (and Section 21 of the Hindu Succession Act, 1956 where applicable), with no inter-se transmission of property between such simultaneously deceased persons.",`;
const pdfSimulRepl = `    isHinduGroup
      ? "(c) 30-Day Survivorship & Simultaneous Demise Presumption: Every beneficiary must survive me by thirty (30) clear calendar days to acquire a vested testamentary interest. In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to Section 21 of the Hindu Succession Act, 1956 (with the elder presumed to have predeceased the younger), with no inter-se transmission of property between such simultaneously deceased persons."
      : "(c) 30-Day Survivorship & Simultaneous Demise Presumption: Every beneficiary must survive me by thirty (30) clear calendar days to acquire a vested testamentary interest. In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to established statutory principles of survivorship under Indian law, with no inter-se transmission of property between such simultaneously deceased persons.",`;

if (!pdfCode.includes(pdfSimulTarget)) {
  console.error('ERROR: Could not find pdfSimulTarget in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfSimulTarget, pdfSimulRepl);

// 1.g Clean Special Notary Endorsement Box (lines 921-948)
const pdfNotaryTarget = `  if (isGoaDomicile) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.8);
    doc.setTextColor(133, 93, 20);
    doc.text("SPECIAL NOTARY ENDORSEMENT & PHOTOGRAPH (SECTION 333, GOA ACT 23 OF 2016)", margin, y);
    y += 3.2;

    const notBoxW = contentWidth - 34;
    doc.setDrawColor(148, 163, 184);
    doc.setLineDashPattern([1.5, 1.5], 0);
    doc.rect(margin, y, notBoxW, 23);
    // Passport photo box on right
    doc.rect(pageWidth - margin - 30, y, 30, 23);
    doc.setLineDashPattern([], 0);

    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text("Passport Photo", pageWidth - margin - 15, y + 8, { align: "center" });
    doc.text("of Testator", pageWidth - margin - 15, y + 12, { align: "center" });
    doc.text("(Special Notary Certified", pageWidth - margin - 15, y + 16, { align: "center" });
    doc.text("Sec 333(5))", pageWidth - margin - 15, y + 20, { align: "center" });

    doc.text("Presented in person before the Special Notary by Testator and 2 attesting witnesses.", margin + 4, y + 5);
    doc.text("Special Notary Reg. No: ____________________ Date: ____________ Margao/Panaji, Goa", margin + 4, y + 10);
    doc.text("Book of Open Wills Entry / Page: ____________________ Vol: ____________", margin + 4, y + 15);
    doc.text("Seal & Signature of Special Notary, State of Goa: ____________________________", margin + 4, y + 20);
    y += 25;
  }
`;

if (!pdfCode.includes(pdfNotaryTarget)) {
  console.error('ERROR: Could not find pdfNotaryTarget in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfNotaryTarget, '');

// 1.h Guard in generateRegionalWillPDF
const pdfRegionalTarget = `export async function generateRegionalWillPDF(willData, lang) {
  const container = document.getElementById('pdfRenderContainer');
  if (!container) return generateEnglishWillPDF(willData);`;
const pdfRegionalRepl = `export async function generateRegionalWillPDF(willData, lang) {
  const pData = willData.personal || {};
  const jur = classifyGoaJurisdiction(pData, willData.authenticatedServerContext);
  if (jur.status === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED) {
    throw new Error('ERR_GOA_STATUS_UNDETERMINED: Cannot generate generic Will when Goa jurisdiction status is undetermined. Backend statutory evidence verification is mandatory.');
  }
  if (jur.status === JURISDICTION_STATUS.GOA_APPLICABLE || jur.status === JURISDICTION_STATUS.GOA_ACT_APPLICABLE) {
    const goaDoc = await generateGoaSection333PDF(willData);
    const safeFullName = (pData.fullName || 'Draft').trim();
    const fileName = \`SmartWill_\${safeFullName.replace(/\\s+/g, '_')}_Goa_Section333_Open_Will.pdf\`;
    await savePdfToDevice(goaDoc, fileName);
    return fileName;
  }

  const container = document.getElementById('pdfRenderContainer');
  if (!container) return generateEnglishWillPDF(willData);`;

if (!pdfCode.includes(pdfRegionalTarget)) {
  console.error('ERROR: Could not find pdfRegionalTarget in pdf.js');
  process.exit(1);
}
pdfCode = pdfCode.replace(pdfRegionalTarget, pdfRegionalRepl);

fs.writeFileSync(pdfPath, pdfCode, 'utf8');
console.log('SUCCESS: Updated js/services/pdf.js cleanly.');

// ─────────────────────────────────────────────────────────────────────────────
// 2. Update js/render/draftPreview.js
// ─────────────────────────────────────────────────────────────────────────────
const prevPath = path.join(repoRoot, 'js/render/draftPreview.js');
let prevCode = fs.readFileSync(prevPath, 'utf8').replace(/\r\n/g, '\n');

// 2.a Add import of classifyGoaJurisdiction, JURISDICTION_STATUS
const prevImportTarget = `import { WizardController } from '../wizard/controller.js';
import { trackDraftPreviewOpened } from '../services/analytics.js';`;
const prevImportRepl = `import { WizardController } from '../wizard/controller.js';
import { trackDraftPreviewOpened } from '../services/analytics.js';
import { classifyGoaJurisdiction, JURISDICTION_STATUS } from '../legal/goaJurisdiction.js';`;

if (!prevCode.includes(prevImportTarget)) {
  console.error('ERROR: Could not find prevImportTarget in draftPreview.js');
  process.exit(1);
}
prevCode = prevCode.replace(prevImportTarget, prevImportRepl);

// 2.b Update renderDraftContent to add statutory jurisdiction advisory banner
const prevRenderContentTarget = `  if (lang === 'te') {
    return renderTeluguDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, currentDate, execDetails);
  }
  if (lang === 'hi') {
    return renderHindiDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, currentDate, execDetails);
  }
  return renderEnglishDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, currentDate, execDetails);
}`;

const prevRenderContentRepl = `  // Statutory Jurisdiction Awareness (Jose Paulo Coutinho v. Maria Luiza Valentina Pereira, 2019 20 SCC 85)
  const jur = classifyGoaJurisdiction(p, p.authenticatedServerContext || willData.authenticatedServerContext);
  let statutoryBanner = '';
  if (jur.status === JURISDICTION_STATUS.GOA_STATUS_UNDETERMINED) {
    statutoryBanner = \`
      <div class="statutory-advisory-banner" style="background: #fef2f2; border: 1.5px solid #dc2626; color: #991b1b; padding: 10pt 14pt; border-radius: 6px; margin-bottom: 14pt; font-size: 8.5pt; line-height: 1.5;">
        <strong>STATUTORY ADVISORY &mdash; JURISDICTION VERIFICATION REQUIRED:</strong> Goa address or indicators detected. Under <em>Jose Paulo Coutinho v. Maria Luiza Valentina Pereira</em> (2019 20 SCC 85), official statutory evidence verification is mandatory to establish whether Goa Act 23 of 2016 or the Indian Succession Act, 1925 governs. Final Will generation remains blocked until verified.
      </div>
    \`;
  } else if (jur.status === JURISDICTION_STATUS.GOA_APPLICABLE || jur.status === JURISDICTION_STATUS.GOA_ACT_APPLICABLE) {
    statutoryBanner = \`
      <div class="statutory-advisory-banner" style="background: #fffbeb; border: 1.5px solid #d97706; color: #92400e; padding: 10pt 14pt; border-radius: 6px; margin-bottom: 14pt; font-size: 8.5pt; line-height: 1.5;">
        <strong>GOA STATUTORY REGIME NOTICE (Goa Act 23 of 2016):</strong> This estate is governed under the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012. The final instrument will be generated as a Section 333 Open Will deed formatted for Special Notary presentation in Margao/Panaji with statutory forced legitime and collation schedules.
      </div>
    \`;
  }

  let draftHtml = '';
  if (lang === 'te') {
    draftHtml = renderTeluguDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, currentDate, execDetails);
  } else if (lang === 'hi') {
    draftHtml = renderHindiDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, currentDate, execDetails);
  } else {
    draftHtml = renderEnglishDraft(p, safeFullName, fullAddress, idStr, execName, execRel, altExecName, altExecRel, assets, beneficiaries, currentDate, execDetails);
  }

  return statutoryBanner ? (statutoryBanner + draftHtml) : draftHtml;
}`;

if (!prevCode.includes(prevRenderContentTarget)) {
  console.error('ERROR: Could not find prevRenderContentTarget in draftPreview.js');
  process.exit(1);
}
prevCode = prevCode.replace(prevRenderContentTarget, prevRenderContentRepl);

// 2.c In renderEnglishDraft: remove addrLower, isGoaDomicile, goaJurisdictionStr & crestStatute
const prevDraftCrestTarget = `  const addrLower = ((fullAddress || '') + ' ' + (p.addressCity || '') + ' ' + (p.addressState || '')).toLowerCase();
  const isGoaDomicile = addrLower.includes('goa') || addrLower.includes('margao') || addrLower.includes('panaji') || addrLower.includes('vasco') || addrLower.includes('mapusa');
  const goaJurisdictionStr = isGoaDomicile
    ? \`, Indian citizen, born in Goa, married status, governed under Section 1(4) of the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012 (Goa Act 23 of 2016)\`
    : '';

  const crestStatute = isMuslim
    ? 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; MUSLIM PERSONAL LAW (SHARIAT)'
    : isGoaDomicile
      ? 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; GOA SUCCESSION ACT, 2012'
      : isChristianParsi
        ? 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 (PART VI)'
        : 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; HINDU SUCCESSION ACT, 1956';`;

const prevDraftCrestRepl = `  const crestStatute = isMuslim
    ? 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; MUSLIM PERSONAL LAW (SHARIAT)'
    : isChristianParsi
      ? 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 (PART VI)'
      : 'GOVERNED BY THE INDIAN SUCCESSION ACT, 1925 &amp; HINDU SUCCESSION ACT, 1956';`;

if (!prevCode.includes(prevDraftCrestTarget)) {
  console.error('ERROR: Could not find prevDraftCrestTarget in draftPreview.js');
  process.exit(1);
}
prevCode = prevCode.replace(prevDraftCrestTarget, prevDraftCrestRepl);

// 2.d Section 3 Christian/Parsi clean text
const prevDraftSec3Target = `    : isChristianParsi
      ? (isGoaDomicile
          ? \`I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially, historically, or descriptively styled with the word 'Ancestral' or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable legal title thereto by valid grant, purchase, partition, or deed, and no other co-heir or third-party claimant possesses any unpartitioned right, title, or interest therein. Pursuant to Part VI of the Indian Succession Act, 1925 and the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012 (Goa Act 23 of 2016) as amended by Goa Act 35 of 2023 (substituting Section 83 governing legitime and the disposable quota / quota disponivel, and Section 219 governing disposition of community property and individual moieties), I declare that the testamentary dispositions herein comprise my lawful disposable portion (quota disponivel) and separate estate/moiety capable of testamentary disposition; and without prejudice to statutory legitime / reserved portions of descendants under Section 83 or spousal residential protections under Section 82, this Will shall take effect to the fullest extent permissible under law, with the Executor empowered to present this instrument for registration before the Special Notary under Section 333 of Goa Act 23 of 2016 or competent court under applicable Goa succession procedures.\`
          : \`I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially or descriptively styled with the word "Ancestral" or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable title thereto, and no other person possesses any coparcenary claim or undivided interest therein. Pursuant to Part VI of the Indian Succession Act, 1925 (applicable to persons professing \${escapeHTML(p.religion || 'Christian')} faith in India), I hold full testamentary power to bequeath and dispose of my lawful right, title, and interest in the estate described herein that is lawfully capable of testamentary disposition, subject to Sections 59 and 63 (capacity and attestation requirements), Section 105 (anti-lapse provisions), Sections 119 and 131 (vesting and conditional gifts), and all other applicable provisions of Part VI; and without prejudice to genuine third-party ownership, existing encumbrances, or statutory rights that cannot legally be displaced by testamentary declaration.\`)`;

const prevDraftSec3Repl = `    : isChristianParsi
      ? \`I hereby declare and affirm that all properties, assets, bank accounts, investments, and estate described in this Will are my absolute, separate, and self-acquired properties, acquired and purchased out of my own personal earnings, resources, and separate investments, held in my sole name and title. Where any property listed in the Schedule is colloquially or descriptively styled with the word "Ancestral" or reflects family heritage, I expressly clarify and affirm that said description is purely sentimental and nomenclature-based; I hold sole, exclusive, unencumbered, absolute self-acquired ownership and marketable title thereto, and no other person possesses any coparcenary claim or undivided interest therein. Pursuant to Part VI of the Indian Succession Act, 1925 (applicable to persons professing \${escapeHTML(p.religion || 'Christian')} faith in India), I hold full testamentary power to bequeath and dispose of my lawful right, title, and interest in the estate described herein that is lawfully capable of testamentary disposition, subject to Sections 59 and 63 (capacity and attestation requirements), Section 105 (anti-lapse provisions), Sections 119 and 131 (vesting and conditional gifts), and all other applicable provisions of Part VI; and without prejudice to genuine third-party ownership, existing encumbrances, or statutory rights that cannot legally be displaced by testamentary declaration.\``;

if (!prevCode.includes(prevDraftSec3Target)) {
  console.error('ERROR: Could not find prevDraftSec3Target in draftPreview.js');
  process.exit(1);
}
prevCode = prevCode.replace(prevDraftSec3Target, prevDraftSec3Repl);

// 2.e Preamble paragraph (remove goaJurisdictionStr)
const prevPreambleTargetAlt = `          residing at <strong>\${escapeHTML(fullAddress)}</strong>,
          born on <strong>\${escapeHTML(formatIndianDob(p.dob))}</strong>\${goaJurisdictionStr},`;

if (prevCode.includes(prevPreambleTargetAlt)) {
  prevCode = prevCode.replace(prevPreambleTargetAlt, `          residing at <strong>\${escapeHTML(fullAddress)}</strong>,
          born on <strong>\${escapeHTML(formatIndianDob(p.dob))}</strong>,`);
} else {
  console.error('ERROR: Could not find preamble in draftPreview.js');
  process.exit(1);
}

// 2.f Debt hierarchy in Section IV (line 268)
const prevDebtTarget = `<li>• <strong>(c) Statutory Debt Settlement Priority:</strong> Discharge and pay all legitimate liabilities, funeral costs, and administrative charges strictly in the statutory order of priority mandated by \${isGoaDomicile ? 'Sections 45 & 46 of the Goa Succession, Special Notaries and Inventory Proceeding Act, 2012 (Goa Act 23 of 2016) and the Indian Succession Act, 1925: first, funeral, death-bed, and medical expenses according to my station in life (Section 45 Goa Act); second, judicial, inventory, and administration expenses incurred in proving and registering this testamentary instrument; third, wages of labourers, artisans, or domestic staff within statutory limitation periods; fourth, all remaining enforceable debts and liabilities discharged rateably out of estate assets prior to the satisfaction or transmission of any legacy or bequest (Section 46 Goa Act);' : 'the Indian Succession Act, 1925: first, funeral and death-bed expenses (Section 320); second, expenses of obtaining probate or letters of administration, including the costs of necessary judicial proceedings for administering the estate (Section 321); third, wages due for services rendered within three months preceding my demise to any labourer, artisan, or domestic servant, and thereafter all other enforceable debts in the order of their respective statutory priorities (Section 322); fourth, all remaining enforceable debts and liabilities paid equally and rateably among creditors of equal priority, subject to the preceding statutory provisions (Section 323); and pursuant to Section 325, all such enforceable debts and liabilities shall be paid prior to the payment or distribution of any legacy or bequest under this Will, payable first out of the residuary estate or available unencumbered liquid funds, with the legal rights of secured creditors preserved;'}</li>`;
const prevDebtRepl = `<li>• <strong>(c) Statutory Debt Settlement Priority:</strong> Discharge and pay all legitimate liabilities, funeral costs, and administrative charges strictly in the statutory order of priority mandated by the Indian Succession Act, 1925: first, funeral and death-bed expenses (Section 320); second, expenses of obtaining probate or letters of administration, including the costs of necessary judicial proceedings for administering the estate (Section 321); third, wages due for services rendered within three months preceding my demise to any labourer, artisan, or domestic servant, and thereafter all other enforceable debts in the order of their respective statutory priorities (Section 322); fourth, all remaining enforceable debts and liabilities paid equally and rateably among creditors of equal priority, subject to the preceding statutory provisions (Section 323); and pursuant to Section 325, all such enforceable debts and liabilities shall be paid prior to the payment or distribution of any legacy or bequest under this Will, payable first out of the residuary estate or available unencumbered liquid funds, with the legal rights of secured creditors preserved;</li>`;

if (!prevCode.includes(prevDebtTarget)) {
  console.error('ERROR: Could not find prevDebtTarget in draftPreview.js');
  process.exit(1);
}
prevCode = prevCode.replace(prevDebtTarget, prevDebtRepl);

// 2.g Simultaneous demise in draftPreview.js (line 431)
const prevSimulTarget = `In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to Section 7 of the Goa Succession Act, 2012 (and Section 21 of the Hindu Succession Act, 1956 where applicable), with no inter-se transmission of property between such simultaneously deceased persons.<br>`;
const prevSimulRepl = `\${isHinduGroup ? 'In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to Section 21 of the Hindu Succession Act, 1956 (with the elder presumed to have predeceased the younger), with no inter-se transmission of property between such simultaneously deceased persons.' : 'In the event of simultaneous demise in a common calamity where the exact order of survivorship cannot be established, simultaneous death is presumed pursuant to established statutory principles of survivorship under Indian law, with no inter-se transmission of property between such simultaneously deceased persons.'}<br>`;

if (!prevCode.includes(prevSimulTarget)) {
  console.error('ERROR: Could not find prevSimulTarget in draftPreview.js');
  process.exit(1);
}
prevCode = prevCode.replace(prevSimulTarget, prevSimulRepl);

// 2.h Remove Special Notary Endorsement block in draftPreview.js (lines 558-575)
const prevNotaryTarget = `          \${isGoaDomicile ? \`
            <div class="goa-notary-block" style="margin-top: 12pt; padding: 10pt; border: 1.5pt dashed #94a3b8; border-radius: 6px; background: rgba(248, 250, 252, 0.8);">
              <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;">
                <div style="flex: 1;">
                  <h5 style="margin: 0 0 4pt 0; font-size: 8.5pt; color: #855d14; font-weight: bold; text-transform: uppercase;">SPECIAL NOTARY ENDORSEMENT &amp; PHOTOGRAPH (SECTION 333, GOA ACT 23 OF 2016)</h5>
                  <p style="margin: 0 0 4pt 0; font-size: 7.5pt; color: #475569;">Presented in person before the Special Notary by Testator and 2 attesting witnesses.</p>
                  <p style="margin: 0 0 3pt 0; font-size: 7.5pt; color: #475569;">Special Notary Reg. No: ____________________ Date: ____________ Margao/Panaji, Goa</p>
                  <p style="margin: 0 0 3pt 0; font-size: 7.5pt; color: #475569;">Book of Open Wills Entry / Page: ____________________ Vol: ____________</p>
                  <p style="margin: 0; font-size: 7.5pt; color: #475569;">Seal &amp; Signature of Special Notary, State of Goa: ____________________________</p>
                </div>
                <div style="width: 100px; height: 110px; border: 1pt solid #cbd5e1; border-radius: 4px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 4px; background: #fff;">
                  <span style="font-size: 6.8pt; color: #64748b; font-weight: 600;">PASSPORT PHOTO</span>
                  <span style="font-size: 6.5pt; color: #94a3b8;">of Testator</span>
                  <span style="font-size: 6pt; color: #94a3b8; margin-top: 4px;">(Special Notary Certified Sec 333(5))</span>
                </div>
              </div>
            </div>
          \` : ''}
`;

if (!prevCode.includes(prevNotaryTarget)) {
  console.error('ERROR: Could not find prevNotaryTarget in draftPreview.js');
  process.exit(1);
}
prevCode = prevCode.replace(prevNotaryTarget, '');

fs.writeFileSync(prevPath, prevCode, 'utf8');
console.log('SUCCESS: Updated js/render/draftPreview.js cleanly.');
