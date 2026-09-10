import { acquireInstanceLock, duplicateInstanceMessage, type InstanceLock } from '../utils/single_instance.js';
import { queryClient } from '../db/client.js';
import { startWhatsAppOutboxLoop } from '../stacy_live/stacy_manager.js';
import { StacySessionManager, startStacyLiveSession } from '../stacy_live/session_manager.js';
import { drainVoicePipeline } from '../voice/voice_pipeline.js';

const acquired = acquireInstanceLock('gwen-stacy-whatsapp');
if (!acquired.ok) {
  console.error(duplicateInstanceMessage('gwen-stacy-whatsapp', { pid: acquired.pid }));
  process.exit(0);
}

const lock: InstanceLock = acquired;
let whatsappTick: ReturnType<typeof setInterval> | null = null;
let shuttingDown = false;

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  if (whatsappTick) clearInterval(whatsappTick);
  whatsappTick = null;
  await StacySessionManager.stop().catch(() => undefined);
  await drainVoicePipeline();
  lock.release();
  await queryClient.end().catch(() => undefined);
}

process.on('exit', () => {
  if (!shuttingDown) lock.release();
});
process.on('SIGINT', () => {
  void shutdown().then(() => process.exit(0));
});
process.on('SIGTERM', () => {
  void shutdown().then(() => process.exit(0));
});

void startStacyLiveSession().then(() => {
  whatsappTick = startWhatsAppOutboxLoop();
});
