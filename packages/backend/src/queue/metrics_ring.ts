/**
 * Rolling P1/P2 latency and model-swap history (Gaps item 11).
 * In-process only. Never a financial fact. Never a public unauthenticated scrape.
 */
import {
  METRICS_HISTORY_CAP,
  QueueMetricsHistorySchema,
  type QueueLaneName,
  type QueueMetricsHistory,
  type QueueMetricsSample,
} from '@gwen/shared';

const ring: QueueMetricsSample[] = [];

export function percentileNearestRank(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

function laneSummary(samples: QueueMetricsSample[], lane: QueueLaneName) {
  const durations = samples.filter((row) => row.lane === lane).map((row) => row.durationMs);
  return {
    count: durations.length,
    p50Ms: percentileNearestRank(durations, 50),
    p95Ms: percentileNearestRank(durations, 95),
  };
}

export function recordQueueSample(sample: QueueMetricsSample): void {
  ring.push(sample);
  if (ring.length > METRICS_HISTORY_CAP) ring.splice(0, ring.length - METRICS_HISTORY_CAP);
}

export function resetQueueMetricsForTests(): void {
  ring.length = 0;
}

export function getQueueMetricsHistory(live: { swaps: number; jobs: number }): QueueMetricsHistory {
  const jobs = live.jobs;
  return QueueMetricsHistorySchema.parse({
    windowCap: METRICS_HISTORY_CAP,
    sampleCount: ring.length,
    swaps: live.swaps,
    jobs,
    swapsPerJob: jobs > 0 ? live.swaps / jobs : 0,
    p1: laneSummary(ring, 'p1'),
    p2: laneSummary(ring, 'p2'),
    recent: ring.slice(-20),
  });
}

export function queueMetricsForGates(live: { swaps: number; jobs: number }) {
  const history = getQueueMetricsHistory(live);
  return {
    sampleCount: history.sampleCount,
    windowCap: history.windowCap,
    swaps: history.swaps,
    jobs: history.jobs,
    swapsPerJob: history.swapsPerJob,
    p1: history.p1,
    p2: history.p2,
  };
}
