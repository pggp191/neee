import { z } from 'zod';
import * as dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRootEnv = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.env');
dotenv.config({ path: repoRootEnv });
dotenv.config();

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
  JWT_EXPIRY: z.string().default('15m'),
  CORS_ORIGIN: z.string().default('http://localhost:4173,http://localhost:5173'),

  OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
  MODEL_TIER: z.enum(['bootstrap', 'mixed', 'distilled']).default('bootstrap'),
  MODEL_ROUTER: z.string().default('qwen2.5:14b'),
  MODEL_VISION: z.string().default('qwen2.5vl:7b'),
  MODEL_CODER: z.string().default('qwen2.5-coder:7b'),
  MODEL_REASONING: z.string().default('deepseek-r1:8b'),
  MODEL_ROUTER_SLM: z.string().default('gwen-router:v2'),
  MODEL_VISION_SLM: z.string().default('gwen-stark:v2'),
  MODEL_LANG_SLM: z.string().default('gwen-ferb:v2'),

  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_ADMIN_CHAT_ID: z.string().min(1),
  TELEGRAM_WEBHOOK_SECRET: z.string().min(1),

  MEDIA_STORAGE_PATH: z.string().default('./uploads/documents'),
  MAX_FILE_SIZE_MB: z.coerce.number().positive().default(15),

  OUTBOX_LEASE_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  WEAK_AI_KNN_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  CLOCK_SKEW_WARN_MS: z.coerce.number().int().positive().default(2000),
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

  MODEL_AUDITOR: z.string().default('deepseek-r1:8b'),
  DATABASE_URL_READONLY: z.string().url().optional(),
  SQL_GUARD_MAX_ROWS: z.coerce.number().int().positive().default(500),
  SQL_GUARD_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

  TOM_SEARCH_PROVIDER: z.string().default('duckduckgo'),
  TOM_MAX_CONTENT_CHARS: z.coerce.number().int().positive().default(20_000),
  TOM_FETCH_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  TOM_MIN_REQUEST_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  TOM_CACHE_TTL_MINUTES: z.coerce.number().int().positive().default(1440),

  WHATSAPP_AUTH_DIR: z.string().default('./data/whatsapp_auth'),
  STACY_BURST_WINDOW_MS: z.coerce.number().int().positive().default(10_000),
  STACY_MAX_INFLIGHT_PER_CONTACT: z.coerce.number().int().positive().default(1),

  WHISPER_BIN_PATH: z.string().default('./infra/bin/whisper/main.exe'),
  WHISPER_MODEL_PATH: z.string().default('./infra/bin/whisper/ggml-small.bin'),
  FFMPEG_BIN_PATH: z.string().default('ffmpeg'),
  WHISPER_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.6),
  WHISPER_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  WHISPER_KILL_GRACE_MS: z.coerce.number().int().positive().default(2000),
  VOICE_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
});

export const env = EnvSchema.parse(process.env);
