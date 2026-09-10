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
import { verify } from 'argon2';
import { enqueueGwenJob, getGwenJob } from './queue/model_affinity.js';
import { isAllowedIntakeMime } from './ingest/mime_router.js';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  ExportBatchRequestSchema,
  InvoiceApproveRequestSchema,
  InvoiceRejectRequestSchema,
  InvoiceRejectResultSchema,
  LinkTelegramRequestSchema,
  LinkTelegramResponseSchema,
  LoginRequestSchema,
  LoginResponseSchema,
  SessionMeSchema,
  TrainingUnverifiedListSchema,
  TrainingVerifyParamsSchema,
  TrainingVerifyResultSchema,
  ChatResponseSchema,
  CompositionResultSchema,
  DocumentOcrJobSchema,
  GeneratedQueryResultSchema,
  IngestJobParamsSchema,
  IngestJobStatusSchema,
  InvoiceListResponseSchema,
  LedgerListQuerySchema,
  LedgerListResponseSchema,
  LedgerSuggestionListSchema,
  ReconciliationReportSchema,
  VaultResultSchema,
  WebResearchResultSchema,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { env } from './config/env.js';
import { db } from './db/client.js';
import { auditLogs, invoices, modelTrainingDataset, users } from './db/schema.js';
import { requireInvoiceScope, requireRole } from './middleware/rbac.js';
import { telegramWebhookRoutes } from './webhooks/telegram.js';
import { BenVaultAgent } from './agents/ben_vault.js';
import { drainVoicePipeline } from './voice/voice_pipeline.js';
import { closeTomChrome } from './agents/tom_scout.js';
import { stacyRoutes } from './routes/stacy_routes.js';
import { policyRoutes } from './routes/policy_routes.js';
import { libraryRoutes } from './library/routes.js';
import { signSessionJwt } from './utils/magic_link.js';
import { decideTrainingVerify } from './training/w15.js';
import { loadGatesDashboard } from './gates/dashboard.js';
import { loadWorkstationHealth, runBootPreflight } from './boot/preflight.js';
import { runW6Compose } from './compose/w6.js';
import { runW5Chat } from './agents/gwen_router.js';
import { registerObservabilityRoutes } from './observability/routes.js';
import { listInvoicesPage } from './invoices/list.js';
import { runW9Research } from './research/w9.js';
import { runW11Query } from './query/w11.js';
import { runJarvisReconcile } from './reconcile/jarvis_turn.js';
import { collectHumanFieldDiffs, prepareInvoiceApproval } from './invoices/approve_gate.js';
import { decideInvoiceReject } from './invoices/reject_gate.js';
import { runW7Vault } from './vault/w7.js';
import { afterInvoiceApproved } from './memory/after_approve.js';
import { suggestLedgersForExtracted } from './memory/embeddings.js';
import { assertJsonbObject } from './utils/jsonb.js';
import {
  acquireInstanceLock,
  duplicateInstanceMessage,
  isAddrInUse,
  probeGwenHealth,
} from './utils/single_instance.js';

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
  await fastify.register(stacyRoutes);
  await fastify.register(policyRoutes);
  await fastify.register(libraryRoutes);
  await registerObservabilityRoutes(fastify);

  fastify.addHook('onReady', async () => {
    await runBootPreflight({
      warn: (msg) => fastify.log.warn(msg),
      error: (msg) => fastify.log.error(msg),
    });
  });

  fastify.addHook('onClose', async () => {
    await drainVoicePipeline();
    await closeTomChrome();
  });

  fastify.get('/health', async () => loadWorkstationHealth());

  fastify.post('/api/auth/login', async (request, reply) => {
    const parsed = LoginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const email = parsed.data.email.trim().toLowerCase();
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        passwordHash: users.passwordHash,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    const passwordOk = user
      ? await verify(user.passwordHash, parsed.data.password).catch(() => false)
      : false;
    if (!user || !user.isActive || !passwordOk) {
      return reply.status(401).send({ error: 'Invalid email or password' });
    }

    const token = signSessionJwt({ sub: user.id, role: user.role });
    return reply.send(
      LoginResponseSchema.parse({ token, role: user.role, userId: user.id }),
    );
  });

  fastify.get('/api/auth/me', { preHandler: requireRole('admin', 'clerk') }, async (request, reply) => {
    const claims = request.user as MagicLinkJwtPayload;
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        role: users.role,
        telegramUserId: users.telegramUserId,
      })
      .from(users)
      .where(and(eq(users.id, claims.sub), eq(users.isActive, true)))
      .limit(1);
    if (!user) {
      return reply.status(403).send({ error: 'Access denied: user inactive or unknown' });
    }
    return SessionMeSchema.parse({
      userId: user.id,
      email: user.email,
      role: user.role,
      telegramUserId: user.telegramUserId,
    });
  });

  fastify.post(
    '/api/auth/link-telegram',
    { preHandler: requireRole('admin', 'clerk') },
    async (request, reply) => {
      const parsed = LinkTelegramRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const claims = request.user as MagicLinkJwtPayload;
      try {
        const updated = await db
          .update(users)
          .set({
            telegramUserId: parsed.data.telegramUserId,
            updatedAt: sql`NOW()`,
          })
          .where(and(eq(users.id, claims.sub), eq(users.isActive, true)))
          .returning({ id: users.id });
        if (updated.length === 0) {
          return reply.status(403).send({ error: 'Access denied: user inactive or unknown' });
        }
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          return reply.status(409).send({
            error: 'That Telegram user id is already linked to another account',
          });
        }
        throw err;
      }
      return reply.send(
        LinkTelegramResponseSchema.parse({
          status: 'linked',
          telegramUserId: parsed.data.telegramUserId,
        }),
      );
    },
  );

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
      if (!isAllowedIntakeMime(mime, buffer)) {
        return reply.status(415).send({
          error: 'Unsupported document type. Images, PDF, xlsx, and csv only. Legacy .xls is not evaluated.',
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
          declaredMime: file.mimetype,
        },
        { jobId: randomUUID() },
      );

      return reply.send({ status: 'queued', intakeJobId: jobId });
    },
  );

  fastify.get('/api/invoices', { preHandler: requireRole('admin', 'clerk') }, async (request, reply) => {
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await listInvoicesPage({ actor: claims, query: request.query });
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return InvoiceListResponseSchema.parse(outcome.result);
  });

  fastify.get('/api/ledgers', { preHandler: requireRole('admin') }, async (request, reply) => {
    const parsed = LedgerListQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid ledger list query' });
    }
    const page = await BenVaultAgent.listLedgers({
      companyId: parsed.data.companyId,
      stateCode: parsed.data.stateCode,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
    return LedgerListResponseSchema.parse({
      items: page.items,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
      hasMore: page.hasMore,
    });
  });

  fastify.post('/api/chat', { preHandler: requireRole('admin', 'clerk') }, async (request, reply) => {
    request.raw.setTimeout(180_000);
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await runW5Chat(request.body, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return ChatResponseSchema.parse(outcome.result);
  });

  fastify.post('/api/compose', { preHandler: requireRole('admin', 'clerk') }, async (request, reply) => {
    request.raw.setTimeout(180_000);
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await runW6Compose(request.body, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return CompositionResultSchema.parse(outcome.result);
  });

  fastify.post('/api/research', { preHandler: requireRole('admin', 'clerk') }, async (request, reply) => {
    request.raw.setTimeout(120_000);
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await runW9Research(request.body, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return WebResearchResultSchema.parse(outcome.result);
  });

  fastify.post('/api/query', { preHandler: requireRole('admin') }, async (request, reply) => {
    request.raw.setTimeout(180_000);
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await runW11Query(request.body, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return GeneratedQueryResultSchema.parse(outcome.result);
  });

  fastify.post('/api/reconcile', { preHandler: requireRole('admin') }, async (request, reply) => {
    request.raw.setTimeout(180_000);
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await runJarvisReconcile(request.body, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return ReconciliationReportSchema.parse(outcome.result);
  });

  fastify.post('/api/vault', { preHandler: requireRole('admin', 'clerk') }, async (request, reply) => {
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await runW7Vault(request.body, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return VaultResultSchema.parse(outcome.result);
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

  fastify.get(
    '/api/invoices/:id/ledger-suggestions',
    { preHandler: [requireRole('admin', 'clerk'), requireInvoiceScope()] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
      if (!invoice) return reply.status(404).send({ error: 'Invoice not found' });
      const suggestions = await suggestLedgersForExtracted(
        invoice.vendorName ?? invoice.extractedData.vendorName.value,
        invoice.extractedData,
      );
      return LedgerSuggestionListSchema.parse({ suggestions });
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

      const prepared = prepareInvoiceApproval(original.extractedData, humanValues);
      if (!prepared.ok) {
        return reply.status(400).send({ error: `Cannot approve: ${prepared.reason}` });
      }

      const diffs = collectHumanFieldDiffs(original.extractedData, humanValues);
      const humanCorrectedOutput = Object.fromEntries(
        Object.entries(diffs).map(([field, change]) => [field, change.new]),
      );
      const nextExtracted = prepared.nextExtracted;
      const computedTotal = prepared.computed.grandTotal;
      assertJsonbObject(nextExtracted, 'extractedData');
      assertJsonbObject(humanCorrectedOutput, 'humanCorrectedOutput');
      assertJsonbObject(diffs, 'fieldDifferences');

      try {
        await db.transaction(async (tx) => {
          // File 09 Prompt 6: persist the training pair BEFORE the status flip.
          // Both writes stay in this transaction so a 409 rolls the pair back.
          if (Object.keys(diffs).length > 0) {
            await tx.insert(modelTrainingDataset).values({
              invoiceId: id,
              imagePath: original.imagePath,
              modelRawOutput: original.extractedData,
              humanCorrectedOutput,
              fieldDifferences: diffs,
              editedByUserId: claims.sub,
              isVerifiedForTraining: false,
            });
          }

          const rows = await tx
            .update(invoices)
            .set({
              status: 'approved',
              vendorName: nextExtracted.vendorName.value,
              vendorGstin: nextExtracted.vendorGstin?.value,
              buyerGstin: nextExtracted.buyerGstin?.value,
              taxType: prepared.computed.taxType,
              totalAmount: computedTotal.toFixed(2),
              extractedData: nextExtracted,
              updatedAt: sql`NOW()`,
            })
            .where(
              and(
                eq(invoices.id, id),
                eq(invoices.status, 'pending'),
                // JSON dates are millisecond Date values; Postgres timestamptz keeps microseconds.
                sql`date_trunc('milliseconds', ${invoices.updatedAt}) = date_trunc('milliseconds', ${humanValues.expectedUpdatedAt}::timestamptz)`,
              ),
            )
            .returning({ id: invoices.id });

          if (rows.length === 0) {
            throw new ApproveConflictError();
          }
        });
      } catch (err) {
        if (err instanceof ApproveConflictError) {
          return reply
            .status(409)
            .send({ error: 'Conflict: invoice is no longer pending. Reload and retry.' });
        }
        throw err;
      }
      await afterInvoiceApproved({
        invoiceId: id,
        imagePath: original.imagePath,
        vendorName: nextExtracted.vendorName.value,
        extracted: nextExtracted,
        diffs,
      });
      return reply.send({ status: 'approved' });
    },
  );

  fastify.post(
    '/api/invoices/:id/reject',
    { preHandler: [requireRole('admin'), requireInvoiceScope()] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = InvoiceRejectRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const claims = request.user as MagicLinkJwtPayload;
      const [original] = await db.select().from(invoices).where(eq(invoices.id, id));
      if (!original) return reply.status(404).send({ error: 'Not found' });

      const decision = decideInvoiceReject({ status: original.status });
      if (!decision.ok) {
        return reply.status(decision.status).send({ error: decision.error });
      }

      try {
        await db.transaction(async (tx) => {
          const rows = await tx
            .update(invoices)
            .set({ status: 'rejected', updatedAt: sql`NOW()` })
            .where(
              and(
                eq(invoices.id, id),
                eq(invoices.status, 'pending'),
                sql`date_trunc('milliseconds', ${invoices.updatedAt}) = date_trunc('milliseconds', ${parsed.data.expectedUpdatedAt}::timestamptz)`,
              ),
            )
            .returning({ id: invoices.id });
          if (rows.length === 0) {
            throw new ApproveConflictError();
          }
          const metadata = { channel: 'pwa' };
          assertJsonbObject(metadata, 'auditLogs.metadata');
          await tx.insert(auditLogs).values({
            action: 'HITL_REJECTED',
            actor: `USER:${claims.sub}`,
            entityId: id,
            metadata,
          });
        });
      } catch (err) {
        if (err instanceof ApproveConflictError) {
          return reply
            .status(409)
            .send({ error: 'Conflict: invoice is no longer pending. Reload and retry.' });
        }
        throw err;
      }
      return reply.send(InvoiceRejectResultSchema.parse({ status: 'rejected', id }));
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

      let result;
      try {
        result = await BenVaultAgent.exportApprovedBatch(parsed.data, claims.sub);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Export failed';
        request.log.warn({ err }, 'W2 export refused');
        return reply.status(409).send({ error: message });
      }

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

  fastify.get(
    '/api/training/unverified',
    { preHandler: requireRole('admin') },
    async () => {
      const rows = await db
        .select({
          id: modelTrainingDataset.id,
          invoiceId: modelTrainingDataset.invoiceId,
          imagePath: modelTrainingDataset.imagePath,
          modelRawOutput: modelTrainingDataset.modelRawOutput,
          humanCorrectedOutput: modelTrainingDataset.humanCorrectedOutput,
          fieldDifferences: modelTrainingDataset.fieldDifferences,
          editedByUserId: modelTrainingDataset.editedByUserId,
          editedByEmail: users.email,
          editedByName: users.fullName,
          createdAt: modelTrainingDataset.createdAt,
        })
        .from(modelTrainingDataset)
        .innerJoin(users, eq(modelTrainingDataset.editedByUserId, users.id))
        .where(eq(modelTrainingDataset.isVerifiedForTraining, false))
        .orderBy(desc(modelTrainingDataset.createdAt));
      return TrainingUnverifiedListSchema.parse(rows);
    },
  );

  fastify.post(
    '/api/training/:id/verify',
    { preHandler: requireRole('admin') },
    async (request, reply) => {
      const params = TrainingVerifyParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.status(400).send({ error: 'Invalid training record id' });
      }
      const { id } = params.data;
      const claims = request.user as MagicLinkJwtPayload;

      const [record] = await db
        .select({
          id: modelTrainingDataset.id,
          editedByUserId: modelTrainingDataset.editedByUserId,
          isVerifiedForTraining: modelTrainingDataset.isVerifiedForTraining,
        })
        .from(modelTrainingDataset)
        .where(eq(modelTrainingDataset.id, id))
        .limit(1);

      const decision = decideTrainingVerify({
        record,
        verifierUserId: claims.sub,
      });
      if (!decision.ok) {
        return reply.status(decision.status).send({ error: decision.error });
      }

      const updated = await db
        .update(modelTrainingDataset)
        .set({
          isVerifiedForTraining: true,
          verifiedByUserId: claims.sub,
          verifiedAt: sql`NOW()`,
        })
        .where(
          and(
            eq(modelTrainingDataset.id, id),
            eq(modelTrainingDataset.isVerifiedForTraining, false),
            ne(modelTrainingDataset.editedByUserId, claims.sub),
          ),
        )
        .returning({ id: modelTrainingDataset.id });

      if (updated.length === 0) {
        return reply.status(409).send({ error: 'Training record could not be verified' });
      }
      return reply.send(TrainingVerifyResultSchema.parse({ status: 'verified', id }));
    },
  );

  fastify.get('/api/gates', { preHandler: requireRole('admin') }, async () => loadGatesDashboard());

  fastify.get(
    '/api/ingest/jobs/:jobId',
    { preHandler: requireRole('admin', 'clerk') },
    async (request, reply) => {
      const params = IngestJobParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.status(400).send({ error: 'Invalid job id' });
      }
      const job = await getGwenJob(params.data.jobId);
      if (!job) {
        return reply.status(404).send({ error: 'Intake job not found' });
      }
      const payload = DocumentOcrJobSchema.safeParse(job.data);
      const claims = request.user as MagicLinkJwtPayload;
      if (claims.role === 'clerk') {
        if (!payload.success || payload.data.createdByUserId !== claims.sub) {
          return reply.status(403).send({ error: 'Access denied' });
        }
      }
      const bullState = await job.getState();
      const mapped =
        bullState === 'completed' ||
        bullState === 'failed' ||
        bullState === 'active' ||
        bullState === 'waiting'
          ? bullState
          : 'unknown';
      const parsed = IngestJobStatusSchema.safeParse(job.progress);
      if (parsed.success) {
        const failed = parsed.data.state === 'failed' || mapped === 'failed';
        const completed = !failed && (parsed.data.state === 'completed' || mapped === 'completed');
        return IngestJobStatusSchema.parse({
          ...parsed.data,
          state: failed ? 'failed' : completed ? 'completed' : mapped,
        });
      }
      return IngestJobStatusSchema.parse({
        jobId: params.data.jobId,
        state: mapped,
        steps: [],
        ...(typeof job.failedReason === 'string' && job.failedReason
          ? { error: job.failedReason }
          : {}),
      });
    },
  );

  return fastify;
}

function isPgUniqueViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5; depth += 1) {
    if (!current || typeof current !== 'object') return false;
    if ('code' in current && (current as { code: unknown }).code === '23505') return true;
    current = 'cause' in current ? (current as { cause: unknown }).cause : undefined;
  }
  return false;
}

class ApproveConflictError extends Error {
  constructor() {
    super('INVOICE_APPROVE_CONFLICT');
    this.name = 'ApproveConflictError';
  }
}

async function start() {
  const origin = `http://${env.HOST}:${env.PORT}`;
  const lock = acquireInstanceLock('gwen-backend');
  if (!lock.ok) {
    const healthy = await probeGwenHealth(origin);
    if (healthy) {
      console.error(duplicateInstanceMessage('gwen-backend', { pid: lock.pid, origin }));
      process.exit(0);
    }
    console.error(
      `Gwen API lock is held${lock.pid ? ` by pid ${lock.pid}` : ''} but ${origin}/health did not respond. Stop the other process, then retry.`,
    );
    process.exit(1);
  }

  const app = await buildServer();
  const release = (): void => lock.release();
  app.addHook('onClose', async () => {
    release();
  });
  process.on('exit', release);

  try {
    await app.listen({ port: env.PORT, host: env.HOST });
    app.log.info(`Fastify Core API running on http://${env.HOST}:${env.PORT}`);
  } catch (err) {
    release();
    if (isAddrInUse(err)) {
      const healthy = await probeGwenHealth(origin);
      if (healthy) {
        console.error(duplicateInstanceMessage('gwen-backend', { origin }));
        process.exit(0);
      }
      console.error(
        `Port ${env.PORT} is already in use on ${env.HOST}. Stop the other listener, then retry. Not starting a second Gwen API.`,
      );
      process.exit(1);
    }
    app.log.error(err);
    process.exit(1);
  }
}

const thisFile = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invoked && path.normalize(thisFile) === path.normalize(invoked)) {
  void start();
}

