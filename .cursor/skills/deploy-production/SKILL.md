---
name: deploy-production
description: >
  Deploys Gwen on a Windows workstation: Docker Compose (Postgres/Redis), native Ollama,
  PM2, NSSM persistence, Cloudflare Tunnel, backups. Use when deploying, going live,
  PM2, NSSM, docker compose, rollback, or production ops.
  Ignore leftover VPS/nginx/FastAPI runbooks from other projects.
---

# Deploy production (adapter)

Gwen topology is CLAUDE.md §9 / File 09. There is no third-party VPS runbook in this repo.
**Do not SSH to third-party IPs or copy systemd/nginx units from a previous project's VPS runbook.**

## Gwen topology (CLAUDE.md §9)

- **Docker:** `gwen-postgres` (pgvector/pg16), `gwen-redis`, bind `127.0.0.1` only.
- **Native PM2:** Fastify, outbox worker, Stacy, PWA preview. Ollama is native CUDA, not a container.
- **Production persistence:** NSSM (or equivalent) wrapping PM2 + Docker so services start before login. PM2 in a logged-in terminal does not survive reboot.
- **Public:** Cloudflare Tunnel / HTTPS → Telegram webhook. Tally stays on `127.0.0.1:9000`.

## Commands (from CLAUDE.md §13)

```
docker compose up -d
pnpm install
pnpm --filter @gwen/backend db:migrate
pnpm --filter @gwen/backend db:seed
pnpm dev:backend    # :3000
pnpm dev:worker
pnpm dev:pwa        # :5173
pm2 start ecosystem.config.cjs
```

Backups: `scripts/backup_db.ps1` nightly; `scripts/restore_db.ps1 -Verify` quarterly.
`.ps1` files must be pure ASCII.

## Pre-flight (`File 13.md` §6)

`/health` is not enough. On ready: fail hard on Postgres, Redis, pending migrations, missing
`vector` extension. Verify `gwen_readonly` by attempting a write and **requiring it to fail**.
Alert (keep serving) on Telegram webhook URL mismatch, Ollama down, or missing pinned model tag.

Signed checklist idea (fill per deploy): compose health, migrate, PM2 online, Ollama tags,
Telegram getWebhookInfo, stale outbox `failed AND alerted_at IS NULL`.
