# Transactions (Gwen)

> Implement via `.cursor/skills/db-workflow-master/SKILL.md`. Drizzle on PostgreSQL 16.

- Entity row + required `outbox_events` in **one** transaction.
- Grey SELECT: `gwen_readonly`, `statement_timeout = 5s`, **always ROLLBACK**.
- Voucher number: `SELECT ... FOR UPDATE` on `voucher_sequences`, persist on the invoice, reuse forever.
- PWA save: `WHERE id = $1 AND updated_at = $2`. Zero rows -> conflict, reload.
- Expiry / retry / lease timestamps: Postgres `now()`, never Node's clock.
- Tally export spanning two FYs: two XML documents, two `export_batches` rows (same `group_id`).
