import { readFile } from 'node:fs/promises';
import { fileTypeFromBuffer } from 'file-type';
import { DocumentOcrJobSchema, type DocumentOcrJob, type IngestLane } from '@gwen/shared';
import { env } from '../config/env.js';
import { StarkVisionAgent } from '../agents/stark_vision.js';
import { stampIngestLane } from './cpu_fields.js';
import { escalateW1, persistW1, pass2Extracted, type W1Fail, type W1Parsed } from './w1_common.js';
import type { IngestTrace } from './trace.js';
import {
  detectExemplarEcho,
  fetchExemplarsForVendor,
  isSafeExemplarCropPath,
  logExemplarEchoSuppressed,
} from '../memory/exemplars.js';
import { cropExemplarRegion } from '../utils/image_preprocessor.js';
import {
  chooseVisionSecondCall,
  haystackFromExtracted,
  pickMatchingTemplate,
  unionFieldBoxes,
} from '../weak_ai/templates.js';
import { fetchVendorTemplates, safeNoteLayoutTemplateOutcome } from '../weak_ai/templates_store.js';

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export function shouldAttemptInformedVl(input: {
  blindPass2Ok: boolean;
  usedResolutionRetry: boolean;
  cropCount: number;
}): boolean {
  return input.blindPass2Ok && !input.usedResolutionRetry && input.cropCount > 0;
}

export function pickExtractedAfterInformed(input: {
  blind: W1Parsed;
  informed: W1Parsed | { ok: false; reason: string };
  echoed: boolean;
}): { chosen: 'blind' | 'informed'; parsed: W1Parsed } {
  if (!input.informed.ok || input.echoed) {
    return { chosen: 'blind', parsed: input.blind };
  }
  return { chosen: 'informed', parsed: input.informed };
}

export async function runVisionLane(
  job: DocumentOcrJob,
  imageBytes: Buffer,
  ingestLane: Extract<IngestLane, 'VISION' | 'PDF_SCAN'>,
  trace?: IngestTrace,
): Promise<void> {
  console.log(`[w1] ${ingestLane} lane — ImagePreprocessor then Stark VL`);
  const runExtract = async () => extractVisionWithOptionalExemplars(job, imageBytes, ingestLane);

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

export async function extractVisionWithOptionalExemplars(
  job: DocumentOcrJob,
  imageBytes: Buffer,
  ingestLane: Extract<IngestLane, 'VISION' | 'PDF_SCAN'>,
): Promise<W1Parsed | { ok: false; reason: string }> {
  const first = await parseVision(imageBytes, ingestLane, env.STARK_IMAGE_MAX_EDGE_PX);
  let usedResolutionRetry = false;
  let blind: W1Parsed;
  if (first.ok) {
    await safeNoteLayoutTemplateOutcome({
      extracted: first.extracted,
      haystack: haystackFromExtracted(first.extracted),
      wantedKind: 'ROI_CROP',
      pass2Ok: true,
    });
    blind = first;
  } else {
    const aimed = await tryAimedRoiRetry(imageBytes, ingestLane, first);
    const second = chooseVisionSecondCall({
      firstPass2Ok: false,
      templateApply: aimed !== null,
    });
    if (second === 'roi_crop' && aimed) {
      return aimed;
    }
    usedResolutionRetry = true;
    const retried = await parseVision(
      imageBytes,
      ingestLane,
      env.STARK_IMAGE_RETRY_EDGE_PX,
      first.reason,
    );
    if (!retried.ok) return retried;
    blind = retried;
  }

  if (usedResolutionRetry) return blind;

  const exemplars = await fetchExemplarsForVendor(blind.extracted.vendorName.value);
  const cropBuffers: Buffer[] = [];
  for (const exemplar of exemplars) {
    if (!isSafeExemplarCropPath(exemplar.cropImagePath)) continue;
    try {
      cropBuffers.push(await readFile(exemplar.cropImagePath));
    } catch {
      /* missing crop is not a third VL call */
    }
  }

  if (
    !shouldAttemptInformedVl({
      blindPass2Ok: true,
      usedResolutionRetry,
      cropCount: cropBuffers.length,
    })
  ) {
    return blind;
  }

  const informed = await parseVision(
    imageBytes,
    ingestLane,
    env.STARK_IMAGE_MAX_EDGE_PX,
    undefined,
    cropBuffers,
  );
  const echo = informed.ok ? detectExemplarEcho(informed.extracted, exemplars) : { echoed: false };
  if (echo.echoed) {
    await logExemplarEchoSuppressed({
      vendorName: blind.extracted.vendorName.value,
      field: echo.field ?? 'unknown',
      imagePath: job.imagePath,
    });
  }
  return pickExtractedAfterInformed({ blind, informed, echoed: echo.echoed }).parsed;
}

async function tryAimedRoiRetry(
  imageBytes: Buffer,
  ingestLane: Extract<IngestLane, 'VISION' | 'PDF_SCAN'>,
  failed: W1Fail,
): Promise<W1Parsed | W1Fail | null> {
  if (!env.TEMPLATE_MATCHING_ENABLED) return null;
  const extracted = failed.extracted;
  if (!extracted?.vendorName?.value) return null;
  const haystack = haystackFromExtracted(extracted);
  let crop: Buffer | null = null;
  try {
    const templates = await fetchVendorTemplates({
      vendorName: extracted.vendorName.value,
      vendorGstin: extracted.vendorGstin?.value,
    });
    const matched = pickMatchingTemplate(templates, {
      enabled: true,
      haystack,
      wantedKind: 'ROI_CROP',
      vendorName: extracted.vendorName.value,
      vendorGstin: extracted.vendorGstin?.value,
      minAnchors: env.TEMPLATE_MIN_ANCHOR_MATCHES,
    });
    if (!matched) return null;
    const union = unionFieldBoxes(matched.fieldBoundingBoxes);
    if (!union) return null;
    crop = await cropExemplarRegion(imageBytes, { ...union, unit: 'milli' });
  } catch {
    return null;
  }
  if (!crop) return null;
  const aimed = await parseVision(crop, ingestLane, env.STARK_IMAGE_MAX_EDGE_PX, failed.reason);
  await safeNoteLayoutTemplateOutcome({
    extracted: aimed.extracted ?? extracted,
    haystack,
    wantedKind: 'ROI_CROP',
    pass2Ok: aimed.ok,
  });
  return aimed;
}

async function parseVision(
  imageBytes: Buffer,
  ingestLane: Extract<IngestLane, 'VISION' | 'PDF_SCAN'>,
  edgePx: number,
  feedback?: string,
  exemplarCrops?: Buffer[],
): Promise<W1Parsed | W1Fail> {
  try {
    const result = await StarkVisionAgent.parseImageBuffer(
      imageBytes,
      feedback,
      edgePx,
      exemplarCrops,
    );
    return pass2Extracted(stampIngestLane(result.extractedData, ingestLane));
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
