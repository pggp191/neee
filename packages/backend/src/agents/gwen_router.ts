import { randomUUID } from 'node:crypto';
import {
  AgentTaskResultSchema,
  AgentTaskSchema,
  ChatRequestSchema,
  ChatResponseSchema,
  MAX_DELEGATION_HOPS,
  formatInr,
  nextDelegation,
  vaultPass2RowCount,
  type AgentTask,
  type AgentTaskResult,
  type ChatIntent,
  type ChatMessage,
  type ChatResponse,
  type MagicLinkJwtPayload,
  type SpecialistAgent,
  type VaultQuery,
  type VaultResult,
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

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PHONE_RE = /\+\d{10,15}/;

/**
 * W5 Pass 1. TypeScript picks the specialist — routing is policy, not a model vote.
 * History is context only; it cannot nominate a successor (specialists never call specialists).
 */
export function classifyChatIntent(query: string, _history: ChatMessage[] = []): ChatIntent {
  const blob = query.toLowerCase();
  const trimmed = query.trim();
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'http:' || url.protocol === 'https:') return 'tom';
  } catch {
    /* not a URL */
  }
  if (
    /\bhttps?:\/\//i.test(trimmed) ||
    /\b(search the web|web search|look up|lookup|supplier catalogue|supplier catalog|market price|fetch (the )?url)\b/i.test(
      blob,
    )
  ) {
    return 'tom';
  }
  if (
    /\b(reconcil\w*|discrepan\w*|mismatch|does not match|doesn't match|ledger (vs|versus)|audit (the )?(books|invoices)|explain the difference)\b/i.test(
      blob,
    )
  ) {
    return 'jarvis';
  }
  if (
    /\b(select\b|write (me )?(a |an )?sql|how many invoices|group by|count of|analytics|ad-?hoc query)\b/i.test(
      blob,
    )
  ) {
    return 'grey';
  }
  return 'ben';
}

export function seedDelegation(
  turnId: string,
  targetAgent: SpecialistAgent,
  action: string,
  payload: Record<string, unknown>,
): AgentTask {
  return AgentTaskSchema.parse({
    taskId: randomUUID(),
    turnId,
    targetAgent,
    action,
    payload,
    hopCount: 0,
    createdAt: new Date(),
  });
}

function guessLedgerName(query: string): string | undefined {
  const quoted = query.match(/["']([^"']+)["']/);
  if (quoted?.[1]) return quoted[1].trim();
  const labeled = query.match(
    /\b(?:for|of|vendor|ledger|party)\s+([A-Za-z][A-Za-z0-9 .&-]{1,80})/i,
  );
  return labeled?.[1]?.trim();
}

export function vaultQueryFromChat(
  query: string,
  scope?: { companyId?: string; stateCode?: string },
): VaultQuery {
  const invoiceId = query.match(UUID_RE)?.[0];
  const phoneNumber = query.match(PHONE_RE)?.[0];
  if (phoneNumber && /\b(policy|allowlist|contact)\b/i.test(query)) {
    return { kind: 'CONTACT_POLICY', phoneNumber, ...scope };
  }
  if (invoiceId && /\bstatus\b/i.test(query)) {
    return { kind: 'INVOICE_STATUS', invoiceId, ...scope };
  }
  if (/\b(approved total|sum of approved|how much approved)\b/i.test(query)) {
    return { kind: 'APPROVED_TOTALS', ...scope };
  }
  if (/\b(history|past invoices)\b/i.test(query)) {
    return { kind: 'VENDOR_HISTORY', ledgerName: guessLedgerName(query), ...scope };
  }
  return {
    kind: 'LEDGER_BALANCE',
    ledgerName: guessLedgerName(query),
    invoiceId,
    ...scope,
  };
}

export function formatVaultAnswer(result: VaultResult): string {
  if (result.rowCount === 0) return 'No matching vault rows.';
  if (result.kind === 'LEDGER_BALANCE') {
    const row = result.rows[0] as { name?: string; closingBalance?: string };
    return `${row.name ?? 'Ledger'} closing balance is ${formatInr(Number(row.closingBalance ?? 0))}.`;
  }
  if (result.kind === 'INVOICE_STATUS') {
    const row = result.rows[0] as { id?: string; status?: string; totalAmount?: string };
    return `Invoice ${row.id} is ${row.status}. Ben total ${formatInr(Number(row.totalAmount ?? 0))}.`;
  }
  if (result.kind === 'APPROVED_TOTALS') {
    const row = result.rows[0] as { count?: number; totalAmount?: number };
    return `${row.count ?? 0} approved invoices total ${formatInr(Number(row.totalAmount ?? 0))}.`;
  }
  if (result.kind === 'CONTACT_POLICY') {
    const row = result.rows[0] as { contactName?: string; policyType?: string };
    return `${row.contactName ?? 'Contact'} policy is ${row.policyType ?? 'unknown'}.`;
  }
  return `${result.rowCount} vault row(s) returned.`;
}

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
    return nextDelegation(parsed, targetAgent, action, payload);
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

/**
 * W5 conversational supervisor. One specialist at a time, Pass 2 on every hop,
 * cap MAX_DELEGATION_HOPS. Tool work is Tom / Grey→Ben / Jarvis / Ben vault —
 * never a specialist-to-specialist call.
 */
export async function runW5Chat(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<{ ok: true; result: ChatResponse } | { ok: false; status: number; error: string }> {
  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid chat request' };
  }
  const intent = classifyChatIntent(parsed.data.query, parsed.data.history);
  const turnId = randomUUID();
  const scope = {
    companyId: parsed.data.companyId,
    stateCode: parsed.data.stateCode,
  };

  if (intent === 'grey' && actor.role !== 'admin') {
    return { ok: false, status: 403, error: 'Grey queries are admin-only' };
  }
  if (intent === 'jarvis' && actor.role !== 'admin') {
    return { ok: false, status: 403, error: 'Reconciliation is admin-only' };
  }

  if (intent === 'tom') {
    seedDelegation(turnId, 'tom', 'research', { query: parsed.data.query });
    const { runW9Research } = await import('../research/w9.js');
    const outcome = await runW9Research({ query: parsed.data.query }, actor);
    if (!outcome.ok) return outcome;
    return {
      ok: true,
      result: ChatResponseSchema.parse({
        turnId,
        query: parsed.data.query,
        intent,
        specialist: 'tom',
        hopsUsed: 1,
        hopLimitReached: false,
        escalated: false,
        answer: outcome.result.wrapped,
        research: outcome.result,
      }),
    };
  }

  if (intent === 'grey') {
    const greyTask = seedDelegation(turnId, 'grey', 'draft_select', {
      question: parsed.data.query,
    });
    const benHop = GwenOrchestrator.advanceHop(greyTask, 'ben', 'execute_select', {
      question: parsed.data.query,
    });
    if (!benHop.ok) {
      await GwenOrchestrator.escalateHopLimit(turnId);
      return { ok: false, status: 422, error: 'HOP_LIMIT' };
    }
    const { runW11Query } = await import('../query/w11.js');
    const outcome = await runW11Query({ question: parsed.data.query }, actor);
    if (!outcome.ok) return outcome;
    const accepted = outcome.result.accepted;
    const answer = accepted
      ? `Grey SQL accepted. ${outcome.result.rowCount} row(s). Executed on gwen_readonly and rolled back.`
      : `Grey SQL rejected: ${outcome.result.rejectionReason ?? 'rejected'}. Not executed.`;
    return {
      ok: true,
      result: ChatResponseSchema.parse({
        turnId,
        query: parsed.data.query,
        intent,
        specialist: 'ben',
        hopsUsed: 2,
        hopLimitReached: false,
        escalated: false,
        answer,
        generatedQuery: outcome.result,
      }),
    };
  }

  if (intent === 'jarvis') {
    seedDelegation(turnId, 'jarvis', 'reconcile', {
      invoiceIds: parsed.data.invoiceIds ?? null,
    });
    const { runJarvisReconcile } = await import('../reconcile/jarvis_turn.js');
    const outcome = await runJarvisReconcile(
      { invoiceIds: parsed.data.invoiceIds },
      actor,
    );
    if (!outcome.ok) return outcome;
    const first = outcome.result.findings[0];
    const answer = first
      ? first.narrative
      : 'No invoice/ledger difference above ₹0.50. Jarvis was not asked to invent a story.';
    return {
      ok: true,
      result: ChatResponseSchema.parse({
        turnId,
        query: parsed.data.query,
        intent,
        specialist: 'jarvis',
        hopsUsed: 1,
        hopLimitReached: false,
        escalated: false,
        answer,
        reconcile: outcome.result,
      }),
    };
  }

  const vaultInput = vaultQueryFromChat(parsed.data.query, scope);
  if (actor.role === 'clerk' && vaultInput.kind !== 'INVOICE_STATUS') {
    return {
      ok: false,
      status: 403,
      error: 'Clerks may only query INVOICE_STATUS for their own documents',
    };
  }
  seedDelegation(turnId, 'ben', 'vault_query', { kind: vaultInput.kind });
  const { runW7Vault } = await import('../vault/w7.js');
  const outcome = await runW7Vault(vaultInput, actor);
  if (!outcome.ok) return outcome;
  const benPass = await GwenOrchestrator.executeWithVerification({
    name: 'ben',
    input: outcome.result,
    execute: async (result) => result,
    validate: (output) =>
      vaultPass2RowCount(output)
        ? { valid: true }
        : { valid: false, reason: 'VAULT_ROWCOUNT_MISMATCH' },
  });
  if (!benPass.success || !benPass.data) {
    return { ok: false, status: 422, error: benPass.error ?? 'Ben failed Pass 2' };
  }
  return {
    ok: true,
    result: ChatResponseSchema.parse({
      turnId,
      query: parsed.data.query,
      intent,
      specialist: 'ben',
      hopsUsed: 1,
      hopLimitReached: false,
      escalated: false,
      answer: formatVaultAnswer(benPass.data),
      vault: benPass.data,
    }),
  };
}
