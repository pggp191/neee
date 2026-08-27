import { createHmac } from 'node:crypto';
import { MagicLinkJwtPayloadSchema, type MagicLinkJwtPayload, type UserRole } from '@gwen/shared';
import { env } from '../config/env.js';

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function jwtTtlSeconds(raw: string): number {
  const match = raw.trim().match(/^(\d+)\s*([smhd])$/i);
  if (!match) return 15 * 60;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === 's') return amount;
  if (unit === 'm') return amount * 60;
  if (unit === 'h') return amount * 3600;
  return amount * 86400;
}

function encodeJwt(payload: MagicLinkJwtPayload): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify(payload));
  const signature = createHmac('sha256', env.JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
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
  return encodeJwt(payload);
}

/** Password-login session. No targetInvoiceId — that claim is magic-link only (W4). */
export function signSessionJwt(params: { sub: string; role: UserRole }): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: MagicLinkJwtPayload = MagicLinkJwtPayloadSchema.parse({
    sub: params.sub,
    role: params.role,
    jti: crypto.randomUUID(),
    exp: now + jwtTtlSeconds(env.JWT_EXPIRY),
  });
  return encodeJwt(payload);
}

export function pwaOrigin(): string {
  return env.PWA_ORIGIN.replace(/\/$/, '');
}
