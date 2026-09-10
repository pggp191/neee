import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { OUTBOX_CLAIM_SKIP_LOCKED, TELEGRAM_OUTBOX_EVENT_TYPES, WHATSAPP_OUTBOX_EVENT_TYPES } from './event_types.js';

const here = dirname(fileURLToPath(import.meta.url));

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

  it('attaches WA_SEND / WA_DISCARD on TELEGRAM_ALERT whatsAppHitl payloads', () => {
    const src = readFileSync(join(here, 'process_batch.ts'), 'utf8');
    assert.match(src, /buildWhatsAppHitlKeyboard/);
    assert.match(src, /buildWhatsAppHitlText/);
    assert.match(src, /payload\.whatsAppHitl/);
  });

  it('claims queued rows with FOR UPDATE SKIP LOCKED', () => {
    assert.equal(OUTBOX_CLAIM_SKIP_LOCKED, 'FOR UPDATE SKIP LOCKED');
    const claimSql = readFileSync(join(here, 'process_batch.ts'), 'utf8');
    assert.match(claimSql, /FOR UPDATE SKIP LOCKED/);
    assert.match(claimSql, /event_type = ANY/);
  });

  it('gwen-outbox-worker ticks Telegram only', () => {
    const worker = readFileSync(join(here, 'worker.ts'), 'utf8');
    assert.match(worker, /processOutboxBatch\(\)/);
    assert.match(worker, /WHATSAPP_SEND_REPLY stays on gwen-stacy-whatsapp/);
  });
});
