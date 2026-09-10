import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  InboundBurstSchema,
  isFinancialIntentText,
  type InboundBurst,
  type PolicyType,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { auditLogs, contactPolicies, outboxEvents } from '../db/schema.js';
import { sendDirectTelegramAlert } from '../telegram/bot_api.js';
import { buildWhatsAppHitlText } from '../telegram/card_templates.js';
import { proposeWhatsAppHitlDraft } from '../telegram/wa_hitl.js';
import { assertJsonbObject } from '../utils/jsonb.js';
import { hintWeakAiBurst } from '../weak_ai/intent_classifier.js';
import { routeAfterWeakAi } from '../weak_ai/fast_path.js';

export type StacyDispatchAction = 'drop' | 'instant_alert' | 'auto_reply' | 'hitl';

export type InboundContactPolicy = {
  policyType: PolicyType;
  allowedTopics: string[];
  contactName: string;
};

export function topicAllowed(text: string, allowedTopics: string[]): boolean {
  if (allowedTopics.length === 0) return false;
  const lower = text.toLowerCase();
  return allowedTopics.some((topic) => topic.length > 0 && lower.includes(topic.toLowerCase()));
}

/**
 * W3 dispatch after the burst window closes.
 * Financial text is HITL at any policy, including AUTO_REPLY. Groups never auto-reply.
 */
export function decideStacyDispatch(input: {
  policyType: PolicyType;
  allowedTopics: string[];
  text: string;
  isGroup: boolean;
}): StacyDispatchAction {
  if (input.policyType === 'IGNORED') return 'drop';
  if (input.policyType === 'INSTANT_ALERT') return 'instant_alert';
  if (isFinancialIntentText(input.text)) return 'hitl';
  if (input.isGroup) return 'hitl';
  if (input.policyType === 'AUTO_REPLY' && topicAllowed(input.text, input.allowedTopics)) {
    return 'auto_reply';
  }
  return 'hitl';
}

/**
 * Groups never AUTO_REPLY — even when the stored policy says so.
 * Unknown numbers are HITL, never an implicit allowlist hit.
 */
export function resolveInboundPolicy(
  policy: {
    policyType: PolicyType;
    allowedTopics: string[];
    contactName: string;
  } | null,
  isGroup: boolean,
): InboundContactPolicy {
  if (!policy) {
    return { policyType: 'HITL_APPROVAL', allowedTopics: [], contactName: 'Unknown' };
  }
  if (isGroup && policy.policyType === 'AUTO_REPLY') {
    return {
      policyType: 'HITL_APPROVAL',
      allowedTopics: policy.allowedTopics,
      contactName: policy.contactName,
    };
  }
  return {
    policyType: policy.policyType,
    allowedTopics: policy.allowedTopics,
    contactName: policy.contactName,
  };
}

/** Lookup keys: E.164 and/or group JID. Never fuzzy-match a phone onto a ledger. */
export function policyLookupKeys(phoneOrJid: string): string[] {
  const keys = new Set<string>();
  const trimmed = phoneOrJid.trim();
  if (!trimmed) return [];
  keys.add(trimmed);
  if (trimmed.endsWith('@g.us')) return [...keys];
  const local = trimmed.replace(/@.*$/, '');
  const digits = local.replace(/[^\d]/g, '');
  if (digits) keys.add(`+${digits}`);
  return [...keys];
}

export async function evaluatePolicy(
  phoneNumber: string,
  isGroup: boolean,
): Promise<InboundContactPolicy> {
  const keys = policyLookupKeys(phoneNumber);
  const [policy] =
    keys.length === 0
      ? []
      : await db
          .select()
          .from(contactPolicies)
          .where(
            keys.length === 1
              ? eq(contactPolicies.phoneNumber, keys[0])
              : inArray(contactPolicies.phoneNumber, keys),
          )
          .limit(1);
  return resolveInboundPolicy(
    policy
      ? {
          policyType: policy.policyType,
          allowedTopics: policy.allowedTopics,
          contactName: policy.contactName,
        }
      : null,
    isGroup,
  );
}

export function burstPlainText(burst: InboundBurst): string {
  return burst.items
    .filter((item) => item.kind === 'text' || item.kind === 'voice')
    .map((item) => (item.kind === 'text' ? item.body : item.transcript))
    .join('\n');
}

export type WeakAiBurstHint = { top1Financial: boolean };

export type BurstDispatchPorts = {
  evaluatePolicy: typeof evaluatePolicy;
  /** W14 route hint. Default is slow-path (no classifier answer). */
  routeWeakAi?: (text: string) => Promise<WeakAiBurstHint>;
  sendInstantAlert: (input: {
    text: string;
    contactKey: string;
    contactName: string;
  }) => Promise<void>;
  queueAutoReply: (input: {
    recipientPhone: string;
    messageText: string;
    contactKey: string;
  }) => Promise<void>;
  queueHitl: (input: {
    contactKey: string;
    contactName: string;
    text: string;
    itemCount: number;
    financial: boolean;
    recipientPhone: string;
    hasDocumentStub: boolean;
  }) => Promise<void>;
};

async function defaultSendInstantAlert(input: {
  text: string;
  contactKey: string;
  contactName: string;
}): Promise<void> {
  const metadata = { contactName: input.contactName };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.insert(auditLogs).values({
    action: 'WHATSAPP_INSTANT_ALERT',
    actor: 'STACY_AGENT',
    entityId: input.contactKey,
    metadata,
  });
  await sendDirectTelegramAlert(input.text);
}

async function defaultQueueAutoReply(input: {
  recipientPhone: string;
  messageText: string;
  contactKey: string;
}): Promise<void> {
  const metadata = { queued: true };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.transaction(async (tx) => {
    await tx.insert(outboxEvents).values({
      eventType: 'WHATSAPP_SEND_REPLY',
      payload: { recipientPhone: input.recipientPhone, messageText: input.messageText },
      status: 'queued',
      nextRetryAt: sql`NOW()`,
    });
    await tx.insert(auditLogs).values({
      action: 'WHATSAPP_AUTO_REPLY_QUEUED',
      actor: 'STACY_AGENT',
      entityId: input.contactKey,
      metadata,
    });
  });
}

async function defaultQueueHitl(input: {
  contactKey: string;
  contactName: string;
  text: string;
  itemCount: number;
  financial: boolean;
  recipientPhone: string;
  hasDocumentStub: boolean;
}): Promise<void> {
  const actionId = randomUUID();
  const draftReply = proposeWhatsAppHitlDraft({
    contactName: input.contactName,
    inboundText: input.text,
    financial: input.financial,
    hasDocumentStub: input.hasDocumentStub,
  });
  const whatsAppHitl = {
    actionId,
    recipientPhone: input.recipientPhone,
    contactName: input.contactName,
    inboundText: input.text.slice(0, 800),
    draftReply,
    financial: input.financial,
  };
  const metadata = { itemCount: input.itemCount, financial: input.financial, actionId };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.transaction(async (tx) => {
    await tx.insert(outboxEvents).values({
      id: actionId,
      eventType: 'TELEGRAM_ALERT',
      payload: {
        message: buildWhatsAppHitlText(whatsAppHitl),
        entityId: actionId,
        whatsAppHitl,
      },
      status: 'queued',
      nextRetryAt: sql`NOW()`,
    });
    await tx.insert(auditLogs).values({
      action: 'WHATSAPP_HITL_QUEUED',
      actor: 'STACY_AGENT',
      entityId: input.contactKey,
      metadata,
    });
  });
}

const defaultPorts: BurstDispatchPorts = {
  evaluatePolicy,
  sendInstantAlert: defaultSendInstantAlert,
  queueAutoReply: defaultQueueAutoReply,
  queueHitl: defaultQueueHitl,
};

/**
 * One coalesced inbound turn. Documents are stubs — never OCR totals.
 * Financial intent never auto-replies.
 */
export async function dispatchBurst(
  burst: InboundBurst,
  ports: BurstDispatchPorts = defaultPorts,
): Promise<StacyDispatchAction> {
  const parsed = InboundBurstSchema.parse(burst);
  const contactKey = parsed.contactKey;
  const isGroup = contactKey.endsWith('@g.us');
  const phone = isGroup ? contactKey : contactKey.replace(/@.*/, '');
  const policyPhone = isGroup ? contactKey : `+${phone.replace(/^\+/, '')}`;
  const text = burstPlainText(parsed);
  const policy = await ports.evaluatePolicy(policyPhone, isGroup);
  if (policy.policyType === 'IGNORED') return 'drop';
  if (policy.policyType === 'INSTANT_ALERT') {
    await ports.sendInstantAlert({
      text: `🚨 *WhatsApp instant alert*\nContact: ${policy.contactName}\n${text.slice(0, 500)}`,
      contactKey,
      contactName: policy.contactName,
    });
    return 'instant_alert';
  }

  const weak = await (ports.routeWeakAi ?? hintWeakAiBurst)(text);
  const action = routeAfterWeakAi({
    policyType: policy.policyType,
    allowedTopics: policy.allowedTopics,
    text,
    isGroup,
    top1Financial: weak.top1Financial,
  });

  if (action === 'auto_reply') {
    await ports.queueAutoReply({
      recipientPhone: policyPhone,
      messageText: `Noted, ${policy.contactName}.`,
      contactKey,
    });
    return action;
  }

  await ports.queueHitl({
    contactKey,
    contactName: policy.contactName,
    text,
    itemCount: parsed.items.length,
    financial: isFinancialIntentText(text) || weak.top1Financial,
    recipientPhone: policyPhone,
    hasDocumentStub: parsed.items.some((item) => item.kind === 'document'),
  });
  return action;
}
