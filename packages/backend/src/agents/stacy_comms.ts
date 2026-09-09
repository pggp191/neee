import { downloadMediaMessage, type WAMessage } from '@whiskeysockets/baileys';
import { sql } from 'drizzle-orm';
import { type InboundBurst, type InboundBurstItem, type PolicyType } from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { outboxEvents } from '../db/schema.js';
import { redisConnection } from '../queue/model_affinity.js';
import { sendTelegramPhotoPng } from '../telegram/bot_api.js';
import { ingestWaMediaBuffer } from '../stacy_live/media_ingest.js';
import { QrSessionWatcher } from '../stacy_live/qr_service.js';
import { StacySessionManager } from '../stacy_live/session_manager.js';
import { outboundJitterMs } from '../stacy_live/stacy_manager.js';
import { BurstCoalescer, ioredisBurstClient } from './stacy_burst.js';
import { dispatchBurst as dispatchInboundBurst, evaluatePolicy } from '../stacy_live/policy_evaluator.js';

const coalescer = new BurstCoalescer(
  ioredisBurstClient(redisConnection),
  env.STACY_BURST_WINDOW_MS,
  (burst) => StacyCommsAgent.dispatchBurst(burst),
);

/**
 * W3 Stacy: policy, burst ingest, outbound jitter. The Baileys socket lives in
 * `StacySessionManager` (Stacy worker). Do not open a second login from Fastify.
 */
export class StacyCommsAgent {
  private static burstFlushTimer: ReturnType<typeof setInterval> | null = null;
  private static latestQrPng: Buffer | null = null;

  public static async evaluatePolicy(
    phoneNumber: string,
    isGroup: boolean,
  ): Promise<{ policyType: PolicyType; allowedTopics: string[]; contactName: string }> {
    return evaluatePolicy(phoneNumber, isGroup);
  }

  /** Coalesce overdue bursts. Dead-man Telegram is QrSessionWatcher only. */
  public static startSessionWatch(): void {
    if (this.burstFlushTimer) return;
    this.burstFlushTimer = setInterval(() => {
      void coalescer.flushDue();
    }, 5_000);
  }

  public static onWhatsAppReady(): void {
    StacySessionManager.noteHeartbeat();
    this.startSessionWatch();
  }

  public static onWhatsAppHeartbeat(): void {
    StacySessionManager.noteHeartbeat();
  }

  public static onQrPng(png: Buffer): void {
    this.latestQrPng = png;
    if (QrSessionWatcher.isAlerted()) {
      void sendTelegramPhotoPng(png, 'Scan this QR in WhatsApp → Linked Devices.');
    }
  }

  public static onWhatsAppDisconnected(): void {
    void QrSessionWatcher.notifyDropped(this.latestQrPng ?? StacySessionManager.getLatestQrPng());
  }

  public static async enqueueOutbound(recipientPhone: string, messageText: string): Promise<void> {
    await db.insert(outboxEvents).values({
      eventType: 'WHATSAPP_SEND_REPLY',
      payload: { recipientPhone, messageText },
      status: 'queued',
      nextRetryAt: sql`NOW()`,
    });
  }

  public static async sendWithJitter(jid: string, text: string): Promise<void> {
    const delayMs = outboundJitterMs();
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await StacySessionManager.sendText(jid, text);
  }

  public static async ingestItem(contactKey: string, item: InboundBurstItem): Promise<void> {
    await coalescer.ingestItem(contactKey, item);
  }

  public static async flushBurst(contactKey: string): Promise<void> {
    await coalescer.flush(contactKey);
  }

  public static async dispatchBurst(burst: InboundBurst): Promise<void> {
    await dispatchInboundBurst(burst);
  }

  public static async handleWaMessage(msg: WAMessage): Promise<void> {
    const jid = msg.key.remoteJid;
    if (!jid || msg.key.fromMe || !msg.message) return;
    this.onWhatsAppHeartbeat();

    const isGroup = jid.endsWith('@g.us');
    const contactKey = jid;
    const phone = isGroup ? jid : `+${jid.replace(/@.*/, '')}`;
    const policy = await this.evaluatePolicy(phone, isGroup);
    if (policy.policyType === 'IGNORED') return;

    const text =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.imageMessage?.caption ||
      msg.message.documentMessage?.caption ||
      '';

    const hasMedia =
      Boolean(msg.message.audioMessage) ||
      Boolean(msg.message.imageMessage) ||
      Boolean(msg.message.documentMessage);

    if (hasMedia) {
      const buf = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
      const declaredMime =
        msg.message.audioMessage?.mimetype ||
        msg.message.imageMessage?.mimetype ||
        msg.message.documentMessage?.mimetype;
      const ingested = await ingestWaMediaBuffer({
        bytes: buf,
        contactKey,
        extraTerms: [policy.contactName],
        ...(declaredMime ? { declaredMime } : {}),
      });
      if (ingested.outcome !== 'rejected') {
        await this.ingestItem(contactKey, ingested.item);
      }
      if (text && !msg.message.audioMessage) {
        await this.ingestItem(contactKey, { kind: 'text', body: text, receivedAt: new Date() });
      }
      if (policy.policyType === 'INSTANT_ALERT') await this.flushBurst(contactKey);
      return;
    }

    if (text) {
      await this.ingestItem(contactKey, { kind: 'text', body: text, receivedAt: new Date() });
      if (policy.policyType === 'INSTANT_ALERT') await this.flushBurst(contactKey);
    }
  }
}
