import { z } from 'zod';

export const PolicyTypeSchema = z.enum([
  'AUTO_REPLY',
  'HITL_APPROVAL',
  'INSTANT_ALERT',
  'IGNORED',
]);

export const ContactPolicySchema = z.object({
  id: z.string().uuid().optional(),
  phoneNumber: z.string().regex(/^\+?[1-9]\d{1,14}$/, 'Must be a valid international phone format'),
  contactName: z.string().min(1),
  policyType: PolicyTypeSchema,
  notes: z.string().optional(),
  allowedTopics: z.array(z.string()).default([]),
  createdAt: z.coerce.date().optional(),
  updatedAt: z.coerce.date().optional(),
});

export type PolicyType = z.infer<typeof PolicyTypeSchema>;
export type ContactPolicy = z.infer<typeof ContactPolicySchema>;

/**
 * One Stacy burst after STACY_BURST_WINDOW_MS closes (default 10s).
 * Documents are stubs — W1 owns OCR and totals. Voice is transcript text, or a timeout flag.
 */
export const BurstTextItemSchema = z.object({
  kind: z.literal('text'),
  body: z.string().min(1),
  receivedAt: z.coerce.date(),
});

export const BurstDocumentStubSchema = z.object({
  kind: z.literal('document'),
  intakeJobId: z.string().uuid(),
  mimeType: z.string().min(1),
  originalPath: z.string().min(1),
  receivedAt: z.coerce.date(),
});

export const BurstVoiceItemSchema = z.object({
  kind: z.literal('voice'),
  transcript: z.string(),
  sourcePath: z.string().min(1),
  timedOut: z.boolean().default(false),
  receivedAt: z.coerce.date(),
});

export const InboundBurstItemSchema = z.discriminatedUnion('kind', [
  BurstTextItemSchema,
  BurstDocumentStubSchema,
  BurstVoiceItemSchema,
]);

export const InboundBurstSchema = z.object({
  contactKey: z.string().min(1),
  items: z.array(InboundBurstItemSchema).min(1),
});

export type BurstTextItem = z.infer<typeof BurstTextItemSchema>;
export type BurstDocumentStub = z.infer<typeof BurstDocumentStubSchema>;
export type BurstVoiceItem = z.infer<typeof BurstVoiceItemSchema>;
export type InboundBurstItem = z.infer<typeof InboundBurstItemSchema>;
export type InboundBurst = z.infer<typeof InboundBurstSchema>;

/**
 * Magic-byte lane for one WhatsApp media buffer. Baileys Content-Type / filename
 * are attacker-supplied. W1 still owns totals; this only picks text vs voice vs stub.
 */
export const WaMediaLaneSchema = z.enum(['image', 'pdf', 'spreadsheet', 'audio', 'rejected']);
export type WaMediaLane = z.infer<typeof WaMediaLaneSchema>;

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const SPREADSHEET_MIME = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
]);

export function classifyWaMediaMime(mime: string): WaMediaLane {
  if (IMAGE_MIME.has(mime)) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (SPREADSHEET_MIME.has(mime)) return 'spreadsheet';
  if (mime.startsWith('audio/')) return 'audio';
  return 'rejected';
}

/** Ledger balances / payment status — HITL at any confidence. Not every number is this. */
const FINANCIAL_INTENT_RE =
  /\b(balance|statement|outstanding|amount due|credit limit|payment status|settlement|how much|kitna|baki|udhaar|due date)\b/i;

export function isFinancialIntentText(text: string): boolean {
  return FINANCIAL_INTENT_RE.test(text);
}

/** HTTP upsert body. Actor is the JWT sub. Never a client-supplied admin id. */
export const ContactPolicyUpsertSchema = z.object({
  phoneNumber: z.string().regex(/^\+[1-9]\d{1,14}$/, 'Must be E.164 (e.g. +9198…)'),
  contactName: z.string().trim().min(1).max(200),
  policyType: PolicyTypeSchema,
  notes: z.string().max(2000).optional(),
  allowedTopics: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
});

export const ContactPolicyListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export const ContactPolicyRecordSchema = z.object({
  id: z.string().uuid(),
  phoneNumber: z.string().min(1),
  contactName: z.string().min(1),
  policyType: PolicyTypeSchema,
  notes: z.string().nullable(),
  allowedTopics: z.array(z.string()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});

export const ContactPolicyListResponseSchema = z.object({
  items: z.array(ContactPolicyRecordSchema),
  limit: z.number().int().min(1).max(100),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

export const ContactPolicyDeleteParamsSchema = z.object({
  id: z.string().uuid(),
});

export const ContactPolicyDeleteResultSchema = z.object({
  ok: z.literal(true),
  deletedId: z.string().uuid(),
});

export const ContactPolicyWriteResultSchema = z.object({
  policy: ContactPolicyRecordSchema,
  created: z.boolean(),
});

export type ContactPolicyUpsert = z.infer<typeof ContactPolicyUpsertSchema>;
export type ContactPolicyListQuery = z.infer<typeof ContactPolicyListQuerySchema>;
export type ContactPolicyRecord = z.infer<typeof ContactPolicyRecordSchema>;
export type ContactPolicyListResponse = z.infer<typeof ContactPolicyListResponseSchema>;
export type ContactPolicyWriteResult = z.infer<typeof ContactPolicyWriteResultSchema>;
export type ContactPolicyDeleteResult = z.infer<typeof ContactPolicyDeleteResultSchema>;

export type ContactPolicyWriteDecision =
  | { ok: true; topics: string[] }
  | { ok: false; error: string };

/**
 * Admin writes the allowlist. Trust-score promotion is a different path (Telegram tap).
 * Financial topics never become AUTO_REPLY-eligible, including when the admin types them.
 */
export function decideContactPolicyWrite(input: {
  policyType: PolicyType;
  allowedTopics: string[];
}): ContactPolicyWriteDecision {
  const topics = [
    ...new Set(input.allowedTopics.map((topic) => topic.trim().toLowerCase()).filter(Boolean)),
  ];
  for (const topic of topics) {
    if (isFinancialIntentText(topic)) {
      return {
        ok: false,
        error:
          'Financial topics are never AUTO_REPLY-eligible. Leave balances off allowed_topics; Stacy HITLs them at any policy.',
      };
    }
  }
  if (input.policyType === 'AUTO_REPLY' && topics.length === 0) {
    return {
      ok: false,
      error: 'AUTO_REPLY requires at least one non-financial allowed topic',
    };
  }
  return { ok: true, topics };
}
