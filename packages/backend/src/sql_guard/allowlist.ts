/** Tables Grey may name in a SELECT. Must match infra/sql/grant-readonly.sql. */
export const GREY_READABLE_TABLES = [
  'invoices',
  'knowledge_ledgers',
  'ledger_aliases',
  'contact_policies',
  'export_batches',
  'voucher_sequences',
  'audit_logs',
  'model_training_dataset',
] as const;

export type GreyReadableTable = (typeof GREY_READABLE_TABLES)[number];

/** Never readable at any role. User prompt listed audit_logs here; File 10 / CLAUDE.md keep it on the allowlist. */
export const GREY_FORBIDDEN_TABLES = [
  'users',
  'outbox_events',
  'intent_embeddings',
  'ledger_embeddings',
  'library_documents',
  'library_chunks',
  'visual_exemplars',
] as const;

export const GREY_FORBIDDEN_FUNCTIONS = [
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_dir',
  'pg_sleep',
  'dblink',
  'dblink_exec',
  'lo_import',
  'lo_export',
  'lo_get',
  'lo_put',
  'lo_unlink',
  'pg_execute_server_program',
] as const;

export const GREY_READABLE_SET = new Set<string>(GREY_READABLE_TABLES);
export const GREY_FORBIDDEN_TABLE_SET = new Set<string>(GREY_FORBIDDEN_TABLES);
export const GREY_FORBIDDEN_FUNCTION_SET = new Set<string>(GREY_FORBIDDEN_FUNCTIONS);
