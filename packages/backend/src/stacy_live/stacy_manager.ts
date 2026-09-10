import { StacySessionManager, startStacyLiveSession } from './session_manager.js';

export const OUTBOUND_JITTER_MIN_MS = 1_500;
export const OUTBOUND_JITTER_MAX_MS = 4_000;
export const WHATSAPP_OUTBOX_TICK_MS = 2_000;

/** 1.5s–4s between outbound WhatsApp sends. Inclusive. */
export function outboundJitterMs(): number {
  const span = OUTBOUND_JITTER_MAX_MS - OUTBOUND_JITTER_MIN_MS + 1;
  return OUTBOUND_JITTER_MIN_MS + Math.floor(Math.random() * span);
}

export async function sleepOutboundJitter(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, outboundJitterMs()));
}

export type WhatsAppSendPorts = {
  isConnected: () => boolean;
  sleep: () => Promise<void>;
  send: (jid: string, text: string) => Promise<void>;
};

let outboundTail: Promise<void> = Promise.resolve();

export function resetOutboundSendChainForTests(): void {
  outboundTail = Promise.resolve();
}

/**
 * One in-flight WhatsApp send at a time. Never fan out parallel replies
 * (anti-spam). Jitter is 1.5s–4s. Refuses if this process has no socket.
 */
export async function sendWhatsAppSequentially(
  jid: string,
  text: string,
  ports: WhatsAppSendPorts = {
    isConnected: () => StacySessionManager.hasLiveSocket(),
    sleep: sleepOutboundJitter,
    send: (nextJid, message) => StacySessionManager.sendText(nextJid, message),
  },
): Promise<void> {
  const run = outboundTail.then(async () => {
    if (!ports.isConnected()) {
      throw new Error('WhatsApp socket is not connected');
    }
    await ports.sleep();
    await ports.send(jid, text);
  });
  outboundTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Stacy worker only — never start this loop in gwen-outbox-worker. */
export function startWhatsAppOutboxLoop(): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void import('../outbox/process_batch.js').then(({ processOutboxBatch, WHATSAPP_OUTBOX_EVENT_TYPES }) =>
      processOutboxBatch({
        eventTypes: WHATSAPP_OUTBOX_EVENT_TYPES,
        sweepExpiry: false,
        retryDeadLetters: false,
      }),
    );
  }, WHATSAPP_OUTBOX_TICK_MS);
}

/**
 * Live Baileys session: multi-file auth in `data/whatsapp_auth/`, connection
 * state, and web-pairing QR. One socket — the Stacy worker owns it.
 */
export class StacyLiveManager {
  public static getStatus = StacySessionManager.getStatus.bind(StacySessionManager);
  public static getQr = StacySessionManager.getQr.bind(StacySessionManager);
  public static applyConnectionUpdate =
    StacySessionManager.applyConnectionUpdate.bind(StacySessionManager);
  public static start = StacySessionManager.start.bind(StacySessionManager);
  public static stop = StacySessionManager.stop.bind(StacySessionManager);
  public static hasLiveSocket = StacySessionManager.hasLiveSocket.bind(StacySessionManager);
  public static outboundJitterMs = outboundJitterMs;
  public static sendWhatsAppSequentially = sendWhatsAppSequentially;
  public static startWhatsAppOutboxLoop = startWhatsAppOutboxLoop;
}

export { StacySessionManager, startStacyLiveSession };
export type { StacyConnectionUpdate } from './session_manager.js';
