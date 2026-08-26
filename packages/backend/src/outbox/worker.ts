import { and, eq, lte, sql } from 'drizzle-orm';
import { TelegramAlertPayloadSchema, TelegramApprovalPayloadSchema } from '@gwen/shared';
import { env } from '../config/env.js';
import { db, queryClient } from '../db/client.js';
import { auditLogs, invoices, outboxEvents, users } from '../db/schema.js';
import { gwenQueue, startGwenQueueWorker } from '../queue/model_affinity.js';
import { StacyCommsAgent } from '../agents/stacy_comms.js';
import { drainVoiceProcesses } from '../agents/voice_whisper.js';
import { runW1ImageIntake } from '../ingest/w1_image.js';
import { sendDirectTelegramAlert, sendTelegramMessage, escapeMarkdown } from '../telegram/bot_api.js';
import {
  buildInvoiceApprovalKeyboard,
  buildInvoiceApprovalText,
} from '../telegram/card_templates.js';

async function dispatchTelegramApproval(raw: unknown): Promise<void> {
  const payload = TelegramApprovalPayloadSchema.parse(raw);

  const [admin] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.role, 'admin'))
    .limit(1);

  const keyboard = buildInvoiceApprovalKeyboard({
    invoiceId: payload.invoiceId,
    editorUserId: admin?.id,
    editorRole: admin?.role,
  });

  await sendTelegramMessage({
    chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
    text: buildInvoiceApprovalText(payload),
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function dispatchTelegramAlert(raw: unknown): Promise<void> {
  const payload = TelegramAlertPayloadSchema.parse(raw);
  await sendTelegramMessage({
    chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
    text: payload.message,
    parse_mode: 'Markdown',
  });
}

async function reclaimExpiredLeases(): Promise<void> {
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
        sql`${outboxEvents.lockedAt} < NOW() - (${env.OUTBOX_LEASE_TIMEOUT_MS}::bigint * INTERVAL '1 millisecond')`,
      ),
    );
}

async function expirePendingInvoices(): Promise<void> {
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

async function failPermanently(eventId: string, eventType: string, errorMessage: string, nextRetryCount: number) {
  await db.transaction(async (tx) => {
    await tx.insert(auditLogs).values({
      action: 'OUTBOX_DEAD_LETTER',
      actor: 'outbox_worker',
      entityId: eventId,
      metadata: { error: errorMessage, eventType },
    });
    await tx
      .update(outboxEvents)
      .set({
        status: 'failed',
        retryCount: nextRetryCount,
        lastError: errorMessage,
        failedAt: sql`NOW()`,
        lockedAt: null,
      })
      .where(eq(outboxEvents.id, eventId));
  });

  const sent = await sendDirectTelegramAlert(
    `🚨 *Outbox Event Failed Permanently*\nEvent: \`${eventType}\`\nEntity: \`${eventId}\`\nAttempts: ${nextRetryCount}\nError: ${escapeMarkdown(errorMessage)}`,
  );
  if (sent) {
    await db
      .update(outboxEvents)
      .set({ alertedAt: sql`NOW()` })
      .where(eq(outboxEvents.id, eventId));
  }
}

export async function processOutboxBatch(): Promise<void> {
  await reclaimExpiredLeases();

  const pendingEvents = await db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.status, 'queued'),
        lte(outboxEvents.nextRetryAt, sql`NOW()`),
        sql`${outboxEvents.eventType} IN ('TELEGRAM_APPROVAL_REQUEST', 'TELEGRAM_ALERT', 'WHATSAPP_SEND_REPLY')`,
      ),
    )
    .limit(10);

  for (const event of pendingEvents) {
    const claimed = await db
      .update(outboxEvents)
      .set({ status: 'processing', lockedAt: sql`NOW()` })
      .where(and(eq(outboxEvents.id, event.id), eq(outboxEvents.status, 'queued')))
      .returning({ id: outboxEvents.id });
    if (claimed.length === 0) continue;

    try {
      if (event.eventType === 'TELEGRAM_APPROVAL_REQUEST') {
        await dispatchTelegramApproval(event.payload);
      } else if (event.eventType === 'TELEGRAM_ALERT') {
        await dispatchTelegramAlert(event.payload);
      } else if (event.eventType === 'WHATSAPP_SEND_REPLY') {
        const phone = String((event.payload as { recipientPhone?: string }).recipientPhone ?? '');
        const text = String((event.payload as { messageText?: string }).messageText ?? '');
        const jid = phone.includes('@') ? phone : `${phone.replace(/^\+/, '')}@s.whatsapp.net`;
        await StacyCommsAgent.sendWithJitter(jid, text);
      }

      await db
        .update(outboxEvents)
        .set({ status: 'completed', processedAt: sql`NOW()`, lockedAt: null })
        .where(eq(outboxEvents.id, event.id));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const nextRetryCount = event.retryCount + 1;
      if (nextRetryCount >= event.maxRetries) {
        await failPermanently(event.id, event.eventType, message, nextRetryCount);
      } else {
        await db
          .update(outboxEvents)
          .set({
            status: 'queued',
            retryCount: nextRetryCount,
            lastError: message,
            nextRetryAt: sql`NOW() + (${Math.pow(2, nextRetryCount)} * INTERVAL '1 second')`,
            lockedAt: null,
          })
          .where(eq(outboxEvents.id, event.id));
      }
    }
  }

  await expirePendingInvoices();
}

async function startWorker(): Promise<void> {
  console.log('Gwen outbox worker initializing...');

  await gwenQueue.add(
    'outbox_tick',
    {},
    { repeat: { every: 2000 }, priority: 1, jobId: 'outbox-tick' },
  );

  startGwenQueueWorker({
    outbox_tick: async () => {
      await processOutboxBatch();
    },
    interactive_comms: async () => {
      await processOutboxBatch();
    },
    document_ocr: async (job) => {
      await runW1ImageIntake(job.data);
    },
  });

  console.log('Gwen outbox worker listening (P1 comms, P2 OCR, outbox tick).');
}

function shutdown(): void {
  void drainVoiceProcesses();
  void queryClient.end();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

void startWorker();
