import type { ExtractedInvoice } from '@gwen/shared';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { assertJsonbObject } from '../utils/jsonb.js';
import type { FieldChange } from '../invoices/approve_gate.js';
import { persistHumanExemplarCrops } from './exemplars.js';
import { embedApprovedInvoice } from './embeddings.js';
import { persistInactiveLayoutTemplate } from '../weak_ai/templates_store.js';

/**
 * W12 post-approve side effects. Runs AFTER the status='approved' transaction commits.
 * Failures are audited and never roll the approval back. Never Tally. Never WhatsApp.
 * Reject must not call this.
 */
export async function afterInvoiceApproved(input: {
  invoiceId: string;
  imagePath: string;
  vendorName: string;
  extracted: ExtractedInvoice;
  diffs: Record<string, FieldChange>;
}): Promise<void> {
  try {
    if (Object.keys(input.diffs).length > 0) {
      await persistHumanExemplarCrops(input);
    }
  } catch (err) {
    await logAfterApproveFailure(input.invoiceId, 'EXEMPLAR_CROP_FAILED', err);
  }

  try {
    const result = await embedApprovedInvoice({
      invoiceId: input.invoiceId,
      vendorName: input.vendorName,
      extracted: input.extracted,
      invoiceStatus: 'approved',
    });
    if (!result.ok && result.reason !== 'no_chosen_ledger' && result.reason !== 'not_approved') {
      await logAfterApproveFailure(input.invoiceId, 'LEDGER_EMBED_SKIPPED', result.reason);
    }
  } catch (err) {
    await logAfterApproveFailure(input.invoiceId, 'LEDGER_EMBED_SKIPPED', err);
  }

  try {
    await persistInactiveLayoutTemplate(input.extracted);
  } catch (err) {
    await logAfterApproveFailure(input.invoiceId, 'LAYOUT_TEMPLATE_SKIPPED', err);
  }
}

async function logAfterApproveFailure(
  invoiceId: string,
  action: 'EXEMPLAR_CROP_FAILED' | 'LEDGER_EMBED_SKIPPED' | 'LAYOUT_TEMPLATE_SKIPPED',
  err: unknown,
): Promise<void> {
  const metadata = {
    reason: err instanceof Error ? err.message : String(err),
  };
  try {
    assertJsonbObject(metadata, 'auditLogs.metadata');
    await db.insert(auditLogs).values({
      action,
      actor: 'W12_AFTER_APPROVE',
      entityId: invoiceId,
      metadata,
    });
  } catch {
    /* approval already committed */
  }
}
