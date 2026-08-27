import { readFile } from 'node:fs/promises';
import { fileTypeFromBuffer } from 'file-type';
import { DocumentOcrJobSchema, type DocumentOcrJob, type IngestLane } from '@gwen/shared';
import { env } from '../config/env.js';
import { StarkVisionAgent } from '../agents/stark_vision.js';
import { stampIngestLane } from './cpu_fields.js';
import { escalateW1, persistW1, pass2Extracted, type W1Parsed } from './w1_common.js';
import type { IngestTrace } from './trace.js';

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export async function runVisionLane(
  job: DocumentOcrJob,
  imageBytes: Buffer,
  ingestLane: Extract<IngestLane, 'VISION' | 'PDF_SCAN'>,
  trace?: IngestTrace,
): Promise<void> {
  console.log(`[w1] ${ingestLane} lane — ImagePreprocessor then Stark VL`);
  const runExtract = async () => {
    const first = await parseVision(imageBytes, ingestLane, env.STARK_IMAGE_MAX_EDGE_PX);
    if (first.ok) return first;
    return parseVision(
      imageBytes,
      ingestLane,
      env.STARK_IMAGE_RETRY_EDGE_PX,
      first.reason,
    );
  };

  let parsed: W1Parsed | { ok: false; reason: string };
  if (trace) {
    try {
      parsed = await trace.run(
        'extract_vl',
        `ImagePreprocessor + Stark (${env.MODEL_VISION})`,
        async () => {
          const result = await runExtract();
          if (!result.ok) throw new Error(result.reason);
          return result;
        },
      );
    } catch (err) {
      await escalateW1(
        job,
        'W1_INTAKE_FAILED',
        'w1_image',
        err instanceof Error ? err.message : String(err),
        `🚨 *Stark intake failed after retry*\n${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
  } else {
    parsed = await runExtract();
    if (!parsed.ok) {
      await escalateW1(
        job,
        'W1_INTAKE_FAILED',
        'w1_image',
        parsed.reason,
        `🚨 *Stark intake failed after retry*\n${parsed.reason}`,
      );
      return;
    }
  }

  if (!parsed.ok) return;
  const accepted = parsed;

  if (trace) {
    await trace.run(
      'ben',
      'Ben arithmetic & GST',
      async () => accepted,
      (value) =>
        value.computed.hitlReason ? `HITL ${value.computed.hitlReason}` : value.computed.taxType,
    );
    const persisted = await trace.run('persist', 'Staged to database', async () => persistW1(job, accepted));
    trace.setInvoiceId(persisted.invoiceId);
    await trace.complete();
    return;
  }

  await persistW1(job, accepted);
}

export async function runW1ImageIntake(raw: unknown): Promise<void> {
  const job = DocumentOcrJobSchema.parse(raw);
  const bytes = await readFile(job.imagePath);
  const detected = await fileTypeFromBuffer(bytes);
  const mime = detected?.mime ?? 'application/octet-stream';
  if (!IMAGE_MIME.has(mime)) {
    await escalateW1(
      job,
      'INTAKE_UNSUPPORTED_MIME',
      'w1_image',
      mime,
      `🚨 *Intake skipped*\nMIME \`${mime}\` is not an image. Use mime_router for PDF/xlsx/csv.`,
    );
    return;
  }
  await runVisionLane(job, bytes, 'VISION');
}

async function parseVision(
  imageBytes: Buffer,
  ingestLane: Extract<IngestLane, 'VISION' | 'PDF_SCAN'>,
  edgePx: number,
  feedback?: string,
): Promise<W1Parsed | { ok: false; reason: string }> {
  try {
    const result = await StarkVisionAgent.parseImageBuffer(imageBytes, feedback, edgePx);
    return pass2Extracted(stampIngestLane(result.extractedData, ingestLane));
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
