/** CPU field mapping for File 14 ingest. No GST constants. No VL. */
import {
  findGstins,
  type DocumentType,
  type ExtractedInvoice,
  type IngestLane,
  type LineItem,
} from '@gwen/shared';

export class CpuExtractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CpuExtractError';
  }
}

export function stampIngestLane(extracted: ExtractedInvoice, lane: IngestLane): ExtractedInvoice {
  return { ...extracted, ingestLane: lane };
}

export function parseIndianAmount(raw: string): number | null {
  const withoutCurrency = raw.replace(/₹/g, '').replace(/\bRs\.?\s*/gi, '').trim();
  const noGroup = withoutCurrency.replace(/,/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(noGroup)) return null;
  const n = Number(noGroup);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

/** Tally PDFs often split `27 - Aug - 26` across glyphs. */
function collapseDateNoise(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/\s*([./-])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.,;]+$/g, '');
}

function expandYear(year: number, tokenLength: number): number {
  if (tokenLength === 4) return year;
  if (tokenLength === 2) return year >= 70 ? 1900 + year : 2000 + year;
  return year;
}

function monthIndex(token: string): number | null {
  const key = token.toLowerCase().replace(/\./g, '');
  return MONTH_INDEX[key] ?? null;
}

export function toIsoDate(raw: string): string | null {
  const s = collapseDateNoise(raw);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return validYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/.exec(s);
  if (dmy) {
    const yearToken = dmy[3];
    return validYmd(expandYear(Number(yearToken), yearToken.length), Number(dmy[2]), Number(dmy[1]));
  }

  const dayMonthYear =
    /^(\d{1,2})(?:st|nd|rd|th)?[\s./-]+([A-Za-z]{3,9}\.?)[\s./-]+(\d{4}|\d{2})$/.exec(s);
  if (dayMonthYear) {
    const month = monthIndex(dayMonthYear[2]);
    if (month !== null) {
      const yearToken = dayMonthYear[3];
      return validYmd(expandYear(Number(yearToken), yearToken.length), month, Number(dayMonthYear[1]));
    }
  }

  const monthDayYear =
    /^([A-Za-z]{3,9}\.?)[\s./-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s./-]+(\d{4}|\d{2})$/.exec(s);
  if (monthDayYear) {
    const month = monthIndex(monthDayYear[1]);
    if (month !== null) {
      const yearToken = monthDayYear[3];
      return validYmd(expandYear(Number(yearToken), yearToken.length), month, Number(monthDayYear[2]));
    }
  }

  return null;
}

function validYmd(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function detectDocumentType(
  text: string,
): { value: DocumentType; confidence: number } | undefined {
  if (/\bbills?\s+of\s+supply\b/i.test(text)) {
    return { value: 'BILL_OF_SUPPLY', confidence: 0.85 };
  }
  if (/\btax\s*[-]?\s*invoices?\b/i.test(text)) {
    return { value: 'TAX_INVOICE', confidence: 0.85 };
  }
  if (/\b(delivery\s+)?challans?\b|\bjob\s*works?\b/i.test(text)) {
    return { value: 'OTHER', confidence: 0.7 };
  }
  if (/\breceipt\b/i.test(text) && !/\btax\s*[-]?\s*invoice/i.test(text)) {
    return { value: 'RECEIPT', confidence: 0.65 };
  }
  return undefined;
}

export function labeledAmount(text: string, labels: RegExp[]): number | null {
  for (const label of labels) {
    label.lastIndex = 0;
    const match = label.exec(text);
    if (!match?.[1]) continue;
    const amount = parseIndianAmount(match[1]);
    if (amount !== null) return amount;
  }
  return null;
}

const PRIMARY_TOTAL_LABELS = [
  /grand\s*total[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  /invoice\s*total[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  /amount\s*payable[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  /total\s*inv(?:oice)?\s*amt[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  /(?:^|\n)total\b[^\n₹]*₹\s*([\d,]+(?:\.\d{1,2})?)/im,
];

const ALTERNATE_TOTAL_LABELS = [
  /net\s*amount[^0-9₹Rs]*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/i,
  /(?:^|\n)\s*total\s*[:\-]?\s*((?:₹|Rs\.?\s*)?[\d,]+(?:\.\d{1,2})?)/im,
];

export function pickObservedTotal(text: string, alternate = false): number | null {
  const labels = alternate ? ALTERNATE_TOTAL_LABELS : PRIMARY_TOTAL_LABELS;
  return labeledAmount(text, labels) ?? (alternate ? labeledAmount(text, PRIMARY_TOTAL_LABELS) : null);
}

const DATE_WINDOW_CHARS = 48;

function dateCandidateRegex(): RegExp {
  return /\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-](?:\d{4}|\d{2})|\d{1,2}(?:st|nd|rd|th)?[./\s-]+[A-Za-z]{3,9}\.?[./\s-]+(?:\d{4}|\d{2})|[A-Za-z]{3,9}\.?[./\s-]+\d{1,2}(?:st|nd|rd|th)?,?[./\s-]+(?:\d{4}|\d{2})/gi;
}

function firstParsableDate(haystack: string): string | null {
  const collapsed = collapseDateNoise(haystack);
  for (const match of collapsed.matchAll(dateCandidateRegex())) {
    const iso = toIsoDate(match[0]);
    if (iso) return iso;
  }
  return null;
}

export function extractInvoiceDate(text: string): string | null {
  const body = text.replace(/\u00a0/g, ' ');
  const label = /(?:invoice\s*date|\bdated\b|\bdate\b)\s*[:\-]?\s*/gi;
  for (const match of body.matchAll(label)) {
    const from = (match.index ?? 0) + match[0].length;
    const iso = firstParsableDate(body.slice(from, from + DATE_WINDOW_CHARS));
    if (iso) return iso;
  }
  return firstParsableDate(body);
}

export function extractInvoiceNumber(text: string): string | undefined {
  const match =
    /(?:invoice|inv|bill|challan)\s*(?:no\.?|number|#)\s*[:.\-]?\s*([A-Z0-9][A-Z0-9/.-]{1,24})/i.exec(
      text,
    );
  return match?.[1];
}

export function extractVendorName(text: string): string | null {
  const labeled =
    /(?:supplier|seller|vendor|from|m\/s|messrs\.?)\s*[:\-]\s*([^\n]{3,80})/i.exec(text);
  if (labeled?.[1]) {
    const cleaned = labeled[1].replace(findGstins(labeled[1])[0] ?? '', '').trim();
    if (cleaned.length >= 3) return cleaned;
  }
  const headerOnly =
    /^(tax\s*invoice|bill\s*of\s*supply|invoice|original|duplicate|triplicate)$/i;
  const lines = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^(tax\s*invoice|bill\s*of\s*supply|invoice|original|duplicate|triplicate)\s+/i, '')
        .trim(),
    )
    .filter((line) => line.length >= 3 && !headerOnly.test(line));
  const skip = /^(gstin|date|total|item\b)/i;
  for (const line of lines) {
    if (skip.test(line)) continue;
    if (findGstins(line).length && line.replace(findGstins(line)[0], '').trim().length < 4) continue;
    if (/^\d/.test(line)) continue;
    const untilMeta = line.split(/\bGSTIN\b|\bInvoice\s*No\b|\bDate\b/i)[0]?.trim() ?? line;
    const letters = untilMeta.replace(/[^A-Za-z]/g, '');
    if (letters.length >= 4) return untilMeta.slice(0, 80);
  }
  return null;
}

export function attachGstins(text: string): Pick<ExtractedInvoice, 'vendorGstin' | 'buyerGstin'> {
  const gstins = findGstins(text);
  const out: Pick<ExtractedInvoice, 'vendorGstin' | 'buyerGstin'> = {};
  if (gstins[0]) out.vendorGstin = { value: gstins[0], confidence: 0.8 };
  if (gstins[1]) out.buyerGstin = { value: gstins[1], confidence: 0.75 };
  return out;
}

export function field<T>(value: T, confidence: number): { value: T; confidence: number } {
  return { value, confidence };
}

export type GridCell = string | number | null;

const QTY_UNIT_SUFFIX =
  /(?:\s*(?:pcs?|pieces?|nos?|kgs?|kg|gms?|g|mtrs?|mtr|ltrs?|ltr|box(?:es)?|sets?|pairs?|doz(?:en)?|rolls?|pkts?|bags?|ft|qtl|ton(?:ne)?s?|units?))\b\.?$/i;

export function cellAsAmount(cell: GridCell): number | null {
  if (typeof cell === 'number' && Number.isFinite(cell) && cell > 0) return cell;
  if (typeof cell === 'string') {
    const withoutUnit = cell.replace(QTY_UNIT_SUFFIX, '').trim();
    return parseIndianAmount(withoutUnit);
  }
  return null;
}

export function cellAsRate(cell: GridCell): number | null {
  if (typeof cell === 'number' && Number.isFinite(cell) && cell >= 0) return cell;
  if (typeof cell === 'string') {
    const parsed = Number(cell.replace(/%/g, '').replace(/,/g, '').trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function cellLabel(cell: GridCell): string {
  return cell === null ? '' : String(cell).toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Header row: Vendor / Item / Qty / Rate / Amount / Tax|GST. */
export function findHeaderRow(
  rows: GridCell[][],
): { row: number; cols: Record<string, number> } | null {
  for (let i = 0; i < rows.length; i += 1) {
    const cols: Record<string, number> = {};
    rows[i].forEach((cell, idx) => {
      const label = cellLabel(cell);
      if (/^vendor$|^party$/.test(label)) cols.vendor = idx;
      if (/qty|quantity/.test(label)) cols.qty = idx;
      if ((/^(rate|unit price|price)$/.test(label) || /unit\s*price/.test(label)) && !/tax|gst/.test(label)) {
        cols.rate = idx;
      }
      if (/^(amount|line total)$/.test(label)) cols.amount = idx;
      if (/desc|particular|^item$/.test(label)) cols.desc = idx;
      if (/hsn|sac/.test(label)) cols.hsn = idx;
      if (/disc\.?\s*%|^discount$/.test(label)) cols.disc = idx;
      if ((/tax\s*%|gst\s*%|gst rate|^tax$|^gst$/.test(label)) && !/gstin/.test(label)) cols.tax = idx;
    });
    if (cols.qty !== undefined && cols.rate !== undefined) {
      return { row: i, cols };
    }
  }
  return null;
}

export function isLineItemStopRow(row: GridCell[]): boolean {
  const first = cellLabel(row[0] ?? '');
  const joined = row.map(cellLabel).join(' ');
  if (/^(total|igst|cgst|sgst)$/.test(first)) return true;
  if (/round\s*off/.test(joined)) return true;
  if (/amount chargeable/.test(joined)) return true;
  if (/\be-?way bill\b/.test(joined) && !/e-?way bill no/.test(joined)) return true;
  if (/company'?s bank/.test(joined)) return true;
  return false;
}

export function lineItemsFromGrid(rows: GridCell[][]): LineItem[] {
  const header = findHeaderRow(rows);
  if (!header) return [];
  const lineItems: LineItem[] = [];
  for (let r = header.row + 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (isLineItemStopRow(row)) break;
    let qty = cellAsAmount(row[header.cols.qty] ?? null);
    let unitPrice = cellAsAmount(row[header.cols.rate] ?? null);
    const observedLine =
      header.cols.amount !== undefined ? cellAsAmount(row[header.cols.amount] ?? null) : null;
    const taxRate =
      header.cols.tax !== undefined ? cellAsRate(row[header.cols.tax] ?? null) : null;
    if ((qty === null || unitPrice === null) && observedLine !== null && taxRate !== null) {
      qty = qty ?? 1;
      unitPrice = unitPrice ?? observedLine;
    }
    if (qty === null || unitPrice === null) continue;
    const desc = String(row[header.cols.desc ?? 0] ?? '').trim() || 'Item';
    const hsn =
      header.cols.hsn !== undefined ? String(row[header.cols.hsn] ?? '').trim() : '';
    const discount =
      header.cols.disc !== undefined ? cellAsRate(row[header.cols.disc] ?? null) : null;
    lineItems.push({
      description: field(desc, 0.7),
      quantity: field(qty, 0.8),
      unitPrice: field(unitPrice, 0.8),
      taxRate: field(taxRate, header.cols.tax === undefined ? 0.4 : 0.7),
      totalAmount: field(observedLine ?? qty * unitPrice, observedLine === null ? 0.5 : 0.75),
      ...(hsn ? { hsnCode: field(hsn, 0.7) } : {}),
      ...(discount !== null && discount > 0 ? { discountPercent: field(discount, 0.7) } : {}),
    });
  }
  return lineItems;
}
