import { readFile } from 'node:fs/promises';
import { inspectPdf, mapPlainTextToExtractedInvoice } from '../src/ingest/pdf_text.ts';
import { decidePdfLane } from '../src/ingest/pdf_lane.ts';
import { findHeaderRow, lineItemsFromGrid } from '../src/ingest/cpu_fields.ts';
import { BenVaultAgent } from '../src/agents/ben_vault.ts';

const path = process.argv[2];
if (!path) throw new Error('usage: dump_pdf_table.ts <pdf>');
const bytes = Buffer.from(await readFile(path));
const inspect = await inspectPdf(bytes, 20, 50);
const decision = decidePdfLane(inspect, { minChars: 50, maxPages: 20 });
console.log('pages', inspect.pageCount, 'decision', decision.kind);
for (const [i, page] of inspect.pages.entries()) {
  console.log('--- page', i, 'chars', page.charCount, 'rows', page.tableRows.length);
  page.tableRows.forEach((row, ri) => {
    console.log(String(ri).padStart(2, '0'), JSON.stringify(row));
  });
  const interesting = page.textItems.filter((item) =>
    /Description of|HSN\/SAC|^GST$|^Quantity$|^Rate$|^per$|Disc|Amount|TROPHY-GOLD-SILVER-372-A|OTHER CHARGES|12 Pcs|5 %|18 %|10,400/.test(
      item.str,
    ),
  );
  console.log(
    'XY page',
    i,
    JSON.stringify(
      interesting.map((item) => ({
        str: item.str,
        x: Number(item.x.toFixed(1)),
        y: Number(item.y.toFixed(1)),
        w: Number(item.width.toFixed(1)),
      })),
    ),
  );
}
if (decision.kind !== 'pdf_text') process.exit(0);
const header = findHeaderRow(decision.tableRows);
console.log('HEADER', JSON.stringify(header));
console.log('LINEITEMS', JSON.stringify(lineItemsFromGrid(decision.tableRows), null, 2));
try {
  const extracted = mapPlainTextToExtractedInvoice(decision.text, { tableRows: decision.tableRows });
  console.log(
    'vendor',
    extracted.vendorName.value,
    'date',
    extracted.invoiceDate.value,
    'total',
    extracted.totalAmount.value,
    'docType',
    extracted.documentType,
    'vendorGstin',
    extracted.vendorGstin?.value,
    'buyerGstin',
    extracted.buyerGstin?.value,
    'lines',
    extracted.lineItems.length,
  );
  console.log('BEN', BenVaultAgent.recomputeTotals(extracted));
} catch (err) {
  console.log('EXTRACT ERR', err instanceof Error ? err.message : err);
}
