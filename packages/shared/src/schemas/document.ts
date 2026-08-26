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

export const GstinFieldSchema = z.string().regex(GSTIN_REGEX, 'Invalid GSTIN format');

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

export const LineItemSchema = z.object({
  id: z.string().uuid().optional(),
  description: FieldWithConfidenceSchema(z.string().min(1)),
  hsnCode: FieldWithConfidenceSchema(z.string()).optional(),
  quantity: FieldWithConfidenceSchema(z.number().positive()),
  unitPrice: FieldWithConfidenceSchema(z.number().nonnegative()),
  // Nullable, NOT optional. null = not found (HITL). 0 = read as zero.
  taxRate: FieldWithConfidenceSchema(z.number().nonnegative().nullable()),
  totalAmount: FieldWithConfidenceSchema(z.number().nonnegative()),
});

export const ExtractedInvoiceSchema = z.object({
  vendorName: FieldWithConfidenceSchema(z.string().min(1)),
  // Read off the page. Never inferred from "tax happened to be zero".
  documentType: FieldWithConfidenceSchema(DocumentTypeSchema).optional(),
  vendorGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  buyerGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  invoiceNumber: FieldWithConfidenceSchema(z.string().min(1)).optional(),
  invoiceDate: FieldWithConfidenceSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  subtotal: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  cgstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  sgstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  igstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  totalAmount: FieldWithConfidenceSchema(z.number().positive()),
  currency: FieldWithConfidenceSchema(z.string().default('INR')),
  lineItems: z.array(LineItemSchema).default([]),
  rawSummaryNotes: z.string().optional(),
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
  if (!vendorGstin || !buyerGstin) return 'UNKNOWN';
  if (!GSTIN_REGEX.test(vendorGstin) || !GSTIN_REGEX.test(buyerGstin)) return 'UNKNOWN';
  return vendorGstin.substring(0, 2) === buyerGstin.substring(0, 2)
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

export const InvoiceApproveRequestSchema = z.object({
  expectedUpdatedAt: z.string().min(1),
  vendorName: z.string().min(1).optional(),
  totalAmount: z.number().optional(),
  invoiceNumber: z.string().optional(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const DocumentOcrJobSchema = z.object({
  imagePath: z.string().min(1),
  source: z.enum(['telegram', 'whatsapp', 'pwa']),
  createdByUserId: z.string().uuid().optional(),
});

export type ConfidenceScore = z.infer<typeof ConfidenceScoreSchema>;
export type TaxType = z.infer<typeof TaxTypeSchema>;
export type DocumentType = z.infer<typeof DocumentTypeSchema>;
export type LineItem = z.infer<typeof LineItemSchema>;
export type ExtractedInvoice = z.infer<typeof ExtractedInvoiceSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type InvoiceRecord = z.infer<typeof InvoiceRecordSchema>;
export type CreateInvoiceWithOutbox = z.infer<typeof CreateInvoiceWithOutboxSchema>;
export type InvoiceApproveRequest = z.infer<typeof InvoiceApproveRequestSchema>;
export type DocumentOcrJob = z.infer<typeof DocumentOcrJobSchema>;
