import { z } from 'zod';

export const TelegramCallbackActionSchema = z.enum([
  'APPROVE',
  'REJECT',
  'EDIT_PWA',
  'WA_SEND',
  'WA_DISCARD',
]);

export const TelegramCallbackDataSchema = z.object({
  action: TelegramCallbackActionSchema,
  id: z.string().uuid(),
  ts: z.number().int(),
});

export const UserRoleSchema = z.enum(['admin', 'clerk']);

/**
 * Magic-link JWT. role is UserRoleSchema, not z.literal('admin'): clerks receive
 * Edit-in-PWA links for their own pending invoices (CLAUDE.md W4 / §11).
 * jti is mandatory from day one so a revocation store can be added later without a flag day.
 */
export const MagicLinkJwtPayloadSchema = z.object({
  sub: z.string().uuid(),
  role: UserRoleSchema,
  targetInvoiceId: z.string().uuid().optional(),
  jti: z.string().uuid(),
  exp: z.number().int(),
});

export type UserRole = z.infer<typeof UserRoleSchema>;
export type TelegramCallbackAction = z.infer<typeof TelegramCallbackActionSchema>;
export type TelegramCallbackData = z.infer<typeof TelegramCallbackDataSchema>;
export type MagicLinkJwtPayload = z.infer<typeof MagicLinkJwtPayloadSchema>;
