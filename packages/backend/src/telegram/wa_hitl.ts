import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  isFinancialIntentText,
  TelegramAlertPayloadSchema,
  type WhatsAppHitlCard,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { auditLogs, outboxEvents } from '../db/schema.js';
import { assertJsonbObject } from '../utils/jsonb.js';

const ActionIdSchema = z.string().uuid();
const HITL_CONSUMED_ACTIONS = ['WHATSAPP_HITL_SENT', 'WHATSAPP_HITL_DISCARDED'] as const;

export type WaHitlTapAction = 'WA_SEND' | 'WA_DISCARD';

export type WaHitlTapDecision =
  | { ok: true; kind: 'send'; messageText: string; recipientPhone: string }
  | { ok: true; kind: 'discard' }
  | { ok: false; reason: string };

/**
 * Canned HITL drafts only. Never echo inbound numerals or a Ben balance.
 * Financial inbound still HITLs; the draft is a non-amount acknowledgement.
 */
export function proposeWhatsAppHitlDraft(input: {
  contactName: string;
  inboundText: string;
  financial: boolean;
  hasDocumentStub: boolean;
}): string {
  if (input.financial) {
    return 'We received your message and will confirm from our records.';
  }
  if (input.hasDocumentStub && !input.inboundText.trim()) {
    return 'We received your document and will review it.';
  }
  return `Noted, ${input.contactName}.`;
}

/**
 * Human tap may queue WhatsApp. Financial *draft* wording still cannot send —
 * AUTO_REPLY never reaches this card with a balance, and Send must not either.
 */
export function decideWaHitlTap(input: {
  action: WaHitlTapAction;
  alreadyConsumed: boolean;
  card: WhatsAppHitlCard | null;
}): WaHitlTapDecision {
  if (!input.card) return { ok: false, reason: 'HITL card not found' };
  if (input.alreadyConsumed) return { ok: false, reason: 'Already handled' };
  if (input.action === 'WA_DISCARD') return { ok: true, kind: 'discard' };
  if (isFinancialIntentText(input.card.draftReply)) {
    return { ok: false, reason: 'Financial wording cannot go to WhatsApp from this card' };
  }
  return {
    ok: true,
    kind: 'send',
    messageText: input.card.draftReply,
    recipientPhone: input.card.recipientPhone,
  };
}

export async function applyWaHitlCallback(input: {
  actionId: string;
  action: WaHitlTapAction;
  actorUserId: string;
}): Promise<{ message: string; editText: string | null }> {
  if (!ActionIdSchema.safeParse(input.actionId).success) {
    return { message: 'HITL card not found', editText: null };
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM outbox_events WHERE id = ${input.actionId}::uuid FOR UPDATE`);
    const [event] = await tx
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.id, input.actionId))
      .limit(1);
    if (!event || event.eventType !== 'TELEGRAM_ALERT') {
      return { message: 'HITL card not found', editText: null };
    }

    const parsed = TelegramAlertPayloadSchema.safeParse(event.payload);
    const card = parsed.success ? (parsed.data.whatsAppHitl ?? null) : null;

    const [prior] = await tx
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.entityId, input.actionId), inArray(auditLogs.action, [...HITL_CONSUMED_ACTIONS])),
      )
      .limit(1);

    const decided = decideWaHitlTap({
      action: input.action,
      alreadyConsumed: Boolean(prior),
      card,
    });

    if (!decided.ok) {
      if (decided.reason === 'Already handled') {
        return {
          message: 'Already handled',
          editText:
            '⚠️ *Already handled*\n\n_This WhatsApp draft was already sent or discarded._',
        };
      }
      return { message: decided.reason, editText: null };
    }

    if (decided.kind === 'discard') {
      const metadata = { channel: 'telegram' };
      assertJsonbObject(metadata, 'auditLogs.metadata');
      await tx.insert(auditLogs).values({
        action: 'WHATSAPP_HITL_DISCARDED',
        actor: `USER:${input.actorUserId}`,
        entityId: input.actionId,
        metadata,
      });
      return {
        message: 'Draft discarded',
        editText: '🚫 *Draft discarded*\n\n_Nothing was sent on WhatsApp._',
      };
    }

    const metadata = { queued: true, financialInbound: card?.financial === true };
    assertJsonbObject(metadata, 'auditLogs.metadata');
    await tx.insert(outboxEvents).values({
      eventType: 'WHATSAPP_SEND_REPLY',
      payload: {
        recipientPhone: decided.recipientPhone,
        messageText: decided.messageText,
        conversationId: input.actionId,
      },
      status: 'queued',
      nextRetryAt: sql`NOW()`,
    });
    await tx.insert(auditLogs).values({
      action: 'WHATSAPP_HITL_SENT',
      actor: `USER:${input.actorUserId}`,
      entityId: input.actionId,
      metadata,
    });
    return {
      message: 'WhatsApp reply queued',
      editText:
        '✅ *WhatsApp reply queued*\n\n_Stacy will send the draft with jitter. Not a Tally post._',
    };
  });
}
