import { z } from 'zod';
import { IngestLaneSchema } from './document.js';

export const IngestTraceStepSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(['queued', 'running', 'pass', 'fail']),
  detail: z.string().default(''),
  durationMs: z.number().nonnegative(),
});

export const IngestJobStatusSchema = z.object({
  jobId: z.string().min(1),
  state: z.enum(['waiting', 'active', 'completed', 'failed', 'unknown']),
  lane: IngestLaneSchema.optional(),
  steps: z.array(IngestTraceStepSchema),
  invoiceId: z.string().uuid().optional(),
  error: z.string().min(1).optional(),
});

export const IngestJobParamsSchema = z.object({
  jobId: z.string().min(1),
});

export type IngestTraceStep = z.infer<typeof IngestTraceStepSchema>;
export type IngestJobStatus = z.infer<typeof IngestJobStatusSchema>;
