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
import { InboundBurstSchema, type InboundBurst, type InboundBurstItem, type PolicyType } from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs, contactPolicies, outboxEvents } from '../db/schema.js';
import { enqueueGwenJob, redisConnection } from '../queue/model_affinity.js';
import { sendDirectTelegramAlert, sendTelegramPhotoPng } from '../telegram/bot_api.js';
import { detectWaMedia } from '../ingest/wa_inbound.js';
import { VoiceWhisperTool } from './voice_whisper.js';
import { BurstCoalescer, ioredisBurstClient } from './stacy_burst.js';
import { decideStacyDispatch } from './stacy_policy.js';

let socket: WASocket | null = null;
let sessionOpen = false;

const coalescer = new BurstCoalescer(
  ioredisBurstClient(redisConnection),
  env.STACY_BURST_WINDOW_MS,
  (burst) => StacyCommsAgent.dispatchBurst(burst),
);

function isSocketOpen(): boolean {
  if (!socket) return false;
  const ws = (socket as { ws?: { isOpen?: boolean; readyState?: number } }).ws;
  if (ws && typeof ws.isOpen === 'boolean') return ws.isOpen;
  if (ws && typeof ws.readyState === 'number') return ws.readyState === 1;
  return sessionOpen;
}

export class StacyCommsAgent {
  private static lastSeenOpenAt = Date.now();
  private static sessionEverOpened = false;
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

  public static startSessionWatch(): void {
    if (this.deadManTimer) return;
    this.deadManTimer = setInterval(() => {
      void coalescer.flushDue();
      if (isSocketOpen()) {
        this.lastSeenOpenAt = Date.now();
        this.disconnectAlertSent = false;
        return;
      }
      if (!this.sessionEverOpened) return;
      const silentForMs = Date.now() - this.lastSeenOpenAt;
      if (silentForMs > 60_000 && !this.disconnectAlertSent) {
        this.disconnectAlertSent = true;
        void this.sendDisconnectAlert();
      }
    }, 5_000);
  }

  public static onWhatsAppReady(): void {
    sessionOpen = true;
    this.sessionEverOpened = true;
    this.lastSeenOpenAt = Date.now();
    this.disconnectAlertSent = false;
    this.startSessionWatch();
  }

  public static onWhatsAppHeartbeat(): void {
    this.lastSeenOpenAt = Date.now();
    this.disconnectAlertSent = false;
  }

  public static onQrPng(png: Buffer): void {
    this.latestQrPng = png;
    if (this.disconnectAlertSent) {
      void sendTelegramPhotoPng(png, 'Scan this QR in WhatsApp → Linked Devices.');
    }
  }

  public static onWhatsAppDisconnected(): void {
    sessionOpen = false;
    this.lastSeenOpenAt = 0;
    if (!this.disconnectAlertSent) {
      this.disconnectAlertSent = true;
      void this.sendDisconnectAlert();
    }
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
    await coalescer.ingestItem(contactKey, item);
  }

  public static async flushBurst(contactKey: string): Promise<void> {
    await coalescer.flush(contactKey);
  }

  public static async dispatchBurst(burst: InboundBurst): Promise<void> {
    const parsed = InboundBurstSchema.parse(burst);
    const contactKey = parsed.contactKey;
    const isGroup = contactKey.endsWith('@g.us');
    const phone = isGroup ? contactKey : contactKey.replace(/@.*/, '');
    const policyPhone = isGroup ? contactKey : `+${phone.replace(/^\+/, '')}`;
    const text = parsed.items
      .filter((item) => item.kind === 'text' || item.kind === 'voice')
      .map((item) => (item.kind === 'text' ? item.body : item.transcript))
      .join('\n');
    const policy = await this.evaluatePolicy(policyPhone, isGroup);
    const action = decideStacyDispatch({
      policyType: policy.policyType,
      allowedTopics: policy.allowedTopics,
      text,
      isGroup,
    });

    if (action === 'drop') return;

    if (action === 'instant_alert') {
      await sendDirectTelegramAlert(
        `🚨 *WhatsApp instant alert*\nContact: ${policy.contactName}\n${text.slice(0, 500)}`,
      );
      return;
    }

    if (action === 'auto_reply') {
      await this.enqueueOutbound(policyPhone, `Noted, ${policy.contactName}.`);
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
      metadata: { itemCount: parsed.items.length, financial: action === 'hitl' },
    });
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

    if (msg.message.audioMessage) {
      const buf = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
      await this.ingestVoiceBytes(contactKey, buf, policy.contactName);
      if (policy.policyType === 'INSTANT_ALERT') await this.flushBurst(contactKey);
      return;
    }

    if (msg.message.imageMessage || msg.message.documentMessage) {
      const buf = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
      const detected = await detectWaMedia(buf);
      if (detected.lane === 'audio') {
        await this.ingestVoiceBytes(contactKey, buf, policy.contactName);
      } else if (
        detected.lane === 'image' ||
        detected.lane === 'pdf' ||
        detected.lane === 'spreadsheet'
      ) {
        const localName = `wa_${Date.now()}_${randomUUID()}${detected.ext}`;
        const originalPath = path.resolve(env.MEDIA_STORAGE_PATH, localName);
        await mkdir(path.dirname(originalPath), { recursive: true });
        await writeFile(originalPath, buf);
        const declaredMime =
          msg.message.imageMessage?.mimetype || msg.message.documentMessage?.mimetype;
        const { jobId } = await enqueueGwenJob(
          'document_ocr',
          {
            imagePath: originalPath,
            source: 'whatsapp',
            ...(declaredMime ? { declaredMime } : {}),
          },
          { jobId: randomUUID() },
        );
        await this.ingestItem(contactKey, {
          kind: 'document',
          intakeJobId: jobId,
          mimeType: detected.mime,
          originalPath,
          receivedAt: new Date(),
        });
      } else {
        await db.insert(auditLogs).values({
          action: 'INTAKE_UNSUPPORTED_MIME',
          actor: 'STACY_AGENT',
          metadata: { mime: detected.mime, contactKey },
        });
        await sendDirectTelegramAlert(
          `🚨 *WhatsApp media skipped*\nMIME \`${detected.mime}\` is not image/pdf/sheet/audio.`,
        );
      }
      if (text) {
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

  private static async ingestVoiceBytes(
    contactKey: string,
    buf: Buffer,
    senderTerms: string,
  ): Promise<void> {
    const sourcePath = path.resolve(env.MEDIA_STORAGE_PATH, `../voice/wa_${Date.now()}_${randomUUID()}.ogg`);
    await mkdir(path.dirname(sourcePath), { recursive: true });
    await writeFile(sourcePath, buf);
    const result = await VoiceWhisperTool.transcribe(sourcePath, [senderTerms]);
    await this.ingestItem(contactKey, {
      kind: 'voice',
      transcript: result.transcript,
      sourcePath,
      timedOut: result.timedOut,
      receivedAt: new Date(),
    });
  }
}

export async function startStacyWhatsApp(): Promise<void> {
  StacyCommsAgent.startSessionWatch();
  await mkdir(env.WHATSAPP_AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(env.WHATSAPP_AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  socket = makeWASocket({
    version,
    auth: state,
  });

  socket.ev.on('creds.update', saveCreds);
  socket.ev.on('connection.update', async (update) => {
    if (update.connection !== 'close') {
      StacyCommsAgent.onWhatsAppHeartbeat();
    }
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
