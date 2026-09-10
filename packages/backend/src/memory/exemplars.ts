import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  EXEMPLAR_ECHO_CONFIDENCE,
  EXEMPLAR_MAX_AGE_DAYS,
  ExemplarEchoResultSchema,
  InjectedExemplarSchema,
  STARK_EXEMPLAR_CAP,
  type BoundingBox,
  type ExemplarEchoResult,
  type ExtractedInvoice,
  type InjectedExemplar,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { auditLogs, visualExemplars } from '../db/schema.js';
import { cropExemplarRegion } from '../utils/image_preprocessor.js';
import { assertJsonbObject } from '../utils/jsonb.js';
import type { FieldChange } from '../invoices/approve_gate.js';

export const EXEMPLAR_STORAGE_DIR = resolve('./uploads/exemplars');

const ECHO_FIELDS = [
  'vendorName',
  'invoiceNumber',
  'invoiceDate',
  'totalAmount',
  'vendorGstin',
  'buyerGstin',
] as const;

export type EchoField = (typeof ECHO_FIELDS)[number];

export function echoValuesEqual(extracted: unknown, injected: string): boolean {
  const left = String(extracted ?? '').trim();
  const right = injected.trim();
  if (left === right) return true;
  const nLeft = Number(String(left).replace(/,/g, ''));
  const nRight = Number(String(right).replace(/,/g, ''));
  return Number.isFinite(nLeft) && Number.isFinite(nRight) && nLeft === nRight;
}

export function fieldConfidenceAndValue(
  extracted: ExtractedInvoice,
  field: string,
): { value: unknown; confidence: number } | null {
  if (field === 'vendorName') {
    return { value: extracted.vendorName.value, confidence: extracted.vendorName.confidence };
  }
  if (field === 'totalAmount') {
    return { value: extracted.totalAmount.value, confidence: extracted.totalAmount.confidence };
  }
  if (field === 'invoiceDate') {
    return { value: extracted.invoiceDate.value, confidence: extracted.invoiceDate.confidence };
  }
  if (field === 'invoiceNumber' && extracted.invoiceNumber) {
    return { value: extracted.invoiceNumber.value, confidence: extracted.invoiceNumber.confidence };
  }
  if (field === 'vendorGstin' && extracted.vendorGstin) {
    return { value: extracted.vendorGstin.value, confidence: extracted.vendorGstin.confidence };
  }
  if (field === 'buyerGstin' && extracted.buyerGstin) {
    return { value: extracted.buyerGstin.value, confidence: extracted.buyerGstin.confidence };
  }
  return null;
}

/**
 * Pass 2 echo check. Low-confidence copy of an injected exemplar is a miss.
 * High-confidence match is allowed (a vendor can bill the same amount twice).
 * Never raises confidence and never skips HITL.
 */
export function detectExemplarEcho(
  extracted: ExtractedInvoice,
  injected: InjectedExemplar[],
): ExemplarEchoResult {
  for (const exemplar of injected) {
    const field = fieldConfidenceAndValue(extracted, exemplar.field);
    if (!field) continue;
    if (!echoValuesEqual(field.value, exemplar.value)) continue;
    if (field.confidence < EXEMPLAR_ECHO_CONFIDENCE) {
      return ExemplarEchoResultSchema.parse({ echoed: true, field: exemplar.field });
    }
  }
  return ExemplarEchoResultSchema.parse({ echoed: false });
}

/**
 * Max 2 crops, same vendor, prefer historically weakest fields (most prior corrections).
 * Caller must already have filtered to one vendor and the 90-day window.
 */
export function selectExemplarsForPrompt(
  rows: InjectedExemplar[],
  cap = STARK_EXEMPLAR_CAP,
): InjectedExemplar[] {
  if (cap < 1 || rows.length === 0) return [];
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.field, (counts.get(row.field) ?? 0) + 1);
  }
  const newestFirst = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const fields = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const picked: InjectedExemplar[] = [];
  const used = new Set<string>();
  for (const [field] of fields) {
    const row = newestFirst.find((item) => item.field === field);
    if (!row) continue;
    picked.push(row);
    used.add(row.cropImagePath);
    if (picked.length >= cap) return picked.map((item) => InjectedExemplarSchema.parse(item));
  }
  for (const row of newestFirst) {
    if (used.has(row.cropImagePath)) continue;
    picked.push(row);
    used.add(row.cropImagePath);
    if (picked.length >= cap) break;
  }
  return picked.map((item) => InjectedExemplarSchema.parse(item));
}

export async function fetchExemplarsForVendor(vendorName: string): Promise<InjectedExemplar[]> {
  const trimmed = vendorName.trim();
  if (!trimmed) return [];
  const rows = await db
    .select({
      field: visualExemplars.verifiedField,
      value: visualExemplars.verifiedValue,
      cropImagePath: visualExemplars.cropImagePath,
      createdAt: visualExemplars.createdAt,
    })
    .from(visualExemplars)
    .where(
      and(
        eq(visualExemplars.vendorName, trimmed),
        sql`${visualExemplars.createdAt} >= NOW() - (${EXEMPLAR_MAX_AGE_DAYS}::int * interval '1 day')`,
      ),
    )
    .orderBy(desc(visualExemplars.createdAt))
    .limit(20);
  return selectExemplarsForPrompt(
    rows.map((row) =>
      InjectedExemplarSchema.parse({
        field: row.field,
        value: row.value,
        cropImagePath: row.cropImagePath,
        createdAt: row.createdAt,
      }),
    ),
  );
}

export async function logExemplarEchoSuppressed(input: {
  vendorName: string;
  field: string;
  imagePath: string;
}): Promise<void> {
  const metadata = { vendorName: input.vendorName, field: input.field, imagePath: input.imagePath };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.insert(auditLogs).values({
    action: 'EXEMPLAR_ECHO_SUPPRESSED',
    actor: 'STARK_AGENT',
    entityId: input.imagePath,
    metadata,
  });
}

function boundingBoxOf(
  extracted: ExtractedInvoice,
  field: EchoField,
): BoundingBox | undefined {
  if (field === 'vendorName') return extracted.vendorName.boundingBox;
  if (field === 'totalAmount') return extracted.totalAmount.boundingBox;
  if (field === 'invoiceDate') return extracted.invoiceDate.boundingBox;
  if (field === 'invoiceNumber') return extracted.invoiceNumber?.boundingBox;
  if (field === 'vendorGstin') return extracted.vendorGstin?.boundingBox;
  if (field === 'buyerGstin') return extracted.buyerGstin?.boundingBox;
  return undefined;
}

/**
 * Human-corrected fields only. No crop → no row (File 11 capture requires a box).
 * Original upload is read, never overwritten.
 */
export async function persistHumanExemplarCrops(input: {
  invoiceId: string;
  imagePath: string;
  vendorName: string;
  extracted: ExtractedInvoice;
  diffs: Record<string, FieldChange>;
}): Promise<void> {
  const fields = Object.keys(input.diffs).filter((field): field is EchoField =>
    (ECHO_FIELDS as readonly string[]).includes(field),
  );
  if (fields.length === 0) return;

  let source: Buffer;
  try {
    source = await readFile(input.imagePath);
  } catch {
    return;
  }

  await mkdir(EXEMPLAR_STORAGE_DIR, { recursive: true });

  for (const field of fields) {
    const box = boundingBoxOf(input.extracted, field);
    if (!box) continue;
    const jpeg = await cropExemplarRegion(source, box);
    if (!jpeg) continue;
    const cropImagePath = join(EXEMPLAR_STORAGE_DIR, `${randomUUID()}.jpg`);
    await writeFile(cropImagePath, jpeg);
    await db.insert(visualExemplars).values({
      vendorName: input.vendorName,
      invoiceId: input.invoiceId,
      cropImagePath,
      verifiedField: field,
      verifiedValue: String(input.diffs[field]?.new ?? ''),
    });
  }
}

export function isProtectedExemplarPath(filePath: string, referencedPaths: string[]): boolean {
  const norm = filePath.replace(/\\/g, '/');
  return referencedPaths.some((path) => path.replace(/\\/g, '/') === norm);
}

/** Injection reads only files we wrote under uploads/exemplars/. */
export function isSafeExemplarCropPath(filePath: string): boolean {
  const resolved = resolve(filePath);
  const rel = relative(EXEMPLAR_STORAGE_DIR, resolved);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
