---
name: claude-erp-backend
description: >
  Implements Fastify + Drizzle + Zod backend work for Gwen. Use when adding or changing
  routes, middleware, outbox, env.ts, webhooks, RBAC, agents, or any packages/backend TypeScript.
---

# Gwen backend

The folder name `claude-erp-backend` is historical. This is **Gwen** (Fastify + Drizzle + Zod), not a prior ERP.

`CLAUDE.md` wins. Checklists: `skills/claude-erp-backend/references/`.

## Before writing code

1. Name the workflow (CLAUDE.md §3) and owner agent (§4).
2. Add or import the Zod contract in `packages/shared/src/schemas/` **first**.
3. Money, GST, dates, allowlists, status, SQL, Tally XML → TypeScript (Ben or Fastify), never an LLM.

## Required patterns

- Entity write + `outbox_events` in **one** Drizzle transaction when a notification is required.
- Invoice statuses: `pending → approved|rejected|expired`, `approved → exported_to_tally`.
- Approve ≠ export. No Tally from Telegram, WhatsApp, or OCR complete.
- Every mutating route: `requireRole(...)`, except `POST /api/auth/login` (W16). Invoice item routes also `requireInvoiceScope()`.
- Password hashes are argon2id (`verify` / `hash`). Never bcrypt, never a PIN.
- Telegram: `verifyTelegramActor()`. Secrets and model tags only via `config/env.ts`.
- `expires_at` / `next_retry_at` / `locked_at` from Postgres `now()`. PWA save guards `updated_at`.
- Intake: magic bytes (`file-type`), not extension. Grey: `sql_guard` then Ben on `gwen_readonly`.
- Telegram cards: `telegram-hitl`. Grounding: `gwen-grounding`.
- W3 admin allowlist: `GET`/`POST /api/policies`, `POST /api/policies/:id/delete`. Not WhatsApp send.
- W17 admin library: `GET`/`POST /api/library/documents`, `GET /api/library/documents/:id`, `GET /api/library/documents/:id/file`, `POST /api/library/ask`. Not a 10th agent.

## Forbidden

Python in the Fastify runtime, a tenth agent, `company_id` tenancy, PIN login, hardcoded owner
emails, defaulting missing GSTIN to intra-state, webhook → Tally `:9000`.
