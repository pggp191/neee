import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { auditLogs, outboxEvents } from '../db/schema.js';
import {
  buildOutboxDeadLetterText,
  isTelegramBotApiCoolingDown,
  sendDirectTelegramAlert,
  telegramDispatchReady,
} from '../telegram/bot_api.js';
import { assertJsonbObject } from '../utils/jsonb.js';

export function isTerminalOutboxFailure(retryCount: number, maxRetries: number): boolean {
  return retryCount >= maxRetries;
}

export function isUnalertedDeadLetter(row: { status: string; alertedAt: Date | null }): boolean {
  return row.status === 'failed' && row.alertedAt === null;
}

async function sendDeadLetterAlert(params: {
  eventType: string;
  eventId: string;
  attempts: number;
  error: string;
}): Promise<boolean> {
  return sendDirectTelegramAlert(buildOutboxDeadLetterText(params));
}

/**
 * Terminal outbox failure: audit_logs FIRST in the same transaction as status=failed,
 * then a direct Telegram alert (never another outbox event). alerted_at only on success.
 */
export async function failPermanently(
  eventId: string,
  eventType: string,
  errorMessage: string,
  nextRetryCount: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    const metadata = { error: errorMessage, eventType };
    assertJsonbObject(metadata, 'auditLogs.metadata');
    await tx.insert(auditLogs).values({
      action: 'OUTBOX_DEAD_LETTER',
      actor: 'outbox_worker',
      entityId: eventId,
      metadata,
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

  const sent = await sendDeadLetterAlert({
    eventType,
    eventId,
    attempts: nextRetryCount,
    error: errorMessage,
  });
  if (sent) {
    await db
      .update(outboxEvents)
      .set({ alertedAt: sql`NOW()` })
      .where(eq(outboxEvents.id, eventId));
  }
}

/** Sweep `status='failed' AND alerted_at IS NULL` — Telegram was down when the row died. */
export async function retryUnalertedDeadLetters(): Promise<void> {
  const ready = telegramDispatchReady();
  if (!ready.ok) return;
  if (isTelegramBotApiCoolingDown()) return;

  const backlog = await db
    .select({
      id: outboxEvents.id,
      eventType: outboxEvents.eventType,
      retryCount: outboxEvents.retryCount,
      lastError: outboxEvents.lastError,
    })
    .from(outboxEvents)
    .where(and(eq(outboxEvents.status, 'failed'), sql`${outboxEvents.alertedAt} IS NULL`))
    .limit(20);

  for (const row of backlog) {
    const sent = await sendDeadLetterAlert({
      eventType: row.eventType,
      eventId: row.id,
      attempts: row.retryCount,
      error: row.lastError ?? 'unknown',
    });
    if (sent) {
      await db
        .update(outboxEvents)
        .set({ alertedAt: sql`NOW()` })
        .where(eq(outboxEvents.id, row.id));
    }
  }
}
