import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ExtractedInvoiceSchema,
  GstinFieldSchema,
  InvoiceApproveRequestSchema,
  coerceOcrNumber,
  determineTaxType,
  normaliseGstin,
} from '@gwen/shared';

const MH = '27AABCS1234A1Z5';
const KA = '29AAACR5055K1Z7';

describe('GSTIN z.preprocess + determineTaxType', () => {
  it('trims and uppercases before the 15-character regex', () => {
    assert.equal(normaliseGstin(`  ${MH.toLowerCase()}  `), MH);
    assert.equal(GstinFieldSchema.parse(`  ${MH.toLowerCase()}  `), MH);
  });

  it('does not treat padded lowercase GSTINs as UNKNOWN when state codes match', () => {
    assert.equal(
      determineTaxType(` ${MH.toLowerCase()} `, `  ${MH.toLowerCase()}`),
      'INTRA_STATE',
    );
    assert.equal(determineTaxType(` ${MH.toLowerCase()} `, ` ${KA.toLowerCase()} `), 'INTER_STATE');
  });

  it('still returns UNKNOWN when either GSTIN is missing after trim', () => {
    assert.equal(determineTaxType('   ', MH), 'UNKNOWN');
    assert.equal(determineTaxType(undefined, KA), 'UNKNOWN');
  });

  it('normalises GSTIN fields on ExtractedInvoiceSchema parse', () => {
    const parsed = ExtractedInvoiceSchema.parse({
      vendorName: { value: 'Sharma Logistics', confidence: 1 },
      documentType: { value: 'TAX_INVOICE', confidence: 1 },
      vendorGstin: { value: ` ${MH.toLowerCase()} `, confidence: 0.9 },
      buyerGstin: { value: ` ${KA.toLowerCase()} `, confidence: 0.9 },
      invoiceDate: { value: '2026-08-26', confidence: 1 },
      totalAmount: { value: 2360, confidence: 1 },
      currency: { value: 'INR', confidence: 1 },
      lineItems: [],
    });
    assert.equal(parsed.vendorGstin?.value, MH);
    assert.equal(parsed.buyerGstin?.value, KA);
    assert.equal(determineTaxType(parsed.vendorGstin?.value, parsed.buyerGstin?.value), 'INTER_STATE');
  });

  it('accepts lowercase GSTINs on InvoiceApproveRequestSchema', () => {
    const parsed = InvoiceApproveRequestSchema.parse({
      expectedUpdatedAt: '2026-08-26T00:00:00.000Z',
      vendorGstin: ` ${MH.toLowerCase()} `,
      buyerGstin: ` ${KA.toLowerCase()} `,
    });
    assert.equal(parsed.vendorGstin, MH);
    assert.equal(parsed.buyerGstin, KA);
  });
});

describe('coerceOcrNumber (VL quoted amounts)', () => {
  it('parses quoted digits, Indian grouping, and a trailing percent', () => {
    assert.equal(coerceOcrNumber('2'), 2);
    assert.equal(coerceOcrNumber('1,18,000.00'), 118000);
    assert.equal(coerceOcrNumber('18%'), 18);
    assert.equal(coerceOcrNumber('₹ 4,500.00'), 4500);
  });

  it('leaves non-numeric strings for Zod to reject', () => {
    assert.equal(coerceOcrNumber('Freight'), 'Freight');
    assert.equal(coerceOcrNumber(''), '');
  });

  it('lets ExtractedInvoiceSchema accept VL JSON that quoted line amounts', () => {
    const parsed = ExtractedInvoiceSchema.parse({
      vendorName: { value: 'Sharma Logistics', confidence: '0.95' },
      documentType: { value: 'TAX_INVOICE', confidence: 1 },
      vendorGstin: { value: MH, confidence: 1 },
      buyerGstin: { value: KA, confidence: 1 },
      invoiceDate: { value: '2026-08-26', confidence: 1 },
      totalAmount: { value: '2,360.00', confidence: 1 },
      currency: { value: 'INR', confidence: 1 },
      lineItems: [
        {
          description: { value: 'Freight', confidence: 1 },
          quantity: { value: '2', confidence: 1 },
          unitPrice: { value: '1000', confidence: 1 },
          taxRate: { value: '18%', confidence: 1 },
          totalAmount: { value: '2360', confidence: 1 },
        },
      ],
    });
    assert.equal(parsed.lineItems[0]?.quantity.value, 2);
    assert.equal(parsed.lineItems[0]?.taxRate.value, 18);
    assert.equal(parsed.totalAmount.value, 2360);
    assert.equal(parsed.vendorName.confidence, 0.95);
  });
});
