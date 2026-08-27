import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTerminalOutboxFailure, isUnalertedDeadLetter } from './dead_letter.js';

describe('outbox dead-letter gates', () => {
  it('treats retryCount >= maxRetries as terminal', () => {
    assert.equal(isTerminalOutboxFailure(5, 5), true);
    assert.equal(isTerminalOutboxFailure(6, 5), true);
    assert.equal(isTerminalOutboxFailure(4, 5), false);
  });

  it('recovery sweep matches status=failed AND alerted_at IS NULL', () => {
    assert.equal(isUnalertedDeadLetter({ status: 'failed', alertedAt: null }), true);
    assert.equal(isUnalertedDeadLetter({ status: 'failed', alertedAt: new Date() }), false);
    assert.equal(isUnalertedDeadLetter({ status: 'queued', alertedAt: null }), false);
    assert.equal(isUnalertedDeadLetter({ status: 'processing', alertedAt: null }), false);
  });
});
