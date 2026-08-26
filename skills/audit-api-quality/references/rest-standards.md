# REST conventions (Gwen)

> Implement via `.cursor/skills/audit-api-quality/SKILL.md`. Fastify + Zod from `@gwen/shared`.

- Collection `/api/invoices`, item `/api/invoices/:id`, admin export `POST /api/invoices/export-tally`.
- Approve / reject are explicit actions, not `GET`.
- Mutating routes name `requireRole(...)`. Invoice items also `requireInvoiceScope()`.
- Dates in JSON: `YYYY-MM-DD`. Money as numbers in API; `formatInr()` only in UI copy.
- Paginate lists. No stack traces, no env values, no customer phones in Telegram logs.
- Defects: GET that mutates; inline payload interfaces; export-tally without admin; webhook → Tally `:9000`.
