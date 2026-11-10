import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const pdfDir = path.join(repoRoot, 'generated_pdfs');

async function dumpText() {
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

  const pdfFiles = [
    "WP43_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf",
    "Stage3_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf",
    "WP43_Dr_Joseph_Fernandes_Goa_Section333.pdf",
    "Stage3_Dr_Joseph_Fernandes_Goa_Section333.pdf"
  ];

  for (const name of pdfFiles) {
    const buf = fs.readFileSync(path.join(pdfDir, name));
    const base64 = buf.toString("base64");
    const pages = await page.evaluate(async (data) => window.extractText(data), base64);
    console.log("================================================================================");
    console.log("=== " + name + " (" + pages.length + " pages) ===");
    console.log("================================================================================");
    for (const p of pages) {
      console.log(`\n--- PAGE ${p.pageNum} (Text Length: ${p.text.length} characters) ---`);
      console.log(p.text);
    }
  }
  await browser.close();
}

dumpText().catch(console.error);
