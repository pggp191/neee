import type { FastifyRequest, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import type { MagicLinkJwtPayload, UserRole } from '@gwen/shared';
import { db } from '../db/client.js';
import { users, invoices } from '../db/schema.js';
import { env } from '../config/env.js';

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

    const [user] = await db
      .select({ role: users.role, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, claims.sub))
      .limit(1);

    if (!user || !user.isActive) {
      return reply.status(403).send({ error: 'Access denied: user inactive or unknown' });
    }

    if (!allowedRoles.includes(user.role)) {
      return reply.status(403).send({ error: 'Access denied: insufficient role' });
    }
  };
}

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

export async function verifyTelegramActor(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<{ userId: string; role: UserRole } | null> {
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
