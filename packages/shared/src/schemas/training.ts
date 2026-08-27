import { z } from 'zod';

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
