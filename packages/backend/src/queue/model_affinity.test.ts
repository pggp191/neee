import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  P1_WORKER_CONCURRENCY,
  P2_WORKER_CONCURRENCY,
  GWEN_P1_QUEUE,
  GWEN_P2_QUEUE,
  queueLaneForJob,
} from './lanes.js';
import {
  affinityLaneForModel,
  bootstrapOllamaLoadedModelsLoud,
  gpuSlotsForTier,
  pickNextAffinityIndex,
  requiredModelForJob,
  resetAffinityForTests,
  withModelAffinity,
  getAffinitySnapshot,
  type AffinityWaiter,
} from './affinity.js';

const here = dirname(fileURLToPath(import.meta.url));

function waiter(tag: string, lane: AffinityWaiter['lane'], enqueuedAt: number): AffinityWaiter {
  return { tag, lane, enqueuedAt };
}

describe('P1/P2 queue isolation', () => {
  it('sends OCR to the P2 queue and comms/outbox to P1', () => {
    assert.equal(queueLaneForJob('document_ocr'), 'p2');
    assert.equal(queueLaneForJob('library_ingest'), 'p2');
    assert.equal(queueLaneForJob('outbox_tick'), 'p1');
    assert.equal(queueLaneForJob('interactive_comms'), 'p1');
    assert.equal(GWEN_P1_QUEUE, 'gwen-p1');
    assert.equal(GWEN_P2_QUEUE, 'gwen-jobs');
    assert.notEqual(GWEN_P1_QUEUE, GWEN_P2_QUEUE);
  });

  it('keeps OCR concurrency at 1 and allows P1 comms to overlap', () => {
    assert.equal(P2_WORKER_CONCURRENCY, 1);
    assert.equal(P1_WORKER_CONCURRENCY, 5);
    assert.equal(gpuSlotsForTier('bootstrap', 1), 1);
    assert.equal(gpuSlotsForTier('mixed', 2), 1);
    assert.equal(gpuSlotsForTier('distilled', 4), 1);
    assert.equal(P2_WORKER_CONCURRENCY, gpuSlotsForTier('bootstrap', 1));
  });
});

describe('model-tag affinity picker', () => {
  it('tags OCR with the vision model and leaves comms on CPU', () => {
    assert.equal(requiredModelForJob('document_ocr', { vision: 'qwen2.5vl:7b' }), 'qwen2.5vl:7b');
    assert.equal(requiredModelForJob('outbox_tick', { vision: 'qwen2.5vl:7b' }), null);
    assert.equal(requiredModelForJob('library_ingest', { vision: 'qwen2.5vl:7b' }), null);
    assert.equal(requiredModelForJob('interactive_comms', { vision: 'qwen2.5vl:7b' }), null);
    assert.equal(affinityLaneForModel('qwen2.5vl:7b', ['qwen2.5vl:7b', 'qwen2.5-coder:7b']), 'p2');
    assert.equal(affinityLaneForModel('qwen2.5:14b', ['qwen2.5vl:7b', 'qwen2.5-coder:7b']), 'p1');
  });

  it('drains the current tag before swapping when nobody is starved', () => {
    const waiters = [
      waiter('qwen2.5-coder:7b', 'p2', 1),
      waiter('qwen2.5vl:7b', 'p2', 5),
    ];
    const index = pickNextAffinityIndex(waiters, 'qwen2.5vl:7b', 10, 30_000);
    assert.equal(waiters[index]?.tag, 'qwen2.5vl:7b');
  });

  it('lets P1 preempt P2 at a group boundary', () => {
    const waiters = [
      waiter('qwen2.5vl:7b', 'p2', 1),
      waiter('qwen2.5:14b', 'p1', 2),
    ];
    const index = pickNextAffinityIndex(waiters, 'qwen2.5vl:7b', 10, 30_000);
    assert.equal(waiters[index]?.tag, 'qwen2.5:14b');
    assert.equal(waiters[index]?.lane, 'p1');
  });

  it('swaps to a starved group even if the current tag still has work', () => {
    const waiters = [
      waiter('qwen2.5:14b', 'p1', 35_000),
      waiter('qwen2.5vl:7b', 'p2', 0),
    ];
    const index = pickNextAffinityIndex(waiters, 'qwen2.5:14b', 40_000, 30_000);
    assert.equal(waiters[index]?.tag, 'qwen2.5vl:7b');
  });

  it('keeps GPU slots at 1 when OLLAMA_MAX_LOADED_MODELS is raised at bootstrap', () => {
    assert.equal(
      bootstrapOllamaLoadedModelsLoud('bootstrap', 2),
      'OLLAMA_MAX_LOADED_MODELS=2 at bootstrap; Fastify still serialises GPU work to 1 slot',
    );
    assert.equal(bootstrapOllamaLoadedModelsLoud('bootstrap', 1), null);
    assert.equal(gpuSlotsForTier('bootstrap', 2), 1);
  });
});

describe('affinity lock', () => {
  it('serialises two generates and prefers the waiting P1 after the first slot frees', async () => {
    resetAffinityForTests();
    const order: string[] = [];
    let releaseHold: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const first = withModelAffinity('qwen2.5vl:7b', 'p2', async () => {
      order.push('hold');
      await held;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const p1 = withModelAffinity('qwen2.5:14b', 'p1', async () => {
      order.push('p1');
    });
    const p2 = withModelAffinity('qwen2.5vl:7b', 'p2', async () => {
      order.push('p2');
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(getAffinitySnapshot().waiting, 2);
    releaseHold();
    await Promise.all([first, p1, p2]);
    assert.deepEqual(order, ['hold', 'p1', 'p2']);
    const snap = getAffinitySnapshot();
    assert.equal(snap.gpuSlots, 1);
    assert.equal(snap.inFlight, 0);
    assert.equal(snap.jobs, 3);
    assert.equal(snap.swaps, 2);
    resetAffinityForTests();
  });
});

describe('affinity wiring', () => {
  it('does not add a second Redis queue and routes every generate through the lock', () => {
    const affinity = readFileSync(join(here, 'model_affinity.ts'), 'utf8');
    const ollama = readFileSync(join(here, '../utils/ollama.ts'), 'utf8');
    const lock = readFileSync(join(here, 'affinity.ts'), 'utf8');
    assert.equal(affinity.includes('ollama-gpu'), false);
    assert.equal(affinity.includes('agent-squad'), false);
    assert.match(affinity, /gpuSlotsForTier/);
    assert.match(ollama, /withModelAffinity/);
    assert.match(ollama, /affinityLaneForModel/);
    assert.match(lock, /MODEL_AFFINITY_MAX_WAIT_MS/);
    assert.equal(lock.includes('TALLY_'), false);
  });
});
