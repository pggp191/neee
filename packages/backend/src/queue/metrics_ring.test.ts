import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { METRICS_HISTORY_CAP } from '@gwen/shared';
import {
  getQueueMetricsHistory,
  percentileNearestRank,
  recordQueueSample,
  resetQueueMetricsForTests,
} from './metrics_ring.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('queue metrics ring', () => {
  it('computes nearest-rank percentiles and caps the window', () => {
    resetQueueMetricsForTests();
    assert.equal(percentileNearestRank([], 50), 0);
    assert.equal(percentileNearestRank([10, 20, 30, 40, 100], 50), 30);
    assert.equal(percentileNearestRank([10, 20, 30, 40, 100], 95), 100);
    for (let i = 0; i < METRICS_HISTORY_CAP + 8; i += 1) {
      recordQueueSample({
        atMs: i,
        lane: i % 2 === 0 ? 'p1' : 'p2',
        durationMs: i % 2 === 0 ? 40 : 400,
        p1Depth: 1,
        p2Depth: 3,
        swaps: 2,
        jobs: i + 1,
      });
    }
    const history = getQueueMetricsHistory({ swaps: 4, jobs: 8 });
    assert.equal(history.sampleCount, METRICS_HISTORY_CAP);
    assert.equal(history.windowCap, METRICS_HISTORY_CAP);
    assert.equal(history.swaps, 4);
    assert.equal(history.jobs, 8);
    assert.equal(history.swapsPerJob, 0.5);
    assert.ok(history.p1.count > 0);
    assert.ok(history.p2.count > 0);
    assert.equal(history.p1.p50Ms, 40);
    assert.equal(history.p2.p50Ms, 400);
    assert.ok(history.recent.length <= 20);
  });

  it('exposes admin metrics history, records on workers, and stays off the public tunnel', () => {
    const routes = readFileSync(join(here, '../observability/routes.ts'), 'utf8');
    const workers = readFileSync(join(here, 'model_affinity.ts'), 'utf8');
    const nssm = readFileSync(join(here, '../../../../scripts/install-nssm.ps1'), 'utf8');
    const startPm2 = readFileSync(join(here, '../../../../scripts/start-pm2-service.ps1'), 'utf8');
    const tunnel = readFileSync(join(here, '../../../../infra/cloudflared.ingress.example.yml'), 'utf8');
    assert.match(routes, /\/api\/observability\/metrics/);
    assert.match(routes, /requireRole\('admin'\)/);
    assert.equal(routes.includes('TALLY_'), false);
    assert.match(workers, /recordQueueSample/);
    assert.match(nssm, /DependOnService/);
    assert.match(startPm2, /gwen-postgres/);
    assert.match(startPm2, /gwen-redis/);
    assert.doesNotMatch(nssm, /[^\x00-\x7F]/);
    assert.doesNotMatch(startPm2, /[^\x00-\x7F]/);
    assert.match(tunnel, /\/webhooks\/telegram/);
    assert.match(tunnel, /http_status:404/);
    assert.doesNotMatch(tunnel, /service:.*11434/);
    assert.doesNotMatch(tunnel, /service:.*9000/);
    assert.doesNotMatch(tunnel, /service:.*export-tally/);
  });
});
