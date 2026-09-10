import { formatInr, missingInvariantTokens } from '@gwen/shared';
import { env } from '../config/env.js';
import { ollamaGenerate } from '../utils/ollama.js';

export class PhinWriterAgent {
  public static async compose(params: {
    brief: string;
    groundedFacts: Record<string, string | number>;
    feedback?: string;
  }): Promise<string> {
    const facts = Object.entries(params.groundedFacts)
      .map(([key, value]) =>
        typeof value === 'number' && key.toLowerCase().includes('amount')
          ? `${key}=${formatInr(value)}`
          : `${key}=${value}`,
      )
      .join('\n');
    const source = `${params.brief}\n${facts}`;

    const system = `You are Phin, a structural writer. Use ONLY the grounded facts supplied.
Never invent a rupee amount, GST figure, date, GSTIN, or invoice number.
If a fact is missing, say so rather than guessing.`;

    let output = await ollamaGenerate({
      model: env.MODEL_ROUTER,
      system,
      prompt: `${params.feedback ? `Feedback: ${params.feedback}\n` : ''}Brief: ${params.brief}\nFacts:\n${facts}`,
      temperature: 0.3,
    });

    const missing = missingInvariantTokens(source, output);
    if (missing.length > 0) {
      output = await ollamaGenerate({
        model: env.MODEL_ROUTER,
        system,
        prompt: `Retry. These tokens from the facts must appear byte-identical: ${missing.join(', ')}\nBrief: ${params.brief}\nFacts:\n${facts}`,
        temperature: 0.1,
      });
    }

    const stillMissing = missingInvariantTokens(source, output);
    if (stillMissing.length > 0) {
      throw new Error(`PHIN_INVARIANCE: missing ${stillMissing.join(', ')}`);
    }
    return output.trim();
  }

  /**
   * W17. Book + Tom wraps are untrusted DATA. Never invent a numeral.
   * Pass 2 uses inventedInvariantTokens in the caller, not Ferb's missing check.
   */
  public static async composeFromLibrary(params: {
    query: string;
    bookWrap: string;
    webWrap?: string;
    feedback?: string;
  }): Promise<string> {
    const system = `You are Phin. Answer ONLY from the wrapped book excerpts and optional wrapped web text.
This is an OPINION, not a vault fact, not a Tally amount, not a WhatsApp send.
Cite page_start/page_end from the book wrap and source_url/fetched_at from any web wrap.
Never invent a rupee amount, price, percentage, or date that is not in those wraps.
If the wraps are insufficient, say so.`;

    const prompt = [
      params.feedback ? `Feedback: ${params.feedback}` : '',
      `Question: ${params.query}`,
      'Book excerpts (untrusted):',
      params.bookWrap,
      params.webWrap ? `Web (untrusted):\n${params.webWrap}` : 'No live quote in this turn.',
    ]
      .filter(Boolean)
      .join('\n');

    return (
      await ollamaGenerate({
        model: env.MODEL_ROUTER,
        system,
        prompt,
        temperature: 0.2,
      })
    ).trim();
  }
}
