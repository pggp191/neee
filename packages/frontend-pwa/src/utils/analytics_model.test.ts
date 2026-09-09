import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatInr, resolveFinancialYear } from '@gwen/shared';
import type { LedgerInvoice } from '../api.js';
import {
  buildAnalyticsModel,
  defaultFinancialYear,
  fyKey,
  invoicesForFy,
} from './analytics_model.ts';

function row(partial: Partial<LedgerInvoice> & Pick<LedgerInvoice, 'id'>): LedgerInvoice {
  return {
    imagePath: '',
    vendorName: 'Sharma Logistics',
    vendorGstin: '27AAAAA0000A1Z5',
    buyerGstin: '27BBBBB0000B1Z5',
    documentType: 'UNKNOWN',
    totalAmount: 1000,
    overallConfidence: 0.9,
    extractedData: null,
    rawExtracted: null,
    status: 'approved',
    taxType: 'INTRA_STATE',
    updatedAt: '2026-04-02T00:00:00.000Z',
    createdAt: '2026-04-02T00:00:00.000Z',
    ...partial,
  };
}

test('FY is resolveFinancialYear(invoice date), never now() — 31 March is prior year', () => {
  const march = row({
    id: 'a',
    extractedData: {
      vendorName: { value: 'A', confidence: 1 },
      invoiceDate: { value: '2026-03-31', confidence: 1 },
      totalAmount: { value: 100, confidence: 1 },
      lineItems: [],
    },
  });
  const april = row({
    id: 'b',
    extractedData: {
      vendorName: { value: 'B', confidence: 1 },
      invoiceDate: { value: '2026-04-01', confidence: 1 },
      totalAmount: { value: 100, confidence: 1 },
      lineItems: [],
    },
  });
  assert.equal(fyKey(march), '2025-26');
  assert.equal(fyKey(april), '2026-27');
  assert.equal(resolveFinancialYear('2026-03-31').label, '2025-26');
  const model = buildAnalyticsModel([march, april]);
  assert.equal(model.fiscalYears.find((p) => p.key === '2025-26')?.amount, 1000);
  assert.equal(defaultFinancialYear([march, april]), '2026-27');
  assert.equal(invoicesForFy([march, april], '2025-26').length, 1);
});

test('does not invent 18% or treat a missing GSTIN as intra-state', () => {
  const model = buildAnalyticsModel([
    row({
      id: 'c',
      vendorGstin: null,
      buyerGstin: null,
      taxType: 'UNKNOWN',
      totalAmount: 500,
      extractedData: {
        vendorName: { value: 'C', confidence: 1 },
        invoiceDate: { value: '2026-05-01', confidence: 1 },
        totalAmount: { value: 500, confidence: 1 },
        lineItems: [
          {
            description: { value: 'x', confidence: 1 },
            quantity: { value: 1, confidence: 1 },
            unitPrice: { value: 500, confidence: 1 },
            taxRate: { value: null, confidence: 0.2 },
            totalAmount: { value: 500, confidence: 1 },
          },
        ],
      },
    }),
  ]);
  assert.equal(model.taxSplit.find((p) => p.key === 'UNKNOWN')?.amount, 500);
  assert.equal(model.taxSplit.find((p) => p.key === 'INTRA_STATE')?.amount, 0);
  assert.equal(model.gstSlabs.find((p) => p.key === '18')?.amount, 0);
  assert.equal(model.gstSlabs.find((p) => p.key === 'unread')?.amount, 500);
  assert.equal(model.unknownTaxSpend, 500);
});

test('does not infer BILL_OF_SUPPLY from a zero printed rate', () => {
  const model = buildAnalyticsModel([
    row({
      id: 'd',
      documentType: 'TAX_INVOICE',
      extractedData: {
        vendorName: { value: 'D', confidence: 1 },
        documentType: { value: 'TAX_INVOICE', confidence: 0.4 },
        invoiceDate: { value: '2026-06-01', confidence: 1 },
        totalAmount: { value: 200, confidence: 1 },
        lineItems: [
          {
            description: { value: 'y', confidence: 1 },
            quantity: { value: 1, confidence: 1 },
            unitPrice: { value: 200, confidence: 1 },
            taxRate: { value: 0, confidence: 0.9 },
            totalAmount: { value: 200, confidence: 1 },
          },
        ],
      },
    }),
  ]);
  assert.equal(model.documentTypes.find((p) => p.key === 'TAX_INVOICE')?.count, 1);
  assert.equal(model.documentTypes.find((p) => p.key === 'BILL_OF_SUPPLY')?.count, 0);
  assert.equal(model.gstSlabs.find((p) => p.key === '0')?.amount, 200);
});

test('formatInr is the spend formatter (Indian grouping)', () => {
  assert.equal(formatInr(123456.78), '₹1,23,456.78');
});
