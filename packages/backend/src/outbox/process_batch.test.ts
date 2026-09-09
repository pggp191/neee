import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TELEGRAM_OUTBOX_EVENT_TYPES, WHATSAPP_OUTBOX_EVENT_TYPES } from './event_types.js';

describe('outbox process split (one Baileys socket)', () => {
  it('keeps Telegram events off the Stacy worker type list', () => {
    assert.deepEqual([...TELEGRAM_OUTBOX_EVENT_TYPES], [
      'TELEGRAM_APPROVAL_REQUEST',
      'TELEGRAM_ALERT',
    ]);
    assert.equal(
      (TELEGRAM_OUTBOX_EVENT_TYPES as readonly string[]).includes('WHATSAPP_SEND_REPLY'),
      false,
    );
  });

  it('sends WHATSAPP_SEND_REPLY only from the Stacy type list', () => {
    assert.deepEqual([...WHATSAPP_OUTBOX_EVENT_TYPES], ['WHATSAPP_SEND_REPLY']);
  });
});
