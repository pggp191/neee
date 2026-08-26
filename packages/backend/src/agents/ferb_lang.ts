import { eq } from 'drizzle-orm';
import { formatInr, missingInvariantTokens } from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { linguisticPreferences } from '../db/schema.js';
import { ollamaGenerate } from '../utils/ollama.js';

export type LanguageMode = 'hindi_formal' | 'hinglish_conversational' | 'english_standard';

export class FerbLanguageAgent {
  public static async formatMessage(
    summaryData: { vendor: string; amount: number; invoiceNo?: string; extra?: string },
    mode: LanguageMode,
    feedback?: string,
  ): Promise<string> {
    const amount = formatInr(summaryData.amount);
    const source = [
      summaryData.vendor,
      amount,
      summaryData.invoiceNo ?? '',
      summaryData.extra ?? '',
    ].join(' ');

    if (mode === 'english_standard') {
      return `Invoice from ${summaryData.vendor} for ${amount} is ready for approval.`;
    }

    const script = mode === 'hindi_formal' ? 'DEVANAGARI' : 'LATIN';
    const glossary = await db
      .select()
      .from(linguisticPreferences)
      .where(eq(linguisticPreferences.script, script))
      .limit(5);

    const glossaryText = glossary
      .map((row) => `${row.originalPhrase} -> ${row.preferredPhrase}`)
      .join('\n');

    const system = `You are Ferb, a linguistic engine for business Hindi and Hinglish.
Translate the invoice summary into natural phrasing.
Rules:
1. NEVER alter numerical values, GSTINs, invoice numbers, dates, or rupee amounts. They must appear byte-identical.
2. hinglish_conversational: Latin script.
3. hindi_formal: Devanagari. Do not rewrite ₹ amounts as words.
Return ONLY the formatted sentence.
Glossary (max 5):
${glossaryText}`;

    const prompt = `${feedback ? `Feedback: ${feedback}\n` : ''}Target Mode: ${mode}
Vendor=${summaryData.vendor}
Amount=${amount}
InvoiceNo=${summaryData.invoiceNo || 'N/A'}
${summaryData.extra ?? ''}`;

    let output = await ollamaGenerate({
      model: env.MODEL_TIER === 'distilled' ? env.MODEL_LANG_SLM : env.MODEL_ROUTER,
      system,
      prompt,
      temperature: 0.2,
    });

    const missing = missingInvariantTokens(source, output);
    if (missing.length > 0) {
      output = await ollamaGenerate({
        model: env.MODEL_TIER === 'distilled' ? env.MODEL_LANG_SLM : env.MODEL_ROUTER,
        system,
        prompt: `Retry. These tokens must appear unchanged: ${missing.join(', ')}\n${prompt}`,
        temperature: 0.1,
      });
    }

    const stillMissing = missingInvariantTokens(source, output);
    if (stillMissing.length > 0) {
      return mode === 'hindi_formal'
        ? `${summaryData.vendor} का ${amount} का बिल सत्यापन के लिए तैयार है।`
        : `Bhai, ${summaryData.vendor} ka ${amount} ka bill confirm ke liye ready hai.`;
    }
    return output.trim();
  }
}
