import { StacySessionManager, startStacyLiveSession } from './session_manager.js';

export const OUTBOUND_JITTER_MIN_MS = 1_500;
export const OUTBOUND_JITTER_MAX_MS = 4_000;

/** 1.5s–4s between outbound WhatsApp sends. */
export function outboundJitterMs(): number {
  const span = OUTBOUND_JITTER_MAX_MS - OUTBOUND_JITTER_MIN_MS + 1;
  return OUTBOUND_JITTER_MIN_MS + Math.floor(Math.random() * span);
}

export async function sleepOutboundJitter(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, outboundJitterMs()));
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
  public static outboundJitterMs = outboundJitterMs;
}

export { StacySessionManager, startStacyLiveSession };
export type { StacyConnectionUpdate } from './session_manager.js';
