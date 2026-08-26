---
name: audit-db-health
description: >
  Audits Gwen Drizzle/PostgreSQL schemas, indexes, pgvector usage, readonly role, and
  voucher_sequences. Use when the user says audit database, schema review, indexes, N+1,
  or migration readiness.
---

# Database health audit

Target `packages/backend/src/db/schema.ts`. `CLAUDE.md` §12 wins.
Checklists: `skills/audit-db-health/references/schema-health-checklist.md`, `index-strategy.md`.

## Protocol

1. Compare schema.ts + §12. Extra tables/columns without a doc update are defects.
2. Flag N+1 in Ben/list routes. k-NN must run in Postgres (`vector(384)` + **HNSW**), not a Node loop.
3. Report: Critical / Warning / Info. SQLite-isms in this repo are defects (count should be zero).

## Must-have

- `invoices.status` enum matches §5. No vague `exported`. `tax_type` includes `UNKNOWN`.
- `voucher_sequences` is a locked table, not a Postgres `SEQUENCE`.
- `outbox_events`: `retry_count`, `next_retry_at`, `failed_at`, `alerted_at`, `locked_at`.
- `model_training_dataset.is_verified_for_training` defaults false.
- `intent_embeddings.is_financial` defaults true; `is_active` defaults false.
- `gwen_readonly` cannot write (prove it). `statement_timeout = 5s`. Allowlist excludes embedding tables.
- W14 k-NN: `LIMIT 2` + `SET LOCAL statement_timeout` on the admin pool.
- `vector` extension present. One embedding model, 384 dims.
- Grants from `infra/sql/grant-readonly.sql`. No default-open SELECT on future tables.
