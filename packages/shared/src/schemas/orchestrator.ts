import { z } from 'zod';

/** All nine agents, for identity and logging. Not the same thing as "may be delegated to". */
export const AgentNameSchema = z.enum([
  'gwen',
  'stacy',
  'ben',
  'stark',
  'jarvis',
  'tom',
  'grey',
  'phin',
  'ferb',
]);

/**
 * The eight agents Gwen may delegate TO. Gwen is excluded: a router that can
 * target itself can recurse.
 */
export const SpecialistAgentSchema = AgentNameSchema.exclude(['gwen']);

/** CLAUDE.md section 6a. Changing this changes a safety property. */
export const MAX_DELEGATION_HOPS = 3;

export const AgentTaskSchema = z.object({
  taskId: z.string().uuid(),
  turnId: z.string().uuid(),
  parentJobId: z.string().uuid().optional(),
  targetAgent: SpecialistAgentSchema,
  action: z.string().min(1),
  payload: z.record(z.unknown()),
  hopCount: z.number().int().min(0).max(MAX_DELEGATION_HOPS),
  injectedExemplars: z.array(z.string()).max(5).default([]),
  createdAt: z.coerce.date(),
});

export const AgentTaskResultSchema = z.object({
  taskId: z.string().uuid(),
  sourceAgent: AgentNameSchema,
  status: z.enum(['SUCCESS', 'VALIDATION_FAILED', 'ERROR']),
  data: z.record(z.unknown()).optional(),
  error: z.string().optional(),
  feedback: z.string().optional(),
  executionTimeMs: z.number().nonnegative(),
  suggestedNext: z.never().optional(),
});

/**
 * The only legal way to advance a chain. gwen_router.ts is the sole caller.
 * Hitting the cap is an escalation, not a reason to keep going.
 */
export function nextDelegation(
  current: z.infer<typeof AgentTaskSchema>,
  targetAgent: z.infer<typeof SpecialistAgentSchema>,
  action: string,
  payload: Record<string, unknown>,
):
  | { ok: true; task: z.infer<typeof AgentTaskSchema> }
  | { ok: false; reason: 'HOP_LIMIT' } {
  // First specialist is hopCount 0. Three specialists are 0, 1, 2.
  // Advancing from 2 would be a fourth hop — escalate instead.
  const nextHop = current.hopCount + 1;
  if (nextHop >= MAX_DELEGATION_HOPS) return { ok: false, reason: 'HOP_LIMIT' };
  return {
    ok: true,
    task: {
      taskId: crypto.randomUUID(),
      turnId: current.turnId,
      parentJobId: current.parentJobId,
      targetAgent,
      action,
      payload,
      hopCount: nextHop,
      injectedExemplars: [],
      createdAt: new Date(),
    },
  };
}

export type AgentName = z.infer<typeof AgentNameSchema>;
export type SpecialistAgent = z.infer<typeof SpecialistAgentSchema>;
export type AgentTask = z.infer<typeof AgentTaskSchema>;
export type AgentTaskResult = z.infer<typeof AgentTaskResultSchema>;
