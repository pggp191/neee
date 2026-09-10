import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { isFinancialIntentText, TelegramCallbackActionSchema, type WhatsAppHitlCard } from '@gwen/shared';
import {
  TELEGRAM_CALLBACK_DATA_MAX_BYTES,
  buildWhatsAppHitlKeyboard,
  buildWhatsAppHitlText,
} from './card_templates.js';
import { decideWaHitlTap, proposeWhatsAppHitlDraft } from './wa_hitl.js';

const here = dirname(fileURLToPath(import.meta.url));
const actionId = '11111111-1111-4111-8111-111111111111';

function card(over: Partial<WhatsAppHitlCard> = {}): WhatsAppHitlCard {
  return {
    actionId,
    recipientPhone: '+919876543210',
    contactName: 'Desk',
    inboundText: 'what are your hours',
    draftReply: 'Noted, Desk.',
    financial: false,
    ...over,
  };
}

describe('WhatsApp HITL card (File 06)', () => {
  it('emits WA_SEND / WA_DISCARD callback_data within Telegram 64-byte limit', () => {
    const row = buildWhatsAppHitlKeyboard(actionId)[0];
    assert.equal(row[0]?.callback_data, `WA_SEND:${actionId}`);
    assert.equal(row[1]?.callback_data, `WA_DISCARD:${actionId}`);
    assert.ok(Buffer.byteLength(row[0].callback_data ?? '', 'utf8') < TELEGRAM_CALLBACK_DATA_MAX_BYTES);
    assert.ok(Buffer.byteLength(row[1].callback_data ?? '', 'utf8') < TELEGRAM_CALLBACK_DATA_MAX_BYTES);
    TelegramCallbackActionSchema.parse('WA_SEND');
    TelegramCallbackActionSchema.parse('WA_DISCARD');
  });

  it('renders File 06 copy with escaped inbound text', () => {
    const text = buildWhatsAppHitlText({
      contactName: 'Desk_One',
      recipientPhone: '+919876543210',
      inboundText: 'hours *today*',
      draftReply: 'Noted, Desk.',
    });
    assert.match(text, /Inbound WhatsApp Action/);
    assert.match(text, /Dispatch this reply/);
    assert.match(text, /Desk\\_One/);
    assert.match(text, /hours \\\*today\\\*/);
    assert.equal(text.includes('kitna baki'), false);
  });

  it('proposes a non-financial canned draft for financial inbound', () => {
    const draft = proposeWhatsAppHitlDraft({
      contactName: 'Desk',
      inboundText: 'kitna baki hai',
      financial: true,
      hasDocumentStub: false,
    });
    assert.equal(isFinancialIntentText(draft), false);
    assert.equal(draft.includes('baki'), false);
    assert.match(draft, /confirm from our records/);
  });

  it('proposes a document stub draft when there is no inbound text', () => {
    const draft = proposeWhatsAppHitlDraft({
      contactName: 'Desk',
      inboundText: '  ',
      financial: false,
      hasDocumentStub: true,
    });
    assert.equal(isFinancialIntentText(draft), false);
    assert.match(draft, /document/);
  });
});

describe('decideWaHitlTap', () => {
  it('queues Send of a non-financial draft and never a Tally event', () => {
    const decided = decideWaHitlTap({
      action: 'WA_SEND',
      alreadyConsumed: false,
      card: card(),
    });
    assert.equal(decided.ok, true);
    if (!decided.ok || decided.kind !== 'send') throw new Error('expected send');
    assert.equal(decided.messageText, 'Noted, Desk.');
    assert.equal(decided.recipientPhone, '+919876543210');
  });

  it('discards without a WhatsApp send', () => {
    const decided = decideWaHitlTap({
      action: 'WA_DISCARD',
      alreadyConsumed: false,
      card: card(),
    });
    assert.deepEqual(decided, { ok: true, kind: 'discard' });
  });

  it('is a no-op on a second tap', () => {
    const decided = decideWaHitlTap({
      action: 'WA_SEND',
      alreadyConsumed: true,
      card: card(),
    });
    assert.deepEqual(decided, { ok: false, reason: 'Already handled' });
  });

  it('refuses Send when the draft itself is financial wording', () => {
    const decided = decideWaHitlTap({
      action: 'WA_SEND',
      alreadyConsumed: false,
      card: card({ draftReply: 'Your outstanding balance is ready', financial: true }),
    });
    assert.equal(decided.ok, false);
    if (decided.ok) throw new Error('expected refuse');
    assert.match(decided.reason, /Financial wording/);
  });

  it('allows Send of the canned ack after a financial inbound', () => {
    const draft = proposeWhatsAppHitlDraft({
      contactName: 'Desk',
      inboundText: 'kitna baki hai',
      financial: true,
      hasDocumentStub: false,
    });
    const decided = decideWaHitlTap({
      action: 'WA_SEND',
      alreadyConsumed: false,
      card: card({ inboundText: 'kitna baki hai', draftReply: draft, financial: true }),
    });
    assert.equal(decided.ok, true);
    if (!decided.ok || decided.kind !== 'send') throw new Error('expected send');
    assert.equal(isFinancialIntentText(decided.messageText), false);
  });
});

describe('WA HITL wiring', () => {
  it('applyWaHitlCallback enqueues WHATSAPP_SEND_REPLY and never Tally', () => {
    const src = readFileSync(join(here, 'wa_hitl.ts'), 'utf8');
    assert.match(src, /eventType: 'WHATSAPP_SEND_REPLY'/);
    assert.match(src, /WHATSAPP_HITL_SENT/);
    assert.match(src, /WHATSAPP_HITL_DISCARDED/);
    assert.equal(src.includes('TALLY_'), false);
    assert.equal(src.includes('exported_to_tally'), false);
  });

  it('webhook handles WA_SEND / WA_DISCARD after verifyTelegramActor', () => {
    const src = readFileSync(join(here, '../webhooks/telegram.ts'), 'utf8');
    assert.match(src, /verifyTelegramActor/);
    assert.match(src, /action === 'WA_SEND' \|\| action === 'WA_DISCARD'/);
    assert.match(src, /applyWaHitlCallback/);
    const sendIdx = src.indexOf("action === 'WA_SEND'");
    const ignoreIdx = src.indexOf("action !== 'APPROVE' && action !== 'REJECT'");
    assert.ok(sendIdx > 0 && ignoreIdx > sendIdx);
  });

  it('outbox Telegram worker attaches the Send/Discard keyboard', () => {
    const src = readFileSync(join(here, '../outbox/process_batch.ts'), 'utf8');
    assert.match(src, /buildWhatsAppHitlKeyboard/);
    assert.match(src, /payload\.whatsAppHitl/);
  });

  it('queueHitl stores actionId as the TELEGRAM_ALERT row id', () => {
    const src = readFileSync(join(here, '../stacy_live/policy_evaluator.ts'), 'utf8');
    assert.match(src, /id: actionId/);
    assert.match(src, /whatsAppHitl/);
    assert.match(src, /proposeWhatsAppHitlDraft/);
  });

  it('callback_data with a random UUID stays under 64 bytes', () => {
    const id = randomUUID();
    assert.ok(Buffer.byteLength(`WA_SEND:${id}`, 'utf8') <= TELEGRAM_CALLBACK_DATA_MAX_BYTES);
  });
});
