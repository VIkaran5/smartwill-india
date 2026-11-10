import { jsPDF } from 'jspdf';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper to spy on jsPDF text calls
function inspectPdfGeneration(generatorFn, willData) {
  const texts = [];
  const pages = [];
  let currentPage = 1;

  const originalAddPage = jsPDF.prototype.addPage;
  const originalText = jsPDF.prototype.text;

  jsPDF.prototype.addPage = function(...args) {
    currentPage++;
    return originalAddPage.apply(this, args);
  };

  jsPDF.prototype.text = function(text, x, y, options) {
    const textStr = Array.isArray(text) ? text.join(' ') : String(text || '');
    texts.push({ page: currentPage, text: textStr, y });
    return originalText.apply(this, [text, x, y, options]);
  };

  try {
    const doc = generatorFn(willData);
    return {
      pageCount: currentPage,
      texts
    };
  } finally {
    jsPDF.prototype.addPage = originalAddPage;
    jsPDF.prototype.text = originalText;
  }
}

console.log('PDF Inspector loaded.');
