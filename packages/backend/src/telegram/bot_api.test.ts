import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  inspectTelegramDispatchConfig,
  inspectTelegramWebhookUrl,
  buildOutboxDeadLetterText,
  redactCustomerPhones,
  formatTelegramFetchCause,
} from './bot_api.js';
import { formatInr } from '@gwen/shared';
import { readFileSync } from 'node:fs';

describe('inspectTelegramDispatchConfig', () => {
  it('refuses .env.example placeholders without calling Telegram', () => {
    const result = inspectTelegramDispatchConfig(
      'your_telegram_bot_token_here',
      'your_telegram_chat_id_here',
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /TELEGRAM_BOT_TOKEN/);
    }
  });

  it('refuses a placeholder chat id even when the token looks real', () => {
    const result = inspectTelegramDispatchConfig(
      '123456789:AAHplaceholderSecretValue12',
      'your_telegram_chat_id_here',
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /TELEGRAM_ADMIN_CHAT_ID/);
    }
  });

  it('accepts a BotFather token and numeric chat id', () => {
    const result = inspectTelegramDispatchConfig('123456789:AAHplaceholderSecretValue12', '9286655052');
    assert.equal(result.ok, true);
  });

  it('strips wrapping quotes before the BotFather shape check', () => {
    const result = inspectTelegramDispatchConfig(
      '"123456789:AAHplaceholderSecretValue12"',
      '9286655052',
    );
    assert.equal(result.ok, true);
  });
});

describe('inspectTelegramWebhookUrl', () => {
  it('refuses the File 01 placeholder host', () => {
    const result = inspectTelegramWebhookUrl('https://your-tunnel-domain.com/webhooks/telegram');
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /placeholder/);
  });

  it('requires https and the /webhooks/telegram path', () => {
    assert.equal(
      inspectTelegramWebhookUrl('http://gwen-hitl.trycloudflare.com/webhooks/telegram').ok,
      false,
    );
    assert.equal(inspectTelegramWebhookUrl('https://gwen-hitl.trycloudflare.com/api').ok, false);
  });

  it('accepts a non-placeholder https webhook path', () => {
    const result = inspectTelegramWebhookUrl('https://gwen-hitl.trycloudflare.com/webhooks/telegram');
    assert.equal(result.ok, true);
  });
});

describe('formatTelegramFetchCause', () => {
  it('surfaces TLS cause codes without the request URL', () => {
    const err = new Error('fetch failed') as Error & { cause: { code: string; message: string } };
    err.cause = {
      code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      message: 'unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca',
    };
    const formatted = formatTelegramFetchCause(err);
    assert.match(formatted, /UNABLE_TO_VERIFY_LEAF_SIGNATURE/);
    assert.equal(formatted.includes('api.telegram.org'), false);
    assert.equal(formatted.includes('--use-system-ca'), false);
  });
});

describe('outbox dead-letter Telegram text', () => {
  it('never includes a customer phone and names OUTBOX recovery fields', () => {
    const eventId = '3f9c1111-2222-4333-8444-555555555555';
    const text = buildOutboxDeadLetterText({
      eventType: 'WHATSAPP_SEND_REPLY',
      eventId,
      attempts: 5,
      error: 'Socket timeout for +919876543210 after 5 attempts',
    });
    assert.match(text, /Outbox Event Failed Permanently/);
    assert.match(text, /WHATSAPP_SEND_REPLY/);
    assert.match(text, new RegExp(eventId));
    assert.equal(text.includes('919876543210'), false);
    assert.equal(redactCustomerPhones('+919876543210 called'), '[redacted] called');
  });
});

describe('Telegram invoice card INR', () => {
  it('formats totals with Indian grouping via formatInr, not toFixed', () => {
    assert.match(formatInr(123456.78), /1,23,456\.78/);
    const src = readFileSync(new URL('./card_templates.ts', import.meta.url), 'utf8');
    assert.match(src, /formatInr\(params\.totalAmount\)/);
  });
});
