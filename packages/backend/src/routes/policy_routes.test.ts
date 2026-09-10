import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  ContactPolicyDeleteParamsSchema,
  ContactPolicyDeleteResultSchema,
  ContactPolicyListQuerySchema,
  ContactPolicyUpsertSchema,
  ContactPolicyWriteResultSchema,
  StacyStatusSchema,
  decideContactPolicyWrite,
} from '@gwen/shared';
import { refuseAutoReplyFinancialInquiry } from './policy_routes.js';

describe('GET /api/policies query', () => {
  it('defaults limit 20 and offset 0', () => {
    const parsed = ContactPolicyListQuerySchema.parse({});
    assert.equal(parsed.limit, 20);
    assert.equal(parsed.offset, 0);
  });
});

describe('POST /api/policies financial AUTO_REPLY gate', () => {
  it('refuses AUTO_REPLY on kitna balance and payment topics', () => {
    const kitna = refuseAutoReplyFinancialInquiry({
      policyType: 'AUTO_REPLY',
      allowedTopics: ['kitna balance'],
    });
    assert.ok(kitna);
    assert.match(kitna, /financial/i);

    const payment = refuseAutoReplyFinancialInquiry({
      policyType: 'AUTO_REPLY',
      allowedTopics: ['payment'],
    });
    assert.ok(payment);
    assert.match(payment, /payment/i);
  });

  it('allows AUTO_REPLY for non-financial catalogue topics', () => {
    const ok = refuseAutoReplyFinancialInquiry({
      policyType: 'AUTO_REPLY',
      allowedTopics: ['catalogue', 'delivery_status'],
    });
    assert.equal(ok, null);
  });

  it('does not use this AUTO_REPLY-only gate for HITL_APPROVAL / IGNORED / INSTANT_ALERT', () => {
    assert.equal(
      refuseAutoReplyFinancialInquiry({
        policyType: 'HITL_APPROVAL',
        allowedTopics: ['catalogue'],
      }),
      null,
    );
    assert.equal(
      refuseAutoReplyFinancialInquiry({
        policyType: 'IGNORED',
        allowedTopics: [],
      }),
      null,
    );
    assert.equal(
      refuseAutoReplyFinancialInquiry({
        policyType: 'INSTANT_ALERT',
        allowedTopics: [],
      }),
      null,
    );
  });
});

describe('decideContactPolicyWrite (shared)', () => {
  it('refuses financial allowed_topics listed in the W3 regex', () => {
    for (const topic of [
      'balance',
      'statement',
      'outstanding',
      'amount due',
      'credit limit',
      'payment status',
      'settlement',
      'kitna',
      'baki',
      'udhaar',
      'due date',
    ]) {
      const blocked = decideContactPolicyWrite({
        policyType: 'HITL_APPROVAL',
        allowedTopics: [topic],
      });
      assert.equal(blocked.ok, false, topic);
    }
  });

  it('requires at least one non-financial topic for AUTO_REPLY', () => {
    const empty = decideContactPolicyWrite({ policyType: 'AUTO_REPLY', allowedTopics: [] });
    assert.equal(empty.ok, false);
  });
});

describe('POST /api/policies/:id/delete contract', () => {
  it('requires a UUID id and returns { ok, deletedId }', () => {
    assert.equal(ContactPolicyDeleteParamsSchema.safeParse({ id: 'nope' }).success, false);
    const id = '11111111-1111-4111-8111-111111111111';
    const parsed = ContactPolicyDeleteParamsSchema.parse({ id });
    assert.equal(parsed.id, id);
    const result = ContactPolicyDeleteResultSchema.parse({ ok: true, deletedId: id });
    assert.equal(result.ok, true);
    assert.equal(result.deletedId, id);
  });
});

describe('POST /api/policies write result', () => {
  it('carries created so the route can return 201 vs 200', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const created = ContactPolicyWriteResultSchema.parse({
      created: true,
      policy: {
        id,
        phoneNumber: '+919876543210',
        contactName: 'Vendor',
        policyType: 'HITL_APPROVAL',
        notes: null,
        allowedTopics: [],
        createdAt: new Date('2026-08-28T00:00:00.000Z'),
        updatedAt: new Date('2026-08-28T00:00:00.000Z'),
      },
    });
    assert.equal(created.created, true);
  });
});

describe('GET /api/policies/stacy-status contract', () => {
  it('exposes connection state and QR readiness timestamp', () => {
    const status = StacyStatusSchema.parse({
      state: 'QR_READY',
      authDir: './data/whatsapp_auth',
      qrAvailable: true,
      lastQrAt: '2026-08-28T00:00:00.000Z',
      lastOpenAt: null,
      silentForMs: 0,
    });
    assert.equal(status.state, 'QR_READY');
    assert.equal(status.lastQrAt, '2026-08-28T00:00:00.000Z');
  });
});

describe('policy route RBAC', () => {
  it('binds GET/POST/delete to requireRole admin (clerk is 403)', () => {
    const src = readFileSync(new URL('./policy_routes.ts', import.meta.url), 'utf8');
    assert.equal((src.match(/requireRole\('admin'\)/g) ?? []).length >= 3, true);
    assert.match(src, /return reply\.status\(400\)\.send\(\{ error: blocked \}\)/);
  });
});
