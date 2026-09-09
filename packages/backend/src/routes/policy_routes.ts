import type { FastifyPluginAsync } from 'fastify';
import {
  ContactPolicyDeleteParamsSchema,
  ContactPolicyDeleteResultSchema,
  ContactPolicyListQuerySchema,
  ContactPolicyListResponseSchema,
  ContactPolicyUpsertSchema,
  ContactPolicyWriteResultSchema,
  StacyStatusSchema,
  decideContactPolicyWrite,
  isFinancialIntentText,
  type ContactPolicyUpsert,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { requireRole } from '../middleware/rbac.js';
import { deleteContactPolicy, listContactPolicies, upsertContactPolicy } from '../policies/w3.js';
import { StacySessionManager } from '../stacy_live/session_manager.js';

/**
 * Kitna-balance / payment inquiries are never AUTO_REPLY, even if the admin types them
 * as an allowed topic. `decideContactPolicyWrite` is the shared gate; this regex also
 * catches a bare `payment` that is not `payment status`.
 */
const AUTO_REPLY_FINANCIAL_RE =
  /\b(kitna|balance|payment|baki|udhaar|outstanding|amount due|credit limit|settlement)\b/i;

export function refuseAutoReplyFinancialInquiry(input: {
  policyType: ContactPolicyUpsert['policyType'];
  allowedTopics: string[];
  notes?: string;
}): string | null {
  const decision = decideContactPolicyWrite({
    policyType: input.policyType,
    allowedTopics: input.allowedTopics,
  });
  if (!decision.ok) return decision.error;
  if (input.policyType !== 'AUTO_REPLY') return null;
  const haystack = [input.notes ?? '', ...input.allowedTopics].join(' ');
  if (AUTO_REPLY_FINANCIAL_RE.test(haystack) || isFinancialIntentText(haystack)) {
    return 'AUTO_REPLY cannot cover financial inquiries (kitna balance, payment). Use HITL_APPROVAL.';
  }
  return null;
}

export const policyRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/policies', { preHandler: requireRole('admin') }, async (request, reply) => {
    const query = ContactPolicyListQuerySchema.safeParse(request.query ?? {});
    if (!query.success) {
      return reply.status(400).send({ error: 'Invalid policy list query' });
    }
    const outcome = await listContactPolicies(query.data);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return ContactPolicyListResponseSchema.parse(outcome.result);
  });

  fastify.post('/api/policies', { preHandler: requireRole('admin') }, async (request, reply) => {
    const parsed = ContactPolicyUpsertSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid contact policy' });
    }
    const blocked = refuseAutoReplyFinancialInquiry(parsed.data);
    if (blocked) {
      return reply.status(400).send({ error: blocked });
    }
    const claims = request.user as MagicLinkJwtPayload;
    const outcome = await upsertContactPolicy(parsed.data, claims);
    if (!outcome.ok) {
      return reply.status(outcome.status).send({ error: outcome.error });
    }
    return reply
      .status(outcome.result.created ? 201 : 200)
      .send(ContactPolicyWriteResultSchema.parse(outcome.result));
  });

  fastify.get(
    '/api/policies/stacy-status',
    { preHandler: requireRole('admin') },
    async () => {
      return StacyStatusSchema.parse(await StacySessionManager.getStatus());
    },
  );

  fastify.post(
    '/api/policies/:id/delete',
    { preHandler: requireRole('admin') },
    async (request, reply) => {
      const params = ContactPolicyDeleteParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.status(400).send({ error: 'Invalid policy id' });
      }
      const claims = request.user as MagicLinkJwtPayload;
      const outcome = await deleteContactPolicy(params.data, claims);
      if (!outcome.ok) {
        return reply.status(outcome.status).send({ error: outcome.error });
      }
      return ContactPolicyDeleteResultSchema.parse({
        ok: true as const,
        deletedId: outcome.deletedId,
      });
    },
  );
};
