/**
 * Layout templates (File 12 Tier 1D). Workflow: W1. Owner: Fastify/TS.
 * A hit AIMS Stark (ROI crop) or confirms a PDF text-layer extract.
 * It never skips Zod, Ben's recompute, the Rs 0.50 gate, or HITL.
 * TEMPLATE_MATCHING_ENABLED stays false until shadow evidence; Gates cannot flip it.
 */
import { createHash } from 'node:crypto';
import {
  TEMPLATE_MAX_FAILURES,
  TEMPLATE_MIN_ANCHOR_MATCHES,
  TEMPLATE_OUTCOME_WINDOW,
  type ExtractedInvoice,
  type IngestLane,
  type LayoutSourceKind,
  type LayoutTemplateApplyDecision,
  type LayoutTemplateOutcome,
  type TemplateFieldBox,
} from '@gwen/shared';

export type LayoutTemplateRecord = {
  id: string;
  vendorGstin: string | null;
  vendorName: string;
  layoutFingerprint: string;
  anchorKeywords: string[];
  fieldBoundingBoxes: Record<string, TemplateFieldBox>;
  sourceKind: LayoutSourceKind;
  isActive: boolean;
};

export function normalizeHaystack(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toUpperCase();
}

export function countAnchorHits(haystack: string, anchors: string[]): number {
  const hay = normalizeHaystack(haystack);
  const unique = [...new Set(anchors.map((anchor) => normalizeHaystack(anchor)).filter((a) => a.length >= 3))];
  let hits = 0;
  for (const anchor of unique) {
    if (hay.includes(anchor)) hits += 1;
  }
  return hits;
}

export function layoutFingerprint(anchors: string[]): string {
  const key = [...new Set(anchors.map((a) => normalizeHaystack(a)).filter(Boolean))].sort().join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function decideLayoutTemplateApply(input: {
  enabled: boolean;
  template: Pick<LayoutTemplateRecord, 'isActive' | 'sourceKind' | 'anchorKeywords'>;
  haystack: string;
  wantedKind: LayoutSourceKind;
  minAnchors?: number;
}): LayoutTemplateApplyDecision {
  if (!input.enabled) {
    return { apply: false, reason: 'disabled_flag' };
  }
  if (!input.template.isActive) {
    return { apply: false, reason: 'inactive_row' };
  }
  if (input.template.sourceKind !== input.wantedKind) {
    return { apply: false, reason: 'kind_mismatch' };
  }
  const min = input.minAnchors ?? TEMPLATE_MIN_ANCHOR_MATCHES;
  if (countAnchorHits(input.haystack, input.template.anchorKeywords) < min) {
    return { apply: false, reason: 'short_anchors' };
  }
  return { apply: true, reason: 'apply' };
}

export function pushTemplateOutcome(
  recent: LayoutTemplateOutcome[],
  outcome: LayoutTemplateOutcome,
  window: number = TEMPLATE_OUTCOME_WINDOW,
): LayoutTemplateOutcome[] {
  return [...recent, outcome].slice(-window);
}

export function shouldDisableTemplate(
  recent: LayoutTemplateOutcome[],
  maxFailures: number = TEMPLATE_MAX_FAILURES,
  window: number = TEMPLATE_OUTCOME_WINDOW,
): boolean {
  const slice = recent.slice(-window);
  return slice.filter((row) => row === 'miss').length >= maxFailures;
}

export function pickMatchingTemplate(
  templates: LayoutTemplateRecord[],
  input: {
    enabled: boolean;
    haystack: string;
    wantedKind: LayoutSourceKind;
    vendorName?: string;
    vendorGstin?: string;
    minAnchors?: number;
  },
): LayoutTemplateRecord | null {
  const name = input.vendorName?.trim().toUpperCase();
  const gstin = input.vendorGstin?.trim().toUpperCase();
  for (const template of templates) {
    const vendorOk =
      (gstin && template.vendorGstin?.toUpperCase() === gstin) ||
      (name && template.vendorName.trim().toUpperCase() === name);
    if (!vendorOk) continue;
    const decision = decideLayoutTemplateApply({
      enabled: input.enabled,
      template,
      haystack: input.haystack,
      wantedKind: input.wantedKind,
      minAnchors: input.minAnchors,
    });
    if (decision.apply) return template;
  }
  return null;
}

export function haystackFromExtracted(extracted: ExtractedInvoice): string {
  const lines = [
    extracted.vendorName?.value ?? '',
    extracted.documentType?.value ?? '',
    extracted.vendorGstin?.value ?? '',
    extracted.buyerGstin?.value ?? '',
    extracted.invoiceNumber?.value ?? '',
    extracted.rawSummaryNotes ?? '',
    ...(extracted.lineItems ?? []).map((item) => item.description?.value ?? ''),
  ];
  return lines.join(' ');
}

/** VL2 is ROI or the higher-edge retry — never both (W12 max 2 VL calls). */
export function chooseVisionSecondCall(input: {
  firstPass2Ok: boolean;
  templateApply: boolean;
}): 'exemplars_or_done' | 'roi_crop' | 'edge_retry' {
  if (input.firstPass2Ok) return 'exemplars_or_done';
  if (input.templateApply) return 'roi_crop';
  return 'edge_retry';
}

export function sourceKindFromLane(lane: IngestLane): LayoutSourceKind | null {
  if (lane === 'PDF_TEXT') return 'PDF_TEXT_LAYER';
  if (lane === 'VISION' || lane === 'PDF_SCAN') return 'ROI_CROP';
  return null;
}

export function collectFieldBoxes(extracted: ExtractedInvoice): Record<string, TemplateFieldBox> {
  const boxes: Record<string, TemplateFieldBox> = {};
  const take = (key: string, box: ExtractedInvoice['vendorName']['boundingBox']) => {
    if (!box) return;
    boxes[key] = { x: box.x, y: box.y, width: box.width, height: box.height };
  };
  take('vendorName', extracted.vendorName.boundingBox);
  take('invoiceDate', extracted.invoiceDate.boundingBox);
  take('totalAmount', extracted.totalAmount.boundingBox);
  take('invoiceNumber', extracted.invoiceNumber?.boundingBox);
  return boxes;
}

export function unionFieldBoxes(
  boxes: Record<string, TemplateFieldBox>,
): TemplateFieldBox | null {
  const values = Object.values(boxes);
  if (values.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of values) {
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= 0 || height <= 0) return null;
  return { x: minX, y: minY, width, height };
}

export function suggestAnchors(extracted: ExtractedInvoice): string[] {
  const anchors: string[] = [];
  if (extracted.documentType?.value === 'TAX_INVOICE') anchors.push('TAX INVOICE');
  if (extracted.documentType?.value === 'BILL_OF_SUPPLY') anchors.push('BILL OF SUPPLY');
  if (extracted.vendorGstin?.value) anchors.push(extracted.vendorGstin.value);
  const vendorBits = extracted.vendorName.value
    .split(/\s+/)
    .map((bit) => bit.replace(/[^A-Za-z0-9]/g, ''))
    .filter((bit) => bit.length >= 4)
    .slice(0, 2);
  anchors.push(...vendorBits);
  return [...new Set(anchors.map((a) => a.trim()).filter((a) => a.length >= 3))];
}

export function layoutCandidateFromApproved(extracted: ExtractedInvoice): {
  vendorGstin: string | null;
  vendorName: string;
  layoutFingerprint: string;
  anchorKeywords: string[];
  fieldBoundingBoxes: Record<string, TemplateFieldBox>;
  sourceKind: LayoutSourceKind;
} | null {
  const kind = extracted.ingestLane ? sourceKindFromLane(extracted.ingestLane) : null;
  if (!kind) return null;
  const anchors = suggestAnchors(extracted);
  if (anchors.length < TEMPLATE_MIN_ANCHOR_MATCHES) return null;
  const boxes = collectFieldBoxes(extracted);
  if (kind === 'ROI_CROP' && Object.keys(boxes).length === 0) return null;
  return {
    vendorGstin: extracted.vendorGstin?.value ?? null,
    vendorName: extracted.vendorName.value,
    layoutFingerprint: layoutFingerprint(anchors),
    anchorKeywords: anchors,
    fieldBoundingBoxes: boxes,
    sourceKind: kind,
  };
}
