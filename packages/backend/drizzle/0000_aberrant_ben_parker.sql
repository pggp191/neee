DO $$ BEGIN
 CREATE TYPE "public"."approval_status" AS ENUM('pending', 'approved', 'rejected', 'exported_to_tally', 'expired');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."document_source" AS ENUM('telegram', 'whatsapp', 'pwa');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."document_type" AS ENUM('TAX_INVOICE', 'BILL_OF_SUPPLY', 'RECEIPT', 'OTHER', 'UNKNOWN');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."export_batch_status" AS ENUM('GENERATED', 'EXPORTED_TO_TALLY', 'FAILED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."export_format" AS ENUM('TALLY_XML', 'CSV', 'JSON');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."export_mode" AS ENUM('direct', 'download');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."outbox_status" AS ENUM('queued', 'processing', 'completed', 'failed');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."policy_type" AS ENUM('AUTO_REPLY', 'HITL_APPROVAL', 'INSTANT_ALERT', 'IGNORED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."tax_type" AS ENUM('INTRA_STATE', 'INTER_STATE', 'UNKNOWN');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."user_role" AS ENUM('admin', 'clerk');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"actor" text NOT NULL,
	"entity_id" text,
	"metadata" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "contact_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone_number" text NOT NULL,
	"contact_name" text NOT NULL,
	"policy_type" "policy_type" DEFAULT 'HITL_APPROVAL' NOT NULL,
	"notes" text,
	"allowed_topics" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_policies_phone_number_unique" UNIQUE("phone_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "contact_trust_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone_number" text NOT NULL,
	"total_interactions" integer DEFAULT 0 NOT NULL,
	"unmodified_approvals" integer DEFAULT 0 NOT NULL,
	"human_edits" integer DEFAULT 0 NOT NULL,
	"human_rejections" integer DEFAULT 0 NOT NULL,
	"current_streak" integer DEFAULT 0 NOT NULL,
	"current_trust_score" numeric(3, 2) DEFAULT '0.00' NOT NULL,
	"is_auto_promoted" boolean DEFAULT false NOT NULL,
	"last_suggested_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_trust_scores_phone_number_unique" UNIQUE("phone_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "custom_vocabulary" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"term" text NOT NULL,
	"category" text NOT NULL,
	"frequency_count" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_vocabulary_term_unique" UNIQUE("term")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "export_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"financial_year" text NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"mode" "export_mode" NOT NULL,
	"target_format" "export_format" DEFAULT 'TALLY_XML' NOT NULL,
	"status" "export_batch_status" DEFAULT 'GENERATED' NOT NULL,
	"voucher_count" integer NOT NULL,
	"total_amount" numeric(14, 2) NOT NULL,
	"skipped_existing" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tally_response" text,
	"file_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "intent_embeddings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"intent_category" text NOT NULL,
	"sample_text" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	"action_handler" text NOT NULL,
	"is_financial" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" "document_source" NOT NULL,
	"image_path" text NOT NULL,
	"vendor_name" text,
	"vendor_confidence" numeric(3, 2),
	"vendor_gstin" text,
	"vendor_gstin_confidence" numeric(3, 2),
	"buyer_gstin" text,
	"tax_type" "tax_type" DEFAULT 'UNKNOWN' NOT NULL,
	"document_type" "document_type" DEFAULT 'UNKNOWN' NOT NULL,
	"total_amount" numeric(12, 2),
	"amount_confidence" numeric(3, 2),
	"overall_confidence" numeric(3, 2) NOT NULL,
	"extracted_data" jsonb NOT NULL,
	"status" "approval_status" DEFAULT 'pending' NOT NULL,
	"tally_voucher_guid" text,
	"export_batch_id" uuid,
	"financial_year" text,
	"voucher_number" text,
	"created_by_user_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "knowledge_ledgers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guid" text NOT NULL,
	"name" text NOT NULL,
	"parent_group" text NOT NULL,
	"closing_balance" numeric(14, 2) DEFAULT '0.00',
	"is_debit" boolean DEFAULT true NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_ledgers_guid_unique" UNIQUE("guid")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "layout_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_gstin" text,
	"vendor_name" text NOT NULL,
	"layout_fingerprint" text NOT NULL,
	"anchor_keywords" jsonb NOT NULL,
	"field_bounding_boxes" jsonb NOT NULL,
	"source_kind" text NOT NULL,
	"success_count" integer DEFAULT 0 NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"raw_vendor_name" text NOT NULL,
	"ledger_guid" text NOT NULL,
	"verified_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_aliases_raw_vendor_name_unique" UNIQUE("raw_vendor_name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger_embeddings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"vendor_name" text NOT NULL,
	"source_text" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	"chosen_ledger_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "linguistic_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"script" text NOT NULL,
	"original_phrase" text NOT NULL,
	"preferred_phrase" text NOT NULL,
	"verified_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_training_dataset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"image_path" text NOT NULL,
	"model_raw_output" jsonb NOT NULL,
	"human_corrected_output" jsonb NOT NULL,
	"field_differences" jsonb NOT NULL,
	"edited_by_user_id" uuid NOT NULL,
	"verified_by_user_id" uuid,
	"is_verified_for_training" boolean DEFAULT false NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "outbox_status" DEFAULT 'queued' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"max_retries" integer DEFAULT 5 NOT NULL,
	"last_error" text,
	"next_retry_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"alerted_at" timestamp with time zone,
	"locked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"full_name" text NOT NULL,
	"telegram_user_id" text,
	"role" "user_role" DEFAULT 'clerk' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_telegram_user_id_unique" UNIQUE("telegram_user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "visual_exemplars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_name" text NOT NULL,
	"invoice_id" uuid NOT NULL,
	"crop_image_path" text NOT NULL,
	"verified_field" text NOT NULL,
	"verified_value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "voucher_sequences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"financial_year" text NOT NULL,
	"prefix" text NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "weak_ai_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"input_hash" text NOT NULL,
	"predicted_intent" text NOT NULL,
	"confidence" numeric(5, 4) NOT NULL,
	"margin" numeric(5, 4) NOT NULL,
	"decision" text NOT NULL,
	"actual_route" text,
	"was_correct" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "web_fetch_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text NOT NULL,
	"final_url" text NOT NULL,
	"title" text,
	"content" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "web_fetch_cache_url_unique" UNIQUE("url")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "contact_trust_scores" ADD CONSTRAINT "contact_trust_scores_phone_number_contact_policies_phone_number_fk" FOREIGN KEY ("phone_number") REFERENCES "public"."contact_policies"("phone_number") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "export_batches" ADD CONSTRAINT "export_batches_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "invoices" ADD CONSTRAINT "invoices_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ledger_aliases" ADD CONSTRAINT "ledger_aliases_ledger_guid_knowledge_ledgers_guid_fk" FOREIGN KEY ("ledger_guid") REFERENCES "public"."knowledge_ledgers"("guid") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ledger_aliases" ADD CONSTRAINT "ledger_aliases_verified_by_user_id_users_id_fk" FOREIGN KEY ("verified_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ledger_embeddings" ADD CONSTRAINT "ledger_embeddings_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "linguistic_preferences" ADD CONSTRAINT "linguistic_preferences_verified_by_user_id_users_id_fk" FOREIGN KEY ("verified_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_training_dataset" ADD CONSTRAINT "model_training_dataset_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_training_dataset" ADD CONSTRAINT "model_training_dataset_edited_by_user_id_users_id_fk" FOREIGN KEY ("edited_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "model_training_dataset" ADD CONSTRAINT "model_training_dataset_verified_by_user_id_users_id_fk" FOREIGN KEY ("verified_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "visual_exemplars" ADD CONSTRAINT "visual_exemplars_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_action_idx" ON "audit_logs" ("action");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_created_at_idx" ON "audit_logs" ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_policies_phone_idx" ON "contact_policies" ("phone_number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_vocabulary_freq_idx" ON "custom_vocabulary" ("frequency_count");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_batches_group_idx" ON "export_batches" ("group_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_batches_fy_idx" ON "export_batches" ("financial_year");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "intent_embeddings_category_idx" ON "intent_embeddings" ("intent_category");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_status_idx" ON "invoices" ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_expires_at_idx" ON "invoices" ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_created_at_idx" ON "invoices" ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_created_by_idx" ON "invoices" ("created_by_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_ledgers_name_idx" ON "knowledge_ledgers" ("name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "layout_templates_lookup_idx" ON "layout_templates" ("vendor_gstin","layout_fingerprint");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "layout_templates_vendor_idx" ON "layout_templates" ("vendor_name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_aliases_ledger_guid_idx" ON "ledger_aliases" ("ledger_guid");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "training_dataset_invoice_idx" ON "model_training_dataset" ("invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "training_dataset_verified_idx" ON "model_training_dataset" ("is_verified_for_training");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbox_status_retry_idx" ON "outbox_events" ("status","next_retry_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbox_event_type_idx" ON "outbox_events" ("event_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbox_dead_letter_idx" ON "outbox_events" ("status","alerted_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbox_lease_idx" ON "outbox_events" ("status","locked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_telegram_id_idx" ON "users" ("telegram_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "visual_exemplars_vendor_field_idx" ON "visual_exemplars" ("vendor_name","verified_field");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "voucher_sequences_fy_prefix_uq" ON "voucher_sequences" ("financial_year","prefix");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "weak_ai_decisions_intent_idx" ON "weak_ai_decisions" ("predicted_intent");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "web_fetch_cache_expiry_idx" ON "web_fetch_cache" ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "intent_embeddings_vec_idx" ON "intent_embeddings" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_embeddings_vec_idx" ON "ledger_embeddings" USING hnsw ("embedding" vector_cosine_ops);