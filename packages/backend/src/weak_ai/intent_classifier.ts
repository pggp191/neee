import { sql } from 'drizzle-orm';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { weakAiDecisions } from '../db/schema.js';
import { embeddingVectorLiteral, getEmbedder } from './embedder.js';
import {
  decideIntentRoute,
  hashWeakAiInput,
  parseKnnExecuteResult,
  WEAK_AI_KNN_SELECT,
  WEAK_AI_KNN_SET_LOCAL,
} from './fast_path.js';
import { exactKeywordCommand } from './rules.js';
import type { IntentRoute } from '@gwen/shared';

export type WeakAiBurstHint = { top1Financial: boolean };

const DISABLED_ROUTE: IntentRoute = {
  intent: 'UNKNOWN',
  confidence: 0,
  margin: 0,
  actionHandler: null,
  decision: 'ESCALATE',
  isFinancial: false,
  lane: 'slow_path',
};

async function labelledShadowCount(): Promise<number> {
  const rows = await db.execute(sql`SELECT count(*)::int AS n FROM weak_ai_decisions WHERE was_correct IS NOT NULL`);
  const parsed = Array.isArray(rows) ? rows[0] : null;
  const n = parsed && typeof parsed === 'object' ? (parsed as { n?: unknown }).n : 0;
  return typeof n === 'number' ? n : Number(n) || 0;
}

async function knnNeighbours(vectorLiteral: string): Promise<ReturnType<typeof parseKnnExecuteResult>> {
  if (!/^\[[0-9eE.+-,\s]+\]$/.test(vectorLiteral)) {
    throw new Error('refusing to bind a non-numeric embedding literal');
  }
  const knnSql = WEAK_AI_KNN_SELECT.replaceAll('$1', `'${vectorLiteral}'`);
  return db.transaction(async (tx) => {
    await tx.execute(sql.raw(WEAK_AI_KNN_SET_LOCAL));
    const result = await tx.execute(sql.raw(knnSql));
    return parseKnnExecuteResult(result);
  });
}

async function recordShadowDecision(text: string, route: IntentRoute): Promise<void> {
  await db.insert(weakAiDecisions).values({
    inputHash: hashWeakAiInput(text),
    predictedIntent: route.intent,
    confidence: route.confidence.toFixed(4),
    margin: route.margin.toFixed(4),
    decision: route.decision,
  });
}

/**
 * W14 classifier. Returns a ROUTE, never a WhatsApp body or a ledger balance.
 * contact_policies still run first in dispatchBurst. Flag off skips MiniLM entirely.
 */
export async function classifyIntent(text: string): Promise<IntentRoute> {
  if (!env.WEAK_AI_ENABLED) return DISABLED_ROUTE;

  const keyword = exactKeywordCommand(text);
  if (keyword === 'BALANCE') {
    const route: IntentRoute = {
      intent: 'BALANCE_KEYWORD',
      confidence: 1,
      margin: 1,
      actionHandler: null,
      decision: 'ESCALATE',
      isFinancial: true,
      lane: 'shadow',
    };
    await recordShadowDecision(text, route);
    return route;
  }

  try {
    const pipe = await getEmbedder();
    const output = await pipe(text, { pooling: 'mean', normalize: true });
    const vec = Array.from(output.data, (n) => Number(n));
    const literal = embeddingVectorLiteral(vec);
    const neighbours = await knnNeighbours(literal);
    const labelledCount = await labelledShadowCount();
    const route = decideIntentRoute({
      enabled: true,
      labelledCount,
      shadowRequired: env.WEAK_AI_SHADOW_SAMPLES,
      minConfidence: env.WEAK_AI_MIN_CONFIDENCE,
      minMargin: env.WEAK_AI_MIN_MARGIN,
      neighbours,
    });
    await recordShadowDecision(text, route);
    return route;
  } catch {
    return DISABLED_ROUTE;
  }
}

/** Default burst hint. Never an answer. Disabled flag skips ONNX. */
export async function hintWeakAiBurst(text: string): Promise<WeakAiBurstHint> {
  if (!env.WEAK_AI_ENABLED) return { top1Financial: false };
  const route = await classifyIntent(text);
  return { top1Financial: route.isFinancial };
}
