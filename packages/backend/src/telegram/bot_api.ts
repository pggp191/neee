import { env } from '../config/env.js';

function escapeMarkdown(text: string): string {
  return text.replace(/([_*`\[\]])/g, '\\$1');
}

/** E.164-ish digit runs — never paste a customer phone into a DLQ alert. */
const CUSTOMER_PHONE_RE = /\+?[1-9]\d{9,14}/g;

export function redactCustomerPhones(text: string): string {
  return text.replace(CUSTOMER_PHONE_RE, '[redacted]');
}

export function buildOutboxDeadLetterText(params: {
  eventType: string;
  eventId: string;
  attempts: number;
  error: string;
}): string {
  const error = escapeMarkdown(redactCustomerPhones(params.error));
  return `🚨 *Outbox Event Failed Permanently*\nEvent: \`${params.eventType}\`\nEntity: \`${params.eventId}\`\nAttempts: ${params.attempts}\nError: ${error}`;
}

/** BotFather tokens look like `123456789:AAH...`. Placeholders must never hit the API. */
export function inspectTelegramDispatchConfig(
  token: string,
  chatId: string,
): { ok: true } | { ok: false; reason: string } {
  const trimmedToken = token.trim();
  const trimmedChat = chatId.trim();
  if (
    /^your_/i.test(trimmedToken) ||
    /bot_token_here/i.test(trimmedToken) ||
    trimmedToken.length < 20
  ) {
    return {
      ok: false,
      reason: 'TELEGRAM_BOT_TOKEN is still the placeholder; set the BotFather token',
    };
  }
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(trimmedToken)) {
    return {
      ok: false,
      reason: 'TELEGRAM_BOT_TOKEN is not a BotFather token (expected numeric_id:secret)',
    };
  }
  if (/^your_/i.test(trimmedChat) || /chat_id_here/i.test(trimmedChat)) {
    return {
      ok: false,
      reason: 'TELEGRAM_ADMIN_CHAT_ID is still the placeholder; set the numeric chat id',
    };
  }
  if (!/^-?\d+$/.test(trimmedChat)) {
    return {
      ok: false,
      reason: 'TELEGRAM_ADMIN_CHAT_ID must be a numeric chat id (private chats equal from.id)',
    };
  }
  return { ok: true };
}

function telegramBotToken(): string {
  return env.TELEGRAM_BOT_TOKEN.trim().replace(/^["']|["']$/g, '');
}

function telegramAdminChatId(): string {
  return env.TELEGRAM_ADMIN_CHAT_ID.trim();
}

export function telegramDispatchReady(): { ok: true } | { ok: false; reason: string } {
  return inspectTelegramDispatchConfig(telegramBotToken(), telegramAdminChatId());
}

let botApiUnauthorizedUntilMs = 0;
const BOT_API_UNAUTHORIZED_COOLDOWN_MS = 60_000;

function botApiUnauthorizedCooldown(): boolean {
  return Date.now() < botApiUnauthorizedUntilMs;
}

function noteBotApiUnauthorized(): void {
  botApiUnauthorizedUntilMs = Date.now() + BOT_API_UNAUTHORIZED_COOLDOWN_MS;
  console.error(
    '[telegram] TELEGRAM_BOT_TOKEN was rejected (HTTP 401). Recopy it from BotFather /token into .env; do not paste the token in chat. Cooling down 60s.',
  );
}

export function formatTelegramFetchCause(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
  if (!cause || typeof cause !== 'object') return err.message;
  const code = typeof cause.code === 'string' ? cause.code : '';
  const message = typeof cause.message === 'string' ? cause.message.split(';')[0] : '';
  return [err.message, code, message].filter(Boolean).join(': ');
}

export async function sendDirectTelegramAlert(text: string): Promise<boolean> {
  const ready = telegramDispatchReady();
  if (!ready.ok) {
    console.error(`[telegram] dead-letter alert skipped: ${ready.reason}`);
    return false;
  }
  if (botApiUnauthorizedCooldown()) return false;
  const url = `https://api.telegram.org/bot${telegramBotToken()}/sendMessage`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: telegramAdminChatId(),
        text,
        parse_mode: 'Markdown',
      }),
    });
    if (response.status === 401) {
      noteBotApiUnauthorized();
      return false;
    }
    if (!response.ok) {
      const body = await response.text();
      console.error(`[telegram] dead-letter alert HTTP ${response.status}: ${body.slice(0, 200)}`);
    }
    return response.ok;
  } catch (err) {
    console.error(`[telegram] dead-letter alert fetch failed: ${formatTelegramFetchCause(err)}`);
    return false;
  }
}

export async function sendTelegramPhotoPng(png: Buffer, caption: string): Promise<boolean> {
  const ready = telegramDispatchReady();
  if (!ready.ok) {
    console.error(`[telegram] photo skipped: ${ready.reason}`);
    return false;
  }
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`;
  try {
    const form = new FormData();
    form.append('chat_id', env.TELEGRAM_ADMIN_CHAT_ID);
    form.append('caption', caption);
    form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'qr.png');
    const response = await fetch(url, { method: 'POST', body: form });
    return response.ok;
  } catch {
    return false;
  }
}

export async function sendTelegramMessage(body: Record<string, unknown>): Promise<void> {
  const ready = telegramDispatchReady();
  if (!ready.ok) {
    throw new Error(ready.reason);
  }
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Telegram API ${response.status}: ${await response.text()}`);
  }
}

export async function editTelegramMessage(body: Record<string, unknown>): Promise<void> {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/editMessageText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function answerCallbackQuery(callbackQueryId: string, text: string): Promise<void> {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text, show_alert: true }),
  });
}

export { escapeMarkdown };
