import { z } from 'zod';

/** W8/W14/W15 dashboard. Counts come from Postgres / env — never a fabricated percent. */
export const GatesDashboardSchema = z.object({
  distillation: z.object({
    verifiedSamples: z.number().int().nonnegative(),
    unverifiedQueue: z.number().int().nonnegative(),
    minTrainingSamples: z.number().int().positive(),
    goldenSet: z.object({
      path: z.string(),
      loaded: z.boolean(),
      caseCount: z.number().int().nonnegative(),
    }),
    modelTier: z.enum(['bootstrap', 'mixed', 'distilled']),
    modelRouter: z.string().min(1),
    modelVision: z.string().min(1),
  }),
  weakAi: z.object({
    enabled: z.boolean(),
    templateMatchingEnabled: z.boolean(),
    shadowTotal: z.number().int().nonnegative(),
    shadowLabelled: z.number().int().nonnegative(),
    shadowCorrect: z.number().int().nonnegative(),
    shadowAccuracy: z.number().min(0).max(1).nullable(),
    shadowSamplesRequired: z.number().int().positive(),
    minConfidence: z.number().min(0).max(1),
    layoutTemplateCount: z.number().int().nonnegative(),
    layoutTemplatesActive: z.number().int().nonnegative(),
    /** True only as evidence. The PWA must not flip WEAK_AI_ENABLED. */
    shadowEvidenceMeetsGate: z.boolean(),
  }),
  integrity: z.object({
    stagedInvoices: z.number().int().nonnegative(),
    pendingInvoices: z.number().int().nonnegative(),
    unknownTaxType: z.number().int().nonnegative(),
    intakeFailures: z.number().int().nonnegative(),
    zeroTaxBlocked: z.number().int().nonnegative(),
  }),
});

export function shadowEvidenceMeetsGate(input: {
  labelled: number;
  correct: number;
  required: number;
  minAccuracy: number;
  enabled: boolean;
}): { accuracy: number | null; meets: boolean } {
  if (input.labelled <= 0) return { accuracy: null, meets: false };
  const accuracy = input.correct / input.labelled;
  const meets =
    !input.enabled &&
    input.labelled >= input.required &&
    accuracy >= input.minAccuracy;
  return { accuracy, meets };
}

export type GatesDashboard = z.infer<typeof GatesDashboardSchema>;
