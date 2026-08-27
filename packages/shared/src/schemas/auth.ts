import { z } from 'zod';
import { UserRoleSchema } from './telegram.js';

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const LoginResponseSchema = z.object({
  token: z.string().min(1),
  role: UserRoleSchema,
  userId: z.string().uuid(),
});

export const LinkTelegramRequestSchema = z.object({
  telegramUserId: z.string().regex(/^\d+$/, 'Telegram user id must be numeric'),
});

export const LinkTelegramResponseSchema = z.object({
  status: z.literal('linked'),
  telegramUserId: z.string(),
});

/** Session identity for the PWA header. Never includes password_hash. */
export const SessionMeSchema = z.object({
  userId: z.string().uuid(),
  email: z.string().email(),
  role: UserRoleSchema,
  telegramUserId: z.preprocess(
    (value) => (value === '' || value === undefined ? null : value),
    z.string().regex(/^\d+$/, 'Telegram user id must be numeric').nullable(),
  ),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type LoginResponse = z.infer<typeof LoginResponseSchema>;
export type LinkTelegramRequest = z.infer<typeof LinkTelegramRequestSchema>;
export type LinkTelegramResponse = z.infer<typeof LinkTelegramResponseSchema>;
export type SessionMe = z.infer<typeof SessionMeSchema>;
