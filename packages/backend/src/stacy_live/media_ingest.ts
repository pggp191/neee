import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  BurstDocumentStubSchema,
  BurstVoiceItemSchema,
  type BurstDocumentStub,
  type BurstVoiceItem,
  type WhisperTranscript,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { detectWaMedia, type DetectedWaMedia } from '../ingest/wa_inbound.js';

export { detectWaMedia, type DetectedWaMedia };

export type WaMediaIngestPorts = {
  detect: (bytes: Uint8Array) => Promise<DetectedWaMedia>;
  persist: (filePath: string, bytes: Buffer) => Promise<void>;
  transcribe: (sourcePath: string, extraTerms: string[]) => Promise<WhisperTranscript>;
  enqueueDocument: (input: {
    originalPath: string;
    declaredMime?: string;
  }) => Promise<{ jobId: string }>;
  rejectUnsupported: (input: { mime: string; contactKey: string }) => Promise<void>;
};

export type IngestedWaMedia =
  | { outcome: 'voice'; item: BurstVoiceItem }
  | { outcome: 'document'; item: BurstDocumentStub }
  | { outcome: 'rejected'; mime: string };

export function waVoiceSourcePath(ext: string): string {
  const safeExt = ext.startsWith('.') ? ext : `.${ext || 'ogg'}`;
  return path.resolve(
    env.MEDIA_STORAGE_PATH,
    '..',
    'voice',
    `wa_${Date.now()}_${randomUUID()}${safeExt}`,
  );
}

export function waDocumentOriginalPath(ext: string): string {
  const safeExt = !ext || ext.startsWith('.') ? ext : `.${ext}`;
  return path.resolve(env.MEDIA_STORAGE_PATH, `wa_${Date.now()}_${randomUUID()}${safeExt}`);
}

async function defaultPersist(filePath: string, bytes: Buffer): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, bytes);
}

async function defaultEnqueueDocument(input: {
  originalPath: string;
  declaredMime?: string;
}): Promise<{ jobId: string }> {
  const { enqueueGwenJob } = await import('../queue/model_affinity.js');
  return enqueueGwenJob(
    'document_ocr',
    {
      imagePath: input.originalPath,
      source: 'whatsapp' as const,
      ...(input.declaredMime ? { declaredMime: input.declaredMime } : {}),
    },
    { jobId: randomUUID() },
  );
}

async function defaultTranscribe(
  sourcePath: string,
  extraTerms: string[],
): Promise<WhisperTranscript> {
  const { VoiceWhisperTool } = await import('../voice/whisper_pipeline.js');
  return VoiceWhisperTool.transcribe(sourcePath, extraTerms);
}

async function defaultRejectUnsupported(input: {
  mime: string;
  contactKey: string;
}): Promise<void> {
  const { db } = await import('../db/client.js');
  const { auditLogs } = await import('../db/schema.js');
  const { sendDirectTelegramAlert } = await import('../telegram/bot_api.js');
  const { assertJsonbObject } = await import('../utils/jsonb.js');
  const metadata = { mime: input.mime, contactKey: input.contactKey };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.insert(auditLogs).values({
    action: 'INTAKE_UNSUPPORTED_MIME',
    actor: 'STACY_AGENT',
    metadata,
  });
  await sendDirectTelegramAlert(
    `🚨 *WhatsApp media skipped*\nMIME \`${input.mime}\` is not image/pdf/sheet/audio.`,
  );
}

function defaultPorts(): WaMediaIngestPorts {
  return {
    detect: detectWaMedia,
    persist: defaultPersist,
    transcribe: defaultTranscribe,
    enqueueDocument: defaultEnqueueDocument,
    rejectUnsupported: defaultRejectUnsupported,
  };
}

/**
 * W3 media → burst item. Voice finishes W10 (or times out) before return.
 * Documents are W1 stubs on P2 (intakeJobId + MIME) — never OCR fields or totals.
 */
export async function ingestWaMediaBuffer(
  input: {
    bytes: Buffer;
    contactKey: string;
    extraTerms?: string[];
    declaredMime?: string;
    receivedAt?: Date;
  },
  ports: WaMediaIngestPorts = defaultPorts(),
): Promise<IngestedWaMedia> {
  const receivedAt = input.receivedAt ?? new Date();
  const detected = await ports.detect(input.bytes);

  if (detected.lane === 'audio') {
    const sourcePath = waVoiceSourcePath(detected.ext || '.ogg');
    await ports.persist(sourcePath, input.bytes);
    const result = await ports.transcribe(sourcePath, input.extraTerms ?? []);
    const item = BurstVoiceItemSchema.parse({
      kind: 'voice',
      transcript: result.transcript,
      sourcePath,
      timedOut: result.timedOut,
      receivedAt,
    });
    return { outcome: 'voice', item };
  }

  if (
    detected.lane === 'image' ||
    detected.lane === 'pdf' ||
    detected.lane === 'spreadsheet'
  ) {
    const originalPath = waDocumentOriginalPath(detected.ext);
    await ports.persist(originalPath, input.bytes);
    const { jobId } = await ports.enqueueDocument({
      originalPath,
      declaredMime: input.declaredMime,
    });
    const item = BurstDocumentStubSchema.parse({
      kind: 'document',
      intakeJobId: jobId,
      mimeType: detected.mime,
      originalPath,
      receivedAt,
    });
    return { outcome: 'document', item };
  }

  await ports.rejectUnsupported({ mime: detected.mime, contactKey: input.contactKey });
  return { outcome: 'rejected', mime: detected.mime };
}
