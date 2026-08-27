import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import {
  AgentTaskSchema,
  ReconciliationRequestSchema,
  ReconciliationRowSchema,
  type MagicLinkJwtPayload,
  type ReconciliationReport,
  type ReconciliationRow,
} from '@gwen/shared';
import { BenVaultAgent } from '../agents/ben_vault.js';
import { GwenOrchestrator } from '../agents/gwen_router.js';
import {
  JarvisAuditorAgent,
  computeReconciliationDifference,
  rowNeedsJarvisExplanation,
} from '../agents/jarvis_auditor.js';
import { db } from '../db/client.js';
import { invoices, knowledgeLedgers } from '../db/schema.js';

/**
 * File 10 Jarvis turn. Ben/TS loads rows and computes differences.
 * Jarvis explains. Not W1: a ₹0.50 OCR mismatch stays Telegram HITL.
 */
export async function runJarvisReconcile(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<
  { ok: true; result: ReconciliationReport } | { ok: false; status: number; error: string }
> {
  const parsed = ReconciliationRequestSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid reconcile request' };
  }

  const approved = parsed.data.invoiceIds?.length
    ? await db
        .select()
        .from(invoices)
        .where(inArray(invoices.id, parsed.data.invoiceIds))
    : await db.select().from(invoices).where(eq(invoices.status, 'approved'));

  const scoped = approved.filter((row) => row.status === 'approved');
  if (scoped.length === 0) {
    return { ok: false, status: 404, error: 'No approved invoices to reconcile' };
  }

  const rows: ReconciliationRow[] = [];
  for (const row of scoped) {
    const vendor = row.vendorName ?? row.extractedData.vendorName.value;
    const match = await BenVaultAgent.matchLedger(vendor);
    let ledgerBalance: number | null = null;
    if (match.matched && match.ledgerGuid) {
      const [ledger] = await db
        .select({ closingBalance: knowledgeLedgers.closingBalance })
        .from(knowledgeLedgers)
        .where(eq(knowledgeLedgers.guid, match.ledgerGuid))
        .limit(1);
      if (ledger?.closingBalance != null) {
        ledgerBalance = Number(ledger.closingBalance);
      }
    }
    rows.push(
      ReconciliationRowSchema.parse({
        invoiceId: row.id,
        vendorName: vendor,
        invoiceTotal: Number(row.totalAmount),
        ledgerName: match.ledgerName ?? null,
        ledgerBalance,
        invoiceDate: row.extractedData.invoiceDate.value,
      }),
    );
  }

  const differences = new Map(
    rows.map((row) => [row.invoiceId, computeReconciliationDifference(row)] as const),
  );
  const disputed = rows.filter(rowNeedsJarvisExplanation);
  const turnId = randomUUID();
  AgentTaskSchema.parse({
    taskId: randomUUID(),
    turnId,
    targetAgent: 'jarvis',
    action: 'reconcile',
    payload: { count: rows.length, disputed: disputed.length },
    hopCount: 0,
    createdAt: new Date(),
  });

  if (disputed.length === 0) {
    return {
      ok: true,
      result: {
        requestedBy: actor.sub,
        rowsExamined: rows.length,
        findings: [],
        generatedAt: new Date(),
      },
    };
  }

  const pass = await GwenOrchestrator.executeWithVerification({
    name: 'jarvis',
    input: { requestedBy: actor.sub, rows: disputed },
    execute: (input) => JarvisAuditorAgent.reconcile(input),
    validate: (report) => {
      for (const finding of report.findings) {
        const firstId = finding.invoiceIds[0];
        if (!firstId) continue;
        const expected = differences.get(firstId) ?? null;
        if (finding.statedDifference !== expected) {
          return {
            valid: false,
            reason: `JARVIS_ARITHMETIC: statedDifference must echo TypeScript (${expected})`,
          };
        }
      }
      return { valid: true };
    },
  });

  if (!pass.success || !pass.data) {
    return { ok: false, status: 422, error: pass.error ?? 'Jarvis failed Pass 2' };
  }
  return {
    ok: true,
    result: {
      ...pass.data,
      rowsExamined: rows.length,
    },
  };
}
