import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const outDir = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {

function pdfEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

type PdfRun = { x: number; y: number; text: string };

function buildDigitalPdf(runs: PdfRun[]): Buffer {
  const ops = ['BT', '/F1 12 Tf'];
  for (const run of runs) {
    ops.push(`1 0 0 1 ${run.x} ${run.y} Tm`);
    ops.push(`(${pdfEscape(run.text)}) Tj`);
  }
  ops.push('ET');
  const stream = ops.join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(body));
    body += object;
  }
  const xrefStart = Buffer.byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.concat([Buffer.from(body), Buffer.from(xref), Buffer.from(trailer)]);
}

const runs: PdfRun[] = [
  { x: 56, y: 740, text: 'TAX INVOICE' },
  { x: 56, y: 724, text: 'Sharma Logistics Pvt Ltd' },
  { x: 56, y: 708, text: 'GSTIN 27AABCS1234A1Z5' },
  { x: 56, y: 692, text: 'Buyer GSTIN 27AAACR5055K1Z7' },
  { x: 56, y: 676, text: 'Invoice No 2026-27/PUR/0142' },
  { x: 56, y: 660, text: 'Date 26/08/2026' },
  { x: 56, y: 628, text: 'Item' },
  { x: 140, y: 628, text: 'Qty' },
  { x: 190, y: 628, text: 'Rate' },
  { x: 260, y: 628, text: 'Amount' },
  { x: 340, y: 628, text: 'GST %' },
  { x: 56, y: 612, text: 'Freight' },
  { x: 140, y: 612, text: '2' },
  { x: 190, y: 612, text: '50000' },
  { x: 260, y: 612, text: '100000' },
  { x: 340, y: 612, text: '18' },
  { x: 56, y: 580, text: 'Grand Total 1,18,000.00' },
];

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'live_matrix_invoice.pdf'), buildDigitalPdf(runs));

const workbook = new ExcelJS.Workbook();
const sheet = workbook.addWorksheet('Invoice');
sheet.getCell('A1').value = 'Vendor';
sheet.getCell('B1').value = 'Sharma Logistics Pvt Ltd';
sheet.getCell('A2').value = 'Date';
sheet.getCell('B2').value = '26/08/2026';
sheet.getCell('A3').value = 'Invoice No';
sheet.getCell('B3').value = '2026-27/PUR/0142';
sheet.getCell('A4').value = 'TAX INVOICE';
sheet.getCell('A5').value = 'Vendor GSTIN';
sheet.getCell('B5').value = '27AABCS1234A1Z5';
sheet.getCell('A6').value = 'Buyer GSTIN';
sheet.getCell('B6').value = '27AAACR5055K1Z7';
sheet.getCell('A8').value = 'Item';
sheet.getCell('B8').value = 'Qty';
sheet.getCell('C8').value = 'Rate';
sheet.getCell('D8').value = 'Amount';
sheet.getCell('E8').value = 'GST %';
sheet.getCell('A9').value = 'Freight';
sheet.getCell('B9').value = 2;
sheet.getCell('C9').value = 50000;
sheet.getCell('D9').value = 100000;
sheet.getCell('E9').value = 18;
sheet.getCell('A10').value = 'Grand Total';
sheet.getCell('B10').value = { formula: 'B9*C9*(1+E9/100)', result: 118000 };
await workbook.xlsx.writeFile(join(outDir, 'live_matrix_invoice.xlsx'));

writeFileSync(
  join(outDir, 'live_matrix_invoice.csv'),
  [
    'Vendor,Sharma Logistics Pvt Ltd',
    'Date,26/08/2026',
    'Invoice No,2026-27/PUR/0142',
    'TAX INVOICE',
    'Vendor GSTIN,27AABCS1234A1Z5',
    'Buyer GSTIN,27AAACR5055K1Z7',
    'Item,Qty,Rate,Amount,GST %',
    'Freight,2,50000,100000,18',
    'Grand Total,118000',
    '',
  ].join('\n'),
  'utf8',
);

console.log('wrote live_matrix pdf/xlsx/csv');
}

void main();
