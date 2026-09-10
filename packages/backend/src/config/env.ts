import { z } from 'zod';
import * as dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tls from 'node:tls';

const repoRootEnv = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.env');
dotenv.config({ path: repoRootEnv, override: true });
dotenv.config();

/**
 * Node 24's bundled Mozilla CAs do not include the Windows store. curl/Telegram
 * desktop use Schannel, so Bot API `fetch` fails with UNABLE_TO_VERIFY_LEAF_SIGNATURE
 * until we merge `tls.getCACertificates('system')`. Node 20 has no such API — skip.
 */
function trustOsCertificateStore(): void {
  const tlsWithStore = tls as typeof tls & {
    getCACertificates?: (scope?: string) => string[];
    setDefaultCACertificates?: (certs: readonly string[]) => void;
  };
  if (
    typeof tlsWithStore.getCACertificates !== 'function' ||
    typeof tlsWithStore.setDefaultCACertificates !== 'function'
  ) {
    return;
  }
  try {
    tlsWithStore.setDefaultCACertificates([
      ...tlsWithStore.getCACertificates(),
      ...tlsWithStore.getCACertificates('system'),
    ]);
  } catch {
    // Keep Node's bundled CAs if the OS store cannot be read.
  }
}

trustOsCertificateStore();

/** Strip dotenv wrapping quotes and Windows CR so Bot API URLs do not 404. */
function stripEnvString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return value.trim().replace(/^["']|["']$/g, '');
}

const envBool = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === '') return defaultValue;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      return ['true', '1', 'yes'].includes(value.toLowerCase());
    }
    return defaultValue;
  }, z.boolean());

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('127.0.0.1'),

  DATABASE_URL: z.string().url(),
  REDIS_HOST: z.string().default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_PASSWORD: z.string().min(1),

  JWT_SECRET: z.string().min(16),
  JWT_EXPIRY: z.string().default('8h'),
  CORS_ORIGIN: z.string().default('http://localhost:4173,http://localhost:5173,http://127.0.0.1:4173,http://127.0.0.1:5173'),
  /** Single origin stamped into Telegram "Edit in PWA" links. CORS_ORIGIN is the allowlist. */
  PWA_ORIGIN: z.preprocess(stripEnvString, z.string().url().default('http://127.0.0.1:5173')),

  OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
  MODEL_TIER: z.enum(['bootstrap', 'mixed', 'distilled']).default('bootstrap'),
  MODEL_ROUTER: z.string().default('qwen2.5:14b'),
  MODEL_VISION: z.string().default('qwen2.5vl:7b'),
  MODEL_CODER: z.string().default('qwen2.5-coder:7b'),
  MODEL_REASONING: z.string().default('deepseek-r1:8b'),
  MODEL_ROUTER_SLM: z.string().default('gwen-router:v2'),
  MODEL_VISION_SLM: z.string().default('gwen-stark:v2'),
  MODEL_LANG_SLM: z.string().default('gwen-ferb:v2'),

  TELEGRAM_BOT_TOKEN: z.preprocess(stripEnvString, z.string().min(1)),
  TELEGRAM_ADMIN_CHAT_ID: z.preprocess(stripEnvString, z.string().min(1)),
  TELEGRAM_WEBHOOK_SECRET: z.preprocess(stripEnvString, z.string().min(1)),
  TELEGRAM_WEBHOOK_URL: z.preprocess(stripEnvString, z.string().url()),

  // First admin (W15 / Telegram actor). Placeholders are refused by seed_admin.ts.
  SEED_ADMIN_EMAIL: z.string().email().default('admin@example.com'),
  SEED_ADMIN_PASSWORD: z.string().min(1).default('change_me_before_first_run'),
  SEED_ADMIN_TELEGRAM_ID: z.string().min(1).default('your_numeric_telegram_user_id'),

  MEDIA_STORAGE_PATH: z.string().default('./uploads/documents'),
  MAX_FILE_SIZE_MB: z.coerce.number().positive().default(15),

  OUTBOX_LEASE_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  MIN_TRAINING_SAMPLES: z.coerce.number().int().positive().default(200),
  TRUST_MIN_SAMPLES: z.coerce.number().int().positive().default(20),
  WEAK_AI_ENABLED: envBool(false),
  WEAK_AI_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.9),
  WEAK_AI_MIN_MARGIN: z.coerce.number().min(0).max(1).default(0.08),
  WEAK_AI_SHADOW_SAMPLES: z.coerce.number().int().positive().default(200),
  WEAK_AI_KNN_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  TEMPLATE_MATCHING_ENABLED: envBool(false),
  TEMPLATE_MIN_ANCHOR_MATCHES: z.coerce.number().int().positive().default(2),
  TEMPLATE_MAX_FAILURES: z.coerce.number().int().positive().default(3),
  GOLDEN_SET_PATH: z.string().default('data/golden_set.jsonl'),
  /** Production freeze floor (File 08). Example fixtures cannot promote. */
  GOLDEN_SET_MIN_SAMPLES: z.coerce.number().int().positive().default(50),
  CLOCK_SKEW_WARN_MS: z.coerce.number().int().positive().default(2000),
  MODEL_AFFINITY_MAX_WAIT_MS: z.coerce.number().int().positive().default(30_000),
  /** Ollama-side cap. Fastify still serialises generates; never two models in flight. */
  OLLAMA_MAX_LOADED_MODELS: z.coerce.number().int().positive().default(1),
  /** Loud getWebhookInfo vs TELEGRAM_WEBHOOK_URL. Off in tests / no tunnel. */
  BOOT_CHECK_TELEGRAM_WEBHOOK: envBool(true),
  /** Loud Ollama /api/tags for pinned MODEL_* tags. Off when the GPU is down. */
  BOOT_CHECK_OLLAMA: envBool(true),
  ONNX_MODEL_PATH: z.string().default('./infra/bin/onnx'),
  FUSE_LEDGER_THRESHOLD: z.coerce.number().min(0).max(1).default(0.3),

  TALLY_HOST: z.string().default('127.0.0.1'),
  TALLY_PORT: z.coerce.number().int().positive().default(9000),
  TALLY_SYNC_ENABLED: envBool(false),
  TALLY_COMPANY_NAME: z.string().default('My Company Pvt Ltd'),

  VOUCHER_PREFIX_PURCHASE: z.string().default('PUR'),
  VOUCHER_NUMBER_PAD: z.coerce.number().int().positive().default(4),

  STARK_IMAGE_MAX_EDGE_PX: z.coerce.number().int().positive().default(1920),
  STARK_IMAGE_RETRY_EDGE_PX: z.coerce.number().int().positive().default(2560),
  PDF_TEXT_MIN_CHARS_PER_PAGE: z.coerce.number().int().min(1).default(50),
  PDF_MAX_PAGES: z.coerce.number().int().positive().default(20),
  LIBRARY_MAX_PAGES: z.coerce.number().int().positive().default(800),
  LIBRARY_STORAGE_PATH: z.string().default('./uploads/library'),
  LIBRARY_INGEST_PAGES_PER_JOB: z.coerce.number().int().positive().default(20),

  MODEL_AUDITOR: z.string().default('deepseek-r1:8b'),
  DATABASE_URL_READONLY: z.string().url().optional(),
  SQL_GUARD_MAX_ROWS: z.coerce.number().int().positive().default(500),
  SQL_GUARD_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  TOM_SEARCH_PROVIDER: z.string().default('duckduckgo'),
  TOM_MAX_CONTENT_CHARS: z.coerce.number().int().positive().default(20_000),
  TOM_FETCH_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  TOM_MIN_REQUEST_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  TOM_CACHE_TTL_MINUTES: z.coerce.number().int().positive().default(1440),
  /** Empty = discover Chrome on disk, or skip JS render and keep fetch text. */
  TOM_CHROME_PATH: z.string().default(''),
  TOM_CHROME_RESTART_AFTER_FETCHES: z.coerce.number().int().positive().default(50),
  TOM_JS_MIN_CHARS: z.coerce.number().int().positive().default(200),

  WHATSAPP_AUTH_DIR: z.string().default('./data/whatsapp_auth'),
  STACY_BURST_WINDOW_MS: z.coerce.number().int().positive().default(10_000),
  STACY_MAX_INFLIGHT_PER_CONTACT: z.coerce.number().int().positive().default(1),

  WHISPER_BIN_PATH: z.string().default('./infra/bin/whisper/whisper.exe'),
  WHISPER_MODEL_PATH: z.string().default('./infra/bin/whisper/ggml-small.bin'),
  FFMPEG_BIN_PATH: z.string().default('./infra/bin/whisper/ffmpeg.exe'),
  WHISPER_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.6),
  WHISPER_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  WHISPER_KILL_GRACE_MS: z.coerce.number().int().positive().default(2000),
  VOICE_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
});

export const env = EnvSchema.parse(process.env);
