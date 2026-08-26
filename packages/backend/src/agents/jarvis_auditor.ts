import {
  ReconciliationFindingSchema,
  ReconciliationReportSchema,
  ReconciliationRowSchema,
  type ReconciliationReport,
  type ReconciliationRow,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { ollamaGenerate, stripThinkBlocks } from '../utils/ollama.js';

function tsDifference(row: ReconciliationRow): number | null {
  if (row.ledgerBalance === null || row.ledgerBalance === undefined) return null;
  return Math.round((row.invoiceTotal - row.ledgerBalance) * 100) / 100;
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
      difference: tsDifference(row),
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
      .map((item) => {
        const finding = item.data;
        const firstId = finding.invoiceIds[0];
        const match = computed.find((row) => row.invoiceId === firstId);
        return {
          ...finding,
          statedDifference: match ? match.difference : finding.statedDifference,
        };
      });

    return ReconciliationReportSchema.parse({
      requestedBy: params.requestedBy,
      rowsExamined: rows.length,
      findings,
      generatedAt: new Date(),
    });
  }
}
