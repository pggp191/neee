import {
  ExtractedInvoiceSchema,
  type DocumentOcrJob,
  type ExtractedInvoice,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { BenVaultAgent } from '../agents/ben_vault.js';
import { createInvoiceAndOutboxEvent } from '../outbox/producer.js';
import { sendDirectTelegramAlert } from '../telegram/bot_api.js';
import { assertJsonbObject } from '../utils/jsonb.js';

export type W1Parsed = {
  ok: true;
  extracted: ExtractedInvoice;
  overallConfidence: number;
  computed: ReturnType<typeof BenVaultAgent.recomputeTotals>;
};

export function overallConfidence(extracted: ExtractedInvoice): number {
  return Number(
    (
      extracted.vendorName.confidence * 0.4 +
      extracted.totalAmount.confidence * 0.4 +
      extracted.invoiceDate.confidence * 0.2
    ).toFixed(2),
  );
}

export function zodAndRecompute(
  extracted: ExtractedInvoice,
): W1Parsed | { ok: false; reason: string } {
  const parsed = ExtractedInvoiceSchema.safeParse(extracted);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues.map((issue) => issue.message).join('; ') };
  }
  return {
    ok: true,
    extracted: parsed.data,
    overallConfidence: overallConfidence(parsed.data),
    computed: BenVaultAgent.recomputeTotals(parsed.data),
  };
}

export function pass2Extracted(extracted: ExtractedInvoice): W1Parsed | { ok: false; reason: string } {
  const parsed = zodAndRecompute(extracted);
  if (!parsed.ok) return parsed;

  const gate = BenVaultAgent.gatePass2(parsed.computed, parsed.extracted.totalAmount.value);
  if (!gate.ok) return gate;
  return parsed;
}

export async function persistW1(job: DocumentOcrJob, parsed: W1Parsed): Promise<{ invoiceId: string }> {
  if (parsed.computed.hitlReason) {
    throw new Error(`persistW1 refused Ben hitlReason ${parsed.computed.hitlReason}`);
  }
  assertJsonbObject(parsed.extracted, 'extractedData');
  const inserted = await createInvoiceAndOutboxEvent({
    source: job.source,
    imagePath: job.imagePath,
    extractedData: parsed.extracted,
    overallConfidence: parsed.overallConfidence,
    computedTotal: parsed.computed.grandTotal,
    createdByUserId: job.createdByUserId,
  });
  return { invoiceId: inserted.id };
}

export async function escalateW1(
  job: DocumentOcrJob,
  action: string,
  actor: string,
  reason: string,
  telegramText: string,
): Promise<void> {
  const metadata = { imagePath: job.imagePath, reason };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.insert(auditLogs).values({
    action,
    actor,
    metadata,
  });
  await sendDirectTelegramAlert(telegramText);
}
