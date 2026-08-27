import { randomUUID } from 'node:crypto';
import {
  AgentTaskSchema,
  CompositionRequestSchema,
  CompositionResultSchema,
  formatInr,
  missingInvariantTokens,
  type CompositionResult,
  type ExtractedInvoice,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { eq } from 'drizzle-orm';
import { FerbLanguageAgent } from '../agents/ferb_lang.js';
import { GwenOrchestrator } from '../agents/gwen_router.js';
import { PhinWriterAgent } from '../agents/phin_writer.js';
import { db } from '../db/client.js';
import { invoices } from '../db/schema.js';

export function groundedFactsFromInvoice(row: {
  vendorName: string | null;
  totalAmount: string | number | null;
  taxType: string;
  extractedData: ExtractedInvoice;
}): Record<string, string> {
  const amount = Number(row.totalAmount ?? 0);
  const vendor = row.vendorName || row.extractedData.vendorName.value;
  return {
    vendor,
    amount: formatInr(amount),
    invoiceNumber: row.extractedData.invoiceNumber?.value ?? '',
    invoiceDate: row.extractedData.invoiceDate.value,
    taxType: row.taxType,
  };
}

export async function runW6Compose(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<{ ok: true; result: CompositionResult } | { ok: false; status: number; error: string }> {
  const parsed = CompositionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid composition request' };
  }

  const [row] = await db.select().from(invoices).where(eq(invoices.id, parsed.data.invoiceId)).limit(1);
  if (!row) {
    return { ok: false, status: 404, error: 'Invoice not found' };
  }
  if (actor.role !== 'admin' && row.createdByUserId !== actor.sub) {
    return { ok: false, status: 403, error: 'Access denied: not your document' };
  }

  const groundedAmount = Number(row.totalAmount ?? 0);
  if (!Number.isFinite(groundedAmount) || groundedAmount <= 0) {
    return { ok: false, status: 409, error: 'Invoice has no Ben total to ground the text' };
  }

  const facts = groundedFactsFromInvoice({
    vendorName: row.vendorName,
    totalAmount: row.totalAmount,
    taxType: row.taxType,
    extractedData: row.extractedData,
  });
  const factSource = Object.values(facts).join(' ');
  const turnId = randomUUID();
  const phinTask = AgentTaskSchema.parse({
    taskId: randomUUID(),
    turnId,
    targetAgent: 'phin',
    action: 'compose',
    payload: { invoiceId: row.id },
    hopCount: 0,
    createdAt: new Date(),
  });

  const phinPass = await GwenOrchestrator.executeWithVerification({
    name: 'phin',
    input: { brief: parsed.data.brief, groundedFacts: facts },
    execute: (input, feedback) => PhinWriterAgent.compose({ ...input, feedback }),
    validate: (output) => {
      const missing = missingInvariantTokens(factSource, output);
      return missing.length
        ? { valid: false, reason: `PHIN_INVARIANCE: missing ${missing.join(', ')}` }
        : { valid: true };
    },
  });
  if (!phinPass.success || !phinPass.data) {
    return { ok: false, status: 422, error: phinPass.error ?? 'Phin failed Pass 2' };
  }

  const ferbHop = GwenOrchestrator.advanceHop(phinTask, 'ferb', 'localise', { invoiceId: row.id });
  if (!ferbHop.ok) {
    await GwenOrchestrator.escalateHopLimit(turnId);
    return { ok: false, status: 422, error: 'HOP_LIMIT' };
  }

  const ferbPass = await GwenOrchestrator.executeWithVerification({
    name: 'ferb',
    input: {
      vendor: facts.vendor,
      amount: groundedAmount,
      invoiceNo: facts.invoiceNumber || undefined,
      extra: phinPass.data,
    },
    execute: (input, feedback) => FerbLanguageAgent.formatMessage(input, parsed.data.locale, feedback),
    validate: (output) => {
      const missing = missingInvariantTokens(factSource, output);
      return missing.length
        ? { valid: false, reason: `FERB_INVARIANCE: missing ${missing.join(', ')}` }
        : { valid: true };
    },
  });
  if (!ferbPass.success || !ferbPass.data) {
    return { ok: false, status: 422, error: ferbPass.error ?? 'Ferb failed Pass 2' };
  }

  return {
    ok: true,
    result: CompositionResultSchema.parse({
      invoiceId: row.id,
      vendorName: facts.vendor,
      groundedAmount,
      groundedAmountInr: facts.amount,
      invoiceNumber: facts.invoiceNumber || null,
      invoiceDate: facts.invoiceDate,
      taxType: facts.taxType,
      phinDraft: phinPass.data,
      output: ferbPass.data,
      locale: parsed.data.locale,
    }),
  };
}
