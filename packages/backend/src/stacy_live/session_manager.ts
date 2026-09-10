import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import {
  StacyQrSchema,
  StacyStatusSchema,
  type StacyConnectionState,
  type StacyQr,
  type StacyStatus,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { QrSessionWatcher } from './qr_service.js';

const LIVE_STATUS_FILE = 'live_status.json';
const LIVE_QR_FILE = 'live_qr.png';

export type StacyConnectionUpdate = {
  connection?: 'open' | 'connecting' | 'close';
  qr?: string;
  lastDisconnect?: { error?: { output?: { statusCode?: number } } };
};

type LiveSocket = {
  end: (error?: Error) => void;
  sendMessage: (jid: string, content: { text: string }) => Promise<unknown>;
  ev: {
    on: (event: string, handler: (...args: unknown[]) => unknown) => void;
  };
};

type LiveMemory = {
  state: StacyConnectionState;
  lastQrAt: string | null;
  lastOpenAt: string | null;
  lastHeartbeatAt: number | null;
  qrDataUrl: string | null;
  qrGeneratedAt: string | null;
  /** True only in the process that called start() / applyConnectionUpdate. */
  localWriter: boolean;
};

const memory: LiveMemory = {
  state: 'DISCONNECTED',
  lastQrAt: null,
  lastOpenAt: null,
  lastHeartbeatAt: null,
  qrDataUrl: null,
  qrGeneratedAt: null,
  localWriter: false,
};

let socket: LiveSocket | null = null;
let startInFlight = false;
let shouldRun = false;
let authDirOverride: string | null = null;
let latestQrPng: Buffer | null = null;

export function resolveWhatsAppAuthDir(): string {
  return authDirOverride ?? path.resolve(env.WHATSAPP_AUTH_DIR);
}

export function liveStatusPath(authDir = resolveWhatsAppAuthDir()): string {
  return path.join(authDir, LIVE_STATUS_FILE);
}

export function liveQrPngPath(authDir = resolveWhatsAppAuthDir()): string {
  return path.join(authDir, LIVE_QR_FILE);
}

export async function resetStacySessionForTests(authDir?: string | null): Promise<void> {
  memory.state = 'DISCONNECTED';
  memory.lastQrAt = null;
  memory.lastOpenAt = null;
  memory.lastHeartbeatAt = null;
  memory.qrDataUrl = null;
  memory.qrGeneratedAt = null;
  memory.localWriter = false;
  socket = null;
  startInFlight = false;
  shouldRun = false;
  latestQrPng = null;
  QrSessionWatcher.resetForTests();
  const previousDir = authDirOverride;
  authDirOverride = authDir ?? null;
  const toClear = authDir ?? previousDir;
  if (toClear) {
    await unlink(liveStatusPath(toClear)).catch(() => undefined);
    await unlink(liveQrPngPath(toClear)).catch(() => undefined);
  }
}

function silentForMs(): number {
  if (memory.lastHeartbeatAt === null) return 0;
  return Math.max(0, Date.now() - memory.lastHeartbeatAt);
}

function memoryStatus(): StacyStatus {
  return StacyStatusSchema.parse({
    state: memory.state,
    authDir: resolveWhatsAppAuthDir(),
    qrAvailable: Boolean(memory.qrDataUrl) || memory.state === 'QR_READY',
    lastQrAt: memory.lastQrAt,
    lastOpenAt: memory.lastOpenAt,
    silentForMs: silentForMs(),
  });
}

async function persistSnapshot(): Promise<void> {
  const authDir = resolveWhatsAppAuthDir();
  await mkdir(authDir, { recursive: true });
  const status = memoryStatus();
  await writeFile(liveStatusPath(authDir), `${JSON.stringify(status)}\n`, 'utf8');
  if (memory.qrDataUrl) {
    const b64 = memory.qrDataUrl.replace(/^data:image\/png;base64,/, '');
    await writeFile(liveQrPngPath(authDir), Buffer.from(b64, 'base64'));
  } else {
    await unlink(liveQrPngPath(authDir)).catch(() => undefined);
  }
}

function parseDiskStatus(raw: string): StacyStatus | null {
  try {
    return StacyStatusSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function loadDiskStatus(): Promise<StacyStatus | null> {
  try {
    const raw = await readFile(liveStatusPath(), 'utf8');
    return parseDiskStatus(raw);
  } catch {
    return null;
  }
}

async function loadDiskQr(): Promise<StacyQr | null> {
  try {
    const png = await readFile(liveQrPngPath());
    const disk = await loadDiskStatus();
    return StacyQrSchema.parse({
      state: disk?.state ?? 'QR_READY',
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      generatedAt: disk?.lastQrAt ?? new Date().toISOString(),
    });
  } catch {
    return null;
  }
}

async function notifyStacyComms(update: StacyConnectionUpdate, qrPng: Buffer | null): Promise<void> {
  const { StacyCommsAgent } = await import('../agents/stacy_comms.js');
  if (qrPng) StacyCommsAgent.onQrPng(qrPng);
  if (update.connection === 'open') StacyCommsAgent.onWhatsAppReady();
  if (update.connection === 'close') StacyCommsAgent.onWhatsAppDisconnected();
  if (update.connection && update.connection !== 'close') StacyCommsAgent.onWhatsAppHeartbeat();
}

export class StacySessionManager {
  public static getStatusSync(): StacyStatus {
    if (memory.localWriter) return memoryStatus();
    return StacyStatusSchema.parse({
      state: 'DISCONNECTED',
      authDir: resolveWhatsAppAuthDir(),
      qrAvailable: false,
      lastQrAt: null,
      lastOpenAt: null,
      silentForMs: 0,
    });
  }

  public static async getStatus(): Promise<StacyStatus> {
    if (memory.localWriter) return memoryStatus();
    const disk = await loadDiskStatus();
    if (disk) return disk;
    return StacyStatusSchema.parse({
      state: 'DISCONNECTED',
      authDir: resolveWhatsAppAuthDir(),
      qrAvailable: false,
      lastQrAt: null,
      lastOpenAt: null,
      silentForMs: 0,
    });
  }

  public static async getQr(): Promise<StacyQr | null> {
    if (memory.localWriter) {
      if (!memory.qrDataUrl || !memory.qrGeneratedAt) return null;
      return StacyQrSchema.parse({
        state: memory.state,
        dataUrl: memory.qrDataUrl,
        generatedAt: memory.qrGeneratedAt,
      });
    }
    return loadDiskQr();
  }

  public static noteHeartbeat(): void {
    if (!memory.localWriter) return;
    memory.lastHeartbeatAt = Date.now();
    QrSessionWatcher.noteHeartbeat();
  }

  public static getLatestQrPng(): Buffer | null {
    return latestQrPng;
  }

  /** Outbox WHATSAPP_SEND_REPLY — jitter belongs in StacyCommsAgent.sendWithJitter. */
  public static hasLiveSocket(): boolean {
    return socket !== null;
  }

  public static async sendText(jid: string, text: string): Promise<void> {
    if (!socket) throw new Error('WhatsApp socket is not connected');
    await socket.sendMessage(jid, { text });
  }

  /**
   * Testable Baileys `connection.update` handler. Generates a data-URL QR for web pairing.
   * Does not open a socket and does not notify StacyCommsAgent (no Telegram from unit tests).
   */
  public static async applyConnectionUpdate(update: StacyConnectionUpdate): Promise<StacyStatus> {
    memory.localWriter = true;
    if (update.connection && update.connection !== 'close') {
      memory.lastHeartbeatAt = Date.now();
    }

    if (update.qr) {
      const dataUrl = await QRCode.toDataURL(update.qr);
      memory.state = 'QR_READY';
      memory.qrDataUrl = dataUrl;
      memory.qrGeneratedAt = new Date().toISOString();
      memory.lastQrAt = memory.qrGeneratedAt;
      const png = await QRCode.toBuffer(update.qr, { type: 'png' });
      latestQrPng = png;
      await persistSnapshot();
      return memoryStatus();
    }

    if (update.connection === 'connecting') {
      memory.state = 'CONNECTING';
      await persistSnapshot();
      return memoryStatus();
    }

    if (update.connection === 'open') {
      memory.state = 'CONNECTED';
      memory.lastOpenAt = new Date().toISOString();
      memory.lastHeartbeatAt = Date.now();
      memory.qrDataUrl = null;
      memory.qrGeneratedAt = null;
      await persistSnapshot();
      return memoryStatus();
    }

    if (update.connection === 'close') {
      memory.state = 'DISCONNECTED';
      memory.qrDataUrl = null;
      memory.qrGeneratedAt = null;
      await persistSnapshot();
      return memoryStatus();
    }

    await persistSnapshot();
    return memoryStatus();
  }

  public static async start(): Promise<void> {
    shouldRun = true;
    const { StacyCommsAgent } = await import('../agents/stacy_comms.js');
    StacyCommsAgent.startSessionWatch();
    QrSessionWatcher.start({
      silentForMs,
      sessionEverOpened: () => memory.lastOpenAt !== null,
      latestQrPng: () => latestQrPng,
    });
    await connectSocket();
  }

  public static async stop(): Promise<void> {
    shouldRun = false;
    startInFlight = false;
    QrSessionWatcher.stop();
    try {
      socket?.end(undefined);
    } catch {
      /* already closed */
    }
    socket = null;
    memory.state = 'DISCONNECTED';
    memory.qrDataUrl = null;
    memory.qrGeneratedAt = null;
    latestQrPng = null;
    await persistSnapshot().catch(() => undefined);
  }
}

export async function startStacyLiveSession(): Promise<void> {
  return StacySessionManager.start();
}

async function connectSocket(): Promise<void> {
  if (!shouldRun || startInFlight) return;
  startInFlight = true;
  try {
    const authDir = resolveWhatsAppAuthDir();
    await mkdir(authDir, { recursive: true });
    memory.localWriter = true;
    memory.state = 'CONNECTING';
    await persistSnapshot();

    const {
      default: makeWASocket,
      DisconnectReason,
      fetchLatestBaileysVersion,
      useMultiFileAuthState,
    } = await import('@whiskeysockets/baileys');
    const { StacyCommsAgent } = await import('../agents/stacy_comms.js');
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const { version } = await fetchLatestBaileysVersion();
    socket = makeWASocket({
      version,
      auth: state,
    }) as unknown as LiveSocket;

    socket.ev.on('creds.update', () => {
      void saveCreds();
    });
    socket.ev.on('connection.update', (...args: unknown[]) => {
      const update = (args[0] ?? {}) as StacyConnectionUpdate;
      void (async () => {
        await StacySessionManager.applyConnectionUpdate(update);
        let qrPng: Buffer | null = null;
        if (update.qr) {
          qrPng = await QRCode.toBuffer(update.qr, { type: 'png' });
          latestQrPng = qrPng;
        }
        await notifyStacyComms(update, qrPng);
        if (update.connection === 'close') {
          const code = update.lastDisconnect?.error?.output?.statusCode;
          if (shouldRun && code !== DisconnectReason.loggedOut) {
            startInFlight = false;
            await new Promise((resolve) => setTimeout(resolve, 2_000));
            await connectSocket();
          } else {
            startInFlight = false;
          }
        }
      })();
    });
    socket.ev.on('messages.upsert', (...args: unknown[]) => {
      const payload = (args[0] ?? {}) as { messages?: unknown[]; type?: string };
      if (payload.type !== 'notify') return;
      void (async () => {
        for (const msg of payload.messages ?? []) {
          await StacyCommsAgent.handleWaMessage(
            msg as Parameters<typeof StacyCommsAgent.handleWaMessage>[0],
          );
        }
      })();
    });
  } catch (err) {
    startInFlight = false;
    memory.state = 'DISCONNECTED';
    await persistSnapshot().catch(() => undefined);
    throw err;
  }
}
