import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  numeric,
  pgEnum,
  index,
  uniqueIndex,
  integer,
  boolean,
  customType,
} from 'drizzle-orm/pg-core';
import type { ExtractedInvoice, OutboxEventPayload } from '@gwen/shared';

/**
 * pgvector column. drizzle-orm 0.30.10 has no built-in `vector` export;
 * HNSW indexes are added in the generated migration (File 03).
 */
const vector = customType<{
  data: number[];
  driverData: string;
  config: { dimensions: number };
}>({
  dataType(config) {
    return `vector(${config?.dimensions ?? 384})`;
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: unknown): number[] {
    if (Array.isArray(value)) return value.map(Number);
    if (typeof value === 'string') {
      return value.replace(/^\[/, '').replace(/\]$/, '').split(',').map(Number);
    }
    throw new Error('Unexpected vector value from driver');
  },
});

export const userRoleEnum = pgEnum('user_role', ['admin', 'clerk']);
export const taxTypeEnum = pgEnum('tax_type', ['INTRA_STATE', 'INTER_STATE', 'UNKNOWN']);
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
export const policyTypeEnum = pgEnum('policy_type', [
  'AUTO_REPLY',
  'HITL_APPROVAL',
  'INSTANT_ALERT',
  'IGNORED',
]);
export const documentSourceEnum = pgEnum('document_source', ['telegram', 'whatsapp', 'pwa']);
export const exportModeEnum = pgEnum('export_mode', ['direct', 'download']);
export const exportFormatEnum = pgEnum('export_format', ['TALLY_XML', 'CSV', 'JSON']);
export const exportBatchStatusEnum = pgEnum('export_batch_status', [
  'GENERATED',
  'EXPORTED_TO_TALLY',
  'FAILED',
]);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').unique().notNull(),
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    telegramUserId: text('telegram_user_id').unique(),
    role: userRoleEnum('role').default('clerk').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    telegramIdx: index('users_telegram_id_idx').on(table.telegramUserId),
  }),
);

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
    taxType: taxTypeEnum('tax_type').default('UNKNOWN').notNull(),
    documentType: documentTypeEnum('document_type').default('UNKNOWN').notNull(),
    totalAmount: numeric('total_amount', { precision: 12, scale: 2 }),
    amountConfidence: numeric('amount_confidence', { precision: 3, scale: 2 }),
    overallConfidence: numeric('overall_confidence', { precision: 3, scale: 2 }).notNull(),
    extractedData: jsonb('extracted_data').$type<ExtractedInvoice>().notNull(),
    status: approvalStatusEnum('status').default('pending').notNull(),
    tallyVoucherGuid: text('tally_voucher_guid'),
    exportBatchId: uuid('export_batch_id'),
    financialYear: text('financial_year'),
    voucherNumber: text('voucher_number'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    statusIdx: index('invoices_status_idx').on(table.status),
    expiresAtIdx: index('invoices_expires_at_idx').on(table.expiresAt),
    createdAtIdx: index('invoices_created_at_idx').on(table.createdAt),
    createdByIdx: index('invoices_created_by_idx').on(table.createdByUserId),
  }),
);

export const exportBatches = pgTable(
  'export_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id').notNull(),
    financialYear: text('financial_year').notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id).notNull(),
    mode: exportModeEnum('mode').notNull(),
    targetFormat: exportFormatEnum('target_format').default('TALLY_XML').notNull(),
    status: exportBatchStatusEnum('status').default('GENERATED').notNull(),
    voucherCount: integer('voucher_count').notNull(),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(),
    skippedExisting: jsonb('skipped_existing').$type<string[]>().default([]).notNull(),
    tallyResponse: text('tally_response'),
    filePath: text('file_path'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    groupIdx: index('export_batches_group_idx').on(table.groupId),
    fyIdx: index('export_batches_fy_idx').on(table.financialYear),
  }),
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<OutboxEventPayload>().notNull(),
    status: outboxStatusEnum('status').default('queued').notNull(),
    retryCount: integer('retry_count').default(0).notNull(),
    maxRetries: integer('max_retries').default(5).notNull(),
    lastError: text('last_error'),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
  },
  (table) => ({
    statusNextRetryIdx: index('outbox_status_retry_idx').on(table.status, table.nextRetryAt),
    eventTypeIdx: index('outbox_event_type_idx').on(table.eventType),
    deadLetterIdx: index('outbox_dead_letter_idx').on(table.status, table.alertedAt),
    leaseIdx: index('outbox_lease_idx').on(table.status, table.lockedAt),
  }),
);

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
  }),
);

export const knowledgeLedgers = pgTable(
  'knowledge_ledgers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guid: text('guid').unique().notNull(),
    name: text('name').notNull(),
    parentGroup: text('parent_group').notNull(),
    /**
     * Tally company identifier (Gaps item 8). Not a Gwen tenant UUID and not
     * added to users/invoices — skill "company_id tenancy" stays forbidden.
     * guid stays unique so ledger_aliases can FK it; ingest should namespace
     * a Tally GUID that collides across companies.
     */
    companyId: text('company_id').default('DEFAULT').notNull(),
    /** GSTIN state code (two digits). Null = unknown; never defaulted to a treatment. */
    stateCode: text('state_code'),
    closingBalance: numeric('closing_balance', { precision: 14, scale: 2 }).default('0.00'),
    isDebit: boolean('is_debit').default(true).notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    nameIdx: index('knowledge_ledgers_name_idx').on(table.name),
    companyIdx: index('knowledge_ledgers_company_idx').on(table.companyId),
    stateIdx: index('knowledge_ledgers_state_code_idx').on(table.stateCode),
    companyGuidUq: uniqueIndex('knowledge_ledgers_company_guid_uq').on(table.companyId, table.guid),
  }),
);

export const ledgerAliases = pgTable(
  'ledger_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rawVendorName: text('raw_vendor_name').unique().notNull(),
    ledgerGuid: text('ledger_guid').references(() => knowledgeLedgers.guid).notNull(),
    verifiedByUserId: uuid('verified_by_user_id').references(() => users.id).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    ledgerIdx: index('ledger_aliases_ledger_guid_idx').on(table.ledgerGuid),
  }),
);

export const modelTrainingDataset = pgTable(
  'model_training_dataset',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
    imagePath: text('image_path').notNull(),
    modelRawOutput: jsonb('model_raw_output').notNull(),
    humanCorrectedOutput: jsonb('human_corrected_output').notNull(),
    fieldDifferences: jsonb('field_differences').notNull(),
    editedByUserId: uuid('edited_by_user_id').references(() => users.id).notNull(),
    verifiedByUserId: uuid('verified_by_user_id').references(() => users.id),
    isVerifiedForTraining: boolean('is_verified_for_training').default(false).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    invoiceIdx: index('training_dataset_invoice_idx').on(table.invoiceId),
    verifiedIdx: index('training_dataset_verified_idx').on(table.isVerifiedForTraining),
  }),
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    action: text('action').notNull(),
    actor: text('actor').notNull(),
    entityId: text('entity_id'),
    metadata: jsonb('metadata').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    actionIdx: index('audit_logs_action_idx').on(table.action),
    createdAtIdx: index('audit_logs_created_at_idx').on(table.createdAt),
  }),
);

export const visualExemplars = pgTable(
  'visual_exemplars',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorName: text('vendor_name').notNull(),
    invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
    cropImagePath: text('crop_image_path').notNull(),
    verifiedField: text('verified_field').notNull(),
    verifiedValue: text('verified_value').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    vendorFieldIdx: index('visual_exemplars_vendor_field_idx').on(
      table.vendorName,
      table.verifiedField,
    ),
  }),
);

export const customVocabulary = pgTable(
  'custom_vocabulary',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    term: text('term').unique().notNull(),
    category: text('category').notNull(),
    frequencyCount: integer('frequency_count').default(1).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    freqIdx: index('custom_vocabulary_freq_idx').on(table.frequencyCount),
  }),
);

export const contactTrustScores = pgTable('contact_trust_scores', {
  id: uuid('id').primaryKey().defaultRandom(),
  phoneNumber: text('phone_number')
    .unique()
    .notNull()
    .references(() => contactPolicies.phoneNumber),
  totalInteractions: integer('total_interactions').default(0).notNull(),
  unmodifiedApprovals: integer('unmodified_approvals').default(0).notNull(),
  humanEdits: integer('human_edits').default(0).notNull(),
  humanRejections: integer('human_rejections').default(0).notNull(),
  currentStreak: integer('current_streak').default(0).notNull(),
  currentTrustScore: numeric('current_trust_score', { precision: 3, scale: 2 })
    .default('0.00')
    .notNull(),
  isAutoPromoted: boolean('is_auto_promoted').default(false).notNull(),
  lastSuggestedAt: timestamp('last_suggested_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const ledgerEmbeddings = pgTable('ledger_embeddings', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
  vendorName: text('vendor_name').notNull(),
  sourceText: text('source_text').notNull(),
  embedding: vector('embedding', { dimensions: 384 }).notNull(),
  chosenLedgerName: text('chosen_ledger_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const linguisticPreferences = pgTable('linguistic_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  script: text('script').notNull(),
  originalPhrase: text('original_phrase').notNull(),
  preferredPhrase: text('preferred_phrase').notNull(),
  verifiedByUserId: uuid('verified_by_user_id').references(() => users.id).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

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
  }),
);

export const layoutTemplates = pgTable(
  'layout_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorGstin: text('vendor_gstin'),
    vendorName: text('vendor_name').notNull(),
    layoutFingerprint: text('layout_fingerprint').notNull(),
    anchorKeywords: jsonb('anchor_keywords').$type<string[]>().notNull(),
    fieldBoundingBoxes: jsonb('field_bounding_boxes')
      .$type<Record<string, { x: number; y: number; width: number; height: number }>>()
      .notNull(),
    sourceKind: text('source_kind').notNull(),
    successCount: integer('success_count').default(0).notNull(),
    failureCount: integer('failure_count').default(0).notNull(),
    isActive: boolean('is_active').default(false).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    lookupIdx: index('layout_templates_lookup_idx').on(table.vendorGstin, table.layoutFingerprint),
    vendorIdx: index('layout_templates_vendor_idx').on(table.vendorName),
  }),
);

export const intentEmbeddings = pgTable(
  'intent_embeddings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    intentCategory: text('intent_category').notNull(),
    sampleText: text('sample_text').notNull(),
    embedding: vector('embedding', { dimensions: 384 }).notNull(),
    actionHandler: text('action_handler').notNull(),
    isFinancial: boolean('is_financial').default(true).notNull(),
    isActive: boolean('is_active').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    categoryIdx: index('intent_embeddings_category_idx').on(table.intentCategory),
  }),
);

export const weakAiDecisions = pgTable(
  'weak_ai_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inputHash: text('input_hash').notNull(),
    predictedIntent: text('predicted_intent').notNull(),
    confidence: numeric('confidence', { precision: 5, scale: 4 }).notNull(),
    margin: numeric('margin', { precision: 5, scale: 4 }).notNull(),
    decision: text('decision').notNull(),
    actualRoute: text('actual_route'),
    wasCorrect: boolean('was_correct'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    intentIdx: index('weak_ai_decisions_intent_idx').on(table.predictedIntent),
  }),
);

export const voucherSequences = pgTable(
  'voucher_sequences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    financialYear: text('financial_year').notNull(),
    prefix: text('prefix').notNull(),
    nextNumber: integer('next_number').default(1).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    fyPrefixUq: uniqueIndex('voucher_sequences_fy_prefix_uq').on(table.financialYear, table.prefix),
  }),
);

export const libraryDocuments = pgTable(
  'library_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    originalPath: text('original_path').notNull(),
    sha256: text('sha256').notNull(),
    mime: text('mime').notNull(),
    pageCount: integer('page_count'),
    chunkCount: integer('chunk_count').default(0).notNull(),
    status: text('status').default('queued').notNull(),
    learningCard: jsonb('learning_card').$type<{
      title: string;
      pageCount: number;
      chunkCount: number;
      headings: string[];
    }>(),
    error: text('error'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    statusIdx: index('library_documents_status_idx').on(table.status),
    createdByIdx: index('library_documents_created_by_idx').on(table.createdByUserId),
    shaIdx: index('library_documents_sha256_idx').on(table.sha256),
  }),
);

export const libraryChunks = pgTable(
  'library_chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .references(() => libraryDocuments.id, { onDelete: 'cascade' })
      .notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    pageStart: integer('page_start').notNull(),
    pageEnd: integer('page_end').notNull(),
    text: text('text').notNull(),
    embedding: vector('embedding', { dimensions: 384 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    docChunkUq: uniqueIndex('library_chunks_doc_idx_uq').on(table.documentId, table.chunkIndex),
    documentIdx: index('library_chunks_document_idx').on(table.documentId),
  }),
);
