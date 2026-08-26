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
