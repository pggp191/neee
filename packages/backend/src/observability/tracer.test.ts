import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { GwenOrchestrator } from '../agents/gwen_router.js';
import {
  beginAgentTrace,
  clearTraces,
  currentVramResidency,
  estimateTokens,
  getObservabilityStats,
  getTraceById,
  getTraces,
  listTracesFromMemory,
  MAX_TRACES,
  recordHop,
  TRACE_ACTION,
  TraceFilterSchema,
  truncatePass1,
} from './tracer.js';

async function hop(
  agentName: 'tom' | 'ben' | 'grey' | 'ferb',
  opts: { latencyMs: number; valid: boolean; retried?: boolean },
) {
  return recordHop({
    agentName,
    action: agentName,
    prompt: `${agentName} prompt`,
    output: opts.valid ? 'ok' : 'bad',
    latencyMs: opts.latencyMs,
    pass2: { valid: opts.valid, retried: opts.retried ?? false },
  });
}

describe('Phase 1 observability tracer', () => {
  it('estimates tokens and strips think tags', () => {
    assert.equal(estimateTokens('abcd'), 1);
    assert.equal(truncatePass1('<think>hidden</think>visible'), 'visible');
    assert.ok(currentVramResidency().assumedResident.length > 0);
  });

  it('caps the ring at MAX_TRACES = 1000', () => {
    assert.equal(MAX_TRACES, 1000);
  });

  it('binds ALS context and looks up by turnId or generated traceId in O(1)', async () => {
    clearTraces();
    const turnId = randomUUID();
    const entityId = randomUUID();
    await beginAgentTrace(turnId, entityId, async () => {
      const recorded = await hop('tom', { latencyMs: 12, valid: true });
      assert.ok(recorded.hopId);
      assert.equal(recorded.hopIndex, 0);
      assert.equal(recorded.prompt, 'tom prompt');
      assert.equal(recorded.output, 'ok');
    });
    const byTurn = getTraceById(turnId);
    assert.ok(byTurn);
    assert.equal(byTurn?.turnId, turnId);
    assert.notEqual(byTurn?.traceId, turnId);
    assert.equal(byTurn?.entityId, entityId);
    assert.equal(byTurn?.status, 'COMPLETED');
    assert.ok((byTurn?.durationMs ?? -1) >= 0);
    assert.equal(getTraceById(byTurn!.traceId)?.traceId, byTurn?.traceId);
    assert.equal(TRACE_ACTION, 'AGENT_HOP_RECORDED');
  });

  it('marks FAILED on throw and HOP_LIMIT when the result error is HOP_LIMIT', async () => {
    clearTraces();
    const failedTurn = randomUUID();
    await assert.rejects(() =>
      beginAgentTrace(failedTurn, null, async () => {
        throw new Error('boom');
      }),
    );
    assert.equal(getTraceById(failedTurn)?.status, 'FAILED');

    const hopLimitTurn = randomUUID();
    await beginAgentTrace(hopLimitTurn, null, async () => ({ ok: false, status: 422, error: 'HOP_LIMIT' }));
    assert.equal(getTraceById(hopLimitTurn)?.status, 'HOP_LIMIT');
  });

  it('filters by agent / hop status and paginates with hasMore', async () => {
    clearTraces();
    const first = randomUUID();
    const second = randomUUID();
    await beginAgentTrace(first, null, async () => {
      await hop('ben', { latencyMs: 5, valid: true });
    });
    await beginAgentTrace(second, null, async () => {
      await hop('grey', { latencyMs: 9, valid: false, retried: true });
    });
    assert.equal(listTracesFromMemory({ agent: 'ben', limit: 50, offset: 0 })[0]?.turnId, first);
    assert.equal(
      listTracesFromMemory({ status: 'pass2_failed', limit: 50, offset: 0 })[0]?.turnId,
      second,
    );
    assert.equal(listTracesFromMemory({ status: 'COMPLETED', limit: 50, offset: 0 }).length, 2);
    const page = getTraces({ limit: 1, offset: 0 });
    assert.equal(page.traces.length, 1);
    assert.equal(page.total, 2);
    assert.equal(page.hasMore, true);
  });

  it('parses the admin list query schema', () => {
    const parsed = TraceFilterSchema.parse({
      jobId: '11111111-1111-4111-8111-111111111111',
      turnId: '11111111-1111-4111-8111-111111111111',
      agent: 'ben',
      status: 'COMPLETED',
      limit: '20',
      offset: '2',
    });
    assert.equal(parsed.limit, 20);
    assert.equal(parsed.offset, 2);
    assert.equal(parsed.status, 'COMPLETED');
  });

  it('aggregates TraceStats including hop limits and specialist utilization', async () => {
    clearTraces();
    const turnId = randomUUID();
    await beginAgentTrace(turnId, null, async () => {
      await hop('tom', { latencyMs: 10, valid: true });
      await hop('ben', { latencyMs: 20, valid: true });
      await hop('ferb', { latencyMs: 40, valid: false, retried: true });
    });
    const stats = getObservabilityStats();
    assert.equal(stats.totalTraces, 1);
    assert.equal(stats.totalHops, 3);
    assert.equal(stats.completed, 1);
    assert.equal(stats.pass2Failures, 1);
    assert.equal(stats.pass2Retries, 1);
    assert.equal(stats.latencyMs.p50, 20);
    assert.equal(stats.specialists.ben?.hops, 1);
  });
});

describe('executeWithVerification tracing', () => {
  it('strips think tags before Pass 2 and records the hop', async () => {
    clearTraces();
    const turnId = randomUUID();
    const result = await beginAgentTrace(turnId, null, () =>
      GwenOrchestrator.executeWithVerification({
        name: 'ben',
        action: 'echo',
        input: 'hi',
        execute: async () => '<think>scratch</think>ok',
        validate: (output) =>
          String(output).includes('<think>')
            ? { valid: false, reason: 'think_leaked' }
            : { valid: true },
      }),
    );
    assert.equal(result.success, true);
    const hopRow = getTraceById(turnId)?.hops[0];
    assert.equal(hopRow?.pass2.valid, true);
    assert.equal(String(hopRow?.output).includes('<think>'), false);
  });
});
