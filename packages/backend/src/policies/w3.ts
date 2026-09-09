import { desc, eq, sql } from 'drizzle-orm';
import {
  ContactPolicyDeleteParamsSchema,
  ContactPolicyListQuerySchema,
  ContactPolicyListResponseSchema,
  ContactPolicyRecordSchema,
  ContactPolicyUpsertSchema,
  ContactPolicyWriteResultSchema,
  decideContactPolicyWrite,
  type ContactPolicyListResponse,
  type ContactPolicyWriteResult,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { auditLogs, contactPolicies } from '../db/schema.js';
import { assertJsonbObject } from '../utils/jsonb.js';

function toRecord(row: {
  id: string;
  phoneNumber: string;
  contactName: string;
  policyType: 'AUTO_REPLY' | 'HITL_APPROVAL' | 'INSTANT_ALERT' | 'IGNORED';
  notes: string | null;
  allowedTopics: string[];
  createdAt: Date;
  updatedAt: Date;
}) {
  return ContactPolicyRecordSchema.parse({
    id: row.id,
    phoneNumber: row.phoneNumber,
    contactName: row.contactName,
    policyType: row.policyType,
    notes: row.notes,
    allowedTopics: row.allowedTopics ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

export async function listContactPolicies(
  query: unknown,
): Promise<
  { ok: true; result: ContactPolicyListResponse } | { ok: false; status: number; error: string }
> {
  const parsed = ContactPolicyListQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid policy list query' };
  }
  const { limit, offset } = parsed.data;
  const rows = await db
    .select()
    .from(contactPolicies)
    .orderBy(desc(contactPolicies.createdAt), contactPolicies.phoneNumber)
    .limit(limit + 1)
    .offset(offset);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    ok: true,
    result: ContactPolicyListResponseSchema.parse({
      items: page.map(toRecord),
      limit,
      offset,
      hasMore,
    }),
  };
}

export async function upsertContactPolicy(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<
  { ok: true; result: ContactPolicyWriteResult } | { ok: false; status: number; error: string }
> {
  const parsed = ContactPolicyUpsertSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid contact policy' };
  }
  const decision = decideContactPolicyWrite({
    policyType: parsed.data.policyType,
    allowedTopics: parsed.data.allowedTopics,
  });
  if (!decision.ok) {
    return { ok: false, status: 400, error: decision.error };
  }

  const existing = await db
    .select({ id: contactPolicies.id })
    .from(contactPolicies)
    .where(eq(contactPolicies.phoneNumber, parsed.data.phoneNumber))
    .limit(1);
  const created = existing.length === 0;

  const [row] = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(contactPolicies)
      .values({
        phoneNumber: parsed.data.phoneNumber,
        contactName: parsed.data.contactName,
        policyType: parsed.data.policyType,
        notes: parsed.data.notes,
        allowedTopics: decision.topics,
        updatedAt: sql`NOW()`,
      })
      .onConflictDoUpdate({
        target: contactPolicies.phoneNumber,
        set: {
          contactName: parsed.data.contactName,
          policyType: parsed.data.policyType,
          notes: parsed.data.notes ?? null,
          allowedTopics: decision.topics,
          updatedAt: sql`NOW()`,
        },
      })
      .returning();
    const metadata = {
      phoneNumber: parsed.data.phoneNumber,
      policyType: parsed.data.policyType,
      created,
    };
    assertJsonbObject(metadata, 'auditLogs.metadata');
    await tx.insert(auditLogs).values({
      action: created ? 'POLICY_CREATED' : 'POLICY_UPDATED',
      actor: `USER:${actor.sub}`,
      entityId: saved.id,
      metadata,
    });
    return [saved];
  });

  return {
    ok: true,
    result: ContactPolicyWriteResultSchema.parse({
      policy: toRecord(row),
      created,
    }),
  };
}

export async function deleteContactPolicy(
  params: unknown,
  actor: MagicLinkJwtPayload,
): Promise<{ ok: true; deletedId: string } | { ok: false; status: number; error: string }> {
  const parsed = ContactPolicyDeleteParamsSchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid policy id' };
  }
  const deleted = await db.transaction(async (tx) => {
    const rows = await tx
      .delete(contactPolicies)
      .where(eq(contactPolicies.id, parsed.data.id))
      .returning({ id: contactPolicies.id, phoneNumber: contactPolicies.phoneNumber });
    if (rows.length === 0) return null;
    const metadata = { phoneNumber: rows[0].phoneNumber };
    assertJsonbObject(metadata, 'auditLogs.metadata');
    await tx.insert(auditLogs).values({
      action: 'POLICY_DELETED',
      actor: `USER:${actor.sub}`,
      entityId: rows[0].id,
      metadata,
    });
    return rows[0];
  });
  if (!deleted) {
    return { ok: false, status: 404, error: 'Not found' };
  }
  return { ok: true, deletedId: deleted.id };
}
