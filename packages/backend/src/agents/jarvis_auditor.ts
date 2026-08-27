import {
  ReconciliationFindingSchema,
  ReconciliationReportSchema,
  ReconciliationRowSchema,
  type ReconciliationReport,
  type ReconciliationRow,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { ollamaGenerate, stripThinkBlocks } from '../utils/ollama.js';

/** Same paisa floor as Ben's OCR gate. Jarvis explains only when TS difference exceeds it. */
export const JARVIS_DIFF_THRESHOLD_INR = 0.5;

/** Ben/TypeScript computes this. Jarvis may only echo it. */
export function computeReconciliationDifference(row: ReconciliationRow): number | null {
  if (row.ledgerBalance === null || row.ledgerBalance === undefined) return null;
  return Math.round((row.invoiceTotal - row.ledgerBalance) * 100) / 100;
}

/** Missing ledger or |difference| > ₹0.50. Within the floor is not a Jarvis turn. */
export function rowNeedsJarvisExplanation(row: ReconciliationRow): boolean {
  const difference = computeReconciliationDifference(row);
  if (difference === null) return true;
  return Math.abs(difference) > JARVIS_DIFF_THRESHOLD_INR;
}

export class JarvisAuditorAgent {
  public static async reconcile(params: {
    requestedBy: string;
    rows: ReconciliationRow[];
  }): Promise<ReconciliationReport> {
    const rows = params.rows.map((row) => ReconciliationRowSchema.parse(row));
    const computed = rows.map((row) => ({
      invoiceId: row.invoiceId,
      vendorName: row.vendorName,
      invoiceTotal: row.invoiceTotal,
      ledgerName: row.ledgerName ?? null,
      ledgerBalance: row.ledgerBalance ?? null,
      difference: computeReconciliationDifference(row),
    }));

    const prompt = `You are Jarvis. Explain discrepancies. Do NOT compute arithmetic — TypeScript already did.
Rows with precomputed differences:
${JSON.stringify(computed)}
Return JSON: { "findings": [{ "kind": "MISSING_LEDGER_ENTRY|AMOUNT_MISMATCH|DUPLICATE_SUSPECT|DATE_DRIFT", "invoiceIds": [], "ledgerNames": [], "statedDifference": null, "narrative": "...", "confidence": 0.0 }] }
statedDifference MUST copy the TypeScript difference for that invoice, or null.`;

    const raw = stripThinkBlocks(
      await ollamaGenerate({
        model: env.MODEL_AUDITOR,
        prompt,
        format: 'json',
        temperature: 0.2,
      }),
    );

    let parsed: { findings?: unknown } = { findings: [] };
    try {
      parsed = JSON.parse(raw) as { findings?: unknown };
    } catch {
      parsed = { findings: [] };
    }

    const findings = (Array.isArray(parsed.findings) ? parsed.findings : [])
      .map((item) => ReconciliationFindingSchema.safeParse(item))
      .filter((item) => item.success)
      .map((item) => item.data);

    return ReconciliationReportSchema.parse({
      requestedBy: params.requestedBy,
      rowsExamined: rows.length,
      findings,
      generatedAt: new Date(),
    });
  }
}
