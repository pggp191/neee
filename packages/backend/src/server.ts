import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import staticPlugin from '@fastify/static';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { enqueueGwenJob, redisConnection } from './queue/model_affinity.js';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  ExportBatchRequestSchema,
  InvoiceApproveRequestSchema,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { env } from './config/env.js';
import { db, queryClient } from './db/client.js';
import { invoices, modelTrainingDataset, outboxEvents } from './db/schema.js';
import { requireInvoiceScope, requireRole } from './middleware/rbac.js';
import { telegramWebhookRoutes } from './webhooks/telegram.js';
import { BenVaultAgent } from './agents/ben_vault.js';
import { drainVoiceProcesses } from './agents/voice_whisper.js';

export async function buildServer() {
  const fastify = Fastify({ logger: true });

  await fastify.register(cors, {
    origin: env.CORS_ORIGIN.split(',').map((value) => value.trim()),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
  await fastify.register(jwt, { secret: env.JWT_SECRET });
  await fastify.register(multipart, {
    limits: { fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024 },
  });

  const mediaRoot = path.resolve(env.MEDIA_STORAGE_PATH);
  await mkdir(mediaRoot, { recursive: true });
  await fastify.register(staticPlugin, {
    root: mediaRoot,
    prefix: '/media/',
  });

  await fastify.register(telegramWebhookRoutes);

  fastify.addHook('onClose', async () => {
    await drainVoiceProcesses();
  });

  fastify.get('/health', async () => {
    const pgRows = await queryClient<{ pg_ms: string }[]>`
      SELECT (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint AS pg_ms
    `;
    const pgMs = Number(pgRows[0]?.pg_ms ?? 0);
    const clockSkewMs = Math.abs(Date.now() - pgMs);
    const redisPong = await redisConnection.ping();

    const deadLetter = await db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(and(eq(outboxEvents.status, 'failed'), isNull(outboxEvents.alertedAt)));

    const status =
      redisPong === 'PONG' && Number.isFinite(pgMs) && clockSkewMs < env.CLOCK_SKEW_WARN_MS
        ? 'ok'
        : 'degraded';

    return {
      status,
      timestamp: new Date().toISOString(),
      postgres: { ok: Number.isFinite(pgMs) },
      redis: { ok: redisPong === 'PONG' },
      clockSkewMs,
      unalertedDeadLetters: deadLetter.length,
    };
  });

  fastify.post(
    '/api/invoices/upload',
    { preHandler: requireRole('admin', 'clerk') },
    async (request, reply) => {
      const claims = request.user as MagicLinkJwtPayload;
      const file = await request.file();
      if (!file) {
        return reply.status(400).send({ error: 'Missing document file' });
      }

      const buffer = await file.toBuffer();
      const detected = await fileTypeFromBuffer(buffer);
      const mime = detected?.mime ?? 'application/octet-stream';
      if (!mime.startsWith('image/')) {
        return reply.status(415).send({
          error: 'Only image uploads are accepted on this route. PDF/xlsx use the CPU ingest lane.',
        });
      }

      const ext = detected?.ext ? `.${detected.ext}` : '';
      const localName = `pwa_${Date.now()}_${randomUUID()}${ext}`;
      const localSavePath = path.resolve(env.MEDIA_STORAGE_PATH, localName);
      await mkdir(path.dirname(localSavePath), { recursive: true });
      await writeFile(localSavePath, buffer);

      const { jobId } = await enqueueGwenJob(
        'document_ocr',
        {
          imagePath: localSavePath,
          source: 'pwa',
          createdByUserId: claims.sub,
        },
        { jobId: randomUUID() },
      );

      return reply.send({ status: 'queued', intakeJobId: jobId });
    },
  );

  fastify.get('/api/invoices', { preHandler: requireRole('admin', 'clerk') }, async (request) => {
    const claims = request.user as MagicLinkJwtPayload;
    if (claims.role === 'clerk') {
      return db
        .select()
        .from(invoices)
        .where(eq(invoices.createdByUserId, claims.sub))
        .orderBy(invoices.createdAt);
    }
    return db.select().from(invoices).orderBy(invoices.createdAt);
  });

  fastify.get(
    '/api/invoices/:id',
    { preHandler: [requireRole('admin', 'clerk'), requireInvoiceScope()] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
      if (!invoice) return reply.status(404).send({ error: 'Invoice not found' });
      return invoice;
    },
  );

  fastify.post(
    '/api/invoices/:id/approve',
    { preHandler: [requireRole('admin'), requireInvoiceScope()] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = InvoiceApproveRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const humanValues = parsed.data;
      const claims = request.user as MagicLinkJwtPayload;

      const [original] = await db.select().from(invoices).where(eq(invoices.id, id));
      if (!original) return reply.status(404).send({ error: 'Not found' });

      const diffs: Record<string, unknown> = {};
      if (
        humanValues.vendorName &&
        original.extractedData.vendorName.value !== humanValues.vendorName
      ) {
        diffs.vendorName = {
          old: original.extractedData.vendorName.value,
          new: humanValues.vendorName,
        };
      }
      if (
        humanValues.totalAmount !== undefined &&
        original.extractedData.totalAmount.value !== humanValues.totalAmount
      ) {
        diffs.totalAmount = {
          old: original.extractedData.totalAmount.value,
          new: humanValues.totalAmount,
        };
      }

      const updated = await db.transaction(async (tx) => {
        const rows = await tx
          .update(invoices)
          .set({
            status: 'approved',
            vendorName: humanValues.vendorName ?? original.vendorName,
            totalAmount:
              humanValues.totalAmount !== undefined
                ? humanValues.totalAmount.toFixed(2)
                : original.totalAmount,
            updatedAt: sql`NOW()`,
          })
          .where(
            and(
              eq(invoices.id, id),
              eq(invoices.status, 'pending'),
              sql`${invoices.updatedAt} = ${humanValues.expectedUpdatedAt}::timestamptz`,
            ),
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
            editedByUserId: claims.sub,
            isVerifiedForTraining: false,
          });
        }
        return rows;
      });

      if (updated.length === 0) {
        return reply
          .status(409)
          .send({ error: 'Conflict: invoice is no longer pending. Reload and retry.' });
      }
      return reply.send({ status: 'approved' });
    },
  );

  fastify.post(
    '/api/invoices/export-tally',
    { preHandler: requireRole('admin') },
    async (request, reply) => {
      const parsed = ExportBatchRequestSchema.safeParse(request.body ?? { mode: 'download' });
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const claims = request.user as MagicLinkJwtPayload;

      const pending = await db.select().from(invoices).where(eq(invoices.status, 'approved'));
      const selected = parsed.data.invoiceIds
        ? pending.filter((row) => parsed.data.invoiceIds!.includes(row.id))
        : pending;
      if (selected.length === 0) {
        return reply.send({ message: 'No approved invoices to export', count: 0 });
      }

      const result = await BenVaultAgent.exportApprovedBatch(parsed.data, claims.sub);

      if (
        parsed.data.mode === 'download' ||
        parsed.data.targetFormat !== 'TALLY_XML' ||
        !env.TALLY_SYNC_ENABLED
      ) {
        return reply.send({ status: 'xml_generated', ...result });
      }

      const exported: string[] = [];
      for (const part of result.partitions) {
        if (!part.payload) continue;
        const tally = await BenVaultAgent.pushToTally(part.payload);
        if (!tally.success || tally.responseText.includes('Stub Success')) continue;
        const flipped = await db
          .update(invoices)
          .set({ status: 'exported_to_tally', updatedAt: sql`NOW()` })
          .where(
            and(
              eq(invoices.status, 'approved'),
              eq(invoices.financialYear, part.financialYear),
              inArray(
                invoices.id,
                selected.map((row) => row.id),
              ),
            ),
          )
          .returning({ id: invoices.id });
        exported.push(...flipped.map((row) => row.id));
      }

      if (exported.length === selected.length) {
        return reply.send({ status: 'synced_online', count: exported.length, ...result });
      }
      return reply.send({ status: 'xml_generated', count: selected.length, ...result });
    },
  );

  return fastify;
}

async function start() {
  const app = await buildServer();
  try {
    await app.listen({ port: env.PORT, host: env.HOST });
    app.log.info(`Fastify Core API running on http://${env.HOST}:${env.PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

const thisFile = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invoked && path.normalize(thisFile) === path.normalize(invoked)) {
  void start();
}

