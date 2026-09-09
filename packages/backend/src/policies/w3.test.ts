import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ContactPolicyUpsertSchema,
  decideContactPolicyWrite,
} from '@gwen/shared';

describe('decideContactPolicyWrite', () => {
  it('requires a non-financial topic for AUTO_REPLY', () => {
    const empty = decideContactPolicyWrite({ policyType: 'AUTO_REPLY', allowedTopics: [] });
    assert.equal(empty.ok, false);
    const ok = decideContactPolicyWrite({
      policyType: 'AUTO_REPLY',
      allowedTopics: ['delivery_status', ' Delivery_Status '],
    });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.deepEqual(ok.topics, ['delivery_status']);
  });

  it('refuses a financial allowed topic even on HITL_APPROVAL', () => {
    const blocked = decideContactPolicyWrite({
      policyType: 'HITL_APPROVAL',
      allowedTopics: ['balance'],
    });
    assert.equal(blocked.ok, false);
  });

  it('allows IGNORED with no topics', () => {
    const ignored = decideContactPolicyWrite({ policyType: 'IGNORED', allowedTopics: [] });
    assert.equal(ignored.ok, true);
  });
});

describe('ContactPolicyUpsertSchema', () => {
  it('requires E.164 with a leading plus', () => {
    const missingPlus = ContactPolicyUpsertSchema.safeParse({
      phoneNumber: '919876543210',
      contactName: 'Vendor',
      policyType: 'HITL_APPROVAL',
    });
    assert.equal(missingPlus.success, false);
    const ok = ContactPolicyUpsertSchema.parse({
      phoneNumber: '+919876543210',
      contactName: 'Vendor',
      policyType: 'HITL_APPROVAL',
    });
    assert.equal(ok.phoneNumber, '+919876543210');
  });
});
