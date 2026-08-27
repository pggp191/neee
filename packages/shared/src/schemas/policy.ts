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
