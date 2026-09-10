import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import {
  LIBRARY_INGEST_PAGES_PER_JOB,
  LIBRARY_MAX_CHUNKS,
  LibraryDocumentSchema,
  type LibraryDocument,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { libraryChunks, libraryDocuments } from '../db/schema.js';
import { extractPdfTextPages } from '../ingest/pdf_text.js';
import { enqueueGwenJob } from '../queue/model_affinity.js';
import { embeddingVectorLiteral, getEmbedder } from '../weak_ai/embedder.js';
import {
  buildLearningCard,
  chunkLibraryPages,
  decideLibraryTextLane,
  extractHeadings,
  type LibraryPage,
} from './chunker.js';

export type LibraryIngestJob = {
  documentId: string;
  originalPath: string;
  nextPage: number;
  nextChunkIndex: number;
  seenPages: number;
  thinPages: number;
  headings: string[];
};

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function nextWouldFinish(nextPage: number, batchPages: number, pageCount: number): boolean {
  return batchPages === 0 || nextPage + batchPages > pageCount;
}

export function toLibraryDocument(row: typeof libraryDocuments.$inferSelect): LibraryDocument {
  return LibraryDocumentSchema.parse({
    id: row.id,
    title: row.title,
    originalPath: row.originalPath,
    sha256: row.sha256,
    mime: row.mime,
    pageCount: row.pageCount,
    chunkCount: row.chunkCount,
    status: row.status,
    learningCard: row.learningCard ?? null,
    error: row.error,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

async function failDocument(documentId: string, error: string): Promise<void> {
  await db
    .update(libraryDocuments)
    .set({ status: 'failed', error, updatedAt: sql`NOW()` })
    .where(eq(libraryDocuments.id, documentId));
}

export async function enqueueLibraryIngest(documentId: string, originalPath: string): Promise<void> {
  await enqueueGwenJob<LibraryIngestJob>(
    'library_ingest',
    {
      documentId,
      originalPath,
      nextPage: 1,
      nextChunkIndex: 0,
      seenPages: 0,
      thinPages: 0,
      headings: [],
    },
    { jobId: `library-ingest-${documentId}-${Date.now()}` },
  );
}

export async function runLibraryIngest(job: LibraryIngestJob): Promise<void> {
  const [doc] = await db
    .select()
    .from(libraryDocuments)
    .where(eq(libraryDocuments.id, job.documentId))
    .limit(1);
  if (!doc) return;
  if (doc.status === 'failed') return;

  await db
    .update(libraryDocuments)
    .set({ status: 'processing', error: null, updatedAt: sql`NOW()` })
    .where(eq(libraryDocuments.id, job.documentId));

  let bytes: Buffer;
  try {
    bytes = await readFile(job.originalPath);
  } catch (err) {
    await failDocument(job.documentId, err instanceof Error ? err.message : 'original file missing');
    return;
  }

  const batch = env.LIBRARY_INGEST_PAGES_PER_JOB || LIBRARY_INGEST_PAGES_PER_JOB;
  const extracted = await extractPdfTextPages(bytes, {
    maxPages: env.LIBRARY_MAX_PAGES,
    pageFrom: job.nextPage,
    pageTo: job.nextPage + batch - 1,
  });

  if (extracted.kind === 'too_many_pages') {
    await failDocument(
      job.documentId,
      `PDF over library page cap (${extracted.pageCount} pages, max ${env.LIBRARY_MAX_PAGES}). Not a W1 invoice — scans are refused.`,
    );
    return;
  }

  const pages: LibraryPage[] = extracted.pages;
  const seenPages = job.seenPages + pages.length;
  const thinPages = job.thinPages + pages.filter((page) => page.charCount < env.PDF_TEXT_MIN_CHARS_PER_PAGE).length;
  if (seenPages > 0 && thinPages / seenPages >= 0.5 && (seenPages >= 3 || nextWouldFinish(job.nextPage, pages.length, extracted.pageCount))) {
    await failDocument(
      job.documentId,
      'Scanned or thin-text PDF. W17 is text-only; it will not load qwen2.5vl.',
    );
    return;
  }

  const drafts = chunkLibraryPages(pages, {
    startIndex: job.nextChunkIndex,
    maxChunks: LIBRARY_MAX_CHUNKS,
  });
  if (job.nextChunkIndex + drafts.length > LIBRARY_MAX_CHUNKS) {
    await failDocument(job.documentId, `Chunk cap ${LIBRARY_MAX_CHUNKS} reached`);
    return;
  }

  if (drafts.length > 0) {
    let pipe;
    try {
      pipe = await getEmbedder();
    } catch (err) {
      await failDocument(
        job.documentId,
        err instanceof Error ? err.message : 'ONNX embedder unavailable',
      );
      return;
    }
    for (const draft of drafts) {
      const output = await pipe(draft.text, { pooling: 'mean', normalize: true });
      const vec = Array.from(output.data, (n) => Number(n));
      embeddingVectorLiteral(vec);
      await db
        .insert(libraryChunks)
        .values({
          documentId: job.documentId,
          chunkIndex: draft.chunkIndex,
          pageStart: draft.pageStart,
          pageEnd: draft.pageEnd,
          text: draft.text,
          embedding: vec,
        })
        .onConflictDoUpdate({
          target: [libraryChunks.documentId, libraryChunks.chunkIndex],
          set: {
            pageStart: draft.pageStart,
            pageEnd: draft.pageEnd,
            text: draft.text,
            embedding: vec,
          },
        });
    }
  }

  const headings = [...job.headings, ...extractHeadings(pages)].slice(0, 40);
  const nextPage = job.nextPage + pages.length;
  const lastBatch = pages.length === 0 || nextPage > extracted.pageCount;
  const nextChunkIndex = drafts.length > 0 ? drafts[drafts.length - 1]!.chunkIndex + 1 : job.nextChunkIndex;

  if (!lastBatch) {
    await db
      .update(libraryDocuments)
      .set({
        pageCount: extracted.pageCount,
        chunkCount: nextChunkIndex,
        updatedAt: sql`NOW()`,
      })
      .where(eq(libraryDocuments.id, job.documentId));
    await enqueueGwenJob<LibraryIngestJob>(
      'library_ingest',
      {
        documentId: job.documentId,
        originalPath: job.originalPath,
        nextPage,
        nextChunkIndex,
        seenPages,
        thinPages,
        headings,
      },
      { jobId: `library-ingest-${job.documentId}-${nextPage}` },
    );
    return;
  }

  if (decideLibraryTextLane(
    Array.from({ length: Math.max(seenPages, 1) }, (_, i) => ({
      charCount: i < thinPages ? 0 : env.PDF_TEXT_MIN_CHARS_PER_PAGE,
    })),
    env.PDF_TEXT_MIN_CHARS_PER_PAGE,
  ) === 'scan') {
    await failDocument(
      job.documentId,
      'Scanned or thin-text PDF. W17 is text-only; it will not load qwen2.5vl.',
    );
    return;
  }

  const learningCard = buildLearningCard({
    title: doc.title,
    pageCount: extracted.pageCount,
    chunkCount: nextChunkIndex,
    headings,
  });
  await db
    .update(libraryDocuments)
    .set({
      status: 'ready',
      pageCount: extracted.pageCount,
      chunkCount: nextChunkIndex,
      learningCard,
      error: null,
      updatedAt: sql`NOW()`,
    })
    .where(eq(libraryDocuments.id, job.documentId));
}
