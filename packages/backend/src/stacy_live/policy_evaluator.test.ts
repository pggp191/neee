import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  burstPlainText,
  decideStacyDispatch,
  dispatchBurst,
  policyLookupKeys,
  resolveInboundPolicy,
  type BurstDispatchPorts,
  type InboundContactPolicy,
} from './policy_evaluator.js';
import { InboundBurstSchema } from '@gwen/shared';

const now = new Date('2026-08-28T00:00:00.000Z');

function burst(contactKey: string, body: string) {
  return InboundBurstSchema.parse({
    contactKey,
    items: [{ kind: 'text', body, receivedAt: now }],
  });
}

function ports(policy: InboundContactPolicy): BurstDispatchPorts & {
  alerts: string[];
  replies: Array<{ phone: string; text: string }>;
  hitl: Array<{ contactKey: string; financial: boolean; recipientPhone: string }>;
  audits: string[];
} {
  const alerts: string[] = [];
  const replies: Array<{ phone: string; text: string }> = [];
  const hitl: Array<{ contactKey: string; financial: boolean; recipientPhone: string }> = [];
  const audits: string[] = [];
  return {
    alerts,
    replies,
    hitl,
    audits,
    evaluatePolicy: async () => policy,
    sendInstantAlert: async (input) => {
      alerts.push(input.text);
      audits.push('WHATSAPP_INSTANT_ALERT');
    },
    queueAutoReply: async (input) => {
      replies.push({ phone: input.recipientPhone, text: input.messageText });
      audits.push('WHATSAPP_AUTO_REPLY_QUEUED');
    },
    queueHitl: async (input) => {
      hitl.push({
        contactKey: input.contactKey,
        financial: input.financial,
        recipientPhone: input.recipientPhone,
      });
      audits.push('WHATSAPP_HITL_QUEUED');
    },
  };
}

describe('policyLookupKeys', () => {
  it('adds E.164 for a WhatsApp user JID and keeps a group JID intact', () => {
    assert.deepEqual(policyLookupKeys('919876543210@s.whatsapp.net').sort(), [
      '+919876543210',
      '919876543210@s.whatsapp.net',
    ]);
    assert.deepEqual(policyLookupKeys('120363042@g.us'), ['120363042@g.us']);
  });
});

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
  });
});

describe('decideStacyDispatch', () => {
  it('drops IGNORED and bypasses AUTO_REPLY for INSTANT_ALERT', () => {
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

  it('never auto-replies financial text or groups', () => {
    assert.equal(
      decideStacyDispatch({
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours'],
        text: 'what is my outstanding balance',
        isGroup: false,
      }),
      'hitl',
    );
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

  it('auto-replies only a matched non-financial topic on AUTO_REPLY', () => {
    assert.equal(
      decideStacyDispatch({
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours'],
        text: 'what are your hours',
        isGroup: false,
      }),
      'auto_reply',
    );
    assert.equal(
      decideStacyDispatch({
        policyType: 'AUTO_REPLY',
        allowedTopics: ['hours'],
        text: 'send the catalogue',
        isGroup: false,
      }),
      'hitl',
    );
  });
});

describe('dispatchBurst', () => {
  it('drops IGNORED with no Telegram and no WhatsApp send', async () => {
    const fake = ports({
      policyType: 'IGNORED',
      allowedTopics: [],
      contactName: 'Blocked',
    });
    const action = await dispatchBurst(burst('+919876543210', 'hello'), fake);
    assert.equal(action, 'drop');
    assert.equal(fake.alerts.length, 0);
    assert.equal(fake.replies.length, 0);
    assert.equal(fake.hitl.length, 0);
    assert.equal(fake.audits.length, 0);
  });

  it('sends INSTANT_ALERT directly and does not queue AUTO_REPLY', async () => {
    const fake = ports({
      policyType: 'INSTANT_ALERT',
      allowedTopics: [],
      contactName: 'Watch',
    });
    const action = await dispatchBurst(burst('+919876543210', 'line down'), fake);
    assert.equal(action, 'instant_alert');
    assert.equal(fake.alerts.length, 1);
    assert.match(fake.alerts[0], /instant alert/i);
    assert.deepEqual(fake.audits, ['WHATSAPP_INSTANT_ALERT']);
    assert.equal(fake.replies.length, 0);
  });

  it('queues WhatsApp AUTO_REPLY only for a matched non-financial topic', async () => {
    const fake = ports({
      policyType: 'AUTO_REPLY',
      allowedTopics: ['hours'],
      contactName: 'Desk',
    });
    const action = await dispatchBurst(burst('+919876543210', 'what are your hours'), fake);
    assert.equal(action, 'auto_reply');
    assert.equal(fake.replies.length, 1);
    assert.equal(fake.replies[0].phone, '+919876543210');
    assert.deepEqual(fake.audits, ['WHATSAPP_AUTO_REPLY_QUEUED']);
    assert.equal(fake.hitl.length, 0);
  });

  it('HITLs a financial question and never auto-replies a total', async () => {
    const fake = ports({
      policyType: 'AUTO_REPLY',
      allowedTopics: ['hours'],
      contactName: 'Desk',
    });
    const action = await dispatchBurst(burst('+919876543210', 'kitna balance hai'), fake);
    assert.equal(action, 'hitl');
    assert.equal(fake.replies.length, 0);
    assert.equal(fake.hitl.length, 1);
    assert.equal(fake.hitl[0].financial, true);
    assert.equal(fake.hitl[0].recipientPhone, '+919876543210');
    assert.deepEqual(fake.audits, ['WHATSAPP_HITL_QUEUED']);
  });

  it('HITLs when weak-AI marks the intent financial even on AUTO_REPLY', async () => {
    const fake = ports({
      policyType: 'AUTO_REPLY',
      allowedTopics: ['hours'],
      contactName: 'Desk',
    });
    fake.routeWeakAi = async () => ({ top1Financial: true });
    const action = await dispatchBurst(burst('+919876543210', 'shop hours today'), fake);
    assert.equal(action, 'hitl');
    assert.equal(fake.replies.length, 0);
    assert.equal(fake.hitl[0]?.financial, true);
  });

  it('joins voice transcripts into the burst text without OCR totals', () => {
    const parsed = InboundBurstSchema.parse({
      contactKey: '+9198',
      items: [
        { kind: 'text', body: 'please check', receivedAt: now },
        {
          kind: 'voice',
          transcript: 'challan ready',
          sourcePath: '/uploads/voice/a.ogg',
          timedOut: false,
          receivedAt: now,
        },
        {
          kind: 'document',
          intakeJobId: '11111111-1111-4111-8111-111111111111',
          mimeType: 'application/pdf',
          originalPath: '/uploads/doc.pdf',
          receivedAt: now,
        },
      ],
    });
    assert.equal(burstPlainText(parsed), 'please check\nchallan ready');
  });
});
