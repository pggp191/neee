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
      fixture: z.boolean(),
      shapeReady: z.boolean(),
      promoteReady: z.boolean(),
      minCases: z.number().int().positive(),
      kinds: z.array(z.string()),
      blockers: z.array(z.string()),
    }),
    modelTier: z.enum(['bootstrap', 'mixed', 'distilled']),
    modelRouter: z.string().min(1),
    modelVision: z.string().min(1),
    modelCoder: z.string().min(1),
    modelReasoning: z.string().min(1),
    modelRouterSlm: z.string().min(1),
    modelVisionSlm: z.string().min(1),
    modelLangSlm: z.string().min(1),
  }),
  /** Workstation paths and peers from env.ts. Display only — the PWA never writes .env. */
  runtime: z.object({
    ollamaBaseUrl: z.string().min(1),
    pwaOrigin: z.string().min(1),
    mediaStoragePath: z.string().min(1),
    whatsappAuthDir: z.string().min(1),
    onnxModelPath: z.string().min(1),
    whisperBinPath: z.string().min(1),
    whisperModelPath: z.string().min(1),
    tallyPeer: z.string().min(1),
    tallySyncEnabled: z.boolean(),
    modelAffinityMaxWaitMs: z.number().int().positive(),
    ollamaMaxLoadedModels: z.number().int().positive(),
    gpuSlots: z.number().int().positive(),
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
  /** Rolling P1/P2 latency + swap count. Tuning signal — not a Tally or WhatsApp switch. */
  queueMetrics: z.object({
    sampleCount: z.number().int().nonnegative(),
    windowCap: z.number().int().positive(),
    swaps: z.number().int().nonnegative(),
    jobs: z.number().int().nonnegative(),
    swapsPerJob: z.number().nonnegative(),
    p1: z.object({
      count: z.number().int().nonnegative(),
      p50Ms: z.number().nonnegative(),
      p95Ms: z.number().nonnegative(),
    }),
    p2: z.object({
      count: z.number().int().nonnegative(),
      p50Ms: z.number().nonnegative(),
      p95Ms: z.number().nonnegative(),
    }),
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

const HealthDepSchema = z.object({
  ok: z.boolean(),
  blocker: z.string().nullable(),
});

/** Public /health snapshot. Never includes tokens, DB URLs, or JWT secrets. */
export const WorkstationHealthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  timestamp: z.string().min(1),
  postgres: z.object({ ok: z.boolean() }),
  redis: z.object({ ok: z.boolean() }),
  vector: z.object({ ok: z.boolean() }),
  migrationsCurrent: z.boolean(),
  clockSkewMs: z.number(),
  unalertedDeadLetters: z.number().int().nonnegative(),
  p1QueueDepth: z.number().int().nonnegative(),
  p2QueueDepth: z.number().int().nonnegative(),
  affinity: z.object({
    loadedModel: z.string().nullable(),
    waiting: z.number().int().nonnegative(),
    inFlight: z.number().int().nonnegative(),
    swaps: z.number().int().nonnegative(),
    jobs: z.number().int().nonnegative(),
    gpuSlots: z.number().int().positive(),
  }),
  telegramDispatchReady: z.boolean(),
  telegramDispatchBlocker: z.string().nullable(),
  telegramWebhookReady: z.boolean(),
  telegramWebhookBlocker: z.string().nullable(),
  telegramWebhookLive: HealthDepSchema,
  ollama: HealthDepSchema,
  whisper: HealthDepSchema,
  onnx: HealthDepSchema,
  readonly: z.object({
    ok: z.boolean(),
    skipped: z.boolean(),
    blocker: z.string().nullable(),
  }),
});

export type WorkstationHealth = z.infer<typeof WorkstationHealthSchema>;
