import { chromium } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const pdfDir = path.join(repoRoot, 'generated_pdfs');
const outDir = path.join(repoRoot, 'rendered_pages');

if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

const pdfFiles = [
  'WP43_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf',
  'Stage3_Ramesh_Sharma_NonGoa_WithGoaAddress.pdf',
  'WP43_Dr_Joseph_Fernandes_Goa_Section333.pdf',
  'Stage3_Dr_Joseph_Fernandes_Goa_Section333.pdf'
];

async function renderAll() {
  console.log('Launching Playwright Chromium...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 2000 } });
  const page = await context.newPage();

  // HTML shell embedding Mozilla PDF.js v3.11.174
  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>PDF Renderer</title>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
</head>
<body style="margin: 0; background-color: #333;">
  <canvas id="pdf-canvas" style="display: block; margin: auto;"></canvas>
  <script>
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    window.currentPdf = null;

    window.loadPdfData = async function(base64Data) {
      const raw = window.atob(base64Data);
      const rawLength = raw.length;
      const array = new Uint8Array(new ArrayBuffer(rawLength));
      for(let i = 0; i < rawLength; i++) {
        array[i] = raw.charCodeAt(i);
      }
      const loadingTask = pdfjsLib.getDocument({ data: array });
      window.currentPdf = await loadingTask.promise;
      return window.currentPdf.numPages;
    };

    window.renderPdfPage = async function(pageNumber, scale = 2.0) {
      if (!window.currentPdf) throw new Error("No PDF loaded");
      const page = await window.currentPdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: scale });
      const canvas = document.getElementById('pdf-canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const renderContext = {
        canvasContext: ctx,
        viewport: viewport
      };
      await page.render(renderContext).promise;
      return { width: viewport.width, height: viewport.height };
    };
  </script>
</body>
</html>
`;

  await page.setContent(htmlContent);
  // Wait until pdfjsLib is defined
  await page.waitForFunction(() => typeof window.pdfjsLib !== 'undefined');
  console.log('PDF.js initialized successfully in Chromium.');

  for (const pdfName of pdfFiles) {
    const pdfPath = path.join(pdfDir, pdfName);
    if (!fs.existsSync(pdfPath)) {
      console.error(`ERROR: File not found: ${pdfPath}`);
      continue;
    }

    const pdfBuffer = fs.readFileSync(pdfPath);
    const base64Data = pdfBuffer.toString('base64');
    console.log(`\nLoading ${pdfName} (${pdfBuffer.length} bytes)...`);

    const numPages = await page.evaluate(async (data) => {
      return await window.loadPdfData(data);
    }, base64Data);

    console.log(`Document loaded: ${numPages} pages.`);

    const basePrefix = pdfName.replace(/\.pdf$/i, '');
    for (let p = 1; p <= numPages; p++) {
      const dimensions = await page.evaluate(async (pageNum) => {
        return await window.renderPdfPage(pageNum, 2.0); // 2x scale for sharp rendering
      }, p);

      const canvasHandle = await page.$('#pdf-canvas');
      const outPngName = `${basePrefix}_page_${p}.png`;
      const outPngPath = path.join(outDir, outPngName);
      await canvasHandle.screenshot({ path: outPngPath });
      const stat = fs.statSync(outPngPath);
      console.log(`  Page ${p}/${numPages} rendered: ${outPngName} (${dimensions.width}x${dimensions.height}px, ${stat.size} bytes)`);
    }
  }

  await browser.close();
  console.log('\nAll PDF pages rendered to high-resolution PNG images successfully!');
}

renderAll().catch(err => {
  console.error('Fatal render error:', err);
  process.exit(1);
});
