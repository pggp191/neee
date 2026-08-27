import { z } from 'zod';

export const LanguageModeSchema = z.enum([
  'english_standard',
  'hinglish_conversational',
  'hindi_formal',
]);

export const CompositionRequestSchema = z.object({
  invoiceId: z.string().uuid(),
  brief: z.string().trim().min(1).max(4000),
  locale: LanguageModeSchema,
});

export const CompositionResultSchema = z.object({
  invoiceId: z.string().uuid(),
  vendorName: z.string().min(1),
  groundedAmount: z.number().nonnegative(),
  groundedAmountInr: z.string().min(1),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string(),
  taxType: z.string(),
  phinDraft: z.string().min(1),
  output: z.string().min(1),
  locale: LanguageModeSchema,
});

export type LanguageMode = z.infer<typeof LanguageModeSchema>;
export type CompositionRequest = z.infer<typeof CompositionRequestSchema>;
export type CompositionResult = z.infer<typeof CompositionResultSchema>;
