import { Redis } from 'ioredis';
import { Queue, Worker, type Job } from 'bullmq';
import { env } from '../config/env.js';
import {
  GWEN_P1_QUEUE,
  GWEN_P2_QUEUE,
  JOB_PRIORITY,
  P1_WORKER_CONCURRENCY,
  P2_WORKER_CONCURRENCY,
  queueLaneForJob,
  type GwenJobName,
} from './lanes.js';

export {
  GWEN_P1_QUEUE,
  GWEN_P2_QUEUE,
  JOB_PRIORITY,
  P1_WORKER_CONCURRENCY,
  P2_WORKER_CONCURRENCY,
  queueLaneForJob,
};
export type { GwenJobName, GwenPriorityLane } from './lanes.js';

function redisOptions(): {
  host: string;
  port: number;
  password: string;
  maxRetriesPerRequest: null;
} {
  return {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD,
    maxRetriesPerRequest: null,
  };
}

export const redisConnection = new Redis(redisOptions());

export const gwenP1Queue = new Queue(GWEN_P1_QUEUE, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 100,
  },
});

export const gwenP2Queue = new Queue(GWEN_P2_QUEUE, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 100,
  },
});

/** OCR queue. Prefer getGwenJob() when the lane is unknown. */
export const gwenQueue = gwenP2Queue;

export function queueForJob(name: GwenJobName): Queue {
  return queueLaneForJob(name) === 'p2' ? gwenP2Queue : gwenP1Queue;
}

export async function enqueueGwenJob<T>(
  name: GwenJobName,
  payload: T,
  options?: { jobId?: string },
): Promise<{ jobId: string }> {
  const job = await queueForJob(name).add(name, payload, {
    priority: JOB_PRIORITY[name],
    jobId: options?.jobId,
  });
  return { jobId: String(job.id) };
}

export async function getGwenJob(jobId: string): Promise<Job | undefined> {
  return (await gwenP2Queue.getJob(jobId)) ?? (await gwenP1Queue.getJob(jobId));
}

export async function closeGwenQueues(): Promise<void> {
  await Promise.all([gwenP1Queue.close(), gwenP2Queue.close()]);
}

/**
 * Two workers, two queues. Never two processors on the same queue that filter by
 * job.name — the other worker would ack/drop jobs it does not handle.
 */
export function startGwenQueueWorkers(
  handlers: Partial<Record<GwenJobName, (job: Job) => Promise<void>>>,
): { p1: Worker; p2: Worker } {
  const run = async (job: Job) => {
    const handler = handlers[job.name as GwenJobName];
    if (!handler) throw new Error(`Unknown Gwen job: ${job.name}`);
    await handler(job);
  };

  return {
    p1: new Worker(GWEN_P1_QUEUE, run, {
      connection: redisConnection.duplicate(),
      concurrency: P1_WORKER_CONCURRENCY,
    }),
    p2: new Worker(GWEN_P2_QUEUE, run, {
      connection: redisConnection.duplicate(),
      concurrency: P2_WORKER_CONCURRENCY,
    }),
  };
}

export async function migrateOutboxTickToP1(): Promise<void> {
  const leftover = await gwenP2Queue.getRepeatableJobs();
  for (const job of leftover) {
    if (job.name === 'outbox_tick') {
      await gwenP2Queue.removeRepeatableByKey(job.key);
    }
  }
}
