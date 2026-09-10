import { and, eq, sql } from 'drizzle-orm';
import {
  WebFetchResultSchema,
  WebSearchResultSchema,
  wrapUntrusted,
  type WebFetchResult,
  type WebSearchResult,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { webFetchCache } from '../db/schema.js';
import { closeTomChrome, renderWithChrome, resolveChromeExecutable } from './tom_chrome.js';
import { extractReadable, pageNeedsJavascript } from './tom_extract.js';
import { assertTomSafeUrl } from './tom_ssrf.js';

export { assertTomSafeUrl } from './tom_ssrf.js';
export { closeTomChrome };

const lastHostHit = new Map<string, number>();

async function throttle(host: string): Promise<void> {
  const last = lastHostHit.get(host) ?? 0;
  const wait = env.TOM_MIN_REQUEST_INTERVAL_MS - (Date.now() - last);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastHostHit.set(host, Date.now());
}

async function fetchFollowingRedirects(start: URL): Promise<{ finalUrl: URL; body: string }> {
  let current = start;
  for (let hop = 0; hop < 5; hop += 1) {
    await assertTomSafeUrl(current.href);
    await throttle(current.hostname);
    const response = await fetch(current.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(env.TOM_FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': 'GwenTom/1.0' },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Redirect without Location');
      current = new URL(location, current);
      continue;
    }
    if (!response.ok) {
      throw new Error(`Fetch failed: ${response.status}`);
    }
    const finalUrl = new URL(response.url || current.href);
    await assertTomSafeUrl(finalUrl.href);
    const body = await response.text();
    return { finalUrl, body };
  }
  throw new Error('Too many redirects');
}

export class TomScoutAgent {
  public static wrap(result: WebFetchResult): string {
    return wrapUntrusted(result);
  }

  public static async search(query: string): Promise<WebSearchResult> {
    const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const { body } = await fetchFollowingRedirects(new URL(searchUrl));
    const results: WebSearchResult['results'] = [];
    const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    for (const match of body.matchAll(re)) {
      let url = match[1];
      if (url.includes('uddg=')) {
        const encoded = new URL(url, 'https://html.duckduckgo.com').searchParams.get('uddg');
        if (encoded) url = encoded;
      }
      try {
        new URL(url);
      } catch {
        continue;
      }
      results.push({
        title: match[2].replace(/<[^>]+>/g, '').trim(),
        url,
        snippet: '',
      });
      if (results.length >= 8) break;
    }
    return WebSearchResultSchema.parse({ query, results, fetchedAt: new Date() });
  }

  public static async fetchUrl(url: string): Promise<WebFetchResult> {
    const [cached] = await db
      .select()
      .from(webFetchCache)
      .where(and(eq(webFetchCache.url, url), sql`${webFetchCache.expiresAt} > NOW()`))
      .limit(1);
    if (cached && cached.expiresAt > new Date()) {
      return WebFetchResultSchema.parse({
        url,
        finalUrl: cached.finalUrl,
        title: cached.title,
        content: cached.content,
        fetchedAt: cached.fetchedAt,
        fromCache: true,
        truncated: cached.content.length >= env.TOM_MAX_CONTENT_CHARS,
      });
    }

    const start = await assertTomSafeUrl(url);
    const { finalUrl: fetchFinal, body } = await fetchFollowingRedirects(start);
    let finalUrl = fetchFinal;
    let { title, text } = extractReadable(body, fetchFinal.href);

    const chromePath = resolveChromeExecutable(env.TOM_CHROME_PATH);
    if (chromePath && pageNeedsJavascript(body, text, env.TOM_JS_MIN_CHARS)) {
      try {
        await throttle(start.hostname);
        const rendered = await renderWithChrome(start.href);
        if (rendered) {
          await assertTomSafeUrl(rendered.finalUrl);
          const readable = extractReadable(rendered.html, rendered.finalUrl);
          if (readable.text.length >= text.length) {
            title = readable.title ?? title;
            text = readable.text;
            finalUrl = new URL(rendered.finalUrl);
          }
        }
      } catch {
        // Keep the fetch extract. Chrome is an upgrade for JS shells, not a second source of truth.
      }
    }

    const truncated = text.length > env.TOM_MAX_CONTENT_CHARS;
    const content = truncated ? text.slice(0, env.TOM_MAX_CONTENT_CHARS) : text;
    const fetchedAt = new Date();

    await db
      .insert(webFetchCache)
      .values({
        url,
        finalUrl: finalUrl.href,
        title,
        content,
        fetchedAt,
        expiresAt: sql`NOW() + (${env.TOM_CACHE_TTL_MINUTES} * INTERVAL '1 minute')`,
      })
      .onConflictDoUpdate({
        target: webFetchCache.url,
        set: {
          finalUrl: finalUrl.href,
          title,
          content,
          fetchedAt,
          expiresAt: sql`NOW() + (${env.TOM_CACHE_TTL_MINUTES} * INTERVAL '1 minute')`,
        },
      });

    return WebFetchResultSchema.parse({
      url,
      finalUrl: finalUrl.href,
      title,
      content,
      fetchedAt,
      fromCache: false,
      truncated,
    });
  }
}
