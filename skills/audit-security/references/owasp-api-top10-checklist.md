# OWASP API Top 10 — Gwen Fastify

> Implement via `.cursor/skills/audit-security/SKILL.md`. Score: start 100; Critical −15; Warning −5; Info −1.

| ID | Check |
| :--- | :--- |
| A1 BOLA | `requireInvoiceScope()` on `/api/invoices/:id/*`. Clerk cannot open another clerk's invoice. |
| A2 Auth | JWT / magic link. Re-read `role` + `is_active`. Telegram: webhook secret **and** `users.telegram_user_id`. |
| A3 Mass assignment | Zod from `@gwen/shared` at the boundary. No ad-hoc route interfaces. |
| A4 Resource | Paginate lists. `PDF_MAX_PAGES`. sharp 268 MP guard. Grey `statement_timeout = 5s`. |
| A5 Function | Explicit `requireRole(...)`. Export-tally is admin. |
| A6 Business flow | Invoice statuses only as CLAUDE.md §5. Approve ≠ Tally. |
| A7 SSRF | Tom: guard before **and** after redirects. No bounce into `:11434` / `:9000`. |
| A8 Config | Secrets in `env.ts`. Bind `127.0.0.1`. No stack traces to clients. |
| A9 Inventory | No unused mutating routes. Outbox events Telegram + WhatsApp only. |
| A10 External | Tom output untrusted. Tally only W2 with pre-flight on UUID. |

Also: CWE-89 parameterized Drizzle; CWE-22 upload paths under `uploads/`; magic-byte MIME not extension.
