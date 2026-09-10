import { createHash } from 'node:crypto';
import { decideStacyDispatch, type StacyDispatchAction } from '../stacy_live/policy_evaluator.js';
import {
  IntentRouteSchema,
  isFinancialIntentText,
  type IntentRoute,
  type PolicyType,
  type WeakAiKnnNeighbour,
} from '@gwen/shared';
import { env } from '../config/env.js';

export type WeakAiLane = 'shadow' | 'fast_path' | 'slow_path';

/**
 * W14 gate. Produces a ROUTE, never an answer. Policy is evaluated first
 * by the caller. Financial intents stay HITL at any score.
 */
export function decideWeakAiGate(input: {
  enabled: boolean;
  labelledCount: number;
  shadowRequired: number;
  top1: number;
  top2: number;
  minConfidence: number;
  minMargin: number;
}): WeakAiLane {
  if (!input.enabled) return 'slow_path';
  if (input.labelledCount < input.shadowRequired) return 'shadow';
  if (input.top1 >= input.minConfidence && input.top1 - input.top2 >= input.minMargin) {
    return 'fast_path';
  }
  return 'slow_path';
}

/** Store this hash in weak_ai_decisions, never the message body. */
export function hashWeakAiInput(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export const WEAK_AI_KNN_SET_LOCAL = `SET LOCAL statement_timeout = '${env.WEAK_AI_KNN_TIMEOUT_MS}'`;

export const WEAK_AI_KNN_SELECT = `SELECT id, intent_category, action_handler, is_financial, 1 - (embedding <=> $1) AS score
FROM intent_embeddings
WHERE is_active = true
ORDER BY embedding <=> $1
LIMIT 2`;

export function parseKnnExecuteResult(raw: unknown): WeakAiKnnNeighbour[] {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { rows?: unknown }).rows)
      ? (raw as { rows: unknown[] }).rows
      : [];
  const neighbours: WeakAiKnnNeighbour[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const intentCategory = rec.intent_category ?? rec.intentCategory;
    const scoreRaw = rec.score ?? rec.similarity;
    if (typeof intentCategory !== 'string' || intentCategory.length === 0) continue;
    const score = typeof scoreRaw === 'number' ? scoreRaw : Number(scoreRaw);
    if (!Number.isFinite(score)) continue;
    const handler = rec.action_handler ?? rec.actionHandler;
    neighbours.push({
      intentCategory,
      actionHandler: typeof handler === 'string' ? handler : null,
      isFinancial: rec.is_financial !== false && rec.isFinancial !== false && rec.is_financial !== 'f',
      score,
    });
  }
  return neighbours;
}

/**
 * k-NN neighbours plus shadow/fast-path gates. Never an answer.
 * Financial neighbours stay HITL even when the lane is FAST_PATH.
 */
export function decideIntentRoute(input: {
  enabled: boolean;
  labelledCount: number;
  shadowRequired: number;
  minConfidence: number;
  minMargin: number;
  neighbours: WeakAiKnnNeighbour[];
}): IntentRoute {
  const top = input.neighbours[0];
  const runner = input.neighbours[1];
  const top1 = top?.score ?? 0;
  const top2 = runner?.score ?? 0;
  const lane = decideWeakAiGate({
    enabled: input.enabled,
    labelledCount: input.labelledCount,
    shadowRequired: input.shadowRequired,
    top1,
    top2,
    minConfidence: input.minConfidence,
    minMargin: input.minMargin,
  });
  const margin = top ? top1 - top2 : 0;
  const fast = lane === 'fast_path' && Boolean(top);
  const confidence = Math.min(1, Math.max(0, Number(top1.toFixed(4))));
  return IntentRouteSchema.parse({
    intent: fast && top ? top.intentCategory : 'UNKNOWN',
    confidence,
    margin: Number(margin.toFixed(4)),
    actionHandler: fast && top ? top.actionHandler : null,
    decision: fast ? 'FAST_PATH' : 'ESCALATE',
    isFinancial: top?.isFinancial === true,
    lane,
  });
}

/**
 * After contact_policies. Fast-path still cannot auto-send financial text
 * or skip topic allowlist.
 */
export function routeAfterWeakAi(input: {
  policyType: PolicyType;
  allowedTopics: string[];
  text: string;
  isGroup: boolean;
  top1Financial: boolean;
}): StacyDispatchAction {
  if (input.policyType === 'IGNORED') return 'drop';
  if (input.policyType === 'INSTANT_ALERT') return 'instant_alert';
  if (input.top1Financial || isFinancialIntentText(input.text)) return 'hitl';
  return decideStacyDispatch({
    policyType: input.policyType,
    allowedTopics: input.allowedTopics,
    text: input.text,
    isGroup: input.isGroup,
  });
}
