import { createHmac } from 'node:crypto';
import { MagicLinkJwtPayloadSchema, type MagicLinkJwtPayload, type UserRole } from '@gwen/shared';
import { env } from '../config/env.js';

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

export function signMagicLink(params: {
  sub: string;
  role: UserRole;
  targetInvoiceId: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: MagicLinkJwtPayload = MagicLinkJwtPayloadSchema.parse({
    sub: params.sub,
    role: params.role,
    targetInvoiceId: params.targetInvoiceId,
    jti: crypto.randomUUID(),
    exp: now + 15 * 60,
  });

  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify(payload));
  const signature = createHmac('sha256', env.JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function pwaOrigin(): string {
  return env.CORS_ORIGIN.split(',')[0]?.trim() || 'http://localhost:4173';
}
