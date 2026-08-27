/**
 * CPU spreadsheet ingest (File 14). Grey never imports this module — Grey drafts
 * one SELECT against Postgres and does not open workbooks.
 */
import ExcelJS from 'exceljs';
import { parse as parseCsv } from 'csv-parse/sync';
import { ExtractedInvoiceSchema, type ExtractedInvoice } from '@gwen/shared';
import {
  CpuExtractError,
  attachGstins,
  cellAsAmount,
  detectDocumentType,
  extractInvoiceNumber,
  field,
  findHeaderRow,
  lineItemsFromGrid,
  toIsoDate,
} from './cpu_fields.js';

export type ObservedCell = string | number | null;

export function looksLikeCsv(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  if (bytes.includes(0)) return false;
  const sample = Buffer.from(bytes.subarray(0, 8192)).toString('utf8');
  if (!/^[\u0009\u000A\u000D\u0020-\u007E\u00A0-\uFFFF]+$/.test(sample)) return false;
  const lines = sample.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return false;
  const commaLines = lines.slice(0, 5).filter((line) => (line.match(/,/g) ?? []).length >= 1);
  return commaLines.length >= 2;
}

function observedCell(value: ExcelJS.CellValue): ObservedCell {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object' && 'richText' in value) {
    return value.richText.map((part) => part.text).join('');
  }
  if (typeof value === 'object' && 'text' in value && typeof value.text === 'string') {
    return value.text;
  }
  if (typeof value === 'object' && 'result' in value) {
    const result = (value as { result?: ExcelJS.CellValue }).result;
    if (result === undefined || result === null) return null;
    return observedCell(result);
  }
  if (typeof value === 'object' && 'formula' in value) {
    return null;
  }
  if (typeof value === 'object' && 'error' in value) {
    return null;
  }
  return null;
}

function cellAsString(cell: ObservedCell): string {
  if (cell === null) return '';
  return String(cell);
}

function sheetToGrid(sheet: ExcelJS.Worksheet): ObservedCell[][] {
  const rows: ObservedCell[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: ObservedCell[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      while (cells.length < colNumber - 1) cells.push(null);
      cells.push(observedCell(cell.value));
    });
    rows.push(cells);
  });
  return rows;
}

function sheetHasTotal(rows: ObservedCell[][]): boolean {
  return rows.some((row) =>
    row.some((cell) => /grand\s*total|\btotal\b|amount\s*payable/i.test(cellAsString(cell))),
  );
}

function pickWorksheet(workbook: ExcelJS.Workbook): ExcelJS.Worksheet {
  if (workbook.worksheets.length === 0) {
    throw new CpuExtractError('xlsx has no sheets');
  }
  const grids = workbook.worksheets.map((sheet) => ({ sheet, rows: sheetToGrid(sheet) }));
  const withTotals = grids.filter((entry) => sheetHasTotal(entry.rows));
  if (withTotals.length > 1) {
    throw new CpuExtractError('multiple tabs with totals');
  }
  const named = grids.find((entry) => /invoice|bill|tax\s*invoice/i.test(entry.sheet.name));
  return (withTotals[0] ?? named ?? grids[0]).sheet;
}

function kvLookup(rows: ObservedCell[][], matcher: RegExp): ObservedCell | null {
  const header = findHeaderRow(rows);
  for (let r = 0; r < rows.length; r += 1) {
    if (header && r === header.row) continue;
    const row = rows[r];
    for (let i = 0; i < row.length - 1; i += 1) {
      matcher.lastIndex = 0;
      if (matcher.test(cellAsString(row[i]))) return row[i + 1];
    }
  }
  return null;
}

export function mapGridToExtractedInvoice(
  rows: ObservedCell[][],
  lane: 'XLSX' | 'CSV',
  opts: { alternateTotal?: boolean } = {},
): ExtractedInvoice {
  const blob = rows.map((row) => row.map(cellAsString).join(' ')).join('\n');
  const vendorCell = kvLookup(rows, /supplier|seller|vendor|party|from/i);
  const vendor =
    (vendorCell ? cellAsString(vendorCell).trim() : '') ||
    cellAsString(rows[0]?.[0] ?? null).trim();
  if (vendor.length < 3) throw new CpuExtractError('spreadsheet: vendor name not found');

  const dateCell = kvLookup(rows, /invoice\s*date|dated|^date$/i);
  const invoiceDate =
    (typeof dateCell === 'string' ? toIsoDate(dateCell) : null) ?? extractFirstDate(blob);
  if (!invoiceDate) throw new CpuExtractError('spreadsheet: invoice date not found');

  const totalCell = opts.alternateTotal
    ? kvLookup(rows, /net\s*amount|^total$/i) ?? kvLookup(rows, /grand\s*total|invoice\s*total|amount\s*payable/i)
    : kvLookup(rows, /grand\s*total|invoice\s*total|amount\s*payable/i) ??
      kvLookup(rows, /net\s*amount|^total$/i);
  const totalAmount = cellAsAmount(totalCell);
  if (totalAmount === null) throw new CpuExtractError('spreadsheet: observed total not found');

  const invoiceNoCell = kvLookup(rows, /invoice\s*(no|number|#)|bill\s*no/i);
  const invoiceNumber =
    (invoiceNoCell ? cellAsString(invoiceNoCell).trim() : '') || extractInvoiceNumber(blob);
  const documentType = detectDocumentType(blob);
  const gstins = attachGstins(blob);

  const lineItems = lineItemsFromGrid(rows);

  const extracted: ExtractedInvoice = {
    vendorName: field(vendor, 0.75),
    invoiceDate: field(invoiceDate, 0.8),
    totalAmount: field(totalAmount, 0.75),
    currency: field('INR', 0.9),
    lineItems,
    ingestLane: lane,
    rawSummaryNotes: `${lane} CPU extract. Cached formula results are observed data; Ben recomputes.`,
    ...gstins,
  };
  if (documentType) extracted.documentType = field(documentType.value, documentType.confidence);
  if (invoiceNumber) extracted.invoiceNumber = field(invoiceNumber, 0.75);

  return ExtractedInvoiceSchema.parse(extracted);
}

function extractFirstDate(text: string): string | null {
  const match = /(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})/.exec(text);
  return match?.[1] ? toIsoDate(match[1]) : null;
}

export async function extractXlsx(
  bytes: Buffer,
  opts: { alternateTotal?: boolean } = {},
): Promise<ExtractedInvoice> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  const sheet = pickWorksheet(workbook);
  return mapGridToExtractedInvoice(sheetToGrid(sheet), 'XLSX', opts);
}

export function extractCsv(bytes: Buffer, opts: { alternateTotal?: boolean } = {}): ExtractedInvoice {
  const rows = parseCsv(bytes, {
    relax_column_count: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
  }) as string[][];
  return mapGridToExtractedInvoice(
    rows.map((row) => row.map((cell) => cell || null)),
    'CSV',
    opts,
  );
}
