import {
  LIBRARY_CHUNK_CHARS,
  LIBRARY_CHUNK_OVERLAP,
  LIBRARY_MAX_CHUNKS,
  type LibraryLearningCard,
} from '@gwen/shared';

export type LibraryPage = {
  pageNumber: number;
  charCount: number;
  text: string;
};

export type LibraryChunkDraft = {
  chunkIndex: number;
  pageStart: number;
  pageEnd: number;
  text: string;
};

export function decideLibraryTextLane(
  pages: Array<{ charCount: number }>,
  minChars: number,
): 'ok' | 'scan' {
  if (pages.length === 0) return 'scan';
  const thick = pages.filter((page) => page.charCount >= minChars).length;
  if (thick === 0) return 'scan';
  if (thick / pages.length < 0.5) return 'scan';
  return 'ok';
}

export function chunkLibraryPages(
  pages: LibraryPage[],
  opts: { chunkChars?: number; overlapChars?: number; startIndex?: number; maxChunks?: number } = {},
): LibraryChunkDraft[] {
  const chunkChars = opts.chunkChars ?? LIBRARY_CHUNK_CHARS;
  const overlapChars = opts.overlapChars ?? LIBRARY_CHUNK_OVERLAP;
  const maxChunks = opts.maxChunks ?? LIBRARY_MAX_CHUNKS;
  const startIndex = opts.startIndex ?? 0;

  const pieces: Array<{ pageNumber: number; text: string }> = [];
  for (const page of pages) {
    const text = page.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    pieces.push({ pageNumber: page.pageNumber, text });
  }

  const joined: Array<{ ch: string; page: number }> = [];
  for (const piece of pieces) {
    if (joined.length > 0) {
      joined.push({ ch: ' ', page: piece.pageNumber });
    }
    for (const ch of piece.text) {
      joined.push({ ch, page: piece.pageNumber });
    }
  }

  const drafts: LibraryChunkDraft[] = [];
  let offset = 0;
  let chunkIndex = startIndex;
  while (offset < joined.length && chunkIndex < maxChunks) {
    const end = Math.min(joined.length, offset + chunkChars);
    const slice = joined.slice(offset, end);
    const text = slice.map((item) => item.ch).join('').trim();
    if (text.length > 0) {
      drafts.push({
        chunkIndex,
        pageStart: slice[0]?.page ?? 1,
        pageEnd: slice[slice.length - 1]?.page ?? slice[0]?.page ?? 1,
        text,
      });
      chunkIndex += 1;
    }
    if (end >= joined.length) break;
    const next = end - overlapChars;
    offset = next <= offset ? end : next;
  }
  return drafts;
}

const HEADING_RE =
  /^(chapter|section|part)\b|^(\d+\.)+\d*\s+\S|^[A-Z][A-Za-z0-9 ,:'-]{3,80}$/;

export function extractHeadings(pages: LibraryPage[], limit = 40): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const raw of page.text.split(/\n+/)) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (line.length < 4 || line.length > 80) continue;
      if (!HEADING_RE.test(line)) continue;
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function buildLearningCard(input: {
  title: string;
  pageCount: number;
  chunkCount: number;
  headings: string[];
}): LibraryLearningCard {
  return {
    title: input.title.slice(0, 240),
    pageCount: input.pageCount,
    chunkCount: input.chunkCount,
    headings: input.headings.slice(0, 40),
  };
}
