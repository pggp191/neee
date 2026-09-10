import { sql } from 'drizzle-orm';
import {
  LEDGER_RECALL_LIMIT,
  LEDGER_RECALL_MIN_COSINE,
  LedgerSuggestionListSchema,
  type ExtractedInvoice,
  type LedgerSuggestion,
} from '@gwen/shared';
import { db } from '../db/client.js';
import { ledgerEmbeddings } from '../db/schema.js';
import { BenVaultAgent } from '../agents/ben_vault.js';
import { embeddingVectorLiteral, getEmbedder } from '../weak_ai/embedder.js';

export type LedgerEmbedDecision = 'embed' | 'skip_not_approved' | 'skip_no_chosen_ledger';

/** Rejected rows are not a precedent. No match → do not invent a ledger. */
export function decideLedgerEmbed(input: {
  invoiceStatus: string;
  matched: boolean;
}): LedgerEmbedDecision {
  if (input.invoiceStatus !== 'approved') return 'skip_not_approved';
  if (!input.matched) return 'skip_no_chosen_ledger';
  return 'embed';
}

export const LEDGER_KNN_SELECT = `SELECT invoice_id, vendor_name, chosen_ledger_name, 1 - (embedding <=> $1) AS score
FROM ledger_embeddings
WHERE 1 - (embedding <=> $1) >= ${LEDGER_RECALL_MIN_COSINE}
ORDER BY embedding <=> $1
LIMIT ${LEDGER_RECALL_LIMIT}`;

export function ledgerSourceText(vendorName: string, extracted: ExtractedInvoice): string {
  const lines = extracted.lineItems.map((item) => item.description.value.trim()).filter(Boolean);
  return [`vendor:${vendorName.trim()}`, ...lines].join('\n').slice(0, 2000);
}

export function filterLedgerSuggestions(rows: LedgerSuggestion[]): LedgerSuggestion[] {
  return LedgerSuggestionListSchema.parse({
    suggestions: rows
      .filter((row) => row.score >= LEDGER_RECALL_MIN_COSINE)
      .slice(0, LEDGER_RECALL_LIMIT),
  }).suggestions;
}

function parseSuggestionRows(raw: unknown): LedgerSuggestion[] {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { rows?: unknown }).rows)
      ? (raw as { rows: unknown[] }).rows
      : [];
  const out: LedgerSuggestion[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const ledgerName = rec.chosen_ledger_name ?? rec.chosenLedgerName;
    const vendorName = rec.vendor_name ?? rec.vendorName;
    const invoiceId = rec.invoice_id ?? rec.invoiceId;
    const scoreRaw = rec.score;
    const score = typeof scoreRaw === 'number' ? scoreRaw : Number(scoreRaw);
    if (typeof ledgerName !== 'string' || typeof vendorName !== 'string') continue;
    if (typeof invoiceId !== 'string' || !Number.isFinite(score)) continue;
    out.push({ ledgerName, vendorName, invoiceId, score });
  }
  return filterLedgerSuggestions(out);
}

/**
 * Suggestion only. Never auto-applies, never raises confidence, never skips HITL.
 * k-NN stays in Postgres (LIMIT 3, cosine >= 0.80).
 */
export async function suggestLedgersForExtracted(
  vendorName: string,
  extracted: ExtractedInvoice,
): Promise<LedgerSuggestion[]> {
  const text = ledgerSourceText(vendorName, extracted);
  if (!text.trim()) return [];
  try {
    const pipe = await getEmbedder();
    const output = await pipe(text, { pooling: 'mean', normalize: true });
    const literal = embeddingVectorLiteral(Array.from(output.data, (n) => Number(n)));
    if (!/^\[[0-9eE.+-,\s]+\]$/.test(literal)) return [];
    const knnSql = LEDGER_KNN_SELECT.replaceAll('$1', `'${literal}'`);
    const result = await db.execute(sql.raw(knnSql));
    return parseSuggestionRows(result);
  } catch {
    return [];
  }
}

/**
 * Approved invoices only. A rejected row is not a precedent.
 * Skips when no ledger alias/exact fuse match — never invents a ledger.
 */
export async function embedApprovedInvoice(input: {
  invoiceId: string;
  vendorName: string;
  extracted: ExtractedInvoice;
  invoiceStatus?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (
    decideLedgerEmbed({ invoiceStatus: input.invoiceStatus ?? 'approved', matched: true }) ===
    'skip_not_approved'
  ) {
    return { ok: false, reason: 'not_approved' };
  }
  const match = await BenVaultAgent.matchLedger(input.vendorName);
  const decision = decideLedgerEmbed({
    invoiceStatus: input.invoiceStatus ?? 'approved',
    matched: Boolean(match.matched && match.ledgerName),
  });
  if (decision !== 'embed' || !match.ledgerName) {
    return { ok: false, reason: decision === 'skip_not_approved' ? 'not_approved' : 'no_chosen_ledger' };
  }
  const text = ledgerSourceText(input.vendorName, input.extracted);
  try {
    const pipe = await getEmbedder();
    const output = await pipe(text, { pooling: 'mean', normalize: true });
    const vec = Array.from(output.data, (n) => Number(n));
    embeddingVectorLiteral(vec);
    await db.insert(ledgerEmbeddings).values({
      invoiceId: input.invoiceId,
      vendorName: input.vendorName,
      sourceText: text,
      embedding: vec,
      chosenLedgerName: match.ledgerName,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'embed_failed' };
  }
}
