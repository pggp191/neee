import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  EXEMPLAR_MAX_AGE_DAYS,
  LEDGER_RECALL_LIMIT,
  LEDGER_RECALL_MIN_COSINE,
  STARK_EXEMPLAR_CAP,
  type ExtractedInvoice,
  type InjectedExemplar,
  type LedgerSuggestion,
} from '@gwen/shared';
import { BenVaultAgent } from '../agents/ben_vault.js';
import { INFORMED_STARK_USER_PROMPT } from '../agents/stark_vision.js';
import { pickExtractedAfterInformed, shouldAttemptInformedVl } from '../ingest/w1_image.js';
import type { W1Parsed } from '../ingest/w1_common.js';
import {
  decideLedgerEmbed,
  filterLedgerSuggestions,
  LEDGER_KNN_SELECT,
  ledgerSourceText,
} from './embeddings.js';
import {
  detectExemplarEcho,
  EXEMPLAR_STORAGE_DIR,
  isProtectedExemplarPath,
  isSafeExemplarCropPath,
  selectExemplarsForPrompt,
} from './exemplars.js';
import { boxToExtractRegion } from '../utils/image_preprocessor.js';

const here = dirname(fileURLToPath(import.meta.url));
const MH = '27AABCS1234A1Z5';
const KA = '29AAACR5055K1Z7';

function taxInvoice(overrides: Partial<ExtractedInvoice> = {}): ExtractedInvoice {
  return {
    vendorName: { value: 'Sharma Logistics', confidence: 1 },
    documentType: { value: 'TAX_INVOICE', confidence: 1 },
    vendorGstin: { value: MH, confidence: 1 },
    buyerGstin: { value: KA, confidence: 1 },
    invoiceDate: { value: '2026-08-26', confidence: 1 },
    totalAmount: { value: 2360, confidence: 1 },
    currency: { value: 'INR', confidence: 1 },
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

function exemplar(overrides: Partial<InjectedExemplar> = {}): InjectedExemplar {
  return {
    field: 'totalAmount',
    value: '2360',
    cropImagePath: join(EXEMPLAR_STORAGE_DIR, 'a.jpg'),
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  };
}

function parsed(extracted: ExtractedInvoice): W1Parsed {
  return {
    ok: true,
    extracted,
    overallConfidence: 1,
    computed: BenVaultAgent.recomputeTotals(extracted),
  };
}

describe('W12 exemplar echo', () => {
  it('flags a low-confidence copy of an injected value', () => {
    const echo = detectExemplarEcho(
      taxInvoice({ totalAmount: { value: 2360, confidence: 0.74 } }),
      [exemplar()],
    );
    assert.equal(echo.echoed, true);
    assert.equal(echo.field, 'totalAmount');
  });

  it('allows a high-confidence match to the same value', () => {
    const echo = detectExemplarEcho(
      taxInvoice({ totalAmount: { value: 2360, confidence: 0.8 } }),
      [exemplar()],
    );
    assert.equal(echo.echoed, false);
  });

  it('does not flag a different extracted value', () => {
    const echo = detectExemplarEcho(
      taxInvoice({ totalAmount: { value: 2360, confidence: 0.5 } }),
      [exemplar({ value: '9999' })],
    );
    assert.equal(echo.echoed, false);
  });
});

describe('W12 exemplar cap and crop math', () => {
  it('injects at most 2 crops and prefers historically weakest fields', () => {
    assert.equal(STARK_EXEMPLAR_CAP, 2);
    const rows = [
      exemplar({ field: 'vendorName', value: 'A', cropImagePath: 'a.jpg', createdAt: new Date('2026-01-01') }),
      exemplar({ field: 'vendorName', value: 'B', cropImagePath: 'b.jpg', createdAt: new Date('2026-08-01') }),
      exemplar({ field: 'vendorName', value: 'C', cropImagePath: 'c.jpg', createdAt: new Date('2026-09-01') }),
      exemplar({
        field: 'invoiceNumber',
        value: '1',
        cropImagePath: 'd.jpg',
        createdAt: new Date('2026-09-02'),
      }),
      exemplar({
        field: 'invoiceDate',
        value: '2026-08-26',
        cropImagePath: 'e.jpg',
        createdAt: new Date('2026-09-03'),
      }),
    ];
    const picked = selectExemplarsForPrompt(rows);
    assert.equal(picked.length, 2);
    assert.equal(picked[0]?.field, 'vendorName');
    assert.equal(picked[0]?.value, 'C');
    assert.equal(picked[1]?.field, 'invoiceDate');
  });

  it('converts milli boxes and rejects empty or out-of-bounds crops', () => {
    assert.deepEqual(boxToExtractRegion({ x: 0, y: 0, width: 500, height: 500, unit: 'milli' }, 200, 100), {
      left: 0,
      top: 0,
      width: 100,
      height: 50,
    });
    assert.equal(
      boxToExtractRegion({ x: 1000, y: 0, width: 10, height: 10, unit: 'milli' }, 100, 100),
      null,
    );
    assert.deepEqual(boxToExtractRegion({ x: 10, y: 10, width: 20, height: 20, unit: 'px' }, 100, 100), {
      left: 10,
      top: 10,
      width: 20,
      height: 20,
    });
  });

  it('protects referenced exemplar paths and refuses traversal', () => {
    const crop = join(EXEMPLAR_STORAGE_DIR, 'keep.jpg');
    assert.equal(isProtectedExemplarPath(crop, [crop]), true);
    assert.equal(isProtectedExemplarPath(join(EXEMPLAR_STORAGE_DIR, 'other.jpg'), [crop]), false);
    assert.equal(isSafeExemplarCropPath(join(EXEMPLAR_STORAGE_DIR, 'keep.jpg')), true);
    assert.equal(isSafeExemplarCropPath(join(EXEMPLAR_STORAGE_DIR, '..', 'documents', 'x.jpg')), false);
  });
});

describe('W12 informed VL budget', () => {
  it('skips informed VL after the resolution retry so the budget stays at 2 calls', () => {
    assert.equal(
      shouldAttemptInformedVl({ blindPass2Ok: true, usedResolutionRetry: true, cropCount: 2 }),
      false,
    );
    assert.equal(
      shouldAttemptInformedVl({ blindPass2Ok: true, usedResolutionRetry: false, cropCount: 2 }),
      true,
    );
    assert.equal(
      shouldAttemptInformedVl({ blindPass2Ok: true, usedResolutionRetry: false, cropCount: 0 }),
      false,
    );
  });

  it('keeps the blind extract on echo or informed Pass 2 failure', () => {
    const blind = parsed(taxInvoice({ vendorName: { value: 'Sharma Logistics', confidence: 0.9 } }));
    const informedOk = parsed(taxInvoice({ vendorName: { value: 'Echoed Vendor', confidence: 0.4 } }));
    assert.equal(pickExtractedAfterInformed({ blind, informed: informedOk, echoed: true }).chosen, 'blind');
    assert.equal(
      pickExtractedAfterInformed({
        blind,
        informed: { ok: false, reason: 'Arithmetic Mismatch' },
        echoed: false,
      }).chosen,
      'blind',
    );
    assert.equal(pickExtractedAfterInformed({ blind, informed: informedOk, echoed: false }).chosen, 'informed');
  });

  it('labels crop images as style references and never interpolates verified amounts', () => {
    assert.match(INFORMED_STARK_USER_PROMPT, /STYLE references/i);
    assert.equal(INFORMED_STARK_USER_PROMPT.includes('${'), false);
    const stark = readFileSync(join(here, '../agents/stark_vision.ts'), 'utf8');
    assert.equal(stark.includes('exemplar.value'), false);
    assert.match(stark, /STARK_EXEMPLAR_CAP/);
  });
});

describe('W12 ledger recall', () => {
  it('hides neighbours below 0.80 and caps at 3', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const row = (score: number, name: string): LedgerSuggestion => ({
      ledgerName: name,
      vendorName: 'Sharma Logistics',
      invoiceId: id,
      score,
    });
    const hidden = filterLedgerSuggestions([row(0.79, 'Too weak')]);
    assert.equal(hidden.length, 0);
    const capped = filterLedgerSuggestions([
      row(0.91, 'A'),
      row(0.9, 'B'),
      row(0.85, 'C'),
      row(0.84, 'D'),
    ]);
    assert.equal(capped.length, LEDGER_RECALL_LIMIT);
    assert.equal(capped[0]?.ledgerName, 'A');
    assert.equal(capped.some((item) => item.ledgerName === 'D'), false);
  });

  it('embeds only after approve and only when a ledger matched', () => {
    assert.equal(decideLedgerEmbed({ invoiceStatus: 'rejected', matched: true }), 'skip_not_approved');
    assert.equal(decideLedgerEmbed({ invoiceStatus: 'pending', matched: true }), 'skip_not_approved');
    assert.equal(decideLedgerEmbed({ invoiceStatus: 'approved', matched: false }), 'skip_no_chosen_ledger');
    assert.equal(decideLedgerEmbed({ invoiceStatus: 'approved', matched: true }), 'embed');
  });

  it('builds source text from vendor plus line descriptions', () => {
    const text = ledgerSourceText('Sharma Logistics', taxInvoice());
    assert.match(text, /vendor:Sharma Logistics/);
    assert.match(text, /Freight/);
  });

  it('runs ledger k-NN in Postgres with LIMIT 3, not a Node table scan', () => {
    assert.match(LEDGER_KNN_SELECT, /ledger_embeddings/);
    assert.match(LEDGER_KNN_SELECT, new RegExp(`LIMIT ${LEDGER_RECALL_LIMIT}`));
    assert.match(LEDGER_KNN_SELECT, new RegExp(String(LEDGER_RECALL_MIN_COSINE)));
    const embeddings = readFileSync(join(here, 'embeddings.ts'), 'utf8');
    assert.equal(embeddings.includes('db.select().from(ledgerEmbeddings)'), false);
    assert.equal(embeddings.includes('cosineSimilarity'), false);
    assert.match(embeddings, /getEmbedder/);
    assert.equal(embeddings.includes('WEAK_AI_ENABLED'), false);
  });
});

describe('W12 wiring: approve writes memory, reject does not, no Tally', () => {
  it('keeps the 90-day window on Postgres NOW()', () => {
    const src = readFileSync(join(here, 'exemplars.ts'), 'utf8');
    assert.match(src, /EXEMPLAR_MAX_AGE_DAYS/);
    assert.equal(EXEMPLAR_MAX_AGE_DAYS, 90);
    assert.match(src, /NOW\(\)/);
    assert.match(src, /interval '1 day'/);
  });

  it('hooks approve after the status transaction and never from reject', () => {
    const server = readFileSync(join(here, '../server.ts'), 'utf8');
    const telegram = readFileSync(join(here, '../webhooks/telegram.ts'), 'utf8');
    const hook = readFileSync(join(here, 'after_approve.ts'), 'utf8');
    const w1 = readFileSync(join(here, '../ingest/w1_image.ts'), 'utf8');
    assert.match(server, /afterInvoiceApproved/);
    assert.match(server, /ledger-suggestions/);
    assert.match(server, /requireInvoiceScope/);
    assert.equal(server.includes('TALLY_SYNC_VOUCHER'), false);
    assert.equal(server.includes('TALLY_PULL_MASTERS'), false);
    const rejectBlock = server.split('/api/invoices/:id/reject')[1]?.split('fastify.post')[0] ?? '';
    assert.equal(rejectBlock.includes('afterInvoiceApproved'), false);
    assert.match(telegram, /afterInvoiceApproved/);
    assert.match(telegram, /action === 'APPROVE'/);
    assert.match(hook, /persistHumanExemplarCrops/);
    assert.match(hook, /embedApprovedInvoice/);
    assert.match(hook, /persistInactiveLayoutTemplate/);
    assert.equal(hook.includes('TALLY_'), false);
    assert.equal(hook.includes('WHATSAPP_SEND'), false);
    assert.match(w1, /usedResolutionRetry/);
    assert.match(w1, /detectExemplarEcho/);
    assert.match(w1, /logExemplarEchoSuppressed/);
  });
});
