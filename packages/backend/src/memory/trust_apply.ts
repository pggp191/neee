import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { auditLogs, contactPolicies, contactTrustScores } from '../db/schema.js';
import { assertJsonbObject } from '../utils/jsonb.js';
import { env } from '../config/env.js';
import { sendTelegramMessage } from '../telegram/bot_api.js';
import { buildTrustPromoteKeyboard, buildTrustPromoteText } from '../telegram/card_templates.js';
import {
  decidePromoteTap,
  decideTrustFollowUp,
  type TrustEvent,
  type TrustSnapshot,
} from './trust_score.js';

export async function applyTrustPromoteCallback(input: {
  policyId: string;
  accept: boolean;
  actorUserId: string;
}): Promise<{ message: string; editText: string }> {
  const [policy] = await db
    .select()
    .from(contactPolicies)
    .where(eq(contactPolicies.id, input.policyId))
    .limit(1);
  if (!policy) {
    return { message: 'Policy not found', editText: '⚠️ *Policy missing*\n\n_W13 tap ignored._' };
  }

  if (!input.accept) {
    await db.insert(auditLogs).values({
      action: 'POLICY_PROMOTE_DECLINED',
      actor: `USER:${input.actorUserId}`,
      entityId: policy.id,
      metadata: { phoneNumber: policy.phoneNumber },
    });
    return {
      message: 'Kept HITL',
      editText: '✋ *Kept HITL_APPROVAL*\n\n_AUTO_REPLY was not applied._',
    };
  }

  const allowed = decidePromoteTap(policy.allowedTopics);
  if (!allowed.ok) {
    return {
      message: 'Financial topics stay HITL',
      editText: `⚠️ *Not promoted*\n\n_${allowed.error}_`,
    };
  }

  await db
    .update(contactPolicies)
    .set({ policyType: 'AUTO_REPLY', updatedAt: sql`NOW()` })
    .where(eq(contactPolicies.id, policy.id));
  await db
    .update(contactTrustScores)
    .set({ isAutoPromoted: true, lastSuggestedAt: sql`NOW()`, updatedAt: sql`NOW()` })
    .where(eq(contactTrustScores.phoneNumber, policy.phoneNumber));
  const metadata = { phoneNumber: policy.phoneNumber, topics: policy.allowedTopics };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.insert(auditLogs).values({
    action: 'POLICY_PROMOTED',
    actor: `USER:${input.actorUserId}`,
    entityId: policy.id,
    metadata,
  });
  return {
    message: 'Promoted to AUTO_REPLY',
    editText: '✅ *AUTO_REPLY applied*\n\n_Financial intents remain HITL._',
  };
}

export async function demoteContactPolicy(phoneNumber: string): Promise<void> {
  const [policy] = await db
    .select()
    .from(contactPolicies)
    .where(eq(contactPolicies.phoneNumber, phoneNumber))
    .limit(1);
  if (!policy || policy.policyType !== 'AUTO_REPLY') return;

  await db
    .update(contactPolicies)
    .set({ policyType: 'HITL_APPROVAL', updatedAt: sql`NOW()` })
    .where(eq(contactPolicies.id, policy.id));
  await db
    .update(contactTrustScores)
    .set({
      isAutoPromoted: false,
      currentStreak: 0,
      updatedAt: sql`NOW()`,
    })
    .where(eq(contactTrustScores.phoneNumber, phoneNumber));
  const metadata = { phoneNumber };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.insert(auditLogs).values({
    action: 'POLICY_DEMOTED',
    actor: 'TRUST_SCORE',
    entityId: policy.id,
    metadata,
  });
}

async function loadTrustSnapshot(phoneNumber: string): Promise<{
  policyId: string;
  snapshot: TrustSnapshot;
} | null> {
  const [policy] = await db
    .select()
    .from(contactPolicies)
    .where(eq(contactPolicies.phoneNumber, phoneNumber))
    .limit(1);
  if (!policy) return null;
  const [score] = await db
    .select()
    .from(contactTrustScores)
    .where(eq(contactTrustScores.phoneNumber, phoneNumber))
    .limit(1);
  return {
    policyId: policy.id,
    snapshot: {
      knownContact: true,
      policyType: policy.policyType,
      allowedTopics: policy.allowedTopics,
      totalInteractions: score?.totalInteractions ?? 0,
      unmodifiedApprovals: score?.unmodifiedApprovals ?? 0,
      humanEdits: score?.humanEdits ?? 0,
      humanRejections: score?.humanRejections ?? 0,
      currentStreak: score?.currentStreak ?? 0,
    },
  };
}

/**
 * Human HITL on this contact's drafts. Never auto-promotes AUTO_REPLY.
 * Demotion is immediate when the contact is already AUTO_REPLY.
 */
export async function recordContactTrustEvent(
  phoneNumber: string,
  event: TrustEvent,
): Promise<{ demote: boolean; suggestPromote: boolean }> {
  const loaded = await loadTrustSnapshot(phoneNumber);
  if (!loaded) return { demote: false, suggestPromote: false };

  const follow = decideTrustFollowUp(loaded.snapshot, event, env.TRUST_MIN_SAMPLES);
  await db
    .insert(contactTrustScores)
    .values({
      phoneNumber,
      totalInteractions: follow.next.totalInteractions,
      unmodifiedApprovals: follow.next.unmodifiedApprovals,
      humanEdits: follow.next.humanEdits,
      humanRejections: follow.next.humanRejections,
      currentStreak: follow.next.currentStreak,
    })
    .onConflictDoUpdate({
      target: contactTrustScores.phoneNumber,
      set: {
        totalInteractions: follow.next.totalInteractions,
        unmodifiedApprovals: follow.next.unmodifiedApprovals,
        humanEdits: follow.next.humanEdits,
        humanRejections: follow.next.humanRejections,
        currentStreak: follow.next.currentStreak,
        updatedAt: sql`NOW()`,
      },
    });

  if (follow.demote) {
    await demoteContactPolicy(phoneNumber);
  }

  if (follow.suggestPromote) {
    const [policy] = await db
      .select()
      .from(contactPolicies)
      .where(eq(contactPolicies.phoneNumber, phoneNumber))
      .limit(1);
    if (policy) {
      await sendTelegramMessage({
        text: buildTrustPromoteText({
          contactName: policy.contactName,
          topics: policy.allowedTopics,
        }),
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: buildTrustPromoteKeyboard(policy.id) },
      });
      await db
        .update(contactTrustScores)
        .set({ lastSuggestedAt: sql`NOW()`, updatedAt: sql`NOW()` })
        .where(eq(contactTrustScores.phoneNumber, phoneNumber));
    }
  }

  return { demote: follow.demote, suggestPromote: follow.suggestPromote };
}
