---
name: audit-security
description: >
  Security audit of Gwen Fastify/Drizzle/Telegram/WhatsApp code against OWASP API Top 10.
  Use when the user says audit security, OWASP, BOLA, vulnerability, auth audit, or pentest review.
---

# Security audit

Checklists: `skills/audit-security/references/owasp-api-top10-checklist.md`, `cwe-mapping.md`.
`CLAUDE.md` wins.

## Protocol

1. Name the files in scope. If none named: `middleware/rbac.ts`, webhooks, invoice routes, `env.ts`, upload, Tom SSRF, outbox.
2. Confirm scope, then score. Findings: file + line, CWE, Fastify/Drizzle fix.
3. Report: Critical / Warning / Info / Passed.

## Must pass

- Every mutating route has explicit `requireRole(...)`.
- `/api/invoices/:id/*` has `requireInvoiceScope()`.
- Telegram: `verifyTelegramActor()` — webhook secret **and** active `users.telegram_user_id`. Unconditional.
- Status updates include `AND status = 'pending'` where required.
- Drizzle parameterized queries only.
- Tom: SSRF before **and** after redirects. Wrap body in `<untrusted_web_content>`.
- Uploads: original under `uploads/`; MIME from magic bytes; sharp bomb guard on.
- Secrets only in `env.ts`. Postgres/Redis bound to `127.0.0.1`.
- No customer phone in outbox dead-letter Telegram text.
- WhatsApp auth dir never committed.

## Score

Start 100; Critical −15; Warning −5; Info −1; floor 0.
