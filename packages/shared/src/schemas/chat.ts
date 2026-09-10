import { z } from 'zod';
import { ReconciliationReportSchema } from './audit.js';
import { GstStateCodeSchema } from './document.js';
import { MAX_DELEGATION_HOPS, SpecialistAgentSchema } from './orchestrator.js';
import { LibraryAskResultSchema } from './library.js';
import { GeneratedQueryResultSchema, VaultResultSchema } from './vault.js';
import { WebResearchResultSchema } from './web.js';

export const ChatMessageRoleSchema = z.enum(['user', 'assistant']);

export const ChatMessageSchema = z.object({
  role: ChatMessageRoleSchema,
  content: z.string().min(1).max(8000),
});

/**
 * W5 POST /api/chat body. `requestedBy` is the JWT sub, never a client-supplied actor.
 * companyId / stateCode scope Ben's ledger lookup (Tally company + GST state), not tenancy.
 */
export const ChatRequestSchema = z.object({
  query: z.string().trim().min(1).max(4000),
  history: z.array(ChatMessageSchema).max(20).default([]),
  invoiceIds: z.array(z.string().uuid()).max(50).optional(),
  companyId: z.string().trim().min(1).max(120).optional(),
  stateCode: GstStateCodeSchema.optional(),
  libraryDocumentId: z.string().uuid().optional(),
});

export const ChatIntentSchema = z.enum(['tom', 'grey', 'jarvis', 'ben', 'ferb', 'phin', 'compound']);

export const ChatProgressEventSchema = z.object({
  hopIndex: z.number().int().min(0).max(MAX_DELEGATION_HOPS),
  agent: SpecialistAgentSchema,
  action: z.string().min(1),
  status: z.enum(['started', 'pass2_ok', 'pass2_failed', 'hop_limit']),
  at: z.coerce.date(),
  detail: z.string().max(500).optional(),
});

export const ChatResponseSchema = z.object({
  turnId: z.string().uuid(),
  query: z.string().min(1),
  intent: ChatIntentSchema,
  specialist: SpecialistAgentSchema,
  hopsUsed: z.number().int().min(1).max(MAX_DELEGATION_HOPS),
  hopLimitReached: z.boolean(),
  escalated: z.boolean(),
  answer: z.string().min(1),
  progress: z.array(ChatProgressEventSchema).max(12).default([]),
  research: WebResearchResultSchema.optional(),
  generatedQuery: GeneratedQueryResultSchema.optional(),
  reconcile: ReconciliationReportSchema.optional(),
  vault: VaultResultSchema.optional(),
  library: LibraryAskResultSchema.optional(),
});

export type ChatMessageRole = z.infer<typeof ChatMessageRoleSchema>;
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type ChatRequest = z.infer<typeof ChatRequestSchema>;
export type ChatIntent = z.infer<typeof ChatIntentSchema>;
export type ChatProgressEvent = z.infer<typeof ChatProgressEventSchema>;
export type ChatResponse = z.infer<typeof ChatResponseSchema>;
