/**
 * SmartWill India — Shared PDF WinAnsi Text Guard Helpers
 *
 * Extracted verbatim from pdfGoaSection333.js so both Goa Section 333 and
 * Rest-of-India English PDF generators share a single Layer 1 (block tree)
 * and Layer 2 (jsPDF text-sink) fail-closed WinAnsi guard.
 */

import { sanitizeGoaPdfWinAnsiText } from '../legal/winAnsiValidator.js';

const WINANSI_TEXT_SINK_METHODS = ['text', 'splitTextToSize', 'getTextWidth'];

export function sanitizeBlockTreeForWinAnsi(blocks) {
  if (!Array.isArray(blocks)) return blocks;
  const walk = (block, path) => {
    if (!block || typeof block !== 'object') return;
    if (typeof block.text === 'string') {
      block.text = sanitizeGoaPdfWinAnsiText(block.text, { allowFallback: false, field: `${path}.text` });
    }
    if (typeof block.tag === 'string') {
      block.tag = sanitizeGoaPdfWinAnsiText(block.tag, { allowFallback: false, field: `${path}.tag` });
    }
    if (typeof block.title === 'string') {
      block.title = sanitizeGoaPdfWinAnsiText(block.title, { allowFallback: false, field: `${path}.title` });
    }
    if (Array.isArray(block.children)) {
      block.children.forEach((child, cIdx) => walk(child, `${path}.children[${cIdx}]`));
    }
  };
  blocks.forEach((block, idx) => walk(block, `blockTree[${idx}]`));
  return blocks;
}

function sanitizeSinkTextArg(arg, field) {
  if (typeof arg === 'string') {
    return sanitizeGoaPdfWinAnsiText(arg, { allowFallback: false, field });
  }
  if (Array.isArray(arg)) {
    return arg.map((item, idx) => (typeof item === 'string'
      ? sanitizeGoaPdfWinAnsiText(item, { allowFallback: false, field: `${field}[${idx}]` })
      : item));
  }
  return arg;
}

function createTextGuardUnavailableError(method, detail, cause) {
  const err = new Error(`ERR_PDF_TEXT_GUARD_UNAVAILABLE: Cannot enforce WinAnsi text-sink guard on doc.${method} (${detail}).`);
  err.code = 'ERR_PDF_TEXT_GUARD_UNAVAILABLE';
  err.method = method;
  if (cause) err.cause = cause;
  return err;
}

export async function withWinAnsiTextSinkGuard(doc, fn) {
  if (!doc || typeof doc !== 'object') {
    throw createTextGuardUnavailableError('document', 'invalid jsPDF document object');
  }
  const specs = [];
  for (const m of WINANSI_TEXT_SINK_METHODS) {
    const origFn = doc[m];
    if (typeof origFn !== 'function') {
      throw createTextGuardUnavailableError(m, 'method missing or non-function');
    }
    const ownDesc = Object.getOwnPropertyDescriptor(doc, m);
    if (ownDesc) {
      if (ownDesc.configurable !== true || ownDesc.writable !== true) {
        throw createTextGuardUnavailableError(m, 'own descriptor must be configurable and writable');
      }
    } else if (!Object.isExtensible(doc)) {
      throw createTextGuardUnavailableError(m, 'object is non-extensible for inherited method wrapping');
    }
    specs.push({ m, ownDesc, origFn });
  }

  const applied = [];
  try {
    for (const { m, ownDesc, origFn } of specs) {
      const wrapped = function (...args) {
        const nextArgs = [...args];
        if (nextArgs.length > 0 && (typeof nextArgs[0] === 'string' || Array.isArray(nextArgs[0]))) {
          nextArgs[0] = sanitizeSinkTextArg(nextArgs[0], `doc.${m}`);
        }
        return origFn.apply(this, nextArgs);
      };
      try {
        Object.defineProperty(doc, m, {
          value: wrapped,
          writable: ownDesc ? ownDesc.writable : true,
          configurable: ownDesc ? ownDesc.configurable : true,
          enumerable: ownDesc ? ownDesc.enumerable : false
        });
      } catch (defineErr) {
        throw createTextGuardUnavailableError(m, 'property redefinition failed', defineErr);
      }
      applied.push({ m, ownDesc });
    }
    return await fn();
  } finally {
    for (let i = applied.length - 1; i >= 0; i--) {
      const { m, ownDesc } = applied[i];
      if (ownDesc) {
        Object.defineProperty(doc, m, ownDesc);
      } else {
        delete doc[m];
      }
    }
  }
}
