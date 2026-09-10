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
  const trimmedToken = token.trim().replace(/^["']|["']$/g, '');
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

export function inspectTelegramWebhookUrl(
  url: string,
): { ok: true } | { ok: false; reason: string } {
  const trimmed = url.trim();
  if (!/^https:\/\//i.test(trimmed)) {
    return { ok: false, reason: 'TELEGRAM_WEBHOOK_URL must be https' };
  }
  if (/your-tunnel-domain/i.test(trimmed) || /example\.com/i.test(trimmed)) {
    return {
      ok: false,
      reason: 'TELEGRAM_WEBHOOK_URL is still the Cloudflare tunnel placeholder',
    };
  }
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/$/, '') || '/';
    if (path !== '/webhooks/telegram') {
      return { ok: false, reason: 'TELEGRAM_WEBHOOK_URL path must be /webhooks/telegram' };
    }
  } catch {
    return { ok: false, reason: 'TELEGRAM_WEBHOOK_URL is not a valid URL' };
  }
  return { ok: true };
}

export function telegramBotToken(): string {
  return env.TELEGRAM_BOT_TOKEN.trim().replace(/^["']|["']$/g, '');
}

export function telegramAdminChatId(): string {
  return env.TELEGRAM_ADMIN_CHAT_ID.trim();
}

export function telegramDispatchReady(): { ok: true } | { ok: false; reason: string } {
  return inspectTelegramDispatchConfig(telegramBotToken(), telegramAdminChatId());
}

export function telegramWebhookReady(): { ok: true } | { ok: false; reason: string } {
  return inspectTelegramWebhookUrl(env.TELEGRAM_WEBHOOK_URL);
}

export async function setTelegramWebhook(): Promise<{ ok: true } | { ok: false; reason: string }> {
  const dispatch = telegramDispatchReady();
  if (!dispatch.ok) return dispatch;
  const urlReady = telegramWebhookReady();
  if (!urlReady.ok) return urlReady;
  if (botApiUnauthorizedCooldown()) {
    return { ok: false, reason: 'TELEGRAM_BOT_TOKEN was rejected (HTTP 401); waiting on cooldown' };
  }
  const api = `https://api.telegram.org/bot${telegramBotToken()}/setWebhook`;
  try {
    const response = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: env.TELEGRAM_WEBHOOK_URL.trim(),
        secret_token: env.TELEGRAM_WEBHOOK_SECRET,
        allowed_updates: ['message', 'callback_query'],
      }),
    });
    if (response.status === 401) {
      noteBotApiUnauthorized();
      return { ok: false, reason: 'Telegram API 401 Unauthorized' };
    }
    if (!response.ok) {
      const body = await response.text();
      return { ok: false, reason: `Telegram API ${response.status}: ${body.slice(0, 200)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: formatTelegramFetchCause(err) };
  }
}

let botApiUnauthorizedUntilMs = 0;
const BOT_API_UNAUTHORIZED_COOLDOWN_MS = 60_000;

function botApiUnauthorizedCooldown(): boolean {
  return Date.now() < botApiUnauthorizedUntilMs;
}

function noteBotApiUnauthorized(): void {
  const alreadyCooling = botApiUnauthorizedCooldown();
  botApiUnauthorizedUntilMs = Date.now() + BOT_API_UNAUTHORIZED_COOLDOWN_MS;
  if (alreadyCooling) return;
  console.error(
    '[telegram] TELEGRAM_BOT_TOKEN was rejected (HTTP 401). Recopy it from BotFather /token into .env; do not paste the token in chat. Cooling down 60s.',
  );
}

export function isTelegramBotApiCoolingDown(): boolean {
  return botApiUnauthorizedCooldown();
}

export function formatTelegramFetchCause(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
  if (!cause || typeof cause !== 'object') return err.message;
  const code = typeof cause.code === 'string' ? cause.code : '';
  const message = typeof cause.message === 'string' ? cause.message.split(';')[0] : '';
  return [err.message, code, message].filter(Boolean).join(': ');
}

export type TelegramWebhookInfo = {
  url: string;
  lastErrorDate: number | null;
  pendingUpdateCount: number;
};

type TelegramGetWebhookInfoBody = {
  ok?: boolean;
  description?: string;
  result?: {
    url?: string;
    last_error_date?: number;
    pending_update_count?: number;
  };
};

export async function fetchTelegramWebhookInfo(): Promise<
  { ok: true; info: TelegramWebhookInfo } | { ok: false; reason: string }
> {
  const dispatch = telegramDispatchReady();
  if (!dispatch.ok) return dispatch;
  if (botApiUnauthorizedCooldown()) {
    return { ok: false, reason: 'TELEGRAM_BOT_TOKEN was rejected (HTTP 401); waiting on cooldown' };
  }
  const url = `https://api.telegram.org/bot${telegramBotToken()}/getWebhookInfo`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (response.status === 401) {
      noteBotApiUnauthorized();
      return { ok: false, reason: 'Telegram API 401 Unauthorized' };
    }
    if (!response.ok) {
      return { ok: false, reason: `getWebhookInfo HTTP ${response.status}` };
    }
    const body = (await response.json()) as TelegramGetWebhookInfoBody;
    if (!body.ok) {
      return { ok: false, reason: body.description ?? 'getWebhookInfo returned ok=false' };
    }
    return {
      ok: true,
      info: {
        url: body.result?.url ?? '',
        lastErrorDate: typeof body.result?.last_error_date === 'number' ? body.result.last_error_date : null,
        pendingUpdateCount: Number(body.result?.pending_update_count ?? 0),
      },
    };
  } catch (err) {
    return { ok: false, reason: formatTelegramFetchCause(err) };
  }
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
  if (botApiUnauthorizedCooldown()) return false;
  const url = `https://api.telegram.org/bot${telegramBotToken()}/sendPhoto`;
  try {
    const form = new FormData();
    form.append('chat_id', telegramAdminChatId());
    form.append('caption', caption);
    form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'qr.png');
    const response = await fetch(url, { method: 'POST', body: form });
    if (response.status === 401) {
      noteBotApiUnauthorized();
      return false;
    }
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
  if (botApiUnauthorizedCooldown()) {
    throw new Error('TELEGRAM_BOT_TOKEN was rejected (HTTP 401); waiting on cooldown');
  }
  const rawChatId = body.chat_id ?? telegramAdminChatId();
  const payload = {
    ...body,
    chat_id: typeof rawChatId === 'string' ? rawChatId.trim() : rawChatId,
  };
  const url = `https://api.telegram.org/bot${telegramBotToken()}/sendMessage`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (response.status === 401) {
    noteBotApiUnauthorized();
    throw new Error('Telegram API 401 Unauthorized');
  }
  if (!response.ok) {
    throw new Error(`Telegram API ${response.status}: ${await response.text()}`);
  }
}

export async function editTelegramMessage(body: Record<string, unknown>): Promise<void> {
  if (botApiUnauthorizedCooldown()) return;
  await fetch(`https://api.telegram.org/bot${telegramBotToken()}/editMessageText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function answerCallbackQuery(callbackQueryId: string, text: string): Promise<void> {
  if (botApiUnauthorizedCooldown()) return;
  await fetch(`https://api.telegram.org/bot${telegramBotToken()}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text, show_alert: true }),
  });
}

export { escapeMarkdown };
