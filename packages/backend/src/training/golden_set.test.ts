import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  GOLDEN_SET_MIN_SAMPLES,
  GOLDEN_SET_REQUIRED_KINDS,
  GoldenSampleSchema,
} from '@gwen/shared';
import { inspectGoldenJsonl, missingGoldenInspect } from './golden_set.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '../../../..');
const examplePath = join(repoRoot, 'scripts/fixtures/golden_set.example.jsonl');
const evalAdapter = readFileSync(join(repoRoot, 'scripts/eval_adapter.py'), 'utf8');
const trainAdapter = readFileSync(join(repoRoot, 'scripts/train_agent_adapter.py'), 'utf8');
const freezeScript = readFileSync(join(repoRoot, 'scripts/freeze_golden_set.py'), 'utf8');

function exampleText(): string {
  return readFileSync(examplePath, 'utf8');
}

function parseExampleRows(): unknown[] {
  return exampleText()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

function asRealRow(
  template: Record<string, unknown>,
  index: number,
  kind: (typeof GOLDEN_SET_REQUIRED_KINDS)[number],
  documentType: 'TAX_INVOICE' | 'BILL_OF_SUPPLY',
): unknown {
  const expected = { ...(template.expected as Record<string, unknown>) };
  return {
    ...template,
    id: `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, '0')}`,
    invoice_id: `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, '0')}`,
    fixture: false,
    kind,
    expected: {
      ...expected,
      documentType: { value: documentType, confidence: 1 },
    },
  };
}

describe('W8 golden set contract', () => {
  it('parses the committed example against GoldenSampleSchema', () => {
    const rows = parseExampleRows();
    assert.equal(rows.length, 5);
    for (const row of rows) {
      const parsed = GoldenSampleSchema.safeParse(row);
      assert.equal(parsed.success, true, JSON.stringify(parsed.success ? row : parsed.error.format()));
    }
  });

  it('covers required kinds plus BILL_OF_SUPPLY on the example', () => {
    const inspect = inspectGoldenJsonl(exampleText());
    assert.equal(inspect.parseOk, true);
    assert.equal(inspect.shapeReady, true);
    assert.equal(inspect.fixture, true);
    assert.equal(inspect.promoteReady, false);
    assert.equal(inspect.minCases, GOLDEN_SET_MIN_SAMPLES);
    for (const kind of GOLDEN_SET_REQUIRED_KINDS) {
      assert.equal(inspect.kinds.includes(kind), true, `missing kind ${kind}`);
    }
    assert.equal(
      inspect.blockers.some((row) => row.includes('fixture')),
      true,
    );
  });

  it('does not treat a missing file as promote-ready', () => {
    const inspect = missingGoldenInspect(50);
    assert.equal(inspect.loaded, false);
    assert.equal(inspect.promoteReady, false);
    assert.equal(inspect.shapeReady, false);
  });

  it('allows promote-ready only at 50 non-fixture labelled rows with a Bill of Supply', () => {
    const templates = parseExampleRows() as Record<string, unknown>[];
    const kinds = [...GOLDEN_SET_REQUIRED_KINDS];
    const rows: unknown[] = [];
    for (let index = 0; index < GOLDEN_SET_MIN_SAMPLES; index += 1) {
      const kind = kinds[index % kinds.length]!;
      const documentType = index === 0 ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
      rows.push(asRealRow(templates[0]!, index + 1, kind, documentType));
    }
    const inspect = inspectGoldenJsonl(rows.map((row) => JSON.stringify(row)).join('\n'));
    assert.equal(inspect.fixture, false);
    assert.equal(inspect.shapeReady, true);
    assert.equal(inspect.promoteReady, true);
    assert.deepEqual(inspect.blockers, []);
  });
});

describe('W8 offline scripts stay the promotion gate', () => {
  it('eval_adapter.py keeps deterministic thresholds and MODEL_PROMOTED', () => {
    assert.match(evalAdapter, /"schema_valid": 1\.00/);
    assert.match(evalAdapter, /"totalAmount": 0\.98/);
    assert.match(evalAdapter, /"invoiceDate": 0\.95/);
    assert.match(evalAdapter, /"vendorName": 0\.90/);
    assert.match(evalAdapter, /MODEL_PROMOTED/);
    assert.match(evalAdapter, /--check/);
    assert.match(evalAdapter, /--record-promotion/);
    assert.match(evalAdapter, /GOLDEN_SET_MIN_SAMPLES/);
    assert.match(evalAdapter, /inspect_golden/);
    assert.equal(evalAdapter.includes('TALLY_SYNC'), false);
    assert.equal(evalAdapter.includes('UPDATE invoices'), false);
    assert.equal(evalAdapter.includes('outbox_events'), false);
  });

  it('train_agent_adapter.py excludes golden ids and verified rows only', () => {
    assert.match(trainAdapter, /def golden_invoice_ids/);
    assert.match(trainAdapter, /is_verified_for_training = TRUE/);
    assert.match(trainAdapter, /skipped_golden/);
    assert.equal(trainAdapter.includes('TALLY_SYNC'), false);
    assert.equal(trainAdapter.includes('UPDATE invoices'), false);
  });

  it('freeze_golden_set.py never writes invoices, outbox, or Tally', () => {
    assert.match(freezeScript, /--from-example/);
    assert.match(freezeScript, /--from-verified/);
    assert.match(freezeScript, /is_verified_for_training = TRUE/);
    assert.equal(/UPDATE\s+invoices/i.test(freezeScript), false);
    assert.equal(/INSERT\s+INTO\s+invoices/i.test(freezeScript), false);
    assert.equal(/INSERT\s+INTO\s+outbox_events/i.test(freezeScript), false);
    assert.equal(/TALLY_SYNC/i.test(freezeScript), false);
  });
});
