import { sql } from 'drizzle-orm';
import {
  LIBRARY_RECALL_LIMIT,
  LIBRARY_RECALL_MIN_COSINE,
  LibraryAskRequestSchema,
  LibraryAskResultSchema,
  hasUntrustedBookWrap,
  inventedInvariantTokens,
  wrapUntrustedBookHits,
  type LibraryAskResult,
  type LibraryChunkHit,
  type MagicLinkJwtPayload,
} from '@gwen/shared';
import { PhinWriterAgent } from '../agents/phin_writer.js';
import { GwenOrchestrator } from '../agents/gwen_router.js';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { embeddingVectorLiteral, getEmbedder } from '../weak_ai/embedder.js';
import { queryWantsLiveQuote } from './intent.js';

export const LIBRARY_KNN_SELECT = `SELECT c.document_id, d.title, c.chunk_index, c.page_start, c.page_end, c.text,
  1 - (c.embedding <=> $1) AS score
FROM library_chunks c
JOIN library_documents d ON d.id = c.document_id
WHERE d.status = 'ready'
  AND 1 - (c.embedding <=> $1) >= ${LIBRARY_RECALL_MIN_COSINE}
ORDER BY c.embedding <=> $1
LIMIT ${LIBRARY_RECALL_LIMIT}`;

export const LIBRARY_KNN_SELECT_ONE = `SELECT c.document_id, d.title, c.chunk_index, c.page_start, c.page_end, c.text,
  1 - (c.embedding <=> $1) AS score
FROM library_chunks c
JOIN library_documents d ON d.id = c.document_id
WHERE d.status = 'ready'
  AND c.document_id = $2::uuid
  AND 1 - (c.embedding <=> $1) >= ${LIBRARY_RECALL_MIN_COSINE}
ORDER BY c.embedding <=> $1
LIMIT ${LIBRARY_RECALL_LIMIT}`;

function parseHits(raw: unknown): LibraryChunkHit[] {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { rows?: unknown }).rows)
      ? (raw as { rows: unknown[] }).rows
      : [];
  const hits: LibraryChunkHit[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const documentId = rec.document_id ?? rec.documentId;
    const title = rec.title;
    const chunkIndex = rec.chunk_index ?? rec.chunkIndex;
    const pageStart = rec.page_start ?? rec.pageStart;
    const pageEnd = rec.page_end ?? rec.pageEnd;
    const text = rec.text;
    const scoreRaw = rec.score;
    const cosine = typeof scoreRaw === 'number' ? scoreRaw : Number(scoreRaw);
    if (typeof documentId !== 'string' || typeof title !== 'string' || typeof text !== 'string') continue;
    if (!Number.isFinite(cosine) || cosine < LIBRARY_RECALL_MIN_COSINE) continue;
    const idx = typeof chunkIndex === 'number' ? chunkIndex : Number(chunkIndex);
    const start = typeof pageStart === 'number' ? pageStart : Number(pageStart);
    const end = typeof pageEnd === 'number' ? pageEnd : Number(pageEnd);
    if (!Number.isFinite(idx) || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    hits.push({
      documentId,
      title,
      chunkIndex: idx,
      pageStart: start,
      pageEnd: end,
      text,
      cosine,
    });
    if (hits.length >= LIBRARY_RECALL_LIMIT) break;
  }
  return hits;
}

export async function retrieveLibraryHits(
  query: string,
  documentId?: string,
): Promise<{ hits: LibraryChunkHit[]; wrapped: string }> {
  const pipe = await getEmbedder();
  const output = await pipe(query, { pooling: 'mean', normalize: true });
  const literal = embeddingVectorLiteral(Array.from(output.data, (n) => Number(n)));
  if (!/^\[[0-9eE.+-,\s]+\]$/.test(literal)) {
    return { hits: [], wrapped: '' };
  }
  if (
    documentId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)
  ) {
    return { hits: [], wrapped: '' };
  }
  const timeout = `SET LOCAL statement_timeout = '${env.WEAK_AI_KNN_TIMEOUT_MS}'`;
  const knnSql = documentId
    ? LIBRARY_KNN_SELECT_ONE.replaceAll('$1', `'${literal}'`).replaceAll('$2', `'${documentId}'`)
    : LIBRARY_KNN_SELECT.replaceAll('$1', `'${literal}'`);
  const hits = await db.transaction(async (tx) => {
    await tx.execute(sql.raw(timeout));
    const result = await tx.execute(sql.raw(knnSql));
    return parseHits(result);
  });
  return { hits, wrapped: hits.length ? wrapUntrustedBookHits(hits) : '' };
}

export async function runW17Ask(
  body: unknown,
  actor: MagicLinkJwtPayload,
): Promise<{ ok: true; result: LibraryAskResult } | { ok: false; status: number; error: string }> {
  if (actor.role !== 'admin') {
    return { ok: false, status: 403, error: 'Library (Bookworm) asks are admin-only' };
  }
  const parsed = LibraryAskRequestSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, error: 'Invalid library ask' };
  }
  let retrieved: { hits: LibraryChunkHit[]; wrapped: string };
  try {
    retrieved = await retrieveLibraryHits(parsed.data.query, parsed.data.documentId);
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: err instanceof Error ? err.message : 'Library retrieve failed',
    };
  }
  if (retrieved.hits.length === 0 || !hasUntrustedBookWrap(retrieved.wrapped)) {
    return { ok: false, status: 422, error: 'No matching library passages (cosine >= 0.35)' };
  }

  let research: LibraryAskResult['research'];
  if (queryWantsLiveQuote(parsed.data.query)) {
    const { runW9Research } = await import('../research/w9.js');
    const outcome = await runW9Research({ query: parsed.data.query }, actor);
    if (!outcome.ok) return outcome;
    research = outcome.result;
  }

  const bookWrap = retrieved.wrapped;
  const webWrap = research?.wrapped ?? '';
  const source = `${bookWrap}\n${webWrap}`;
  const phinPass = await GwenOrchestrator.executeWithVerification({
    name: 'phin',
    action: 'library_compose',
    input: { query: parsed.data.query, bookWrap, webWrap },
    execute: (input, feedback) =>
      PhinWriterAgent.composeFromLibrary({
        query: input.query,
        bookWrap: input.bookWrap,
        webWrap: input.webWrap,
        feedback,
      }),
    validate: (output) => {
      const invented = inventedInvariantTokens(source, output);
      if (invented.length) {
        return { valid: false, reason: `LIBRARY_INVENTED: ${invented.slice(0, 8).join(', ')}` };
      }
      return { valid: true };
    },
  });
  if (!phinPass.success || !phinPass.data) {
    return { ok: false, status: 422, error: phinPass.error ?? 'Phin failed Pass 2' };
  }

  return {
    ok: true,
    result: LibraryAskResultSchema.parse({
      query: parsed.data.query,
      documentId: parsed.data.documentId ?? retrieved.hits[0]?.documentId ?? null,
      hits: retrieved.hits,
      wrapped: retrieved.wrapped,
      research,
      answer: phinPass.data.trim(),
      opinion: true,
    }),
  };
}
