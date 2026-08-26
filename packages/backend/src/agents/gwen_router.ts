import {
  AgentTaskResultSchema,
  AgentTaskSchema,
  MAX_DELEGATION_HOPS,
  nextDelegation,
  type AgentTask,
  type AgentTaskResult,
  type SpecialistAgent,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { sendDirectTelegramAlert } from '../telegram/bot_api.js';

export type SubAgentTask<TInput, TOutput> = {
  name: SpecialistAgent;
  input: TInput;
  execute: (input: TInput, feedback?: string) => Promise<TOutput>;
  validate: (output: TOutput) => { valid: boolean; reason?: string };
};

export class GwenOrchestrator {
  public static async executeWithVerification<TInput, TOutput>(
    task: SubAgentTask<TInput, TOutput>,
  ): Promise<{ success: boolean; data?: TOutput; error?: string }> {
    let result = await task.execute(task.input);
    let validation = task.validate(result);

    if (validation.valid) {
      return { success: true, data: result };
    }

    try {
      result = await task.execute(
        task.input,
        `Previous output rejected. Reason: ${validation.reason}. Please correct and re-evaluate.`,
      );
      validation = task.validate(result);
      if (validation.valid) {
        return { success: true, data: result };
      }
    } catch (err) {
      validation = {
        valid: false,
        reason: err instanceof Error ? err.message : 'Execution error during retry',
      };
    }

    await db.insert(auditLogs).values({
      action: 'AGENT_ESCALATION_FAILED_VALIDATION',
      actor: 'GWEN_SUPERVISOR',
      metadata: {
        agent: task.name,
        failureReason: validation.reason,
      },
    });

    await sendDirectTelegramAlert(
      `🚨 *Gwen escalation*\nAgent: \`${task.name}\`\nReason: ${validation.reason ?? 'validation failed after 1 retry'}`,
    );

    return {
      success: false,
      error: `Validation failed after 1 retry: ${validation.reason}. Escalated for manual review.`,
    };
  }

  public static advanceHop(
    current: AgentTask,
    targetAgent: SpecialistAgent,
    action: string,
    payload: Record<string, unknown>,
  ): { ok: true; task: AgentTask } | { ok: false; reason: 'HOP_LIMIT' } {
    const parsed = AgentTaskSchema.parse(current);
    const next = nextDelegation(parsed, targetAgent, action, payload);
    return next;
  }

  public static async escalateHopLimit(turnId: string): Promise<AgentTaskResult> {
    await db.insert(auditLogs).values({
      action: 'HOP_LIMIT',
      actor: 'GWEN_SUPERVISOR',
      entityId: turnId,
      metadata: { maxHops: MAX_DELEGATION_HOPS },
    });
    await sendDirectTelegramAlert(
      `🚨 *Gwen hop limit*\nTurn: \`${turnId}\`\nMax hops: ${MAX_DELEGATION_HOPS}`,
    );
    return AgentTaskResultSchema.parse({
      taskId: crypto.randomUUID(),
      sourceAgent: 'gwen',
      status: 'ERROR',
      error: 'HOP_LIMIT',
      executionTimeMs: 0,
    });
  }
}
