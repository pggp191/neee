# Index strategy (Gwen)

> Implement via `.cursor/skills/audit-db-health/SKILL.md`.

Index what the hot paths filter on: `invoices.status`, `invoices.created_by_user_id`, outbox `status` + `next_retry_at` / `locked_at`, `contact_policies` phone, `voucher_sequences` (FY, prefix).

| Query | Index |
| :--- | :--- |
| W14 k-NN | `vector(384)` + **HNSW**. `ORDER BY embedding <=> $1 LIMIT 2` in Postgres |
| Ledger recall | same vector space, top-3, cosine ≥ 0.80 — suggestion only |
| Grey | allowlist tables only; `statement_timeout = 5s` is the CPU budget |

Do **not** index as if every table had `company_id`. Do not SELECT all embeddings into Node.
