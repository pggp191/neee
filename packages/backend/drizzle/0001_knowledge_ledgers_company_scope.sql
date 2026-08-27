ALTER TABLE "knowledge_ledgers" ADD COLUMN IF NOT EXISTS "company_id" text DEFAULT 'DEFAULT' NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_ledgers" ADD COLUMN IF NOT EXISTS "state_code" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_ledgers_company_idx" ON "knowledge_ledgers" ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_ledgers_state_code_idx" ON "knowledge_ledgers" ("state_code");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_ledgers_company_guid_uq" ON "knowledge_ledgers" ("company_id","guid");--> statement-breakpoint
ALTER TABLE "knowledge_ledgers" DROP CONSTRAINT IF EXISTS "knowledge_ledgers_state_code_check";--> statement-breakpoint
ALTER TABLE "knowledge_ledgers" ADD CONSTRAINT "knowledge_ledgers_state_code_check" CHECK ("state_code" IS NULL OR "state_code" ~ '^[0-9]{2}$');
