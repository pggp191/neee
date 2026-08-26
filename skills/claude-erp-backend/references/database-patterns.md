# Database patterns (Gwen)

> Implement via `.cursor/skills/db-workflow-master/SKILL.md`. PostgreSQL 16 + Drizzle. `CLAUDE.md` §12 wins.

- Tables/columns not in §12 require a CLAUDE.md + Architecture.md update in the same change, then `db:generate` / `db:migrate`.
- `gwen_readonly` grants: re-apply `infra/sql/grant-readonly.sql` from `db:migrate`. Never `ALTER DEFAULT PRIVILEGES ... GRANT SELECT ON TABLES`.
- `invoices.total_amount` is Ben's recompute. `tax_type` includes `UNKNOWN`. `documentType` is `TAX_INVOICE` / `BILL_OF_SUPPLY` / `RECEIPT` / `OTHER` / `UNKNOWN` with **no Zod default** on extract.
- `voucher_sequences` is a locked row, not a Postgres `SEQUENCE`.
- `expires_at` / `next_retry_at` / `locked_at`: write **and** compare from Postgres `now()`.
- PWA saves: `WHERE id = $1 AND updated_at = $2`.
- One embedding model: `vector(384)` + HNSW. k-NN in Postgres, not a Node scan.
- `ledger_aliases` (exact, admin-written) before fuse.js.
