# Migrations (Gwen)

> Implement via `.cursor/skills/db-workflow-master/SKILL.md`. Already PostgreSQL 16 + Drizzle. Do not add SQLite.

schema.ts change -> pnpm --filter @gwen/backend db:generate
                 -> pnpm --filter @gwen/backend db:migrate
                 -> db:migrate re-applies infra/sql/grant-readonly.sql

- Update CLAUDE.md section 12 and Architecture.md in the same change as a new table/column.
- Never ALTER DEFAULT PRIVILEGES ... GRANT SELECT ON TABLES.
- Never a Postgres SEQUENCE for voucher numbers.
- Boot must prove gwen_readonly cannot write AND can read the W11 allowlist only.
