import { lookup } from 'node:dns/promises';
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

const lastHostHit = new Map<string, number>();

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((nums[0] << 24) >>> 0) + (nums[1] << 16) + (nums[2] << 8) + nums[3]) >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const inRange = (start: string, prefix: number) => {
    const base = ipv4ToInt(start);
    if (base === null) return true;
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (n & mask) === (base & mask);
  };
  return (
    inRange('0.0.0.0', 8) ||
    inRange('127.0.0.0', 8) ||
    inRange('10.0.0.0', 8) ||
    inRange('172.16.0.0', 12) ||
    inRange('192.168.0.0', 16) ||
    inRange('169.254.0.0', 16) ||
    inRange('100.64.0.0', 10) ||
    inRange('198.18.0.0', 15) ||
    inRange('224.0.0.0', 4) ||
    inRange('240.0.0.0', 4) ||
    ip === '255.255.255.255'
  );
}

function isBlockedAddress(address: string, family: number): boolean {
  if (family === 4) return isBlockedIpv4(address);
  const addr = address.toLowerCase();
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedIpv4(mapped[1]);
  if (addr === '::1' || addr === '::') return true;
  if (addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe80') || addr.startsWith('ff')) {
    return true;
  }
  return false;
}

export async function assertTomSafeUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http(s) URLs are allowed');
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Loopback host is not allowed');
  }
  if (ipv4ToInt(host) !== null && isBlockedIpv4(host)) {
    throw new Error('Private IP is not allowed');
  }
  if (host.includes(':')) {
    const v6 = host.replace(/^\[/, '').replace(/\]$/, '');
    if (isBlockedAddress(v6, 6)) {
      throw new Error('IPv6 unique-local / loopback is not allowed');
    }
  }
  const resolved = await lookup(host, { all: true, verbatim: true });
  if (resolved.length === 0) {
    throw new Error('Host did not resolve');
  }
  for (const rec of resolved) {
    if (isBlockedAddress(rec.address, rec.family)) {
      throw new Error('Resolved address is private');
    }
  }
  return url;
}

async function throttle(host: string): Promise<void> {
  const last = lastHostHit.get(host) ?? 0;
  const wait = env.TOM_MIN_REQUEST_INTERVAL_MS - (Date.now() - last);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastHostHit.set(host, Date.now());
}

function htmlToText(html: string): { title: string | null; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : null;
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { title, text: stripped };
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
    const { finalUrl, body } = await fetchFollowingRedirects(start);
    const { title, text } = htmlToText(body);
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
