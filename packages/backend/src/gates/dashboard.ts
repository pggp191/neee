import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, eq, sql } from 'drizzle-orm';
import { GatesDashboardSchema, shadowEvidenceMeetsGate, type GatesDashboard } from '@gwen/shared';
import { env } from '../config/env.js';
import { getAffinitySnapshot, gpuSlotsForTier } from '../queue/affinity.js';
import { queueMetricsForGates } from '../queue/metrics_ring.js';
import { inspectGoldenSetFile } from '../training/golden_set.js';
import { db } from '../db/client.js';
import {
  auditLogs,
  invoices,
  layoutTemplates,
  modelTrainingDataset,
  weakAiDecisions,
} from '../db/schema.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../');

function goldenSetStats() {
  const absPath = resolve(repoRoot, env.GOLDEN_SET_PATH);
  const inspect = inspectGoldenSetFile(absPath, env.GOLDEN_SET_MIN_SAMPLES);
  return {
    path: env.GOLDEN_SET_PATH,
    loaded: inspect.loaded,
    caseCount: inspect.caseCount,
    fixture: inspect.fixture,
    shapeReady: inspect.shapeReady,
    promoteReady: inspect.promoteReady,
    minCases: inspect.minCases,
    kinds: inspect.kinds,
    blockers: inspect.blockers,
  };
}

function asCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export async function loadGatesDashboard(): Promise<GatesDashboard> {
  const [
    verified,
    unverified,
    staged,
    pending,
    unknownTax,
    intakeFails,
    zeroTax,
    shadow,
    templates,
    templatesActive,
  ] = await Promise.all([
    db
      .select({ n: count() })
      .from(modelTrainingDataset)
      .where(eq(modelTrainingDataset.isVerifiedForTraining, true)),
    db
      .select({ n: count() })
      .from(modelTrainingDataset)
      .where(eq(modelTrainingDataset.isVerifiedForTraining, false)),
    db.select({ n: count() }).from(invoices),
    db.select({ n: count() }).from(invoices).where(eq(invoices.status, 'pending')),
    db.select({ n: count() }).from(invoices).where(eq(invoices.taxType, 'UNKNOWN')),
    db
      .select({ n: count() })
      .from(auditLogs)
      .where(
        sql`${auditLogs.action} IN ('W1_INTAKE_FAILED', 'W1_CPU_INTAKE_FAILED', 'W1_TOTAL_MISMATCH', 'W1_PDF_HITL', 'W1_PDF_INSPECT_FAILED')`,
      ),
    db
      .select({ n: count() })
      .from(auditLogs)
      .where(sql`${auditLogs.metadata}::text ILIKE '%ZERO_TAX%'`),
    db
      .select({
        total: count(),
        labelled: sql<number>`count(*) FILTER (WHERE ${weakAiDecisions.wasCorrect} IS NOT NULL)`,
        correct: sql<number>`count(*) FILTER (WHERE ${weakAiDecisions.wasCorrect} = true)`,
      })
      .from(weakAiDecisions),
    db.select({ n: count() }).from(layoutTemplates),
    db.select({ n: count() }).from(layoutTemplates).where(eq(layoutTemplates.isActive, true)),
  ]);

  const labelled = asCount(shadow[0]?.labelled);
  const correct = asCount(shadow[0]?.correct);
  const gate = shadowEvidenceMeetsGate({
    labelled,
    correct,
    required: env.WEAK_AI_SHADOW_SAMPLES,
    minAccuracy: env.WEAK_AI_MIN_CONFIDENCE,
    enabled: env.WEAK_AI_ENABLED,
  });

  return GatesDashboardSchema.parse({
    distillation: {
      verifiedSamples: asCount(verified[0]?.n),
      unverifiedQueue: asCount(unverified[0]?.n),
      minTrainingSamples: env.MIN_TRAINING_SAMPLES,
      goldenSet: goldenSetStats(),
      modelTier: env.MODEL_TIER,
      modelRouter: env.MODEL_ROUTER,
      modelVision: env.MODEL_VISION,
      modelCoder: env.MODEL_CODER,
      modelReasoning: env.MODEL_AUDITOR,
      modelRouterSlm: env.MODEL_ROUTER_SLM,
      modelVisionSlm: env.MODEL_VISION_SLM,
      modelLangSlm: env.MODEL_LANG_SLM,
    },
    runtime: {
      ollamaBaseUrl: env.OLLAMA_BASE_URL,
      pwaOrigin: env.PWA_ORIGIN,
      mediaStoragePath: env.MEDIA_STORAGE_PATH,
      whatsappAuthDir: env.WHATSAPP_AUTH_DIR,
      onnxModelPath: env.ONNX_MODEL_PATH,
      whisperBinPath: env.WHISPER_BIN_PATH,
      whisperModelPath: env.WHISPER_MODEL_PATH,
      tallyPeer: `${env.TALLY_HOST}:${env.TALLY_PORT}`,
      tallySyncEnabled: env.TALLY_SYNC_ENABLED,
      modelAffinityMaxWaitMs: env.MODEL_AFFINITY_MAX_WAIT_MS,
      ollamaMaxLoadedModels: env.OLLAMA_MAX_LOADED_MODELS,
      gpuSlots: gpuSlotsForTier(env.MODEL_TIER, env.OLLAMA_MAX_LOADED_MODELS),
    },
    weakAi: {
      enabled: env.WEAK_AI_ENABLED,
      templateMatchingEnabled: env.TEMPLATE_MATCHING_ENABLED,
      shadowTotal: asCount(shadow[0]?.total),
      shadowLabelled: labelled,
      shadowCorrect: correct,
      shadowAccuracy: gate.accuracy,
      shadowSamplesRequired: env.WEAK_AI_SHADOW_SAMPLES,
      minConfidence: env.WEAK_AI_MIN_CONFIDENCE,
      layoutTemplateCount: asCount(templates[0]?.n),
      layoutTemplatesActive: asCount(templatesActive[0]?.n),
      shadowEvidenceMeetsGate: gate.meets,
    },
    queueMetrics: queueMetricsForGates(getAffinitySnapshot()),
    integrity: {
      stagedInvoices: asCount(staged[0]?.n),
      pendingInvoices: asCount(pending[0]?.n),
      unknownTaxType: asCount(unknownTax[0]?.n),
      intakeFailures: asCount(intakeFails[0]?.n),
      zeroTaxBlocked: asCount(zeroTax[0]?.n),
    },
  });
}
