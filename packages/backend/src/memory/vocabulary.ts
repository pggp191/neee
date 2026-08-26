import { desc } from 'drizzle-orm';
import { db } from '../db/client.js';
import { customVocabulary } from '../db/schema.js';

const MAX_WHISPER_PROMPT_TOKENS = 200;

function tokenCount(text: string): number {
  return text.trim() === '' ? 0 : text.trim().split(/\s+/).length;
}

/**
 * Sender-scoped Whisper --prompt, capped at 200 tokens (CLAUDE.md §6a).
 * extraTerms are the contact's own names — never the whole vendor table.
 */
export async function buildWhisperPrompt(extraTerms: string[] = []): Promise<string> {
  const rows = await db
    .select({ term: customVocabulary.term })
    .from(customVocabulary)
    .orderBy(desc(customVocabulary.frequencyCount))
    .limit(80);

  const parts: string[] = [];
  for (const term of [...extraTerms, ...rows.map((row) => row.term)]) {
    const candidate = [...parts, term].join(' ');
    if (tokenCount(candidate) > MAX_WHISPER_PROMPT_TOKENS) break;
    parts.push(term);
  }
  return parts.join(' ');
}
