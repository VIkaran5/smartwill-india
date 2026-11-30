/**
 * SmartWill India — Core Dynamic PDF Layout Engine (Stage 4.2A Revised)
 * File: js/services/pdfLayoutEngine.js
 *
 * A generic, dependency-free, two-pass flowable layout engine for jsPDF.
 * Implements:
 * 1. Declarative Block Hierarchy: FlowableBlock, TextBlock, HeaderBlock, CompoundBlock, CustomRenderBlock
 * 2. Two-Pass Layout Budgeting: Pass 1 Virtual Measurement & Pagination; Pass 2 Concrete Rendering
 * 3. Exact Text Preservation: Slices original strings with zero character loss: head.text + tail.text === originalText
 * 4. Strict Widow / Orphan Prevention: Minimum 2-line constraints on paragraph splits
 * 5. TextBlock spacingAfter: Parity between measured totalHeight and rendered renderedHeight
 * 6. Keep-With-Next Enforcement: Headers and continuation titles never orphaned at the bottom of a page
 * 7. Compound Block Deep Splitting: Splits individual splittable children; atomic anchor protects continuation headers
 * 8. Active Drawing Boundary Enforcement: Restricted drawing capability facade intercepts rect, line, text, addImage calls
 * 9. Content Bottom Overflow Guard: Enforces that rendered vertical extents strictly do not cross contentBottom
 * 10. Configurable Maximum Page Ceiling: Aborts fail-closed if maxPages exceeded (default 50 pages)
 * 11. Canvas Coordinate Tracking: Tracks true vertical boundaries for legal signatures
 */

/**
 * Custom Error Classes for Fail-Closed Layout Defense
 */
export class LayoutBudgetError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'LayoutBudgetError';
    this.code = details.errorCode || details.code || 'ERR_BLOCK_EXCEEDS_PAGE_BUDGET';
    this.details = details;
  }
}

export class PaginationLimitError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PaginationLimitError';
    this.code = 'ERR_PAGINATION_LIMIT_EXCEEDED';
    this.details = details;
  }
}

export class PaginationLoopError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PaginationLoopError';
    this.code = 'ERR_PAGINATION_ZERO_PROGRESS';
    this.details = details;
  }
}

/**
 * Helper function for findTextSplitOffset: matches targetLine across source from offset,
 * permitting internal/boundary whitespace skip.
 */
function matchLineAt(source, offset, targetLine) {
  let cur = offset;
  const sLen = source.length;
  for (let i = 0; i < targetLine.length; i++) {
    const tch = targetLine[i];
    while (cur < sLen && source[cur] !== tch && /[\r\n\t ]/.test(source[cur])) {
      cur++;
    }
    if (cur >= sLen || source[cur] !== tch) {
      return -1;
    }
    cur++;
  }
  return cur;
}

/**
 * Sequential character matching algorithm that guarantees 100% exact text preservation.
 * Finds the exact character index in originalText where headLines ends and tailLines begins.
 * Slices originalText directly such that: headText + tailText === originalText.
 * Handles CRLF, LF, multiple blank lines, leading/trailing whitespace, punctuation, unicode,
 * and repeated phrases without ambiguity.
 *
 * Fail-Closed Defense:
 * - Deterministically matches all headLines characters against source.
 * - Enforces full line matching on tail candidate (rejecting misleading short prefixes).
 * - Only permits boundary whitespace between headLines and firstTailLine.
 * - Validates complete sequential partition across all tailLines.
 * - Throws LayoutBudgetError with ERR_SOURCE_LINE_MISMATCH if logical lines cannot be reconciled.
 *
 * @param {string} originalText
 * @param {string[]} headLines
 * @param {string[]} tailLines
 * @returns {{ headText: string, tailText: string, splitIndex: number }}
 */
export function findTextSplitOffset(originalText, headLines, tailLines) {
  const src = String(originalText || '');
  if (!src) return { headText: '', tailText: '', splitIndex: 0 };
  if (!tailLines || tailLines.length === 0) return { headText: src, tailText: '', splitIndex: src.length };
  if (!headLines || headLines.length === 0) return { headText: '', tailText: src, splitIndex: 0 };

  let srcIdx = 0;
  const srcLen = src.length;

  // Step 1: Strictly match headLines sequentially in originalText
  for (let l = 0; l < headLines.length; l++) {
    const line = String(headLines[l] || '');
    if (line.length === 0) {
      while (srcIdx < srcLen && /[\t ]/.test(src[srcIdx])) {
        srcIdx++;
      }
      if (srcIdx < srcLen && (src[srcIdx] === '\r' || src[srcIdx] === '\n')) {
        if (src[srcIdx] === '\r' && src[srcIdx + 1] === '\n') {
          srcIdx += 2;
        } else {
          srcIdx += 1;
        }
      }
      continue;
    }
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      while (srcIdx < srcLen && src[srcIdx] !== ch && /[\r\n\t ]/.test(src[srcIdx])) {
        srcIdx++;
      }
      if (srcIdx >= srcLen || src[srcIdx] !== ch) {
        const err = new LayoutBudgetError(
          `Source text reconciliation failed: head line ${l} character "${ch}" (col ${c}) does not match source at index ${srcIdx}.`,
          { errorCode: 'ERR_SOURCE_LINE_MISMATCH', lineIndex: l, charIndex: c, expectedChar: ch, srcIdx }
        );
        err.code = 'ERR_SOURCE_LINE_MISMATCH';
        throw err;
      }
      srcIdx++;
    }
  }

  // Step 2: Locate exact splitIndex for firstTailLine across boundary whitespace
  let firstNonEmptyTailIdx = 0;
  while (firstNonEmptyTailIdx < tailLines.length && String(tailLines[firstNonEmptyTailIdx] || '').length === 0) {
    firstNonEmptyTailIdx++;
  }

  let splitIndex = srcIdx;

  if (firstNonEmptyTailIdx === 0 && tailLines.length > 0 && String(tailLines[0] || '').length > 0) {
    const firstTailLine = String(tailLines[0]);
    let candidate = srcIdx;
    let found = false;
    while (candidate < srcLen) {
      if (src[candidate] === firstTailLine[0]) {
        const matchEnd = matchLineAt(src, candidate, firstTailLine);
        if (matchEnd !== -1) {
          splitIndex = candidate;
          found = true;
          break;
        }
      }
      // Between headLines and firstTailLine, only boundary whitespace is allowed
      if (!/[\r\n\t ]/.test(src[candidate])) {
        break;
      }
      candidate++;
    }

    if (!found) {
      const err = new LayoutBudgetError(
        `Source text reconciliation failed: tail line 0 "${firstTailLine.slice(0, 20)}" could not be matched at split boundary.`,
        { errorCode: 'ERR_SOURCE_LINE_MISMATCH', lineIndex: 0, firstTailLine }
      );
      err.code = 'ERR_SOURCE_LINE_MISMATCH';
      throw err;
    }
  }

  const headText = src.slice(0, splitIndex);
  const tailText = src.slice(splitIndex);

  // Step 3: Strictly match tailLines sequentially in tailText
  let tailIdx = 0;
  const tailLen = tailText.length;
  for (let l = 0; l < tailLines.length; l++) {
    const line = String(tailLines[l] || '');
    if (line.length === 0) {
      while (tailIdx < tailLen && /[\t ]/.test(tailText[tailIdx])) {
        tailIdx++;
      }
      if (tailIdx < tailLen && (tailText[tailIdx] === '\r' || tailText[tailIdx] === '\n')) {
        if (tailText[tailIdx] === '\r' && tailText[tailIdx + 1] === '\n') {
          tailIdx += 2;
        } else {
          tailIdx += 1;
        }
      }
      continue;
    }
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      while (tailIdx < tailLen && tailText[tailIdx] !== ch && /[\r\n\t ]/.test(tailText[tailIdx])) {
        tailIdx++;
      }
      if (tailIdx >= tailLen || tailText[tailIdx] !== ch) {
        const err = new LayoutBudgetError(
          `Source text reconciliation failed: tail line ${l} character "${ch}" (col ${c}) does not match tail source at index ${tailIdx}.`,
          { errorCode: 'ERR_SOURCE_LINE_MISMATCH', lineIndex: l, charIndex: c, expectedChar: ch, tailIdx }
        );
        err.code = 'ERR_SOURCE_LINE_MISMATCH';
        throw err;
      }
      tailIdx++;
    }
  }

  // Step 4: Validate unconsumed remainder of tailText contains ONLY permitted trailing whitespace
  while (tailIdx < tailLen) {
    const remChar = tailText[tailIdx];
    if (!/[\r\n\t ]/.test(remChar)) {
      const unexpectedSnippet = tailText.slice(tailIdx, tailIdx + 30);
      const err = new LayoutBudgetError(
        `Source text reconciliation failed: unverified non-whitespace trailing content detected after final tail line: "${unexpectedSnippet}". Expected EOF or trailing whitespace.`,
        { errorCode: 'ERR_SOURCE_LINE_MISMATCH', tailIdx, unexpectedSnippet }
      );
      err.code = 'ERR_SOURCE_LINE_MISMATCH';
      throw err;
    }
    tailIdx++;
  }

  return { headText, tailText, splitIndex };
}

/**
 * Creates an immutable snapshot of an object or array via recursive Object.freeze.
 * Protects against internal state leakage from methods returning mutable structures
 * (e.g. getCurrentPageInfo, getPageInfo, getFont, getFilters).
 *
 * @param {*} obj
 * @param {WeakMap} [seen]
 * @returns {*}
 */
export function makeImmutableSnapshot(obj, seen = new WeakMap()) {
  if (obj === null || (typeof obj !== 'object' && typeof obj !== 'function')) return obj;
  if (typeof obj === 'function') {
    throw new LayoutBudgetError('Function values cannot be exported in immutable snapshots.', {
      errorCode: 'ERR_UNSAFE_SNAPSHOT_VALUE'
    });
  }
  if (seen.has(obj)) return seen.get(obj);

  const proto = Object.getPrototypeOf(obj);
  if (!Array.isArray(obj) && proto !== Object.prototype && proto !== null) {
    throw new LayoutBudgetError('Only plain data objects can be exported as immutable snapshots.', {
      errorCode: 'ERR_UNSAFE_SNAPSHOT_VALUE'
    });
  }

  const clone = Array.isArray(obj) ? [] : Object.create(null);
  seen.set(obj, clone);

  for (const key of Reflect.ownKeys(obj)) {
    if (Array.isArray(obj) && key === 'length') continue;
    const descriptor = Reflect.getOwnPropertyDescriptor(obj, key);
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      throw new LayoutBudgetError('Accessor properties cannot be exported in immutable snapshots.', {
        errorCode: 'ERR_UNSAFE_SNAPSHOT_VALUE',
        property: String(key)
      });
    }
    Object.defineProperty(clone, key, {
      value: makeImmutableSnapshot(descriptor.value, seen),
      enumerable: Boolean(descriptor.enumerable),
      configurable: false,
      writable: false
    });
  }
  return Object.freeze(clone);
}

/**
 * Proxy compatibility helper. A non-configurable, non-writable object value
 * cannot be substituted by a Proxy descriptor without violating ECMAScript
 * invariants. Never infer deep immutability from Object.isFrozen().
 */
export function safeBuildDescriptor(targetDesc, replacementValue, callerName, propName) {
  if (!targetDesc) return undefined;
  if (!targetDesc.configurable && !targetDesc.writable) {
    if (replacementValue !== targetDesc.value) {
      throw new LayoutBudgetError(
        `Caller "${callerName}" cannot replace non-configurable, non-writable property "${propName}".`,
        { callerName, prop: propName, errorCode: 'ERR_PROHIBITED_PAGE_MUTATION' }
      );
    }
    return targetDesc;
  }
  return {
    value: replacementValue,
    writable: Boolean(targetDesc.writable),
    enumerable: Boolean(targetDesc.enumerable),
    configurable: Boolean(targetDesc.configurable)
  };
}

/**
 * Restricted capability facade for renderer callbacks and custom blocks.
 *
 * This intentionally is NOT a Proxy around jsPDF. The raw document, its
 * prototype, internal object, page arrays, and private stream API never cross
 * this boundary. Only explicitly listed drawing, styling and measurement
 * capabilities are exposed through a frozen null-prototype object.
 */
const DRAWING_METHODS = Object.freeze([
  'rect', 'line', 'text', 'addImage', 'circle', 'ellipse', 'triangle'
]);
const STYLING_METHODS = Object.freeze([
  'setFont', 'setFontSize', 'setTextColor', 'setDrawColor', 'setFillColor',
  'setLineWidth', 'setLineDashPattern'
]);
const MEASUREMENT_METHODS = Object.freeze([
  'getTextWidth', 'getLineHeight', 'splitTextToSize'
]);
const PAGE_MUTATION_METHODS = Object.freeze([
  'addPage', 'setPage', 'insertPage', 'movePage', 'deletePage',
  'cellAddPage', 'setPageWidth', 'setPageHeight', 'output'
]);

function createDrawingFacade(doc, options = {}) {
  if (!doc || typeof doc !== 'object') {
    throw new LayoutBudgetError('A valid jsPDF document is required for a drawing facade.', {
      errorCode: 'ERR_INVALID_DRAWING_DOCUMENT'
    });
  }

  const {
    callerName = 'renderer',
    startY = -Infinity,
    endY = Infinity,
    enforceBounds = false,
    onCoordinateRecord
  } = options;
  const tolerance = 0.5;

  const assertFinite = (value, label) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new LayoutBudgetError(`${callerName}: ${label} must be a finite number.`, {
        callerName, label, value, errorCode: 'ERR_NON_FINITE_COORDINATE'
      });
    }
  };
  const assertY = (value, label) => {
    assertFinite(value, label);
    if (enforceBounds && (value < startY - tolerance || value > endY + tolerance)) {
      throw new LayoutBudgetError(`${callerName}: ${label}=${value} is outside [${startY}, ${endY}].`, {
        callerName, label, value, startY, endY, errorCode: 'ERR_DRAWING_BOUNDS'
      });
    }
    if (typeof onCoordinateRecord === 'function') onCoordinateRecord(value);
  };
  const measureTextBottom = (textValue, x, y, optionsArg) => {
    assertFinite(x, 'text x');
    assertY(y, 'text y');
    let lines = [];
    const input = Array.isArray(textValue) ? textValue : [textValue];
    for (const item of input) {
      const normalized = String(item == null ? '' : item).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      lines.push(...normalized.split('\n'));
    }
    if (optionsArg && typeof optionsArg === 'object' && optionsArg.maxWidth) {
      lines = lines.flatMap(line => {
        const wrapped = doc.splitTextToSize(line, optionsArg.maxWidth);
        return Array.isArray(wrapped) ? wrapped : [wrapped];
      });
    }
    if (lines.length > 1) {
      const scaleFactor = Number(doc.internal && doc.internal.scaleFactor) || 2.834645669291339;
      const lineHeight = typeof doc.getLineHeight === 'function'
        ? doc.getLineHeight()
        : (Number(doc.getFontSize && doc.getFontSize()) || 10) * 1.15;
      assertY(y + ((lines.length - 1) * lineHeight / scaleFactor), 'multiline text bottom');
    }
  };

  const facade = Object.create(null);
  const addMethod = (name, implementation) => {
    Object.defineProperty(facade, name, {
      value: implementation,
      enumerable: true,
      configurable: false,
      writable: false
    });
  };
  const addDocMethod = (name, argsTransform = args => args) => {
    if (typeof doc[name] !== 'function') return;
    addMethod(name, (...args) => {
      const result = doc[name](...argsTransform(args));
      if (result === doc) return facade;
      if (result !== null && typeof result === 'object') return makeImmutableSnapshot(result);
      return result;
    });
  };

  for (const name of PAGE_MUTATION_METHODS) {
    addMethod(name, () => {
      throw new LayoutBudgetError(`${callerName} cannot invoke doc.${name}(). Page sequencing and document output are engine-owned.`, {
        callerName, action: name, errorCode: 'ERR_PROHIBITED_PAGE_MUTATION'
      });
    });
  }

  addMethod('rect', (x, y, width, height, style) => {
    assertFinite(x, 'rect x'); assertFinite(width, 'rect width'); assertFinite(height, 'rect height');
    assertY(y, 'rect top'); assertY(y + height, 'rect bottom');
    doc.rect(x, y, width, height, style);
    return facade;
  });
  addMethod('line', (x1, y1, x2, y2) => {
    assertFinite(x1, 'line x1'); assertFinite(x2, 'line x2');
    assertY(y1, 'line y1'); assertY(y2, 'line y2');
    doc.line(x1, y1, x2, y2);
    return facade;
  });
  addMethod('text', (textValue, x, y, textOptions) => {
    measureTextBottom(textValue, x, y, textOptions);
    doc.text(textValue, x, y, textOptions);
    return facade;
  });
  addMethod('addImage', (imageData, format, x, y, width, height, ...rest) => {
    assertFinite(x, 'image x'); assertFinite(width, 'image width'); assertFinite(height, 'image height');
    assertY(y, 'image top'); assertY(y + height, 'image bottom');
    doc.addImage(imageData, format, x, y, width, height, ...rest);
    return facade;
  });
  addMethod('circle', (x, y, radius, style) => {
    assertFinite(x, 'circle x'); assertFinite(radius, 'circle radius');
    assertY(y - radius, 'circle top'); assertY(y + radius, 'circle bottom');
    doc.circle(x, y, radius, style);
    return facade;
  });
  addMethod('ellipse', (x, y, rx, ry, style) => {
    assertFinite(x, 'ellipse x'); assertFinite(rx, 'ellipse rx'); assertFinite(ry, 'ellipse ry');
    assertY(y - ry, 'ellipse top'); assertY(y + ry, 'ellipse bottom');
    doc.ellipse(x, y, rx, ry, style);
    return facade;
  });
  addMethod('triangle', (x1, y1, x2, y2, x3, y3, style) => {
    assertFinite(x1, 'triangle x1'); assertFinite(x2, 'triangle x2'); assertFinite(x3, 'triangle x3');
    assertY(y1, 'triangle y1'); assertY(y2, 'triangle y2'); assertY(y3, 'triangle y3');
    doc.triangle(x1, y1, x2, y2, x3, y3, style);
    return facade;
  });

  for (const name of STYLING_METHODS) addDocMethod(name);
  for (const name of MEASUREMENT_METHODS) addDocMethod(name);

  addMethod('getNumberOfPages', () => Number(doc.internal && doc.internal.getNumberOfPages ? doc.internal.getNumberOfPages() : 0));
  addMethod('getPageWidth', () => Number(doc.internal.pageSize.getWidth()));
  addMethod('getPageHeight', () => Number(doc.internal.pageSize.getHeight()));

  Object.defineProperties(facade, {
    internal: {
      enumerable: false, configurable: false,
      get() {
        throw new LayoutBudgetError(`${callerName} cannot access jsPDF internals.`, {
          callerName, errorCode: 'ERR_PROHIBITED_PAGE_MUTATION'
        });
      }
    },
    __private__: {
      enumerable: false, configurable: false,
      get() {
        throw new LayoutBudgetError(`${callerName} cannot access jsPDF private stream methods.`, {
          callerName, errorCode: 'ERR_PROHIBITED_PAGE_MUTATION'
        });
      }
    },
    pageWidth: { enumerable: true, configurable: false, get: () => Number(doc.internal.pageSize.getWidth()) },
    pageHeight: { enumerable: true, configurable: false, get: () => Number(doc.internal.pageSize.getHeight()) },
    startY: { enumerable: true, configurable: false, get: () => startY },
    endY: { enumerable: true, configurable: false, get: () => endY }
  });
  return Object.freeze(facade);
}

/** Compatibility export: exposes only safe dimensions and scalar metadata. */
export function createGuardedInternalProxy(rawInternal, callerName = 'renderer') {
  if (!rawInternal || typeof rawInternal !== 'object') {
    throw new LayoutBudgetError('jsPDF internal object is unavailable.', { errorCode: 'ERR_INVALID_DRAWING_DOCUMENT' });
  }
  const safe = Object.create(null);
  Object.defineProperties(safe, {
    scaleFactor: { enumerable: true, value: Number(rawInternal.scaleFactor) },
    pageWidth: { enumerable: true, value: Number(rawInternal.pageSize.getWidth()) },
    pageHeight: { enumerable: true, value: Number(rawInternal.pageSize.getHeight()) },
    getNumberOfPages: {
      enumerable: true,
      value: () => Number(rawInternal.getNumberOfPages())
    },
    pages: { enumerable: false, get() { throw new LayoutBudgetError(`${callerName} cannot access page arrays.`, { errorCode: 'ERR_PROHIBITED_PAGE_MUTATION' }); } },
    write: { enumerable: false, get() { throw new LayoutBudgetError(`${callerName} cannot access PDF stream writers.`, { errorCode: 'ERR_PROHIBITED_PAGE_MUTATION' }); } }
  });
  return Object.freeze(safe);
}

/** Compatibility name retained; returns a capability facade, never a Proxy. */
export function createCallbackDocProxy(doc, callbackName) {
  return createDrawingFacade(doc, { callerName: callbackName, enforceBounds: false });
}

/** Returns a bounded capability facade for a custom render block. */
export function createGuardedDocProxy(doc, startY, endY, blockType, onCoordinateRecord, enforceBounds = true) {
  return createDrawingFacade(doc, {
    callerName: blockType,
    startY,
    endY,
    enforceBounds,
    onCoordinateRecord
  });
}

export class FlowableBlock {
  constructor(options = {}) {
    this.type = options.type || 'FlowableBlock';
    this.isSplittable = Boolean(options.isSplittable);
    this.keepWithNext = Boolean(options.keepWithNext);
    this.minNextHeight = Number(options.minNextHeight) || 0;
    this.spacingAfter = Number(options.spacingAfter) || 0;
    this.metadata = options.metadata || {};
  }

  measure(availableWidth, doc) {
    throw new Error(`measure() not implemented on ${this.constructor.name}`);
  }

  render(doc, x, y, availableWidth, context) {
    throw new Error(`render() not implemented on ${this.constructor.name}`);
  }

  split(availableHeight, availableWidth, doc) {
    return null;
  }
}

/**
 * TextBlock: Paragraph with double or single line spacing, font states and widow/orphan protection.
 * Preserves original text formatting and exact line slices with 100% character identity.
 */
export class TextBlock extends FlowableBlock {
  constructor(text, options = {}) {
    super({
      type: options.type || 'TextBlock',
      isSplittable: options.isSplittable !== false, // default true
      keepWithNext: options.keepWithNext || false,
      minNextHeight: options.minNextHeight || 0,
      spacingAfter: Number(options.spacingAfter) || 0,
      metadata: options.metadata || {}
    });
    this.text = String(text || '');
    this.fontSize = Number(options.fontSize) || 8.5;
    this.lineHeight = Number(options.lineHeight) || 6.8;
    this.fontFamily = options.fontFamily || 'helvetica';
    this.fontStyle = options.fontStyle || 'normal';
    this.textColor = options.textColor || [15, 23, 42];
    this.align = options.align || 'left';
    this.indent = Number(options.indent) || 0;
    this.lines = Array.isArray(options.lines) ? options.lines : null;
  }

  applyFont(doc) {
    doc.setFont(this.fontFamily, this.fontStyle);
    doc.setFontSize(this.fontSize);
    if (Array.isArray(this.textColor)) {
      if (this.textColor.length === 3) doc.setTextColor(this.textColor[0], this.textColor[1], this.textColor[2]);
      else if (this.textColor.length === 1) doc.setTextColor(this.textColor[0]);
    } else if (typeof this.textColor === 'number') {
      doc.setTextColor(this.textColor);
    }
  }

  getLines(availableWidth, doc) {
    if (this.lines && Array.isArray(this.lines)) {
      return this.lines;
    }
    this.applyFont(doc);
    const targetWidth = Math.max(10, availableWidth - this.indent);
    this.lines = doc.splitTextToSize(this.text, targetWidth);
    return this.lines;
  }

  measure(availableWidth, doc) {
    const lines = this.getLines(availableWidth, doc);
    const textHeight = lines.length * this.lineHeight;
    const totalHeight = textHeight + this.spacingAfter;
    const minHeight = Math.min(totalHeight, (this.lineHeight * 2) + this.spacingAfter);
    return {
      totalHeight,
      minHeight,
      lineCount: lines.length,
      textHeight,
      spacingAfter: this.spacingAfter
    };
  }

  split(availableHeight, availableWidth, doc) {
    if (!this.isSplittable) return null;
    const lines = this.getLines(availableWidth, doc);
    const totalLines = lines.length;
    if (totalLines <= 2) return null;

    let availableLines = Math.floor(availableHeight / this.lineHeight);

    // Widow/orphan constraint:
    // 1. Minimum 2 lines in head (orphan guard)
    if (availableLines < 2) return null;

    // 2. Minimum 2 lines in tail (widow guard)
    const remainingLines = totalLines - availableLines;
    if (remainingLines === 1) {
      availableLines -= 1;
    }

    if (availableLines < 2) return null;

    const headLines = lines.slice(0, availableLines);
    const tailLines = lines.slice(availableLines);

    // Exact source text partition without newline stripping: headText + tailText === originalText
    const { headText, tailText } = findTextSplitOffset(this.text, headLines, tailLines);

    const headBlock = new TextBlock(headText, {
      ...this,
      lines: headLines,
      isSplittable: false,
      spacingAfter: 0 // Boundary flush at page break
    });

    const tailBlock = new TextBlock(tailText, {
      ...this,
      lines: tailLines,
      isSplittable: true,
      spacingAfter: this.spacingAfter // Preserved at tail
    });

    return [headBlock, tailBlock];
  }

  render(doc, x, y, availableWidth, context) {
    this.applyFont(doc);
    const lines = this.getLines(availableWidth, doc);
    let curY = y;
    const printX = x + this.indent;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (context && typeof context.recordLine === 'function') {
        context.recordLine(curY);
        // Record bottom extent of text line
        context.recordLine(curY + this.lineHeight);
      }
      doc.text(line, printX, curY, { align: this.align });
      curY += this.lineHeight;
    }

    const lastTextBottom = curY;
    curY += this.spacingAfter;
    const renderedHeight = (lines.length * this.lineHeight) + this.spacingAfter;

    return {
      renderedHeight,
      lastY: lastTextBottom,
      spacingAfter: this.spacingAfter
    };
  }
}

/**
 * HeaderBlock: Heading with strict keepWithNext and configurable styling.
 */
export class HeaderBlock extends FlowableBlock {
  constructor(tag, title, options = {}) {
    const minNext = Number(options.minNextHeight) > 0 ? Number(options.minNextHeight) : 15.0;
    super({
      type: options.type || 'HeaderBlock',
      isSplittable: false,
      keepWithNext: true,
      minNextHeight: minNext,
      spacingAfter: options.spacingAfter !== undefined ? Number(options.spacingAfter) : 1.5,
      metadata: options.metadata || {}
    });
    this.tag = String(tag || '').trim();
    this.title = String(title || '').trim();
    this.fontSize = Number(options.fontSize) || 9.0;
    this.lineHeight = Number(options.lineHeight) || 5.5;
    this.fontFamily = options.fontFamily || 'helvetica';
    this.fontStyle = options.fontStyle || 'bold';
    this.textColor = options.textColor || [133, 93, 20];
    this.underline = Boolean(options.underline);
  }

  applyFont(doc) {
    doc.setFont(this.fontFamily, this.fontStyle);
    doc.setFontSize(this.fontSize);
    if (Array.isArray(this.textColor)) {
      doc.setTextColor(this.textColor[0], this.textColor[1], this.textColor[2]);
    } else {
      doc.setTextColor(this.textColor);
    }
  }

  getHeaderText() {
    return this.tag ? `${this.tag}: ${this.title.toUpperCase()}` : this.title.toUpperCase();
  }

  getLines(availableWidth, doc) {
    this.applyFont(doc);
    return doc.splitTextToSize(this.getHeaderText(), availableWidth);
  }

  measure(availableWidth, doc) {
    const lines = this.getLines(availableWidth, doc);
    const totalHeight = (lines.length * this.lineHeight) + (this.underline ? 2.5 : 1.0) + this.spacingAfter;
    return { totalHeight, minHeight: totalHeight };
  }

  render(doc, x, y, availableWidth, context) {
    this.applyFont(doc);
    const lines = this.getLines(availableWidth, doc);
    let curY = y;

    for (let i = 0; i < lines.length; i++) {
      if (context && typeof context.recordLine === 'function') {
        context.recordLine(curY);
        context.recordLine(curY + this.lineHeight);
      }
      doc.text(lines[i], x, curY);
      curY += this.lineHeight;
    }

    if (this.underline) {
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      doc.line(x, curY + 1.0, x + availableWidth, curY + 1.0);
      curY += 2.0;
    }

    curY += this.spacingAfter;
    const renderedHeight = curY - y;
    return { renderedHeight, lastY: curY - this.spacingAfter };
  }
}

/**
 * CompoundBlock: Holds closely linked child blocks (e.g. Asset Card = Anchor + Allocations).
 * Supports deep splitting of individual splittable children.
 * Enforces keepWithNext on continuation headers so continuation titles are never orphaned.
 */
export class CompoundBlock extends FlowableBlock {
  constructor(children = [], options = {}) {
    super({
      type: options.type || 'CompoundBlock',
      isSplittable: options.isSplittable !== false,
      keepWithNext: options.keepWithNext || false,
      minNextHeight: options.minNextHeight || 0,
      spacingAfter: options.spacingAfter !== undefined ? Number(options.spacingAfter) : 2.0,
      metadata: options.metadata || {}
    });
    this.children = Array.isArray(children) ? children : [];
    this.atomicAnchorCount = Math.max(1, Number(options.atomicAnchorCount) || 1);
    this.continuationHeaderFactory = typeof options.continuationHeaderFactory === 'function' ? options.continuationHeaderFactory : null;
  }

  measure(availableWidth, doc) {
    let totalHeight = 0;
    let anchorHeight = 0;

    for (let i = 0; i < this.children.length; i++) {
      const child = this.children[i];
      const m = child.measure(availableWidth, doc);
      totalHeight += m.totalHeight;
      if (i < this.atomicAnchorCount) {
        anchorHeight += m.totalHeight;
      }
    }

    // Anchor extension: if anchor child or boundary child has keepWithNext,
    // anchorHeight must extend forward to include following content so heading cannot be orphaned
    let effectiveAnchorIdx = this.atomicAnchorCount;
    while (effectiveAnchorIdx < this.children.length && this.children[effectiveAnchorIdx - 1]?.keepWithNext) {
      const extraChild = this.children[effectiveAnchorIdx];
      const extraM = extraChild.measure(availableWidth, doc);
      anchorHeight += extraM.totalHeight;
      effectiveAnchorIdx++;
    }

    totalHeight += this.spacingAfter;
    return { totalHeight, minHeight: anchorHeight + this.spacingAfter };
  }

  split(availableHeight, availableWidth, doc) {
    // Determine effective required anchor count to satisfy keepWithNext on anchor children
    let requiredAnchorCount = this.atomicAnchorCount;
    while (requiredAnchorCount < this.children.length && this.children[requiredAnchorCount - 1]?.keepWithNext) {
      requiredAnchorCount++;
    }

    if (!this.isSplittable || this.children.length <= requiredAnchorCount) {
      return null;
    }

    // Step 1: Measure anchor requirement
    let usedHeight = 0;
    const headChildren = [];

    for (let i = 0; i < requiredAnchorCount; i++) {
      const child = this.children[i];
      const m = child.measure(availableWidth, doc);
      usedHeight += m.totalHeight;
      headChildren.push(child);
    }

    // Anchor alone does not fit in remaining space -> cannot split on this page
    if (usedHeight > availableHeight) {
      return null;
    }

    // Step 2: Greedily fit subsequent children or split an individual splittable child
    let splitIdx = requiredAnchorCount;
    let partialChildSplit = null;

    for (let i = requiredAnchorCount; i < this.children.length; i++) {
      const child = this.children[i];
      const m = child.measure(availableWidth, doc);

      if (usedHeight + m.totalHeight <= availableHeight) {
        usedHeight += m.totalHeight;
        headChildren.push(child);
        splitIdx = i + 1;
      } else {
        // Child does not fit whole. Attempt deep split if child is splittable
        const childAvailableSpace = availableHeight - usedHeight;
        if (child.isSplittable && typeof child.split === 'function' && childAvailableSpace >= (m.minHeight || 10)) {
          const cSplit = child.split(childAvailableSpace, availableWidth, doc);
          if (cSplit && cSplit.length === 2) {
            const [cHead, cTail] = cSplit;
            const cHeadMetrics = cHead.measure(availableWidth, doc);
            if (usedHeight + cHeadMetrics.totalHeight <= availableHeight) {
              headChildren.push(cHead);
              partialChildSplit = { tail: cTail, resumeIdx: i + 1 };
              splitIdx = i + 1;
              break;
            }
          }
        }
        break;
      }
    }

    // Step 3: Strictly enforce keepWithNext on headChildren
    // headChildren must NEVER end with a child that requires keepWithNext!
    while (headChildren.length > 0 && headChildren[headChildren.length - 1]?.keepWithNext) {
      headChildren.pop();
      splitIdx--;
      if (partialChildSplit && splitIdx < partialChildSplit.resumeIdx) {
        partialChildSplit = null;
      }
    }

    // If after enforcing keepWithNext, headChildren does not satisfy required anchor count, split cannot occur
    if (headChildren.length < requiredAnchorCount) {
      return null;
    }

    // If no progress beyond requiredAnchorCount and no partial split, avoid splitting
    if (splitIdx === requiredAnchorCount && !partialChildSplit && headChildren.length === 0) {
      return null;
    }

    const tailChildren = [];
    let continuationHeader = null;
    if (this.continuationHeaderFactory) {
      continuationHeader = this.continuationHeaderFactory(this.metadata);
      if (continuationHeader) {
        continuationHeader.keepWithNext = true;
        tailChildren.push(continuationHeader);
      }
    }

    if (partialChildSplit) {
      tailChildren.push(partialChildSplit.tail);
      tailChildren.push(...this.children.slice(partialChildSplit.resumeIdx));
    } else {
      const remainingChildren = this.children.slice(splitIdx);
      if (remainingChildren.length === 0) return null;
      tailChildren.push(...remainingChildren);
    }

    // When a continuation header is attached, the tail compound MUST group the continuation header
    // with at least its first following content child so the header can never appear alone
    const tailAnchorCount = continuationHeader ? 2 : 1;

    const headCompound = new CompoundBlock(headChildren, {
      ...this,
      isSplittable: false,
      spacingAfter: 0
    });

    const tailCompound = new CompoundBlock(tailChildren, {
      ...this,
      isSplittable: true,
      atomicAnchorCount: tailAnchorCount,
      spacingAfter: this.spacingAfter
    });

    return [headCompound, tailCompound];
  }

  render(doc, x, y, availableWidth, context) {
    let curY = y;
    let maxLastLine = -Infinity;

    for (let i = 0; i < this.children.length; i++) {
      const child = this.children[i];
      const res = child.render(doc, x, curY, availableWidth, context);
      curY += res.renderedHeight;
      if (res.lastY !== undefined) {
        maxLastLine = Math.max(maxLastLine, res.lastY);
      }
    }

    curY += this.spacingAfter;
    const renderedHeight = curY - y;
    return { renderedHeight, lastY: maxLastLine > -Infinity ? maxLastLine : curY - this.spacingAfter };
  }
}

/**
 * CustomRenderBlock: Encapsulates arbitrary shape/drawing rendering (e.g. photo box, borders, witness grid)
 * with actively enforced drawing bounds via a restricted drawing facade.
 */
export class CustomRenderBlock extends FlowableBlock {
  constructor(renderFn, height, options = {}) {
    super({
      type: options.type || 'CustomRenderBlock',
      isSplittable: false,
      keepWithNext: options.keepWithNext || false,
      minNextHeight: options.minNextHeight || 0,
      spacingAfter: options.spacingAfter !== undefined ? Number(options.spacingAfter) : 0,
      metadata: options.metadata || {}
    });
    this.renderFn = renderFn;
    this.fixedHeight = Number(height) || 10;
    this.enforceBounds = options.enforceBounds !== false;
  }

  measure() {
    const totalHeight = this.fixedHeight + this.spacingAfter;
    return { totalHeight, minHeight: totalHeight };
  }

  render(doc, x, y, availableWidth, context) {
    const startY = y;
    const endY = y + this.fixedHeight;

    // Create a restricted drawing facade that strictly blocks out-of-bounds drawing
    const guardedDoc = createGuardedDocProxy(doc, startY, endY, this.type, (recordedY) => {
      if (context && typeof context.recordLine === 'function') {
        context.recordLine(recordedY);
      }
    }, this.enforceBounds);

    // Provide context with helper methods for backward compatibility
    const monitoredContext = {
      ...context,
      startY,
      endY,
      declaredHeight: this.fixedHeight,
      pageWidth: guardedDoc.pageWidth,
      pageHeight: guardedDoc.pageHeight,
      contentWidth: availableWidth,
      recordLine: (actualY) => {
        if (typeof actualY !== 'number' || !Number.isFinite(actualY)) {
          throw new LayoutBudgetError(
            `CustomRenderBlock "${this.type}" recordLine provided invalid coordinate: expected finite number, received ${actualY}.`,
            { blockType: this.type, invalidValue: actualY, errorCode: 'ERR_NON_FINITE_COORDINATE' }
          );
        }
        if (this.enforceBounds) {
          if (actualY < startY - 0.5 || actualY > endY + 0.5) {
            throw new LayoutBudgetError(
              `CustomRenderBlock "${this.type}" drawing callback exceeded declared height bounds (${this.fixedHeight}mm). Declared [${startY.toFixed(1)}, ${endY.toFixed(1)}]mm, but rendered coordinate at y=${actualY.toFixed(1)}mm.`,
              { startY, endY, actualY, declaredHeight: this.fixedHeight, blockType: this.type }
            );
          }
        }
        if (context && typeof context.recordLine === 'function') {
          context.recordLine(actualY);
        }
      },
      rect: (rx, ry, rw, rh, style) => guardedDoc.rect(rx, ry, rw, rh, style),
      line: (x1, y1, x2, y2) => guardedDoc.line(x1, y1, x2, y2),
      text: (textStr, tx, ty, opt) => guardedDoc.text(textStr, tx, ty, opt),
      addImage: (img, fmt, ix, iy, iw, ih, alias, compression, rotation) => guardedDoc.addImage(img, fmt, ix, iy, iw, ih, alias, compression, rotation),
      circle: (cx, cy, r, style) => guardedDoc.circle(cx, cy, r, style),
      ellipse: (cx, cy, rx, ry, style) => guardedDoc.ellipse(cx, cy, rx, ry, style),
      triangle: (x1, y1, x2, y2, x3, y3, style) => guardedDoc.triangle(x1, y1, x2, y2, x3, y3, style)
    };

    if (context && typeof context.recordLine === 'function') {
      context.recordLine(startY);
      context.recordLine(endY);
    }

    if (typeof this.renderFn === 'function') {
      this.renderFn(guardedDoc, x, y, availableWidth, monitoredContext);
    }

    const curY = endY + this.spacingAfter;
    return { renderedHeight: curY - y, lastY: endY };
  }
}

/**
 * Layout Planner: Two-Pass Virtual Space Budgeting Engine
 */
export function paginateBlocks(blocks, config, doc) {
  const pageWidth = config.pageWidth || 210;
  const pageHeight = config.pageHeight || 297;
  const margins = config.margins || { left: 50, right: 10, top: 30, bottom: 30 };
  const contentWidth = pageWidth - margins.left - margins.right;
  const contentTop = config.contentTop !== undefined ? config.contentTop : (margins.top + 8);
  const contentBottom = config.contentBottom !== undefined ? config.contentBottom : (pageHeight - margins.bottom);
  const maxPrintableHeight = contentBottom - contentTop;
  const maxPages = Number(config.maxPages) > 0 ? Number(config.maxPages) : 50;

  if (maxPrintableHeight <= 20) {
    throw new LayoutBudgetError('Printable page height is too small for layout execution.', { maxPrintableHeight });
  }

  const pages = [];
  let currentPageBlocks = [];
  let remainingSpace = maxPrintableHeight;

  // Work queue
  const queue = [...blocks];
  let pageCount = 1;

  while (queue.length > 0) {
    if (pageCount > maxPages) {
      throw new PaginationLimitError(`Document exceeded maximum allowed page budget of ${maxPages} pages.`, {
        maxPages,
        pageCount,
        unprocessedBlocksCount: queue.length
      });
    }

    const block = queue.shift();

    // Check CompoundBlock children for oversized atomic elements before measurement
    if (block instanceof CompoundBlock) {
      for (let c = 0; c < block.children.length; c++) {
        const child = block.children[c];
        const childMetrics = child.measure(contentWidth, doc);
        if (!child.isSplittable && childMetrics.totalHeight > maxPrintableHeight) {
          throw new LayoutBudgetError(
            `Atomic child of type "${child.type}" inside CompoundBlock has height ${childMetrics.totalHeight.toFixed(1)}mm which exceeds printable page height ${maxPrintableHeight.toFixed(1)}mm.`,
            { blockType: block.type, childType: child.type, childHeight: childMetrics.totalHeight, maxPrintableHeight }
          );
        }
      }
    }

    const metrics = block.measure(contentWidth, doc);

    // Fail-closed validation: atomic block larger than an entire blank page
    if (!block.isSplittable && metrics.totalHeight > maxPrintableHeight) {
      throw new LayoutBudgetError(
        `Atomic block of type "${block.type}" has height ${metrics.totalHeight.toFixed(1)}mm which exceeds printable page height ${maxPrintableHeight.toFixed(1)}mm.`,
        { blockType: block.type, blockHeight: metrics.totalHeight, maxPrintableHeight }
      );
    }

    // Check if block has keepWithNext requirement
    let effectiveRequiredSpace = metrics.totalHeight;
    if (block.keepWithNext) {
      effectiveRequiredSpace += block.minNextHeight;
    }

    // Case 1: Block fits comfortably on current page
    if (effectiveRequiredSpace <= remainingSpace) {
      currentPageBlocks.push(block);
      remainingSpace -= metrics.totalHeight;
      continue;
    }

    // Case 2: Block does NOT fit with keepWithNext lookahead, but would fit without it
    if (block.keepWithNext && metrics.totalHeight <= remainingSpace && effectiveRequiredSpace > remainingSpace) {
      pages.push(currentPageBlocks);
      currentPageBlocks = [block];
      pageCount++;
      remainingSpace = maxPrintableHeight - metrics.totalHeight;
      continue;
    }

    // Case 3: Block is splittable and can divide gracefully across the page boundary
    if (block.isSplittable && remainingSpace >= (metrics.minHeight || 10)) {
      const splitResult = block.split(remainingSpace, contentWidth, doc);
      if (splitResult && splitResult.length === 2) {
        const [headBlock, tailBlock] = splitResult;
        const headMetrics = headBlock.measure(contentWidth, doc);

        // Verification of split progress: head must fit and advance progress
        if (headMetrics.totalHeight <= remainingSpace && headMetrics.totalHeight > 0) {
          currentPageBlocks.push(headBlock);
          pages.push(currentPageBlocks);
          currentPageBlocks = [];
          pageCount++;
          remainingSpace = maxPrintableHeight;

          // Put tail at front of queue for fresh page evaluation
          queue.unshift(tailBlock);
          continue;
        }
      }
    }

    // Case 4: Cannot split or is unsplittable -> move entire block to next page
    if (currentPageBlocks.length > 0) {
      pages.push(currentPageBlocks);
      currentPageBlocks = [];
      pageCount++;
      remainingSpace = maxPrintableHeight;
      // Re-evaluate current block on the fresh page
      queue.unshift(block);
      continue;
    }

    // Case 5: Fresh page, but block still doesn't fit! (Safety guard against zero-progress loops)
    throw new PaginationLoopError(`Pagination made zero progress on block "${block.type}" on fresh page ${pageCount}.`, {
      blockType: block.type,
      totalHeight: metrics.totalHeight,
      remainingSpace
    });
  }

  // Push final page
  if (currentPageBlocks.length > 0) {
    pages.push(currentPageBlocks);
  }

  return {
    pages,
    totalPages: pages.length,
    config: {
      pageWidth,
      pageHeight,
      margins,
      contentWidth,
      contentTop,
      contentBottom,
      maxPrintableHeight,
      maxPages
    }
  };
}

/**
 * Concrete Execution Engine: Pass 2 Render & Post-Pass Stamp
 * Enforces that rendered vertical extents strictly do not cross contentBottom.
 */
export async function renderDocument(doc, config, blockTree) {
  const plan = paginateBlocks(blockTree, config, doc);
  const { pages, totalPages, config: layoutConfig } = plan;

  const pageFirstLineY = {};
  const pageLastLineY = {};

  const callbacks = config.callbacks || {};

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const pageNumber = pIdx + 1;
    if (pageNumber > 1) {
      doc.addPage();
    }

    if (typeof callbacks.beforePageRender === 'function') {
      const cbDoc = createCallbackDocProxy(doc, 'beforePageRender');
      callbacks.beforePageRender(cbDoc, pageNumber, totalPages);
    }

    const context = {
      pageNumber,
      recordLine: (y) => {
        if (pageFirstLineY[pageNumber] === undefined || y < pageFirstLineY[pageNumber]) {
          pageFirstLineY[pageNumber] = y;
        }
        if (pageLastLineY[pageNumber] === undefined || y > pageLastLineY[pageNumber]) {
          pageLastLineY[pageNumber] = y;
        }
      }
    };

    let curY = layoutConfig.contentTop;
    const pageBlocks = pages[pIdx];

    for (let bIdx = 0; bIdx < pageBlocks.length; bIdx++) {
      const block = pageBlocks[bIdx];
      const res = block.render(doc, layoutConfig.margins.left, curY, layoutConfig.contentWidth, context);
      curY += res.renderedHeight;
    }

    // Content Bottom Overflow Guard: Assert that rendered vertical extents never cross contentBottom
    const finalLastY = pageLastLineY[pageNumber] || curY;
    if (finalLastY > layoutConfig.contentBottom + 0.5) {
      throw new LayoutBudgetError(
        `Page content overflow detected on page ${pageNumber}: last rendered coordinate (${finalLastY.toFixed(1)}mm) exceeded contentBottom (${layoutConfig.contentBottom}mm).`,
        { pageNumber, finalLastY, contentBottom: layoutConfig.contentBottom }
      );
    }

    // Check for early page termination (layout notice callback)
    const unusedSpace = layoutConfig.contentBottom - curY;
    if (unusedSpace > 35.0 && typeof callbacks.onEarlyTermination === 'function') {
      const cbDoc = createCallbackDocProxy(doc, 'onEarlyTermination');
      callbacks.onEarlyTermination(cbDoc, pageNumber, curY, layoutConfig.contentBottom);
    }

    if (typeof callbacks.afterPageRender === 'function') {
      const cbDoc = createCallbackDocProxy(doc, 'afterPageRender');
      callbacks.afterPageRender(cbDoc, pageNumber, totalPages, {
        firstLineY: pageFirstLineY[pageNumber] || layoutConfig.contentTop,
        lastLineY: finalLastY,
        contentTop: layoutConfig.contentTop,
        contentBottom: layoutConfig.contentBottom,
        unusedSpace
      });
    }
  }

  if (typeof callbacks.onDocumentComplete === 'function') {
    const cbDoc = createCallbackDocProxy(doc, 'onDocumentComplete');
    callbacks.onDocumentComplete(cbDoc, {
      totalPages,
      pageFirstLineY,
      pageLastLineY,
      layoutConfig
    });
  }

  return {
    doc,
    totalPages,
    pageFirstLineY,
    pageLastLineY,
    plan
  };
}
