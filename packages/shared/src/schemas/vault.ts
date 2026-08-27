import { z } from 'zod';

export const VaultQueryKindSchema = z.enum([
  'LEDGER_BALANCE',
  'INVOICE_STATUS',
  'VENDOR_HISTORY',
  'CONTACT_POLICY',
  'APPROVED_TOTALS',
]);

export const VaultQuerySchema = z.object({
  kind: VaultQueryKindSchema,
  ledgerName: z.string().optional(),
  invoiceId: z.string().uuid().optional(),
  phoneNumber: z.string().optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Tally company identifier. Scopes knowledge_ledgers; not a users/invoices tenant. */
  companyId: z.string().trim().min(1).max(120).optional(),
  stateCode: z.string().regex(/^[0-9]{2}$/).optional(),
});

export const VaultResultSchema = z.object({
  kind: VaultQueryKindSchema,
  rows: z.array(z.record(z.unknown())),
  rowCount: z.number().int().nonnegative(),
  queriedAt: z.coerce.date(),
});

/** HTTP body is the query. Actor comes from the JWT, never the client. */
export const VaultQueryBodySchema = VaultQuerySchema;

const CLERK_VAULT_KINDS: ReadonlySet<VaultQueryKind> = new Set(['INVOICE_STATUS']);

export function vaultQueryFieldError(query: VaultQuery): string | null {
  switch (query.kind) {
    case 'LEDGER_BALANCE':
    case 'VENDOR_HISTORY':
      return query.ledgerName?.trim() ? null : 'ledgerName is required';
    case 'INVOICE_STATUS':
      return query.invoiceId ? null : 'invoiceId is required';
    case 'CONTACT_POLICY':
      return query.phoneNumber?.trim() ? null : 'phoneNumber is required';
    case 'APPROVED_TOTALS':
      return null;
    default:
      return 'Unknown vault query kind';
  }
}

/** Clerks may only ask invoice status of their own rows. Balances are admin. */
export function vaultQueryForbiddenForRole(
  kind: VaultQueryKind,
  role: 'admin' | 'clerk',
): string | null {
  if (role === 'admin') return null;
  if (CLERK_VAULT_KINDS.has(kind)) return null;
  return 'Clerks may only query INVOICE_STATUS for their own documents';
}

export function vaultPass2RowCount(result: VaultResult): boolean {
  return result.rowCount === result.rows.length;
}

export const TallySyncVoucherPayloadSchema = z.object({
  invoiceId: z.string().uuid(),
  voucherType: z.enum(['Purchase', 'Payment', 'Journal', 'Receipt']),
  ledgerName: z.string(),
  amount: z.number(),
  date: z.string(),
  narration: z.string(),
  voucherKey: z.string().uuid(),
  voucherNumber: z.string().optional(),
  financialYear: z.string().optional(),
  lineItems: z.array(
    z.object({
      itemLedger: z.string(),
      amount: z.number(),
      isDebit: z.boolean(),
    }),
  ),
});

/** Indian FY label, e.g. '2026-27'. Produced only by resolveFinancialYear(). */
export const FinancialYearSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, 'Must be in YYYY-YY format (e.g. 2026-27)');

export const ResolvedFinancialYearSchema = z.object({
  label: FinancialYearSchema,
  startYear: z.number().int(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type ResolvedFinancialYear = z.infer<typeof ResolvedFinancialYearSchema>;

/**
 * Indian financial year: 1 April - 31 March. Takes the DOCUMENT date, never now().
 * An invoice dated 2026-03-31 belongs to FY 2025-26 even when exported on 2026-04-02.
 */
export function resolveFinancialYear(isoDate: string): ResolvedFinancialYear {
  const [y, m] = isoDate.split('-').map(Number);
  const startYear = m >= 4 ? y : y - 1;
  return ResolvedFinancialYearSchema.parse({
    label: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    startYear,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
  });
}

export const ExportModeSchema = z.enum(['direct', 'download']);

export const ExportFormatSchema = z.enum(['TALLY_XML', 'CSV', 'JSON']);

export const ExportBatchRequestSchema = z.object({
  mode: ExportModeSchema,
  targetFormat: ExportFormatSchema.default('TALLY_XML'),
  invoiceIds: z.array(z.string().uuid()).optional(),
  financialYear: FinancialYearSchema.optional(),
});

export const ExportBatchPartitionSchema = z.object({
  financialYear: FinancialYearSchema,
  voucherCount: z.number().int().nonnegative(),
  totalAmount: z.number().nonnegative(),
  payload: z.string().optional(),
  filePath: z.string().optional(),
});

export const ExportBatchResultSchema = z.object({
  batchId: z.string().uuid(),
  mode: ExportModeSchema,
  targetFormat: ExportFormatSchema,
  voucherCount: z.number().int().nonnegative(),
  skippedExisting: z.array(z.string().uuid()).default([]),
  totalAmount: z.number().nonnegative(),
  partitions: z.array(ExportBatchPartitionSchema).min(1),
});

export const GeneratedQueryRequestSchema = z.object({
  question: z.string().min(1).max(2000),
  requestedBy: z.string().uuid(),
});

/** HTTP body. `requestedBy` is the JWT `sub`, never a client-supplied actor. */
export const GeneratedQueryBodySchema = z.object({
  question: z.string().min(1).max(2000),
});

export const GeneratedQueryResultSchema = z.object({
  question: z.string(),
  sql: z.string(),
  accepted: z.boolean(),
  rejectionReason: z.string().nullable(),
  rows: z.array(z.record(z.unknown())).default([]),
  rowCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  executedAt: z.coerce.date().nullable(),
});

export type VaultQueryKind = z.infer<typeof VaultQueryKindSchema>;
export type VaultQuery = z.infer<typeof VaultQuerySchema>;
export type VaultQueryBody = z.infer<typeof VaultQueryBodySchema>;
export type VaultResult = z.infer<typeof VaultResultSchema>;
export type TallySyncVoucherPayload = z.infer<typeof TallySyncVoucherPayloadSchema>;
export type ExportMode = z.infer<typeof ExportModeSchema>;
export type ExportFormat = z.infer<typeof ExportFormatSchema>;
export type FinancialYear = z.infer<typeof FinancialYearSchema>;
export type ExportBatchPartition = z.infer<typeof ExportBatchPartitionSchema>;
export type ExportBatchRequest = z.infer<typeof ExportBatchRequestSchema>;
export type ExportBatchResult = z.infer<typeof ExportBatchResultSchema>;
export type GeneratedQueryRequest = z.infer<typeof GeneratedQueryRequestSchema>;
export type GeneratedQueryBody = z.infer<typeof GeneratedQueryBodySchema>;
export type GeneratedQueryResult = z.infer<typeof GeneratedQueryResultSchema>;
