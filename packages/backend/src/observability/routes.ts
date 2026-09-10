import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { QueueMetricsHistorySchema } from '@gwen/shared';
import { requireRole } from '../middleware/rbac.js';
import { getAffinitySnapshot } from '../queue/affinity.js';
import { getQueueMetricsHistory } from '../queue/metrics_ring.js';
import {
  AgentTraceSchema,
  getObservabilityStats,
  getTraceDetail,
  listTraces,
  TraceFilterSchema,
  TraceListResponseSchema,
  TraceStatsSchema,
} from './tracer.js';

const TraceIdParamSchema = z.string().uuid();
const adminOnly = { preHandler: [requireRole('admin')] };

export async function registerObservabilityRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/observability/stats', adminOnly, async () =>
    TraceStatsSchema.parse(getObservabilityStats()),
  );

  fastify.get('/api/observability/metrics', adminOnly, async () =>
    QueueMetricsHistorySchema.parse(getQueueMetricsHistory(getAffinitySnapshot())),
  );

  fastify.get('/api/observability/traces', adminOnly, async (request, reply) => {
    const parsed = TraceFilterSchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid trace query' });
    }
    return TraceListResponseSchema.parse(await listTraces(parsed.data));
  });

  fastify.get<{ Params: { traceId: string } }>(
    '/api/observability/traces/:traceId',
    adminOnly,
    async (request, reply) => {
      const parsed = TraceIdParamSchema.safeParse(request.params.traceId);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Invalid traceId' });
      }
      const trace = await getTraceDetail(parsed.data);
      if (!trace) {
        return reply.status(404).send({ error: 'Trace not found' });
      }
      return AgentTraceSchema.parse(trace);
    },
  );
}
