import { z } from 'zod';

/**
 * VL JSON often quotes amounts as strings ("2", "1,18,000.00", "18%").
 * Coercing at the Zod boundary is parsing, not arithmetic — Ben still recomputes.
 */
export function coerceOcrNumber(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return value;
  const trimmed = value
    .trim()
    .replace(/^₹\s*/, '')
    .replace(/^rs\.?\s*/i, '')
    .replace(/,/g, '')
    .replace(/%$/, '');
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return value;
  return Number(trimmed);
}

const ocrNumber = (schema: z.ZodNumber) => z.preprocess(coerceOcrNumber, schema);
const ocrNullableNumber = z.preprocess(
  (value) => (value === null ? null : coerceOcrNumber(value)),
  z.number().nonnegative().nullable(),
);

export const ConfidenceScoreSchema = z.preprocess(coerceOcrNumber, z.number().min(0).max(1));

/** Optional Stark crop box. milli = 0-1000 overlay space used by the PWA. */
export const BoundingBoxSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive(),
  height: z.number().positive(),
  unit: z.enum(['milli', 'px', 'ratio']).optional(),
});

export const FieldWithConfidenceSchema = <T extends z.ZodTypeAny>(valueSchema: T) =>
  z.object({
    value: valueSchema,
    confidence: ConfidenceScoreSchema,
    boundingBox: BoundingBoxSchema.optional(),
  });

// Standard 15-character Indian GSTIN:
// 2-digit state code | 5 letters PAN | 4 digits | 1 letter | entity code | 'Z' | checksum
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

/** First two digits of a GSTIN. Used to scope knowledge_ledgers, never as a tenancy key. */
export const GST_STATE_CODE_REGEX = /^[0-9]{2}$/;
export const GstStateCodeSchema = z.string().regex(GST_STATE_CODE_REGEX, 'GST state code must be two digits');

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

/** Trim + uppercase so OCR/PWA padding or lowercase cannot fake a state-code miss. */
export function normaliseGstin(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toUpperCase();
  return trimmed === '' ? undefined : trimmed;
}

export const GstinFieldSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
  z.string().regex(GSTIN_REGEX, 'Invalid GSTIN format'),
);

export const TaxTypeSchema = z.enum(['INTRA_STATE', 'INTER_STATE', 'UNKNOWN']);

/**
 * What kind of document this is — a SEPARATE question from the tax type.
 *
 * A composition dealer or an exempt supplier issues a BILL_OF_SUPPLY: valid GSTIN
 * on the page, zero tax charged, no input tax credit for the buyer. Ben's recompute
 * reconciles such a bill perfectly (subtotal === total), so the Rs 0.50 rule cannot
 * catch it. Without this discriminator it posts as a taxable purchase carrying no tax.
 *
 * NO Zod default. Absent is treated as UNKNOWN by Ben and goes to HITL.
 * Defaulting to TAX_INVOICE at confidence 1.0 recreates the ITC misfile.
 */
export const DocumentTypeSchema = z.enum([
  'TAX_INVOICE',
  'BILL_OF_SUPPLY',
  'RECEIPT',
  'OTHER',
  'UNKNOWN',
]);

export const IngestLaneSchema = z.enum(['PDF_TEXT', 'PDF_SCAN', 'XLSX', 'CSV', 'VISION']);

export const LineItemSchema = z.object({
  id: z.string().uuid().optional(),
  description: FieldWithConfidenceSchema(z.string().min(1)),
  hsnCode: FieldWithConfidenceSchema(z.string()).optional(),
  quantity: FieldWithConfidenceSchema(ocrNumber(z.number().positive())),
  unitPrice: FieldWithConfidenceSchema(ocrNumber(z.number().nonnegative())),
  // Printed Disc. %. Absent means no discount. TypeScript applies it; the model does not.
  discountPercent: FieldWithConfidenceSchema(ocrNumber(z.number().min(0).max(100))).optional(),
  // Nullable, NOT optional. null = not found (HITL). 0 = read as zero.
  taxRate: FieldWithConfidenceSchema(ocrNullableNumber),
  totalAmount: FieldWithConfidenceSchema(ocrNumber(z.number().nonnegative())),
});

export const ExtractedInvoiceSchema = z.object({
  vendorName: FieldWithConfidenceSchema(z.string().min(1)),
  // Read off the page. Never inferred from "tax happened to be zero".
  documentType: FieldWithConfidenceSchema(DocumentTypeSchema).optional(),
  vendorGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  buyerGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  invoiceNumber: FieldWithConfidenceSchema(z.string().min(1)).optional(),
  invoiceDate: FieldWithConfidenceSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  subtotal: FieldWithConfidenceSchema(ocrNumber(z.number().nonnegative())).optional(),
  cgstAmount: FieldWithConfidenceSchema(ocrNumber(z.number().nonnegative())).optional(),
  sgstAmount: FieldWithConfidenceSchema(ocrNumber(z.number().nonnegative())).optional(),
  igstAmount: FieldWithConfidenceSchema(ocrNumber(z.number().nonnegative())).optional(),
  totalAmount: FieldWithConfidenceSchema(ocrNumber(z.number().positive())),
  currency: FieldWithConfidenceSchema(z.string().default('INR')),
  lineItems: z.array(LineItemSchema).default([]),
  rawSummaryNotes: z.string().optional(),
  ingestLane: IngestLaneSchema.optional(),
});

/**
 * Deterministic GST classification. Pure TypeScript — never an LLM decision.
 * Same state code -> INTRA_STATE (CGST+SGST). Different -> INTER_STATE (IGST).
 * Missing or malformed GSTIN -> UNKNOWN, which callers MUST escalate to HITL.
 */
export function determineTaxType(
  vendorGstin?: string,
  buyerGstin?: string,
): z.infer<typeof TaxTypeSchema> {
  const vendor = normaliseGstin(vendorGstin);
  const buyer = normaliseGstin(buyerGstin);
  if (!vendor || !buyer) return 'UNKNOWN';
  if (!GSTIN_REGEX.test(vendor) || !GSTIN_REGEX.test(buyer)) return 'UNKNOWN';
  return vendor.substring(0, 2) === buyer.substring(0, 2)
    ? 'INTRA_STATE'
    : 'INTER_STATE';
}

/**
 * Is a zero-tax total legal on this document? Called by Ben before the Rs 0.50
 * reconciliation is allowed to pass. Only BILL_OF_SUPPLY may pass.
 * RECEIPT and OTHER have no automatic tax treatment — both HITL.
 */
export function isZeroTaxAcceptable(
  documentType: z.infer<typeof DocumentTypeSchema> | undefined,
  lineRates: Array<number | null>,
): boolean {
  if (documentType !== 'BILL_OF_SUPPLY') return false;
  return lineRates.length > 0 && lineRates.every((rate) => rate === 0);
}

export const ApprovalStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'exported_to_tally',
  'expired',
]);

export const InvoiceRecordSchema = z.object({
  id: z.string().uuid(),
  source: z.enum(['telegram', 'whatsapp', 'pwa']),
  imagePath: z.string(),
  extractedData: ExtractedInvoiceSchema,
  vendorGstin: z.string().nullable().optional(),
  buyerGstin: z.string().nullable().optional(),
  taxType: TaxTypeSchema.default('UNKNOWN'),
  documentType: DocumentTypeSchema.default('UNKNOWN'),
  overallConfidence: ConfidenceScoreSchema,
  status: ApprovalStatusSchema,
  tallyVoucherGuid: z.string().nullable().optional(),
  createdByUserId: z.string().uuid().nullable().optional(),
  expiresAt: z.coerce.date(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});

export const CreateInvoiceWithOutboxSchema = z.object({
  source: z.enum(['telegram', 'whatsapp', 'pwa']),
  imagePath: z.string().min(1),
  extractedData: ExtractedInvoiceSchema,
  overallConfidence: ConfidenceScoreSchema,
  computedTotal: z.number(),
  createdByUserId: z.string().uuid().optional(),
});

const OptionalGstinEditSchema = z.preprocess((value) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim().toUpperCase();
  return trimmed === '' ? undefined : trimmed;
}, GstinFieldSchema.optional());

export const InvoiceApproveRequestSchema = z.object({
  expectedUpdatedAt: z.string().min(1),
  vendorName: z.string().min(1).optional(),
  totalAmount: z.number().optional(),
  invoiceNumber: z.string().optional(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  vendorGstin: OptionalGstinEditSchema,
  buyerGstin: OptionalGstinEditSchema,
});

/** PWA / API reject. Same optimistic lock as approve. Admin only. */
export const InvoiceRejectRequestSchema = z.object({
  expectedUpdatedAt: z.string().min(1),
});

export const InvoiceRejectResultSchema = z.object({
  status: z.literal('rejected'),
  id: z.string().uuid(),
});

export const DocumentOcrJobSchema = z.object({
  imagePath: z.string().min(1),
  source: z.enum(['telegram', 'whatsapp', 'pwa']),
  createdByUserId: z.string().uuid().optional(),
  /** Attacker-supplied Content-Type. Routing uses magic bytes; a mismatch is audited. */
  declaredMime: z.string().min(1).optional(),
});

export type ConfidenceScore = z.infer<typeof ConfidenceScoreSchema>;
export type BoundingBox = z.infer<typeof BoundingBoxSchema>;
export type TaxType = z.infer<typeof TaxTypeSchema>;
export type DocumentType = z.infer<typeof DocumentTypeSchema>;
export type IngestLane = z.infer<typeof IngestLaneSchema>;
export type LineItem = z.infer<typeof LineItemSchema>;
export type ExtractedInvoice = z.infer<typeof ExtractedInvoiceSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type InvoiceRecord = z.infer<typeof InvoiceRecordSchema>;
export type CreateInvoiceWithOutbox = z.infer<typeof CreateInvoiceWithOutboxSchema>;
export type InvoiceApproveRequest = z.infer<typeof InvoiceApproveRequestSchema>;
export type InvoiceRejectRequest = z.infer<typeof InvoiceRejectRequestSchema>;
export type InvoiceRejectResult = z.infer<typeof InvoiceRejectResultSchema>;
export type DocumentOcrJob = z.infer<typeof DocumentOcrJobSchema>;
