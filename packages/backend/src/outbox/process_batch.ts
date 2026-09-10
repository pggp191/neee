import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import {
  TelegramAlertPayloadSchema,
  TelegramApprovalPayloadSchema,
  WhatsAppReplyPayloadSchema,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db, queryClient } from '../db/client.js';
import { auditLogs, invoices, outboxEvents, users } from '../db/schema.js';
import { StacyCommsAgent } from '../agents/stacy_comms.js';
import { sendTelegramMessage } from '../telegram/bot_api.js';
import { assertJsonbObject } from '../utils/jsonb.js';
import { TELEGRAM_OUTBOX_EVENT_TYPES, type OutboxEventTypeName } from './event_types.js';
import {
  failPermanently,
  isTerminalOutboxFailure,
  retryUnalertedDeadLetters,
} from './dead_letter.js';
import {
  buildInvoiceApprovalKeyboard,
  buildInvoiceApprovalText,
  buildWhatsAppHitlKeyboard,
  buildWhatsAppHitlText,
} from '../telegram/card_templates.js';

export {
  OUTBOX_CLAIM_SKIP_LOCKED,
  TELEGRAM_OUTBOX_EVENT_TYPES,
  WHATSAPP_OUTBOX_EVENT_TYPES,
  type OutboxEventTypeName,
} from './event_types.js';

export type OutboxBatchOptions = {
  eventTypes: readonly OutboxEventTypeName[];
  sweepExpiry?: boolean;
  retryDeadLetters?: boolean;
};

async function dispatchTelegramApproval(raw: unknown): Promise<void> {
  const payload = TelegramApprovalPayloadSchema.parse(raw);

  const linked = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(
      and(
        eq(users.role, 'admin'),
        eq(users.isActive, true),
        sql`${users.telegramUserId} IS NOT NULL`,
      ),
    )
    .limit(1);
  const fallback =
    linked.length > 0
      ? []
      : await db
          .select({ id: users.id, role: users.role })
          .from(users)
          .where(and(eq(users.role, 'admin'), eq(users.isActive, true)))
          .limit(1);
  const admin = linked[0] ?? fallback[0];

  const keyboard = buildInvoiceApprovalKeyboard({
    invoiceId: payload.invoiceId,
    editorUserId: admin?.id,
    editorRole: admin?.role,
  });

  await sendTelegramMessage({
    text: buildInvoiceApprovalText(payload),
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function dispatchTelegramAlert(raw: unknown): Promise<void> {
  const payload = TelegramAlertPayloadSchema.parse(raw);
  if (payload.whatsAppHitl) {
    await sendTelegramMessage({
      text: buildWhatsAppHitlText(payload.whatsAppHitl),
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: buildWhatsAppHitlKeyboard(payload.whatsAppHitl.actionId) },
    });
    return;
  }
  await sendTelegramMessage({
    text: payload.message,
    parse_mode: 'Markdown',
  });
}

async function dispatchWhatsAppReply(raw: unknown): Promise<void> {
  const payload = WhatsAppReplyPayloadSchema.parse(raw);
  const phone = payload.recipientPhone;
  const jid = phone.includes('@') ? phone : `${phone.replace(/^\+/, '')}@s.whatsapp.net`;
  await StacyCommsAgent.sendWithJitter(jid, payload.messageText);
}

async function claimQueuedOutboxEvents(
  eventTypes: readonly OutboxEventTypeName[],
  limit = 10,
): Promise<Array<{ id: string }>> {
  if (eventTypes.length === 0) return [];
  const types = [...eventTypes];
  return queryClient<{ id: string }[]>`
    UPDATE outbox_events
    SET status = 'processing', locked_at = NOW()
    WHERE id IN (
      SELECT id FROM outbox_events
      WHERE status = 'queued'
        AND next_retry_at <= NOW()
        AND event_type = ANY(${queryClient.array(types)}::text[])
      ORDER BY next_retry_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `;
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
    const metadata = { count: expired.length, ids: expired.map((row) => row.id) };
    assertJsonbObject(metadata, 'auditLogs.metadata');
    await db.insert(auditLogs).values({
      action: 'INVOICE_EXPIRY_SWEEP',
      actor: 'outbox_worker',
      entityId: expired[0].id,
      metadata,
    });
  }
}

/**
 * Claim queued outbox rows. Telegram ticks belong on gwen-outbox-worker.
 * WHATSAPP_SEND_REPLY ticks belong on gwen-stacy-whatsapp (the Baileys owner).
 */
export async function processOutboxBatch(
  options: OutboxBatchOptions = {
    eventTypes: TELEGRAM_OUTBOX_EVENT_TYPES,
    sweepExpiry: true,
    retryDeadLetters: true,
  },
): Promise<void> {
  await reclaimExpiredLeases();
  const eventTypes = [...options.eventTypes];
  if (eventTypes.length === 0) return;

  const claimedIds = await claimQueuedOutboxEvents(eventTypes);
  if (claimedIds.length === 0) {
    if (options.sweepExpiry !== false) await expirePendingInvoices();
    if (options.retryDeadLetters !== false) await retryUnalertedDeadLetters();
    return;
  }

  const pendingEvents = await db
    .select()
    .from(outboxEvents)
    .where(
      inArray(
        outboxEvents.id,
        claimedIds.map((row) => row.id),
      ),
    );

  for (const event of pendingEvents) {
    try {
      if (event.eventType === 'TELEGRAM_APPROVAL_REQUEST') {
        await dispatchTelegramApproval(event.payload);
      } else if (event.eventType === 'TELEGRAM_ALERT') {
        await dispatchTelegramAlert(event.payload);
      } else if (event.eventType === 'WHATSAPP_SEND_REPLY') {
        await dispatchWhatsAppReply(event.payload);
      }

      await db
        .update(outboxEvents)
        .set({ status: 'completed', processedAt: sql`NOW()`, lockedAt: null })
        .where(eq(outboxEvents.id, event.id));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const nextRetryCount = event.retryCount + 1;
      if (isTerminalOutboxFailure(nextRetryCount, event.maxRetries)) {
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

  if (options.sweepExpiry !== false) await expirePendingInvoices();
  if (options.retryDeadLetters !== false) await retryUnalertedDeadLetters();
}
