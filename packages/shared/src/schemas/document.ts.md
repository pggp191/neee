import { z } from 'zod';

export const ConfidenceScoreSchema = z.number().min(0).max(1);

export const FieldWithConfidenceSchema = <T extends z.ZodTypeAny>(valueSchema: T) =>
  z.object({
    value: valueSchema,
    confidence: ConfidenceScoreSchema,
  });

// Standard 15-character Indian GSTIN:
// 2-digit state code | 5 letters PAN | 4 digits | 1 letter | entity code | 'Z' | checksum
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

/** Unanchored GSTIN for CPU ingest of a whole page. Validate each hit with GSTIN_REGEX. */
export const GSTIN_BODY_REGEX = /[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]/g;

export function findGstins(text: string): string[] {
  GSTIN_BODY_REGEX.lastIndex = 0;
  const found: string[] = [];
  for (const match of text.toUpperCase().matchAll(GSTIN_BODY_REGEX)) {
    if (GSTIN_REGEX.test(match[0])) found.push(match[0]);
  }
  return [...new Set(found)];
}

export const GstinFieldSchema = z.string().regex(GSTIN_REGEX, 'Invalid GSTIN format');

export const TaxTypeSchema = z.enum(['INTRA_STATE', 'INTER_STATE', 'UNKNOWN']);

/**
 * What kind of document this is — a SEPARATE question from the tax type.
 *
 * A composition dealer or an exempt supplier issues a BILL_OF_SUPPLY: valid GSTIN on
 * the page, zero tax charged, no input tax credit for the buyer. Ben's recompute
 * reconciles such a bill perfectly (subtotal === total), so the ₹0.50 rule cannot
 * catch it and it would post as a taxable purchase carrying no tax.
 *
 * UNKNOWN behaves like taxType UNKNOWN: stop, let a human pick. Never default.
 */
export const DocumentTypeSchema = z.enum([
  'TAX_INVOICE',     // GST charged; CGST+SGST or IGST per determineTaxType()
  'BILL_OF_SUPPLY',  // Composition / exempt / nil-rated. Zero tax is CORRECT here
  'RECEIPT',         // Payment acknowledgement, not a purchase voucher -> HITL
  'OTHER',           // Page was read, it is something else -> HITL
  'UNKNOWN',         // Could NOT be read. Distinct from OTHER, also HITL
]);

export const IngestLaneSchema = z.enum(['PDF_TEXT', 'PDF_SCAN', 'XLSX', 'CSV', 'VISION']);

export const LineItemSchema = z.object({
  id: z.string().uuid().optional(),
  description: FieldWithConfidenceSchema(z.string().min(1)),
  hsnCode: FieldWithConfidenceSchema(z.string()).optional(),
  quantity: FieldWithConfidenceSchema(z.number().positive()),
  unitPrice: FieldWithConfidenceSchema(z.number().nonnegative()),
  // Nullable, NOT optional. An absent key made "Stark could not read the rate" and
  // "the rate is genuinely 0%" the same value downstream, so a failed extraction
  // became a zero-rated invoice. null = not found (HITL). 0 = read as zero.
  taxRate: FieldWithConfidenceSchema(z.number().nonnegative().nullable()),
  totalAmount: FieldWithConfidenceSchema(z.number().nonnegative()),
});

/**
 * Stark's OCR output. Every number here is an OBSERVATION of what the document
 * shows, not a fact. Ben recomputes subtotal, GST, and round-off; a divergence
 * greater than ₹0.50 fails Pass 2 and goes to HITL.
 */
export const ExtractedInvoiceSchema = z.object({
  vendorName: FieldWithConfidenceSchema(z.string().min(1)),
  // Read off the page — a Bill of Supply must say so by law. Never inferred from
  // "tax happened to be zero", which would reclassify a missed tax block silently.
  //
  // NO .default() here. Defaulting to TAX_INVOICE re-creates the ITC misfiling this
  // field prevents, on exactly the documents where extraction was weakest, and a
  // fabricated confidence of 1.0 would poison every downstream confidence gate.
  // Absent is treated as UNKNOWN by Ben and goes to HITL.
  documentType: FieldWithConfidenceSchema(DocumentTypeSchema).optional(),
  vendorGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  buyerGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  invoiceNumber: FieldWithConfidenceSchema(z.string().min(1)).optional(),
  invoiceDate: FieldWithConfidenceSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)), // YYYY-MM-DD
  subtotal: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  cgstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  sgstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  igstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  totalAmount: FieldWithConfidenceSchema(z.number().positive()),
  currency: FieldWithConfidenceSchema(z.string().default('INR')),
  lineItems: z.array(LineItemSchema).default([]),
  rawSummaryNotes: z.string().optional(),
  ingestLane: IngestLaneSchema.optional(),
});

/**
 * Deterministic GST classification. Pure TypeScript — never an LLM decision.
 *
 * Same state code  -> CGST + SGST
 * Different codes  -> IGST
 * Either missing   -> UNKNOWN, which callers MUST escalate to HITL rather than assume.
 *
 * This answers WHICH LEDGERS, not WHETHER TAX APPLIES. A composition dealer in your own
 * state is correctly INTRA_STATE and still charges nothing; DocumentTypeSchema carries
 * that. Do not collapse the two axes.
 */
export function determineTaxType(
  vendorGstin?: string,
  buyerGstin?: string
): z.infer<typeof TaxTypeSchema> {
  if (!vendorGstin || !buyerGstin) return 'UNKNOWN';
  return vendorGstin.substring(0, 2) === buyerGstin.substring(0, 2)
    ? 'INTRA_STATE'
    : 'INTER_STATE';
}

/**
 * Is a zero-tax total legal on this document? Called by Ben before the ₹0.50
 * reconciliation is allowed to pass.
 *
 * Zero tax on a BILL_OF_SUPPLY is expected. Zero tax on a TAX_INVOICE means the vendor
 * erred or the extraction missed the tax block, and both are HITL rather than a clean
 * export.
 */
export function isZeroTaxAcceptable(
  documentType: z.infer<typeof DocumentTypeSchema> | undefined,
  lineRates: Array<number | null>
): boolean {
  // Absent is treated as UNKNOWN, never as TAX_INVOICE and never as acceptable.
  if (documentType !== 'BILL_OF_SUPPLY') return false;
  // A null rate is "not found", not "zero". Only an explicit 0 on every line qualifies.
  return lineRates.length > 0 && lineRates.every((rate) => rate === 0);
}

export const ApprovalStatusSchema = z.enum([
  'pending',           // Awaiting Telegram / PWA review
  'approved',          // Approved by Admin -> Stored safely in ERP DB
  'rejected',          // Discarded
  'exported_to_tally', // Synced during manual batch export
  'expired'            // Exceeded 24 hours without action
]);

export const InvoiceRecordSchema = z.object({
  id: z.string().uuid(),
  source: z.enum(['telegram', 'whatsapp', 'pwa']),
  imagePath: z.string(),
  extractedData: ExtractedInvoiceSchema,
  vendorGstin: z.string().nullable().optional(),
  buyerGstin: z.string().nullable().optional(),
  taxType: TaxTypeSchema.default('UNKNOWN'),           // Resolved by Ben, not by a model
  documentType: DocumentTypeSchema.default('UNKNOWN'), // Separate axis from taxType
  overallConfidence: ConfidenceScoreSchema,
  status: ApprovalStatusSchema,
  tallyVoucherGuid: z.string().nullable().optional(),
  createdByUserId: z.string().uuid().nullable().optional(), // RBAC ownership for clerks
  expiresAt: z.coerce.date(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});

export type ConfidenceScore = z.infer<typeof ConfidenceScoreSchema>;
export type TaxType = z.infer<typeof TaxTypeSchema>;
export type DocumentType = z.infer<typeof DocumentTypeSchema>;
export type IngestLane = z.infer<typeof IngestLaneSchema>;
export type LineItem = z.infer<typeof LineItemSchema>;
export type ExtractedInvoice = z.infer<typeof ExtractedInvoiceSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type InvoiceRecord = z.infer<typeof InvoiceRecordSchema>;
