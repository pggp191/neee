# Schema health (Gwen)

> Implement via `.cursor/skills/audit-db-health/SKILL.md`. Target `packages/backend/src/db/schema.ts`. `CLAUDE.md` §12 wins.

- Every table/column in code is listed in §12 (or docs were updated in the same change).
- `invoices.status` matches §5. No vague `exported`. `tax_type` includes `UNKNOWN`.
- `voucher_sequences` is a locked table, not a Postgres `SEQUENCE`.
- `outbox_events`: `retry_count`, `next_retry_at`, `failed_at`, `alerted_at`, `locked_at`.
- `model_training_dataset.is_verified_for_training` defaults **false**.
- `intent_embeddings.is_financial` defaults **true**; `is_active` defaults false.
- `vector` extension present. One space: 384-dim HNSW.
- `gwen_readonly`: write must fail; W11 allowlist readable; `users` / `outbox_events` / embedding tables **not** readable.
- Grants from `infra/sql/grant-readonly.sql` via `db:migrate`. No `ALTER DEFAULT PRIVILEGES ... GRANT SELECT ON TABLES`.
