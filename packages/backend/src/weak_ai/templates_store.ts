/**
 * layout_templates persistence. W1. Never Tally. is_active stays false on insert.
 */
import { and, desc, eq, or, sql } from 'drizzle-orm';
import {
  TEMPLATE_OUTCOME_WINDOW,
  type ExtractedInvoice,
  type LayoutSourceKind,
  type LayoutTemplateOutcome,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs, layoutTemplates } from '../db/schema.js';
import { assertJsonbObject } from '../utils/jsonb.js';
import {
  layoutCandidateFromApproved,
  pickMatchingTemplate,
  pushTemplateOutcome,
  shouldDisableTemplate,
  type LayoutTemplateRecord,
} from './templates.js';

function asRecord(row: {
  id: string;
  vendorGstin: string | null;
  vendorName: string;
  layoutFingerprint: string;
  anchorKeywords: unknown;
  fieldBoundingBoxes: unknown;
  sourceKind: string;
  isActive: boolean;
}): LayoutTemplateRecord | null {
  if (row.sourceKind !== 'PDF_TEXT_LAYER' && row.sourceKind !== 'ROI_CROP') return null;
  if (!Array.isArray(row.anchorKeywords)) return null;
  if (!row.fieldBoundingBoxes || typeof row.fieldBoundingBoxes !== 'object' || Array.isArray(row.fieldBoundingBoxes)) {
    return null;
  }
  return {
    id: row.id,
    vendorGstin: row.vendorGstin,
    vendorName: row.vendorName,
    layoutFingerprint: row.layoutFingerprint,
    anchorKeywords: row.anchorKeywords.filter((anchor): anchor is string => typeof anchor === 'string'),
    fieldBoundingBoxes: row.fieldBoundingBoxes as LayoutTemplateRecord['fieldBoundingBoxes'],
    sourceKind: row.sourceKind,
    isActive: row.isActive,
  };
}

export async function fetchVendorTemplates(input: {
  vendorName: string;
  vendorGstin?: string;
}): Promise<LayoutTemplateRecord[]> {
  const name = input.vendorName.trim();
  if (!name) return [];
  const gstin = input.vendorGstin?.trim();
  const nameMatch = sql`lower(${layoutTemplates.vendorName}) = ${name.toLowerCase()}`;
  const rows = await db
    .select()
    .from(layoutTemplates)
    .where(
      gstin
        ? or(nameMatch, sql`upper(${layoutTemplates.vendorGstin}) = ${gstin.toUpperCase()}`)
        : nameMatch,
    );
  return rows.map(asRecord).filter((row): row is LayoutTemplateRecord => row !== null);
}

async function loadRecentOutcomes(templateId: string): Promise<LayoutTemplateOutcome[]> {
  const rows = await db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.entityId, templateId),
        sql`${auditLogs.action} IN ('TEMPLATE_OK', 'TEMPLATE_MISS')`,
      ),
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(TEMPLATE_OUTCOME_WINDOW);
  return rows
    .map((row) => (row.action === 'TEMPLATE_OK' ? 'ok' : row.action === 'TEMPLATE_MISS' ? 'miss' : null))
    .filter((row): row is LayoutTemplateOutcome => row !== null)
    .reverse();
}

export async function persistInactiveLayoutTemplate(extracted: ExtractedInvoice): Promise<void> {
  const candidate = layoutCandidateFromApproved(extracted);
  if (!candidate) return;
  const existing = await db
    .select({ id: layoutTemplates.id })
    .from(layoutTemplates)
    .where(
      and(
        sql`lower(${layoutTemplates.vendorName}) = ${candidate.vendorName.toLowerCase()}`,
        eq(layoutTemplates.layoutFingerprint, candidate.layoutFingerprint),
      ),
    )
    .limit(1);
  if (existing.length > 0) return;
  assertJsonbObject(candidate.anchorKeywords, 'layoutTemplates.anchorKeywords');
  assertJsonbObject(candidate.fieldBoundingBoxes, 'layoutTemplates.fieldBoundingBoxes');
  await db.insert(layoutTemplates).values({
    vendorGstin: candidate.vendorGstin,
    vendorName: candidate.vendorName,
    layoutFingerprint: candidate.layoutFingerprint,
    anchorKeywords: candidate.anchorKeywords,
    fieldBoundingBoxes: candidate.fieldBoundingBoxes,
    sourceKind: candidate.sourceKind,
    isActive: false,
  });
}

export async function noteLayoutTemplateOutcome(input: {
  extracted: ExtractedInvoice;
  haystack: string;
  wantedKind: LayoutSourceKind;
  pass2Ok: boolean;
}): Promise<LayoutTemplateRecord | null> {
  const vendorName = input.extracted.vendorName.value;
  const vendorGstin = input.extracted.vendorGstin?.value;
  const templates = await fetchVendorTemplates({ vendorName, vendorGstin });
  const matched = pickMatchingTemplate(templates, {
    enabled: env.TEMPLATE_MATCHING_ENABLED,
    haystack: input.haystack,
    wantedKind: input.wantedKind,
    vendorName,
    vendorGstin,
    minAnchors: env.TEMPLATE_MIN_ANCHOR_MATCHES,
  });
  if (!matched) return null;
  const outcome: LayoutTemplateOutcome = input.pass2Ok ? 'ok' : 'miss';
  const recent = pushTemplateOutcome(await loadRecentOutcomes(matched.id), outcome);
  const disable = shouldDisableTemplate(recent, env.TEMPLATE_MAX_FAILURES);
  await db
    .update(layoutTemplates)
    .set({
      ...(outcome === 'ok'
        ? { successCount: sql`${layoutTemplates.successCount} + 1` }
        : { failureCount: sql`${layoutTemplates.failureCount} + 1` }),
      lastUsedAt: sql`NOW()`,
      updatedAt: sql`NOW()`,
      ...(disable ? { isActive: false } : {}),
    })
    .where(eq(layoutTemplates.id, matched.id));
  const metadata = { outcome, fingerprint: matched.layoutFingerprint, disable };
  assertJsonbObject(metadata, 'auditLogs.metadata');
  await db.insert(auditLogs).values({
    action: outcome === 'ok' ? 'TEMPLATE_OK' : 'TEMPLATE_MISS',
    actor: 'W1_TEMPLATE',
    entityId: matched.id,
    metadata,
  });
  if (disable) {
    await db.insert(auditLogs).values({
      action: 'TEMPLATE_DISABLED',
      actor: 'W1_TEMPLATE',
      entityId: matched.id,
      metadata: { fingerprint: matched.layoutFingerprint },
    });
  }
  return matched;
}

export async function safeNoteLayoutTemplateOutcome(input: {
  extracted: ExtractedInvoice;
  haystack: string;
  wantedKind: LayoutSourceKind;
  pass2Ok: boolean;
}): Promise<LayoutTemplateRecord | null> {
  try {
    if (!input.extracted.vendorName?.value) return null;
    return await noteLayoutTemplateOutcome(input);
  } catch {
    return null;
  }
}
