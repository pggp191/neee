import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { findGstins } from '@gwen/shared';
import {
  configureXenovaEnv,
  embeddingVectorLiteral,
  WEAK_AI_EMBEDDING_DIMS,
  WEAK_AI_ONNX_MODEL_ID,
  type XenovaRuntimeEnv,
} from './embedder.js';
import { decideIntentRoute, parseKnnExecuteResult, WEAK_AI_KNN_SELECT } from './fast_path.js';
import { exactKeywordCommand, gstinHits, looksLikeIfsc, looksLikePan } from './rules.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('W14 embedder local pin', () => {
  it('disables remote models, pins localModelPath, and uses one CPU thread', () => {
    const xenovaEnv: XenovaRuntimeEnv = {
      allowRemoteModels: true,
      localModelPath: '/tmp/wrong',
      backends: {},
    };
    configureXenovaEnv(xenovaEnv, './infra/bin/onnx');
    assert.equal(xenovaEnv.allowRemoteModels, false);
    assert.equal(xenovaEnv.localModelPath, './infra/bin/onnx');
    assert.equal(xenovaEnv.backends.onnx?.wasm?.numThreads, 1);
    assert.equal(WEAK_AI_ONNX_MODEL_ID, 'Xenova/all-MiniLM-L6-v2');
    assert.equal(WEAK_AI_EMBEDDING_DIMS, 384);
  });

  it('refuses a non-384 embedding before it can reach SQL', () => {
    assert.throws(() => embeddingVectorLiteral([1, 2, 3]), /384/);
    const vec = Array.from({ length: 384 }, (_, i) => i * 0.001);
    assert.match(embeddingVectorLiteral(vec), /^\[[0-9eE.+-,\s]+\]$/);
  });

  it('never fetches HuggingFace from embedder.ts', () => {
    const src = readFileSync(join(here, 'embedder.ts'), 'utf8');
    assert.match(src, /allowRemoteModels = false/);
    assert.match(src, /resolveRepoPath/);
    assert.match(src, /localModelPath/);
    assert.match(src, /numThreads = 1/);
    assert.match(src, /pipePromise = null/);
    assert.equal(src.includes('huggingface.co'), false);
    assert.equal(src.includes('allowRemoteModels = true'), false);
  });
});

describe('W14 k-NN route decision', () => {
  it('escalates a near-tie even when top-1 is high', () => {
    const route = decideIntentRoute({
      enabled: true,
      labelledCount: 200,
      shadowRequired: 200,
      minConfidence: 0.9,
      minMargin: 0.08,
      neighbours: [
        { intentCategory: 'BALANCE_INQUIRY', actionHandler: 'BEN_LEDGER', isFinancial: true, score: 0.95 },
        { intentCategory: 'ORDER_STATUS', actionHandler: null, isFinancial: false, score: 0.9 },
      ],
    });
    assert.equal(route.decision, 'ESCALATE');
    assert.equal(route.intent, 'UNKNOWN');
    assert.equal(route.isFinancial, true);
    assert.equal(route.lane, 'slow_path');
  });

  it('stays ESCALATE while labelled samples are below the shadow floor', () => {
    const route = decideIntentRoute({
      enabled: true,
      labelledCount: 199,
      shadowRequired: 200,
      minConfidence: 0.9,
      minMargin: 0.08,
      neighbours: [
        { intentCategory: 'HOURS', actionHandler: 'TEMPLATE', isFinancial: false, score: 0.99 },
      ],
    });
    assert.equal(route.lane, 'shadow');
    assert.equal(route.decision, 'ESCALATE');
    assert.equal(route.intent, 'UNKNOWN');
  });

  it('FAST_PATH still carries isFinancial so the caller HITLs money', () => {
    const route = decideIntentRoute({
      enabled: true,
      labelledCount: 200,
      shadowRequired: 200,
      minConfidence: 0.9,
      minMargin: 0.08,
      neighbours: [
        { intentCategory: 'BALANCE_INQUIRY', actionHandler: 'BEN_LEDGER', isFinancial: true, score: 0.96 },
        { intentCategory: 'HOURS', actionHandler: null, isFinancial: false, score: 0.7 },
      ],
    });
    assert.equal(route.decision, 'FAST_PATH');
    assert.equal(route.isFinancial, true);
    assert.equal(route.intent, 'BALANCE_INQUIRY');
  });

  it('parses LIMIT-2 rows and defaults a missing is_financial to true', () => {
    const neighbours = parseKnnExecuteResult([
      { intent_category: 'HOURS', action_handler: 'TEMPLATE', score: 0.91 },
      { intent_category: 'CATALOGUE', score: 0.5, is_financial: false },
    ]);
    assert.equal(neighbours[0]?.isFinancial, true);
    assert.equal(neighbours[1]?.isFinancial, false);
  });
});

describe('W14 k-NN SQL', () => {
  it('runs in Postgres with SET LOCAL, LIMIT 2, no Node table scan', () => {
    assert.match(WEAK_AI_KNN_SELECT, /intent_embeddings/);
    assert.match(WEAK_AI_KNN_SELECT, /LIMIT 2/);
    assert.match(WEAK_AI_KNN_SELECT, /is_active = true/);
    assert.equal(WEAK_AI_KNN_SELECT.includes('SELECT * FROM intent_embeddings'), false);
    const classifier = readFileSync(join(here, 'intent_classifier.ts'), 'utf8');
    assert.match(classifier, /WEAK_AI_KNN_SET_LOCAL/);
    assert.match(classifier, /WEAK_AI_KNN_SELECT/);
    assert.match(classifier, /sql\.raw\(WEAK_AI_KNN_SET_LOCAL\)/);
    assert.equal(classifier.includes('for (const row of await db.select().from(intentEmbeddings)'), false);
    assert.equal(classifier.includes('cosineSimilarity'), false);
  });

  it('does not load ONNX while WEAK_AI_ENABLED is false', () => {
    const classifier = readFileSync(join(here, 'intent_classifier.ts'), 'utf8');
    assert.match(classifier, /if \(!env\.WEAK_AI_ENABLED\) return DISABLED_ROUTE/);
    assert.match(classifier, /hashWeakAiInput/);
    assert.equal(classifier.includes('TALLY_'), false);
    assert.equal(classifier.includes('matchLedger'), false);
  });
});

describe('W14 Tier 0 rules', () => {
  it('reuses findGstins and does not treat format as a vendor', () => {
    const hits = gstinHits('vendor 27AABCS1234A1Z5 please');
    assert.deepEqual(hits, findGstins('vendor 27AABCS1234A1Z5 please'));
    assert.equal(looksLikePan('ABCDE1234F'), true);
    assert.equal(looksLikeIfsc('SBIN0001234'), true);
  });

  it('treats exact BALANCE as financial routing, never an answer', () => {
    assert.equal(exactKeywordCommand('balance'), 'BALANCE');
    assert.equal(exactKeywordCommand('what is my outstanding balance'), null);
  });
});
