import { sql } from 'drizzle-orm';
import {
  CreateInvoiceWithOutboxSchema,
  TelegramApprovalPayloadSchema,
  determineTaxType,
  normaliseGstin,
  resolveFinancialYear,
  type CreateInvoiceWithOutbox,
  type OutboxEventType,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { invoices, outboxEvents } from '../db/schema.js';
import { assertJsonbObject } from '../utils/jsonb.js';

export async function createInvoiceAndOutboxEvent(input: CreateInvoiceWithOutbox) {
  const params = CreateInvoiceWithOutboxSchema.parse(input);
  const extracted = params.extractedData;
  const vendorGstin = normaliseGstin(extracted.vendorGstin?.value);
  const buyerGstin = normaliseGstin(extracted.buyerGstin?.value);
  const taxType = determineTaxType(vendorGstin, buyerGstin);
  const documentType = extracted.documentType?.value ?? 'UNKNOWN';
  const financialYear = resolveFinancialYear(extracted.invoiceDate.value).label;
  assertJsonbObject(extracted, 'extractedData');

  return db.transaction(async (tx) => {
    const [insertedInvoice] = await tx
      .insert(invoices)
      .values({
        source: params.source,
        imagePath: params.imagePath,
        vendorName: extracted.vendorName.value,
        vendorConfidence: extracted.vendorName.confidence.toFixed(2),
        vendorGstin: vendorGstin,
        vendorGstinConfidence: extracted.vendorGstin?.confidence.toFixed(2),
        buyerGstin: buyerGstin,
        taxType,
        documentType,
        totalAmount: params.computedTotal.toFixed(2),
        amountConfidence: extracted.totalAmount.confidence.toFixed(2),
        overallConfidence: params.overallConfidence.toFixed(2),
        // Native jsonb object. JSON.stringify here would make ->> 'ingestLane' fail.
        extractedData: extracted,
        status: 'pending',
        financialYear,
        createdByUserId: params.createdByUserId,
        expiresAt: sql`NOW() + INTERVAL '24 hours'`,
      })
      .returning();

    const lowConfidenceFields: string[] = [];
    if (extracted.vendorName.confidence < 0.8) lowConfidenceFields.push('Vendor Name');
    if (extracted.totalAmount.confidence < 0.8) lowConfidenceFields.push('Total Amount');

    const payload = TelegramApprovalPayloadSchema.parse({
      invoiceId: insertedInvoice.id,
      vendorName: extracted.vendorName.value,
      totalAmount: params.computedTotal,
      currency: extracted.currency?.value || 'INR',
      overallConfidence: params.overallConfidence,
      hasLowConfidenceFields: lowConfidenceFields.length > 0,
      lowConfidenceFieldsList: lowConfidenceFields,
    });
    assertJsonbObject(payload, 'outboxEvents.payload');

    await tx.insert(outboxEvents).values({
      eventType: 'TELEGRAM_APPROVAL_REQUEST' as OutboxEventType,
      payload,
      status: 'queued',
      nextRetryAt: sql`NOW()`,
    });

    return insertedInvoice;
  });
}
