/**
 * Tom extractors. Workflow: W9. Owner: Tom (no model).
 * Readability first; regex strip is the fallback when the DOM parse fails.
 */
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

export function stripHtmlToText(html: string): { title: string | null; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : null;
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { title, text: stripped };
}

export function extractReadable(html: string, url: string): { title: string | null; text: string } {
  try {
    const { document } = parseHTML(html, { url });
    const article = new Readability(document).parse();
    const text = article?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (text.length > 0) {
      return { title: article?.title?.trim() || stripHtmlToText(html).title, text };
    }
  } catch {
    // Fall through to the regex strip. Readability is best-effort, not a gate.
  }
  return stripHtmlToText(html);
}

/**
 * Fetch first. Chrome only when the HTML looks like an empty JS shell.
 * A long article from plain fetch must not pay a browser launch.
 */
export function pageNeedsJavascript(
  html: string,
  extractedText: string,
  minChars: number,
): boolean {
  const text = extractedText.replace(/\s+/g, ' ').trim();
  if (text.length < minChars) return true;
  const lower = html.toLowerCase();
  const spaShell = /id=["'](?:root|app|__next)["']|__next_data__|ng-app/.test(lower);
  if (spaShell && text.length < minChars * 4) return true;
  if (/enable javascript|turn on javascript|requires javascript/.test(lower) && text.length < minChars * 4) {
    return true;
  }
  return false;
}
