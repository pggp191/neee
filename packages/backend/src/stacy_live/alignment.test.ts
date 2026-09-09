import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decideStacyDispatch, resolveInboundPolicy } from './policy_evaluator.js';
import { shouldAlertDeadMan, DEAD_MAN_SILENT_MS, QrSessionWatcher } from './qr_service.js';
import { outboundJitterMs, OUTBOUND_JITTER_MAX_MS, OUTBOUND_JITTER_MIN_MS } from './stacy_manager.js';
import { stacyBurstInflightKey, stacyBurstKey, stacyBurstNextKey, waBurstKey } from './burst_buffer.js';

describe('resolveInboundPolicy', () => {
  it('unknown numbers are HITL, never AUTO_REPLY', () => {
    const unknown = resolveInboundPolicy(null, false);
    assert.equal(unknown.policyType, 'HITL_APPROVAL');
    assert.equal(unknown.contactName, 'Unknown');
  });

  it('degrades group AUTO_REPLY to HITL_APPROVAL', () => {
    const group = resolveInboundPolicy(
      {
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours'],
        contactName: 'Shop group',
      },
      true,
    );
    assert.equal(group.policyType, 'HITL_APPROVAL');
    assert.deepEqual(group.allowedTopics, ['hours']);
  });
});

describe('decideStacyDispatch financial HITL', () => {
  it('routes balance / outstanding / due date to HITL at AUTO_REPLY', () => {
    for (const text of ['what is my outstanding balance', 'due date for the bill']) {
      assert.equal(
        decideStacyDispatch({
          policyType: 'AUTO_REPLY',
          allowedTopics: ['hours'],
          text,
          isGroup: false,
        }),
        'hitl',
        text,
      );
    }
  });
});

describe('QrSessionWatcher dead-man', () => {
  it('alerts only after 60s of silence and only once', () => {
    assert.equal(DEAD_MAN_SILENT_MS, 60_000);
    assert.equal(shouldAlertDeadMan(59_000, false), false);
    assert.equal(shouldAlertDeadMan(60_001, false), true);
    assert.equal(shouldAlertDeadMan(120_000, true), false);
  });

  it('starts un-alerted and uses a single-fire slot', () => {
    QrSessionWatcher.resetForTests();
    assert.equal(QrSessionWatcher.isAlerted(), false);
  });
});

describe('StacyLiveManager outbound jitter', () => {
  it('stays inside 1.5s–4s', () => {
    for (let i = 0; i < 40; i += 1) {
      const ms = outboundJitterMs();
      assert.ok(ms >= OUTBOUND_JITTER_MIN_MS);
      assert.ok(ms <= OUTBOUND_JITTER_MAX_MS);
    }
  });
});

describe('burst_buffer CLAUDE.md aliases', () => {
  it('does not open a second Redis namespace', () => {
    assert.equal(stacyBurstKey('+9198'), waBurstKey('+9198'));
    assert.equal(stacyBurstNextKey('+9198'), 'wa:burst:+9198:next');
    assert.equal(stacyBurstInflightKey('+9198'), 'wa:burst:+9198:inflight');
  });
});
