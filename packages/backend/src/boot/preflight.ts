import { readFileSync } from 'node:fs';
import { and, eq, isNull } from 'drizzle-orm';
import { WorkstationHealthSchema, type WorkstationHealth } from '@gwen/shared';
import { env } from '../config/env.js';
import { db, queryClient } from '../db/client.js';
import { outboxEvents } from '../db/schema.js';
import { getReadonlySql } from '../db/readonly.js';
import { gwenP1Queue, gwenP2Queue, redisConnection } from '../queue/model_affinity.js';
import { bootstrapOllamaLoadedModelsLoud, getAffinitySnapshot } from '../queue/affinity.js';
import { GREY_READABLE_TABLES } from '../sql_guard/allowlist.js';
import {
  escapeMarkdown,
  fetchTelegramWebhookInfo,
  sendDirectTelegramAlert,
  telegramDispatchReady,
  telegramWebhookReady,
} from '../telegram/bot_api.js';
import {
  BOOT_FORBIDDEN_READ_TABLES,
  DRIZZLE_JOURNAL_PATH,
  collectFatalReasons,
  collectLoudReasons,
  drizzleJournalTagCount,
  evaluateTelegramWebhookInfo,
  interpretReadonlyProbe,
  migrationsAreCurrent,
  missingOllamaTags,
  onnxWeightsPresent,
  queueDepthFromCounts,
  requiredOllamaTags,
  whisperFilesPresent,
  type BootCheck,
  type TableProbeOutcome,
} from './preflight_rules.js';

export {
  BOOT_FORBIDDEN_READ_TABLES,
  collectFatalReasons,
  collectLoudReasons,
  drizzleJournalTagCount,
  evaluateTelegramWebhookInfo,
  interpretReadonlyProbe,
  migrationsAreCurrent,
  missingOllamaTags,
  onnxWeightsPresent,
  queueDepthFromCounts,
  requiredOllamaTags,
  whisperFilesPresent,
};
export type { BootCheck, TableProbeOutcome };

function pgCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  if ('code' in err && typeof (err as { code: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return '';
}

async function probeSelect(sql: ReturnType<typeof getReadonlySql>, table: string): Promise<TableProbeOutcome> {
  if (!/^[a-z_]+$/.test(table)) return 'error';
  try {
    await sql.unsafe(`SELECT 1 FROM ${table} LIMIT 1`);
    return 'ok';
  } catch (err) {
    return pgCode(err) === '42501' ? 'denied' : 'error';
  }
}

async function probeReadonlyRole(): Promise<{
  skipped: boolean;
  ok: boolean;
  blocker: string | null;
}> {
  if (!env.DATABASE_URL_READONLY) {
    return { skipped: true, ok: true, blocker: 'DATABASE_URL_READONLY unset; Grey returns 503' };
  }
  const sql = getReadonlySql();
  let writeSucceeded = false;
  try {
    await sql.begin(async (tx) => {
      await tx`
        INSERT INTO audit_logs (id, action, actor, entity_id, metadata)
        VALUES (gen_random_uuid(), 'BOOT_READONLY_PROBE', 'boot', gen_random_uuid(), '{}'::jsonb)
      `;
      throw new Error('READONLY_WRITE_SUCCEEDED');
    });
    writeSucceeded = true;
  } catch (err) {
    writeSucceeded = err instanceof Error && err.message === 'READONLY_WRITE_SUCCEEDED';
  }

  const allowlist = await Promise.all(
    GREY_READABLE_TABLES.map(async (table) => ({
      table,
      outcome: await probeSelect(sql, table),
    })),
  );
  const forbidden = await Promise.all(
    BOOT_FORBIDDEN_READ_TABLES.map(async (table) => ({
      table,
      outcome: await probeSelect(sql, table),
    })),
  );
  const verdict = interpretReadonlyProbe({ writeSucceeded, allowlist, forbidden });
  if (verdict.ok) return { skipped: false, ok: true, blocker: null };
  return { skipped: false, ok: false, blocker: verdict.reason };
}

type OllamaTagsResponse = { models?: Array<{ name?: string; model?: string }> };

async function probeOllama(): Promise<{ ok: boolean; blocker: string | null }> {
  if (!env.BOOT_CHECK_OLLAMA) return { ok: true, blocker: null };
  const required = requiredOllamaTags({
    tier: env.MODEL_TIER,
    router: env.MODEL_ROUTER,
    vision: env.MODEL_VISION,
    coder: env.MODEL_CODER,
    auditor: env.MODEL_AUDITOR,
    langSlm: env.MODEL_LANG_SLM,
  });
  try {
    const res = await fetch(`${env.OLLAMA_BASE_URL.replace(/\/$/, '')}/api/tags`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ok: false, blocker: `Ollama /api/tags HTTP ${res.status}` };
    const body = (await res.json()) as OllamaTagsResponse;
    const installed = (body.models ?? [])
      .map((row) => row.name ?? row.model ?? '')
      .filter((name) => name.length > 0);
    const missing = missingOllamaTags(installed, required);
    if (missing.length > 0) {
      return { ok: false, blocker: `Ollama missing pinned tags: ${missing.join(', ')}` };
    }
    return { ok: true, blocker: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Ollama unreachable';
    return { ok: false, blocker: message };
  }
}

async function probeWebhookLive(): Promise<{ ok: boolean; blocker: string | null }> {
  if (!env.BOOT_CHECK_TELEGRAM_WEBHOOK) return { ok: true, blocker: null };
  const config = telegramWebhookReady();
  const dispatch = telegramDispatchReady();
  if (!config.ok) return { ok: false, blocker: config.reason };
  if (!dispatch.ok) return { ok: false, blocker: dispatch.reason };
  const live = await fetchTelegramWebhookInfo();
  if (!live.ok) return { ok: false, blocker: live.reason };
  const verdict = evaluateTelegramWebhookInfo({
    expectedUrl: env.TELEGRAM_WEBHOOK_URL,
    liveUrl: live.info.url,
    lastErrorDate: live.info.lastErrorDate,
    pendingUpdateCount: live.info.pendingUpdateCount,
    nowSec: Math.floor(Date.now() / 1000),
  });
  return verdict.ok ? { ok: true, blocker: null } : { ok: false, blocker: verdict.reason };
}

export type WorkstationSnapshot = {
  postgresOk: boolean;
  redisOk: boolean;
  vectorOk: boolean;
  migrationsCurrent: boolean;
  clockSkewMs: number;
  unalertedDeadLetters: number;
  p1QueueDepth: number;
  p2QueueDepth: number;
  readonly: { skipped: boolean; ok: boolean; blocker: string | null };
  ollama: { ok: boolean; blocker: string | null };
  whisper: { ok: true } | { ok: false; reason: string };
  onnx: { ok: true } | { ok: false; reason: string };
  webhookLive: { ok: boolean; blocker: string | null };
};

export async function collectWorkstationSnapshot(): Promise<WorkstationSnapshot> {
  let postgresOk = false;
  let clockSkewMs = Number.POSITIVE_INFINITY;
  let vectorOk = false;
  let appliedMigrations = 0;

  try {
    const pgRows = await queryClient<{ pg_ms: string }[]>`
      SELECT (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint AS pg_ms
    `;
    const pgMs = Number(pgRows[0]?.pg_ms ?? 0);
    postgresOk = Number.isFinite(pgMs);
    clockSkewMs = postgresOk ? Math.abs(Date.now() - pgMs) : Number.POSITIVE_INFINITY;
  } catch {
    postgresOk = false;
  }

  if (postgresOk) {
    try {
      const ext = await queryClient<{ extname: string }[]>`
        SELECT extname FROM pg_extension WHERE extname = 'vector'
      `;
      vectorOk = ext.length > 0;
    } catch {
      vectorOk = false;
    }
    try {
      const applied = await queryClient<{ n: string }[]>`
        SELECT COUNT(*)::text AS n FROM drizzle.__drizzle_migrations
      `;
      appliedMigrations = Number(applied[0]?.n ?? 0);
    } catch {
      appliedMigrations = 0;
    }
  }

  let journalCount = 0;
  try {
    journalCount = drizzleJournalTagCount(readFileSync(DRIZZLE_JOURNAL_PATH, 'utf8'));
  } catch {
    journalCount = 0;
  }

  let redisOk = false;
  try {
    redisOk = (await redisConnection.ping()) === 'PONG';
  } catch {
    redisOk = false;
  }

  let unalertedDeadLetters = 0;
  if (postgresOk) {
    try {
      const deadLetter = await db
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(and(eq(outboxEvents.status, 'failed'), isNull(outboxEvents.alertedAt)));
      unalertedDeadLetters = deadLetter.length;
    } catch {
      unalertedDeadLetters = 0;
    }
  }

  let p1QueueDepth = 0;
  let p2QueueDepth = 0;
  if (redisOk) {
    try {
      const [p1, p2] = await Promise.all([
        gwenP1Queue.getJobCounts('wait', 'waiting', 'active', 'delayed', 'paused'),
        gwenP2Queue.getJobCounts('wait', 'waiting', 'active', 'delayed', 'paused'),
      ]);
      p1QueueDepth = queueDepthFromCounts(p1);
      p2QueueDepth = queueDepthFromCounts(p2);
    } catch {
      p1QueueDepth = 0;
      p2QueueDepth = 0;
    }
  }

  const readonly = postgresOk
    ? await probeReadonlyRole()
    : { skipped: !env.DATABASE_URL_READONLY, ok: false, blocker: 'Postgres unreachable' };

  return {
    postgresOk,
    redisOk,
    vectorOk,
    migrationsCurrent: migrationsAreCurrent(journalCount, appliedMigrations),
    clockSkewMs: Number.isFinite(clockSkewMs) ? clockSkewMs : Number.POSITIVE_INFINITY,
    unalertedDeadLetters,
    p1QueueDepth,
    p2QueueDepth,
    readonly,
    ollama: await probeOllama(),
    whisper: whisperFilesPresent(env.WHISPER_BIN_PATH, env.WHISPER_MODEL_PATH),
    onnx: onnxWeightsPresent(env.ONNX_MODEL_PATH),
    webhookLive: await probeWebhookLive(),
  };
}

export function snapshotToHealth(snapshot: WorkstationSnapshot, now = new Date()): WorkstationHealth {
  const dispatch = telegramDispatchReady();
  const webhook = telegramWebhookReady();
  const clockOk = snapshot.clockSkewMs < env.CLOCK_SKEW_WARN_MS;
  const readonlyOk = snapshot.readonly.skipped || snapshot.readonly.ok;
  const fatalOk =
    snapshot.postgresOk &&
    snapshot.redisOk &&
    snapshot.vectorOk &&
    snapshot.migrationsCurrent &&
    readonlyOk;
  const loudOk =
    clockOk &&
    snapshot.ollama.ok &&
    snapshot.whisper.ok &&
    (snapshot.onnx.ok || !env.WEAK_AI_ENABLED) &&
    snapshot.webhookLive.ok;
  return WorkstationHealthSchema.parse({
    status: fatalOk && loudOk ? 'ok' : 'degraded',
    timestamp: now.toISOString(),
    postgres: { ok: snapshot.postgresOk },
    redis: { ok: snapshot.redisOk },
    vector: { ok: snapshot.vectorOk },
    migrationsCurrent: snapshot.migrationsCurrent,
    clockSkewMs: Number.isFinite(snapshot.clockSkewMs) ? snapshot.clockSkewMs : -1,
    unalertedDeadLetters: snapshot.unalertedDeadLetters,
    p1QueueDepth: snapshot.p1QueueDepth,
    p2QueueDepth: snapshot.p2QueueDepth,
    affinity: getAffinitySnapshot(),
    telegramDispatchReady: dispatch.ok,
    telegramDispatchBlocker: dispatch.ok ? null : dispatch.reason,
    telegramWebhookReady: webhook.ok,
    telegramWebhookBlocker: webhook.ok ? null : webhook.reason,
    telegramWebhookLive: {
      ok: snapshot.webhookLive.ok,
      blocker: snapshot.webhookLive.blocker,
    },
    ollama: snapshot.ollama,
    whisper: {
      ok: snapshot.whisper.ok,
      blocker: snapshot.whisper.ok ? null : snapshot.whisper.reason,
    },
    onnx: {
      ok: snapshot.onnx.ok,
      blocker: snapshot.onnx.ok ? null : snapshot.onnx.reason,
    },
    readonly: {
      ok: snapshot.readonly.ok,
      skipped: snapshot.readonly.skipped,
      blocker: snapshot.readonly.blocker,
    },
  });
}

export function snapshotToBootChecks(snapshot: WorkstationSnapshot): BootCheck[] {
  const clockOk = snapshot.clockSkewMs < env.CLOCK_SKEW_WARN_MS;
  const readonlyFatal = !snapshot.readonly.skipped;
  return [
    {
      name: 'postgres',
      severity: 'fatal',
      ok: snapshot.postgresOk,
      reason: snapshot.postgresOk ? null : 'Postgres unreachable',
    },
    {
      name: 'redis',
      severity: 'fatal',
      ok: snapshot.redisOk,
      reason: snapshot.redisOk ? null : 'Redis PING failed',
    },
    {
      name: 'vector',
      severity: 'fatal',
      ok: snapshot.vectorOk,
      reason: snapshot.vectorOk ? null : 'Postgres vector extension missing',
    },
    {
      name: 'migrations',
      severity: 'fatal',
      ok: snapshot.migrationsCurrent,
      reason: snapshot.migrationsCurrent ? null : 'Pending Drizzle migrations',
    },
    {
      name: 'readonly',
      severity: readonlyFatal ? 'fatal' : 'loud',
      ok: snapshot.readonly.ok,
      reason: snapshot.readonly.ok
        ? snapshot.readonly.skipped
          ? snapshot.readonly.blocker
          : null
        : snapshot.readonly.blocker,
    },
    {
      name: 'clock',
      severity: 'loud',
      ok: clockOk,
      reason: clockOk ? null : `Postgres clock skew ${Math.round(snapshot.clockSkewMs)} ms`,
    },
    {
      name: 'telegram_webhook',
      severity: 'loud',
      ok: snapshot.webhookLive.ok,
      reason: snapshot.webhookLive.blocker,
    },
    {
      name: 'ollama',
      severity: 'loud',
      ok: snapshot.ollama.ok,
      reason: snapshot.ollama.blocker,
    },
    {
      name: 'whisper',
      severity: 'loud',
      ok: snapshot.whisper.ok,
      reason: snapshot.whisper.ok ? null : snapshot.whisper.reason,
    },
    {
      name: 'onnx',
      severity: 'loud',
      ok: snapshot.onnx.ok || !env.WEAK_AI_ENABLED,
      reason: snapshot.onnx.ok || !env.WEAK_AI_ENABLED ? null : snapshot.onnx.reason,
    },
    {
      name: 'ollama_loaded_models',
      severity: 'loud',
      ok: !bootstrapOllamaLoadedModelsLoud(env.MODEL_TIER, env.OLLAMA_MAX_LOADED_MODELS),
      reason: bootstrapOllamaLoadedModelsLoud(env.MODEL_TIER, env.OLLAMA_MAX_LOADED_MODELS),
    },
  ];
}

export async function loadWorkstationHealth(): Promise<WorkstationHealth> {
  return snapshotToHealth(await collectWorkstationSnapshot());
}

export class BootFatalError extends Error {
  constructor(public readonly reasons: string[]) {
    super(`Gwen boot refused: ${reasons.join('; ')}`);
    this.name = 'BootFatalError';
  }
}

export async function runBootPreflight(log?: {
  warn: (msg: string) => void;
  error: (msg: string) => void;
}): Promise<void> {
  const snapshot = await collectWorkstationSnapshot();
  const checks = snapshotToBootChecks(snapshot);
  const fatal = collectFatalReasons(checks);
  if (fatal.length > 0) {
    log?.error(fatal.join('; '));
    throw new BootFatalError(fatal);
  }
  const loud = collectLoudReasons(checks);
  if (loud.length === 0) return;
  const text = `Gwen boot warning (serving):\n${loud.map((line) => `- ${line}`).join('\n')}`;
  log?.warn(text);
  await sendDirectTelegramAlert(escapeMarkdown(text));
}
