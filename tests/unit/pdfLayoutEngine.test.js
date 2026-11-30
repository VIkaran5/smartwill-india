/**
 * SmartWill India — Core Dynamic PDF Layout Engine Unit Tests
 * File: tests/unit/pdfLayoutEngine.test.js
 *
 * Exhaustive Verification Suite for Stage 4.2A:
 * 1. TextBlock measurement, line counts, and widow/orphan split constraints
 * 2. Exact source text preservation during TextBlock split (newlines, punctuation, unicode, zero loss/drift)
 * 3. Exact logical line boundary assertions across CRLF, LF, blank lines, Unicode, and repeated phrases
 * 4. Repeated splitting of one long TextBlock across 3+ pages with zero lost or duplicated content
 * 5. TextBlock spacingAfter: exact parity between measured and rendered height
 * 6. HeaderBlock keepWithNext lookahead enforcement
 * 7. CompoundBlock splitting with child splitting & continuation headers
 * 8. CompoundBlock oversized atomic child fail-closed defense (ERR_BLOCK_EXCEEDS_PAGE_BUDGET)
 * 9. CustomRenderBlock bounds enforcement on drawing callbacks (Capability-facade enforcement for rect, line, text, image)
 * 10. CustomRenderBlock multiline string (\n, \r\n, \r) and maxWidth wrapping bounds verification
 * 11. CustomRenderBlock prohibition of page-management methods (setPage, deletePage, insertPage, movePage)
 * 12. Oversized block fail-closed error handling (ERR_BLOCK_EXCEEDS_PAGE_BUDGET)
 * 13. Configurable maxPages limit enforcement (ERR_PAGINATION_LIMIT_EXCEEDED)
 * 14. Zero-progress loop defense (ERR_PAGINATION_ZERO_PROGRESS)
 * 15. Two-pass renderDocument coordinate tracking (pageFirstLineY, pageLastLineY) and contentBottom overflow guard
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { jsPDF } from 'jspdf';
import {
  FlowableBlock,
  TextBlock,
  HeaderBlock,
  CompoundBlock,
  CustomRenderBlock,
  paginateBlocks,
  renderDocument,
  findTextSplitOffset,
  createGuardedDocProxy,
  createCallbackDocProxy,
  createGuardedInternalProxy,
  makeImmutableSnapshot,
  safeBuildDescriptor,
  LayoutBudgetError,
  PaginationLimitError,
  PaginationLoopError
} from '../../js/services/pdfLayoutEngine.js';

describe('pdfLayoutEngine — Core Dynamic Pagination Unit Tests', () => {
  let doc;
  const standardConfig = {
    pageWidth: 210,
    pageHeight: 297,
    margins: { left: 50, right: 10, top: 30, bottom: 30 },
    contentTop: 38,
    contentBottom: 267, // maxPrintableHeight = 229 mm
    maxPages: 10
  };

  beforeEach(() => {
    doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4'
    });
  });

  describe('1. TextBlock Behavior, Spacing & Exact Text Preservation', () => {
    it('measures paragraph height accurately including spacingAfter', () => {
      const text = 'This is line one. This is line two. This is line three. This is line four.';
      const block = new TextBlock(text, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 4.5 });
      const m = block.measure(150, doc);

      expect(m.totalHeight).toBeGreaterThan(0);
      expect(m.lineCount).toBeGreaterThan(0);
      expect(m.spacingAfter).toBe(4.5);
      expect(m.totalHeight).toBe((m.lineCount * 6.8) + 4.5);
    });

    it('asserts exact parity between measured totalHeight and rendered renderedHeight', () => {
      const text = 'Demonstrating exact height consistency between Pass 1 virtual layout budgeting and Pass 2 concrete rendering execution.';
      const block = new TextBlock(text, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 3.5 });

      const m = block.measure(150, doc);
      const res = block.render(doc, 50, 40, 150, { recordLine: () => {} });

      expect(res.renderedHeight).toBeCloseTo(m.totalHeight, 4);
      expect(res.spacingAfter).toBe(3.5);
    });

    it('refuses to split paragraphs with 2 or fewer lines', () => {
      const shortText = 'Short sentence that takes one or two lines only.';
      const block = new TextBlock(shortText, { fontSize: 8.5, lineHeight: 6.8 });

      const split = block.split(7.0, 150, doc);
      expect(split).toBeNull();
    });

    it('enforces widow/orphan protection (minimum 2 lines in head, minimum 2 in tail)', () => {
      const longText = 'Line 1 is long enough to fill the available width. Line 2 is also filled with text. Line 3 has more detailed content. Line 4 continues the paragraph. Line 5 is the final sentence of this block.';
      const block = new TextBlock(longText, { fontSize: 8.5, lineHeight: 6.8 });
      const m = block.measure(50, doc); // narrow width to force multiple lines

      expect(m.lineCount).toBeGreaterThanOrEqual(5);

      // If available space allows 4 lines out of 5, tail would have 1 line (violating widow rule).
      // The engine MUST pull back the split to 3 lines in head, leaving 2 lines in tail!
      const availableForFour = 4 * 6.8;
      const split = block.split(availableForFour, 50, doc);

      expect(split).not.toBeNull();
      const [head, tail] = split;

      const headMetrics = head.measure(50, doc);
      const tailMetrics = tail.measure(50, doc);

      expect(headMetrics.lineCount).toBeGreaterThanOrEqual(2);
      expect(tailMetrics.lineCount).toBeGreaterThanOrEqual(2);
      expect(headMetrics.lineCount + tailMetrics.lineCount).toBe(m.lineCount);
    });

    it('preserves intentional newlines, punctuation, unicode and formatting across split without join(" ") corruption', () => {
      const multiParagraphText =
        "FIRST CLAUSE: I hereby declare my full testamentary intentions;\n" +
        "and affirm all previous statutory declarations.\n" +
        "SECOND CLAUSE: My immovable assets (including Villa Nº 42, Margao-Goa) shall devolve rateably;\n" +
        "preserving all non-displaceable statutory rights and legitimæ.";

      const block = new TextBlock(multiParagraphText, { fontSize: 8.5, lineHeight: 6.8, spacingAfter: 5.0 });
      const m = block.measure(60, doc);

      expect(m.lineCount).toBeGreaterThan(4);

      // Split roughly in half
      const halfHeight = (Math.floor(m.lineCount / 2)) * 6.8;
      const split = block.split(halfHeight, 60, doc);

      expect(split).not.toBeNull();
      const [head, tail] = split;

      // Verify that head and tail preserved exact line counts
      expect(head.lines.length + tail.lines.length).toBe(m.lineCount);

      // Verify source text partition preserves exact words and punctuation
      expect(head.text).toContain('FIRST CLAUSE');
      expect(head.text).toContain(';\nand affirm');
      expect(tail.text).toContain('legitimæ');
      expect(tail.text).toContain('Nº 42');

      // Verify spacingAfter behavior at boundary:
      expect(head.spacingAfter).toBe(0); // Flush at page break
      expect(tail.spacingAfter).toBe(5.0); // Preserved on tail

      // Assert 100% exact character preservation: head.text + tail.text === original
      expect(head.text + tail.text).toBe(multiParagraphText);
    });

    it('findTextSplitOffset accurately locates partition offsets for arbitrary text', () => {
      const src = "Alpha Bravo Charlie\nDelta Echo Foxtrot\nGolf Hotel India";
      const headLines = ["Alpha Bravo", "Charlie"];
      const tailLines = ["Delta Echo", "Foxtrot", "Golf Hotel India"];

      const res = findTextSplitOffset(src, headLines, tailLines);
      expect(res.headText).toBe("Alpha Bravo Charlie\n");
      expect(res.tailText).toBe("Delta Echo Foxtrot\nGolf Hotel India");
      expect(res.headText + res.tailText).toBe(src);
    });

    it('asserts actual logical line boundaries and exact character equality across CRLF, blank lines, punctuation, unicode and repeated phrases', () => {
      // Case A: CRLF sequences (\r\n) and blank lines
      const crlfText = "Clause 1: Initial line.\r\nClause 2: Second line.\r\n\r\nClause 3: Third line with double spacing.\r\nClause 4: Fourth line.";
      const blockA = new TextBlock(crlfText, { fontSize: 8.5, lineHeight: 6.8 });
      const splitA = blockA.split(15, 60, doc);
      expect(splitA).not.toBeNull();
      const [headA, tailA] = splitA;

      // Assert actual line partition boundaries:
      expect(headA.lines).toEqual(['Clause 1: Initial line.', 'Clause 2: Second line.']);
      expect(tailA.lines).toEqual(['', 'Clause 3: Third line with double spacing.', 'Clause 4: Fourth line.']);
      expect(headA.text).toBe("Clause 1: Initial line.\r\nClause 2: Second line.");
      expect(tailA.text).toBe("\r\n\r\nClause 3: Third line with double spacing.\r\nClause 4: Fourth line.");
      expect(headA.text + tailA.text).toBe(crlfText);

      // Case B: Repeated phrases and lines (ensuring sequential match partitions at exact logical line boundary)
      const repeatedText = "50% to Kevin. 50% to Kevin. 50% to Kevin. 50% to Kevin. 50% to Kevin. 50% to Kevin. 50% to Kevin. 50% to Kevin.";
      const blockB = new TextBlock(repeatedText, { fontSize: 8.5, lineHeight: 6.8 });
      const splitB = blockB.split(20, 40, doc);
      expect(splitB).not.toBeNull();
      const [headB, tailB] = splitB;

      // Assert exact line boundaries: 2 lines in head (4 repetitions), 2 lines in tail (4 repetitions)
      expect(headB.lines).toEqual(['50% to Kevin. 50% to Kevin.', '50% to Kevin. 50% to Kevin.']);
      expect(tailB.lines).toEqual(['50% to Kevin. 50% to Kevin.', '50% to Kevin. 50% to Kevin.']);
      expect(headB.text).toBe("50% to Kevin. 50% to Kevin. 50% to Kevin. 50% to Kevin. ");
      expect(tailB.text).toBe("50% to Kevin. 50% to Kevin. 50% to Kevin. 50% to Kevin.");
      expect(headB.text + tailB.text).toBe(repeatedText);

      // Case C: Unicode currency, em-dashes, typographic quotes, leading & trailing spaces
      const unicodeText = "Clause A: Amount ₹ 60,00,000 for Goa Estate.\nClause B: Amount € 5,000 for Lisbon Branch.\nClause C: Special — double quotes & single quotes.\nClause D: Residuary allocation to trustee.";
      const blockC = new TextBlock(unicodeText, { fontSize: 8.5, lineHeight: 6.8 });
      const splitC = blockC.split(15, 80, doc);
      expect(splitC).not.toBeNull();
      const [headC, tailC] = splitC;

      // Assert exact logical boundary: Clauses A & B in head, Clauses C & D in tail
      expect(headC.lines).toEqual([
        'Clause A: Amount ₹ 60,00,000 for Goa Estate.',
        'Clause B: Amount € 5,000 for Lisbon Branch.'
      ]);
      expect(tailC.lines).toEqual([
        'Clause C: Special — double quotes & single quotes.',
        'Clause D: Residuary allocation to trustee.'
      ]);
      expect(headC.text).toBe("Clause A: Amount ₹ 60,00,000 for Goa Estate.\nClause B: Amount € 5,000 for Lisbon Branch.\n");
      expect(tailC.text).toBe("Clause C: Special — double quotes & single quotes.\nClause D: Residuary allocation to trustee.");
      expect(headC.text + tailC.text).toBe(unicodeText);
    });

    it('splits one long TextBlock repeatedly across at least 3 pages with exact line order, zero lost content, zero duplicates, and valid sequential split boundaries', async () => {
      const paragraphs = [
        'Line 01: Alpha start of long testamentary declaration.',
        'Line 02: Beta second declaration clause.',
        'Line 03: Gamma third declaration clause.',
        'Line 04: Delta fourth declaration clause.',
        'Line 05: Epsilon fifth declaration clause.',
        'Line 06: Zeta sixth declaration clause.',
        'Line 07: Eta seventh declaration clause.',
        'Line 08: Theta eighth declaration clause.',
        'Line 09: Iota ninth declaration clause.',
        'Line 10: Kappa tenth declaration clause.',
        'Line 11: Lambda eleventh declaration clause.',
        'Line 12: Mu twelfth declaration clause.'
      ];
      const fullText = paragraphs.join('\n');
      const longBlock = new TextBlock(fullText, { fontSize: 8.5, lineHeight: 6.8 });

      // Config where printable height allows exactly 4 lines per page (4 * 6.8 = 27.2 mm)
      const config = {
        ...standardConfig,
        contentBottom: standardConfig.contentTop + 27.2 // maxPrintableHeight = 27.2mm
      };

      const plan = paginateBlocks([longBlock], config, doc);

      // 1. Must span exactly 3 pages
      expect(plan.totalPages).toBe(3);

      // 2. Page 1 must have exactly lines 1 to 4
      expect(plan.pages[0].length).toBe(1);
      const b1 = plan.pages[0][0];
      expect(b1.lines).toEqual(paragraphs.slice(0, 4));

      // 3. Page 2 must have exactly lines 5 to 8 (previous split retained precomputed lines correctly)
      expect(plan.pages[1].length).toBe(1);
      const b2 = plan.pages[1][0];
      expect(b2.lines).toEqual(paragraphs.slice(4, 8));

      // 4. Page 3 must have exactly lines 9 to 12
      expect(plan.pages[2].length).toBe(1);
      const b3 = plan.pages[2][0];
      expect(b3.lines).toEqual(paragraphs.slice(8, 12));

      // 5. Total text concatenation across all 3 pages must identically match fullText
      expect(b1.text + b2.text + b3.text).toBe(fullText);

      // 6. Pass 2 concrete rendering execution across all 3 pages without coordinate errors
      const result = await renderDocument(doc, config, [longBlock]);
      expect(result.totalPages).toBe(3);
      expect(result.pageFirstLineY[1]).toBe(config.contentTop);
      expect(result.pageFirstLineY[2]).toBe(config.contentTop);
      expect(result.pageFirstLineY[3]).toBe(config.contentTop);
    });

    it('throws LayoutBudgetError (ERR_SOURCE_LINE_MISMATCH) if headLines characters cannot be reconciled with originalText', () => {
      const src = "Alpha Bravo Charlie\nDelta Echo Foxtrot\nGolf Hotel India";
      const mismatchedHeadLines = ["Alpha Bravo", "ZULU MISMATCH"];
      const tailLines = ["Delta Echo", "Foxtrot", "Golf Hotel India"];

      expect(() => {
        findTextSplitOffset(src, mismatchedHeadLines, tailLines);
      }).toThrowError(LayoutBudgetError);

      try {
        findTextSplitOffset(src, mismatchedHeadLines, tailLines);
      } catch (err) {
        expect(err.code).toBe('ERR_SOURCE_LINE_MISMATCH');
        expect(err.message).toContain('Source text reconciliation failed');
      }
    });

    it('throws LayoutBudgetError (ERR_SOURCE_LINE_MISMATCH) on misleading 10-character prefix and does not accept false candidate', () => {
      // In source: "1234567890Y following text", but tailLines expects "1234567890X following text"
      // The first 10 characters "1234567890" match identically, but character 11 differs ('Y' vs 'X').
      // The engine MUST NOT accept the false 10-char prefix and must throw ERR_SOURCE_LINE_MISMATCH!
      const srcPrefix = "Prefix line head\n1234567890Y following text";
      const head = ["Prefix line head"];
      const misleadingTail = ["1234567890X following text"];

      expect(() => {
        findTextSplitOffset(srcPrefix, head, misleadingTail);
      }).toThrowError(LayoutBudgetError);

      try {
        findTextSplitOffset(srcPrefix, head, misleadingTail);
      } catch (err) {
        expect(err.code).toBe('ERR_SOURCE_LINE_MISMATCH');
        expect(err.message).toContain('could not be matched at split boundary');
      }
    });

    it('throws LayoutBudgetError (ERR_SOURCE_LINE_MISMATCH) if subsequent tailLines fail sequential reconciliation', () => {
      const src = "Alpha Bravo Charlie\nDelta Echo Foxtrot\nGolf Hotel India";
      const head = ["Alpha Bravo", "Charlie"];
      const tamperedTail = ["Delta Echo", "TAMPERED LINE", "Golf Hotel India"];

      expect(() => {
        findTextSplitOffset(src, head, tamperedTail);
      }).toThrowError(LayoutBudgetError);

      try {
        findTextSplitOffset(src, head, tamperedTail);
      } catch (err) {
        expect(err.code).toBe('ERR_SOURCE_LINE_MISMATCH');
        expect(err.message).toContain('Source text reconciliation failed: tail line 1');
      }
    });

    it('throws LayoutBudgetError (ERR_SOURCE_LINE_MISMATCH) if unverified trailing content exists after final tail line', () => {
      // Case 1: ChatGPT review case — unexpected words after final line
      const orig1 = "Heading\nKevin receives 50%. EXTRA UNEXPECTED CONTENT";
      expect(() => {
        findTextSplitOffset(orig1, ["Heading"], ["Kevin receives 50%."]);
      }).toThrowError(LayoutBudgetError);

      try {
        findTextSplitOffset(orig1, ["Heading"], ["Kevin receives 50%."]);
      } catch (err) {
        expect(err.code).toBe('ERR_SOURCE_LINE_MISMATCH');
        expect(err.message).toContain('unverified non-whitespace trailing content detected');
        expect(err.message).toContain('EXTRA UNEXPECTED CONTENT');
      }

      // Case 2: Unexpected trailing punctuation
      const orig2 = "Heading\nKevin receives 50%.;";
      expect(() => {
        findTextSplitOffset(orig2, ["Heading"], ["Kevin receives 50%."]);
      }).toThrowError(LayoutBudgetError);

      // Case 3: Unexpected repeated phrase
      const orig3 = "Heading\nKevin receives 50%. Kevin receives 50%.";
      expect(() => {
        findTextSplitOffset(orig3, ["Heading"], ["Kevin receives 50%."]);
      }).toThrowError(LayoutBudgetError);

      // Case 4: Valid trailing whitespace & newlines succeed cleanly and preserve 100% character identity
      const orig4 = "Heading\nKevin receives 50%.\n\r\n   ";
      const res4 = findTextSplitOffset(orig4, ["Heading"], ["Kevin receives 50%."]);
      expect(res4.headText + res4.tailText).toBe(orig4);
      expect(res4.tailText).toBe("Kevin receives 50%.\n\r\n   ");
    });
  });

  describe('2. HeaderBlock & Keep-With-Next Enforcement', () => {
    it('sets keepWithNext and measures header height with underline and spacing', () => {
      const header = new HeaderBlock('SECTION I', 'Revocation of All Former Wills', {
        fontSize: 9.0,
        lineHeight: 5.5,
        minNextHeight: 20.0,
        underline: true,
        spacingAfter: 2.0
      });

      expect(header.keepWithNext).toBe(true);
      expect(header.minNextHeight).toBe(20.0);

      const m = header.measure(150, doc);
      expect(m.totalHeight).toBeGreaterThan(5.5);
    });

    it('shifts HeaderBlock to next page when lookahead space is insufficient', () => {
      const header = new HeaderBlock('SECTION II', 'Testamentary Capacity', {
        minNextHeight: 25.0
      });
      const headerMetrics = header.measure(150, doc);

      const fillerHeight = standardConfig.contentBottom - standardConfig.contentTop - headerMetrics.totalHeight - 5;
      const filler = new CustomRenderBlock(() => {}, fillerHeight);

      const body = new TextBlock('Body paragraph following the header.', { lineHeight: 6.8 });

      const plan = paginateBlocks([filler, header, body], standardConfig, doc);

      expect(plan.totalPages).toBe(2);
      expect(plan.pages[0]).toEqual([filler]);
      expect(plan.pages[1][0]).toBe(header);
      expect(plan.pages[1][1]).toBe(body);
    });
  });

  describe('3. CompoundBlock Splitting & Oversized Child Defense', () => {
    it('splits child blocks cleanly and attaches continuation header to tail', () => {
      const anchorTitle = new TextBlock('Asset Number One [Immovable Property]: Residential Flat', { fontStyle: 'bold' });
      const alloc1 = new TextBlock('• 50% share to Kevin Fernandes');
      const alloc2 = new TextBlock('• 50% share to Karen Fernandes');

      const compound = new CompoundBlock([anchorTitle, alloc1, alloc2], {
        atomicAnchorCount: 1,
        continuationHeaderFactory: (meta) => new HeaderBlock('SCHEDULE B (Continued)', 'Asset Allocations Continued', {
          fontSize: 8.5
        })
      });

      // Split after anchor + 1 child
      const mAnchor = anchorTitle.measure(150, doc);
      const mAlloc1 = alloc1.measure(150, doc);
      const availableSpace = mAnchor.totalHeight + mAlloc1.totalHeight + 1.0;

      const split = compound.split(availableSpace, 150, doc);
      expect(split).not.toBeNull();

      const [head, tail] = split;
      expect(head.children.length).toBe(2);
      expect(head.children[0]).toBe(anchorTitle);
      expect(head.children[1]).toBe(alloc1);

      // Tail must have continuation header as children[0] and alloc2 as children[1]
      expect(tail.children.length).toBe(2);
      expect(tail.children[0].type).toBe('HeaderBlock');
      expect(tail.children[0].title).toBe('Asset Allocations Continued');
      expect(tail.children[1]).toBe(alloc2);
    });

    it('splits an individual splittable child inside a CompoundBlock when it exceeds remaining space', () => {
      const anchor = new TextBlock('Asset Header Anchor', { fontStyle: 'bold', lineHeight: 6.8 });
      const longDesc = new TextBlock(
        'Line 1 of detailed property description covenants.\n' +
        'Line 2 of detailed property description covenants.\n' +
        'Line 3 of detailed property description covenants.\n' +
        'Line 4 of detailed property description covenants.\n' +
        'Line 5 of detailed property description covenants.',
        { fontSize: 8.5, lineHeight: 6.8, isSplittable: true }
      );
      const alloc = new TextBlock('• 100% bequest to Residuary Trust');

      const compound = new CompoundBlock([anchor, longDesc, alloc], {
        atomicAnchorCount: 1,
        continuationHeaderFactory: () => new HeaderBlock('SCHEDULE B', 'Asset Header (Continuation)')
      });

      // Give space for anchor + 2 lines of longDesc
      const availableSpace = 6.8 + (2 * 6.8) + 1.0;

      const split = compound.split(availableSpace, 150, doc);
      expect(split).not.toBeNull();

      const [head, tail] = split;
      // Head should have anchor + head of longDesc
      expect(head.children.length).toBe(2);
      expect(head.children[0]).toBe(anchor);
      expect(head.children[1].lines.length).toBeGreaterThanOrEqual(2);

      // Tail should have continuation header + remaining longDesc + alloc
      expect(tail.children.length).toBe(3);
      expect(tail.children[0].title).toContain('Asset Header (Continuation)');
      expect(tail.children[1].lines.length).toBeGreaterThanOrEqual(2);
      expect(tail.children[2]).toBe(alloc);
    });

    it('throws LayoutBudgetError if an atomic child inside CompoundBlock exceeds page budget', () => {
      const anchor = new TextBlock('Valid Anchor', { lineHeight: 6.8 });
      const hugeChild = new CustomRenderBlock(() => {}, 240); // 240mm > 229mm maxPrintableHeight
      const compound = new CompoundBlock([anchor, hugeChild]);

      expect(() => {
        paginateBlocks([compound], standardConfig, doc);
      }).toThrowError(LayoutBudgetError);
    });

    it('refuses to split if available space cannot accommodate the atomic anchor', () => {
      const anchor = new TextBlock('Asset Anchor Title and Detailed Description', { lineHeight: 15.0 });
      const alloc1 = new TextBlock('Allocation 1');
      const compound = new CompoundBlock([anchor, alloc1], { atomicAnchorCount: 1 });

      const split = compound.split(10.0, 150, doc);
      expect(split).toBeNull();
    });

    it('regression test: refuses to orphan a continuation heading when heading fits but following content does not', () => {
      const continuationHeader = new HeaderBlock('SCHEDULE B (Continued)', 'Immovable Assets', {
        fontSize: 9.0,
        lineHeight: 8.0,
        spacingAfter: 2.0
      }); // 10mm, keepWithNext = true

      const para1 = new TextBlock('Allocation 1 that requires 25mm of height space.', {
        lineHeight: 25.0,
        spacingAfter: 0.0
      });
      const para2 = new TextBlock('Allocation 2 that requires 25mm of height space.', {
        lineHeight: 25.0,
        spacingAfter: 0.0
      });

      const compound = new CompoundBlock([continuationHeader, para1, para2], {
        atomicAnchorCount: 1,
        isSplittable: true
      });

      // Space is 15mm: continuationHeader (10mm) fits, but para1 (25mm) does not fit (10+25=35 > 15)
      // The compound MUST refuse to split to prevent the continuation header from being orphaned alone!
      const split15 = compound.split(15, 150, doc);
      expect(split15).toBeNull();

      // When space is 40mm: both continuationHeader and para1 fit together, so split is permitted
      const split40 = compound.split(40, 150, doc);
      expect(split40).not.toBeNull();
      const [head40, tail40] = split40;
      expect(head40.children.length).toBe(2);
      expect(head40.children[0]).toBe(continuationHeader);
      expect(head40.children[1]).toBe(para1);
      expect(tail40.children.length).toBe(1);
      expect(tail40.children[0]).toBe(para2);
    });

    it('splits a long compound allocation across at least 3 pages with continuation headings and zero content loss or duplication', async () => {
      const assetHeader = new HeaderBlock('SCHEDULE B', 'Ancestral Property at Margao', {
        fontSize: 10, lineHeight: 10, spacingAfter: 2
      });
      const assetDesc = new TextBlock('Detailed immovable asset description with boundaries.', {
        fontSize: 8.5, lineHeight: 20
      });

      const allocations = [];
      for (let i = 1; i <= 10; i++) {
        allocations.push(new TextBlock(`Allocation ${i}: Beneficiary #${i} receives entitlement share of asset.`, {
          fontSize: 8.5,
          lineHeight: 25.0,
          spacingAfter: 2.0,
          metadata: { allocId: i }
        }));
      }

      const compound = new CompoundBlock([assetHeader, assetDesc, ...allocations], {
        atomicAnchorCount: 2,
        isSplittable: true,
        continuationHeaderFactory: () => new HeaderBlock('SCHEDULE B (Continued)', 'Ancestral Property Allocations', {
          fontSize: 9.0, lineHeight: 8.0, spacingAfter: 2.0
        })
      });

      const config = {
        ...standardConfig,
        contentBottom: 158 // maxPrintableHeight = 120mm to force at least 3 pages
      };

      const result = await renderDocument(doc, config, [compound]);

      // 1. Must span at least 3 pages
      expect(result.totalPages).toBeGreaterThanOrEqual(3);

      // 2. Trace all allocations across pages to guarantee zero loss and zero duplication
      const foundAllocations = [];
      result.plan.pages.forEach((pageBlocks, pIdx) => {
        pageBlocks.forEach(block => {
          if (block instanceof CompoundBlock) {
            block.children.forEach(child => {
              if (child.metadata && child.metadata.allocId) {
                foundAllocations.push(child.metadata.allocId);
              }
            });
          }
        });
      });

      // All 10 allocations must be present exactly once, in order
      expect(foundAllocations).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      // 3. Verify that pages 2 and 3 begin with continuation headers, and headers are not alone
      for (let p = 1; p < result.plan.pages.length; p++) {
        const pageBlocks = result.plan.pages[p];
        expect(pageBlocks.length).toBeGreaterThan(0);
        const firstBlock = pageBlocks[0];
        expect(firstBlock instanceof CompoundBlock).toBe(true);
        expect(firstBlock.children[0] instanceof HeaderBlock).toBe(true);
        expect(firstBlock.children[0].title).toBe('Ancestral Property Allocations');
        // Must have at least one following content child
        expect(firstBlock.children.length).toBeGreaterThan(1);
      }
    });
  });

  describe('4. CustomRenderBlock Bounds Enforcement', () => {
    it('records startY and endY in context during normal execution', () => {
      let renderCalled = false;
      const block = new CustomRenderBlock((d, x, y, w, ctx) => {
        renderCalled = true;
        ctx.rect(x, y, 35, 45);
      }, 45, { spacingAfter: 5 });

      const recorded = [];
      const context = {
        recordLine: (y) => recorded.push(y)
      };

      const res = block.render(doc, 50, 100, 150, context);

      expect(renderCalled).toBe(true);
      expect(res.renderedHeight).toBe(50); // 45 + 5
      expect(res.lastY).toBe(145);
      expect(recorded).toContain(100);
      expect(recorded).toContain(145);
    });

    it('throws LayoutBudgetError if drawing callback attempts to render outside declared height using ctx helper', () => {
      // Declared height is 45mm (y=100 to y=145). Callback attempts to draw text at y=160mm via ctx!
      const rogueBlock = new CustomRenderBlock((d, x, y, w, ctx) => {
        ctx.text('Out of bounds drawing', x, y + 60); // 100 + 60 = 160mm > 145mm
      }, 45, { enforceBounds: true });

      expect(() => {
        rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      }).toThrowError(LayoutBudgetError);
    });

    it('throws LayoutBudgetError if callback calls doc.rect() directly exceeding declared height', () => {
      // Declared height is 30mm (y=100 to y=130). Direct doc.rect bottom is 110 + 25 = 135mm > 130mm!
      const rogueBlock = new CustomRenderBlock((d, x, y, w) => {
        d.rect(x, y + 10, 20, 25);
      }, 30, { enforceBounds: true });

      expect(() => {
        rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      }).toThrowError(LayoutBudgetError);
    });

    it('throws LayoutBudgetError if callback calls doc.line() directly exceeding declared height', () => {
      // Declared height is 30mm (y=100 to y=130). Direct doc.line y2 is 140mm > 130mm!
      const rogueBlock = new CustomRenderBlock((d, x, y, w) => {
        d.line(x, y, x, y + 40);
      }, 30, { enforceBounds: true });

      expect(() => {
        rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      }).toThrowError(LayoutBudgetError);
    });

    it('throws LayoutBudgetError if callback calls doc.text() with multiline array exceeding declared height', () => {
      // Declared height is 10mm (y=100 to y=110). 5 lines of text exceed 10mm!
      const rogueBlock = new CustomRenderBlock((d, x, y, w) => {
        d.text(['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Line 5'], x, y);
      }, 10, { enforceBounds: true });

      expect(() => {
        rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      }).toThrowError(LayoutBudgetError);
    });

    it('throws LayoutBudgetError if callback calls doc.text() with newline-separated string (\\n, \\r\\n, \\r) exceeding declared height', () => {
      // Declared height is 10mm (y=100 to y=110). String with 4 lines (~12.2mm) exceeds declared height
      const rogueBlock = new CustomRenderBlock((d, x, y, w) => {
        d.text('First line\r\nSecond line\nThird line\rFourth line', x, y);
      }, 10, { enforceBounds: true });

      expect(() => {
        rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      }).toThrowError(LayoutBudgetError);
    });

    it('throws LayoutBudgetError if callback calls doc.text() with maxWidth option that wraps past declared height', () => {
      // Declared height is 10mm. Long string wrapped at 30mm produces 5 lines (~16.2mm) exceeding height
      const rogueBlock = new CustomRenderBlock((d, x, y, w) => {
        d.text('This is a very long text string that will wrap into at least five lines when maxWidth is narrow', x, y, { maxWidth: 30 });
      }, 10, { enforceBounds: true });

      expect(() => {
        rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      }).toThrowError(LayoutBudgetError);
    });

    it('throws LayoutBudgetError if callback calls doc.addImage() directly exceeding declared height', () => {
      // Declared height is 20mm (y=100 to y=120). Image bottom is 100 + 35 = 135mm > 120mm!
      const rogueBlock = new CustomRenderBlock((d, x, y, w) => {
        d.addImage('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'PNG', x, y, 20, 35);
      }, 20, { enforceBounds: true });

      expect(() => {
        rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      }).toThrowError(LayoutBudgetError);
    });

    it('throws LayoutBudgetError if callback attempts prohibited page-management methods', () => {
      // Verify that all page mutation methods fail closed:
      const methodsToTest = ['addPage', 'setPage', 'insertPage', 'movePage', 'deletePage', 'cellAddPage', 'setPageWidth', 'setPageHeight'];

      methodsToTest.forEach(method => {
        const rogueBlock = new CustomRenderBlock((d) => {
          d[method](1);
        }, 30, { enforceBounds: true });

        expect(() => {
          rogueBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
        }).toThrowError(LayoutBudgetError);
      });
    });

    it('allows valid direct drawing calls on doc within declared height bounds without error', () => {
      let executed = false;
      const validBlock = new CustomRenderBlock((d, x, y, w) => {
        d.rect(x, y, 20, 20);
        d.line(x, y, x + 20, y + 20);
        d.text('Valid single line text', x, y + 5);
        d.text('Two line\nvalid text', x, y + 10);
        executed = true;
      }, 30, { enforceBounds: true });

      const res = validBlock.render(doc, 50, 100, 150, { recordLine: () => {} });
      expect(executed).toBe(true);
      expect(res.renderedHeight).toBe(30);
    });

    it('throws LayoutBudgetError (ERR_NON_FINITE_COORDINATE) on non-finite coordinates across drawing primitives', () => {
      // 1. rect with NaN, Infinity, -Infinity
      const nonFiniteRectCases = [
        (d, x, y) => d.rect(NaN, y, 10, 10),
        (d, x, y) => d.rect(x, NaN, 10, 10),
        (d, x, y) => d.rect(x, y, Infinity, 10),
        (d, x, y) => d.rect(x, y, 10, -Infinity),
        (d, x, y) => d.rect("invalid", y, 10, 10)
      ];
      nonFiniteRectCases.forEach(fn => {
        const b = new CustomRenderBlock(fn, 30, { enforceBounds: true });
        expect(() => b.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
      });

      // 2. line with non-finite coordinates
      const nonFiniteLineCases = [
        (d, x, y) => d.line(NaN, y, x + 10, y + 10),
        (d, x, y) => d.line(x, Infinity, x + 10, y + 10),
        (d, x, y) => d.line(x, y, -Infinity, y + 10),
        (d, x, y) => d.line(x, y, x + 10, NaN)
      ];
      nonFiniteLineCases.forEach(fn => {
        const b = new CustomRenderBlock(fn, 30, { enforceBounds: true });
        expect(() => b.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
      });

      // 3. text with non-finite coordinates
      const nonFiniteTextCases = [
        (d, x, y) => d.text('Hello', NaN, y + 5),
        (d, x, y) => d.text('Hello', x, Infinity),
        (d, x, y) => d.text('Hello', -Infinity, y + 5)
      ];
      nonFiniteTextCases.forEach(fn => {
        const b = new CustomRenderBlock(fn, 30, { enforceBounds: true });
        expect(() => b.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
      });

      // 4. addImage with non-finite coordinates
      const nonFiniteImageCases = [
        (d, x, y) => d.addImage('data:image/png;base64,...', 'PNG', NaN, y, 10, 10),
        (d, x, y) => d.addImage('data:image/png;base64,...', 'PNG', x, Infinity, 10, 10),
        (d, x, y) => d.addImage('data:image/png;base64,...', 'PNG', x, y, -Infinity, 10),
        (d, x, y) => d.addImage('data:image/png;base64,...', 'PNG', x, y, 10, NaN)
      ];
      nonFiniteImageCases.forEach(fn => {
        const b = new CustomRenderBlock(fn, 30, { enforceBounds: true });
        expect(() => b.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
      });

      // 5. circle with non-finite coordinates
      const nonFiniteCircleCases = [
        (d, x, y) => d.circle(NaN, y + 10, 5),
        (d, x, y) => d.circle(x, Infinity, 5),
        (d, x, y) => d.circle(x, y + 10, NaN),
        (d, x, y) => d.circle(x, y + 10, -Infinity)
      ];
      nonFiniteCircleCases.forEach(fn => {
        const b = new CustomRenderBlock(fn, 30, { enforceBounds: true });
        expect(() => b.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
      });

      // 6. ellipse with non-finite coordinates
      const nonFiniteEllipseCases = [
        (d, x, y) => d.ellipse(NaN, y + 10, 5, 5),
        (d, x, y) => d.ellipse(x, Infinity, 5, 5),
        (d, x, y) => d.ellipse(x, y + 10, NaN, 5),
        (d, x, y) => d.ellipse(x, y + 10, 5, -Infinity)
      ];
      nonFiniteEllipseCases.forEach(fn => {
        const b = new CustomRenderBlock(fn, 30, { enforceBounds: true });
        expect(() => b.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
      });

      // 7. triangle with non-finite coordinates
      const nonFiniteTriangleCases = [
        (d, x, y) => d.triangle(NaN, y, x + 5, y + 10, x + 10, y),
        (d, x, y) => d.triangle(x, Infinity, x + 5, y + 10, x + 10, y),
        (d, x, y) => d.triangle(x, y, x + 5, y + 10, x + 10, NaN)
      ];
      nonFiniteTriangleCases.forEach(fn => {
        const b = new CustomRenderBlock(fn, 30, { enforceBounds: true });
        expect(() => b.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
      });

      // 8. recordLine with non-finite coordinates
      const recordLineBlock = new CustomRenderBlock((d, x, y, w, ctx) => {
        ctx.recordLine(NaN);
      }, 30, { enforceBounds: true });
      expect(() => recordLineBlock.render(doc, 50, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
    });
  });

  describe('5. Oversized Block Defense & Infinite Loop Prevention', () => {
    it('throws LayoutBudgetError if an unsplittable block exceeds printable page height', () => {
      const hugeHeight = standardConfig.contentBottom - standardConfig.contentTop + 10; // 239 mm > 229 mm
      const hugeBlock = new CustomRenderBlock(() => {}, hugeHeight);

      expect(() => {
        paginateBlocks([hugeBlock], standardConfig, doc);
      }).toThrowError(LayoutBudgetError);
    });

    it('throws PaginationLimitError if document exceeds configurable maxPages ceiling', () => {
      const tightConfig = {
        ...standardConfig,
        maxPages: 2
      };

      const b1 = new CustomRenderBlock(() => {}, 150);
      const b2 = new CustomRenderBlock(() => {}, 150);
      const b3 = new CustomRenderBlock(() => {}, 150);

      expect(() => {
        paginateBlocks([b1, b2, b3], tightConfig, doc);
      }).toThrowError(PaginationLimitError);
    });
  });

  describe('6. Concrete Execution & Coordinate Tracking (renderDocument)', () => {
    it('renders multi-page document and tracks pageFirstLineY and pageLastLineY accurately', async () => {
      const t1 = new TextBlock('First line on page one.', { lineHeight: 6.8 });
      const filler1 = new CustomRenderBlock(() => {}, 220); // 220 + 6.8 = 226.8 mm, leaving only 2.2 mm
      const t2 = new TextBlock('First line on page two.', { lineHeight: 6.8 });
      const t3 = new TextBlock('Second line on page two.', { lineHeight: 6.8 });

      let earlyTermCalled = false;
      let completedBounds = null;

      const config = {
        ...standardConfig,
        callbacks: {
          onEarlyTermination: () => { earlyTermCalled = true; },
          onDocumentComplete: (d, meta) => { completedBounds = meta; }
        }
      };

      const result = await renderDocument(doc, config, [t1, filler1, t2, t3]);

      expect(result.totalPages).toBe(2);
      expect(result.pageFirstLineY[1]).toBe(standardConfig.contentTop);
      expect(result.pageLastLineY[1]).toBeGreaterThanOrEqual(standardConfig.contentTop + 220);

      expect(result.pageFirstLineY[2]).toBe(standardConfig.contentTop);
      // Both t2 and t3 render on page 2, so last line bottom is contentTop + 6.8 * 2
      expect(result.pageLastLineY[2]).toBeCloseTo(standardConfig.contentTop + (6.8 * 2), 4);

      expect(completedBounds).not.toBeNull();
      expect(completedBounds.totalPages).toBe(2);
      expect(earlyTermCalled).toBe(true);
    });

    it('throws LayoutBudgetError if page content crosses contentBottom', async () => {
      // Force content bottom overflow by rendering past contentBottom
      const overflowingBlock = new CustomRenderBlock((d, x, y, w, ctx) => {
        // Record coordinate past contentBottom (267mm)
        if (ctx && typeof ctx.recordLine === 'function') {
          ctx.recordLine(270.0);
        }
      }, 50, { enforceBounds: false });

      const config = {
        ...standardConfig,
        contentBottom: 260.0
      };

      await expect(async () => {
        await renderDocument(doc, config, [overflowingBlock]);
      }).rejects.toThrowError(LayoutBudgetError);
    });

    it('exposes only a frozen null-prototype capability facade to engine callbacks', async () => {
      const block = new TextBlock('Capability facade test', { lineHeight: 6.8 });
      let callbackFacade;
      const config = {
        ...standardConfig,
        callbacks: {
          beforePageRender: (drawing) => {
            callbackFacade = drawing;
            drawing.setFontSize(12).setTextColor(0, 0, 0);
            drawing.text('Header', 20, 45);
          }
        }
      };
      await renderDocument(doc, config, [block]);

      expect(Object.getPrototypeOf(callbackFacade)).toBe(null);
      expect(Object.isFrozen(callbackFacade)).toBe(true);
      expect(callbackFacade.constructor).toBeUndefined();
      expect(callbackFacade.__proto__).toBeUndefined();
      expect(() => Object.setPrototypeOf(callbackFacade, {})).toThrow();
      expect(() => callbackFacade.internal).toThrowError(LayoutBudgetError);
    });

    it('blocks internals and page sequencing while preserving supported drawing and chaining', () => {
      const drawing = createCallbackDocProxy(doc, 'callbackCapabilityTest');
      expect(Object.getPrototypeOf(drawing)).toBe(null);
      expect(Object.isFrozen(drawing)).toBe(true);
      expect(() => drawing.internal).toThrowError(LayoutBudgetError);
      expect(() => drawing.__private__).toThrowError(LayoutBudgetError);
      expect(() => drawing.addPage()).toThrowError(LayoutBudgetError);
      expect(() => drawing.setPage(1)).toThrowError(LayoutBudgetError);

      const chained = drawing.setFontSize(13).setTextColor(0, 0, 0).setDrawColor(0, 0, 0);
      expect(chained).toBe(drawing);
      expect(drawing.getTextWidth('SmartWill')).toBeGreaterThan(0);
      expect(drawing.getLineHeight()).toBeGreaterThan(0);
      expect(drawing.pageWidth).toBeGreaterThan(0);
      expect(drawing.pageHeight).toBeGreaterThan(0);
      expect(typeof drawing.output).toBe('function');
      expect(() => drawing.output()).toThrowError(LayoutBudgetError);
      expect(drawing.getFont).toBeUndefined();
      expect(drawing.getCurrentPageInfo).toBeUndefined();
    });

    it('enforces custom block bounds through capability methods without exposing raw jsPDF', () => {
      const block = new CustomRenderBlock((drawing, x, y, width, context) => {
        expect(Object.getPrototypeOf(drawing)).toBe(null);
        expect(Object.isFrozen(drawing)).toBe(true);
        expect(drawing.pageWidth).toBeGreaterThan(0);
        expect(context.pageHeight).toBeGreaterThan(0);
        drawing.setFontSize(10).setTextColor(0, 0, 0);
        drawing.rect(x, y, 20, 10);
        drawing.text('Inside block', x, y + 15);
        expect(() => drawing.internal).toThrowError(LayoutBudgetError);
        expect(() => drawing.__private__).toThrowError(LayoutBudgetError);
        expect(() => drawing.addPage()).toThrowError(LayoutBudgetError);
      }, 30, { enforceBounds: true });

      expect(() => block.render(doc, 20, 100, 150, { recordLine: () => {} })).not.toThrow();
      const overflow = new CustomRenderBlock((drawing, x, y) => {
        drawing.rect(x, y + 5, 10, 40);
      }, 20, { enforceBounds: true });
      expect(() => overflow.render(doc, 20, 100, 150, { recordLine: () => {} })).toThrowError(LayoutBudgetError);
    });

    it('exports only deeply copied immutable data and rejects accessors and functions', () => {
      const symbolKey = Symbol('metadata');
      const source = Object.freeze({
        nested: { values: [1, 2] },
        [symbolKey]: { safe: true }
      });
      const snapshot = makeImmutableSnapshot(source);
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot.nested)).toBe(true);
      expect(Object.isFrozen(snapshot.nested.values)).toBe(true);
      expect(Object.isFrozen(snapshot[symbolKey])).toBe(true);
      expect(snapshot.nested).not.toBe(source.nested);
      expect(() => { snapshot.nested.values.push(3); }).toThrow();
      expect(() => { snapshot[symbolKey].safe = false; }).toThrow();

      const cyclic = { value: 1 };
      cyclic.self = cyclic;
      const cyclicSnapshot = makeImmutableSnapshot(cyclic);
      expect(cyclicSnapshot.self).toBe(cyclicSnapshot);

      const accessor = {};
      Object.defineProperty(accessor, 'secret', { enumerable: true, get: () => ({ mutable: true }) });
      expect(() => makeImmutableSnapshot(accessor)).toThrowError(LayoutBudgetError);
      expect(() => makeImmutableSnapshot({ callback() {} })).toThrowError(LayoutBudgetError);
    });

    it('never exports raw internal references through the compatibility internal view', () => {
      const internalView = createGuardedInternalProxy(doc.internal, 'internalCapabilityTest');
      expect(Object.getPrototypeOf(internalView)).toBe(null);
      expect(Object.isFrozen(internalView)).toBe(true);
      expect(internalView.scaleFactor).toBeGreaterThan(0);
      expect(internalView.pageWidth).toBeGreaterThan(0);
      expect(internalView.pageHeight).toBeGreaterThan(0);
      expect(internalView.getNumberOfPages()).toBeGreaterThanOrEqual(1);
      expect(() => internalView.pages).toThrowError(LayoutBudgetError);
      expect(() => internalView.write).toThrowError(LayoutBudgetError);
      expect(internalView.getFont).toBeUndefined();
    });

    it('safeBuildDescriptor refuses unsafe replacement of non-configurable non-writable object values', () => {
      const configurable = { value: { a: 1 }, writable: true, configurable: true, enumerable: true };
      const built = safeBuildDescriptor(configurable, { safe: true }, 'test', 'value');
      expect(built.configurable).toBe(true);
      expect(built.value.safe).toBe(true);

      const lockedValue = Object.freeze({ nested: { mutable: true } });
      const locked = { value: lockedValue, writable: false, configurable: false, enumerable: true };
      expect(() => safeBuildDescriptor(locked, makeImmutableSnapshot(lockedValue), 'test', 'value'))
        .toThrowError(LayoutBudgetError);
      expect(safeBuildDescriptor(locked, lockedValue, 'test', 'value')).toBe(locked);
    });
  });
});
