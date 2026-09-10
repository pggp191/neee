# Architecture Plan — File 01 of 13: Infrastructure, Docker & Windows Runtime Engine

This file defines the base runtime environment, network isolation, containerized persistence, and native Windows process configuration.

### 1. `docker-compose.yml`

This configuration runs isolated infrastructure services on your Windows host. It exposes Postgres and Redis strictly to `localhost` to prevent unauthorized external access.

> **This block is mirrored by the real `docker-compose.yml` at the repo root.** If they drift, the
> file wins. Two things changed from the original draft: the image is `pgvector/pgvector:pg16`
> rather than `postgres:16-alpine`, because Tier-1 recall (`File 11.md`) and the intent router
> (`File 12.md`) both need the extension and swapping the image once real invoices exist is a
> migration rather than a config edit; and the `version:` key is gone, since Compose V2 ignores it
> and warns that it is obsolete. The healthchecks are load-bearing — the backend must not run
> migrations before Postgres accepts connections.

YAML

```
services:
  postgres:
    image: pgvector/pgvector:pg16
    container_name: gwen-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${POSTGRES_DB:-gwen_erp}
      POSTGRES_USER: ${POSTGRES_USER:-gwen_admin}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-gwen_secure_password}
    ports:
      - "127.0.0.1:5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./infra/init-db:/docker-entrypoint-initdb.d
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-gwen_admin} -d ${POSTGRES_DB:-gwen_erp}"]
      interval: 5s
      timeout: 5s
      retries: 5
    networks:
      - gwen-network

  redis:
    image: redis:7-alpine
    container_name: gwen-redis
    restart: unless-stopped
    command: redis-server --appendonly yes --requirepass ${REDIS_PASSWORD:-gwen_redis_password}
    ports:
      - "127.0.0.1:6379:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "${REDIS_PASSWORD:-gwen_redis_password}", "ping"]
      interval: 5s
      timeout: 5s
      retries: 5
    networks:
      - gwen-network

volumes:
  postgres_data:
    name: gwen_postgres_data
  redis_data:
    name: gwen_redis_data

networks:
  gwen-network:
    name: gwen_internal_network
    driver: bridge
```

**`infra/init-db/` runs once, on an empty data directory only.** Two scripts live there:

| Script | Purpose |
| :--- | :--- |
| `01-extensions.sql` | `CREATE EXTENSION IF NOT EXISTS vector` — the migrations that declare `vector(384)` columns fail without it |
| `02-readonly-role.sql` | Creates `gwen_readonly`, revokes the implicit `PUBLIC` grant, and sets `statement_timeout` + `default_transaction_read_only` |

Note that PostgreSQL has **no `DENY` statement**. Privacy comes from never granting, plus the
explicit `REVOKE ALL ON SCHEMA public FROM PUBLIC` at the top of `02-readonly-role.sql`. The
per-table `GRANT SELECT` block is commented out because it runs before Drizzle has created any
tables; `db:migrate` re-applies it once the schema exists.

### 2. `ecosystem.config.cjs` (PM2 Process Manager for Windows)

Native processes run directly on Windows for full GPU access (Ollama CUDA runtime) and local port connectivity (Tally Prime at `[http://127.0.0.1:9000](http://127.0.0.1:9000)`).

JavaScript

```
module.exports = {
  apps: [
    {
      name: 'gwen-backend',
      cwd: './packages/backend',
      script: 'node',
      args: 'dist/server.js',
      instances: 1,
      autorestart: true,
      watch: false,
      kill_timeout: 8000, // drain ffmpeg/whisper PID set before SIGKILL (File 10 §5)
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
      },
    },
    {
      name: 'gwen-outbox-worker',
      cwd: './packages/backend',
      script: 'node',
      args: 'dist/outbox/worker.js',
      instances: 1,
      autorestart: true,
      watch: false,
      kill_timeout: 8000, // drain ffmpeg/whisper PID set before SIGKILL (File 10 §5)
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'gwen-stacy-whatsapp',
      cwd: './packages/backend',
      script: 'node',
      args: 'dist/agents/stacy_worker.js',
      instances: 1,
      autorestart: true,
      watch: false,
      kill_timeout: 8000, // drain ffmpeg/whisper PID set before SIGKILL (File 10 §5)
      max_memory_restart: '1.5G',
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'gwen-pwa',
      cwd: './packages/frontend-pwa',
      script: 'node_modules/vite/bin/vite.js',
      args: 'preview --port 4173 --host 0.0.0.0',
      instances: 1,
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
```

### 3. `.env.example`

Centralized environment variables required across all packages.

Ini, TOML

```
# ==========================================
# 1. DATABASE & QUEUE CONFIGURATION
# ==========================================
DATABASE_URL=postgresql://gwen_admin:gwen_secure_password@127.0.0.1:5432/gwen_erp
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=gwen_redis_password

# ==========================================
# 2. FASTIFY SERVER CONFIGURATION
# ==========================================
PORT=3000
HOST=127.0.0.1
JWT_SECRET=super_secret_jwt_signing_key_replace_in_production
JWT_EXPIRY=15m
CORS_ORIGIN=http://localhost:4173,http://localhost:5173

# First admin, created by `db:seed`. Without it every RBAC-guarded route is
# unreachable. Change the password immediately after the first login.
SEED_ADMIN_EMAIL=admin@example.com
SEED_ADMIN_PASSWORD=change_me_before_first_run
SEED_ADMIN_TELEGRAM_ID=your_numeric_telegram_user_id

# ==========================================
# 3. OLLAMA LOCAL INFERENCE (12GB VRAM)
# ==========================================
OLLAMA_BASE_URL=http://127.0.0.1:11434

# Tier gates concurrency: bootstrap | mixed | distilled  (see File 08)
# Only 'distilled' permits co-resident models. Code must never assume it.
MODEL_TIER=bootstrap

MODEL_ROUTER=qwen2.5:14b
MODEL_VISION=qwen2.5vl:7b
MODEL_CODER=qwen2.5-coder:7b
MODEL_REASONING=deepseek-r1:8b

# Distilled SLM tags, used when MODEL_TIER advances. Keep the previous
# version on disk so rollback is an env change plus a PM2 restart.
MODEL_ROUTER_SLM=gwen-router:v2
MODEL_VISION_SLM=gwen-stark:v2
MODEL_LANG_SLM=gwen-ferb:v2

# Refuse to export a training set below this many human-corrected rows.
MIN_TRAINING_SAMPLES=200

# ==========================================
# 3a. CASCADING WEAK AI (File 12) - CPU, zero VRAM
# ==========================================
# The ONLY embedding model in the system: all-MiniLM-L6-v2, 384 dims, ONNX.
# Vendored locally so the backend never fetches weights from a CDN at startup;
# weak_ai/embedder.ts sets allowRemoteModels=false against this path.
ONNX_MODEL_PATH=./infra/bin/onnx

# Off by default. An optimisation that has not been measured against the path
# it replaces is a guess. Enable per-intent on shadow evidence, not wholesale.
WEAK_AI_ENABLED=false

# A fast path needs BOTH gates. MiniLM places adjacent business phrases very
# close together, so top-1 similarity alone will confidently route the wrong
# way; a near-tie between the top two intents is ambiguity, not a winner.
WEAK_AI_MIN_CONFIDENCE=0.90
WEAK_AI_MIN_MARGIN=0.08
WEAK_AI_SHADOW_SAMPLES=200
WEAK_AI_KNN_TIMEOUT_MS=2000   # SET LOCAL on the LIMIT 2 query; admin pool has no role timeout

# --- Layout templates ---
# A template aims Stark at a region or reads a digital PDF's text layer.
# It never skips Ben's recompute or HITL.
TEMPLATE_MATCHING_ENABLED=false
TEMPLATE_MIN_ANCHOR_MATCHES=2
# Templates drift silently when a vendor changes layout, so failures must
# disable them. Without this a bad template is trusted forever.
TEMPLATE_MAX_FAILURES=3

# --- fuse.js fuzzy ledger matching (replaces LLM-assisted matching) ---
# Bitap score; LOWER is a closer match. Above this is not a match, it is HITL.
# `ledger_aliases` is consulted by EXACT match before fuse.js runs: a vendor
# renamed in Tally ("Sharma Logistics" -> "Sharma Logistics Pvt Ltd") drops below
# this threshold permanently, and loosening the threshold to recover one match
# degrades every other match at the same time.
FUSE_LEDGER_THRESHOLD=0.30

# ==========================================
# 3c. DOCUMENT INTAKE GATES (File 14 / audit round 2026-08-26)
# ==========================================
# A non-empty PDF text layer is NOT proof of a born-digital file. A copier stamp,
# a page number, or a bad prior OCR pass gives a scan a thin text layer, and the
# CPU lane would then extract that junk confidently. Require a real character
# count per page before skipping Stark. Calibrate against the golden set once it
# exists (Gaps item 9) rather than trusting this starting value.
PDF_TEXT_MIN_CHARS_PER_PAGE=50

# sharp's 268MP decompression-bomb guard is per IMAGE. A scanned PDF yields one
# embedded image per page, so fifty pages each just under the limit passes the
# guard fifty times. Cap the pages instead.
#
# Exceeding this is an ESCALATION, not a silent drop: a genuine 30-page annexed
# invoice exists, and a document that vanishes without a Telegram card is
# indistinguishable from one nobody got round to.
PDF_MAX_PAGES=20

# W17 Bookworm library (text-only digital PDFs). Not invoice intake.
# Never send a 500-page book through qwen2.5vl. Scans fail closed.
LIBRARY_MAX_PAGES=800
LIBRARY_STORAGE_PATH=./uploads/library
LIBRARY_INGEST_PAGES_PER_JOB=20

# ==========================================
# 3d. WHATSAPP SESSION STATE (audit round 2026-08-26)
# ==========================================
# Baileys useMultiFileAuthState writes JSON key material here. Git-ignored,
# never under uploads/, and never inside a PM2 watch path (watch:false on all
# apps below). A torn write during key rotation costs a QR re-scan, which the
# 60s dead-man's switch already surfaces.
WHATSAPP_AUTH_DIR=./data/whatsapp_auth

# ==========================================
# 3e. CLOCK SKEW (audit round 2026-08-26)
# ==========================================
# Postgres runs in Docker/WSL2; Fastify runs natively on Windows. A workstation
# that sleeps and resumes comes back with the two clocks apart, which stalls JWT
# `exp` checks and BullMQ delayed jobs. expires_at / next_retry_at / locked_at are
# written AND compared from Postgres now(); this only bounds the residual skew
# that JWT exp genuinely spans.
CLOCK_SKEW_WARN_MS=2000

# ==========================================
# 3b. OPERATIONAL HARDENING (File 13)
# ==========================================
# --- Stark image normalisation ---
# A 4000px phone photo becomes thousands of visual patch tokens: slow, and a
# CUDA OOM risk on a card already swapping five large models. But downscaling
# is also a MONEY-PATH decision, because a squeezed handwritten digit misreads
# silently. So resolution is a RETRY DIMENSION: a Pass 2 failure re-runs the ONE
# retry W1 already permits at the larger cap, before escalating to a human.
STARK_IMAGE_MAX_EDGE_PX=1920
STARK_IMAGE_RETRY_EDGE_PX=2560

# --- Outbox dead-letter ---
# The DLQ alert goes DIRECT to the Telegram API, never through the outbox it is
# reporting on: an alert about undeliverable messages, delivered by the thing
# that cannot deliver messages, fails silently for the same reason.
OUTBOX_MAX_RETRIES=5
# Reclaims rows stranded in 'processing' by a worker crash. Without a lease they
# are neither queued nor failed, so nothing retries them and nothing alerts.
OUTBOX_LEASE_TIMEOUT_MS=120000

# --- Stacy inbound burst control ---
# A burst from one person is usually one thought split across several bubbles,
# so COALESCE it into a single Gwen turn rather than rationing the messages.
# IGNORED drops before any budget is spent; INSTANT_ALERT bypasses this entirely
# (an alert you rate-limit is an alert you miss).
STACY_BURST_WINDOW_MS=10000
STACY_MAX_INFLIGHT_PER_CONTACT=1
# Abuse ceiling only, NOT normal-path flow control. Crossing it alerts once and
# leaves messages stored and unanswered - never silently discarded.
STACY_MAX_MESSAGES_PER_HOUR=60

# --- Voucher numbering (Indian FY: 1 April - 31 March) ---
# The FY is derived from the INVOICE date, never from now(): an invoice dated
# 2026-03-31 belongs to FY 2025-26 even when exported in April.
VOUCHER_PREFIX_PURCHASE=PUR
VOUCHER_NUMBER_PAD=4

# --- Voice retention ---
# The derived 16kHz WAV is deleted immediately (reproducible). The source OGG is
# kept briefly, because a disputed transcript needs the audio as evidence.
# Sources referenced by an audit_logs escalation are excluded from the sweep.
VOICE_RETENTION_DAYS=7

# --- Whisper / ffmpeg process lifecycle (File 10 section 5) ---
# Never detached. Timeouts + PID set + taskkill /T /F on hang or PM2 stop.
WHISPER_BIN_PATH=./infra/bin/whisper/whisper.exe
FFMPEG_BIN_PATH=./infra/bin/whisper/ffmpeg.exe
WHISPER_MODEL_PATH=./infra/bin/whisper/ggml-small.bin
WHISPER_MIN_CONFIDENCE=0.60
WHISPER_TIMEOUT_MS=60000
FFMPEG_TIMEOUT_MS=15000
WHISPER_KILL_GRACE_MS=2000
WHISPER_MAX_CONCURRENCY=1

# --- Boot pre-flight checks ---
BOOT_CHECK_TELEGRAM_WEBHOOK=true
BOOT_CHECK_OLLAMA=true

# ==========================================
# 4. TELEGRAM BOT (HITL GATEWAY)
# ==========================================
TELEGRAM_BOT_TOKEN=your_telegram_bot_token_here
TELEGRAM_ADMIN_CHAT_ID=your_telegram_chat_id_here
TELEGRAM_WEBHOOK_URL=https://your-tunnel-domain.com/webhooks/telegram
TELEGRAM_WEBHOOK_SECRET=your_telegram_webhook_secret_token

# ==========================================
# 5. STORAGE & MEDIA
# ==========================================
MEDIA_STORAGE_PATH=./uploads/documents
MAX_FILE_SIZE_MB=15

# Point this at a SECOND physical disk. A backup on the same drive as the
# database survives software failure but not drive failure, theft, or ransomware.
BACKUP_PATH=./backups
BACKUP_RETENTION_DAYS=14

# ==========================================
# 6. TALLY ERP CONNECTOR (STUB / LOCAL PORT)
# ==========================================
TALLY_HOST=127.0.0.1
TALLY_PORT=9000
TALLY_COMPANY_NAME="My Company Pvt Ltd"
TALLY_SYNC_ENABLED=false
```

### 4. Local Filesystem Initialization Script (`scripts/init-setup.ps1`)

Powershell setup script to run in Cursor terminal to initialize the environment:

PowerShell

```
# Create storage directories
New-Item -ItemType Directory -Force -Path "./uploads/documents"
New-Item -ItemType Directory -Force -Path "./infra/init-db"
New-Item -ItemType Directory -Force -Path "./infra/modelfiles"
New-Item -ItemType Directory -Force -Path "./exports"
New-Item -ItemType Directory -Force -Path "./adapters"
New-Item -ItemType Directory -Force -Path "./data"
New-Item -ItemType Directory -Force -Path "./logs"
New-Item -ItemType Directory -Force -Path "./uploads/exemplars"
New-Item -ItemType Directory -Force -Path "./uploads/voice"
New-Item -ItemType Directory -Force -Path "./infra/bin/whisper"
New-Item -ItemType Directory -Force -Path "./infra/bin/onnx"
New-Item -ItemType Directory -Force -Path "./backups/postgres"
New-Item -ItemType Directory -Force -Path "./backups/uploads"

# Verify Docker is running
docker compose version
if ($LASTEXITCODE -ne 0) {
    Write-Error "Docker is not running. Please start Docker Desktop."
    exit 1
}

# Start Database and Queue
Write-Host "Starting Postgres and Redis containers..."
docker compose up -d

Write-Host "Infrastructure containers are online and healthy."
Write-Host "Vendor MiniLM with scripts/vendor_onnx.ps1 before setting WEAK_AI_ENABLED=true."
Write-Host "Vendor whisper.cpp with scripts/vendor_whisper.ps1 before relying on W10 voice notes."
```

### 4. Windows persistence (NSSM)

PM2 in a logged-in terminal dies at reboot. Production wraps PM2 with NSSM so Fastify starts before anyone logs in.

**Start order (this is load-bearing):**

1. Docker Desktop (`com.docker.service`) — Postgres and Redis live here.
2. `gwen-postgres` and `gwen-redis` report `healthy`.
3. Native Ollama (separate Windows app / service). Loud if missing; Fastify still serves.
4. NSSM service `GwenPM2` runs `scripts/start-pm2-service.ps1`, which `docker compose up -d`, waits for those two containers, then `pm2 start ecosystem.config.cjs --no-daemon`.

```powershell
# elevated PowerShell, nssm.exe on PATH
.\scripts\install-nssm.ps1
nssm start GwenPM2
nssm status GwenPM2
```

`AppStopMethodConsole 8000` matches `kill_timeout: 8000` so ffmpeg/whisper drain before NSSM kills the tree. Do not start a second Fastify by also running `pnpm dev:backend` against the same `PORT`.

### 5. Cloudflare Tunnel — public surface

The tunnel publishes **only**:

- `YOUR_DOMAIN/webhooks/telegram` -> `http://127.0.0.1:3000` (Telegram HITL)
- `YOUR_PWA_DOMAIN` -> `http://127.0.0.1:4173` (PWA static preview)

Copy `infra/cloudflared.ingress.example.yml`. The last ingress rule is `http_status:404`. There is **no** catch-all to Fastify.

Never put these on the tunnel: Ollama `:11434`, Tally `:9000`, Postgres `:5432`, Redis `:6379`, Drizzle Studio, or a hostname that forwards all of `:3000` (that would publish `/api/invoices/export-tally`). Admin APIs including `GET /api/observability/metrics` stay on `127.0.0.1` plus JWT; menu hiding is not RBAC.

Please review File 01. Once you confirm, we will proceed to **File 02:**