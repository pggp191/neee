export type GwenJobName = 'interactive_comms' | 'document_ocr' | 'outbox_tick' | 'library_ingest';
export type GwenPriorityLane = 'p1' | 'p2';

/** P1 comms/outbox. Separate from OCR so a Stark job cannot stall Telegram/WhatsApp ticks. */
export const GWEN_P1_QUEUE = 'gwen-p1';
/** P2 OCR keeps the historical queue name so in-flight document_ocr jobs still drain. */
export const GWEN_P2_QUEUE = 'gwen-jobs';

export const JOB_PRIORITY: Record<GwenJobName, number> = {
  interactive_comms: 1,
  outbox_tick: 1,
  document_ocr: 2,
  library_ingest: 2,
};

export const P1_WORKER_CONCURRENCY = 5;
export const P2_WORKER_CONCURRENCY = 1;

export function queueLaneForJob(name: GwenJobName): GwenPriorityLane {
  return name === 'document_ocr' || name === 'library_ingest' ? 'p2' : 'p1';
}
