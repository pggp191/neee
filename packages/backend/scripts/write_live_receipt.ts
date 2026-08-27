import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const out = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/fixtures/live_matrix_receipt.jpg');

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="1200" height="1600" xmlns="http://www.w3.org/2000/svg">
  <rect width="100%" height="100%" fill="#f4f1ea"/>
  <text x="80" y="120" font-size="48" font-family="Arial" fill="#111">TAX INVOICE</text>
  <text x="80" y="200" font-size="36" font-family="Arial" fill="#111">Sharma Logistics Pvt Ltd</text>
  <text x="80" y="260" font-size="28" font-family="Arial" fill="#111">GSTIN 27AABCS1234A1Z5</text>
  <text x="80" y="310" font-size="28" font-family="Arial" fill="#111">Buyer GSTIN 27AAACR5055K1Z7</text>
  <text x="80" y="380" font-size="28" font-family="Arial" fill="#111">Invoice No 2026-27/PUR/0142</text>
  <text x="80" y="430" font-size="28" font-family="Arial" fill="#111">Date 26/08/2026</text>
  <text x="80" y="520" font-size="28" font-family="Arial" fill="#111">Freight  2  50000  100000  GST 18%</text>
  <text x="80" y="620" font-size="36" font-family="Arial" fill="#111">Grand Total 118000.00</text>
</svg>`;

await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toFile(out);
console.log(`wrote ${out}`);
