import { env } from '../config/env.js';
import type { GwenJobName } from './lanes.js';

export type AffinityLane = 'p1' | 'p2';

export type AffinityWaiter = {
  tag: string;
  lane: AffinityLane;
  enqueuedAt: number;
};

export type AffinitySnapshot = {
  loadedModel: string | null;
  waiting: number;
  inFlight: number;
  swaps: number;
  jobs: number;
  gpuSlots: number;
};

type InternalWaiter = AffinityWaiter & { grant: () => void };

/**
 * Distilled co-residency is VRAM permission, not parallel fan-out.
 * CLAUDE.md: never two models in flight at any tier.
 */
export function gpuSlotsForTier(
  _tier: 'bootstrap' | 'mixed' | 'distilled',
  _ollamaMaxLoadedModels = 1,
): number {
  return 1;
}

export function bootstrapOllamaLoadedModelsLoud(
  tier: 'bootstrap' | 'mixed' | 'distilled',
  ollamaMaxLoadedModels: number,
): string | null {
  if (tier === 'bootstrap' && ollamaMaxLoadedModels !== 1) {
    return `OLLAMA_MAX_LOADED_MODELS=${ollamaMaxLoadedModels} at bootstrap; Fastify still serialises GPU work to 1 slot`;
  }
  return null;
}

/** Vision / Grey / Jarvis are P2 GPU. Router (chat, Phin, Ferb) is P1. CPU jobs never call this. */
export function affinityLaneForModel(model: string, p2Models: readonly string[]): AffinityLane {
  return p2Models.includes(model) ? 'p2' : 'p1';
}

export function requiredModelForJob(
  name: GwenJobName,
  tags: { vision: string },
): string | null {
  if (name === 'document_ocr') return tags.vision;
  return null;
}

function olderIndex(waiters: readonly AffinityWaiter[], i: number, j: number): number {
  const a = waiters[i]!;
  const b = waiters[j]!;
  if (a.enqueuedAt !== b.enqueuedAt) return a.enqueuedAt <= b.enqueuedAt ? i : j;
  if (a.lane !== b.lane) return a.lane === 'p1' ? i : j;
  return i;
}

function bestIndex(
  waiters: readonly AffinityWaiter[],
  pred: (waiter: AffinityWaiter, index: number) => boolean,
): number {
  let best = -1;
  for (let i = 0; i < waiters.length; i += 1) {
    if (!pred(waiters[i]!, i)) continue;
    best = best < 0 ? i : olderIndex(waiters, best, i);
  }
  return best;
}

/**
 * Group-by-tag picker. Call only at a slot boundary (after the current generate finishes).
 * Starvation wins, then P1 preempts P2, then drain the current tag before swapping.
 */
export function pickNextAffinityIndex(
  waiters: readonly AffinityWaiter[],
  currentTag: string | null,
  now: number,
  maxWaitMs: number,
): number {
  if (waiters.length === 0) return -1;

  const starved = bestIndex(waiters, (waiter) => now - waiter.enqueuedAt >= maxWaitMs);
  if (starved >= 0) {
    const tag = waiters[starved]!.tag;
    const p1 = bestIndex(waiters, (waiter) => waiter.tag === tag && waiter.lane === 'p1');
    if (p1 >= 0) return p1;
    return bestIndex(waiters, (waiter) => waiter.tag === tag);
  }

  const anyP1 = bestIndex(waiters, (waiter) => waiter.lane === 'p1');
  if (anyP1 >= 0) {
    if (currentTag) {
      const sameP1 = bestIndex(
        waiters,
        (waiter) => waiter.lane === 'p1' && waiter.tag === currentTag,
      );
      if (sameP1 >= 0) return sameP1;
    }
    const tag = waiters[anyP1]!.tag;
    return bestIndex(waiters, (waiter) => waiter.lane === 'p1' && waiter.tag === tag);
  }

  if (currentTag) {
    const same = bestIndex(waiters, (waiter) => waiter.tag === currentTag);
    if (same >= 0) return same;
  }

  const oldest = bestIndex(waiters, () => true);
  if (oldest < 0) return -1;
  const tag = waiters[oldest]!.tag;
  return bestIndex(waiters, (waiter) => waiter.tag === tag);
}

const GPU_SLOTS = gpuSlotsForTier('bootstrap', 1);

let currentTag: string | null = null;
let inFlight = 0;
let swaps = 0;
let jobs = 0;
const waiters: InternalWaiter[] = [];

function dispatch(): void {
  while (inFlight < GPU_SLOTS && waiters.length > 0) {
    const index = pickNextAffinityIndex(
      waiters,
      currentTag,
      Date.now(),
      env.MODEL_AFFINITY_MAX_WAIT_MS,
    );
    if (index < 0) break;
    const next = waiters.splice(index, 1)[0];
    if (!next) break;
    if (currentTag && next.tag !== currentTag) {
      swaps += 1;
      console.info(
        `[affinity] swap ${currentTag} -> ${next.tag} (swaps=${swaps} jobs=${jobs} waiting=${waiters.length})`,
      );
    }
    currentTag = next.tag;
    inFlight += 1;
    next.grant();
  }
}

export async function withModelAffinity<T>(
  tag: string,
  lane: AffinityLane,
  fn: () => Promise<T>,
): Promise<T> {
  await new Promise<void>((resolve) => {
    waiters.push({ tag, lane, enqueuedAt: Date.now(), grant: resolve });
    dispatch();
  });
  try {
    return await fn();
  } finally {
    inFlight = Math.max(0, inFlight - 1);
    jobs += 1;
    dispatch();
  }
}

export function getAffinitySnapshot(): AffinitySnapshot {
  return {
    loadedModel: currentTag,
    waiting: waiters.length,
    inFlight,
    swaps,
    jobs,
    gpuSlots: GPU_SLOTS,
  };
}

export function resetAffinityForTests(): void {
  currentTag = null;
  inFlight = 0;
  swaps = 0;
  jobs = 0;
  waiters.length = 0;
}

export function envP2ModelTags(): string[] {
  return [
    env.MODEL_VISION,
    env.MODEL_VISION_SLM,
    env.MODEL_CODER,
    env.MODEL_AUDITOR,
    env.MODEL_REASONING,
  ];
}
