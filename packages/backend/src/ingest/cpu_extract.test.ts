import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { formatInr, withInvariantFallback } from '@gwen/shared';
import { detectDocumentType, extractInvoiceDate, parseIndianAmount, toIsoDate } from './cpu_fields.js';
import { decidePdfLane, type PdfPageInspect } from './pdf_lane.js';
import { groupItemsIntoTableRows, mapPlainTextToExtractedInvoice } from './pdf_text.js';
import { extractCsv, extractXlsx, looksLikeCsv, mapGridToExtractedInvoice } from './spreadsheet.js';

const SAMPLE = `TAX INVOICE
Sharma Logistics Pvt Ltd
GSTIN: 27AABCS1234A1Z5
Buyer GSTIN: 29AAACR5055K1Z7
Invoice No: 2026-27/PUR/0142
Date: 26/08/2026
Taxable Value  1,00,000.00
CGST  5,580.00
SGST  5,580.00
Grand Total  1,11,160.00
`;

function pdfPage(partial: Partial<PdfPageInspect> & Pick<PdfPageInspect, 'charCount' | 'text'>): PdfPageInspect {
  return { largestImage: null, textItems: [], tableRows: [], ...partial };
}

describe('PDF CPU mapping', () => {
  it('maps labeled fields without inventing a GST rate', () => {
    const extracted = mapPlainTextToExtractedInvoice(SAMPLE);
    assert.equal(extracted.vendorName.value, 'Sharma Logistics Pvt Ltd');
    assert.equal(extracted.invoiceDate.value, '2026-08-26');
    assert.equal(extracted.totalAmount.value, 111160);
    assert.equal(extracted.documentType?.value, 'TAX_INVOICE');
    assert.equal(extracted.vendorGstin?.value, '27AABCS1234A1Z5');
    assert.equal(extracted.buyerGstin?.value, '29AAACR5055K1Z7');
    assert.equal(extracted.lineItems.length, 0);
    assert.equal(extracted.ingestLane, 'PDF_TEXT');
  });

  it('does not infer BILL_OF_SUPPLY from a zero-tax total', () => {
    const text = `TAX INVOICE
Satish Traders
Date: 01/04/2026
Grand Total  1,000.00
`;
    const extracted = mapPlainTextToExtractedInvoice(text);
    assert.equal(extracted.documentType?.value, 'TAX_INVOICE');
    assert.notEqual(extracted.documentType?.value, 'BILL_OF_SUPPLY');
  });

  it('maps table row groups into line items without a GST constant', () => {
    const extracted = mapPlainTextToExtractedInvoice(SAMPLE, {
      tableRows: [
        ['Item', 'Qty', 'Rate', 'Amount', 'GST %'],
        ['Freight', '2', '1000', '2000', '18'],
      ],
    });
    assert.equal(extracted.lineItems.length, 1);
    assert.equal(extracted.lineItems[0].quantity.value, 2);
    assert.equal(extracted.lineItems[0].unitPrice.value, 1000);
    assert.equal(extracted.lineItems[0].taxRate.value, 18);
  });

  it('reads BILL OF SUPPLY only when those words are on the page', () => {
    assert.equal(detectDocumentType('BILL OF SUPPLY\nVendor')?.value, 'BILL_OF_SUPPLY');
    assert.equal(detectDocumentType('zero tax composition dealer'), undefined);
  });
});

describe('PDF lane decision (page cap + text floor)', () => {
  it('rejects over PDF_MAX_PAGES before treating pages as digital', () => {
    const decision = decidePdfLane(
      { pageCount: 21, pages: [] },
      { minChars: 50, maxPages: 20 },
    );
    assert.equal(decision.kind, 'too_many_pages');
  });

  it('does not treat a thin text layer as born-digital', () => {
    const decision = decidePdfLane(
      {
        pageCount: 1,
        pages: [pdfPage({ charCount: 12, text: 'Page 1' })],
      },
      { minChars: 50, maxPages: 20 },
    );
    assert.equal(decision.kind, 'hitl');
  });

  it('routes a thin page with an embedded image to PDF_SCAN, not PDF_TEXT', () => {
    const decision = decidePdfLane(
      {
        pageCount: 1,
        pages: [
          pdfPage({
            charCount: 12,
            text: 'Page 1',
            largestImage: { buffer: Buffer.from('fake-jpeg'), pixels: 1000 },
          }),
        ],
      },
      { minChars: 50, maxPages: 20 },
    );
    assert.equal(decision.kind, 'pdf_scan');
  });

  it('keeps the W17 text-only walk free of embedded-image pulls', () => {
    const src = readFileSync(fileURLToPath(new URL('./pdf_text.ts', import.meta.url)), 'utf8');
    const start = src.indexOf('export async function extractPdfTextPages');
    assert.ok(start >= 0);
    const comment = src.slice(Math.max(0, start - 280), start);
    assert.match(comment, /Never pulls embedded images/);
    const body = src.slice(start, src.indexOf('async function pageTextLayer'));
    assert.equal(body.includes('largestEmbeddedImage'), false);
  });

  it('routes pages over the char floor to PDF_TEXT', () => {
    const decision = decidePdfLane(
      {
        pageCount: 1,
        pages: [pdfPage({ charCount: 80, text: SAMPLE })],
      },
      { minChars: 50, maxPages: 20 },
    );
    assert.equal(decision.kind, 'pdf_text');
  });
});

describe('spreadsheet CPU mapping', () => {
  it('uses cached formula results and does not evaluate formulas', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Invoice');
    sheet.getCell('A1').value = 'Vendor';
    sheet.getCell('B1').value = 'Sharma Logistics';
    sheet.getCell('A2').value = 'Date';
    sheet.getCell('B2').value = '26/08/2026';
    sheet.getCell('A3').value = 'Grand Total';
    sheet.getCell('B3').value = { formula: 'A10*0.18', result: 111160 };
    const buf = Buffer.from(await workbook.xlsx.writeBuffer());
    const extracted = await extractXlsx(buf);
    assert.equal(extracted.totalAmount.value, 111160);
    assert.equal(extracted.ingestLane, 'XLSX');
  });

  it('refuses a formula with no cached result as a stored total', () => {
    assert.throws(
      () =>
        mapGridToExtractedInvoice(
          [
            ['Vendor', 'Sharma Logistics'],
            ['Date', '26/08/2026'],
            ['Grand Total', null],
          ],
          'XLSX',
        ),
      /observed total/,
    );
  });

  it('parses csv rows the same way as a sheet grid', () => {
    const csv = Buffer.from(
      'Vendor,Sharma Logistics\nDate,26/08/2026\nGrand Total,"1,11,160.00"\n',
      'utf8',
    );
    const extracted = extractCsv(csv);
    assert.equal(extracted.totalAmount.value, 111160);
    assert.equal(extracted.ingestLane, 'CSV');
  });

  it('parses a Tally month-name date from a csv cell', () => {
    const csv = Buffer.from(
      'Vendor,Sharma Logistics\nDate,27-Aug-26\nGrand Total,"1,11,160.00"\n',
      'utf8',
    );
    const extracted = extractCsv(csv);
    assert.equal(extracted.invoiceDate.value, '2026-08-27');
  });

  it('detects csv from bytes, not from a file name', () => {
    assert.equal(looksLikeCsv(Buffer.from('a,b\n1,2\n3,4\n')), true);
    assert.equal(looksLikeCsv(Buffer.from('%PDF-1.7\n')), false);
  });
});

describe('Ferb number invariance Pass 2', () => {
  it('appends dropped rupee amounts and invoice numbers onto the fallback', () => {
    const amount = formatInr(111160);
    const source = `Sharma Logistics ${amount} 2026-27/PUR/0142`;
    const output = 'Bhai Sharma ka bill ready hai';
    const fallback = `Bhai, Sharma Logistics ka ${amount} ka bill confirm ke liye ready hai.`;
    const result = withInvariantFallback(source, output, fallback);
    assert.ok(result.includes(amount));
    assert.ok(result.includes('2026') || result.includes('0142') || result.includes('27'));
  });
});

describe('ingest source does not hardcode GST 18%', () => {
  it('cpu ingest files have no GST constant', () => {
    const files = ['cpu_fields.ts', 'pdf_text.ts', 'spreadsheet.ts', 'mime_router.ts', 'pdf_lane.ts'];
    for (const name of files) {
      const src = readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), 'utf8');
      assert.equal(src.includes('const GST'), false, name);
      assert.equal(src.includes('0.18'), false, name);
    }
  });

  it('Grey does not import spreadsheet parsers', () => {
    const grey = readFileSync(fileURLToPath(new URL('../agents/grey_coder.ts', import.meta.url)), 'utf8');
    assert.equal(grey.includes('exceljs'), false);
    assert.equal(grey.includes('csv-parse'), false);
    assert.equal(grey.includes('spreadsheet'), false);
  });
});

describe('parseIndianAmount', () => {
  it('accepts Indian grouping', () => {
    assert.equal(parseIndianAmount('1,11,160.00'), 111160);
    assert.equal(parseIndianAmount('₹4,500.00'), 4500);
  });
});

describe('CPU invoice dates (Tally month names)', () => {
  it('maps 27-Aug-26 to 2026-08-27 without guessing today', () => {
    assert.equal(toIsoDate('27-Aug-26'), '2026-08-27');
    assert.equal(toIsoDate('27-Aug-2026'), '2026-08-27');
    assert.equal(toIsoDate('27 Aug 2026'), '2026-08-27');
    assert.equal(toIsoDate('27th August 2026'), '2026-08-27');
    assert.equal(toIsoDate('Aug 27, 2026'), '2026-08-27');
    assert.equal(toIsoDate('27 - Aug - 26'), '2026-08-27');
    assert.equal(toIsoDate('26/08/2026'), '2026-08-26');
    assert.equal(toIsoDate('2026-08-26'), '2026-08-26');
  });

  it('rejects a month name that is not a month, and impossible days', () => {
    assert.equal(toIsoDate('27-Item-26'), null);
    assert.equal(toIsoDate('32-Aug-26'), null);
    assert.equal(toIsoDate('31-Apr-26'), null);
  });

  it('reads Tally Dated / Date labels even when glyphs split', () => {
    assert.equal(extractInvoiceDate('Dated 27-Aug-26'), '2026-08-27');
    assert.equal(extractInvoiceDate('Date: 27-Aug-26'), '2026-08-27');
    assert.equal(extractInvoiceDate('Date:\n27 - Aug - 26'), '2026-08-27');
    assert.equal(
      extractInvoiceDate('Invoice No. 721 Dated 27-Aug-26 GSTIN: 33AABCS1234A1Z5'),
      '2026-08-27',
    );
  });

  it('does not treat a GSTIN prefix as a date', () => {
    assert.equal(extractInvoiceDate('GSTIN: 27AABCS1234A1Z5\nDate: 27-Aug-26'), '2026-08-27');
  });

  it('maps a Vardhaman-style header through PDF CPU extract', () => {
    const text = `TAX INVOICE
Vardhaman Gift N Novelty
GSTIN: 33AABCS1234A1Z5
Buyer GSTIN: 29AAACR5055K1Z7
Invoice No: 721
Dated 27-Aug-26
Grand Total  77,945.00
`;
    const extracted = mapPlainTextToExtractedInvoice(text);
    assert.equal(extracted.invoiceDate.value, '2026-08-27');
    assert.equal(extracted.vendorName.value, 'Vardhaman Gift N Novelty');
    assert.equal(extracted.totalAmount.value, 77945);
  });
});

describe('PDF table row grouping', () => {
  it('clusters glyphs on the same Y into one row, left to right', () => {
    const rows = groupItemsIntoTableRows([
      { str: 'Qty', x: 10, y: 100, width: 20, height: 10 },
      { str: 'Rate', x: 40, y: 101, width: 20, height: 10 },
      { str: '2', x: 10, y: 80, width: 10, height: 10 },
      { str: '1000', x: 40, y: 79, width: 20, height: 10 },
    ]);
    assert.deepEqual(rows[0], ['Qty', 'Rate']);
    assert.deepEqual(rows[1], ['2', '1000']);
  });
});
