import QRCode from 'qrcode';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { sendDirectTelegramAlert, sendTelegramPhotoPng } from '../telegram/bot_api.js';

export const DEAD_MAN_SILENT_MS = 60_000;
export const DEAD_MAN_POLL_MS = 5_000;

export function shouldAlertDeadMan(silentForMs: number, alreadyAlerted: boolean): boolean {
  return silentForMs > DEAD_MAN_SILENT_MS && !alreadyAlerted;
}

export async function pngFromPairingQr(qr: string): Promise<Buffer> {
  return QRCode.toBuffer(qr, { type: 'png' });
}

type WatcherHooks = {
  silentForMs: () => number;
  sessionEverOpened: () => boolean;
  latestQrPng: () => Buffer | null;
};

/**
 * Sole 60-second WhatsApp dead-man's switch. Alerts Telegram directly (not via the outbox).
 * Burst coalescer flush stays on StacyCommsAgent.startSessionWatch — this only owns silence/QR.
 */
export class QrSessionWatcher {
  private static timer: ReturnType<typeof setInterval> | null = null;
  private static alerted = false;

  public static resetForTests(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.alerted = false;
  }

  public static isAlerted(): boolean {
    return this.alerted;
  }

  public static start(hooks: WatcherHooks): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!hooks.sessionEverOpened()) return;
      const silent = hooks.silentForMs();
      if (!shouldAlertDeadMan(silent, this.alerted)) return;
      void this.notifyDropped(hooks.latestQrPng());
    }, DEAD_MAN_POLL_MS);
  }

  public static stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  public static noteHeartbeat(): void {
    this.alerted = false;
  }

  /** Explicit socket close or 60s silence — one Telegram card, never two. */
  public static async notifyDropped(qrPng: Buffer | null): Promise<void> {
    if (this.alerted) return;
    this.alerted = true;
    await this.alertAdmin(qrPng);
  }

  public static async alertAdmin(qrPng: Buffer | null): Promise<void> {
    await sendDirectTelegramAlert(
      '🚨 *Stacy WhatsApp session dropped*\n\nNo heartbeat for 60 seconds. Rescan the QR in WhatsApp → Linked Devices.',
    );
    if (qrPng) {
      await sendTelegramPhotoPng(qrPng, 'Scan this QR in WhatsApp → Linked Devices.');
    }
    await db.insert(auditLogs).values({
      action: 'WHATSAPP_DISCONNECT',
      actor: 'STACY_AGENT',
      metadata: { silentForMs: DEAD_MAN_SILENT_MS },
    });
  }
}
