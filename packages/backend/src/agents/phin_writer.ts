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
}
