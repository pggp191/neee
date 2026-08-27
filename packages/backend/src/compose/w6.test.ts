import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CompositionRequestSchema, formatInr } from '@gwen/shared';
import { groundedFactsFromInvoice } from '../compose/w6.js';
import type { ExtractedInvoice } from '@gwen/shared';

const extracted = {
  vendorName: { value: 'Sharma Logistics Pvt Ltd', confidence: 0.9 },
  invoiceDate: { value: '2026-08-26', confidence: 0.9 },
  invoiceNumber: { value: 'INV-104', confidence: 0.9 },
  totalAmount: { value: 999999, confidence: 0.2 },
  lineItems: [],
} as unknown as ExtractedInvoice;

describe('W6 composition contract', () => {
  it('requires a ledger invoice id and a locale', () => {
    const parsed = CompositionRequestSchema.parse({
      invoiceId: 'e6fd2933-34d4-43fc-b333-4bee5a2b535a',
      brief: 'Write a short vendor acknowledgement.',
      locale: 'hinglish_conversational',
    });
    assert.equal(parsed.locale, 'hinglish_conversational');
  });

  it('grounds amount from Ben total_amount, never the OCR total on extracted_data', () => {
    const facts = groundedFactsFromInvoice({
      vendorName: 'Sharma Logistics Pvt Ltd',
      totalAmount: '118000.00',
      taxType: 'INTRA_STATE',
      extractedData: extracted,
    });
    assert.equal(facts.amount, formatInr(118000));
    assert.equal(facts.amount.includes('999999'), false);
    assert.equal(facts.invoiceNumber, 'INV-104');
  });
});
