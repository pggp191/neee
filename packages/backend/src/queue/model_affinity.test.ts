import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  P1_WORKER_CONCURRENCY,
  P2_WORKER_CONCURRENCY,
  GWEN_P1_QUEUE,
  GWEN_P2_QUEUE,
  queueLaneForJob,
} from './lanes.js';

describe('P1/P2 queue isolation', () => {
  it('sends OCR to the P2 queue and comms/outbox to P1', () => {
    assert.equal(queueLaneForJob('document_ocr'), 'p2');
    assert.equal(queueLaneForJob('outbox_tick'), 'p1');
    assert.equal(queueLaneForJob('interactive_comms'), 'p1');
    assert.equal(GWEN_P1_QUEUE, 'gwen-p1');
    assert.equal(GWEN_P2_QUEUE, 'gwen-jobs');
    assert.notEqual(GWEN_P1_QUEUE, GWEN_P2_QUEUE);
  });

  it('keeps OCR concurrency at 1 and allows P1 comms to overlap', () => {
    assert.equal(P2_WORKER_CONCURRENCY, 1);
    assert.equal(P1_WORKER_CONCURRENCY, 5);
  });
});
