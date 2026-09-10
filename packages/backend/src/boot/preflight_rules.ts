import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, '../../../../');
export const DRIZZLE_JOURNAL_PATH = resolve(here, '../../drizzle/meta/_journal.json');

export const WEBHOOK_ERROR_RECENT_SECONDS = 3600;
export const WEBHOOK_PENDING_HIGH = 10;

/** CLAUDE.md §11 names these as must-not-read (W11 + W17). */
export const BOOT_FORBIDDEN_READ_TABLES = [
  'users',
  'outbox_events',
  'intent_embeddings',
  'ledger_embeddings',
  'library_documents',
  'library_chunks',
] as const;

export type BootSeverity = 'fatal' | 'loud';

export type BootCheck = {
  name: string;
  severity: BootSeverity;
  ok: boolean;
  reason: string | null;
};

export function queueDepthFromCounts(counts: Record<string, number | undefined>): number {
  const keys = ['wait', 'waiting', 'active', 'delayed', 'paused'] as const;
  let total = 0;
  for (const key of keys) {
    const n = counts[key];
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) total += n;
  }
  return total;
}

export function drizzleJournalTagCount(journalJson: string): number {
  const parsed = JSON.parse(journalJson) as { entries?: unknown };
  return Array.isArray(parsed.entries) ? parsed.entries.length : 0;
}

export function migrationsAreCurrent(journalCount: number, appliedCount: number): boolean {
  return journalCount > 0 && appliedCount >= journalCount;
}

export function requiredOllamaTags(input: {
  tier: 'bootstrap' | 'mixed' | 'distilled';
  router: string;
  vision: string;
  coder: string;
  auditor: string;
  langSlm: string;
}): string[] {
  const tags = [input.router, input.vision, input.coder, input.auditor];
  if (input.tier === 'distilled') tags.push(input.langSlm);
  return [...new Set(tags.filter((tag) => tag.trim().length > 0))];
}

export function ollamaTagPresent(installed: string[], required: string): boolean {
  const want = required.replace(/:latest$/i, '');
  return installed.some((raw) => {
    const have = raw.replace(/:latest$/i, '');
    return have === want || have.startsWith(`${want}-`);
  });
}

export function missingOllamaTags(installed: string[], required: string[]): string[] {
  return required.filter((tag) => !ollamaTagPresent(installed, tag));
}

export function normalizeWebhookUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function evaluateTelegramWebhookInfo(input: {
  expectedUrl: string;
  liveUrl: string;
  lastErrorDate: number | null;
  pendingUpdateCount: number;
  nowSec: number;
}): { ok: true } | { ok: false; reason: string } {
  const reasons: string[] = [];
  if (normalizeWebhookUrl(input.liveUrl) !== normalizeWebhookUrl(input.expectedUrl)) {
    reasons.push('getWebhookInfo url does not match TELEGRAM_WEBHOOK_URL');
  }
  if (
    input.lastErrorDate != null &&
    input.nowSec - input.lastErrorDate <= WEBHOOK_ERROR_RECENT_SECONDS
  ) {
    reasons.push('Telegram last_error_date is recent');
  }
  if (input.pendingUpdateCount >= WEBHOOK_PENDING_HIGH) {
    reasons.push(`Telegram pending_update_count is ${input.pendingUpdateCount}`);
  }
  if (reasons.length === 0) return { ok: true };
  return { ok: false, reason: reasons.join('; ') };
}

export type TableProbeOutcome = 'ok' | 'denied' | 'error';

export function interpretReadonlyProbe(input: {
  writeSucceeded: boolean;
  allowlist: Array<{ table: string; outcome: TableProbeOutcome }>;
  forbidden: Array<{ table: string; outcome: TableProbeOutcome }>;
}): { ok: true } | { ok: false; reason: string } {
  if (input.writeSucceeded) {
    return { ok: false, reason: 'gwen_readonly accepted a write; grant is not read-only' };
  }
  const unread = input.allowlist.filter((row) => row.outcome !== 'ok').map((row) => row.table);
  if (unread.length > 0) {
    return { ok: false, reason: `gwen_readonly cannot SELECT allowlist: ${unread.join(', ')}` };
  }
  const leaked = input.forbidden.filter((row) => row.outcome === 'ok').map((row) => row.table);
  if (leaked.length > 0) {
    return { ok: false, reason: `gwen_readonly can SELECT forbidden: ${leaked.join(', ')}` };
  }
  const weird = input.forbidden.filter((row) => row.outcome === 'error').map((row) => row.table);
  if (weird.length > 0) {
    return { ok: false, reason: `gwen_readonly probe error on forbidden: ${weird.join(', ')}` };
  }
  return { ok: true };
}

export function resolveRepoPath(p: string): string {
  return isAbsolute(p) ? p : resolve(REPO_ROOT, p);
}

export function whisperFilesPresent(binPath: string, modelPath: string): { ok: true } | { ok: false; reason: string } {
  const bin = resolveRepoPath(binPath);
  const model = resolveRepoPath(modelPath);
  if (!existsSync(bin) || !statSync(bin).isFile()) {
    return { ok: false, reason: `whisper binary missing: ${binPath}` };
  }
  if (!existsSync(model) || !statSync(model).isFile()) {
    return { ok: false, reason: `whisper ggml model missing: ${modelPath}` };
  }
  return { ok: true };
}

export function onnxWeightsPresent(modelDir: string): { ok: true } | { ok: false; reason: string } {
  const dir = resolveRepoPath(modelDir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, reason: `ONNX model dir missing: ${modelDir}` };
  }
  if (!dirHasOnnxFile(dir)) {
    return { ok: false, reason: `ONNX model dir has no .onnx weights: ${modelDir}` };
  }
  return { ok: true };
}

function dirHasOnnxFile(dir: string): boolean {
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return false;
  }
  for (const name of entries) {
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (dirHasOnnxFile(full)) return true;
    } else if (name.toLowerCase().endsWith('.onnx')) {
      return true;
    }
  }
  return false;
}

export function collectFatalReasons(checks: BootCheck[]): string[] {
  return checks.filter((check) => check.severity === 'fatal' && !check.ok).map((check) => check.reason ?? check.name);
}

export function collectLoudReasons(checks: BootCheck[]): string[] {
  return checks.filter((check) => check.severity === 'loud' && !check.ok).map((check) => check.reason ?? check.name);
}
