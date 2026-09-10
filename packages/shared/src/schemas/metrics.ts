import { z } from 'zod';

/** In-process samples for affinity-window tuning. Not a public Prometheus scrape. */
export const METRICS_HISTORY_CAP = 120;

export const QueueLaneNameSchema = z.enum(['p1', 'p2']);

export const QueueLaneLatencySchema = z.object({
  count: z.number().int().nonnegative(),
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
});

export const QueueMetricsSampleSchema = z.object({
  atMs: z.number().int().nonnegative(),
  lane: QueueLaneNameSchema,
  durationMs: z.number().nonnegative(),
  p1Depth: z.number().int().nonnegative(),
  p2Depth: z.number().int().nonnegative(),
  swaps: z.number().int().nonnegative(),
  jobs: z.number().int().nonnegative(),
});

export const QueueMetricsHistorySchema = z.object({
  windowCap: z.number().int().positive(),
  sampleCount: z.number().int().nonnegative(),
  swaps: z.number().int().nonnegative(),
  jobs: z.number().int().nonnegative(),
  swapsPerJob: z.number().nonnegative(),
  p1: QueueLaneLatencySchema,
  p2: QueueLaneLatencySchema,
  recent: z.array(QueueMetricsSampleSchema),
});

export type QueueLaneName = z.infer<typeof QueueLaneNameSchema>;
export type QueueLaneLatency = z.infer<typeof QueueLaneLatencySchema>;
export type QueueMetricsSample = z.infer<typeof QueueMetricsSampleSchema>;
export type QueueMetricsHistory = z.infer<typeof QueueMetricsHistorySchema>;
