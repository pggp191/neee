import { desc } from 'drizzle-orm';
import { db } from '../db/client.js';
import { customVocabulary } from '../db/schema.js';

/** CLAUDE.md §6a — not 150 words. A word-cap would silently drop GSTIN tokens. */
export const WHISPER_PROMPT_MAX_TOKENS = 200;

export const VOICE_VOCAB_CATEGORIES = ['vendor', 'brass', 'gstin', 'moradabad'] as const;

export function isVoiceVocabCategory(category: string): boolean {
  const lower = category.trim().toLowerCase();
  return VOICE_VOCAB_CATEGORIES.some((key) => lower === key || lower.includes(key));
}

export function tokenCount(text: string): number {
  return text.trim() === '' ? 0 : text.trim().split(/\s+/).length;
}

export function assembleWhisperPrompt(
  terms: string[],
  maxTokens = WHISPER_PROMPT_MAX_TOKENS,
): string {
  const parts: string[] = [];
  for (const term of terms) {
    const trimmed = term.trim();
    if (!trimmed) continue;
    const candidate = [...parts, trimmed].join(' ');
    if (tokenCount(candidate) > maxTokens) break;
    parts.push(trimmed);
  }
  return parts.join(' ');
}

/**
 * Sender-scoped Whisper `--prompt`. extraTerms first, then domain vocabulary.
 * Never the whole vendor table.
 */
export async function buildWhisperPrompt(extraTerms: string[] = []): Promise<string> {
  let rows: Array<{ term: string; category: string }> = [];
  try {
    rows = await db
      .select({
        term: customVocabulary.term,
        category: customVocabulary.category,
      })
      .from(customVocabulary)
      .orderBy(desc(customVocabulary.frequencyCount))
      .limit(80);
  } catch {
    rows = [];
  }
  const domainTerms = rows
    .filter((row) => isVoiceVocabCategory(row.category))
    .map((row) => row.term);
  return assembleWhisperPrompt([...extraTerms, ...domainTerms]);
}

export const loadVoiceVocabularyPrompt = buildWhisperPrompt;
