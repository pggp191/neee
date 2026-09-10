const LIBRARY_QUERY_RE =
  /\b(bookworm|according to (the )?book|from the (ingested |uploaded )?book|the textbook|linear curve|library (book|pdf|document))\b/i;

const LIVE_QUOTE_RE =
  /\b(current|future|price|ticker|behave|curve|quote|live (price|market)|how should this (stock|share))\b/i;

export function queryWantsLibrary(query: string): boolean {
  return LIBRARY_QUERY_RE.test(query);
}

export function queryWantsLiveQuote(query: string): boolean {
  return LIVE_QUOTE_RE.test(query);
}
