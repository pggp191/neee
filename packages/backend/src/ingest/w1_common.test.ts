import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ExtractedInvoice } from '@gwen/shared';
import { pass2Extracted } from './w1_common.js';
import { BenVaultAgent } from '../agents/ben_vault.js';
import { prepareInvoiceApproval } from '../invoices/approve_gate.js';
import { assertJsonbObject } from '../utils/jsonb.js';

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

describe('pass2Extracted persist gate', () => {
  it('accepts a TAX_INVOICE whose Ben grand total is within Rs 0.50', () => {
    const result = pass2Extracted(taxInvoice());
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.computed.grandTotal, 2360);
      assert.equal(result.computed.taxType, 'INTER_STATE');
      assert.equal(result.computed.igstAmount, 360);
      assert.equal(result.computed.hitlReason, undefined);
    }
  });

  it('fails when Ben sets UNKNOWN_TAX_TYPE instead of staging OCR totals', () => {
    const result = pass2Extracted(
      taxInvoice({ vendorGstin: undefined, buyerGstin: undefined }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /UNKNOWN_TAX_TYPE/);
      assert.equal(result.extracted?.vendorName.value, 'Sharma Logistics');
    }
  });

  it('fails when line items are missing', () => {
    const result = pass2Extracted(taxInvoice({ lineItems: [] }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /MISSING_LINE_ITEMS/);
    }
  });

  it('fails zero-tax TAX_INVOICE rather than treating it as a Bill of Supply', () => {
    const result = pass2Extracted(
      taxInvoice({
        totalAmount: { value: 2000, confidence: 1 },
        lineItems: [
          {
            description: { value: 'Freight', confidence: 1 },
            quantity: { value: 2, confidence: 1 },
            unitPrice: { value: 1000, confidence: 1 },
            taxRate: { value: 0, confidence: 1 },
            totalAmount: { value: 2000, confidence: 1 },
          },
        ],
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /ZERO_TAX_NOT_BILL_OF_SUPPLY/);
    }
  });

  it('fails when observed total differs from Ben by more than Rs 0.50', () => {
    const result = pass2Extracted(
      taxInvoice({ totalAmount: { value: 9999, confidence: 1 } }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.reason, /Arithmetic Mismatch/);
    }
  });
});

describe('prepareInvoiceApproval', () => {
  it('refuses approve when GSTINs are missing', () => {
    const prepared = prepareInvoiceApproval(
      taxInvoice({ vendorGstin: undefined, buyerGstin: undefined }),
    );
    assert.equal(prepared.ok, false);
  });

  it('recomputes after a human supplies GSTINs', () => {
    const prepared = prepareInvoiceApproval(
      taxInvoice({ vendorGstin: undefined, buyerGstin: undefined, totalAmount: { value: 2360, confidence: 1 } }),
      {
        expectedUpdatedAt: '2026-08-26T00:00:00.000Z',
        vendorGstin: MH,
        buyerGstin: KA,
      },
    );
    assert.equal(prepared.ok, true);
    if (prepared.ok) {
      assert.equal(prepared.computed.grandTotal, 2360);
      assert.equal(prepared.computed.taxType, 'INTER_STATE');
    }
  });

  it('refuses a human total that does not match Ben', () => {
    const prepared = prepareInvoiceApproval(taxInvoice(), {
      expectedUpdatedAt: '2026-08-26T00:00:00.000Z',
      totalAmount: 10,
    });
    assert.equal(prepared.ok, false);
    if (!prepared.ok) {
      assert.match(prepared.reason, /Arithmetic Mismatch/);
    }
  });
});

describe('Tally voucher XML', () => {
  it('emits VOUCHERKEY, matched ledger name, and IGST duty lines', () => {
    const computed = BenVaultAgent.recomputeTotals(taxInvoice());
    const xml = BenVaultAgent.buildTallyVoucherXml({
      invoiceId: '11111111-1111-4111-8111-111111111111',
      voucherType: 'Purchase',
      ledgerName: 'Sharma Logistics',
      amount: computed.grandTotal,
      date: '2026-08-26',
      narration: 'Imported Inv #1',
      voucherKey: '11111111-1111-4111-8111-111111111111',
      voucherNumber: '2026-27/PUR/0142',
      financialYear: '2026-27',
      lineItems: BenVaultAgent.buildPurchaseTaxLines(computed, {
        purchase: 'Purchase Account',
        cgst: 'CGST',
        sgst: 'SGST',
        igst: 'IGST',
      }),
    });
    assert.match(xml, /<VOUCHERKEY>11111111-1111-4111-8111-111111111111<\/VOUCHERKEY>/);
    assert.match(xml, /<LEDGERNAME>Sharma Logistics<\/LEDGERNAME>/);
    assert.match(xml, /<LEDGERNAME>Purchase Account<\/LEDGERNAME>/);
    assert.match(xml, /<LEDGERNAME>IGST<\/LEDGERNAME>/);
    assert.doesNotMatch(xml, /Sundry Creditor/);
    assert.doesNotMatch(xml, /<LEDGERNAME>CGST<\/LEDGERNAME>/);
  });

  it('splits intra-state GST across CGST and SGST', () => {
    const computed = BenVaultAgent.recomputeTotals(
      taxInvoice({ buyerGstin: { value: '27AAACR5055K1Z7', confidence: 1 } }),
    );
    assert.equal(computed.taxType, 'INTRA_STATE');
    assert.equal(computed.cgstAmount, 180);
    assert.equal(computed.sgstAmount, 180);
    assert.equal(computed.igstAmount, 0);
  });

  it('XML-escapes an OCR vendor that contains &', () => {
    const computed = BenVaultAgent.recomputeTotals(taxInvoice());
    const xml = BenVaultAgent.buildTallyVoucherXml({
      invoiceId: '11111111-1111-4111-8111-111111111111',
      voucherType: 'Purchase',
      ledgerName: 'Sharma & Co',
      amount: computed.grandTotal,
      date: '2026-08-26',
      narration: 'Imported',
      voucherKey: '11111111-1111-4111-8111-111111111111',
      lineItems: [],
    });
    assert.match(xml, /<LEDGERNAME>Sharma &amp; Co<\/LEDGERNAME>/);
  });
});

describe('jsonb object guard', () => {
  it('rejects JSON.stringify wrappers', () => {
    assert.throws(
      () => assertJsonbObject(JSON.stringify({ jobId: 'x' }), 'metadata'),
      /double-encode/,
    );
    assert.doesNotThrow(() => assertJsonbObject({ jobId: 'x' }, 'metadata'));
  });
});
