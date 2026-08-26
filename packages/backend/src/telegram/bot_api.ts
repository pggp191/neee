import { env } from '../config/env.js';

function escapeMarkdown(text: string): string {
  return text.replace(/([_*`\[\]])/g, '\\$1');
}

export async function sendDirectTelegramAlert(text: string): Promise<boolean> {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
        text,
        parse_mode: 'Markdown',
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function sendTelegramPhotoPng(png: Buffer, caption: string): Promise<boolean> {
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
