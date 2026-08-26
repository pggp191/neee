# Security checklist (Gwen)

> Implement via `.cursor/skills/audit-security/SKILL.md` and `.cursor/skills/claude-erp-backend/SKILL.md`. `CLAUDE.md` wins.

- Mutating routes: explicit `requireRole(...)`. Invoice item routes also `requireInvoiceScope()`.
- Telegram: `verifyTelegramActor()` — webhook secret **and** active `users.telegram_user_id`. Secret check is unconditional.
- Auth is JWT / magic link from Fastify. No `X-API-Key`, no PIN login, no hardcoded owner email, no tenant `company_id`.
- SQL: Drizzle parameterized only. Grey: `sql_guard` then `gwen_readonly` with always-ROLLBACK.
- Tom: SSRF before **and** after redirects. Body in `<untrusted_web_content>`.
- Intake: magic bytes (`file-type`), not extension / Content-Type. Original upload never overwritten.
- Secrets only in `config/env.ts`. Postgres/Redis bound to `127.0.0.1`.
- Outbox dead-letter: `audit_logs` first, then **direct** Telegram. No customer phone in the alert.
- WhatsApp auth dir git-ignored. Unknown numbers never AUTO_REPLY.
