import { setTelegramWebhook, telegramDispatchReady, telegramWebhookReady } from '../src/telegram/bot_api.ts';

const dispatch = telegramDispatchReady();
const webhook = telegramWebhookReady();
if (!dispatch.ok) {
  console.log(`SKIP_DISPATCH ${dispatch.reason}`);
  process.exit(2);
}
if (!webhook.ok) {
  console.log(`SKIP_PLACEHOLDER ${webhook.reason}`);
  process.exit(0);
}

const result = await setTelegramWebhook();
if (!result.ok) {
  console.log(`SET_WEBHOOK_FAIL ${result.reason}`);
  process.exit(1);
}
console.log('SET_WEBHOOK_OK');
