---
name: audit-api-quality
description: >
  Audits Gwen Fastify REST design: naming, methods, Zod validation, error shapes, pagination,
  and RBAC consistency. Use when the user says audit api, REST audit, endpoint quality, or
  response format.
---

# API quality audit

Scope: Fastify routes under `packages/backend`.
Checklist: `skills/audit-api-quality/references/rest-standards.md`. `CLAUDE.md` wins.

## Conventions

- Zod schemas from `@gwen/shared` parsed at the boundary (`safeParse` / `parse`).
- Mutating routes name allowed roles in `requireRole(...)`.
- `/api/invoices`, `/api/invoices/:id`, `/api/invoices/export-tally` (admin, W2).
- Approve / reject are explicit actions, not `GET`.
- List endpoints: pagination; sums of money in TypeScript, not LLM.
- Errors: no stack traces, no env values, no customer phone in Telegram logs.
- Dates in JSON: `YYYY-MM-DD`. Money as numbers in API; `formatInr()` in UI copy.

## Flag as defects

GET that mutates; inline payload interfaces; export-tally without admin; webhook → Tally `:9000`.
