import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { desc, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { AgentNameSchema, SpecialistAgentSchema } from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { stripThinkBlocks } from '../utils/ollama.js';

export const TRACE_ACTION = 'AGENT_HOP_RECORDED';
export const MAX_TRACES = 1000;
export const MAX_IN_MEMORY_TRACES = MAX_TRACES;
export const PASS1_OUTPUT_MAX_CHARS = 2000;

export const TraceStatusSchema = z.enum([
  'IN_PROGRESS',
  'COMPLETED',
  'FAILED',
  'HOP_LIMIT',
  'ESCALATED',
]);

export const HopPass2FilterSchema = z.enum(['pass2_ok', 'pass2_failed', 'retried']);

export const VramResidencySchema = z.object({
  modelTier: z.enum(['bootstrap', 'mixed', 'distilled']),
  maxLoadedModels: z.number().int().positive(),
  assumedResident: z.string().min(1),
});

export const Pass2ValidationMetadataSchema = z.object({
  valid: z.boolean(),
  reason: z.string().optional(),
  retried: z.boolean(),
});

export const TraceHopRecordSchema = z.object({
  hopId: z.string().uuid(),
  hopIndex: z.number().int().min(0),
  agentName: z.string().min(1),
  action: z.string().min(1),
  prompt: z.unknown(),
  output: z.unknown(),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  latencyMs: z.number().nonnegative(),
  vramResidency: VramResidencySchema,
  pass2: Pass2ValidationMetadataSchema,
  timestamp: z.coerce.date(),
});

export const AgentTraceSchema = z.object({
  traceId: z.string().uuid(),
  turnId: z.string().uuid(),
  jobId: z.string().uuid(),
  entityId: z.string().nullable(),
  status: TraceStatusSchema,
  startedAt: z.coerce.date(),
  durationMs: z.number().nonnegative(),
  error: z.string().optional(),
  hops: z.array(TraceHopRecordSchema),
});

export const TraceFilterSchema = z.object({
  turnId: z.string().uuid().optional(),
  traceId: z.string().uuid().optional(),
  jobId: z.string().uuid().optional(),
  entityId: z.string().min(1).max(120).optional(),
  agent: AgentNameSchema.optional(),
  status: z.union([TraceStatusSchema, HopPass2FilterSchema]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const TraceListResponseSchema = z.object({
  traces: z.array(AgentTraceSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

export const SpecialistUtilSchema = z.object({
  hops: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  retries: z.number().int().nonnegative(),
  averageLatencyMs: z.number().nonnegative(),
});

export const TraceStatsSchema = z.object({
  totalTraces: z.number().int().nonnegative(),
  totalExecutions: z.number().int().nonnegative(),
  totalHops: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  hopLimits: z.number().int().nonnegative(),
  escalated: z.number().int().nonnegative(),
  inProgress: z.number().int().nonnegative(),
  pass2Failures: z.number().int().nonnegative(),
  pass2Retries: z.number().int().nonnegative(),
  pass2FailureRate: z.number().min(0).max(1),
  pass2RetryRate: z.number().min(0).max(1),
  averageLatencyMs: z.number().nonnegative(),
  latencyMs: z.object({
    p50: z.number().nonnegative(),
    p95: z.number().nonnegative(),
    p99: z.number().nonnegative(),
  }),
  specialists: z.record(SpecialistUtilSchema),
});

/** @deprecated Use TraceFilterSchema */
export const TraceQuerySchema = TraceFilterSchema;
/** @deprecated Use TraceStatsSchema */
export const ObservabilityStatsSchema = TraceStatsSchema;
/** @deprecated Use TraceHopRecordSchema */
export const HopTraceSchema = TraceHopRecordSchema;
/** @deprecated Use AgentTraceSchema */
export const ExecutionTraceSchema = AgentTraceSchema;
export const Pass2TraceSchema = Pass2ValidationMetadataSchema;

export type TraceStatus = z.infer<typeof TraceStatusSchema>;
export type Pass2ValidationMetadata = z.infer<typeof Pass2ValidationMetadataSchema>;
export type TraceHopRecord = z.infer<typeof TraceHopRecordSchema>;
export type AgentTrace = z.infer<typeof AgentTraceSchema>;
export type TraceFilter = z.infer<typeof TraceFilterSchema>;
export type TraceStats = z.infer<typeof TraceStatsSchema>;
export type VramResidency = z.infer<typeof VramResidencySchema>;
export type HopTrace = TraceHopRecord;
export type ExecutionTrace = AgentTrace;
export type TraceQuery = TraceFilter;
export type TraceListResponse = z.infer<typeof TraceListResponseSchema>;
export type ObservabilityStats = TraceStats;

type TraceScope = {
  traceId: string;
  turnId: string;
  jobId: string;
  entityId: string | null;
};

const scopeStore = new AsyncLocalStorage<TraceScope>();
const byTraceId = new Map<string, AgentTrace>();
const byTurnId = new Map<string, AgentTrace>();
const byJobId = new Map<string, AgentTrace>();
const ring: (string | undefined)[] = new Array(MAX_TRACES);
let ringWrite = 0;
let ringCount = 0;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function currentVramResidency(): VramResidency {
  const maxLoadedModels =
    env.MODEL_TIER === 'distilled' ? 3 : env.MODEL_TIER === 'mixed' ? 2 : 1;
  return VramResidencySchema.parse({
    modelTier: env.MODEL_TIER,
    maxLoadedModels,
    assumedResident: env.MODEL_ROUTER,
  });
}

export function truncatePass1(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : safeJson(raw);
  return stripThinkBlocks(text).slice(0, PASS1_OUTPUT_MAX_CHARS);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function clipUnknown(value: unknown): unknown {
  if (typeof value === 'string') return truncatePass1(value);
  const text = safeJson(value);
  if (text.length <= PASS1_OUTPUT_MAX_CHARS) return value;
  return truncatePass1(text);
}

function evictTraceId(traceId: string): void {
  const trace = byTraceId.get(traceId);
  if (!trace) return;
  byTraceId.delete(traceId);
  if (byTurnId.get(trace.turnId)?.traceId === traceId) byTurnId.delete(trace.turnId);
  if (byJobId.get(trace.jobId)?.traceId === traceId) byJobId.delete(trace.jobId);
}

function insertTrace(trace: AgentTrace): void {
  const existingSlot = ring[ringWrite];
  if (existingSlot) evictTraceId(existingSlot);
  ring[ringWrite] = trace.traceId;
  ringWrite = (ringWrite + 1) % MAX_TRACES;
  if (ringCount < MAX_TRACES) ringCount += 1;
  byTraceId.set(trace.traceId, trace);
  byTurnId.set(trace.turnId, trace);
  byJobId.set(trace.jobId, trace);
}

function createTrace(input: {
  turnId: string;
  entityId: string | null;
  jobId: string;
}): AgentTrace {
  return {
    traceId: randomUUID(),
    turnId: input.turnId,
    jobId: input.jobId,
    entityId: input.entityId,
    status: 'IN_PROGRESS',
    startedAt: new Date(),
    durationMs: 0,
    hops: [],
  };
}

function statusFromError(err: unknown): { status: TraceStatus; error: string } {
  const error = err instanceof Error ? err.message : String(err);
  if (/\bHOP_LIMIT\b/.test(error)) return { status: 'HOP_LIMIT', error };
  if (/\bESCALAT/i.test(error)) return { status: 'ESCALATED', error };
  return { status: 'FAILED', error };
}

function statusFromResult(result: unknown): TraceStatus | null {
  if (!result || typeof result !== 'object') return null;
  const row = result as { error?: unknown };
  if (row.error === 'HOP_LIMIT') return 'HOP_LIMIT';
  return null;
}

export function currentTraceScope(): TraceScope | undefined {
  return scopeStore.getStore();
}

export function setActiveTraceStatus(status: TraceStatus, error?: string): void {
  const scope = scopeStore.getStore();
  if (!scope) return;
  const trace = byTraceId.get(scope.traceId);
  if (!trace) return;
  trace.status = status;
  if (error) trace.error = error;
}

export async function beginAgentTrace<T>(
  turnId: string,
  entityId: string | null,
  fn: () => Promise<T>,
  jobId?: string,
): Promise<T> {
  const resolvedJobId = jobId ?? turnId;
  const trace = createTrace({ turnId, entityId, jobId: resolvedJobId });
  insertTrace(trace);
  const started = Date.now();
  try {
    const result = await scopeStore.run(
      {
        traceId: trace.traceId,
        turnId,
        jobId: resolvedJobId,
        entityId,
      },
      fn,
    );
    if (trace.status === 'IN_PROGRESS') {
      const fromResult = statusFromResult(result);
      if (fromResult) trace.status = fromResult;
      else trace.status = 'COMPLETED';
    }
    return result;
  } catch (err) {
    const mapped = statusFromError(err);
    trace.status = mapped.status;
    trace.error = mapped.error;
    throw err;
  } finally {
    trace.durationMs = Date.now() - started;
  }
}

export function getTraceById(id: string): AgentTrace | undefined {
  return byTraceId.get(id) ?? byTurnId.get(id) ?? byJobId.get(id);
}

/** @deprecated Use getTraceById */
export function getTrace(id: string): AgentTrace | undefined {
  return getTraceById(id);
}

export function clearTraces(): void {
  byTraceId.clear();
  byTurnId.clear();
  byJobId.clear();
  ring.fill(undefined);
  ringWrite = 0;
  ringCount = 0;
}

/** @deprecated Use clearTraces */
export function resetTracesForTests(): void {
  clearTraces();
}

export async function recordHop(input: {
  agentName: z.infer<typeof AgentNameSchema> | z.infer<typeof SpecialistAgentSchema> | string;
  action: string;
  prompt: unknown;
  output: unknown;
  latencyMs: number;
  pass2: Pass2ValidationMetadata;
  turnId?: string;
}): Promise<TraceHopRecord> {
  const scope = scopeStore.getStore();
  const trace =
    (scope ? byTraceId.get(scope.traceId) : undefined) ??
    (input.turnId ? byTurnId.get(input.turnId) : undefined);

  const hop = TraceHopRecordSchema.parse({
    hopId: randomUUID(),
    hopIndex: trace?.hops.length ?? 0,
    agentName: String(input.agentName),
    action: input.action,
    prompt: clipUnknown(input.prompt),
    output: clipUnknown(input.output),
    promptTokens: estimateTokens(safeJson(input.prompt)),
    completionTokens: estimateTokens(truncatePass1(input.output)),
    latencyMs: input.latencyMs,
    vramResidency: currentVramResidency(),
    pass2: input.pass2,
    timestamp: new Date(),
  });

  if (!trace) return hop;

  trace.hops.push(hop);

  try {
    await db.insert(auditLogs).values({
      action: TRACE_ACTION,
      actor: hop.agentName,
      entityId: trace.entityId ?? trace.turnId,
      metadata: {
        jobId: trace.jobId,
        turnId: trace.turnId,
        traceId: trace.traceId,
        entityId: trace.entityId,
        hop,
      },
    });
  } catch {
    // Offline / benchmark: memory still holds the hop.
  }

  return hop;
}

function matchesFilter(trace: AgentTrace, query: TraceFilter): boolean {
  if (query.jobId && trace.jobId !== query.jobId && trace.turnId !== query.jobId && trace.traceId !== query.jobId) {
    return false;
  }
  if (query.turnId && trace.turnId !== query.turnId && trace.traceId !== query.turnId) return false;
  if (query.traceId && trace.traceId !== query.traceId && trace.turnId !== query.traceId) return false;
  if (query.entityId && trace.entityId !== query.entityId) return false;
  if (query.agent && !trace.hops.some((hop) => hop.agentName === query.agent)) return false;
  if (query.status === 'retried' && !trace.hops.some((hop) => hop.pass2.retried)) return false;
  if (query.status === 'pass2_failed' && !trace.hops.some((hop) => !hop.pass2.valid)) return false;
  if (query.status === 'pass2_ok' && (trace.hops.length === 0 || trace.hops.some((hop) => !hop.pass2.valid))) {
    return false;
  }
  if (
    query.status &&
    TraceStatusSchema.safeParse(query.status).success &&
    trace.status !== query.status
  ) {
    return false;
  }
  return true;
}

function pageTraces(query: TraceFilter): { traces: AgentTrace[]; total: number } {
  const parsed = TraceFilterSchema.parse(query);
  const rows = [...byTraceId.values()]
    .filter((trace) => matchesFilter(trace, parsed))
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  return {
    traces: rows.slice(parsed.offset, parsed.offset + parsed.limit),
    total: rows.length,
  };
}

export function listTracesFromMemory(query: TraceFilter): AgentTrace[] {
  return pageTraces(query).traces;
}

export function getTraces(filter?: TraceFilter | unknown): TraceListResponse {
  const parsed = TraceFilterSchema.safeParse(filter ?? {});
  if (!parsed.success) {
    return { traces: [], total: 0, limit: 50, offset: 0, hasMore: false };
  }
  const page = pageTraces(parsed.data);
  return TraceListResponseSchema.parse({
    traces: page.traces,
    total: page.total,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
    hasMore: parsed.data.offset + page.traces.length < page.total,
  });
}

function hopFromMetadata(metadata: unknown): TraceHopRecord | null {
  if (!metadata || typeof metadata !== 'object' || !('hop' in metadata)) return null;
  const parsed = TraceHopRecordSchema.safeParse((metadata as { hop: unknown }).hop);
  return parsed.success ? parsed.data : null;
}

async function loadDurableTraces(): Promise<AgentTrace[]> {
  let durable: { entityId: string | null; metadata: unknown; createdAt: Date }[] = [];
  try {
    durable = await db
      .select({
        entityId: auditLogs.entityId,
        metadata: auditLogs.metadata,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .where(inArray(auditLogs.action, [TRACE_ACTION, 'AGENT_HOP_TRACE']))
      .orderBy(desc(auditLogs.createdAt))
      .limit(2000);
  } catch {
    return [];
  }

  const byId = new Map<string, AgentTrace>();
  for (const row of durable) {
    const meta = row.metadata as {
      jobId?: string;
      turnId?: string;
      traceId?: string;
      entityId?: string | null;
    };
    const traceId = typeof meta?.traceId === 'string' ? meta.traceId : null;
    const turnId = typeof meta?.turnId === 'string' ? meta.turnId : traceId;
    const jobId = typeof meta?.jobId === 'string' ? meta.jobId : turnId;
    if (!traceId || !turnId || !jobId) continue;
    const hop = hopFromMetadata(row.metadata);
    if (!hop) continue;
    let trace = byId.get(traceId);
    if (!trace) {
      trace = {
        traceId,
        turnId,
        jobId,
        entityId: typeof meta.entityId === 'string' ? meta.entityId : row.entityId,
        status: 'COMPLETED',
        startedAt: row.createdAt,
        durationMs: 0,
        hops: [],
      };
      byId.set(traceId, trace);
    }
    trace.hops.push(hop);
    if (row.createdAt < trace.startedAt) trace.startedAt = row.createdAt;
  }
  for (const trace of byId.values()) {
    trace.hops.sort((a, b) => a.hopIndex - b.hopIndex);
    const last = trace.hops[trace.hops.length - 1];
    if (last) {
      trace.durationMs = Math.max(0, last.timestamp.getTime() - trace.startedAt.getTime());
    }
  }
  return [...byId.values()];
}

export async function listTraces(query: unknown): Promise<TraceListResponse> {
  const parsed = TraceFilterSchema.safeParse(query ?? {});
  if (!parsed.success) {
    return { traces: [], total: 0, limit: 50, offset: 0, hasMore: false };
  }

  const merged = new Map<string, AgentTrace>();
  for (const trace of byTraceId.values()) merged.set(trace.traceId, trace);
  const hitInMemory =
    (parsed.data.traceId && byTraceId.has(parsed.data.traceId)) ||
    (parsed.data.turnId && byTurnId.has(parsed.data.turnId)) ||
    (parsed.data.jobId && byJobId.has(parsed.data.jobId));
  if (!hitInMemory) {
    for (const trace of await loadDurableTraces()) {
      if (!merged.has(trace.traceId)) merged.set(trace.traceId, trace);
    }
  }

  const filtered = [...merged.values()]
    .filter((trace) => matchesFilter(trace, parsed.data))
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  const slice = filtered.slice(parsed.data.offset, parsed.data.offset + parsed.data.limit);
  return TraceListResponseSchema.parse({
    traces: slice,
    total: filtered.length,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
    hasMore: parsed.data.offset + slice.length < filtered.length,
  });
}

export async function getTraceDetail(id: string): Promise<AgentTrace | undefined> {
  const memory = getTraceById(id);
  if (memory) return memory;
  const listed = await listTraces({ traceId: id, turnId: id, jobId: id, limit: 1, offset: 0 });
  return listed.traces.find((trace) => trace.traceId === id || trace.turnId === id || trace.jobId === id);
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sortedAsc.length) - 1;
  return sortedAsc[Math.max(0, Math.min(sortedAsc.length - 1, rank))] ?? 0;
}

export function getObservabilityStats(): TraceStats {
  const all = [...byTraceId.values()];
  const hops = all.flatMap((trace) => trace.hops);
  const failures = hops.filter((hop) => !hop.pass2.valid).length;
  const retries = hops.filter((hop) => hop.pass2.retried).length;
  const latencies = hops.map((hop) => hop.latencyMs).sort((a, b) => a - b);
  const averageLatencyMs =
    hops.length === 0 ? 0 : hops.reduce((sum, hop) => sum + hop.latencyMs, 0) / hops.length;

  const specialists: Record<string, { hops: number; failures: number; retries: number; latencySum: number }> =
    {};
  for (const hop of hops) {
    const row = specialists[hop.agentName] ?? { hops: 0, failures: 0, retries: 0, latencySum: 0 };
    row.hops += 1;
    if (!hop.pass2.valid) row.failures += 1;
    if (hop.pass2.retried) row.retries += 1;
    row.latencySum += hop.latencyMs;
    specialists[hop.agentName] = row;
  }

  const specialistStats: Record<string, z.infer<typeof SpecialistUtilSchema>> = {};
  for (const [name, row] of Object.entries(specialists)) {
    specialistStats[name] = SpecialistUtilSchema.parse({
      hops: row.hops,
      failures: row.failures,
      retries: row.retries,
      averageLatencyMs: row.hops === 0 ? 0 : row.latencySum / row.hops,
    });
  }

  return TraceStatsSchema.parse({
    totalTraces: all.length,
    totalExecutions: all.length,
    totalHops: hops.length,
    completed: all.filter((trace) => trace.status === 'COMPLETED').length,
    failed: all.filter((trace) => trace.status === 'FAILED').length,
    hopLimits: all.filter((trace) => trace.status === 'HOP_LIMIT').length,
    escalated: all.filter((trace) => trace.status === 'ESCALATED').length,
    inProgress: all.filter((trace) => trace.status === 'IN_PROGRESS').length,
    pass2Failures: failures,
    pass2Retries: retries,
    pass2FailureRate: hops.length === 0 ? 0 : failures / hops.length,
    pass2RetryRate: hops.length === 0 ? 0 : retries / hops.length,
    averageLatencyMs,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
    },
    specialists: specialistStats,
  });
}
