import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const pdfDir = path.join(repoRoot, 'generated_pdfs');

async function compareRamesh() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setContent(`<!DOCTYPE html><html><head><script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script></head><body><script>
    pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    window.extractText = async function(base64) {
      const raw = window.atob(base64);
      const array = new Uint8Array(raw.length);
      for(let i=0; i<raw.length; i++) array[i] = raw.charCodeAt(i);
      const pdf = await pdfjsLib.getDocument({ data: array }).promise;
      const pages = [];
      for(let p=1; p<=pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const textContent = await page.getTextContent();
        const str = textContent.items.map(item => item.str).join(" ");
        pages.push({ pageNum: p, text: str });
      }
      return pages;
    };
  </script></body></html>`);
  await page.waitForFunction(() => typeof window.pdfjsLib !== "undefined");

  const s3Buf = fs.readFileSync(path.join(pdfDir, "Stage3_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf"));
  const wp43Buf = fs.readFileSync(path.join(pdfDir, "WP43_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf"));

  const s3Pages = await page.evaluate((b) => window.extractText(b), s3Buf.toString("base64"));
  const wp43Pages = await page.evaluate((b) => window.extractText(b), wp43Buf.toString("base64"));

  console.log("=== STAGE 3 RAMESH PAGES ===");
  s3Pages.forEach(p => console.log(`Stage 3 Page ${p.pageNum} (${p.text.length} chars)`));

  console.log("\n=== WP4.3 RAMESH PAGES ===");
  wp43Pages.forEach(p => console.log(`WP4.3 Page ${p.pageNum} (${p.text.length} chars)`));

  for (let i = 0; i < 3; i++) {
    console.log(`\n=================== PAGE ${i+1} COMPARISON ===================`);
    const s3Words = s3Pages[i].text;
    const wpWords = wp43Pages[i].text;
    
    // Check key phrases
    const checks = [
      "GOA SUCCESSION", "Portuguese Civil Code", "Indian Succession Act, 1925", "Hindu Succession Act",
      "Special Notary", "Section 333", "Articles 2096", "Book of Open Wills", "passport", "meação",
      "disposable quota", "legitime", "Section 320 to 325"
    ];
    checks.forEach(c => {
      const inS3 = s3Words.toLowerCase().includes(c.toLowerCase());
      const inWp = wpWords.toLowerCase().includes(c.toLowerCase());
      console.log(`  Phrase "${c}": Stage3=${inS3}, WP4.3=${inWp}`);
    });
  }
  await browser.close();
}
compareRamesh().catch(console.error);
