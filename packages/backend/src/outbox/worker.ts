import { queryClient } from '../db/client.js';
import { gwenP1Queue, startGwenQueueWorkers, migrateOutboxTickToP1 } from '../queue/model_affinity.js';
import { drainVoicePipeline } from '../voice/voice_pipeline.js';
import { runW1Intake } from '../ingest/mime_router.js';
import {
  acquireInstanceLock,
  duplicateInstanceMessage,
  type InstanceLock,
} from '../utils/single_instance.js';
import { processOutboxBatch } from './process_batch.js';

export { processOutboxBatch, TELEGRAM_OUTBOX_EVENT_TYPES, WHATSAPP_OUTBOX_EVENT_TYPES } from './process_batch.js';

let instanceLock: InstanceLock | null = null;

async function startWorker(): Promise<void> {
  const lock = acquireInstanceLock('gwen-outbox-worker');
  if (!lock.ok) {
    console.error(duplicateInstanceMessage('gwen-outbox-worker', { pid: lock.pid }));
    process.exit(0);
    return;
  }
  instanceLock = lock;

  console.log('Gwen outbox worker initializing...');

  await migrateOutboxTickToP1();
  await gwenP1Queue.add(
    'outbox_tick',
    {},
    { repeat: { every: 2000 }, priority: 1, jobId: 'outbox-tick' },
  );

  startGwenQueueWorkers({
    outbox_tick: async () => {
      await processOutboxBatch();
    },
    interactive_comms: async () => {
      await processOutboxBatch();
    },
    document_ocr: async (job) => {
      await runW1Intake(job.data, {
        jobId: String(job.id),
        report: async (status) => {
          await job.updateProgress(status);
        },
      });
    },
    library_ingest: async (job) => {
      const { runLibraryIngest } = await import('../library/ingest.js');
      await runLibraryIngest(job.data);
    },
  });

  console.log(
    'Gwen workers listening (P1 comms concurrency 5, P2 OCR / GPU affinity 1). Telegram outbox only; WHATSAPP_SEND_REPLY stays on gwen-stacy-whatsapp.',
  );
}

function shutdown(): void {
  instanceLock?.release();
  instanceLock = null;
  void drainVoicePipeline();
  void queryClient.end();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

void startWorker().catch((err) => {
  instanceLock?.release();
  instanceLock = null;
  console.error(
    'Gwen outbox worker failed to start:',
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
