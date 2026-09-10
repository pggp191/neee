-- Re-applies Grey's read allowlist AFTER Drizzle has created the tables.
--
-- Run by `pnpm --filter @gwen/backend db:migrate`, never by the Postgres entrypoint.
-- Files under infra/init-db/ execute only on an empty data directory, which is the one
-- moment these tables are guaranteed not to exist yet.
--
-- This file is idempotent. Run it after every migration that adds a table.
--
-- It is an ALLOWLIST, restated in full each time. Do not replace it with
-- ALTER DEFAULT PRIVILEGES: see the reasoning in init-db/02-readonly-role.sql.

BEGIN;

-- Eight tables, named one at a time. Adding a ninth is a deliberate edit here plus a
-- CLAUDE.md W11 update — not something a migration does on your behalf.
GRANT SELECT ON
    invoices,
    knowledge_ledgers,
    ledger_aliases,       -- vendor -> ledger mappings; Grey needs these to explain a match
    contact_policies,
    export_batches,
    voucher_sequences,    -- counters only; lets Grey answer "how many PUR vouchers this FY"
    audit_logs,
    model_training_dataset
  TO gwen_readonly;

-- Belt and braces. If a previous run of this file was edited to over-grant, or a
-- migration created a table while default privileges were misconfigured, take it back.
-- Revoking something never granted is a no-op, so this is safe to run always.
REVOKE ALL ON users             FROM gwen_readonly;  -- password_hash
REVOKE ALL ON outbox_events     FROM gwen_readonly;  -- message bodies in flight
REVOKE ALL ON intent_embeddings FROM gwen_readonly;  -- off the W11 allowlist
REVOKE ALL ON ledger_embeddings FROM gwen_readonly;  -- off the W11 allowlist
REVOKE ALL ON library_documents  FROM gwen_readonly;  -- W17 book corpus; not Grey
REVOKE ALL ON library_chunks    FROM gwen_readonly;  -- W17 embeddings; not Grey

COMMIT;

-- ---------------------------------------------------------------------------
-- Verification. `File 13.md` section 6 already proves gwen_readonly cannot WRITE,
-- by attempting a write and requiring it to fail. That proves nothing about reads:
-- a role that can write nothing and read nothing also passes that test, and Grey
-- would then fail at runtime on a question the allowlist was supposed to answer.
--
-- The boot pre-flight should assert BOTH directions:
--   readable      = every table on the W11 allowlist
--   NOT readable  = users, outbox_events, intent_embeddings, ledger_embeddings,
--                    library_documents, library_chunks
--
-- Expect exactly the eight allowlisted tables and nothing else:
--
--   SELECT table_name
--     FROM information_schema.table_privileges
--    WHERE grantee = 'gwen_readonly' AND privilege_type = 'SELECT'
--    ORDER BY table_name;
-- ---------------------------------------------------------------------------
