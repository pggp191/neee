# Architecture Plan — File 03 of 13: PostgreSQL Storage Engine & Drizzle ORM Schema

This file defines the complete database architecture, connection pooling, table schemas, transactional outbox tables, and migration tooling using **Drizzle ORM** with **PostgreSQL 16**.

  

### 1. Backend Package Configuration

#### `packages/backend/package.json`

JSON

```
{
  "name": "@gwen/backend",
  "version": "1.0.0",
  "main": "./dist/server.js",
  "scripts": {
    "build": "rimraf dist && tsc",
    "dev": "tsx watch src/server.ts",
    "worker:dev": "tsx watch src/outbox/worker.ts",
    "db:generate": "drizzle-kit generate",
    "db:migrate": "tsx src/db/migrate.ts",
    "db:seed": "tsx src/db/seed.ts",
    "db:studio": "drizzle-kit studio"
  },
  "dependencies": {
    "@gwen/shared": "workspace:*",
    "fastify": "^4.27.0",
    "@fastify/cors": "^9.0.1",
    "@fastify/jwt": "^8.0.1",
    "@fastify/multipart": "^8.2.0",
    "@fastify/static": "^7.0.4",
    "drizzle-orm": "^0.30.10",
    "postgres": "^3.4.4",
    "bullmq": "^5.7.8",
    "ioredis": "^5.4.1",
    "zod": "^3.23.8",
    "dotenv": "^16.4.5"
  },
  "devDependencies": {
    "drizzle-kit": "^0.21.4",
    "tsx": "^4.7.2",
    "typescript": "^5.4.5",
    "rimraf": "^5.0.5",
    "@types/node": "^20.12.7"
  }
}
```

### 2. Drizzle Configuration (`packages/backend/drizzle.config.ts`)

TypeScript

```
import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config({ path: '../../.env' });

// drizzle-kit is CLI tooling and runs outside the Fastify process, so it cannot import
// config/env.ts (that module validates the FULL runtime env and would fail here on
// unrelated missing keys). This is the one place a direct process.env read is correct -
// and it still must not carry a default.
function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');
  return url;
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    // No `|| 'postgresql://gwen_admin:...'` fallback. A default that works on the dev box
    // means a missing DATABASE_URL fails silently by connecting somewhere plausible,
    // and it puts a real-looking password in git. Fail loudly instead.
    url: requireDatabaseUrl(),
  },
  verbose: true,
  strict: true,
});
```

### 3. Database Connection Pool (`packages/backend/src/db/client.ts`)

TypeScript

```
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema.js';
import { env } from '../config/env.js';

// env.ts owns dotenv loading and Zod validation (CLAUDE.md section 2: secrets and DB URLs
// go through config/env.ts, never a direct process.env read in a runtime module).
//
// The previous `process.env.DATABASE_URL || 'postgresql://gwen_admin:gwen_secure_password@...'`
// was worse than a missing value: it put a real-looking credential in git, and a typo'd or
// unset DATABASE_URL would connect to a plausible-looking database instead of failing.
export const queryClient = postgres(env.DATABASE_URL, {
  max: 20,              // Max connections in pool
  idle_timeout: 30,     // Close idle connections after 30 seconds
  connect_timeout: 10,  // Timeout connection attempt after 10s
});

export const db = drizzle(queryClient, { schema });
```

### 4. Complete Schema Definition (`packages/backend/src/db/schema.ts`)

TypeScript

```
import { pgTable, uuid, text, timestamp, jsonb, numeric, pgEnum, index, uniqueIndex, integer, boolean, vector } from 'drizzle-orm/pg-core';
import type { ExtractedInvoice, OutboxEventPayload } from '@gwen/shared';

// ==========================================
// 1. ENUMS
// ==========================================
export const userRoleEnum = pgEnum('user_role', ['admin', 'clerk']);
export const taxTypeEnum = pgEnum('tax_type', ['INTRA_STATE', 'INTER_STATE', 'UNKNOWN']);
// A SEPARATE axis from taxType. A composition/exempt vendor's BILL_OF_SUPPLY has a valid
// GSTIN and zero tax, so subtotal === total and the Rs 0.50 rule passes cleanly; without
// this column it posts as a taxable purchase carrying no tax and misfiles ITC.
// OTHER = read the page, it is something else. UNKNOWN = could not read it. Keeping both
// tells you whether Stark is failing or your vendors send documents nobody scoped for.
export const documentTypeEnum = pgEnum('document_type', [
  'TAX_INVOICE',
  'BILL_OF_SUPPLY',
  'RECEIPT',
  'OTHER',
  'UNKNOWN',
]);
export const approvalStatusEnum = pgEnum('approval_status', [
  'pending',
  'approved',
  'rejected',
  'exported_to_tally',
  'expired',
]);
export const outboxStatusEnum = pgEnum('outbox_status', ['queued', 'processing', 'completed', 'failed']);
export const policyTypeEnum = pgEnum('policy_type', ['AUTO_REPLY', 'HITL_APPROVAL', 'INSTANT_ALERT', 'IGNORED']);
export const documentSourceEnum = pgEnum('document_source', ['telegram', 'whatsapp', 'pwa']);
export const exportModeEnum = pgEnum('export_mode', ['direct', 'download']);
// What the bytes are. Orthogonal to exportModeEnum, which is whether Tally was posted to:
// a downloaded file is NOT automatically exported_to_tally, since nothing confirmed the import.
export const exportFormatEnum = pgEnum('export_format', ['TALLY_XML', 'CSV', 'JSON']);
export const exportBatchStatusEnum = pgEnum('export_batch_status', [
  'GENERATED',          // document built; invoices still 'approved'
  'EXPORTED_TO_TALLY',  // confirmed import; invoices flipped to exported_to_tally
  'FAILED',
]);

// ==========================================
// 2. USERS TABLE (RBAC)
// ==========================================
// telegramUserId is what the Telegram webhook checks before honouring an
// Approve/Reject tap. Without it, anyone who can reach the webhook can approve.
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').unique().notNull(),
    passwordHash: text('password_hash').notNull(), // argon2id; per-user, never a shared secret
    fullName: text('full_name').notNull(),
    telegramUserId: text('telegram_user_id').unique(),
    role: userRoleEnum('role').default('clerk').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    telegramIdx: index('users_telegram_id_idx').on(table.telegramUserId),
  })
);

// ==========================================
// 3. INVOICES & EXTRACTED DOCUMENTS TABLE
// ==========================================
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: documentSourceEnum('source').notNull(),
    imagePath: text('image_path').notNull(),
    vendorName: text('vendor_name'),
    vendorConfidence: numeric('vendor_confidence', { precision: 3, scale: 2 }),
    vendorGstin: text('vendor_gstin'),
    vendorGstinConfidence: numeric('vendor_gstin_confidence', { precision: 3, scale: 2 }),
    buyerGstin: text('buyer_gstin'),
    // Resolved by determineTaxType() in TypeScript. UNKNOWN must route to HITL,
    // never default silently to a tax treatment.
    taxType: taxTypeEnum('tax_type').default('UNKNOWN').notNull(),
    // Read off the page, never inferred from "tax happened to be zero".
    documentType: documentTypeEnum('document_type').default('UNKNOWN').notNull(),
    totalAmount: numeric('total_amount', { precision: 12, scale: 2 }), // Ben's recomputed figure
    amountConfidence: numeric('amount_confidence', { precision: 3, scale: 2 }),
    overallConfidence: numeric('overall_confidence', { precision: 3, scale: 2 }).notNull(),
    extractedData: jsonb('extracted_data').$type<ExtractedInvoice>().notNull(),
    status: approvalStatusEnum('status').default('pending').notNull(),
    tallyVoucherGuid: text('tally_voucher_guid'),
    exportBatchId: uuid('export_batch_id'),
    // Indian FY (1 April - 31 March), resolved from the INVOICE date by
    // resolveFinancialYear() in @gwen/shared. Never from now(): an invoice
    // dated 2026-03-31 belongs to FY 2025-26 even when exported in April.
    financialYear: text('financial_year'),
    // Human-readable '2026-27/PUR/0142'. Allocated ONCE at first export and
    // reused on every retry. This is NOT the idempotency key: <VOUCHERKEY>
    // carries the invoice UUID, because a counter re-allocated on retry would
    // defeat the pre-flight existence check and duplicate the voucher.
    voucherNumber: text('voucher_number'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(), // Now + 24 Hours
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    statusIdx: index('invoices_status_idx').on(table.status),
    expiresAtIdx: index('invoices_expires_at_idx').on(table.expiresAt),
    createdAtIdx: index('invoices_created_at_idx').on(table.createdAt),
    createdByIdx: index('invoices_created_by_idx').on(table.createdByUserId),
  })
);

// ==========================================
// 3b. EXPORT BATCHES (manual Tally sync audit trail)
// ==========================================
// ONE ROW PER EMITTED DOCUMENT, which means one row per financial year. A single admin
// action spanning two FYs writes two rows sharing a groupId, because Tally imports into
// whichever company/year is active and a merged file misfiles the minority year.
export const exportBatches = pgTable(
  'export_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Ties the documents from one "Sync Batch" tap together. Length > 1 is normal in April.
    groupId: uuid('group_id').notNull(),
    // From resolveFinancialYear(invoice.invoice_date), never now().
    financialYear: text('financial_year').notNull(), // '2026-27'
    createdByUserId: uuid('created_by_user_id').references(() => users.id).notNull(),
    // WHETHER Tally was posted to. Distinct from targetFormat, which is what the bytes are.
    mode: exportModeEnum('mode').notNull(),
    targetFormat: exportFormatEnum('target_format').default('TALLY_XML').notNull(),
    status: exportBatchStatusEnum('status').default('GENERATED').notNull(),
    voucherCount: integer('voucher_count').notNull(),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(),
    // What the pre-flight existence check skipped. The only record that the idempotency
    // guard ran and what it caught - do not drop this field.
    skippedExisting: jsonb('skipped_existing').$type<string[]>().default([]).notNull(),
    tallyResponse: text('tally_response'),
    // NULLABLE: a mode='direct' post produces no file. A notNull file_path would make the
    // direct path unrepresentable.
    filePath: text('file_path'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    groupIdx: index('export_batches_group_idx').on(table.groupId),
    fyIdx: index('export_batches_fy_idx').on(table.financialYear),
  })
);

// ==========================================
// 4. TRANSACTIONAL OUTBOX TABLE
// ==========================================
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventType: text('event_type').notNull(), // 'TELEGRAM_APPROVAL_REQUEST' | 'TELEGRAM_ALERT' | 'WHATSAPP_SEND_REPLY' — never Tally
    payload: jsonb('payload').$type<OutboxEventPayload>().notNull(),
    status: outboxStatusEnum('status').default('queued').notNull(),
    retryCount: integer('retry_count').default(0).notNull(),
    maxRetries: integer('max_retries').default(5).notNull(),
    lastError: text('last_error'),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    // --- Dead-letter tracking (File 13 section 2) ---
    failedAt: timestamp('failed_at', { withTimezone: true }),
    // Set only when the DIRECT Telegram alert succeeded. status='failed' AND
    // alertedAt IS NULL is the backlog of events nobody was ever told about,
    // which /health exposes as a counter.
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    // Lease. A worker that dies mid-event leaves a row stranded in 'processing':
    // not queued so nothing retries it, not failed so nothing alerts. Rows held
    // past OUTBOX_LEASE_TIMEOUT_MS are reclaimed to 'queued' with retryCount++,
    // so a poison event still reaches the dead-letter path instead of looping.
    lockedAt: timestamp('locked_at', { withTimezone: true }),
  },
  (table) => ({
    statusNextRetryIdx: index('outbox_status_retry_idx').on(table.status, table.nextRetryAt),
    eventTypeIdx: index('outbox_event_type_idx').on(table.eventType),
    // Drives the unalerted dead-letter counter and the lease reaper.
    deadLetterIdx: index('outbox_dead_letter_idx').on(table.status, table.alertedAt),
    leaseIdx: index('outbox_lease_idx').on(table.status, table.lockedAt),
  })
);

// ==========================================
// 5. CONTACT POLICIES TABLE (Stacy Allowlist/HITL)
// ==========================================
export const contactPolicies = pgTable(
  'contact_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phoneNumber: text('phone_number').unique().notNull(),
    contactName: text('contact_name').notNull(),
    policyType: policyTypeEnum('policy_type').default('HITL_APPROVAL').notNull(),
    notes: text('notes'),
    allowedTopics: jsonb('allowed_topics').$type<string[]>().default([]).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    phoneIdx: index('contact_policies_phone_idx').on(table.phoneNumber),
  })
);

// ==========================================
// 6. KNOWLEDGE & LEDGER CACHE (Ben ground truth, Master Data for Fuzzy Matching)
// ==========================================
export const knowledgeLedgers = pgTable(
  'knowledge_ledgers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guid: text('guid').unique().notNull(),
    name: text('name').notNull(),
    parentGroup: text('parent_group').notNull(), // e.g. 'Sundry Creditors', 'Bank Accounts'
    closingBalance: numeric('closing_balance', { precision: 14, scale: 2 }).default('0.00'),
    isDebit: boolean('is_debit').default(true).notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    nameIdx: index('knowledge_ledgers_name_idx').on(table.name),
  })
);

// ==========================================
// 7. LEDGER ALIASES (human-confirmed name -> ledger)
// ==========================================
// A vendor renamed in Tally ("Sharma Logistics" -> "Sharma Logistics Pvt Ltd") drops below
// FUSE_LEDGER_THRESHOLD permanently. The alternative fix is loosening that threshold, which
// degrades every OTHER match at the same time. So a human's confirmation is stored once and
// applied deterministically: exact match here runs BEFORE fuse.js.
//
// Admin-written and audited. A wrong alias silently misroutes every future invoice from that
// vendor, which is the same class of harm as a bad training row.
export const ledgerAliases = pgTable(
  'ledger_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The OCR string as it appears on the vendor's documents, NORMALISED on write:
    // lowercased, whitespace collapsed. Without normalisation "Sharma Logistics" and
    // "Sharma  Logistics" are two rows and the exact-match lookup misses half the time.
    // .unique() already creates the index, so no separate index() entry is needed.
    rawVendorName: text('raw_vendor_name').unique().notNull(),
    // KEYED ON GUID, not on the ledger name. The whole reason this table exists is that
    // ledgers get RENAMED in Tally; storing canonical_ledger_name would break on exactly
    // the event it is meant to survive. Tally GUIDs are stable across renames.
    ledgerGuid: text('ledger_guid').references(() => knowledgeLedgers.guid).notNull(),
    // Admin-only and audited. A wrong alias silently misroutes every future invoice from
    // this vendor - the same class of harm as a poisoned training row.
    verifiedByUserId: uuid('verified_by_user_id').references(() => users.id).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    ledgerIdx: index('ledger_aliases_ledger_guid_idx').on(table.ledgerGuid),
  })
);

// ==========================================
// 8. CONTINUOUS FINE-TUNING DATASET RECORDER
// ==========================================
export const modelTrainingDataset = pgTable(
  'model_training_dataset',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
    imagePath: text('image_path').notNull(),
    modelRawOutput: jsonb('model_raw_output').notNull(),
    humanCorrectedOutput: jsonb('human_corrected_output').notNull(),
    fieldDifferences: jsonb('field_differences').notNull(), // Records human corrections for LoRA
    // --- Verification gate (File 13 section 4) ---
    // "A human corrected it" is not the same as "the correction is right". A
    // clerk who mistypes a total teaches the model that mistake, and the
    // golden-set eval only catches it after a training run - late and expensive.
    editedByUserId: uuid('edited_by_user_id').references(() => users.id).notNull(),
    verifiedByUserId: uuid('verified_by_user_id').references(() => users.id),
    // Defaults false for EVERY role, including admin: an admin can typo a total
    // as easily as a clerk. Setting it true requires an admin AND
    // verifiedByUserId <> editedByUserId - self-verification is refused in code.
    isVerifiedForTraining: boolean('is_verified_for_training').default(false).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    invoiceIdx: index('training_dataset_invoice_idx').on(table.invoiceId),
    // The training exporter selects on this; MIN_TRAINING_SAMPLES counts only
    // verified rows, or the 200-row floor is met with unreviewed data.
    verifiedIdx: index('training_dataset_verified_idx').on(table.isVerifiedForTraining),
  })
);

// ==========================================
// 9. TELEMETRY & AUDIT LOGS TABLE
// ==========================================
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    action: text('action').notNull(), // 'HITL_APPROVED', 'HITL_REJECTED', 'WHATSAPP_AUTO_REPLIED'
    actor: text('actor').notNull(),   // 'ADMIN_TELEGRAM', 'STACY_AGENT', 'BEN_VAULT'
    entityId: text('entity_id'),     // e.g. invoice_id or contact_id
    metadata: jsonb('metadata').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    actionIdx: index('audit_logs_action_idx').on(table.action),
    createdAtIdx: index('audit_logs_created_at_idx').on(table.createdAt),
  })
);
// ==========================================
// 10. TIER-1 MEMORY: STARK HANDWRITING EXEMPLARS (File 11)
// ==========================================
// Human-corrected fields ONLY. Raw OCR crops would teach Stark its own mistakes.
// Paths here are excluded from every uploads/ cleanup job.
export const visualExemplars = pgTable(
  'visual_exemplars',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorName: text('vendor_name').notNull(),
    invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
    cropImagePath: text('crop_image_path').notNull(),
    verifiedField: text('verified_field').notNull(), // 'totalAmount', 'invoiceDate', ...
    verifiedValue: text('verified_value').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    vendorFieldIdx: index('visual_exemplars_vendor_field_idx').on(table.vendorName, table.verifiedField),
  })
);

// ==========================================
// 11. TIER-1 MEMORY: WHISPER DOMAIN VOCABULARY (File 11)
// ==========================================
// Sourced only from approved rows. The 200-token injection cap lives in
// memory/vocabulary.ts - an oversized bias list makes Whisper emit terms
// nobody said.
export const customVocabulary = pgTable(
  'custom_vocabulary',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    term: text('term').unique().notNull(),
    category: text('category').notNull(), // 'VENDOR' | 'PRODUCT' | 'LEDGER' | 'TERM'
    frequencyCount: integer('frequency_count').default(1).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    freqIdx: index('custom_vocabulary_freq_idx').on(table.frequencyCount),
  })
);

// ==========================================
// 12. GWEN PROGRESSIVE AUTONOMY (W13, File 11)
// ==========================================
// Records from day one; may only SUGGEST a promotion past the thresholds in
// CLAUDE.md section 6a. Promotion needs a human tap; demotion is automatic.
export const contactTrustScores = pgTable('contact_trust_scores', {
  id: uuid('id').primaryKey().defaultRandom(),
  phoneNumber: text('phone_number').unique().notNull().references(() => contactPolicies.phoneNumber),
  totalInteractions: integer('total_interactions').default(0).notNull(),
  unmodifiedApprovals: integer('unmodified_approvals').default(0).notNull(),
  humanEdits: integer('human_edits').default(0).notNull(),
  humanRejections: integer('human_rejections').default(0).notNull(),
  currentStreak: integer('current_streak').default(0).notNull(), // resets on any edit/reject
  currentTrustScore: numeric('current_trust_score', { precision: 3, scale: 2 }).default('0.00').notNull(),
  isAutoPromoted: boolean('is_auto_promoted').default(false).notNull(),
  lastSuggestedAt: timestamp('last_suggested_at', { withTimezone: true }), // do not nag
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// ==========================================
// 13. TIER-1 MEMORY: PGVECTOR LEDGER RECALL (File 11)
// ==========================================
// Requires the pgvector/pgvector:pg16 image and CREATE EXTENSION vector.
// A neighbour match is a SUGGESTION shown to a human, never an auto-assignment.
export const ledgerEmbeddings = pgTable('ledger_embeddings', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
  vendorName: text('vendor_name').notNull(),
  sourceText: text('source_text').notNull(),
  embedding: vector('embedding', { dimensions: 384 }).notNull(), // all-MiniLM-L6-v2 (CPU/ONNX)
  chosenLedgerName: text('chosen_ledger_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// ==========================================
// 14. TIER-1 MEMORY: FERB PHRASING PREFERENCES (File 11)
// ==========================================
// Wording only. Never a number, date, GST treatment, or ledger name.
export const linguisticPreferences = pgTable('linguistic_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  script: text('script').notNull(), // 'DEVANAGARI' | 'LATIN'
  originalPhrase: text('original_phrase').notNull(),
  preferredPhrase: text('preferred_phrase').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// ==========================================
// 15. TOM WEB RETRIEVAL CACHE (File 10)
// ==========================================
// Untrusted scraped text. Never a source of financial truth and never written
// to invoices, knowledge_ledgers, or a Tally voucher.
export const webFetchCache = pgTable(
  'web_fetch_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    url: text('url').unique().notNull(),
    finalUrl: text('final_url').notNull(),
    title: text('title'),
    content: text('content').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    expiryIdx: index('web_fetch_cache_expiry_idx').on(table.expiresAt),
  })
);

// ==========================================
// 16. WEAK-AI CASCADE (File 12)
// ==========================================
// Tier 0/1 is a routing optimisation on CPU. It decides WHERE a request goes,
// never WHAT the answer is when the answer is money, policy, or a write.

// Learned document layouts. A hit aims Stark at a region or reads a digital
// PDF's text layer. It never skips Zod, Ben's recompute, the Rs 0.50 rule, or
// HITL: a vendor adding one line item silently shifts every bounding box.
export const layoutTemplates = pgTable(
  'layout_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Nullable on purpose: taxType UNKNOWN / missing GSTIN is a legal state here,
    // so the GSTIN cannot be a NOT NULL lookup key.
    vendorGstin: text('vendor_gstin'),
    vendorName: text('vendor_name').notNull(),
    // Hash of the anchor set. A changed layout creates a NEW row rather than
    // mutating the old one, so a vendor's redesign cannot corrupt history.
    layoutFingerprint: text('layout_fingerprint').notNull(),
    anchorKeywords: jsonb('anchor_keywords').$type<string[]>().notNull(),
    fieldBoundingBoxes: jsonb('field_bounding_boxes')
      .$type<Record<string, { x: number; y: number; width: number; height: number }>>()
      .notNull(),
    sourceKind: text('source_kind').notNull(), // 'PDF_TEXT_LAYER' | 'ROI_CROP'
    successCount: integer('success_count').default(0).notNull(),
    // The original design had no failure counter, so a drifting template would
    // be trusted forever. TEMPLATE_MAX_FAILURES in 20 uses flips is_active off.
    failureCount: integer('failure_count').default(0).notNull(),
    isActive: boolean('is_active').default(false).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    lookupIdx: index('layout_templates_lookup_idx').on(table.vendorGstin, table.layoutFingerprint),
    vendorIdx: index('layout_templates_vendor_idx').on(table.vendorName),
  })
);

// Intent signatures for the CPU router. A real pgvector column, not jsonb:
// k-NN runs in Postgres against an HNSW index, never by loading every row
// into Node and looping.
export const intentEmbeddings = pgTable(
  'intent_embeddings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    intentCategory: text('intent_category').notNull(),
    sampleText: text('sample_text').notNull(),
    embedding: vector('embedding', { dimensions: 384 }).notNull(), // all-MiniLM-L6-v2 (CPU/ONNX)
    actionHandler: text('action_handler').notNull(),
    // Safe default: a new intent is treated as financial, so it goes to HITL
    // until someone deliberately marks it otherwise.
    isFinancial: boolean('is_financial').default(true).notNull(),
    // Shadow mode until calibrated against >= WEAK_AI_SHADOW_SAMPLES messages.
    isActive: boolean('is_active').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    categoryIdx: index('intent_embeddings_category_idx').on(table.intentCategory),
  })
);

// Shadow-mode evidence, written on every classification whether it fast-pathed
// or not. Stores a hash of the input: this table exists to measure routing
// accuracy, and a permanent plaintext copy of every customer message is a
// privacy cost with no analytical benefit.
export const weakAiDecisions = pgTable(
  'weak_ai_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inputHash: text('input_hash').notNull(),
    predictedIntent: text('predicted_intent').notNull(),
    confidence: numeric('confidence', { precision: 5, scale: 4 }).notNull(),
    margin: numeric('margin', { precision: 5, scale: 4 }).notNull(),
    decision: text('decision').notNull(), // 'FAST_PATH' | 'ESCALATE' | 'SHADOW'
    actualRoute: text('actual_route'),
    wasCorrect: boolean('was_correct'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    intentIdx: index('weak_ai_decisions_intent_idx').on(table.predictedIntent),
  })
);

// ==========================================
// 17. VOUCHER SEQUENCES (File 13)
// ==========================================
// Per-(financial year, prefix) counters for human-readable voucher numbers
// like '2026-27/PUR/0142'.
//
// A TABLE ROW read with SELECT ... FOR UPDATE, deliberately NOT a Postgres
// SEQUENCE: sequences do not roll back, so an aborted export burns a number and
// leaves a gap in the voucher series. Auditors ask about gaps.
//
// The number here is for humans. It is NOT the idempotency key - <VOUCHERKEY>
// carries the invoice UUID, because a counter re-allocated on a retry would
// defeat the pre-flight existence check and post a duplicate voucher.
export const voucherSequences = pgTable(
  'voucher_sequences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    financialYear: text('financial_year').notNull(), // '2026-27'
    prefix: text('prefix').notNull(),                // 'PUR' | 'SAL' | 'JRN'
    nextNumber: integer('next_number').default(1).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    fyPrefixUq: uniqueIndex('voucher_sequences_fy_prefix_uq').on(
      table.financialYear,
      table.prefix
    ),
  })
);
```

**Hand-written index migrations.** Drizzle does not emit HNSW indexes, so add these to the
generated SQL after `db:generate`:

```sql
CREATE INDEX intent_embeddings_vec_idx
  ON intent_embeddings USING hnsw (embedding vector_cosine_ops);

CREATE INDEX ledger_embeddings_vec_idx
  ON ledger_embeddings USING hnsw (embedding vector_cosine_ops);
```

### 5. Migration Runner (`packages/backend/src/db/migrate.ts`)

TypeScript

```
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { db, queryClient } from './client.js';

async function runMigrations() {
  console.log('⏳ Running PostgreSQL migrations...');
  try {
    await migrate(db, { migrationsFolder: './drizzle/migrations' });
    console.log('✅ Migrations completed successfully.');
  } catch (error) {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  } finally {
    await queryClient.end();
  }
}

runMigrations();
```

### 6. Seed Script (`packages/backend/src/db/seed.ts`)

TypeScript

```
import { db, queryClient } from './client.js';
import { contactPolicies } from './schema.js';

async function seed() {
  console.log('🌱 Seeding initial contact policies...');
  
  // Seed sample allowlisted / HITL contacts
  await db.insert(contactPolicies).values([
    {
      phoneNumber: '+919876543210',
      contactName: 'Primary Vendor - Sharma Logistics',
      policyType: 'AUTO_REPLY',
      notes: 'Trusted vendor. Can receive automated outstanding balance statements.',
      allowedTopics: ['outstanding_balance', 'payment_status'],
    },
    {
      phoneNumber: '+919123456789',
      contactName: 'Client - Patel Enterprises',
      policyType: 'HITL_APPROVAL',
      notes: 'Requires human review before sending invoices or replies.',
      allowedTopics: ['all'],
    },
  ]).onConflictDoNothing();

  console.log('✅ Seeding complete.');
  await queryClient.end();
}

seed();
```

File 03 provides the persistence layer, Drizzle schemas, connection pooling, and migration runner.

  

Whenever you are ready, say **"continue"** to proceed to **File 04: Fastify Backend, Gwen Orchestrator & Outbox Worker**.