/** Telegram cards stay on gwen-outbox-worker. WhatsApp send needs the Stacy socket process. */
export const TELEGRAM_OUTBOX_EVENT_TYPES = [
  'TELEGRAM_APPROVAL_REQUEST',
  'TELEGRAM_ALERT',
] as const;

export const WHATSAPP_OUTBOX_EVENT_TYPES = ['WHATSAPP_SEND_REPLY'] as const;

/** Claim must skip rows another worker already locked. */
export const OUTBOX_CLAIM_SKIP_LOCKED = 'FOR UPDATE SKIP LOCKED';

export type OutboxEventTypeName =
  | (typeof TELEGRAM_OUTBOX_EVENT_TYPES)[number]
  | (typeof WHATSAPP_OUTBOX_EVENT_TYPES)[number];
