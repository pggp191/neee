---
name: db-workflow-master
description: >
  Designs Drizzle/PostgreSQL schemas, invoice state machines, voucher sequences, and migrations
  for Gwen. Use when the user says design database, create table, schema, migration, workflow
  state, fiscal year numbering, or transaction design.
---

# Database and workflow

PostgreSQL 16 + Drizzle. `CLAUDE.md` §12 wins.
Checklists: `skills/db-workflow-master/references/`.

## Before adding a table or column

1. If it is not in §12, update `CLAUDE.md` and `Architecture.md` in the same change, then `db:generate` / `db:migrate`.
2. Shared shapes go in `@gwen/shared` when they cross the API/agent boundary.
3. `db:migrate` re-applies `infra/sql/grant-readonly.sql`. Never `ALTER DEFAULT PRIVILEGES ... GRANT SELECT ON TABLES`.

## Invoice state machine (do not invent statuses)

```
pending → approved | rejected | expired
approved → exported_to_tally
exported_to_tally | rejected | expired  → terminal
```

`source` is only `telegram` | `whatsapp` | `pwa`. `expires_at` at insert from Postgres `now()+24h`.

## Money, GST, vouchers

- `invoices.total_amount` is **Ben's** recompute. `documentType` enum is `TAX_INVOICE` / `BILL_OF_SUPPLY` / `RECEIPT` / `OTHER` / `UNKNOWN`. **No Zod default** on extract (absent → treat as UNKNOWN → HITL). `RECEIPT` and `OTHER` are HITL.
- `determineTaxType()`. Missing GSTIN → `UNKNOWN` → HITL. Never default intra-state.
- FY from `resolveFinancialYear(invoice.invoice_date)`. Partition Tally export: one XML per FY.
- Voucher number: allocate once from a locked `voucher_sequences` row. Not a Postgres `SEQUENCE`.
- Idempotency: invoice UUID in `<VOUCHERKEY>`. `ledger_aliases` before fuse.js.

## Transactions

- Entity + required `outbox_events` in one transaction.
- Grey SELECT on `gwen_readonly`, always `ROLLBACK`.
- PWA save: `WHERE id = $1 AND updated_at = $2`.
- Compare `expires_at` / `next_retry_at` / `locked_at` from Postgres `now()`, not Node.
