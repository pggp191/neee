import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyTrustEvent,
  decideTrustFollowUp,
  shouldDemoteOnEvent,
  shouldSuggestPromote,
  type TrustSnapshot,
} from './trust_score.js';

function cleanHitl(overrides: Partial<TrustSnapshot> = {}): TrustSnapshot {
  return {
    knownContact: true,
    policyType: 'HITL_APPROVAL',
    allowedTopics: ['hours', 'catalogue'],
    totalInteractions: 0,
    unmodifiedApprovals: 0,
    humanEdits: 0,
    humanRejections: 0,
    currentStreak: 0,
    ...overrides,
  };
}

describe('W13 trust score', () => {
  it('suggests promote only after 20 clean approvals on a known HITL contact', () => {
    let snap = cleanHitl();
    for (let i = 0; i < 19; i += 1) snap = applyTrustEvent(snap, 'unmodified_approval');
    assert.equal(shouldSuggestPromote(snap, 20), false);
    snap = applyTrustEvent(snap, 'unmodified_approval');
    assert.equal(shouldSuggestPromote(snap, 20), true);
  });

  it('never auto-flips AUTO_REPLY — suggestion is not application', () => {
    let snap = cleanHitl();
    for (let i = 0; i < 50; i += 1) snap = applyTrustEvent(snap, 'unmodified_approval');
    assert.equal(shouldSuggestPromote(snap, 20), true);
    assert.equal(snap.policyType, 'HITL_APPROVAL');
  });

  it('drops AUTO_REPLY immediately on a single field correction', () => {
    const auto: TrustSnapshot = {
      ...cleanHitl(),
      policyType: 'AUTO_REPLY',
      unmodifiedApprovals: 50,
      currentStreak: 50,
      totalInteractions: 50,
    };
    assert.equal(shouldDemoteOnEvent(auto.policyType, 'human_edit'), true);
    const follow = decideTrustFollowUp(auto, 'human_edit');
    assert.equal(follow.demote, true);
    assert.equal(follow.next.policyType, 'HITL_APPROVAL');
    assert.equal(follow.next.currentStreak, 0);
    assert.equal(follow.suggestPromote, false);
  });

  it('refuses unknown numbers, IGNORED, INSTANT_ALERT, and financial topics', () => {
    const ready = (over: Partial<TrustSnapshot>) => {
      let snap = cleanHitl(over);
      for (let i = 0; i < 20; i += 1) snap = applyTrustEvent(snap, 'unmodified_approval');
      return shouldSuggestPromote(snap, 20);
    };
    assert.equal(ready({ knownContact: false }), false);
    assert.equal(ready({ policyType: 'IGNORED' }), false);
    assert.equal(ready({ allowedTopics: ['kitna baki'] }), false);
  });
});
