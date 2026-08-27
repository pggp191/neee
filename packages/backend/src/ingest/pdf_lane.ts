export type PdfEmbeddedImage = {
  buffer: Buffer;
  pixels: number;
};

export type PdfTextItem = {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type PdfPageInspect = {
  charCount: number;
  text: string;
  largestImage: PdfEmbeddedImage | null;
  textItems: PdfTextItem[];
  tableRows: string[][];
};

export type PdfInspect = {
  pageCount: number;
  pages: PdfPageInspect[];
};

export type PdfLaneDecision =
  | { kind: 'too_many_pages'; pageCount: number }
  | { kind: 'pdf_text'; text: string; tableRows: string[][] }
  | { kind: 'pdf_scan'; image: Buffer }
  | { kind: 'hitl'; reason: string };

export function decidePdfLane(
  inspect: PdfInspect,
  opts: { minChars: number; maxPages: number },
): PdfLaneDecision {
  if (inspect.pageCount > opts.maxPages) {
    return { kind: 'too_many_pages', pageCount: inspect.pageCount };
  }
  if (inspect.pageCount < 1 || inspect.pages.length === 0) {
    return { kind: 'hitl', reason: 'empty PDF' };
  }

  const allDigital = inspect.pages.every((page) => page.charCount >= opts.minChars);
  if (allDigital) {
    return {
      kind: 'pdf_text',
      text: inspect.pages.map((page) => page.text).join('\n'),
      tableRows: inspect.pages.flatMap((page) => page.tableRows),
    };
  }

  const scanPages = inspect.pages.filter((page) => page.charCount < opts.minChars);
  const candidates = (scanPages.length > 0 ? scanPages : inspect.pages)
    .map((page) => page.largestImage)
    .filter((img): img is PdfEmbeddedImage => img !== null);

  if (candidates.length === 0) {
    return {
      kind: 'hitl',
      reason: 'scan PDF has no embedded image; will not rasterise via canvas',
    };
  }

  const largest = candidates.reduce((best, img) =>
    img.pixels > best.pixels || (img.pixels === best.pixels && img.buffer.length > best.buffer.length)
      ? img
      : best,
  );
  return { kind: 'pdf_scan', image: largest.buffer };
}
