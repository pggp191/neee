CREATE TABLE IF NOT EXISTS "library_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"original_path" text NOT NULL,
	"sha256" text NOT NULL,
	"mime" text NOT NULL,
	"page_count" integer,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"learning_card" jsonb,
	"error" text,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_status_check" CHECK ("status" IN ('queued','processing','ready','failed'));--> statement-breakpoint
ALTER TABLE "library_documents" ADD CONSTRAINT "library_documents_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "library_documents_status_idx" ON "library_documents" ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "library_documents_created_by_idx" ON "library_documents" ("created_by_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "library_documents_sha256_idx" ON "library_documents" ("sha256");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "library_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"chunk_index" integer NOT NULL,
	"page_start" integer NOT NULL,
	"page_end" integer NOT NULL,
	"text" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "library_chunks" ADD CONSTRAINT "library_chunks_document_id_library_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "library_documents"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "library_chunks_doc_idx_uq" ON "library_chunks" ("document_id","chunk_index");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "library_chunks_document_idx" ON "library_chunks" ("document_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "library_chunks_vec_idx" ON "library_chunks" USING hnsw ("embedding" vector_cosine_ops);
