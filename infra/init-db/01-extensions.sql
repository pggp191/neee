-- Runs once, on an empty data directory, as the POSTGRES_USER superuser.
-- Adding the extension later is possible but the migrations that declare
-- vector(384) columns will fail until it exists, so create it up front.

CREATE EXTENSION IF NOT EXISTS vector;

-- pgcrypto is not required: UUIDs come from Drizzle's defaultRandom()
-- (gen_random_uuid(), built into Postgres 13+).
