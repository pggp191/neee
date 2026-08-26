# Test fixtures (Gwen)

> Implement via `.cursor/skills/testing-strategy/SKILL.md`. TypeScript. Prefer `node:test` unless CLAUDE.md names another runner.

- Isolated Postgres (test DB or transaction rollback). No SQLite `.db` files.
- Auth as real `users` rows (`admin` / `clerk`). No owner-email header bypass.
- Assert Ben totals and `determineTaxType()`, never LLM totals.
- Must cover: ₹0.50 mismatch, `UNKNOWN` GSTIN, illegal status jumps, `requireInvoiceScope`, outbox+entity atomic, Tally **not** on approve, Grey reject non-SELECT, FY from invoice date, `verified_by_user_id <> edited_by_user_id`.
- PWA click-through is the `playwright-cli` skill, not a Python browser skill.
