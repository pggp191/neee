import { randomUUID } from 'node:crypto';
import {
  AgentTaskResultSchema,
  AgentTaskSchema,
  ChatRequestSchema,
  ChatResponseSchema,
  LibraryAskResultSchema,
  MAX_DELEGATION_HOPS,
  formatInr,
  hasUntrustedBookWrap,
  missingInvariantTokens,
  inventedInvariantTokens,
  nextDelegation,
  vaultPass2RowCount,
  type AgentTask,
  type AgentTaskResult,
  type ChatIntent,
  type ChatMessage,
  type ChatProgressEvent,
  type ChatResponse,
  type LanguageMode,
  type LibraryAskResult,
  type MagicLinkJwtPayload,
  type SpecialistAgent,
  type VaultQuery,
  type VaultResult,
} from '@gwen/shared';
import { FerbLanguageAgent } from './ferb_lang.js';
import { PhinWriterAgent } from './phin_writer.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { queryWantsLibrary, queryWantsLiveQuote } from '../library/intent.js';
import { beginAgentTrace, recordHop, setActiveTraceStatus } from '../observability/tracer.js';
import { sendDirectTelegramAlert } from '../telegram/bot_api.js';
import { stripThinkBlocks } from '../utils/ollama.js';

export type SubAgentTask<TInput, TOutput> = {
  name: SpecialistAgent;
  action?: string;
  input: TInput;
  execute: (input: TInput, feedback?: string) => Promise<TOutput>;
  validate: (output: TOutput) => { valid: boolean; reason?: string };
};

export type PlannedHop = { agent: SpecialistAgent; action: string };

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PHONE_RE = /\+\d{10,15}/;

function stripHopOutput<T>(value: T): T {
  if (typeof value === 'string') return stripThinkBlocks(value) as T;
  if (value && typeof value === 'object' && 'wrapped' in (value as object)) {
    const record = value as unknown as { wrapped: string };
    return { ...record, wrapped: stripThinkBlocks(record.wrapped) } as T;
  }
  return value;
}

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

export function queryWantsFerb(query: string): boolean {
  return /\b(hinglish|hindi|devanagari|ferb|translate|summar(?:y|ise|ize) in)\b/i.test(query);
}

export function hopCost(agent: SpecialistAgent): number {
  return agent === 'grey' ? 2 : 1;
}

/**
 * Sequential W5 plan. Grey already includes Ben's readonly execute (2 hops).
 * Ferb only follows a hop that can supply Ben numbers. Cap is 3 hop-cost units.
 */
export function planChatHops(
  query: string,
  role: 'admin' | 'clerk',
): { hops: PlannedHop[]; truncated: boolean; primary: ChatIntent } {
  const classified = classifyChatIntent(query);
  const wantsLibrary = queryWantsLibrary(query);
  if (wantsLibrary && role === 'clerk') {
    return { hops: [], truncated: false, primary: 'compound' };
  }
  if (wantsLibrary) {
    const hops: PlannedHop[] = [];
    if (queryWantsLiveQuote(query) || classified === 'tom') {
      hops.push({ agent: 'tom', action: 'research' });
    }
    hops.push({ agent: 'phin', action: 'library_compose' });
    return {
      hops,
      truncated: false,
      primary: hops.length > 1 ? 'compound' : 'phin',
    };
  }
  const wantsTom =
    classified === 'tom' || /\b(market (rate|price)|web (price|rate))\b/i.test(query);
  let wantsGrey =
    classified === 'grey' || /\b(write (me )?(a |an )?sql|ad-?hoc query)\b/i.test(query);
  let wantsJarvis = classified === 'jarvis';
  let wantsBen =
    classified === 'ben' ||
    /\b(ledger history|our (ledger|books)|compare with (the )?ledger|closing balance)\b/i.test(
      query,
    );
  const wantsFerb = queryWantsFerb(query);

  if (role === 'clerk') {
    wantsGrey = false;
    wantsJarvis = false;
    if (wantsBen && vaultQueryFromChat(query).kind !== 'INVOICE_STATUS') {
      wantsBen = false;
    }
  }

  const ordered: PlannedHop[] = [];
  if (wantsTom) ordered.push({ agent: 'tom', action: 'research' });
  if (wantsGrey) ordered.push({ agent: 'grey', action: 'draft_select' });
  else if (wantsJarvis) ordered.push({ agent: 'jarvis', action: 'reconcile' });
  else if (wantsBen) ordered.push({ agent: 'ben', action: 'vault_query' });
  const hasBenFacts = wantsGrey || wantsBen;
  if (wantsFerb && hasBenFacts) ordered.push({ agent: 'ferb', action: 'localise' });

  if (ordered.length === 0) {
    if (classified === 'grey' && role !== 'admin') {
      return { hops: [], truncated: false, primary: 'grey' };
    }
    if (classified === 'jarvis' && role !== 'admin') {
      return { hops: [], truncated: false, primary: 'jarvis' };
    }
    if (
      role === 'clerk' &&
      classified === 'ben' &&
      vaultQueryFromChat(query).kind !== 'INVOICE_STATUS'
    ) {
      return { hops: [], truncated: false, primary: 'ben' };
    }
    const fallbackAgent: SpecialistAgent =
      classified === 'tom' || classified === 'grey' || classified === 'jarvis'
        ? classified
        : 'ben';
    ordered.push({
      agent: fallbackAgent,
      action:
        fallbackAgent === 'tom'
          ? 'research'
          : fallbackAgent === 'grey'
            ? 'draft_select'
            : fallbackAgent === 'jarvis'
              ? 'reconcile'
              : 'vault_query',
    });
  }

  let spent = 0;
  const hops: PlannedHop[] = [];
  let truncated = false;
  for (const hop of ordered) {
    const cost = hopCost(hop.agent);
    if (spent + cost > MAX_DELEGATION_HOPS) {
      truncated = true;
      break;
    }
    hops.push(hop);
    spent += cost;
  }

  const primary: ChatIntent =
    hops.length > 1
      ? 'compound'
      : hops[0]?.agent === 'ferb'
        ? 'ferb'
        : hops[0]?.agent === 'grey'
          ? 'grey'
          : hops[0]?.agent === 'jarvis'
            ? 'jarvis'
            : hops[0]?.agent === 'tom'
              ? 'tom'
              : hops[0]?.agent === 'phin'
                ? 'phin'
                : 'ben';

  return { hops, truncated, primary };
}

function ferbLocale(query: string): LanguageMode {
  if (/\b(hindi|devanagari)\b/i.test(query) && !/\bhinglish\b/i.test(query)) {
    return 'hindi_formal';
  }
  return 'hinglish_conversational';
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
    const row = result.rows[0] as { name?: string; closingBalance?: string | number };
    return `${row.name ?? 'Ledger'} closing balance is ${formatInr(Number(row.closingBalance ?? 0))}.`;
  }
  if (result.kind === 'INVOICE_STATUS') {
    const row = result.rows[0] as { id?: string; status?: string; totalAmount?: string | number };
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

function factAmount(row: Record<string, unknown> | undefined): number | null {
  if (!row) return null;
  for (const key of ['closingBalance', 'totalAmount', 'total_amount']) {
    const n = Number(row[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function progressEvent(
  hopIndex: number,
  agent: SpecialistAgent,
  action: string,
  status: ChatProgressEvent['status'],
  detail?: string,
): ChatProgressEvent {
  return {
    hopIndex,
    agent,
    action,
    status,
    at: new Date(),
    detail,
  };
}

export class GwenOrchestrator {
  public static async executeWithVerification<TInput, TOutput>(
    task: SubAgentTask<TInput, TOutput>,
  ): Promise<{ success: boolean; data?: TOutput; error?: string }> {
    const started = Date.now();
    let retried = false;
    let result = stripHopOutput(await task.execute(task.input));
    let validation = task.validate(result);

    if (!validation.valid) {
      retried = true;
      try {
        result = stripHopOutput(
          await task.execute(
            task.input,
            `Previous output rejected. Reason: ${validation.reason}. Please correct and re-evaluate.`,
          ),
        );
        validation = task.validate(result);
      } catch (err) {
        validation = {
          valid: false,
          reason: err instanceof Error ? err.message : 'Execution error during retry',
        };
      }
    }

    await recordHop({
      agentName: task.name,
      action: task.action ?? task.name,
      prompt: task.input,
      output: result,
      latencyMs: Date.now() - started,
      pass2: {
        valid: validation.valid,
        reason: validation.reason,
        retried,
      },
    });

    if (validation.valid) {
      return { success: true, data: result };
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

type HopBag = {
  answer: string;
  research?: ChatResponse['research'];
  generatedQuery?: ChatResponse['generatedQuery'];
  reconcile?: ChatResponse['reconcile'];
  vault?: ChatResponse['vault'];
  library?: LibraryAskResult;
};

async function runOneSpecialist(params: {
  hop: PlannedHop;
  query: string;
  actor: MagicLinkJwtPayload;
  invoiceIds?: string[];
  scope: { companyId?: string; stateCode?: string };
  bag: HopBag;
}): Promise<{ ok: true; bag: HopBag } | { ok: false; status: number; error: string }> {
  const { hop, query, actor, invoiceIds, scope, bag } = params;

  if (hop.agent === 'tom') {
    const { runW9Research } = await import('../research/w9.js');
    const outcome = await runW9Research({ query }, actor);
    if (!outcome.ok) return outcome;
    const wrapped = stripThinkBlocks(outcome.result.wrapped);
    return {
      ok: true,
      bag: { ...bag, research: { ...outcome.result, wrapped }, answer: wrapped },
    };
  }

  if (hop.agent === 'grey') {
    const { runW11Query } = await import('../query/w11.js');
    const outcome = await runW11Query({ question: query }, actor);
    if (!outcome.ok) return outcome;
    const accepted = outcome.result.accepted;
    const answer = accepted
      ? `Grey SQL accepted. ${outcome.result.rowCount} row(s). Executed on gwen_readonly and rolled back.`
      : `Grey SQL rejected: ${outcome.result.rejectionReason ?? 'rejected'}. Not executed.`;
    return { ok: true, bag: { ...bag, generatedQuery: outcome.result, answer } };
  }

  if (hop.agent === 'jarvis') {
    const { runJarvisReconcile } = await import('../reconcile/jarvis_turn.js');
    const outcome = await runJarvisReconcile({ invoiceIds }, actor);
    if (!outcome.ok) return outcome;
    const first = outcome.result.findings[0];
    const answer = stripThinkBlocks(
      first
        ? first.narrative
        : 'No invoice/ledger difference above ₹0.50. Jarvis was not asked to invent a story.',
    );
    return { ok: true, bag: { ...bag, reconcile: outcome.result, answer } };
  }

  if (hop.agent === 'phin') {
    const bookWrap = bag.library?.wrapped ?? '';
    const webWrap = bag.research?.wrapped ?? '';
    const source = `${bookWrap}\n${webWrap}`;
    if (!bookWrap) {
      return { ok: false, status: 422, error: 'Phin library compose needs retrieved book wraps' };
    }
    const phinPass = await GwenOrchestrator.executeWithVerification({
      name: 'phin',
      action: 'library_compose',
      input: { query, bookWrap, webWrap },
      execute: (input, feedback) =>
        PhinWriterAgent.composeFromLibrary({
          query: input.query,
          bookWrap: input.bookWrap,
          webWrap: input.webWrap,
          feedback,
        }),
      validate: (output) => {
        const invented = inventedInvariantTokens(source, output);
        return invented.length
          ? { valid: false, reason: `LIBRARY_INVENTED: ${invented.slice(0, 8).join(', ')}` }
          : { valid: true };
      },
    });
    if (!phinPass.success || !phinPass.data) {
      return { ok: false, status: 422, error: phinPass.error ?? 'Phin failed Pass 2' };
    }
    const answer = stripThinkBlocks(phinPass.data);
    return {
      ok: true,
      bag: {
        ...bag,
        answer,
        library: bag.library
          ? { ...bag.library, answer, research: bag.research, opinion: true as const }
          : bag.library,
      },
    };
  }

  if (hop.agent === 'ben') {
    const vaultInput = vaultQueryFromChat(query, scope);
    if (actor.role === 'clerk' && vaultInput.kind !== 'INVOICE_STATUS') {
      return {
        ok: false,
        status: 403,
        error: 'Clerks may only query INVOICE_STATUS for their own documents',
      };
    }
    const { runW7Vault } = await import('../vault/w7.js');
    const outcome = await runW7Vault(vaultInput, actor);
    if (!outcome.ok) return outcome;
    const benPass = await GwenOrchestrator.executeWithVerification({
      name: 'ben',
      action: 'vault_query',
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
      bag: { ...bag, vault: benPass.data, answer: formatVaultAnswer(benPass.data) },
    };
  }

  const factRow = (bag.vault?.rows[0] ?? bag.generatedQuery?.rows[0]) as
    | Record<string, unknown>
    | undefined;
  const amountFromVault = factAmount(factRow);
  const vendor = String(factRow?.name ?? factRow?.vendorName ?? 'Vendor');
  if (amountFromVault === null) {
    return {
      ok: false,
      status: 422,
      error: 'Ferb needs a Ben-supplied amount; Tom figures are not facts',
    };
  }
  const extra = bag.answer;
  const source = `${vendor} ${formatInr(amountFromVault)}`;
  const ferbPass = await GwenOrchestrator.executeWithVerification({
    name: 'ferb',
    action: 'localise',
    input: { vendor, amount: amountFromVault, extra },
    execute: (input, feedback) =>
      FerbLanguageAgent.formatMessage(input, ferbLocale(query), feedback),
    validate: (output) => {
      const clean = stripThinkBlocks(output);
      const missing = missingInvariantTokens(source, clean);
      return missing.length
        ? { valid: false, reason: `FERB_INVARIANCE: missing ${missing.join(', ')}` }
        : { valid: true };
    },
  });
  if (!ferbPass.success || !ferbPass.data) {
    return { ok: false, status: 422, error: ferbPass.error ?? 'Ferb failed Pass 2' };
  }
  return { ok: true, bag: { ...bag, answer: stripThinkBlocks(ferbPass.data) } };
}

/**
 * W5 conversational supervisor. One specialist at a time, Pass 2 on every hop,
 * cap MAX_DELEGATION_HOPS. Compound turns are sequential (Tom → Ben → Ferb).
 */
export async function runW5Chat(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<{ ok: true; result: ChatResponse } | { ok: false; status: number; error: string }> {
  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid chat request' };
  }
  const plan = planChatHops(parsed.data.query, actor.role);
  const turnId = randomUUID();
  const entityId = parsed.data.invoiceIds?.[0] ?? null;
  const scope = {
    companyId: parsed.data.companyId,
    stateCode: parsed.data.stateCode,
  };

  return beginAgentTrace(turnId, entityId, async () => {
    if (plan.truncated) {
      setActiveTraceStatus('HOP_LIMIT', 'HOP_LIMIT');
      await GwenOrchestrator.escalateHopLimit(turnId);
      return { ok: false as const, status: 422, error: 'HOP_LIMIT' };
    }
    if (plan.hops.length === 0) {
      if (plan.primary === 'grey') {
        return { ok: false as const, status: 403, error: 'Grey queries are admin-only' };
      }
      if (plan.primary === 'jarvis') {
        return { ok: false as const, status: 403, error: 'Reconciliation is admin-only' };
      }
      if (plan.primary === 'ben') {
        return {
          ok: false as const,
          status: 403,
          error: 'Clerks may only query INVOICE_STATUS for their own documents',
        };
      }
      if (queryWantsLibrary(parsed.data.query)) {
        return { ok: false as const, status: 403, error: 'Library (Bookworm) asks are admin-only' };
      }
      return { ok: false as const, status: 400, error: 'No legal specialist hop for this query' };
    }

    const progress: ChatProgressEvent[] = [];
    let task: AgentTask | null = null;
    let hopsUsed = 0;
    let bag: HopBag = { answer: '' };
    let lastAgent: SpecialistAgent = plan.hops[0].agent;

    if (queryWantsLibrary(parsed.data.query) && actor.role === 'admin') {
      const { retrieveLibraryHits } = await import('../library/w17.js');
      try {
        const retrieved = await retrieveLibraryHits(
          parsed.data.query,
          parsed.data.libraryDocumentId,
        );
        if (retrieved.hits.length === 0 || !hasUntrustedBookWrap(retrieved.wrapped)) {
          return {
            ok: false as const,
            status: 422,
            error: 'No matching library passages (cosine >= 0.35)',
          };
        }
        bag.library = LibraryAskResultSchema.parse({
          query: parsed.data.query,
          documentId: parsed.data.libraryDocumentId ?? retrieved.hits[0]?.documentId ?? null,
          hits: retrieved.hits,
          wrapped: retrieved.wrapped,
          answer: retrieved.wrapped,
          opinion: true,
        });
      } catch (err) {
        return {
          ok: false as const,
          status: 503,
          error: err instanceof Error ? err.message : 'Library retrieve failed',
        };
      }
    }

    for (const hop of plan.hops) {
      if (!task) {
        task = seedDelegation(turnId, hop.agent, hop.action, { query: parsed.data.query });
      } else {
        const next = GwenOrchestrator.advanceHop(task, hop.agent, hop.action, {
          query: parsed.data.query,
        });
        if (!next.ok) {
          progress.push(progressEvent(task.hopCount, hop.agent, hop.action, 'hop_limit'));
          setActiveTraceStatus('HOP_LIMIT', 'HOP_LIMIT');
          await GwenOrchestrator.escalateHopLimit(turnId);
          return { ok: false as const, status: 422, error: 'HOP_LIMIT' };
        }
        task = next.task;
      }

      progress.push(progressEvent(task.hopCount, hop.agent, hop.action, 'started'));
      const outcome = await runOneSpecialist({
        hop,
        query: parsed.data.query,
        actor,
        invoiceIds: parsed.data.invoiceIds,
        scope,
        bag,
      });
      if (!outcome.ok) {
        progress.push(
          progressEvent(task.hopCount, hop.agent, hop.action, 'pass2_failed', outcome.error),
        );
        if (outcome.status === 422) {
          setActiveTraceStatus('ESCALATED', outcome.error);
        }
        return outcome;
      }
      bag = outcome.bag;
      lastAgent = hop.agent;
      hopsUsed += hopCost(hop.agent);
      progress.push(progressEvent(task.hopCount, hop.agent, hop.action, 'pass2_ok'));
    }

    const hopsUsedClamped = Math.min(Math.max(hopsUsed, 1), MAX_DELEGATION_HOPS);
    return {
      ok: true as const,
      result: ChatResponseSchema.parse({
        turnId,
        query: parsed.data.query,
        intent: plan.primary,
        specialist: lastAgent,
        hopsUsed: hopsUsedClamped,
        hopLimitReached: false,
        escalated: false,
        answer: stripThinkBlocks(bag.answer),
        progress,
        research: bag.research,
        generatedQuery: bag.generatedQuery,
        reconcile: bag.reconcile,
        vault: bag.vault,
        library: bag.library,
      }),
    };
  });
}
