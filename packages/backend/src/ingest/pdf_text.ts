import sharp from 'sharp';
import {
  ExtractedInvoiceSchema,
  type ExtractedInvoice,
} from '@gwen/shared';
import {
  CpuExtractError,
  attachGstins,
  detectDocumentType,
  extractInvoiceDate,
  extractInvoiceNumber,
  extractVendorName,
  field,
  findHeaderRow,
  labeledAmount,
  lineItemsFromGrid,
  pickObservedTotal,
} from './cpu_fields.js';
import {
  decidePdfLane,
  type PdfInspect,
  type PdfPageInspect,
  type PdfTextItem,
} from './pdf_lane.js';

export { decidePdfLane };

type PdfJsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type PdfJsPage = import('pdfjs-dist/legacy/build/pdf.mjs').PdfJsPage;

async function loadPdfjs(): Promise<PdfJsModule> {
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

/**
 * Open the PDF, refuse to walk pages past PDF_MAX_PAGES, then count non-whitespace
 * characters per page. Embedded bitmaps are pulled as buffers — no canvas raster.
 */
export async function inspectPdf(
  bytes: Buffer,
  maxPages: number,
  minChars = 50,
): Promise<PdfInspect> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: 0,
    disableWorker: true,
  } as Parameters<typeof pdfjs.getDocument>[0]).promise;

  try {
    const pageCount = doc.numPages;
    if (pageCount > maxPages) {
      return { pageCount, pages: [] };
    }

    const pages: PdfPageInspect[] = [];
    for (let i = 1; i <= pageCount; i += 1) {
      const page = await doc.getPage(i);
      const { textItems } = await pageTextLayer(page);
      const tableRows = groupItemsIntoTableRows(textItems);
      const text =
        tableRows.map((row) => row.join(' ')).join('\n') ||
        textItems
          .map((item) => item.str)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      const charCount = text.replace(/\s+/g, '').length;
      // Born-digital: skip the operator-list walk. A stamp-thin text layer still
      // pulls the largest embedded image for the scan lane.
      const largestImage =
        charCount >= minChars ? null : await largestEmbeddedImage(page, pdfjs.OPS);
      pages.push({ charCount, text, largestImage, textItems, tableRows });
    }
    return { pageCount, pages };
  } finally {
    await doc.destroy();
  }
}

export type PdfTextOnlyPage = {
  pageNumber: number;
  charCount: number;
  text: string;
};

/**
 * W17 text-only walk. Never pulls embedded images. A scanned book fails later
 * on the per-page char floor — it is not sent through Stark.
 */
export async function extractPdfTextPages(
  bytes: Buffer,
  opts: { maxPages: number; pageFrom: number; pageTo: number },
): Promise<
  | { kind: 'too_many_pages'; pageCount: number }
  | { kind: 'ok'; pageCount: number; pages: PdfTextOnlyPage[] }
> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: 0,
    disableWorker: true,
  } as Parameters<typeof pdfjs.getDocument>[0]).promise;

  try {
    const pageCount = doc.numPages;
    if (pageCount > opts.maxPages) {
      return { kind: 'too_many_pages', pageCount };
    }
    const from = Math.max(1, opts.pageFrom);
    const to = Math.min(pageCount, opts.pageTo);
    const pages: PdfTextOnlyPage[] = [];
    for (let i = from; i <= to; i += 1) {
      const page = await doc.getPage(i);
      const { text } = await pageTextLayer(page);
      const charCount = text.replace(/\s+/g, '').length;
      pages.push({ pageNumber: i, charCount, text });
    }
    return { kind: 'ok', pageCount, pages };
  } finally {
    await doc.destroy();
  }
}

async function pageTextLayer(page: PdfJsPage): Promise<{ text: string; textItems: PdfTextItem[] }> {
  const content = await page.getTextContent();
  const textItems: PdfTextItem[] = [];
  for (const item of content.items) {
    const str = typeof item.str === 'string' ? item.str : '';
    if (!str) continue;
    const transform = item.transform ?? [];
    textItems.push({
      str,
      x: typeof transform[4] === 'number' ? transform[4] : 0,
      y: typeof transform[5] === 'number' ? transform[5] : 0,
      width: item.width ?? 0,
      height: item.height ?? 0,
    });
  }
  const text = textItems
    .map((item) => item.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, textItems };
}

/** Cluster pdf.js glyphs into left-to-right row groups using Y coordinates. */
function clusterItemsByRow(items: PdfTextItem[]): PdfTextItem[][] {
  const usable = items.filter((item) => item.str.trim().length > 0);
  if (usable.length === 0) return [];
  const sorted = [...usable].sort((a, b) => b.y - a.y || a.x - b.x);
  const clusters: PdfTextItem[][] = [];
  for (const item of sorted) {
    const current = clusters[clusters.length - 1];
    const tolerance = Math.max(3, item.height * 0.6);
    if (current && Math.abs(current[0].y - item.y) <= tolerance) {
      current.push(item);
    } else {
      clusters.push([item]);
    }
  }
  return clusters.map((cluster) => [...cluster].sort((a, b) => a.x - b.x));
}

function cellCenter(item: PdfTextItem): number {
  return item.x + item.width / 2;
}

function nearestSlot(x: number, slots: number[]): number {
  let best = 0;
  let bestDist = Math.abs(x - (slots[0] ?? 0));
  for (let i = 1; i < slots.length; i += 1) {
    const dist = Math.abs(x - slots[i]);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return best;
}

function stringifyCluster(cluster: PdfTextItem[]): string[] {
  return cluster.map((item) => item.str.trim()).filter((cell) => cell.length > 0);
}

function snapClusterToSlots(cluster: PdfTextItem[], header: PdfTextItem[]): string[] {
  const packed = header.map(() => '');
  for (const item of cluster) {
    const idx = bestHeaderSlot(item, header);
    const text = item.str.trim();
    packed[idx] = packed[idx] ? `${packed[idx]} ${text}` : text;
  }
  return packed;
}

function bestHeaderSlot(item: PdfTextItem, header: PdfTextItem[]): number {
  const left = item.x;
  const right = item.x + Math.max(item.width, 1);
  let best = 0;
  let bestOverlap = 0;
  header.forEach((col, idx) => {
    const overlap = Math.max(0, Math.min(right, col.x + Math.max(col.width, 1)) - Math.max(left, col.x));
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = idx;
    }
  });
  if (bestOverlap > 0) return best;
  return nearestSlot(
    cellCenter(item),
    header.map(cellCenter),
  );
}

/**
 * Tally prints GST % / Qty / Rate in a fixed X grid. Packing each Y-row as a
 * ragged string array shifts columns when a cell is missing (freight has no qty).
 * Snap to the invoice header's X centers so "5 %" stays under GST.
 */
export function groupItemsIntoTableRows(items: PdfTextItem[]): string[][] {
  const clusters = clusterItemsByRow(items);
  if (clusters.length === 0) return [];
  const headerIdx = clusters.findIndex((cluster) => findHeaderRow([stringifyCluster(cluster)]) !== null);
  if (headerIdx < 0) return clusters.map(stringifyCluster);

  const headerCells = clusters[headerIdx] ?? [];
  const prefix = clusters.slice(0, headerIdx).map(stringifyCluster);
  const body = clusters.slice(headerIdx).map((cluster) => snapClusterToSlots(cluster, headerCells));
  return [...prefix, ...body];
}

type PdfRaster = {
  width: number;
  height: number;
  kind?: number;
  data: Uint8Array | Uint8ClampedArray;
};

function isRaster(obj: unknown): obj is PdfRaster {
  if (!obj || typeof obj !== 'object') return false;
  const rec = obj as Record<string, unknown>;
  return typeof rec.width === 'number' && typeof rec.height === 'number' && rec.data != null;
}

async function waitForObj(page: PdfJsPage, name: string): Promise<unknown> {
  return new Promise((resolve) => {
    page.objs.get(name, resolve);
  });
}

async function rasterToJpeg(img: PdfRaster): Promise<Buffer | null> {
  const data = img.data instanceof Uint8Array ? img.data : Uint8Array.from(img.data);
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xd8) {
    return Buffer.from(data);
  }
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50) {
    return Buffer.from(data);
  }
  const channels = img.kind === 3 ? 4 : img.kind === 1 ? 1 : 3;
  const expected = img.width * img.height * channels;
  if (img.width < 1 || img.height < 1 || data.length < expected) return null;
  try {
    return await sharp(Buffer.from(data.subarray(0, expected)), {
      raw: { width: img.width, height: img.height, channels: channels as 1 | 3 | 4 },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    return null;
  }
}

async function largestEmbeddedImage(
  page: PdfJsPage,
  ops: PdfJsModule['OPS'],
): Promise<PdfPageInspect['largestImage']> {
  const list = await page.getOperatorList();
  const names = new Set<string>();
  const inline: PdfRaster[] = [];

  for (let i = 0; i < list.fnArray.length; i += 1) {
    const fn = list.fnArray[i];
    const args = list.argsArray[i] ?? [];
    if (
      fn === ops.paintImageXObject ||
      fn === ops.paintImageXObjectRepeat ||
      fn === ops.paintJpegXObject
    ) {
      const name = args[0];
      if (typeof name === 'string') names.add(name);
    }
    if (fn === ops.paintInlineImageXObject && isRaster(args[0])) {
      inline.push(args[0]);
    }
  }

  let best: PdfPageInspect['largestImage'] = null;
  const consider = async (raster: PdfRaster) => {
    const buffer = await rasterToJpeg(raster);
    if (!buffer) return;
    const pixels = raster.width * raster.height;
    if (!best || pixels > best.pixels) best = { buffer, pixels };
  };

  for (const raster of inline) {
    await consider(raster);
  }
  for (const name of names) {
    const obj = await waitForObj(page, name);
    if (isRaster(obj)) await consider(obj);
  }
  return best;
}

export function mapPlainTextToExtractedInvoice(
  text: string,
  opts: { alternateTotal?: boolean; tableRows?: string[][] } = {},
): ExtractedInvoice {
  const vendor = extractVendorName(text);
  const invoiceDate = extractInvoiceDate(text);
  const totalAmount = pickObservedTotal(text, opts.alternateTotal === true);
  if (!vendor) throw new CpuExtractError('CPU extract: vendor name not found');
  if (!invoiceDate) throw new CpuExtractError('CPU extract: invoice date not found');
  if (totalAmount === null) throw new CpuExtractError('CPU extract: observed total not found');

  const documentType = detectDocumentType(text);
  const invoiceNumber = extractInvoiceNumber(text);
  const gstins = attachGstins(text);
  const cgst = labeledAmount(text, [
    /cgst[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  ]);
  const sgst = labeledAmount(text, [
    /sgst[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  ]);
  const igst = labeledAmount(text, [
    /igst[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  ]);
  const subtotal = labeledAmount(text, [
    /(?:taxable\s*value|sub\s*total)[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  ]);
  const lineItems = lineItemsFromGrid(opts.tableRows ?? []);

  const extracted: ExtractedInvoice = {
    vendorName: field(vendor, 0.7),
    invoiceDate: field(invoiceDate, 0.75),
    totalAmount: field(totalAmount, 0.7),
    currency: field('INR', 0.9),
    lineItems,
    ingestLane: 'PDF_TEXT',
    rawSummaryNotes: 'CPU pdfjs-dist text layer + table row groups. Totals are observed, not recomputed here.',
    ...gstins,
  };
  if (documentType) extracted.documentType = field(documentType.value, documentType.confidence);
  if (invoiceNumber) extracted.invoiceNumber = field(invoiceNumber, 0.7);
  if (subtotal !== null) extracted.subtotal = field(subtotal, 0.65);
  if (cgst !== null) extracted.cgstAmount = field(cgst, 0.65);
  if (sgst !== null) extracted.sgstAmount = field(sgst, 0.65);
  if (igst !== null) extracted.igstAmount = field(igst, 0.65);

  return ExtractedInvoiceSchema.parse(extracted);
}
