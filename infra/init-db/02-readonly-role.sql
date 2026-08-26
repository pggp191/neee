-- The role that executes Grey's generated SELECT statements (File 10 section 5).
-- Created here rather than by the application: a role the app can create is a
-- role the app can alter.
--
-- This runs BEFORE Drizzle has created any tables, which is why the per-table
-- grants at the bottom are COMMENTED OUT rather than merely tolerated.
--
-- The Postgres entrypoint runs every file in this directory with
-- `psql -v ON_ERROR_STOP=1`. A `GRANT SELECT ON invoices` against a database that
-- has no `invoices` table is not a warning that gets skipped: it aborts container
-- initialisation, and the data directory is left half-built. Do not uncomment them
-- "so the intent is in one place" - the intent is documented in the comment block
-- below, and the executable copy lives in ../sql/grant-readonly.sql, which
-- `pnpm --filter @gwen/backend db:migrate` runs idempotently after the schema exists.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gwen_readonly') THEN
    -- Password is rotated out of band; this placeholder must be changed before
    -- Grey is enabled. See SQL_GUARD_* in .env.
    CREATE ROLE gwen_readonly LOGIN PASSWORD 'change_me_before_enabling_grey';
  END IF;
END
$$;

-- Nothing in public is readable by default. An allowlist is only as good as the
-- things left off it, so revoke the implicit PUBLIC grant first.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;

GRANT CONNECT ON DATABASE gwen_erp TO gwen_readonly;
GRANT USAGE ON SCHEMA public TO gwen_readonly;

-- Read-only at the session level, not just by convention. Combined with
-- sql_guard's AST check this is defence in depth: either alone is insufficient.
ALTER ROLE gwen_readonly SET statement_timeout = '5s';
ALTER ROLE gwen_readonly SET default_transaction_read_only = on;

-- Deliberately NOT "ALL TABLES": a table added next year must be granted on
-- purpose, so a new sensitive table is private by default.
--
-- Never granted, at any point:
--   users             holds password_hash
--   outbox_events     holds message bodies in flight
--   intent_embeddings and ledger_embeddings — off the W11 allowlist (CLAUDE.md
--                     W11): an unbounded HNSW scan is not a Grey query
--
-- DO NOT "fix" the new-table problem with:
--     ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO gwen_readonly;
-- That turns this allowlist into a default-open policy. Every future migration would
-- silently grant SELECT on whatever it creates — including the four tables named above
-- — and sql_guard's AST check would become the only thing between Grey and the password
-- hashes. Defence in depth means neither layer is load-bearing alone.
--
-- The real risk that suggestion was aimed at is genuine: Drizzle creates tables AFTER
-- this file has run, so the grants below must be re-applied post-migration. That is a
-- migration step, not a default. See ../sql/grant-readonly.sql, which `db:migrate` runs
-- after Drizzle has applied the schema. It deliberately lives OUTSIDE this directory:
-- everything in init-db/ is executed by the Postgres entrypoint on an empty data
-- directory only, which is exactly the moment the tables do not yet exist.

-- The allowlist, for reference only. The EXECUTABLE copy is ../sql/grant-readonly.sql.
-- Do not uncomment this: on a first boot these tables do not exist and ON_ERROR_STOP=1
-- would abort the entrypoint (see the header).
--
-- GRANT SELECT ON invoices, knowledge_ledgers, ledger_aliases, contact_policies,
--                 export_batches, voucher_sequences, audit_logs, model_training_dataset
--   TO gwen_readonly;
