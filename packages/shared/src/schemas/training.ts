import { z } from 'zod';
import { ExtractedInvoiceSchema } from './document.js';

/** W15 review-queue row. Diff + source path only — never a password or phone. */
export const TrainingUnverifiedRowSchema = z.object({
  id: z.string().uuid(),
  invoiceId: z.string().uuid(),
  imagePath: z.string().min(1),
  modelRawOutput: z.unknown(),
  humanCorrectedOutput: z.unknown(),
  fieldDifferences: z.unknown(),
  editedByUserId: z.string().uuid(),
  editedByEmail: z.string().email(),
  editedByName: z.string().min(1),
  createdAt: z.coerce.date(),
});

export const TrainingUnverifiedListSchema = z.array(TrainingUnverifiedRowSchema);

export const TrainingVerifyParamsSchema = z.object({
  id: z.string().uuid(),
});

export const TrainingVerifyResultSchema = z.object({
  status: z.literal('verified'),
  id: z.string().uuid(),
});

export type TrainingUnverifiedRow = z.infer<typeof TrainingUnverifiedRowSchema>;
export type TrainingVerifyParams = z.infer<typeof TrainingVerifyParamsSchema>;
export type TrainingVerifyResult = z.infer<typeof TrainingVerifyResultSchema>;

/** File 08: a production freeze is >=50 hand-verified invoices, never the example fixture. */
export const GOLDEN_SET_MIN_SAMPLES = 50;

export const GOLDEN_SET_REQUIRED_KINDS = [
  'printed',
  'thermal',
  'handwritten',
  'multi-page',
] as const;

export const GoldenSampleKindSchema = z.enum([
  'printed',
  'thermal',
  'handwritten',
  'multi-page',
  'other',
]);

/**
 * One frozen eval row. `fixture: true` (or an id starting `fixture-`) is a shape stub.
 * It may be `--check`'d; it must never `--record-promotion`.
 * Human-corrected JSON often omits `currency`; INR is the only legal unit here.
 */
function withDefaultInr(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record.currency) return value;
  return { ...record, currency: { value: 'INR', confidence: 1 } };
}

export const GoldenSampleSchema = z
  .object({
    id: z.string().min(1),
    invoice_id: z.string().min(1).optional(),
    kind: GoldenSampleKindSchema,
    fixture: z.boolean().optional(),
    image_path: z.string().min(1).optional(),
    image_base64: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    expected: z.preprocess(withDefaultInr, ExtractedInvoiceSchema),
  })
  .refine((sample) => Boolean(sample.image_path || sample.image_base64), {
    message: 'Golden sample needs image_path or image_base64',
  });

export const GoldenSetInspectSchema = z.object({
  loaded: z.boolean(),
  caseCount: z.number().int().nonnegative(),
  fixture: z.boolean(),
  shapeReady: z.boolean(),
  promoteReady: z.boolean(),
  minCases: z.number().int().positive(),
  kinds: z.array(z.string()),
  blockers: z.array(z.string()),
  parseOk: z.boolean(),
});

export type GoldenSampleKind = z.infer<typeof GoldenSampleKindSchema>;
export type GoldenSample = z.infer<typeof GoldenSampleSchema>;
export type GoldenSetInspect = z.infer<typeof GoldenSetInspectSchema>;

export function isGoldenFixtureSample(sample: {
  id: string;
  fixture?: boolean;
}): boolean {
  return sample.fixture === true || sample.id.startsWith('fixture-');
}
