import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import type { ExtractedInvoice } from '@gwen/shared';
import {
  TEMPLATE_MAX_FAILURES,
  TEMPLATE_MIN_ANCHOR_MATCHES,
  TEMPLATE_OUTCOME_WINDOW,
} from '@gwen/shared';
import {
  chooseVisionSecondCall,
  countAnchorHits,
  decideLayoutTemplateApply,
  layoutCandidateFromApproved,
  layoutFingerprint,
  pickMatchingTemplate,
  pushTemplateOutcome,
  shouldDisableTemplate,
  sourceKindFromLane,
  unionFieldBoxes,
  type LayoutTemplateRecord,
} from './templates.js';

const HERE = dirname(fileURLToPath(import.meta.url));

const MH = '27AABCS1234A1Z5';

function template(overrides: Partial<LayoutTemplateRecord> = {}): LayoutTemplateRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    vendorGstin: MH,
    vendorName: 'Sharma Logistics',
    layoutFingerprint: 'abcd',
    anchorKeywords: ['TAX INVOICE', MH],
    fieldBoundingBoxes: {
      vendorName: { x: 10, y: 10, width: 100, height: 40 },
      totalAmount: { x: 200, y: 800, width: 120, height: 40 },
    },
    sourceKind: 'ROI_CROP',
    isActive: true,
    ...overrides,
  };
}

function approvedExtract(overrides: Partial<ExtractedInvoice> = {}): ExtractedInvoice {
  return {
    vendorName: { value: 'Sharma Logistics', confidence: 1, boundingBox: { x: 10, y: 10, width: 100, height: 40 } },
    documentType: { value: 'TAX_INVOICE', confidence: 1 },
    vendorGstin: { value: MH, confidence: 1 },
    buyerGstin: { value: '29AAACR5055K1Z7', confidence: 1 },
    invoiceDate: { value: '2026-08-26', confidence: 1 },
    totalAmount: { value: 2360, confidence: 1, boundingBox: { x: 200, y: 800, width: 120, height: 40 } },
    currency: { value: 'INR', confidence: 1 },
    ingestLane: 'VISION',
    lineItems: [
      {
        description: { value: 'Freight', confidence: 1 },
        quantity: { value: 2, confidence: 1 },
        unitPrice: { value: 1000, confidence: 1 },
        taxRate: { value: 18, confidence: 1 },
        totalAmount: { value: 2360, confidence: 1 },
      },
    ],
    ...overrides,
  };
}

describe('layout templates (File 12 Tier 1D)', () => {
  it('never applies when TEMPLATE_MATCHING_ENABLED is false', () => {
    const decision = decideLayoutTemplateApply({
      enabled: false,
      template: template(),
      haystack: `TAX INVOICE ${MH} SHARMA LOGISTICS`,
      wantedKind: 'ROI_CROP',
    });
    assert.deepEqual(decision, { apply: false, reason: 'disabled_flag' });
    assert.equal(
      pickMatchingTemplate([template()], {
        enabled: false,
        haystack: `TAX INVOICE ${MH}`,
        wantedKind: 'ROI_CROP',
        vendorGstin: MH,
      }),
      null,
    );
  });

  it('needs at least two unique anchor hits', () => {
    assert.equal(TEMPLATE_MIN_ANCHOR_MATCHES, 2);
    assert.equal(countAnchorHits(`TAX INVOICE only`, ['TAX INVOICE', MH]), 1);
    assert.equal(
      decideLayoutTemplateApply({
        enabled: true,
        template: template(),
        haystack: 'TAX INVOICE',
        wantedKind: 'ROI_CROP',
      }).reason,
      'short_anchors',
    );
    assert.equal(
      decideLayoutTemplateApply({
        enabled: true,
        template: template(),
        haystack: `TAX INVOICE ${MH} SHARMA`,
        wantedKind: 'ROI_CROP',
      }).apply,
      true,
    );
  });

  it('disables after 3 misses in the last 20 uses', () => {
    assert.equal(TEMPLATE_OUTCOME_WINDOW, 20);
    assert.equal(TEMPLATE_MAX_FAILURES, 3);
    const almost = pushTemplateOutcome(
      Array.from({ length: 17 }, () => 'ok' as const).concat(['miss', 'miss']),
      'miss',
    );
    assert.equal(almost.filter((row) => row === 'miss').length, 3);
    assert.equal(shouldDisableTemplate(almost), true);
    assert.equal(shouldDisableTemplate(Array.from({ length: 20 }, () => 'ok' as const)), false);
    assert.equal(shouldDisableTemplate(['miss', 'miss']), false);
  });

  it('unions ROI boxes and will not match a PDF template on a photo haystack', () => {
    const union = unionFieldBoxes(template().fieldBoundingBoxes);
    assert.ok(union);
    assert.equal(union.x, 10);
    assert.equal(union.y, 10);
    assert.equal(union.width, 310);
    assert.equal(union.height, 830);
    assert.equal(
      decideLayoutTemplateApply({
        enabled: true,
        template: template({ sourceKind: 'PDF_TEXT_LAYER' }),
        haystack: `TAX INVOICE ${MH}`,
        wantedKind: 'ROI_CROP',
      }).reason,
      'kind_mismatch',
    );
  });

  it('ROI second VL replaces the higher-edge retry so the cap stays at two calls', () => {
    assert.equal(
      chooseVisionSecondCall({ firstPass2Ok: false, templateApply: true }),
      'roi_crop',
    );
    assert.equal(
      chooseVisionSecondCall({ firstPass2Ok: false, templateApply: false }),
      'edge_retry',
    );
    assert.equal(
      chooseVisionSecondCall({ firstPass2Ok: true, templateApply: true }),
      'exemplars_or_done',
    );
  });

  it('spreadsheets never get a layout template', () => {
    assert.equal(sourceKindFromLane('XLSX'), null);
    assert.equal(sourceKindFromLane('CSV'), null);
    assert.equal(sourceKindFromLane('PDF_TEXT'), 'PDF_TEXT_LAYER');
    assert.equal(sourceKindFromLane('VISION'), 'ROI_CROP');
    assert.equal(layoutCandidateFromApproved(approvedExtract({ ingestLane: 'XLSX' })), null);
  });

  it('new fingerprints stay a new row (hash of sorted anchors)', () => {
    const a = layoutFingerprint(['TAX INVOICE', MH]);
    const b = layoutFingerprint([MH, 'tax invoice']);
    const c = layoutFingerprint(['TAX INVOICE', 'DIFFERENT']);
    assert.equal(a, b);
    assert.notEqual(a, c);
    const candidate = layoutCandidateFromApproved(approvedExtract());
    assert.ok(candidate);
    assert.equal(candidate.sourceKind, 'ROI_CROP');
    assert.ok(candidate.anchorKeywords.length >= 2);
  });
});

describe('layout template wiring (source scan)', () => {
  it('does not load VL when a PDF text-layer extract misses, and never imports tesseract', () => {
    const mime = readFileSync(join(HERE, '../ingest/mime_router.ts'), 'utf8');
    const w1 = readFileSync(join(HERE, '../ingest/w1_image.ts'), 'utf8');
    const store = readFileSync(join(HERE, 'templates_store.ts'), 'utf8');
    const logic = readFileSync(join(HERE, 'templates.ts'), 'utf8');
    assert.match(mime, /Will not load VL/);
    assert.match(mime, /safeNoteLayoutTemplateOutcome/);
    assert.match(mime, /PDF_TEXT_LAYER/);
    assert.equal(mime.includes('tesseract'), false);
    assert.equal(logic.includes('tesseract'), false);
    const cpuFail = mime.split('W1_CPU_INTAKE_FAILED')[1]?.split('default:')[0] ?? '';
    assert.equal(cpuFail.includes('runVisionLane'), false);
    assert.equal(cpuFail.includes('StarkVision'), false);
    assert.match(w1, /tryAimedRoiRetry/);
    assert.match(w1, /chooseVisionSecondCall/);
    assert.match(w1, /STARK_IMAGE_RETRY_EDGE_PX/);
    assert.match(w1, /cropExemplarRegion/);
    assert.match(store, /isActive: false/);
    assert.match(store, /TEMPLATE_DISABLED/);
    assert.equal(store.includes('TALLY_'), false);
  });
});
