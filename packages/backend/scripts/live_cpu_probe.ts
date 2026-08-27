import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectPdf, mapPlainTextToExtractedInvoice } from '../src/ingest/pdf_text.js';
import { decidePdfLane } from '../src/ingest/pdf_lane.js';
import { extractCsv, extractXlsx } from '../src/ingest/spreadsheet.js';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/fixtures');

async function timePdf(): Promise<Record<string, unknown>> {
  const pdfBytes = await readFile(join(fixtures, 'live_matrix_invoice.pdf'));
  const t0 = performance.now();
  const inspect = await inspectPdf(pdfBytes, 20, 50);
  const inspectMs = performance.now() - t0;
  const decision = decidePdfLane(inspect, { minChars: 50, maxPages: 20 });
  if (decision.kind !== 'pdf_text') {
    throw new Error(`expected pdf_text, got ${decision.kind}`);
  }
  const extracted = mapPlainTextToExtractedInvoice(decision.text, { tableRows: decision.tableRows });
  return {
    inspectMs: Number(inspectMs.toFixed(1)),
    decision: decision.kind,
    ingestLane: extracted.ingestLane,
    vendor: extracted.vendorName.value,
    lineItems: extracted.lineItems.length,
    qty: extracted.lineItems[0]?.quantity.value ?? null,
    rate: extracted.lineItems[0]?.unitPrice.value ?? null,
    taxRate: extracted.lineItems[0]?.taxRate.value ?? null,
    observedTotal: extracted.totalAmount.value,
    charCount: inspect.pages[0]?.charCount ?? 0,
    tableRowWidth: decision.tableRows.find((row) => row.includes('Qty'))?.length ?? 0,
  };
}

async function main(): Promise<void> {
  const pdfRuns = [];
  for (let i = 0; i < 3; i += 1) {
    pdfRuns.push(await timePdf());
  }
  console.log(JSON.stringify({ pdfRuns }));

  const xlsxStarted = performance.now();
  const xlsx = await extractXlsx(await readFile(join(fixtures, 'live_matrix_invoice.xlsx')));
  console.log(
    JSON.stringify({
      xlsx: {
        cpuMs: Number((performance.now() - xlsxStarted).toFixed(1)),
        ingestLane: xlsx.ingestLane,
        lineItems: xlsx.lineItems.length,
        observedTotal: xlsx.totalAmount.value,
        taxRate: xlsx.lineItems[0]?.taxRate.value ?? null,
        formulaCachedResultOnly: xlsx.totalAmount.value === 118000,
      },
    }),
  );

  const csvStarted = performance.now();
  const csv = extractCsv(await readFile(join(fixtures, 'live_matrix_invoice.csv')));
  console.log(
    JSON.stringify({
      csv: {
        cpuMs: Number((performance.now() - csvStarted).toFixed(1)),
        ingestLane: csv.ingestLane,
        lineItems: csv.lineItems.length,
        observedTotal: csv.totalAmount.value,
      },
    }),
  );
}

void main();
