import { z } from 'zod';

/** W14 cascade output. A ROUTE, never an answer or a WhatsApp send. */
export const WeakAiLaneSchema = z.enum(['shadow', 'fast_path', 'slow_path']);

export const WeakAiDecisionSchema = z.enum(['FAST_PATH', 'ESCALATE']);

export const WeakAiKnnNeighbourSchema = z.object({
  intentCategory: z.string().min(1),
  actionHandler: z.string().nullable(),
  isFinancial: z.boolean(),
  score: z.number(),
});

export const IntentRouteSchema = z.object({
  intent: z.string().min(1),
  confidence: z.number().min(0).max(1),
  margin: z.number(),
  actionHandler: z.string().nullable(),
  decision: WeakAiDecisionSchema,
  isFinancial: z.boolean(),
  lane: WeakAiLaneSchema,
});

export type WeakAiLane = z.infer<typeof WeakAiLaneSchema>;
export type WeakAiDecision = z.infer<typeof WeakAiDecisionSchema>;
export type WeakAiKnnNeighbour = z.infer<typeof WeakAiKnnNeighbourSchema>;
export type IntentRoute = z.infer<typeof IntentRouteSchema>;
