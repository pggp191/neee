import { Redis } from 'ioredis';
import { Queue, Worker, type Job } from 'bullmq';
import { env } from '../config/env.js';

export const redisConnection = new Redis({
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD,
  maxRetriesPerRequest: null,
});

export type GwenJobName = 'interactive_comms' | 'document_ocr' | 'outbox_tick';

export const JOB_PRIORITY: Record<GwenJobName, number> = {
  interactive_comms: 1,
  outbox_tick: 1,
  document_ocr: 2,
};

export const gwenQueue = new Queue('gwen-jobs', {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 100,
  },
});

export async function enqueueGwenJob<T>(
  name: GwenJobName,
  payload: T,
  options?: { jobId?: string },
): Promise<{ jobId: string }> {
  const job = await gwenQueue.add(name, payload, {
    priority: JOB_PRIORITY[name],
    jobId: options?.jobId,
  });
  return { jobId: String(job.id) };
}

export function startGwenQueueWorker(
  handlers: Partial<Record<GwenJobName, (job: Job) => Promise<void>>>,
): Worker {
  return new Worker(
    'gwen-jobs',
    async (job) => {
      const handler = handlers[job.name as GwenJobName];
      if (!handler) throw new Error(`Unknown Gwen job: ${job.name}`);
      await handler(job);
    },
    {
      connection: redisConnection,
      concurrency: 1,
    },
  );
}
