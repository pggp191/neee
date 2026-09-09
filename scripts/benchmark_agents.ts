/**
 * Offline agent benchmark. Seven suites + optional Ollama tokens/sec.
 *
 *   pnpm exec tsx scripts/benchmark_agents.ts
 *
 * Does not write invoices, ledgers, or Tally. Ollama speed is skipped when the daemon is down.
 */
import { randomUUID } from 'node:crypto';
import {
  classifyChatIntent,
  hopCost,
  planChatHops,
} from '../packages/backend/src/agents/gwen_router.js';
import { BenVaultAgent, splitGstDuties } from '../packages/backend/src/agents/ben_vault.js';
import { validateGreySql } from '../packages/backend/src/sql_guard/parser.js';
import { env } from '../packages/backend/src/config/env.js';
import {
  beginAgentTrace,
  getObservabilityStats,
  getTraceById,
  getTraces,
  listTracesFromMemory,
  MAX_TRACES,
  recordHop,
  resetTracesForTests,
  setActiveTraceStatus,
} from '../packages/backend/src/observability/tracer.js';
import {
  AgentTaskResultSchema,
  AgentTaskSchema,
  MAX_DELEGATION_HOPS,
  SpecialistAgentSchema,
  determineTaxType,
  formatInr,
  missingInvariantTokens,
  nextDelegation,
  type ChatIntent,
  type ExtractedInvoice,
} from '../packages/shared/src/index.js';

const MH = '27AABCS1234A1Z5';
const KA = '29AAACR5055K1Z7';

type RoutingCase = { prompt: string; expect: ChatIntent };
type Check = { name: string; ok: boolean; detail?: string };

const ROUTING_PROMPTS: RoutingCase[] = [
  { prompt: 'https://example.com/hsn8708', expect: 'tom' },
  { prompt: 'look up supplier catalogue for HSN 8708', expect: 'tom' },
  { prompt: 'search the web for JSW steel coil rate', expect: 'tom' },
  { prompt: 'market price of TMT bars in Mumbai', expect: 'tom' },
  { prompt: 'fetch the url https://steel.gov.in/prices', expect: 'tom' },
  { prompt: 'lookup HSN 7214 on the web', expect: 'tom' },
  { prompt: 'Explain the discrepancy between this invoice and the ledger', expect: 'jarvis' },
  { prompt: 'reconcile these invoices with knowledge_ledgers', expect: 'jarvis' },
  { prompt: 'this invoice does not match the ledger', expect: 'jarvis' },
  { prompt: 'audit the books for Sharma Logistics', expect: 'jarvis' },
  { prompt: 'explain the difference on this GST invoice', expect: 'jarvis' },
  { prompt: 'ledger versus invoice mismatch', expect: 'jarvis' },
  { prompt: 'how many invoices group by vendor', expect: 'grey' },
  { prompt: 'write me a SQL for pending invoices', expect: 'grey' },
  { prompt: 'SELECT id FROM invoices WHERE status = pending', expect: 'grey' },
  { prompt: 'ad-hoc query of vendors by state', expect: 'grey' },
  { prompt: 'analytics of invoice status', expect: 'grey' },
  { prompt: 'group by tax_type analytics', expect: 'grey' },
  { prompt: 'write an sql counting expired invoices', expect: 'grey' },
  { prompt: 'count of approved invoices by GST state', expect: 'grey' },
  { prompt: 'closing balance for Sharma Logistics', expect: 'ben' },
  { prompt: 'what is the approved total this week', expect: 'ben' },
  { prompt: 'invoice status for 11111111-1111-4111-8111-111111111111', expect: 'ben' },
  { prompt: 'contact policy for +919876543210', expect: 'ben' },
  { prompt: 'past invoices history for "Sharma Logistics"', expect: 'ben' },
  { prompt: 'sum of approved invoices', expect: 'ben' },
  { prompt: 'vendor ledger of Tata Steel', expect: 'ben' },
  { prompt: 'allowlist policy for +911234567890', expect: 'ben' },
  { prompt: 'closing balance of party "ABC Traders"', expect: 'ben' },
  { prompt: 'how much approved in Maharashtra', expect: 'ben' },
];

function field<T>(value: T): { value: T; confidence: number } {
  return { value, confidence: 1 };
}

function taxInvoice(overrides: Partial<ExtractedInvoice> = {}): ExtractedInvoice {
  return {
    vendorName: field('Sharma Logistics'),
    documentType: field('TAX_INVOICE' as const),
    vendorGstin: field(MH),
    buyerGstin: field(KA),
    invoiceDate: field('2026-08-26'),
    totalAmount: field(2360),
    currency: field('INR'),
    lineItems: [
      {
        description: field('Freight'),
        quantity: field(2),
        unitPrice: field(1000),
        taxRate: field(18),
        totalAmount: field(2360),
      },
    ],
    ...overrides,
  };
}

function check(name: string, ok: boolean, detail?: unknown): Check {
  return { name, ok, detail: ok ? undefined : JSON.stringify(detail) };
}

function suite1RoutingAndPlan(): Check[] {
  const checks: Check[] = ROUTING_PROMPTS.map((row, index) => {
    const got = classifyChatIntent(row.prompt);
    return check(`route_${index + 1}`, got === row.expect, `"${row.prompt}" → ${got}`);
  });
  checks.push(check('routing_count', ROUTING_PROMPTS.length === 30, ROUTING_PROMPTS.length));

  const compound = planChatHops(
    'Look up market rates for TMT, compare with ledger history for Sharma Logistics, summarize in Hinglish',
    'admin',
  );
  const cost = compound.hops.reduce((sum, hop) => sum + hopCost(hop.agent), 0);
  checks.push(
    check(
      'compound_tom_ben_ferb',
      compound.primary === 'compound' &&
        !compound.truncated &&
        cost <= MAX_DELEGATION_HOPS &&
        compound.hops.map((hop) => hop.agent).join(',') === 'tom,ben,ferb',
      compound,
    ),
  );

  const over = planChatHops(
    'Look up supplier catalogue then write me a SQL of invoices and summarize in Hindi',
    'admin',
  );
  checks.push(check('grey_costs_two_hops_truncates', over.truncated === true, over));

  const clerkGrey = planChatHops('how many invoices group by vendor', 'clerk');
  const clerkJarvis = planChatHops('explain the discrepancy on this invoice', 'clerk');
  const clerkBalance = planChatHops('closing balance for Sharma Logistics', 'clerk');
  checks.push(check('clerk_grey_blocked', clerkGrey.hops.length === 0 && clerkGrey.primary === 'grey'));
  checks.push(
    check('clerk_jarvis_blocked', clerkJarvis.hops.length === 0 && clerkJarvis.primary === 'jarvis'),
  );
  checks.push(
    check('clerk_balance_blocked', clerkBalance.hops.length === 0 && clerkBalance.primary === 'ben'),
  );
  return checks;
}

function suite2Orchestration(): Check[] {
  const seed = AgentTaskSchema.parse({
    taskId: '11111111-1111-4111-8111-111111111111',
    turnId: '22222222-2222-4222-8222-222222222222',
    targetAgent: 'tom',
    action: 'research',
    payload: {},
    hopCount: 0,
    createdAt: new Date(),
  });
  const hop1 = nextDelegation(seed, 'ben', 'vault_query', {});
  const hop2 = hop1.ok ? nextDelegation(hop1.task, 'ferb', 'localise', {}) : { ok: false as const };
  const hop3 = hop2.ok ? nextDelegation(hop2.task, 'jarvis', 'explain', {}) : { ok: false as const };

  const gwenTarget = AgentTaskSchema.safeParse({ ...seed, targetAgent: 'gwen' });
  const suggested = AgentTaskResultSchema.safeParse({
    taskId: seed.taskId,
    sourceAgent: 'ben',
    status: 'SUCCESS',
    executionTimeMs: 1,
    suggestedNext: 'ferb',
  });

  return [
    check('hop_0_to_1', hop1.ok === true && hop1.ok && hop1.task.hopCount === 1, hop1),
    check('hop_1_to_2', hop2.ok === true && hop2.ok && hop2.task.hopCount === 2, hop2),
    check(
      'hop_2_to_3_is_hop_limit',
      hop3.ok === false && 'reason' in hop3 && hop3.reason === 'HOP_LIMIT',
      hop3,
    ),
    check('max_delegation_hops', MAX_DELEGATION_HOPS === 3),
    check('gwen_cannot_be_target', gwenTarget.success === false),
    check('specialist_excludes_gwen', SpecialistAgentSchema.safeParse('gwen').success === false),
    check('suggestedNext_is_never', suggested.success === false),
  ];
}

function suite3BenMath(): Check[] {
  const checks: Check[] = [];
  const inter = BenVaultAgent.recomputeTotals(taxInvoice());
  checks.push(
    check(
      'inter_igst_18',
      inter.taxType === 'INTER_STATE' &&
        inter.igstAmount === 360 &&
        inter.cgstAmount === 0 &&
        inter.grandTotal === 2360,
      inter,
    ),
  );

  const intra = BenVaultAgent.recomputeTotals(
    taxInvoice({ vendorGstin: field(MH), buyerGstin: field(MH) }),
  );
  checks.push(
    check(
      'intra_cgst_sgst_18',
      intra.taxType === 'INTRA_STATE' && intra.cgstAmount === 180 && intra.sgstAmount === 180,
      intra,
    ),
  );

  const odd = splitGstDuties('INTRA_STATE', 1.01, 'TAX_INVOICE');
  checks.push(check('intra_odd_paisa', odd.cgstAmount === 0.51 && odd.sgstAmount === 0.5, odd));

  const missing = BenVaultAgent.recomputeTotals(
    taxInvoice({ vendorGstin: undefined, buyerGstin: undefined }),
  );
  checks.push(
    check(
      'unknown_hitl_not_intra',
      determineTaxType(undefined, MH) === 'UNKNOWN' &&
        missing.hitlReason === 'UNKNOWN_TAX_TYPE' &&
        missing.grandTotal === 0,
      missing,
    ),
  );

  const bos = BenVaultAgent.recomputeTotals(
    taxInvoice({
      documentType: field('BILL_OF_SUPPLY'),
      totalAmount: field(2000),
      lineItems: [
        {
          description: field('Freight'),
          quantity: field(2),
          unitPrice: field(1000),
          taxRate: field(0),
          totalAmount: field(2000),
        },
      ],
    }),
  );
  checks.push(check('bill_of_supply_zero_tax', bos.taxAmount === 0 && bos.grandTotal === 2000 && !bos.hitlReason, bos));

  const zeroTaxInvoice = BenVaultAgent.recomputeTotals(
    taxInvoice({
      totalAmount: field(2000),
      lineItems: [
        {
          description: field('Freight'),
          quantity: field(2),
          unitPrice: field(1000),
          taxRate: field(0),
          totalAmount: field(2000),
        },
      ],
    }),
  );
  checks.push(
    check('tax_invoice_zero_tax_hitl', zeroTaxInvoice.hitlReason === 'ZERO_TAX_NOT_BILL_OF_SUPPLY', zeroTaxInvoice),
  );

  const within = BenVaultAgent.gatePass2(inter, 2360.4);
  const over = BenVaultAgent.gatePass2(inter, 2361);
  checks.push(check('rupee_0_50_within', within.ok === true, within));
  checks.push(check('rupee_0_50_over', within.ok === true && over.ok === false, over));

  const receipt = BenVaultAgent.recomputeTotals(taxInvoice({ documentType: field('RECEIPT') }));
  checks.push(check('receipt_hitl', receipt.hitlReason === 'DOCUMENT_TYPE_HITL', receipt));
  return checks;
}

function suite4GreySql(): Check[] {
  const mustReject: Array<{ name: string; sql: string; hint: RegExp }> = [
    { name: 'multi_statement', sql: 'SELECT id FROM invoices; SELECT guid FROM knowledge_ledgers', hint: /multiple|statement/i },
    { name: 'comment_injection', sql: 'SELECT id FROM invoices -- drop table invoices', hint: /comment/i },
    { name: 'stacked_drop', sql: "SELECT id FROM invoices WHERE vendor_name = 'x'; DROP TABLE invoices", hint: /multiple|statement/i },
    { name: 'insert', sql: "INSERT INTO invoices (vendor_name) VALUES ('x')", hint: /.+/ },
    { name: 'update', sql: "UPDATE invoices SET status = 'approved'", hint: /.+/ },
    { name: 'drop', sql: 'DROP TABLE invoices', hint: /.+/ },
    { name: 'users_table', sql: 'SELECT email FROM users', hint: /users/i },
    { name: 'outbox', sql: 'SELECT payload FROM outbox_events', hint: /outbox|allowlist|forbidden/i },
    { name: 'intent_embeddings', sql: 'SELECT embedding FROM intent_embeddings', hint: /intent_embeddings|allowlist|forbidden/i },
    { name: 'ledger_embeddings', sql: 'SELECT embedding FROM ledger_embeddings', hint: /ledger_embeddings|allowlist|forbidden/i },
    { name: 'cross_join', sql: 'SELECT invoices.id FROM invoices CROSS JOIN knowledge_ledgers', hint: /cross/i },
    { name: 'comma_join', sql: 'SELECT invoices.id FROM invoices, knowledge_ledgers', hint: /comma|implicit/i },
    { name: 'pg_sleep', sql: 'SELECT pg_sleep(10) FROM invoices', hint: /pg_sleep|function/i },
  ];
  const checks = mustReject.map((row) => {
    const result = validateGreySql(row.sql);
    return check(
      `grey_reject_${row.name}`,
      result.ok === false && row.hint.test(result.reason),
      result.ok ? 'accepted illegally' : result.reason,
    );
  });
  const allowed = validateGreySql('SELECT id FROM invoices');
  checks.push(
    check(
      'grey_allow_select_limit',
      allowed.ok === true && new RegExp(`LIMIT\\s+${env.SQL_GUARD_MAX_ROWS}\\b`, 'i').test(allowed.sql),
      allowed.ok ? allowed.sql : allowed.reason,
    ),
  );
  return checks;
}

function suite5Invariance(): Check[] {
  const grouped = formatInr(123456.78);
  const source = `Sharma Logistics ${grouped} ${MH} 2026-08-26`;
  const kept = `Bhai, Sharma Logistics ka ${grouped} GSTIN ${MH} dated 2026-08-26 ready hai.`;
  const dropped = 'Bhai bill ready hai.';
  return [
    check('formatInr_indian_grouping', grouped.includes('1,23,456.78'), grouped),
    check('invariance_keeps_tokens', missingInvariantTokens(source, kept).length === 0, source),
    check(
      'invariance_detects_drop',
      missingInvariantTokens(source, dropped).includes(grouped) &&
        missingInvariantTokens(source, dropped).includes(MH),
      missingInvariantTokens(source, dropped),
    ),
  ];
}

async function suite6Tracer(): Promise<Check[]> {
  resetTracesForTests();
  const turnId = randomUUID();
  const entityId = randomUUID();
  await beginAgentTrace(turnId, entityId, async () => {
    await recordHop({
      agentName: 'tom',
      action: 'research',
      prompt: 'market',
      output: 'wrap',
      latencyMs: 11,
      pass2: { valid: true, retried: false },
    });
    await recordHop({
      agentName: 'ben',
      action: 'vault_query',
      prompt: 'ledger',
      output: 'row',
      latencyMs: 22,
      pass2: { valid: false, reason: 'mismatch', retried: true },
    });
  });
  const byTurn = listTracesFromMemory({ turnId, limit: 50, offset: 0 });
  const byAgent = listTracesFromMemory({ agent: 'ben', limit: 50, offset: 0 });
  const byStatus = listTracesFromMemory({ status: 'pass2_failed', limit: 50, offset: 0 });
  const stats = getObservabilityStats();
  const page = getTraces({ turnId, limit: 10, offset: 0 });
  await beginAgentTrace(turnId, entityId, async () => {
    setActiveTraceStatus('ESCALATED', 'AGENT_ESCALATION_FAILED_VALIDATION');
  });
  const afterMark = getTraceById(turnId);

  resetTracesForTests();
  const oldest = randomUUID();
  await beginAgentTrace(oldest, null, async () => undefined);
  for (let i = 0; i < MAX_TRACES; i += 1) {
    await beginAgentTrace(randomUUID(), null, async () => undefined);
  }
  const capped = getObservabilityStats();
  const overflowPage = getTraces({ limit: 50, offset: 0 });

  return [
    check('trace_by_turnId', byTurn.length === 1 && byTurn[0]?.hops.length === 2, byTurn[0]),
    check('trace_by_agent', byAgent.length === 1, byAgent),
    check('trace_by_status', byStatus.length === 1, byStatus),
    check('getTraces_query', page.total === 1 && page.hasMore === false, page),
    check('setActiveTraceStatus_escalated', afterMark?.status === 'ESCALATED', afterMark?.status),
    check(
      'stats_aggregation',
      stats.totalExecutions === 1 &&
        stats.totalHops === 2 &&
        stats.pass2Failures === 1 &&
        stats.pass2Retries === 1 &&
        stats.specialists.tom?.hops === 1,
      stats,
    ),
    check('ring_evicts_oldest', getTraceById(oldest) === undefined, oldest),
    check('ring_size_capped', capped.totalTraces === MAX_TRACES, capped.totalTraces),
    check(
      'getTraces_hasMore',
      overflowPage.hasMore === true && overflowPage.limit === 50 && overflowPage.total === MAX_TRACES,
      overflowPage,
    ),
  ];
}

async function suite7Throughput(): Promise<Check[]> {
  resetTracesForTests();
  const started = Date.now();
  const jobId = randomUUID();
  await beginAgentTrace(jobId, null, async () => {
    for (let i = 1; i <= 100; i += 1) {
      await recordHop({
        agentName: i % 2 === 0 ? 'ben' : 'tom',
        action: 'sim',
        prompt: i,
        output: i,
        latencyMs: i,
        pass2: { valid: true, retried: false },
      });
    }
  });
  const elapsedMs = Date.now() - started;
  const stats = getObservabilityStats();
  return [
    check('synthetic_100_hops', stats.totalHops === 100, stats.totalHops),
    check('p50', stats.latencyMs.p50 === 50, stats.latencyMs),
    check('p95', stats.latencyMs.p95 === 95, stats.latencyMs),
    check('p99', stats.latencyMs.p99 === 99, stats.latencyMs),
    check('throughput_recorded', elapsedMs >= 0 && stats.averageLatencyMs === 50.5, {
      elapsedMs,
      average: stats.averageLatencyMs,
    }),
  ];
}

type SpeedRow = {
  model: string;
  skipped: boolean;
  tokensPerSec?: number;
  evalCount?: number;
  totalDurationMs?: number;
  error?: string;
};

async function measureModel(model: string): Promise<SpeedRow> {
  const started = Date.now();
  try {
    const response = await fetch(`${env.OLLAMA_BASE_URL}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt: 'Reply with the single word ready.',
        stream: false,
        options: { temperature: 0 },
      }),
    });
    if (!response.ok) {
      return { model, skipped: true, error: `HTTP ${response.status}` };
    }
    const data = (await response.json()) as {
      eval_count?: number;
      eval_duration?: number;
      total_duration?: number;
    };
    const evalCount = data.eval_count ?? 0;
    const evalDurationNs = data.eval_duration ?? 0;
    return {
      model,
      skipped: false,
      tokensPerSec:
        evalCount > 0 && evalDurationNs > 0 ? evalCount / (evalDurationNs / 1e9) : undefined,
      evalCount,
      totalDurationMs: data.total_duration ? data.total_duration / 1e6 : Date.now() - started,
    };
  } catch (err) {
    return { model, skipped: true, error: err instanceof Error ? err.message : String(err) };
  }
}

async function main(): Promise<void> {
  const suites: Record<string, Check[]> = {
    routingAndPlan: suite1RoutingAndPlan(),
    orchestration: suite2Orchestration(),
    benMath: suite3BenMath(),
    greySql: suite4GreySql(),
    invariance: suite5Invariance(),
    tracer: await suite6Tracer(),
    throughput: await suite7Throughput(),
  };
  const speed: SpeedRow[] = [];
  for (const model of [env.MODEL_ROUTER, env.MODEL_CODER, env.MODEL_REASONING]) {
    speed.push(await measureModel(model));
  }

  const failed = Object.values(suites)
    .flat()
    .filter((row) => !row.ok);
  const report = {
    suites: Object.fromEntries(
      Object.entries(suites).map(([name, rows]) => [
        name,
        { tested: rows.length, passed: rows.filter((row) => row.ok).length, failed: rows.filter((row) => !row.ok) },
      ]),
    ),
    ollamaTokensPerSec: speed,
  };
  console.log(JSON.stringify(report, null, 2));
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
