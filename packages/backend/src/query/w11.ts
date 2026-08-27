import { randomUUID } from 'node:crypto';
import {
  AgentTaskSchema,
  GeneratedQueryBodySchema,
  GeneratedQueryRequestSchema,
  type GeneratedQueryResult,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { BenVaultAgent } from '../agents/ben_vault.js';
import { GreyCoderAgent } from '../agents/grey_coder.js';
import { GwenOrchestrator } from '../agents/gwen_router.js';
import { env } from '../config/env.js';
import { validateGreySql } from '../sql_guard/parser.js';

function pass2Executed(result: GeneratedQueryResult): { valid: boolean; reason?: string } {
  if (!result.accepted) {
    return result.rejectionReason
      ? { valid: true }
      : { valid: false, reason: 'GREY_REJECTED_WITHOUT_REASON' };
  }
  if (!result.executedAt) {
    return { valid: false, reason: 'BEN_DID_NOT_EXECUTE' };
  }
  return { valid: true };
}

/** W11. Grey drafts; sql_guard rejects; Ben executes on gwen_readonly and always rolls back. */
export async function runW11Query(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<
  { ok: true; result: GeneratedQueryResult } | { ok: false; status: number; error: string }
> {
  if (!env.DATABASE_URL_READONLY) {
    return {
      ok: false,
      status: 503,
      error: 'DATABASE_URL_READONLY is not set; Grey cannot execute',
    };
  }
  const parsed = GeneratedQueryBodySchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid query request' };
  }
  const request = GeneratedQueryRequestSchema.parse({
    question: parsed.data.question,
    requestedBy: actor.sub,
  });
  const turnId = randomUUID();
  const greyTask = AgentTaskSchema.parse({
    taskId: randomUUID(),
    turnId,
    targetAgent: 'grey',
    action: 'draft_select',
    payload: { question: request.question },
    hopCount: 0,
    createdAt: new Date(),
  });

  const greyPass = await GwenOrchestrator.executeWithVerification({
    name: 'grey',
    input: request,
    execute: (input) => GreyCoderAgent.draftAndGuard(input),
    validate: (output) => {
      if (!output.accepted) return { valid: true };
      const guard = validateGreySql(output.sql);
      return guard.ok
        ? { valid: true }
        : { valid: false, reason: guard.reason };
    },
  });
  if (!greyPass.success || !greyPass.data) {
    return { ok: false, status: 422, error: greyPass.error ?? 'Grey failed Pass 2' };
  }
  if (!greyPass.data.accepted) {
    return { ok: true, result: greyPass.data };
  }

  const benHop = GwenOrchestrator.advanceHop(greyTask, 'ben', 'execute_select', {
    sql: greyPass.data.sql,
  });
  if (!benHop.ok) {
    await GwenOrchestrator.escalateHopLimit(turnId);
    return { ok: false, status: 422, error: 'HOP_LIMIT' };
  }

  const benPass = await GwenOrchestrator.executeWithVerification({
    name: 'ben',
    input: greyPass.data,
    execute: (draft) =>
      BenVaultAgent.executeGeneratedSelect({ question: draft.question, sql: draft.sql }),
    validate: (output) => pass2Executed(output),
  });
  if (!benPass.success || !benPass.data) {
    return { ok: false, status: 422, error: benPass.error ?? 'Ben failed Pass 2' };
  }
  return { ok: true, result: benPass.data };
}
