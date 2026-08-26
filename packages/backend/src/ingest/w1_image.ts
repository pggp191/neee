import { readFile } from 'node:fs/promises';
import { fileTypeFromBuffer } from 'file-type';
import { DocumentOcrJobSchema, type DocumentOcrJob } from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { BenVaultAgent } from '../agents/ben_vault.js';
import { StarkVisionAgent } from '../agents/stark_vision.js';
import { createInvoiceAndOutboxEvent } from '../outbox/producer.js';
import { sendDirectTelegramAlert } from '../telegram/bot_api.js';

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export async function runW1ImageIntake(raw: unknown): Promise<void> {
  const job = DocumentOcrJobSchema.parse(raw);
  const bytes = await readFile(job.imagePath);
  const detected = await fileTypeFromBuffer(bytes);
  const mime = detected?.mime ?? 'application/octet-stream';

  if (!IMAGE_MIME.has(mime)) {
    await db.insert(auditLogs).values({
      action: 'INTAKE_UNSUPPORTED_MIME',
      actor: 'w1_image',
      metadata: { imagePath: job.imagePath, mime },
    });
    await sendDirectTelegramAlert(
      `🚨 *Intake skipped*\nMIME \`${mime}\` is not an image. Digital PDF/xlsx wait for the CPU ingest lane.`,
    );
    return;
  }

  const first = await parseWithRetry(job, env.STARK_IMAGE_MAX_EDGE_PX);
  if (!first.ok) {
    const retry = await parseWithRetry(job, env.STARK_IMAGE_RETRY_EDGE_PX, first.reason);
    if (!retry.ok) {
      await db.insert(auditLogs).values({
        action: 'W1_INTAKE_FAILED',
        actor: 'w1_image',
        metadata: { imagePath: job.imagePath, reason: retry.reason },
      });
      await sendDirectTelegramAlert(`🚨 *Stark intake failed after retry*\n${retry.reason}`);
      return;
    }
    await persist(job, retry);
    return;
  }

  const mismatch =
    !first.computed.hitlReason &&
    Math.abs(first.computed.grandTotal - first.extracted.totalAmount.value) > 0.5;
  if (mismatch) {
    const retry = await parseWithRetry(job, env.STARK_IMAGE_RETRY_EDGE_PX, 'total mismatch vs Ben recompute');
    if (
      !retry.ok ||
      (!retry.computed.hitlReason &&
        Math.abs(retry.computed.grandTotal - retry.extracted.totalAmount.value) > 0.5)
    ) {
      await db.insert(auditLogs).values({
        action: 'W1_TOTAL_MISMATCH',
        actor: 'w1_image',
        metadata: { imagePath: job.imagePath },
      });
      await sendDirectTelegramAlert('🚨 *Pass 2 total mismatch after retry* — invoice not stored.');
      return;
    }
    await persist(job, retry);
    return;
  }

  await persist(job, first);
}

type Parsed = {
  ok: true;
  extracted: Awaited<ReturnType<typeof StarkVisionAgent.parseDocument>>['extractedData'];
  overallConfidence: number;
  computed: ReturnType<typeof BenVaultAgent.recomputeTotals>;
};

async function parseWithRetry(
  job: DocumentOcrJob,
  edgePx: number,
  feedback?: string,
): Promise<Parsed | { ok: false; reason: string }> {
  try {
    const result = await StarkVisionAgent.parseDocument(job.imagePath, feedback, edgePx);
    return {
      ok: true,
      extracted: result.extractedData,
      overallConfidence: result.overallConfidence,
      computed: BenVaultAgent.recomputeTotals(result.extractedData),
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

async function persist(job: DocumentOcrJob, parsed: Parsed): Promise<void> {
  const computedTotal = parsed.computed.hitlReason
    ? parsed.extracted.totalAmount.value
    : parsed.computed.grandTotal;
  await createInvoiceAndOutboxEvent({
    source: job.source,
    imagePath: job.imagePath,
    extractedData: parsed.extracted,
    overallConfidence: parsed.overallConfidence,
    computedTotal,
    createdByUserId: job.createdByUserId,
  });
}
