import type { FastifyRequest, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import type { MagicLinkJwtPayload, UserRole } from '@gwen/shared';
import { db } from '../db/client.js';
import { users, invoices } from '../db/schema.js';
import { env } from '../config/env.js';

/**
 * Route guard for role-based access.
 *
 * Takes an explicit allowlist rather than a single role, so `requireRole('clerk')`
 * cannot silently become "any authenticated caller". Every route states exactly
 * which roles may reach it.
 *
 *   fastify.post('/api/invoices/export-tally', { preHandler: requireRole('admin') }, handler)
 *   fastify.get('/api/invoices',              { preHandler: requireRole('admin', 'clerk') }, handler)
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.status(401).send({ error: 'Invalid or missing authentication token' });
    }

    const claims = request.user as MagicLinkJwtPayload;

    if (!allowedRoles.includes(claims.role)) {
      return reply.status(403).send({ error: 'Access denied: insufficient role' });
    }

    // A 15-minute token outlives a deactivation, so re-check the row rather than
    // trusting the claim. This is one indexed primary-key lookup.
    const [user] = await db
      .select({ role: users.role, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, claims.sub))
      .limit(1);

    if (!user || !user.isActive) {
      return reply.status(403).send({ error: 'Access denied: user inactive or unknown' });
    }

    // Role may have been downgraded after the token was issued.
    if (!allowedRoles.includes(user.role)) {
      return reply.status(403).send({ error: 'Access denied: insufficient role' });
    }
  };
}

/**
 * Enforces magic-link scoping.
 *
 * A Telegram "Edit in PWA" token carries `targetInvoiceId`. Without this check the
 * token is a general-purpose credential: a clerk's 15-minute link for one document
 * would work against every other invoice in the system.
 *
 * Also enforces clerk ownership — a clerk may only touch their own pending scans.
 */
export function requireInvoiceScope() {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const claims = request.user as MagicLinkJwtPayload;
    const { id } = request.params as { id?: string };

    if (!id) {
      return reply.status(400).send({ error: 'Missing invoice id' });
    }

    if (claims.targetInvoiceId && claims.targetInvoiceId !== id) {
      return reply.status(403).send({ error: 'Token is scoped to a different invoice' });
    }

    if (claims.role === 'admin') return;

    const [invoice] = await db
      .select({ createdByUserId: invoices.createdByUserId, status: invoices.status })
      .from(invoices)
      .where(eq(invoices.id, id))
      .limit(1);

    if (!invoice) {
      return reply.status(404).send({ error: 'Invoice not found' });
    }

    if (invoice.createdByUserId !== claims.sub) {
      return reply.status(403).send({ error: 'Access denied: not your document' });
    }

    if (invoice.status !== 'pending') {
      return reply.status(403).send({ error: 'Access denied: clerks may only edit pending scans' });
    }
  };
}

/**
 * Verifies a Telegram callback actually came from Telegram AND from a known admin.
 *
 * The secret token proves the request came from Telegram's servers; the user lookup
 * proves the human who tapped the button is allowed to approve. Both are required —
 * the secret alone would let any admin-group member with the webhook URL approve,
 * and the user check alone would let anyone forge a callback body.
 */
export async function verifyTelegramActor(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<{ userId: string; role: UserRole } | null> {
  // env.ts, not process.env: CLAUDE.md section 2 routes every secret through the Zod-validated
  // config. Reading process.env here means an unset TELEGRAM_WEBHOOK_SECRET compares
  // `undefined !== undefined` as false on a request that also omits the header, and the
  // webhook silently becomes unauthenticated.
  const secret = request.headers['x-telegram-bot-api-secret-token'];
  if (typeof secret !== 'string' || secret !== env.TELEGRAM_WEBHOOK_SECRET) {
    reply.status(401).send({ error: 'Invalid webhook secret' });
    return null;
  }

  const body = request.body as { callback_query?: { from?: { id?: number } } };
  const telegramUserId = body.callback_query?.from?.id?.toString();

  if (!telegramUserId) {
    reply.status(400).send({ error: 'Missing Telegram sender' });
    return null;
  }

  const [user] = await db
    .select({ id: users.id, role: users.role, isActive: users.isActive })
    .from(users)
    .where(eq(users.telegramUserId, telegramUserId))
    .limit(1);

  if (!user || !user.isActive) {
    reply.status(403).send({ error: 'Unknown or inactive Telegram user' });
    return null;
  }

  return { userId: user.id, role: user.role };
}
