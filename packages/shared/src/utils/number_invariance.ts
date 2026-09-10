const GSTIN_TOKEN = /\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const INR_AMOUNT = /₹[\d,]+(?:\.\d{1,2})?/g;

/**
 * Ferb Pass 2 (File 14 §8): every numeral, rupee amount, GSTIN, invoice number,
 * and ISO date from the Ben-supplied input must appear byte-identical in output.
 */
export function extractInvariantTokens(input: string): string[] {
  const found = new Set<string>();
  for (const re of [GSTIN_TOKEN, ISO_DATE, INR_AMOUNT]) {
    re.lastIndex = 0;
    for (const match of input.matchAll(re)) {
      found.add(match[0]);
    }
  }
  const stripped = input
    .replace(GSTIN_TOKEN, ' ')
    .replace(ISO_DATE, ' ')
    .replace(INR_AMOUNT, ' ');
  for (const match of stripped.match(/\b\d+(?:\.\d+)?\b/g) ?? []) {
    found.add(match);
  }
  return [...found];
}

export function missingInvariantTokens(input: string, output: string): string[] {
  return extractInvariantTokens(input).filter((token) => !output.includes(token));
}

/**
 * W17 Phin Pass 2: every numeral / ₹ in the answer must already appear in
 * retrieved book excerpts ∪ Tom wrap. Do not invert Ferb's check onto a
 * whole textbook (that would force thousands of source numbers into the reply).
 */
export function inventedInvariantTokens(source: string, output: string): string[] {
  return extractInvariantTokens(output).filter((token) => !source.includes(token));
}

/**
 * After one Ferb retry, every Ben token must still appear. Append any survivors
 * rather than returning a template that dropped an invoice number or GSTIN.
 */
export function withInvariantFallback(source: string, output: string, fallback: string): string {
  if (missingInvariantTokens(source, output).length === 0) return output.trim();
  const missingFromFallback = missingInvariantTokens(source, fallback);
  return (missingFromFallback.length ? `${fallback} ${missingFromFallback.join(' ')}` : fallback).trim();
}
