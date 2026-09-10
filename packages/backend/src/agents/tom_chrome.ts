/**
 * Tom headless Chrome. Workflow: W9. Owner: Tom (no model). 0 VRAM.
 *
 * Keep Chromium's sandbox. Do not pass a disabled-sandbox launch flag.
 * SSRF before goto and on every intercepted request plus the final URL. Not
 * Playwright (that is PWA verification). Not Stacy. userDataDir is never
 * under uploads/.
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'puppeteer-core';
import { env } from '../config/env.js';
import { assertTomSafeUrl } from './tom_ssrf.js';

let browser: Browser | null = null;
let chromeFetches = 0;
let launchLock: Promise<void> = Promise.resolve();

export function chromeLaunchArgs(): string[] {
  return [
    '--disable-extensions',
    '--disable-sync',
    '--mute-audio',
    '--no-first-run',
  ];
}

export function chromeUserDataDir(): string {
  return join(tmpdir(), 'gwen-tom-chrome');
}

export function shouldRestartChrome(fetchCount: number, cap: number): boolean {
  return cap > 0 && fetchCount >= cap;
}

export function resolveChromeExecutable(configured: string): string | null {
  const candidates = [
    configured.trim(),
    process.env.CHROME_PATH?.trim() ?? '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

export async function chromeRequestAllowed(raw: string): Promise<boolean> {
  if (
    raw.startsWith('data:') ||
    raw.startsWith('about:') ||
    raw.startsWith('blob:') ||
    raw === 'https://' ||
    raw === 'http://'
  ) {
    return true;
  }
  try {
    await assertTomSafeUrl(raw);
    return true;
  } catch {
    return false;
  }
}

async function withLaunchLock<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const previous = launchLock;
  launchLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function closeBrowser(): Promise<void> {
  const current = browser;
  browser = null;
  chromeFetches = 0;
  if (!current) return;
  try {
    await current.close();
  } catch {
    // Best-effort drain on Fastify shutdown.
  }
}

async function ensureBrowser(): Promise<Browser | null> {
  const executablePath = resolveChromeExecutable(env.TOM_CHROME_PATH);
  if (!executablePath) return null;
  if (browser && shouldRestartChrome(chromeFetches, env.TOM_CHROME_RESTART_AFTER_FETCHES)) {
    await closeBrowser();
  }
  if (browser) return browser;
  const puppeteer = await import('puppeteer-core');
  browser = await puppeteer.default.launch({
    headless: true,
    executablePath,
    args: chromeLaunchArgs(),
    userDataDir: chromeUserDataDir(),
    timeout: env.TOM_FETCH_TIMEOUT_MS,
  });
  chromeFetches = 0;
  return browser;
}

async function attachSsrfGuard(page: Page): Promise<void> {
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    void chromeRequestAllowed(request.url()).then((ok) => {
      if (ok) return request.continue();
      return request.abort('blockedbyclient');
    }).catch(() => request.abort('failed'));
  });
}

export async function renderWithChrome(
  url: string,
): Promise<{ finalUrl: string; html: string } | null> {
  return withLaunchLock(async () => {
    const instance = await ensureBrowser();
    if (!instance) return null;
    await assertTomSafeUrl(url);
    const page = await instance.newPage();
    try {
      await attachSsrfGuard(page);
      const response = await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: env.TOM_FETCH_TIMEOUT_MS,
      });
      const finalUrl = page.url();
      await assertTomSafeUrl(finalUrl);
      if (!response || !response.ok()) {
        throw new Error(`Chrome navigation failed: ${response?.status() ?? 'no response'}`);
      }
      const html = await page.content();
      chromeFetches += 1;
      return { finalUrl, html };
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}

export async function closeTomChrome(): Promise<void> {
  await withLaunchLock(() => closeBrowser());
}
