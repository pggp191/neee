import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  BOOT_FORBIDDEN_READ_TABLES,
  collectFatalReasons,
  collectLoudReasons,
  drizzleJournalTagCount,
  evaluateTelegramWebhookInfo,
  interpretReadonlyProbe,
  migrationsAreCurrent,
  missingOllamaTags,
  ollamaTagPresent,
  onnxWeightsPresent,
  queueDepthFromCounts,
  requiredOllamaTags,
  WEBHOOK_ERROR_RECENT_SECONDS,
  WEBHOOK_PENDING_HIGH,
  whisperFilesPresent,
  type BootCheck,
} from './preflight_rules.js';
import { GREY_READABLE_TABLES } from '../sql_guard/allowlist.js';
import { WorkstationHealthSchema } from '@gwen/shared';

describe('queueDepthFromCounts', () => {
  it('sums wait/waiting/active/delayed/paused and ignores completed', () => {
    assert.equal(
      queueDepthFromCounts({ wait: 2, waiting: 1, active: 3, delayed: 4, paused: 1, completed: 99 }),
      11,
    );
    assert.equal(queueDepthFromCounts({}), 0);
  });
});

describe('drizzle migrations current', () => {
  it('counts journal entries and requires applied >= journal', () => {
    const journal = JSON.stringify({
      version: '6',
      entries: [{ tag: '0000_a' }, { tag: '0001_b' }],
    });
    assert.equal(drizzleJournalTagCount(journal), 2);
    assert.equal(migrationsAreCurrent(2, 2), true);
    assert.equal(migrationsAreCurrent(2, 1), false);
    assert.equal(migrationsAreCurrent(0, 0), false);
  });
});

describe('ollama tag matching', () => {
  it('requires router vision coder auditor at bootstrap, plus Ferb SLM when distilled', () => {
    assert.deepEqual(
      requiredOllamaTags({
        tier: 'bootstrap',
        router: 'qwen2.5:14b',
        vision: 'qwen2.5vl:7b',
        coder: 'qwen2.5-coder:7b',
        auditor: 'deepseek-r1:8b',
        langSlm: 'gwen-ferb:v2',
      }),
      ['qwen2.5:14b', 'qwen2.5vl:7b', 'qwen2.5-coder:7b', 'deepseek-r1:8b'],
    );
    const distilled = requiredOllamaTags({
      tier: 'distilled',
      router: 'qwen2.5:14b',
      vision: 'qwen2.5vl:7b',
      coder: 'qwen2.5-coder:7b',
      auditor: 'deepseek-r1:8b',
      langSlm: 'gwen-ferb:v2',
    });
    assert.equal(distilled.includes('gwen-ferb:v2'), true);
  });

  it('treats :latest and quant suffixes as the same pin', () => {
    assert.equal(ollamaTagPresent(['qwen2.5:14b:latest'], 'qwen2.5:14b'), true);
    assert.equal(ollamaTagPresent(['qwen2.5:14b-q4_K_M'], 'qwen2.5:14b'), true);
    assert.equal(ollamaTagPresent(['qwen2.5:7b'], 'qwen2.5:14b'), false);
    assert.deepEqual(missingOllamaTags(['qwen2.5:14b'], ['qwen2.5:14b', 'qwen2.5vl:7b']), ['qwen2.5vl:7b']);
  });
});

describe('evaluateTelegramWebhookInfo', () => {
  const expected = 'https://gwen-hitl.trycloudflare.com/webhooks/telegram';
  const nowSec = 1_800_000_000;

  it('passes when live url matches and there is no recent error backlog', () => {
    const result = evaluateTelegramWebhookInfo({
      expectedUrl: expected,
      liveUrl: `${expected}/`,
      lastErrorDate: null,
      pendingUpdateCount: 0,
      nowSec,
    });
    assert.equal(result.ok, true);
  });

  it('fails on url mismatch, recent last_error_date, or high pending_update_count', () => {
    const mismatch = evaluateTelegramWebhookInfo({
      expectedUrl: expected,
      liveUrl: 'https://old-tunnel.example/webhooks/telegram',
      lastErrorDate: null,
      pendingUpdateCount: 0,
      nowSec,
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.match(mismatch.reason, /url does not match/);

    const recent = evaluateTelegramWebhookInfo({
      expectedUrl: expected,
      liveUrl: expected,
      lastErrorDate: nowSec - 60,
      pendingUpdateCount: 0,
      nowSec,
    });
    assert.equal(recent.ok, false);

    const staleError = evaluateTelegramWebhookInfo({
      expectedUrl: expected,
      liveUrl: expected,
      lastErrorDate: nowSec - WEBHOOK_ERROR_RECENT_SECONDS - 1,
      pendingUpdateCount: 0,
      nowSec,
    });
    assert.equal(staleError.ok, true);

    const backlog = evaluateTelegramWebhookInfo({
      expectedUrl: expected,
      liveUrl: expected,
      lastErrorDate: null,
      pendingUpdateCount: WEBHOOK_PENDING_HIGH,
      nowSec,
    });
    assert.equal(backlog.ok, false);
  });
});

describe('interpretReadonlyProbe', () => {
  it('fails if a write succeeded even when SELECTs look correct', () => {
    const allowlist = GREY_READABLE_TABLES.map((table) => ({ table, outcome: 'ok' as const }));
    const forbidden = BOOT_FORBIDDEN_READ_TABLES.map((table) => ({ table, outcome: 'denied' as const }));
    const result = interpretReadonlyProbe({ writeSucceeded: true, allowlist, forbidden });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /accepted a write/);
  });

  it('requires allowlist readable and the forbidden tables denied', () => {
    const allowlist = GREY_READABLE_TABLES.map((table) => ({ table, outcome: 'ok' as const }));
    const forbidden = BOOT_FORBIDDEN_READ_TABLES.map((table) => ({ table, outcome: 'denied' as const }));
    assert.equal(interpretReadonlyProbe({ writeSucceeded: false, allowlist, forbidden }).ok, true);

    const unread = interpretReadonlyProbe({
      writeSucceeded: false,
      allowlist: allowlist.map((row, i) => (i === 0 ? { ...row, outcome: 'denied' } : row)),
      forbidden,
    });
    assert.equal(unread.ok, false);

    const leaked = interpretReadonlyProbe({
      writeSucceeded: false,
      allowlist,
      forbidden: forbidden.map((row, i) => (i === 0 ? { ...row, outcome: 'ok' } : row)),
    });
    assert.equal(leaked.ok, false);
    if (!leaked.ok) assert.match(leaked.reason, /users/);
  });
});

describe('whisper and onnx on-disk probes', () => {
  it('requires both whisper files and a *.onnx weight file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gwen-boot-'));
    const bin = join(dir, 'whisper.exe');
    const model = join(dir, 'ggml-small.bin');
    const onnxEmpty = join(dir, 'onnx-empty');
    const onnxFull = join(dir, 'onnx-full');
    mkdirSync(onnxEmpty);
    mkdirSync(onnxFull);
    writeFileSync(join(onnxFull, 'config.json'), '{}');

    assert.equal(whisperFilesPresent(bin, model).ok, false);
    writeFileSync(bin, 'x');
    writeFileSync(model, 'x');
    assert.equal(whisperFilesPresent(bin, model).ok, true);

    assert.equal(onnxWeightsPresent(onnxEmpty).ok, false);
    assert.equal(onnxWeightsPresent(onnxFull).ok, false);
    mkdirSync(join(onnxFull, 'Xenova'));
    writeFileSync(join(onnxFull, 'Xenova', 'model.onnx'), 'x');
    assert.equal(onnxWeightsPresent(onnxFull).ok, true);
  });
});

describe('fatal vs loud split', () => {
  it('refuses to start on fatal and keeps serving on loud', () => {
    const checks: BootCheck[] = [
      { name: 'postgres', severity: 'fatal', ok: false, reason: 'Postgres unreachable' },
      { name: 'ollama', severity: 'loud', ok: false, reason: 'Ollama missing pinned tags' },
    ];
    assert.deepEqual(collectFatalReasons(checks), ['Postgres unreachable']);
    assert.deepEqual(collectLoudReasons(checks), ['Ollama missing pinned tags']);
  });
});

describe('WorkstationHealthSchema', () => {
  it('requires P1/P2 depths and per-dependency blockers without secrets', () => {
    const parsed = WorkstationHealthSchema.parse({
      status: 'degraded',
      timestamp: '2026-09-10T11:00:00.000Z',
      postgres: { ok: true },
      redis: { ok: true },
      vector: { ok: true },
      migrationsCurrent: true,
      clockSkewMs: 12,
      unalertedDeadLetters: 0,
      p1QueueDepth: 2,
      p2QueueDepth: 1,
      affinity: {
        loadedModel: null,
        waiting: 0,
        inFlight: 0,
        swaps: 0,
        jobs: 0,
        gpuSlots: 1,
      },
      telegramDispatchReady: false,
      telegramDispatchBlocker: 'TELEGRAM_BOT_TOKEN is still the placeholder; set the BotFather token',
      telegramWebhookReady: false,
      telegramWebhookBlocker: 'TELEGRAM_WEBHOOK_URL is still the Cloudflare tunnel placeholder',
      telegramWebhookLive: { ok: false, blocker: 'getWebhookInfo url does not match TELEGRAM_WEBHOOK_URL' },
      ollama: { ok: true, blocker: null },
      whisper: { ok: false, blocker: 'whisper binary missing: ./infra/bin/whisper/whisper.exe' },
      onnx: { ok: false, blocker: 'ONNX model dir empty: ./infra/bin/onnx' },
      readonly: { ok: true, skipped: true, blocker: 'DATABASE_URL_READONLY unset; Grey returns 503' },
    });
    assert.equal(parsed.p1QueueDepth, 2);
    assert.equal(parsed.p2QueueDepth, 1);
    const blob = JSON.stringify(parsed);
    assert.equal(blob.includes('postgresql://'), false);
    assert.equal(blob.includes('JWT'), false);
  });
});
