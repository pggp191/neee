import { z } from 'zod';

export const ReconciliationFindingKindSchema = z.enum([
  'MISSING_LEDGER_ENTRY',
  'AMOUNT_MISMATCH',
  'DUPLICATE_SUSPECT',
  'DATE_DRIFT',
]);

export const ReconciliationFindingSchema = z.object({
  kind: ReconciliationFindingKindSchema,
  invoiceIds: z.array(z.string().uuid()),
  ledgerNames: z.array(z.string()).default([]),
  // Differences are computed in TypeScript from the supplied rows and echoed here.
  // Jarvis explains them; it does not calculate them.
  statedDifference: z.number().nullable(),
  narrative: z.string().min(1),
  confidence: z.number().min(0).max(1),
});

export const ReconciliationRequestSchema = z.object({
  invoiceIds: z.array(z.string().uuid()).max(50).optional(),
});

export const ReconciliationRowSchema = z.object({
  invoiceId: z.string().uuid(),
  vendorName: z.string(),
  invoiceTotal: z.number(),
  ledgerName: z.string().nullable().optional(),
  ledgerBalance: z.number().nullable().optional(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const ReconciliationReportSchema = z.object({
  requestedBy: z.string().uuid(),
  rowsExamined: z.number().int().nonnegative(),
  findings: z.array(ReconciliationFindingSchema),
  generatedAt: z.coerce.date(),
});

export type ReconciliationRequest = z.infer<typeof ReconciliationRequestSchema>;
export type ReconciliationFindingKind = z.infer<typeof ReconciliationFindingKindSchema>;
export type ReconciliationFinding = z.infer<typeof ReconciliationFindingSchema>;
export type ReconciliationRow = z.infer<typeof ReconciliationRowSchema>;
export type ReconciliationReport = z.infer<typeof ReconciliationReportSchema>;
