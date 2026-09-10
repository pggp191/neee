import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  AgentNameSchema,
  ChatIntentSchema,
  hasUntrustedBookWrap,
  inventedInvariantTokens,
  wrapUntrustedBook,
  wrapUntrustedBookHits,
} from '@gwen/shared';
import {
  buildLearningCard,
  chunkLibraryPages,
  decideLibraryTextLane,
  extractHeadings,
} from './chunker.js';
import { queryWantsLibrary, queryWantsLiveQuote } from './intent.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('W17 library chunker', () => {
  it('keeps page ranges across overlapping chunks', () => {
    const pages = [
      { pageNumber: 1, charCount: 80, text: 'A'.repeat(50) },
      { pageNumber: 2, charCount: 80, text: 'B'.repeat(50) },
    ];
    const chunks = chunkLibraryPages(pages, { chunkChars: 40, overlapChars: 10, maxChunks: 20 });
    assert.ok(chunks.length >= 2);
    assert.equal(chunks[0]?.pageStart, 1);
    assert.ok((chunks[chunks.length - 1]?.pageEnd ?? 0) >= 2);
    assert.equal(chunks[0]?.chunkIndex, 0);
    assert.equal(chunks[1]?.chunkIndex, 1);
  });

  it('refuses a thin-text scan majority', () => {
    assert.equal(decideLibraryTextLane([{ charCount: 10 }, { charCount: 12 }], 50), 'scan');
    assert.equal(decideLibraryTextLane([{ charCount: 80 }, { charCount: 90 }], 50), 'ok');
  });

  it('extracts headings for the learning card', () => {
    const headings = extractHeadings([
      { pageNumber: 1, charCount: 40, text: 'Chapter 1 Linear curve\nSome body text that is long enough to skip.\nSection 2 Momentum' },
    ]);
    assert.ok(headings.some((h) => /chapter/i.test(h)));
    const card = buildLearningCard({ title: 'Stock book', pageCount: 500, chunkCount: 12, headings });
    assert.equal(card.pageCount, 500);
    assert.equal(card.title, 'Stock book');
  });
});

describe('W17 intent', () => {
  it('detects library and live-quote language', () => {
    assert.equal(
      queryWantsLibrary('according to the book as the linear curve what should this current stock behave'),
      true,
    );
    assert.equal(queryWantsLiveQuote('as the linear curve what should this current stock behave'), true);
    assert.equal(queryWantsLibrary('closing balance for Sharma Logistics'), false);
  });
});

describe('W17 wrap and invented numerals', () => {
  it('wraps book hits with source_id and page range', () => {
    const wrapped = wrapUntrustedBook({
      documentId: '11111111-1111-4111-8111-111111111111',
      title: 'Stock book',
      pageStart: 12,
      pageEnd: 14,
      text: 'A linear curve of 100.',
    });
    assert.equal(hasUntrustedBookWrap(wrapped), true);
    assert.match(wrapped, /page_start: 12/);
    const many = wrapUntrustedBookHits([
      {
        documentId: '11111111-1111-4111-8111-111111111111',
        title: 'Stock book',
        pageStart: 12,
        pageEnd: 14,
        text: 'A linear curve of 100.',
      },
    ]);
    assert.equal(hasUntrustedBookWrap(many), true);
  });

  it('catches a fabricated rupee target and allows a quoted figure', () => {
    const source = wrapUntrustedBook({
      documentId: '11111111-1111-4111-8111-111111111111',
      title: 'Stock book',
      pageStart: 12,
      pageEnd: 12,
      text: 'The quote is ₹1,250.00 from source_url https://example.com fetched_at 2026-09-10',
    });
    assert.deepEqual(inventedInvariantTokens(source, 'The book implies ₹9,999.00 next week'), ['₹9,999.00']);
    assert.deepEqual(inventedInvariantTokens(source, 'The quote is ₹1,250.00 as of 2026-09-10'), []);
  });

  it('keeps k-NN in Postgres with a LIMIT and cosine filter', () => {
    const src = readFileSync(join(here, 'w17.ts'), 'utf8');
    assert.match(src, /library_chunks/);
    assert.match(src, /LIMIT \$\{LIBRARY_RECALL_LIMIT\}/);
    assert.equal(src.includes('SELECT * FROM library_chunks'), false);
    assert.match(src, /SET LOCAL statement_timeout/);
  });

  it('does not add Bookworm to the agent roster', () => {
    assert.equal(AgentNameSchema.options.includes('bookworm'), false);
    assert.equal(AgentNameSchema.options.includes('gwen'), true);
    assert.equal(ChatIntentSchema.options.includes('bookworm'), false);
    assert.equal(ChatIntentSchema.options.includes('phin'), true);
  });
});

describe('W17 Grey and ingest gates', () => {
  it('revokes library tables in grant-readonly.sql', () => {
    const grant = readFileSync(
      join(here, '../../../../infra/sql/grant-readonly.sql'),
      'utf8',
    );
    assert.match(grant, /REVOKE ALL ON library_documents/);
    assert.match(grant, /REVOKE ALL ON library_chunks/);
  });

  it('never pulls embedded images on the library text walk', () => {
    const pdf = readFileSync(join(here, '../ingest/pdf_text.ts'), 'utf8');
    const start = pdf.indexOf('export async function extractPdfTextPages');
    assert.ok(start >= 0);
    assert.match(pdf.slice(Math.max(0, start - 280), start), /Never pulls embedded images/);
    const body = pdf.slice(start, pdf.indexOf('async function pageTextLayer'));
    assert.equal(body.includes('largestEmbeddedImage'), false);
  });

  it('fails scans before embedding', () => {
    const ingest = readFileSync(join(here, 'ingest.ts'), 'utf8');
    assert.match(ingest, /Scanned or thin-text PDF/);
    assert.match(ingest, /will not load qwen2.5vl/);
    assert.match(ingest, /LIBRARY_MAX_PAGES/);
  });
});
