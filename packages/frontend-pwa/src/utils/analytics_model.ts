import type { LedgerInvoice } from '../api.js';
import { GSTIN_REGEX, formatInr, resolveFinancialYear } from '@gwen/shared';

const GST_SLABS = [0, 5, 12, 18, 28] as const;
export type GstSlab = (typeof GST_SLABS)[number] | 'unread' | 'other';

export const DOCUMENT_TYPE_ORDER = [
  'TAX_INVOICE',
  'BILL_OF_SUPPLY',
  'RECEIPT',
  'OTHER',
  'UNKNOWN',
] as const;

export const LANE_ORDER = ['PDF_TEXT', 'PDF_SCAN', 'XLSX', 'CSV', 'VISION', 'UNKNOWN'] as const;

export type SpendPoint = { key: string; label: string; amount: number };

export type CountPoint = { key: string; label: string; count: number };

export type DocumentTypeRow = CountPoint & { spend: number };

export type VendorRow = SpendPoint & {
  invoiceCount: number;
  gstinValid: number;
  gstinMissing: number;
  gstinInvalid: number;
  avgConfidence: number | null;
};

export type AnalyticsModel = {
  invoiceCount: number;
  spendInvoiceCount: number;
  spendTotal: number;
  pendingCount: number;
  approvedCount: number;
  exportedCount: number;
  rejectedCount: number;
  expiredCount: number;
  approvalRate: number;
  avgConfidence: number | null;
  confidenceBands: { high: number; mid: number; low: number; unknown: number };
  monthly: SpendPoint[];
  fiscalYears: SpendPoint[];
  vendors: VendorRow[];
  gstSlabs: SpendPoint[];
  taxSplit: SpendPoint[];
  documentTypes: DocumentTypeRow[];
  lanes: CountPoint[];
  pendingByLane: CountPoint[];
  unknownTaxSpend: number;
};

export function invoiceDate(invoice: LedgerInvoice): string | null {
  const fromExtract = invoice.extractedData?.invoiceDate?.value;
  if (fromExtract && /^\d{4}-\d{2}-\d{2}$/.test(fromExtract)) return fromExtract;
  return null;
}

export function fyKey(invoice: LedgerInvoice): string {
  const date = invoiceDate(invoice);
  if (!date) return 'unknown';
  try {
    return resolveFinancialYear(date).label;
  } catch {
    return 'unknown';
  }
}

/** Newest invoice date's FY. Never `Date.now()`. */
export function defaultFinancialYear(invoices: LedgerInvoice[]): string {
  let latest: string | null = null;
  for (const row of invoices) {
    const date = invoiceDate(row);
    if (date && (latest === null || date > latest)) latest = date;
  }
  if (!latest) return 'all';
  try {
    return resolveFinancialYear(latest).label;
  } catch {
    return 'all';
  }
}

export function availableFinancialYears(invoices: LedgerInvoice[]): string[] {
  return [...new Set(invoices.map(fyKey))].sort((a, b) => a.localeCompare(b));
}

export function invoicesForFy(invoices: LedgerInvoice[], fy: string): LedgerInvoice[] {
  if (fy === 'all') return invoices;
  return invoices.filter((row) => fyKey(row) === fy);
}

function monthKey(invoice: LedgerInvoice): string {
  return invoiceDate(invoice)?.slice(0, 7) ?? 'unknown';
}

function laneOf(invoice: LedgerInvoice): string {
  return invoice.extractedData?.ingestLane ?? 'UNKNOWN';
}

function documentTypeOf(invoice: LedgerInvoice): string {
  const fromExtract = invoice.extractedData?.documentType?.value;
  if (fromExtract) return fromExtract;
  const stored = (invoice.documentType || 'UNKNOWN').toUpperCase().replace(/\s+/g, '_');
  return DOCUMENT_TYPE_ORDER.includes(stored as (typeof DOCUMENT_TYPE_ORDER)[number])
    ? stored
    : 'UNKNOWN';
}

function isSpendRow(invoice: LedgerInvoice): boolean {
  return invoice.status === 'approved' || invoice.status === 'exported_to_tally';
}

function slabOf(rate: number | null | undefined): GstSlab {
  if (rate === null || rate === undefined) return 'unread';
  if (rate === 0 || rate === 5 || rate === 12 || rate === 18 || rate === 28) return rate;
  return 'other';
}

function gstinBucket(raw: string | null | undefined): 'valid' | 'missing' | 'invalid' {
  const value = (raw ?? '').trim().toUpperCase();
  if (!value) return 'missing';
  return GSTIN_REGEX.test(value) ? 'valid' : 'invalid';
}

function confidenceOf(invoice: LedgerInvoice): number | null {
  const n = Number(invoice.overallConfidence);
  return Number.isFinite(n) ? n : null;
}

function bandOf(conf: number | null): 'high' | 'mid' | 'low' | 'unknown' {
  if (conf === null) return 'unknown';
  if (conf >= 0.85) return 'high';
  if (conf >= 0.75) return 'mid';
  return 'low';
}

function laneLabel(key: string): string {
  if (key === 'VISION') return 'VISION (Stark)';
  return key.replaceAll('_', ' ');
}

/**
 * Display grouping of Ben-stored totals and printed line slabs.
 * Does not recompute GST or invent 18%. Document type is the stored page
 * label, never guessed from a zero-tax ₹0.50 pass. FY is not from now().
 */
export function buildAnalyticsModel(invoices: LedgerInvoice[]): AnalyticsModel {
  const spendRows = invoices.filter(isSpendRow);
  const monthlyMap = new Map<string, number>();
  const fyMap = new Map<string, number>();
  const vendorAcc = new Map<
    string,
    {
      amount: number;
      invoiceCount: number;
      gstinValid: number;
      gstinMissing: number;
      gstinInvalid: number;
      confSum: number;
      confN: number;
    }
  >();
  const slabMap = new Map<GstSlab, number>();
  const taxMap = new Map<string, number>();
  const docCount = new Map<string, number>();
  const docSpend = new Map<string, number>();
  const laneMap = new Map<string, number>();
  const pendingLane = new Map<string, number>();
  const confidenceBands = { high: 0, mid: 0, low: 0, unknown: 0 };
  let confSum = 0;
  let confN = 0;
  let unknownTaxSpend = 0;

  for (const row of invoices) {
    const conf = confidenceOf(row);
    if (conf !== null) {
      confSum += conf;
      confN += 1;
    }
    confidenceBands[bandOf(conf)] += 1;
    const lane = laneOf(row);
    laneMap.set(lane, (laneMap.get(lane) ?? 0) + 1);
    if (row.status === 'pending') {
      pendingLane.set(lane, (pendingLane.get(lane) ?? 0) + 1);
    }
    const doc = documentTypeOf(row);
    docCount.set(doc, (docCount.get(doc) ?? 0) + 1);
  }

  for (const row of spendRows) {
    const amount = Number(row.totalAmount || 0);
    monthlyMap.set(monthKey(row), (monthlyMap.get(monthKey(row)) ?? 0) + amount);
    fyMap.set(fyKey(row), (fyMap.get(fyKey(row)) ?? 0) + amount);
    const vendor = row.extractedData?.vendorName?.value || row.vendorName || 'Unknown vendor';
    const prev = vendorAcc.get(vendor) ?? {
      amount: 0,
      invoiceCount: 0,
      gstinValid: 0,
      gstinMissing: 0,
      gstinInvalid: 0,
      confSum: 0,
      confN: 0,
    };
    prev.amount += amount;
    prev.invoiceCount += 1;
    const bucket = gstinBucket(row.extractedData?.vendorGstin?.value ?? row.vendorGstin);
    if (bucket === 'valid') prev.gstinValid += 1;
    else if (bucket === 'missing') prev.gstinMissing += 1;
    else prev.gstinInvalid += 1;
    const conf = confidenceOf(row);
    if (conf !== null) {
      prev.confSum += conf;
      prev.confN += 1;
    }
    vendorAcc.set(vendor, prev);
    const tax = row.taxType || 'UNKNOWN';
    taxMap.set(tax, (taxMap.get(tax) ?? 0) + amount);
    if (tax === 'UNKNOWN') unknownTaxSpend += amount;
    const doc = documentTypeOf(row);
    docSpend.set(doc, (docSpend.get(doc) ?? 0) + amount);
    for (const line of row.extractedData?.lineItems ?? []) {
      const slab = slabOf(line.taxRate?.value ?? null);
      const lineAmt = Number(line.totalAmount?.value ?? 0);
      slabMap.set(slab, (slabMap.get(slab) ?? 0) + lineAmt);
    }
  }

  const monthly = [...monthlyMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, amount]) => ({ key, label: key === 'unknown' ? 'Unknown date' : key, amount }));

  const fiscalYears = [...fyMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, amount]) => ({
      key,
      label: key === 'unknown' ? 'Unknown FY (no invoice date)' : `FY ${key}`,
      amount,
    }));

  const vendors: VendorRow[] = [...vendorAcc.entries()]
    .sort((a, b) => b[1].amount - a[1].amount)
    .map(([key, acc]) => ({
      key,
      label: key,
      amount: acc.amount,
      invoiceCount: acc.invoiceCount,
      gstinValid: acc.gstinValid,
      gstinMissing: acc.gstinMissing,
      gstinInvalid: acc.gstinInvalid,
      avgConfidence: acc.confN > 0 ? acc.confSum / acc.confN : null,
    }));

  const gstSlabs: SpendPoint[] = ([...GST_SLABS, 'unread', 'other'] as GstSlab[]).map((slab) => ({
    key: String(slab),
    label:
      slab === 'unread'
        ? 'Unread rate (null → HITL)'
        : slab === 'other'
          ? 'Other printed slab'
          : `${slab}%`,
    amount: slabMap.get(slab) ?? 0,
  }));

  const taxSplit: SpendPoint[] = [
    { key: 'INTRA_STATE', label: 'Intra-state (CGST + SGST)', amount: taxMap.get('INTRA_STATE') ?? 0 },
    { key: 'INTER_STATE', label: 'Inter-state (IGST)', amount: taxMap.get('INTER_STATE') ?? 0 },
    { key: 'UNKNOWN', label: 'UNKNOWN tax (HITL)', amount: taxMap.get('UNKNOWN') ?? 0 },
  ];

  const documentTypes: DocumentTypeRow[] = DOCUMENT_TYPE_ORDER.map((key) => ({
    key,
    label:
      key === 'BILL_OF_SUPPLY'
        ? 'BILL_OF_SUPPLY (zero tax on page)'
        : key === 'RECEIPT' || key === 'OTHER'
          ? `${key} (HITL)`
          : key === 'UNKNOWN'
            ? 'UNKNOWN document (HITL)'
            : key,
    count: docCount.get(key) ?? 0,
    spend: docSpend.get(key) ?? 0,
  }));
  for (const [key, count] of docCount) {
    if (!DOCUMENT_TYPE_ORDER.includes(key as (typeof DOCUMENT_TYPE_ORDER)[number])) {
      documentTypes.push({ key, label: key, count, spend: docSpend.get(key) ?? 0 });
    }
  }

  const lanes: CountPoint[] = LANE_ORDER.map((key) => ({
    key,
    label: laneLabel(key),
    count: laneMap.get(key) ?? 0,
  }));
  for (const [key, count] of laneMap) {
    if (!LANE_ORDER.includes(key as (typeof LANE_ORDER)[number])) {
      lanes.push({ key, label: key, count });
    }
  }

  const pendingByLane: CountPoint[] = LANE_ORDER.map((key) => ({
    key,
    label: laneLabel(key),
    count: pendingLane.get(key) ?? 0,
  })).filter((row) => row.count > 0);

  return {
    invoiceCount: invoices.length,
    spendInvoiceCount: spendRows.length,
    spendTotal: spendRows.reduce((sum, row) => sum + Number(row.totalAmount || 0), 0),
    pendingCount: invoices.filter((row) => row.status === 'pending').length,
    approvedCount: invoices.filter((row) => row.status === 'approved').length,
    exportedCount: invoices.filter((row) => row.status === 'exported_to_tally').length,
    rejectedCount: invoices.filter((row) => row.status === 'rejected').length,
    expiredCount: invoices.filter((row) => row.status === 'expired').length,
    approvalRate: invoices.length === 0 ? 0 : spendRows.length / invoices.length,
    avgConfidence: confN > 0 ? confSum / confN : null,
    confidenceBands,
    monthly,
    fiscalYears,
    vendors,
    gstSlabs,
    taxSplit,
    documentTypes,
    lanes,
    pendingByLane,
    unknownTaxSpend,
  };
}

export function formatSpend(amount: number): string {
  return formatInr(amount);
}

export function fySelectLabel(key: string): string {
  if (key === 'all') return 'All financial years';
  if (key === 'unknown') return 'Unknown date (no invoice date)';
  return `FY ${key}`;
}
