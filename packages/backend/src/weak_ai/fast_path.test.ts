import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decideWeakAiGate,
  hashWeakAiInput,
  routeAfterWeakAi,
  WEAK_AI_KNN_SELECT,
  WEAK_AI_KNN_SET_LOCAL,
} from './fast_path.js';

describe('W14 weak-AI cascade', () => {
  it('requires top-1 >= 0.90 and margin >= 0.08 for fast_path', () => {
    assert.equal(
      decideWeakAiGate({
        enabled: true,
        labelledCount: 200,
        shadowRequired: 200,
        top1: 0.91,
        top2: 0.82,
        minConfidence: 0.9,
        minMargin: 0.08,
      }),
      'fast_path',
    );
    assert.equal(
      decideWeakAiGate({
        enabled: true,
        labelledCount: 200,
        shadowRequired: 200,
        top1: 0.95,
        top2: 0.9,
        minConfidence: 0.9,
        minMargin: 0.08,
      }),
      'slow_path',
    );
  });

  it('stays in shadow until 200 labelled samples and never answers', () => {
    assert.equal(
      decideWeakAiGate({
        enabled: true,
        labelledCount: 199,
        shadowRequired: 200,
        top1: 0.99,
        top2: 0.1,
        minConfidence: 0.9,
        minMargin: 0.08,
      }),
      'shadow',
    );
    assert.match(hashWeakAiInput('kitna baki hai'), /^[a-f0-9]{64}$/);
    assert.notEqual(hashWeakAiInput('kitna baki hai'), 'kitna baki hai');
  });

  it('keeps financial intents on HITL even at AUTO_REPLY + fast path', () => {
    assert.equal(
      routeAfterWeakAi({
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours'],
        text: 'what is my outstanding balance',
        isGroup: false,
        top1Financial: false,
      }),
      'hitl',
    );
    assert.equal(
      routeAfterWeakAi({
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours'],
        text: 'shop hours today',
        isGroup: false,
        top1Financial: true,
      }),
      'hitl',
    );
  });

  it('runs k-NN in Postgres with SET LOCAL statement_timeout, not a Node scan', () => {
    assert.match(WEAK_AI_KNN_SET_LOCAL, /SET LOCAL statement_timeout/);
    assert.match(WEAK_AI_KNN_SELECT, /intent_embeddings/);
    assert.match(WEAK_AI_KNN_SELECT, /LIMIT 2/);
    assert.equal(WEAK_AI_KNN_SELECT.includes('SELECT * FROM intent_embeddings'), false);
  });
});
