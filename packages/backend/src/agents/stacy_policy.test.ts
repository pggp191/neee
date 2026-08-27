import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decideStacyDispatch } from './stacy_policy.js';

describe('decideStacyDispatch (W3 financial HITL)', () => {
  it('never auto-replies a balance or statement question', () => {
    for (const text of [
      'what is my outstanding balance',
      'please send the statement',
      'kitna baki hai',
      'how much is due',
    ]) {
      assert.equal(
        decideStacyDispatch({
          policyType: 'AUTO_REPLY',
          allowedTopics: ['greeting', 'hours'],
          text,
          isGroup: false,
        }),
        'hitl',
        text,
      );
    }
  });

  it('auto-replies only a known non-financial topic on AUTO_REPLY', () => {
    assert.equal(
      decideStacyDispatch({
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours', 'address'],
        text: 'what are your hours',
        isGroup: false,
      }),
      'auto_reply',
    );
  });

  it('drops IGNORED and bypasses the window for INSTANT_ALERT', () => {
    assert.equal(
      decideStacyDispatch({
        policyType: 'IGNORED',
        allowedTopics: [],
        text: 'hello',
        isGroup: false,
      }),
      'drop',
    );
    assert.equal(
      decideStacyDispatch({
        policyType: 'INSTANT_ALERT',
        allowedTopics: [],
        text: 'factory fire',
        isGroup: false,
      }),
      'instant_alert',
    );
  });

  it('never auto-replies in a group', () => {
    assert.equal(
      decideStacyDispatch({
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours'],
        text: 'what are your hours',
        isGroup: true,
      }),
      'hitl',
    );
  });

  it('sends unknown numbers and HITL_APPROVAL to HITL, not AUTO_REPLY', () => {
    assert.equal(
      decideStacyDispatch({
        policyType: 'HITL_APPROVAL',
        allowedTopics: ['hours'],
        text: 'what are your hours',
        isGroup: false,
      }),
      'hitl',
    );
  });
});
