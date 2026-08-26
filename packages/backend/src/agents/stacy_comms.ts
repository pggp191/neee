import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { eq, sql } from 'drizzle-orm';
import {
  InboundBurstSchema,
  type InboundBurstItem,
  type PolicyType,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs, contactPolicies, knowledgeLedgers, outboxEvents } from '../db/schema.js';
import { enqueueGwenJob } from '../queue/model_affinity.js';
import { sendDirectTelegramAlert, sendTelegramPhotoPng } from '../telegram/bot_api.js';
import { VoiceWhisperTool } from './voice_whisper.js';

const FINANCIAL_RE =
  /\b(balance|outstanding|amount due|credit limit|payment status|settlement|how much|kitna|due date)\b/i;

type BurstState = {
  items: InboundBurstItem[];
  timer: ReturnType<typeof setTimeout> | null;
  inflight: boolean;
};

const bursts = new Map<string, BurstState>();
let socket: WASocket | null = null;

export class StacyCommsAgent {
  private static lastHeartbeatAt = Date.now();
  private static deadManTimer: ReturnType<typeof setInterval> | null = null;
  private static disconnectAlertSent = false;
  private static latestQrPng: Buffer | null = null;

  public static async evaluatePolicy(
    phoneNumber: string,
    isGroup: boolean,
  ): Promise<{ policyType: PolicyType; allowedTopics: string[]; contactName: string }> {
    const [policy] = await db
      .select()
      .from(contactPolicies)
      .where(eq(contactPolicies.phoneNumber, phoneNumber))
      .limit(1);

    if (!policy) {
      return { policyType: 'HITL_APPROVAL', allowedTopics: [], contactName: 'Unknown' };
    }
    if (isGroup && policy.policyType === 'AUTO_REPLY') {
      return {
        policyType: 'HITL_APPROVAL',
        allowedTopics: policy.allowedTopics,
        contactName: policy.contactName,
      };
    }
    return {
      policyType: policy.policyType,
      allowedTopics: policy.allowedTopics,
      contactName: policy.contactName,
    };
  }

  public static isFinancialText(text: string): boolean {
    return FINANCIAL_RE.test(text);
  }

  public static startSessionWatch(): void {
    if (this.deadManTimer) return;
    this.deadManTimer = setInterval(() => {
      const silentForMs = Date.now() - this.lastHeartbeatAt;
      if (silentForMs > 60_000 && !this.disconnectAlertSent) {
        this.disconnectAlertSent = true;
        void this.sendDisconnectAlert();
      }
    }, 5_000);
  }

  public static onWhatsAppReady(): void {
    this.lastHeartbeatAt = Date.now();
    this.disconnectAlertSent = false;
    this.startSessionWatch();
  }

  public static onWhatsAppHeartbeat(): void {
    this.lastHeartbeatAt = Date.now();
    this.disconnectAlertSent = false;
  }

  public static onQrPng(png: Buffer): void {
    this.latestQrPng = png;
  }

  public static onWhatsAppDisconnected(): void {
    this.lastHeartbeatAt = 0;
  }

  private static async sendDisconnectAlert(): Promise<void> {
    await sendDirectTelegramAlert(
      '🚨 *Stacy WhatsApp session dropped*\n\nNo heartbeat for 60 seconds. Rescan the QR in Linked Devices.',
    );
    if (this.latestQrPng) {
      await sendTelegramPhotoPng(this.latestQrPng, 'Scan this QR in WhatsApp → Linked Devices.');
    }
    await db.insert(auditLogs).values({
      action: 'WHATSAPP_DISCONNECT',
      actor: 'STACY_AGENT',
      metadata: { silentForMs: 60_000 },
    });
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
    if (!socket) throw new Error('WhatsApp socket is not connected');
    const delayMs = 1500 + Math.floor(Math.random() * 2500);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await socket.sendMessage(jid, { text });
  }

  public static async ingestItem(contactKey: string, item: InboundBurstItem): Promise<void> {
    const state = bursts.get(contactKey) ?? { items: [], timer: null, inflight: false };
    if (state.inflight) {
      const queued = bursts.get(`${contactKey}:next`) ?? { items: [], timer: null, inflight: false };
      queued.items.push(item);
      bursts.set(`${contactKey}:next`, queued);
      return;
    }
    state.items.push(item);
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      void this.flushBurst(contactKey);
    }, env.STACY_BURST_WINDOW_MS);
    bursts.set(contactKey, state);
  }

  public static async flushBurst(contactKey: string): Promise<void> {
    const state = bursts.get(contactKey);
    if (!state || state.items.length === 0) return;
    state.inflight = true;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    const burst = InboundBurstSchema.parse({ contactKey, items: state.items });
    state.items = [];

    try {
      const isGroup = contactKey.endsWith('@g.us');
      const phone = isGroup ? contactKey : contactKey.replace(/@.*/, '');
      const text = burst.items
        .filter((item) => item.kind === 'text' || item.kind === 'voice')
        .map((item) => (item.kind === 'text' ? item.body : item.transcript))
        .join('\n');
      const policy = await this.evaluatePolicy(isGroup ? contactKey : `+${phone.replace(/^\+/, '')}`, isGroup);

      if (policy.policyType === 'IGNORED') return;

      if (policy.policyType === 'INSTANT_ALERT') {
        await sendDirectTelegramAlert(
          `🚨 *WhatsApp instant alert*\nContact: ${policy.contactName}\n${text.slice(0, 500)}`,
        );
        return;
      }

      const financial = this.isFinancialText(text) || isGroup;
      if (policy.policyType === 'AUTO_REPLY' && !financial && topicAllowed(text, policy.allowedTopics)) {
        const [ledger] = await db.select().from(knowledgeLedgers).limit(1);
        const reply = ledger
          ? `Noted, ${policy.contactName}. I will check and follow up.`
          : `Noted, ${policy.contactName}.`;
        await this.enqueueOutbound(isGroup ? contactKey : `+${phone.replace(/^\+/, '')}`, reply);
        return;
      }

      await db.insert(outboxEvents).values({
        eventType: 'TELEGRAM_ALERT',
        payload: {
          message: `WhatsApp HITL draft from ${policy.contactName}:\n${text.slice(0, 800) || '(media stubs only — W1 will follow)'}`,
        },
        status: 'queued',
        nextRetryAt: sql`NOW()`,
      });
      await db.insert(auditLogs).values({
        action: 'WHATSAPP_HITL_QUEUED',
        actor: 'STACY_AGENT',
        entityId: contactKey,
        metadata: { itemCount: burst.items.length },
      });
    } finally {
      state.inflight = false;
      const next = bursts.get(`${contactKey}:next`);
      if (next && next.items.length > 0) {
        bursts.delete(`${contactKey}:next`);
        bursts.set(contactKey, { items: next.items, timer: null, inflight: false });
        void this.flushBurst(contactKey);
      }
    }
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
      '';

    if (msg.message.audioMessage) {
      const buf = await downloadMediaMessage(msg, 'buffer', {});
      const sourcePath = path.resolve(env.MEDIA_STORAGE_PATH, `../voice/wa_${Date.now()}.ogg`);
      await mkdir(path.dirname(sourcePath), { recursive: true });
      await writeFile(sourcePath, buf as Buffer);
      const result = await VoiceWhisperTool.transcribe(sourcePath, [policy.contactName]);
      await this.ingestItem(contactKey, {
        kind: 'voice',
        transcript: result.transcript,
        sourcePath,
        timedOut: result.timedOut,
        receivedAt: new Date(),
      });
      return;
    }

    if (msg.message.imageMessage || msg.message.documentMessage) {
      const buf = await downloadMediaMessage(msg, 'buffer', {});
      const localName = `wa_${Date.now()}_${randomUUID()}`;
      const originalPath = path.resolve(env.MEDIA_STORAGE_PATH, localName);
      await mkdir(path.dirname(originalPath), { recursive: true });
      await writeFile(originalPath, buf as Buffer);
      const { jobId } = await enqueueGwenJob(
        'document_ocr',
        {
          imagePath: originalPath,
          source: 'whatsapp',
        },
        { jobId: randomUUID() },
      );
      await this.ingestItem(contactKey, {
        kind: 'document',
        intakeJobId: jobId,
        mimeType: msg.message.imageMessage?.mimetype || msg.message.documentMessage?.mimetype || 'application/octet-stream',
        originalPath,
        receivedAt: new Date(),
      });
      if (text) {
        await this.ingestItem(contactKey, { kind: 'text', body: text, receivedAt: new Date() });
      }
      return;
    }

    if (text) {
      await this.ingestItem(contactKey, { kind: 'text', body: text, receivedAt: new Date() });
    }
  }
}

function topicAllowed(text: string, allowedTopics: string[]): boolean {
  if (allowedTopics.length === 0) return false;
  const lower = text.toLowerCase();
  return allowedTopics.some((topic) => lower.includes(topic.toLowerCase()));
}

export async function startStacyWhatsApp(): Promise<void> {
  await mkdir(env.WHATSAPP_AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(env.WHATSAPP_AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  socket = makeWASocket({
    version,
    auth: state,
  });

  socket.ev.on('creds.update', saveCreds);
  socket.ev.on('connection.update', async (update) => {
    if (update.qr) {
      const png = await QRCode.toBuffer(update.qr, { type: 'png' });
      StacyCommsAgent.onQrPng(png);
    }
    if (update.connection === 'open') {
      StacyCommsAgent.onWhatsAppReady();
    }
    if (update.connection === 'close') {
      StacyCommsAgent.onWhatsAppDisconnected();
      const code = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)
        ?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) {
        await startStacyWhatsApp();
      }
    }
  });
  socket.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      await StacyCommsAgent.handleWaMessage(msg);
    }
  });
}
