import { readFile } from 'node:fs/promises';
import { classifyWaMediaMime, DocumentOcrJobSchema, type DocumentOcrJob } from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { detectWaMedia } from './wa_inbound.js';
import { stampIngestLane } from './cpu_fields.js';
import { inspectPdf, mapPlainTextToExtractedInvoice } from './pdf_text.js';
import { decidePdfLane } from './pdf_lane.js';
import { extractCsv, extractXlsx, looksLikeCsv } from './spreadsheet.js';
import { runVisionLane } from './w1_image.js';
import { escalateW1, pass2Extracted, persistW1 } from './w1_common.js';
import { IngestTrace, noopIngestReporter, type IngestReporter } from './trace.js';
import type { ExtractedInvoice, IngestLane } from '@gwen/shared';
import { haystackFromExtracted } from '../weak_ai/templates.js';
import { safeNoteLayoutTemplateOutcome } from '../weak_ai/templates_store.js';

export type IntakeRoute =
  | { action: 'vision' }
  | { action: 'pdf' }
  | { action: 'xlsx' }
  | { action: 'csv' }
  | { action: 'xls_unsupported' }
  | { action: 'reject'; mime: string };

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];

export function isOleCompoundDocument(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === OLE_MAGIC[0] &&
    bytes[1] === OLE_MAGIC[1] &&
    bytes[2] === OLE_MAGIC[2] &&
    bytes[3] === OLE_MAGIC[3]
  );
}

export function normaliseMime(raw: string): string {
  return raw.split(';')[0]?.trim().toLowerCase() ?? '';
}

export function mimeDeclaredVsDetected(declared: string | undefined, detected: string): boolean {
  if (!declared) return false;
  return normaliseMime(declared) !== normaliseMime(detected);
}

export function routeIntakeMime(mime: string, bytes: Uint8Array): IntakeRoute {
  if (isOleCompoundDocument(bytes) || mime === 'application/vnd.ms-excel') {
    return { action: 'xls_unsupported' };
  }
  const lane = classifyWaMediaMime(mime);
  if (lane === 'image') return { action: 'vision' };
  if (lane === 'pdf') return { action: 'pdf' };
  if (lane === 'spreadsheet') {
    return mime === 'text/csv' ? { action: 'csv' } : { action: 'xlsx' };
  }
  if (looksLikeCsv(bytes)) return { action: 'csv' };
  return { action: 'reject', mime };
}

export function isAllowedIntakeMime(mime: string, bytes: Uint8Array): boolean {
  const action = routeIntakeMime(mime, bytes).action;
  return action !== 'reject' && action !== 'xls_unsupported';
}

export async function runW1Intake(raw: unknown, reporter?: IngestReporter): Promise<void> {
  const job = DocumentOcrJobSchema.parse(raw);
  const trace = new IngestTrace(reporter ?? noopIngestReporter());
  const bytes = Buffer.from(await readFile(job.imagePath));
  const detected = await trace.run(
    'mime',
    'MIME validation',
    async () => detectWaMedia(bytes),
    (value) => `${value.mime} (magic bytes)`,
  );

  if (mimeDeclaredVsDetected(job.declaredMime, detected.mime)) {
    await db.insert(auditLogs).values({
      action: 'INTAKE_MIME_MISMATCH',
      actor: 'mime_router',
      metadata: {
        imagePath: job.imagePath,
        declaredMime: job.declaredMime,
        detectedMime: detected.mime,
      },
    });
  }

  const route = routeIntakeMime(detected.mime, bytes);

  switch (route.action) {
    case 'vision':
      trace.setLane('VISION');
      await runVisionLane(job, bytes, 'VISION', trace);
      return;
    case 'pdf':
      await runPdfLane(job, bytes, trace);
      return;
    case 'xlsx':
      await runCpuExtract(
        job,
        (alternate) => extractXlsx(bytes, { alternateTotal: alternate }),
        'XLSX',
        trace,
      );
      return;
    case 'csv':
      await runCpuExtract(
        job,
        (alternate) => extractCsv(bytes, { alternateTotal: alternate }),
        'CSV',
        trace,
      );
      return;
    case 'xls_unsupported':
      await escalateW1(
        job,
        'INTAKE_XLS_UNSUPPORTED',
        'mime_router',
        'legacy BIFF .xls',
        '🚨 *Legacy .xls refused*\nexceljs reads OOXML (.xlsx) only. Convert to xlsx or send a photo. Formulas are never evaluated in Node.',
      );
      await trace.fail('legacy BIFF .xls refused');
      return;
    default:
      await escalateW1(
        job,
        'INTAKE_UNSUPPORTED_MIME',
        'mime_router',
        detected.mime,
        `🚨 *Intake skipped*\nMIME \`${detected.mime}\` is not an allowed document type.`,
      );
      await trace.fail(`unsupported MIME ${detected.mime}`);
  }
}

async function runPdfLane(job: DocumentOcrJob, bytes: Buffer, trace: IngestTrace): Promise<void> {
  let inspect;
  try {
    inspect = await trace.run(
      'pdf_inspect',
      'PDF text-layer inspect',
      async () => inspectPdf(bytes, env.PDF_MAX_PAGES, env.PDF_TEXT_MIN_CHARS_PER_PAGE),
      (value) => `${value.pageCount} page(s)`,
    );
  } catch (err) {
    await escalateW1(
      job,
      'W1_PDF_INSPECT_FAILED',
      'mime_router',
      err instanceof Error ? err.message : String(err),
      '🚨 *PDF inspect failed* — invoice not stored. Will not fall back to VL.',
    );
    return;
  }

  const decision = decidePdfLane(inspect, {
    minChars: env.PDF_TEXT_MIN_CHARS_PER_PAGE,
    maxPages: env.PDF_MAX_PAGES,
  });
  console.log(
    `[w1] PDF inspect pages=${inspect.pageCount} decision=${decision.kind}`,
  );

  if (decision.kind === 'too_many_pages') {
    await escalateW1(
      job,
      'INTAKE_PDF_PAGE_CAP',
      'mime_router',
      `pageCount=${decision.pageCount}`,
      `🚨 *PDF over page cap*\n${decision.pageCount} pages (max ${env.PDF_MAX_PAGES}). Not parsed.`,
    );
    await trace.fail(`PDF over page cap (${decision.pageCount})`);
    return;
  }
  if (decision.kind === 'hitl') {
    await escalateW1(
      job,
      'W1_PDF_HITL',
      'mime_router',
      decision.reason,
      `🚨 *PDF intake needs a human*\n${decision.reason}`,
    );
    await trace.fail(decision.reason);
    return;
  }
  if (decision.kind === 'pdf_scan') {
    console.log('[w1] PDF_SCAN lane — embedded image then Stark VL');
    trace.setLane('PDF_SCAN');
    await runVisionLane(job, decision.image, 'PDF_SCAN', trace);
    return;
  }

  await runCpuExtract(
    job,
    async (alternate) =>
      mapPlainTextToExtractedInvoice(decision.text, {
        alternateTotal: alternate,
        tableRows: decision.tableRows,
      }),
    'PDF_TEXT',
    trace,
    decision.text,
  );
}

async function runCpuExtract(
  job: DocumentOcrJob,
  extract: (alternate: boolean) => Promise<ExtractedInvoice> | ExtractedInvoice,
  lane: Extract<IngestLane, 'PDF_TEXT' | 'XLSX' | 'CSV'>,
  trace: IngestTrace,
  pageText?: string,
): Promise<void> {
  trace.setLane(lane);
  const tryOnce = async (alternate: boolean) => {
    try {
      const extracted = stampIngestLane(await extract(alternate), lane);
      return pass2Extracted(extracted);
    } catch (err) {
      return { ok: false as const, reason: err instanceof Error ? err.message : String(err) };
    }
  };

  console.log(`[w1] ${lane} cpu extract`);
  let result;
  try {
    result = await trace.run(`extract_${lane}`, `${lane} CPU extract`, async () => {
      let once = await tryOnce(false);
      if (!once.ok) once = await tryOnce(true);
      if (lane === 'PDF_TEXT') {
        const extracted = once.extracted;
        if (extracted) {
          await safeNoteLayoutTemplateOutcome({
            extracted,
            haystack: pageText ?? haystackFromExtracted(extracted),
            wantedKind: 'PDF_TEXT_LAYER',
            pass2Ok: once.ok,
          });
        }
      }
      if (!once.ok) throw new Error(once.reason);
      return once;
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await escalateW1(
      job,
      'W1_CPU_INTAKE_FAILED',
      'mime_router',
      reason,
      `🚨 *CPU ingest failed after retry* — ${lane}. Will not load VL.\n${reason}`,
    );
    return;
  }

  if (!result.ok) return;
  const accepted = result;

  await trace.run(
    'ben',
    'Ben arithmetic & GST',
    async () => accepted,
    (parsed) =>
      parsed.computed.hitlReason
        ? `HITL ${parsed.computed.hitlReason}`
        : `${parsed.computed.taxType}`,
  );

  const persisted = await trace.run('persist', 'Staged to database', async () => persistW1(job, accepted));
  trace.setInvoiceId(persisted.invoiceId);
  await trace.complete();
}
