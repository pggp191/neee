import { z } from 'zod';

// Outbox strictly handles asynchronous notifications. TALLY_SYNC_VOUCHER and
// TALLY_PULL_MASTERS were removed deliberately: the outbox retries, and a
// retried Tally post duplicates a voucher.
export const OutboxEventTypeSchema = z.enum([
  'TELEGRAM_APPROVAL_REQUEST',
  'TELEGRAM_ALERT',
  'WHATSAPP_SEND_REPLY',
]);

export const OutboxStatusSchema = z.enum(['queued', 'processing', 'completed', 'failed']);

export const TelegramApprovalPayloadSchema = z.object({
  invoiceId: z.string().uuid(),
  vendorName: z.string(),
  totalAmount: z.number(),
  currency: z.string().default('INR'),
  overallConfidence: z.number(),
  hasLowConfidenceFields: z.boolean(),
  lowConfidenceFieldsList: z.array(z.string()),
  photoUrl: z.string().optional(),
});

/** Pending WhatsApp draft on a Telegram HITL card. Send still cannot carry financial wording. */
export const WhatsAppHitlCardSchema = z.object({
  actionId: z.string().uuid(),
  recipientPhone: z.string().min(1),
  contactName: z.string().min(1),
  inboundText: z.string(),
  draftReply: z.string().min(1),
  financial: z.boolean(),
});

export const TelegramAlertPayloadSchema = z.object({
  message: z.string().min(1),
  entityId: z.string().optional(),
  whatsAppHitl: WhatsAppHitlCardSchema.optional(),
});

export const WhatsAppReplyPayloadSchema = z.object({
  recipientPhone: z.string(),
  messageText: z.string(),
  conversationId: z.string().optional(),
  mediaUrl: z.string().optional(),
});

export const OutboxEventPayloadSchema = z.union([
  TelegramApprovalPayloadSchema,
  TelegramAlertPayloadSchema,
  WhatsAppReplyPayloadSchema,
]);

export const OutboxRecordSchema = z.object({
  id: z.string().uuid(),
  eventType: OutboxEventTypeSchema,
  payload: OutboxEventPayloadSchema,
  status: OutboxStatusSchema,
  retryCount: z.number().int().nonnegative(),
  maxRetries: z.number().int().positive().default(5),
  lastError: z.string().nullable().optional(),
  // Written AND compared from Postgres now() — never Node's clock.
  nextRetryAt: z.coerce.date(),
  lockedAt: z.coerce.date().nullable().optional(),
  failedAt: z.coerce.date().nullable().optional(),
  alertedAt: z.coerce.date().nullable().optional(),
  createdAt: z.coerce.date(),
  processedAt: z.coerce.date().nullable().optional(),
});

export type OutboxEventType = z.infer<typeof OutboxEventTypeSchema>;
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;
export type TelegramApprovalPayload = z.infer<typeof TelegramApprovalPayloadSchema>;
export type WhatsAppHitlCard = z.infer<typeof WhatsAppHitlCardSchema>;
export type TelegramAlertPayload = z.infer<typeof TelegramAlertPayloadSchema>;
export type WhatsAppReplyPayload = z.infer<typeof WhatsAppReplyPayloadSchema>;
export type OutboxEventPayload = z.infer<typeof OutboxEventPayloadSchema>;
export type OutboxRecord = z.infer<typeof OutboxRecordSchema>;
