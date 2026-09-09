import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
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

  it('dead-letter path never enqueues another outbox event', () => {
    const src = readFileSync(fileURLToPath(new URL('./dead_letter.ts', import.meta.url)), 'utf8');
    assert.equal(src.includes('insert(outboxEvents)'), false);
    assert.match(src, /sendDirectTelegramAlert/);
    assert.match(src, /OUTBOX_DEAD_LETTER/);
  });
});
