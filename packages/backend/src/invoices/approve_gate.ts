import type { ExtractedInvoice, InvoiceApproveRequest } from '@gwen/shared';
import { pass2Extracted, type W1Parsed } from '../ingest/w1_common.js';

export type FieldChange = { old: unknown; new: unknown };

export type InvoiceApprovePrepared =
  | { ok: true; nextExtracted: ExtractedInvoice; computed: W1Parsed['computed'] }
  | { ok: false; reason: string };

/**
 * Merge PWA edits, then Ben Pass 2. Approve is refused when Ben sets hitlReason,
 * arithmetic is off by more than Rs 0.50, or a TAX_INVOICE still has UNKNOWN GST.
 */
export function prepareInvoiceApproval(
  extracted: ExtractedInvoice,
  human?: InvoiceApproveRequest,
): InvoiceApprovePrepared {
  const nextExtracted = human ? applyHumanEdits(extracted, human) : extracted;
  const pass2 = pass2Extracted(nextExtracted);
  if (!pass2.ok) return pass2;

  const documentType = pass2.extracted.documentType?.value ?? 'UNKNOWN';
  if (documentType === 'TAX_INVOICE' && pass2.computed.taxType === 'UNKNOWN') {
    return {
      ok: false,
      reason:
        'Cannot approve Tax Invoice with UNKNOWN tax type. Valid 15-digit vendor and buyer GSTINs are required.',
    };
  }

  return { ok: true, nextExtracted: pass2.extracted, computed: pass2.computed };
}

/** Only human-changed fields become training pairs. expectedUpdatedAt is never recorded. */
export function collectHumanFieldDiffs(
  extracted: ExtractedInvoice,
  human: InvoiceApproveRequest,
): Record<string, FieldChange> {
  const diffs: Record<string, FieldChange> = {};
  if (human.vendorName !== undefined && extracted.vendorName.value !== human.vendorName) {
    diffs.vendorName = { old: extracted.vendorName.value, new: human.vendorName };
  }
  if (human.totalAmount !== undefined && extracted.totalAmount.value !== human.totalAmount) {
    diffs.totalAmount = { old: extracted.totalAmount.value, new: human.totalAmount };
  }
  if (
    human.invoiceNumber !== undefined &&
    (extracted.invoiceNumber?.value ?? undefined) !== human.invoiceNumber
  ) {
    diffs.invoiceNumber = { old: extracted.invoiceNumber?.value ?? null, new: human.invoiceNumber };
  }
  if (human.invoiceDate !== undefined && extracted.invoiceDate.value !== human.invoiceDate) {
    diffs.invoiceDate = { old: extracted.invoiceDate.value, new: human.invoiceDate };
  }
  if (
    human.vendorGstin !== undefined &&
    (extracted.vendorGstin?.value ?? undefined) !== human.vendorGstin
  ) {
    diffs.vendorGstin = { old: extracted.vendorGstin?.value ?? null, new: human.vendorGstin };
  }
  if (
    human.buyerGstin !== undefined &&
    (extracted.buyerGstin?.value ?? undefined) !== human.buyerGstin
  ) {
    diffs.buyerGstin = { old: extracted.buyerGstin?.value ?? null, new: human.buyerGstin };
  }
  return diffs;
}

export function applyHumanEdits(
  extracted: ExtractedInvoice,
  human: InvoiceApproveRequest,
): ExtractedInvoice {
  const next: ExtractedInvoice = { ...extracted };
  if (human.vendorName !== undefined) {
    next.vendorName = { ...extracted.vendorName, value: human.vendorName };
  }
  if (human.totalAmount !== undefined) {
    next.totalAmount = { ...extracted.totalAmount, value: human.totalAmount };
  }
  if (human.invoiceNumber !== undefined) {
    next.invoiceNumber = {
      value: human.invoiceNumber,
      confidence: extracted.invoiceNumber?.confidence ?? 1,
    };
  }
  if (human.invoiceDate !== undefined) {
    next.invoiceDate = { ...extracted.invoiceDate, value: human.invoiceDate };
  }
  if (human.vendorGstin !== undefined) {
    next.vendorGstin = { value: human.vendorGstin, confidence: 1 };
  }
  if (human.buyerGstin !== undefined) {
    next.buyerGstin = { value: human.buyerGstin, confidence: 1 };
  }
  return next;
}
