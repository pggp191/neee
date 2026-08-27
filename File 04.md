# Architecture Plan — File 04 of 13: Fastify Backend, Gwen Orchestrator & Outbox Worker

This file establishes the **Fastify HTTP Engine**, **Gwen's 2-Pass Orchestration and 1-Retry logic**, the **Transactional Outbox Producer**, and the **Background BullMQ Worker** with 24-hour expiration handling.

  

### 1. Environment Configuration Loader (`packages/backend/src/config/env.ts`)

TypeScript

```
import { z } from 'zod';
import * as dotenv from 'dotenv';

dotenv.config({ path: '../../.env' });

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().url(),
  REDIS_HOST: z.string().default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().default(6379),
  REDIS_PASSWORD: z.string().default('gwen_redis_password'),
  JWT_SECRET: z.string().min(16),
  JWT_EXPIRY: z.string().default('15m'),
  CORS_ORIGIN: z.string().default('http://localhost:4173,http://localhost:5173'),
  OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
  MODEL_ROUTER: z.string().default('qwen2.5:14b'),
  MODEL_VISION: z.string().default('qwen2.5vl:7b'),
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_ADMIN_CHAT_ID: z.string().min(1),
  MEDIA_STORAGE_PATH: z.string().default('./uploads/invoices'),
  TALLY_HOST: z.string().default('127.0.0.1'),
  TALLY_PORT: z.coerce.number().default(9000),
  TALLY_SYNC_ENABLED: z.coerce.boolean().default(false),
  OUTBOX_LEASE_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  FUSE_LEDGER_THRESHOLD: z.coerce.number().min(0).max(1).default(0.30),
});

export const env = EnvSchema.parse(process.env);
```

### 2. Transactional Outbox Producer (`packages/backend/src/outbox/producer.ts`)

Ensures that any data change (e.g., an extracted invoice) and its corresponding event (e.g., notifying Telegram) are committed in a single atomic PostgreSQL transaction.

  

TypeScript

```
import { db } from '../db/client.js';
import { invoices, outboxEvents } from '../db/schema.js';
import type { ExtractedInvoice, OutboxEventType, OutboxEventPayload } from '@gwen/shared';
import { sql } from 'drizzle-orm';

interface CreateInvoiceWithOutboxParams {
  source: 'telegram' | 'whatsapp' | 'pwa';
  imagePath: string;
  extractedData: ExtractedInvoice;
  overallConfidence: number;
  expiresInHours?: number;
}

export async function createInvoiceAndOutboxEvent(params: CreateInvoiceWithOutboxParams) {
  const { source, imagePath, extractedData, overallConfidence, expiresInHours = 24 } = params;

  return await db.transaction(async (tx) => {
    // expires_at is written from Postgres now(), never Node's clock (CLAUDE.md §2).
    // 1. Insert Extracted Invoice Record
    const [insertedInvoice] = await tx
      .insert(invoices)
      .values({
        source,
        imagePath,
        vendorName: extractedData.vendorName.value,
        vendorConfidence: extractedData.vendorName.confidence.toFixed(2),
        totalAmount: extractedData.totalAmount.value.toFixed(2),
        amountConfidence: extractedData.totalAmount.confidence.toFixed(2),
        overallConfidence: overallConfidence.toFixed(2),
        extractedData,
        status: 'pending',
        expiresAt: sql`NOW() + (${expiresInHours} * INTERVAL '1 hour')`,
      })
      .returning();

    // Identify any low confidence fields (< 0.80)
    const lowConfidenceFields: string[] = [];
    if (extractedData.vendorName.confidence < 0.8) lowConfidenceFields.push('Vendor Name');
    if (extractedData.totalAmount.confidence < 0.8) lowConfidenceFields.push('Total Amount');

    // 2. Insert Outbox Event for Telegram Notification
    const payload: OutboxEventPayload = {
      invoiceId: insertedInvoice.id,
      vendorName: extractedData.vendorName.value,
      totalAmount: extractedData.totalAmount.value,
      currency: extractedData.currency?.value || 'INR',
      overallConfidence,
      hasLowConfidenceFields: lowConfidenceFields.length > 0,
      lowConfidenceFieldsList: lowConfidenceFields,
    };

    await tx.insert(outboxEvents).values({
      eventType: 'TELEGRAM_APPROVAL_REQUEST' as OutboxEventType,
      payload,
      status: 'queued',
      nextRetryAt: sql`NOW()`,
    });

    return insertedInvoice;
  });
}
```

### 3. Gwen Orchestration & Review Engine (`packages/backend/src/agents/gwen_router.ts`)

Implements the **2-Pass Review & 1-Retry** execution policy.

  

TypeScript

```
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';

interface SubAgentTask<TInput, TOutput> {
  name: string;
  input: TInput;
  execute: (input: TInput) => Promise<TOutput>;
  validate: (output: TOutput) => { valid: boolean; reason?: string };
}

export class GwenOrchestrator {
  /**
   * Executes a sub-agent with Pass-1 Planning, Pass-2 Verification, and a 1-Retry Fallback.
   */
  public static async executeWithVerification<TInput, TOutput>(
    task: SubAgentTask<TInput, TOutput>
  ): Promise<{ success: boolean; data?: TOutput; error?: string }> {
    console.log(`[GWEN] Starting execution for sub-agent: ${task.name}`);

    // Pass 1: Initial Execution
    let result = await task.execute(task.input);
    let validation = task.validate(result);

    if (validation.valid) {
      console.log(`[GWEN] Sub-agent ${task.name} passed validation on Attempt 1.`);
      return { success: true, data: result };
    }

    // Attempt 1 Failed -> Prepare Targeted Feedback for 1 Retry Loop
    console.warn(`[GWEN] Attempt 1 failed for ${task.name}. Reason: ${validation.reason}. Triggering Retry 1.`);

    try {
      result = await task.execute({
        ...task.input,
        _feedback: `Previous output rejected. Reason: ${validation.reason}. Please correct and re-evaluate.`,
      });

      validation = task.validate(result);
      if (validation.valid) {
        console.log(`[GWEN] Sub-agent ${task.name} succeeded on Retry 1.`);
        return { success: true, data: result };
      }
    } catch (err: any) {
      validation.reason = err.message || 'Execution error during retry';
    }

    // Retry 1 Failed -> Escalate to User and Log Trace
    console.error(`[GWEN] Retry 1 failed for ${task.name}. Escalating to Administrator.`);

    await db.insert(auditLogs).values({
      action: 'AGENT_ESCALATION_FAILED_VALIDATION',
      actor: 'GWEN_SUPERVISOR',
      metadata: {
        agent: task.name,
        input: task.input,
        failedOutput: result,
        failureReason: validation.reason,
      },
    });

    return {
      success: false,
      error: `Validation failed after 1 retry: ${validation.reason}. Escalated for manual review.`,
    };
  }
}
```

### 4. Background Outbox Worker (`packages/backend/src/outbox/worker.ts`)

Processes events from `outbox_events`, dispatches Telegram messages, and expires stale pending invoices. Tally export is **not** driven by this worker — it is a manual batch action from the PWA.

  

TypeScript

```
import { db } from '../db/client.js';
import { outboxEvents, invoices, auditLogs } from '../db/schema.js';
import { eq, and, lte, sql } from 'drizzle-orm';
import { env } from '../config/env.js';
import { formatInr } from '@gwen/shared';

interface TelegramPayload {
  invoiceId: string;
  vendorName: string;
  totalAmount: number;
  currency: string;
  hasLowConfidenceFields: boolean;
  lowConfidenceFieldsList: string[];
}

async function sendTelegramMessage(payload: TelegramPayload) {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;

  const warningText = payload.hasLowConfidenceFields
    ? `\n⚠️ *Low Confidence:* ${payload.lowConfidenceFieldsList.join(', ')}`
    : '';

  const messageText = `🧾 *New Invoice Extracted*\n\n*Vendor:* ${payload.vendorName}\n*Total:* ${formatInr(payload.totalAmount)}${warningText}\n\n_Please choose an action below:_`;

  const inlineKeyboard = {
    inline_keyboard: [
      [
        { text: '✅ Approve', callback_data: `APPROVE:${payload.invoiceId}` },
        { text: '❌ Reject', callback_data: `REJECT:${payload.invoiceId}` },
      ],
      [
        {
          text: '✏️ Edit in PWA',
          url: `http://localhost:4173/invoices/${payload.invoiceId}?token=magic_token_preview`,
        },
      ],
    ],
  };

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
      text: messageText,
      parse_mode: 'Markdown',
      reply_markup: inlineKeyboard,
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Telegram API responded with ${response.status}: ${errorBody}`);
  }
}

/** Direct Bot API call. NEVER enqueue this as an outbox event. No customer phone in the body. */
async function sendDirectTelegramAlert(text: string): Promise<boolean> {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
      text,
      parse_mode: 'Markdown',
    }),
  });
  return response.ok;
}

async function processOutboxBatch() {
  // 1. Reclaim rows stranded in 'processing' after a worker crash.
  // retry_count + 1 so a poison event still reaches the dead-letter path.
  await db
    .update(outboxEvents)
    .set({
      status: 'queued',
      lockedAt: null,
      retryCount: sql`${outboxEvents.retryCount} + 1`,
    })
    .where(
      and(
        eq(outboxEvents.status, 'processing'),
        sql`${outboxEvents.lockedAt} < NOW() - (${env.OUTBOX_LEASE_TIMEOUT_MS}::bigint * INTERVAL '1 millisecond')`
      )
    );

  // 2. Poll using PostgreSQL server time, never Node's clock.
  const pendingEvents = await db
    .select()
    .from(outboxEvents)
    .where(and(eq(outboxEvents.status, 'queued'), lte(outboxEvents.nextRetryAt, sql`NOW()`)))
    .limit(10);

  for (const event of pendingEvents) {
    const claimed = await db
      .update(outboxEvents)
      .set({ status: 'processing', lockedAt: sql`NOW()` })
      .where(and(eq(outboxEvents.id, event.id), eq(outboxEvents.status, 'queued')))
      .returning({ id: outboxEvents.id });
    if (claimed.length === 0) continue; // another worker took it

    try {
      if (event.eventType === 'TELEGRAM_APPROVAL_REQUEST') {
        await sendTelegramMessage(event.payload as TelegramPayload);
      }

      await db
        .update(outboxEvents)
        .set({ status: 'completed', processedAt: sql`NOW()`, lockedAt: null })
        .where(eq(outboxEvents.id, event.id));
    } catch (err: any) {
      const nextRetryCount = event.retryCount + 1;
      const hasFailedPermanently = nextRetryCount >= event.maxRetries;

      if (hasFailedPermanently) {
        // audit_logs FIRST, same transaction as the status flip. Direct Telegram AFTER.
        // alerted_at is set only if that send succeeds (CLAUDE.md File 13 §2).
        await db.transaction(async (tx) => {
          await tx.insert(auditLogs).values({
            action: 'OUTBOX_DEAD_LETTER',
            actor: 'outbox_worker',
            entityId: event.id,
            metadata: { error: err.message, eventType: event.eventType },
          });
          await tx
            .update(outboxEvents)
            .set({
              status: 'failed',
              retryCount: nextRetryCount,
              lastError: err.message,
              failedAt: sql`NOW()`,
              lockedAt: null,
            })
            .where(eq(outboxEvents.id, event.id));
        });

        const sent = await sendDirectTelegramAlert(
          `🚨 *Outbox Event Failed Permanently*\nEvent: \`${event.eventType}\`\nEntity: \`${event.id}\`\nAttempts: ${nextRetryCount}\nError: ${err.message}`
        );
        if (sent) {
          await db
            .update(outboxEvents)
            .set({ alertedAt: sql`NOW()` })
            .where(eq(outboxEvents.id, event.id));
        }
      } else {
        await db
          .update(outboxEvents)
          .set({
            status: 'queued',
            retryCount: nextRetryCount,
            lastError: err.message,
            nextRetryAt: sql`NOW() + (INTERVAL '1 second' * ${Math.pow(2, nextRetryCount)})`,
            lockedAt: null,
          })
          .where(eq(outboxEvents.id, event.id));
      }
    }
  }

  // 3. Expiry sweep against Postgres now(). One audit row per sweep, not per invoice.
  const expired = await db
    .update(invoices)
    .set({ status: 'expired', updatedAt: sql`NOW()` })
    .where(and(eq(invoices.status, 'pending'), lte(invoices.expiresAt, sql`NOW()`)))
    .returning({ id: invoices.id });

  if (expired.length > 0) {
    await db.insert(auditLogs).values({
      action: 'INVOICE_EXPIRY_SWEEP',
      actor: 'outbox_worker',
      entityId: expired[0].id,
      metadata: { count: expired.length, ids: expired.map((row) => row.id) },
    });
  }
}

// Continuous worker loop with 2-second polling
async function startWorker() {
  console.log('Gwen Outbox Worker initialized...');
  while (true) {
    try {
      await processOutboxBatch();
    } catch (err) {
      console.error('[Worker Error]:', err);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

startWorker();
```

### 4b. Ollama GPU Priority Queue (`packages/backend/src/queue/ollama_gpu.ts`)

A 12GB GPU cannot keep `qwen2.5:14b` (Gwen) and `qwen2.5vl:7b` (Stark) loaded at once. Interactive WhatsApp/Telegram turns are **Priority 1**; document OCR is **Priority 2**. If the local OCR queue depth exceeds 3, the job is routed to a cloud vision fallback so the local GPU stays free for real-time replies.

TypeScript

```
import { Queue, Worker, QueueEvents } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '../config/env.js';

const connection = new IORedis({
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD,
  maxRetriesPerRequest: null,
});

export type OllamaJobName = 'interactive_reply' | 'document_ocr';

export const ollamaGpuQueue = new Queue('ollama-gpu', {
  connection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 100,
  },
});

const PRIORITY = {
  interactive_reply: 1, // WhatsApp replies, Telegram commands
  document_ocr: 2,      // Stark OCR / multi-page PDFs
} as const;

const OCR_OVERFLOW_THRESHOLD = 3;

export async function enqueueOllamaJob<T>(
  name: OllamaJobName,
  payload: T,
): Promise<{ jobId: string; routedToCloud: boolean }> {
  if (name === 'document_ocr') {
    const waiting = await ollamaGpuQueue.getWaitingCount();
    if (waiting >= OCR_OVERFLOW_THRESHOLD) {
      // Keep local VRAM free for interactive turns; caller should use cloud OCR
      return { jobId: 'cloud-fallback', routedToCloud: true };
    }
  }

  const job = await ollamaGpuQueue.add(name, payload, { priority: PRIORITY[name] });
  return { jobId: String(job.id), routedToCloud: false };
}

export function startOllamaGpuWorker(handlers: {
  interactive_reply: (payload: unknown) => Promise<void>;
  document_ocr: (payload: unknown) => Promise<void>;
}) {
  const worker = new Worker(
    'ollama-gpu',
    async (job) => {
      const handler = handlers[job.name as OllamaJobName];
      if (!handler) throw new Error(`Unknown Ollama job: ${job.name}`);
      await handler(job.data);
    },
    { connection, concurrency: 1 }, // Single GPU: never run two models at once
  );

  const events = new QueueEvents('ollama-gpu', { connection });
  events.on('failed', ({ jobId, failedReason }) => {
    console.error(`[Ollama GPU] Job ${jobId} failed: ${failedReason}`);
  });

  return { worker, events };
}
```

### 5. Fastify API Server (`packages/backend/src/server.ts`)

TypeScript

```
import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import staticPlugin from '@fastify/static';
import path from 'path';
import { env } from './config/env.js';
import { db } from './db/client.js';
import { invoices, modelTrainingDataset } from './db/schema.js';
import { and, eq, sql } from 'drizzle-orm';
import { telegramWebhookRoutes } from './webhooks/telegram.js';
import { BenVaultAgent } from './agents/ben_vault.js';
import { requireRole, requireInvoiceScope } from './middleware/rbac.js';

const fastify = Fastify({ logger: true });

async function buildServer() {
  // Plugins
  await fastify.register(cors, { origin: env.CORS_ORIGIN.split(',') });
  await fastify.register(jwt, { secret: env.JWT_SECRET });
  await fastify.register(multipart, { limits: { fileSize: 15 * 1024 * 1024 } });
  await fastify.register(staticPlugin, {
    root: path.resolve(env.MEDIA_STORAGE_PATH),
    prefix: '/media/',
  });

  await fastify.register(telegramWebhookRoutes);

  // 1. Health Check
  fastify.get('/health', async () => ({ status: 'ok', timestamp: new Date() }));

  // 2. Invoices List (for React PWA)
  fastify.get('/api/invoices', { preHandler: requireRole('admin', 'clerk') }, async () => {
    return await db.select().from(invoices).orderBy(invoices.createdAt);
  });

  // 3. Invoice Detail by ID
  fastify.get('/api/invoices/:id', { preHandler: [requireRole('admin', 'clerk'), requireInvoiceScope()] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
    if (!invoice) return reply.status(404).send({ error: 'Invoice not found' });
    return invoice;
  });

  // 4. Invoice Correction & Approval Route with Training Diff Logger
  // PWA save AND approve both guard on the row the human loaded:
  //   WHERE id = $1 AND status = 'pending' AND updated_at = $2
  // Zero rows → 409, reload. The realistic collision is the 24h expiry sweep,
  // not two typists (CLAUDE.md §2).
  fastify.patch('/api/invoices/:id', { preHandler: [requireRole('admin', 'clerk'), requireInvoiceScope()] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const humanValues = request.body as { expectedUpdatedAt: string; vendorName?: string; totalAmount?: number; invoiceNumber?: string; invoiceDate?: string };

    const [original] = await db.select().from(invoices).where(eq(invoices.id, id));
    if (!original) return reply.status(404).send({ error: 'Not found' });

    const saved = await db
      .update(invoices)
      .set({
        vendorName: humanValues.vendorName ?? original.vendorName,
        updatedAt: sql`NOW()`,
      })
      .where(
        and(
          eq(invoices.id, id),
          eq(invoices.status, 'pending'),
          eq(invoices.updatedAt, new Date(humanValues.expectedUpdatedAt))
        )
      )
      .returning({ id: invoices.id, updatedAt: invoices.updatedAt });

    if (saved.length === 0) {
      return reply.status(409).send({ error: 'Conflict: invoice was expired or edited. Reload and retry.' });
    }
    return reply.send({ status: original.status, updatedAt: saved[0].updatedAt });
  });

  fastify.post('/api/invoices/:id/approve', { preHandler: [requireRole('admin'), requireInvoiceScope()] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const humanValues = request.body as { expectedUpdatedAt: string; vendorName?: string; totalAmount?: number };

    const [original] = await db.select().from(invoices).where(eq(invoices.id, id));
    if (!original) return reply.status(404).send({ error: 'Not found' });

    // Log differences to dataset if admin corrected OCR output
    const diffs: Record<string, any> = {};
    if (humanValues.vendorName && original.extractedData.vendorName.value !== humanValues.vendorName) {
      diffs.vendorName = { old: original.extractedData.vendorName.value, new: humanValues.vendorName };
    }
    if (humanValues.totalAmount !== undefined && original.extractedData.totalAmount.value !== humanValues.totalAmount) {
      diffs.totalAmount = { old: original.extractedData.totalAmount.value, new: humanValues.totalAmount };
    }

    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(invoices)
        .set({ status: 'approved', updatedAt: sql`NOW()` })
        .where(
          and(
            eq(invoices.id, id),
            eq(invoices.status, 'pending'),
            eq(invoices.updatedAt, new Date(humanValues.expectedUpdatedAt))
          )
        )
        .returning({ id: invoices.id });

      if (rows.length === 0) return [];

      if (Object.keys(diffs).length > 0) {
        await tx.insert(modelTrainingDataset).values({
          invoiceId: id,
          imagePath: original.imagePath,
          modelRawOutput: original.extractedData,
          humanCorrectedOutput: humanValues,
          fieldDifferences: diffs,
          editedByUserId: (request as { user?: { sub?: string } }).user?.sub,
          isVerifiedForTraining: false,
        });
      }
      return rows;
    });

    if (updated.length === 0) {
      return reply.status(409).send({ error: 'Conflict: invoice is no longer pending. Reload and retry.' });
    }
    return reply.send({ status: 'approved' });
  });

  // 5. Manual Batch Export / Sync Route (no automatic Tally push)
  // Admin-only: this is the single path that reaches the accounting system.
  //
  // SHAPE ONLY — this sample predates `File 13.md` §5 and the 2026-08-26 audit round.
  // It shows routing and the FY partitioning; it deliberately does NOT show, and must not
  // be copied in place of, the following, all of which are mandatory:
  //   - voucher number allocated once from a locked `voucher_sequences` row and reused
  //   - the `export_batches` row committed in the same transaction
  //   - the pre-flight existence check on the invoice UUID in <VOUCHERKEY>
  //   - XML-entity escaping of every OCR-derived string
  // `File 13.md` §5 and `File 05.md` are authoritative for the body of this handler.
  fastify.post('/api/invoices/export-tally', { preHandler: requireRole('admin') }, async (request, reply) => {
    const pending = await db.select().from(invoices).where(eq(invoices.status, 'approved'));
    if (pending.length === 0) return reply.send({ message: 'No approved invoices to export', count: 0 });

    // Partition by financial year BEFORE building any XML. Tally imports into whichever
    // company and year is currently active, so one envelope containing both FY 2025-26 and
    // FY 2026-27 vouchers silently misfiles the minority year. In April a single batch of
    // genuinely-approved invoices spans two years as a matter of course.
    const byFy = new Map<string, typeof pending>();
    for (const inv of pending) {
      // From the INVOICE date, never now(). Persisted at allocation time.
      const fy = inv.financialYear ?? resolveFinancialYear(inv.extractedData.invoiceDate.value).label;
      if (!byFy.has(fy)) byFy.set(fy, []);
      byFy.get(fy)!.push(inv);
    }

    const buildEnvelope = (rows: typeof pending) => {
      const vouchersXml = rows.map(inv =>
        BenVaultAgent.buildTallyVoucherXml({
          invoiceId: inv.id,               // the idempotency key, carried in <VOUCHERKEY>
          voucherType: 'Purchase',
          ledgerName: inv.vendorName || 'Sundry Creditor',
          amount: Number(inv.totalAmount), // Ben's recompute, never the OCR figure
          date: inv.extractedData.invoiceDate.value,
          narration: `Imported Inv #${inv.extractedData.invoiceNumber?.value || inv.id}`,
          lineItems: [],
        })
      ).join('\n');
      return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>${vouchersXml}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    };

    const { format } = (request.query as { format?: string }) || {};

    // One partition per FY. ExportBatchResultSchema.partitions — never a merged document.
    const partitions = [...byFy.entries()].map(([financialYear, rows]) => ({
      financialYear,
      voucherCount: rows.length,
      totalAmount: rows.reduce((sum, r) => sum + Number(r.totalAmount), 0),
      payload: buildEnvelope(rows),
    }));

    // Download only — do not push to Tally and do not change invoice status.
    if (format === 'xml') {
      return reply.send({ status: 'xml_generated', count: pending.length, partitions });
    }

    // Direct push, one envelope per FY. A failure on one year must not flip the other's rows.
    const exported: string[] = [];
    for (const part of partitions) {
      const result = await BenVaultAgent.pushToTally(part.payload);
      if (!(result.success && !result.responseText.includes('Stub Success'))) continue;
      for (const inv of byFy.get(part.financialYear)!) {
        await db.update(invoices)
          .set({ status: 'exported_to_tally' })
          .where(and(eq(invoices.id, inv.id), eq(invoices.status, 'approved')));
        exported.push(inv.id);
      }
    }

    if (exported.length === pending.length) {
      return reply.send({ status: 'synced_online', count: exported.length, partitions });
    }

    // Tally offline for at least one year: hand back the XML, leave those rows 'approved'.
    return reply.send({ status: 'xml_generated', count: pending.length, partitions });
  });

  return fastify;
}

async function start() {
  const app = await buildServer();
  try {
    await app.listen({ port: env.PORT, host: env.HOST });
    console.log(`🚀 Fastify Core API running on http://${env.HOST}:${env.PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

start();
```

File 04 establishes the backend core, transactional outbox producer/worker, Gwen's orchestration engine, the Ollama GPU priority queue, manual Tally export, and the fine-tuning dataset logger.

### W16 — Password login (`CLAUDE.md` wins if this draft disagrees)

Implemented in `packages/backend/src/server.ts`, not in the scaffold dump above:

- `POST /api/auth/login` — `LoginRequestSchema` / `LoginResponseSchema` in `packages/shared/src/schemas/auth.ts`. Looks up `users` by lowercased email, `argon2.verify` (argon2id hashes from `seed_admin.ts`). Issues `signSessionJwt` (no `targetInvoiceId`). This route has **no** `requireRole` — it is the authenticator.
- `POST /api/auth/link-telegram` — `requireRole('admin', 'clerk')`. Binds numeric `users.telegram_user_id`. Unique violation → 409. Never use `TELEGRAM_ADMIN_CHAT_ID` (a chat id) here.
- Magic-link Edit in PWA stays 15 minutes with `targetInvoiceId`. `JWT_EXPIRY` is the password-session TTL only.
- Forbidden: PIN login, bcrypt, a shared cookie, a session JWT that carries `targetInvoiceId`.

Whenever you are ready, say **"continue"** to proceed to **File 05: Agent Subsystems (Stark OCR, Ben ERP/Tally, Stacy WhatsApp, Ferb Language)**.