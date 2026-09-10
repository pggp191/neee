import { z } from 'zod';

/** CLAUDE.md §6a. Changing a cap changes a safety property. */
export const STARK_EXEMPLAR_CAP = 2;
export const EXEMPLAR_MAX_AGE_DAYS = 90;
export const EXEMPLAR_ECHO_CONFIDENCE = 0.75;
export const LEDGER_RECALL_LIMIT = 3;
export const LEDGER_RECALL_MIN_COSINE = 0.8;

export const InjectedExemplarSchema = z.object({
  field: z.string().min(1),
  value: z.string().min(1),
  cropImagePath: z.string().min(1),
  createdAt: z.coerce.date(),
});

export const LedgerSuggestionSchema = z.object({
  ledgerName: z.string().min(1),
  vendorName: z.string().min(1),
  invoiceId: z.string().uuid(),
  score: z.number(),
});

export const LedgerSuggestionListSchema = z.object({
  suggestions: z.array(LedgerSuggestionSchema).max(LEDGER_RECALL_LIMIT),
});

export const ExemplarEchoResultSchema = z.object({
  echoed: z.boolean(),
  field: z.string().optional(),
});

export type InjectedExemplar = z.infer<typeof InjectedExemplarSchema>;
export type LedgerSuggestion = z.infer<typeof LedgerSuggestionSchema>;
export type LedgerSuggestionList = z.infer<typeof LedgerSuggestionListSchema>;
export type ExemplarEchoResult = z.infer<typeof ExemplarEchoResultSchema>;
