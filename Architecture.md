# Gwen — Master Architecture & System Specification

> **MASTER SYSTEM DOCUMENTATION.** All development, sub-agent behaviors, schema contracts, and runtime boundaries must strictly conform to this file.
>
> **Last updated:** 2026-09-10 (GPU model-tag affinity lock + MODEL_AFFINITY_MAX_WAIT_MS; W12 exemplars + echo + approve-only ledger embeddings; W3 admin policies HTTP + PWA `/policies`; W5 PWA `/chat`; Grounding Ledgers tab; W7 `POST /api/vault`, PWA `/grounding`, PWA Reject; Stacy Redis burst; 9-agent roster, File 14 domain competencies, MIME-routed intake, Cursor skill adapters)
>
> AI agents: `CLAUDE.md` is the operating law (anti-hallucination, forbidden shortcuts). This file is the architecture. They must not contradict. If they ever do, stop and ask — do not invent a third design.

---

## 1. System Topology: Docker vs. Native Windows

The runtime is split to maximize 12GB GPU inference performance while keeping persistent infrastructure containerized and isolated.

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                           WINDOWS WORKSTATION RUNTIME                           │
│                                                                                 │
│   ┌────────────────────────────────┐       ┌────────────────────────────────┐   │
│   │   DOCKER COMPOSE (Isolated)    │       │   NATIVE SERVICES (via PM2)    │   │
│   │                                │       │                                │   │
│   │  • PostgreSQL 16 + pgvector    │◄─────►│  • Fastify Core API (Gwen)     │   │
│   │  • Redis 7 (BullMQ Priority Q) │       │  • Ollama Engine (12GB CUDA)   │   │
│   │  • Local Media Volume          │       │  • Stacy (WhatsApp session)    │   │
│   │                                │       │  • Stark (Vision / OCR)        │   │
│   └────────────────────────────────┘       │  • Ben (Vault / Database)      │   │
│                                            │  • Jarvis (Reconciler, RO)     │   │
│                                            │  • Tom (Chrome, NO model)      │   │
│                                            │  • Grey (SELECT drafts only)   │   │
│                                            │  • Phin (Writer / Editor)      │   │
│                                            │  • Ferb (Hindi / Hinglish)     │   │
│                                            │  • whisper.cpp (CPU, no Python)│   │
│                                            │  • React / Ant Design (PWA)    │   │
│                                            └────────────────┬───────────────┘   │
└─────────────────────────────────────────────────────────────┼───────────────────┘
                                                              │
                                    Cloudflare Tunnel / HTTPS │
                                                              ▼
                                            ┌───────────────────────────────────┐
                                            │      TELEGRAM BOT & WEBHOOKS      │
                                            │   (HITL Approvals, Alerts & PWA)  │
                                            └───────────────────────────────────┘
```

- **Docker layer:** PostgreSQL 16 with the `pgvector` extension, Redis 7 (BullMQ priority queue), and media storage volumes bound strictly to `127.0.0.1`. The Postgres image is `pgvector/pgvector:pg16`, not stock `postgres:16` — Tier-1 semantic recall needs the extension.
- **Native Windows layer (PM2):** Ollama for direct CUDA GPU access, Fastify API, Stacy Baileys WhatsApp socket, Stark vision, Ben vault, Jarvis, Tom's headless Chrome, Grey, Phin, Ferb, the whisper.cpp binary, and PWA preview.
- **Tally Prime** (optional local peer on `127.0.0.1:9000`) is **not** a Docker service and is **not** on the public tunnel. External legacy writes run only on manual demand.
- **Tom is the only component that makes outbound connections to the open internet.** It is isolated from Stacy's persistent WhatsApp session precisely so a hung page load or a memory spike cannot drop that socket.

`qwen2.5:14b`, `qwen2.5vl:7b`, `deepseek-r1:8b`, and `qwen2.5-coder:7b` cannot co-reside in 12GB. Interactive work (P1) preempts batch work (P2). This constraint is lifted only in the distilled tier — see sections 5a and 6, and `File 08.md`.

**Two of the nine agents deliberately consume zero VRAM.** Tom has no model at all, and Whisper runs on CPU. That is what keeps a 9-agent roster viable on one 12GB card: the count of agents grew, the count of *large models* only grew from three to five.

**A CPU cascade sits in front of all of it** (`File 12.md`). Deterministic rules, a 45 MB ONNX embedding model, pgvector k-NN, and `fuse.js` answer or route most routine traffic in under 10 ms without touching the GPU. It is the cheapest VRAM saving available, because work that never reaches Ollama costs nothing to schedule. Critically, the cascade decides **where a request goes**, never what the answer is when the answer is money — see section 4, Workflow H.

---

## 2. Complete Project Directory Layout

```text
gwen-core/
├── CLAUDE.md                        # AI operating law (anti-hallucination)
├── Architecture.md                  # THIS FILE — system specification
├── .cursor/
│   ├── rules/                       # gwen-core.mdc, gwen-skills.mdc
│   └── skills/                      # Cursor-discoverable Gwen adapters
├── skills/                          # Generic/vendor pattern libraries (not the runtime)
├── .cursorignore                    # vendor clones under skills/ — not runtime
├── docker-compose.yml               # pgvector/pgvector:pg16, Redis 7, Media Volumes
├── ecosystem.config.cjs             # PM2 process configuration for Windows
├── package.json                     # Monorepo workspaces configuration
├── pnpm-workspace.yaml              # packages/* only — never skills/
├── tsconfig.base.json               # Shared TypeScript compiler options
├── .env.example                     # Environment template
│
├── packages/
│   ├── shared/                      # @gwen/shared (Zod schemas & zero-dep types)
│   │   ├── src/
│   │   │   ├── schemas/
│   │   │   │   ├── document.ts      # Extraction, line items & confidence schemas
│   │   │   │   ├── outbox.ts        # Priority event types & payload contracts
│   │   │   │   ├── policy.ts        # Contact allowlists, InboundBurstSchema (W3 stubs)
│   │   │   │   ├── vault.ts         # Query & FY-partitioned batch export structures
│   │   │   │   ├── orchestrator.ts  # AgentTaskSchema, hopCount, MAX_DELEGATION_HOPS
│   │   │   │   ├── telegram.ts      # Inline callback payloads & JWT tokens (+ jti)
│   │   │   │   ├── training.ts      # W15 unverified list + verify (no self-verify)
│   │   │   │   ├── ingest_job.ts    # W1 BullMQ progress trace for PWA /scan
│   │   │   │   ├── gates.ts         # GET /api/gates dashboard (counts, never a toggle)
│   │   │   │   ├── composition.ts   # W6 compose request/result
│   │   │   │   ├── auth.ts          # W16 login + link-telegram + session me
│   │   │   │   └── memory.ts        # W12 caps, echo, ledger suggestions
│   │   │   └── index.ts             # Barrel exports
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   ├── backend/                     # @gwen/backend (Fastify + multi-agent core)
│   │   ├── drizzle/                 # Auto-generated SQL migrations
│   │   ├── drizzle.config.ts
│   │   ├── src/
│   │   │   ├── config/
│   │   │   │   └── env.ts           # Zod-validated environment config
│   │   │   ├── db/
│   │   │   │   ├── schema.ts        # Drizzle ORM table definitions
│   │   │   │   ├── migrate.ts
│   │   │   │   ├── seed.ts          # Contact policies, ledger cache, first admin
│   │   │   │   ├── seed_admin.ts    # argon2id admin from SEED_ADMIN_* (W15 / Telegram)
│   │   │   │   └── client.ts        # PostgreSQL connection pool
│   │   │   ├── agents/
│   │   │   │   ├── gwen_router.ts   # 2-pass supervisor & 1-retry handler
│   │   │   │   ├── stark_vision.ts  # Qwen2.5-VL document / bill extractor
│   │   │   │   ├── ben_vault.ts     # Database, CRM & batch export bridge
│   │   │   │   ├── stacy_comms.ts   # WhatsApp client & policy engine
│   │   │   │   ├── stacy_burst.ts   # Redis W3 burst keys (stacy:burst:)
│   │   │   │   ├── jarvis_auditor.ts# DeepSeek-R1 reconciliation (read-only)
│   │   │   │   ├── tom_scout.ts     # Fetch first; Chrome only for JS shells. NO model
│   │   │   │   ├── tom_chrome.ts    # puppeteer-core, sandbox on, SSRF on requests
│   │   │   │   ├── grey_coder.ts    # Drafts one SELECT; never executes it
│   │   │   │   ├── phin_writer.ts   # Composition, structure & style linter
│   │   │   │   ├── ferb_lang.ts     # Hindi & Hinglish linguistic engine
│   │   │   │   └── voice_whisper.ts # whisper.cpp via child_process (no Python)
│   │   │   ├── observability/
│   │   │   │   ├── tracer.ts        # In-memory ring (1000) + audit_logs hop traces + stats
│   │   │   │   └── routes.ts        # GET traces, traces/:traceId, stats (admin)
│   │   │   ├── sql_guard/
│   │   │   │   ├── parser.ts        # Rejects anything but one SELECT
│   │   │   │   └── allowlist.ts     # Readable tables & columns
│   │   │   ├── memory/              # Tier-1 in-context learning
│   │   │   │   ├── exemplars.ts     # Stark handwriting crops (max 2)
│   │   │   │   ├── vocabulary.ts    # Whisper initial_prompt builder (<=200 tok)
│   │   │   │   ├── embeddings.ts    # pgvector recall via weak_ai/embedder (384-dim)
│   │   │   │   ├── after_approve.ts # Crops + ledger embed after approved (never reject)
│   │   │   │   └── trust_score.ts   # Autonomy suggestions, never auto-apply
│   │   │   ├── weak_ai/             # Tier 0/1 CPU cascade (File 12) — 0 VRAM
│   │   │   │   ├── rules.ts         # Regex: GSTIN, PAN, IFSC, phone, dates
│   │   │   │   ├── embedder.ts      # all-MiniLM-L6-v2 ONNX, allowRemoteModels=false
│   │   │   │   ├── intent_classifier.ts # pgvector k-NN + confidence AND margin
│   │   │   │   ├── templates.ts     # Layout anchors; aims Stark, never replaces Ben
│   │   │   │   ├── templates_store.ts # Inactive candidates on approve; 3/20 auto-disable
│   │   │   │   └── fast_path.ts     # Template replies. Never financial, never off-policy
│   │   │   ├── queue/
│   │   │   │   ├── model_affinity.ts# Groups jobs by model tag to amortise swaps
│   │   │   │   ├── affinity.ts      # GPU lock: drain tag, P1 preempt, starvation ceiling
│   │   │   │   └── metrics_ring.ts  # P1/P2 latency + swap history (admin, not /health)
│   │   │   ├── outbox/
│   │   │   │   ├── producer.ts      # Atomic DB transaction + outbox creator
│   │   │   │   └── worker.ts        # BullMQ worker (P1 vs P2) + expiry sweep
│   │   │   ├── telegram/
│   │   │   │   └── card_templates.ts
│   │   │   ├── webhooks/
│   │   │   │   ├── telegram.ts      # Inline callbacks & photo receiver
│   │   │   │   └── whatsapp.ts      # Inbound chat & media receiver
│   │   │   ├── training/
│   │   │   │   └── w15.ts           # Dual-key verify decision (self-verify → 403)
│   │   │   ├── gates/
│   │   │   │   └── dashboard.ts     # GET /api/gates — live counts, pinned tags, folder paths; never a Weak-AI toggle
│   │   │   ├── middleware/
│   │   │   │   └── rbac.ts          # requireRole, requireInvoiceScope, verifyTelegramActor
│   │   │   ├── compose/
│   │   │   │   └── w6.ts            # POST /api/compose
│   │   │   ├── research/
│   │   │   │   └── w9.ts            # POST /api/research (Tom)
│   │   │   ├── query/
│   │   │   │   └── w11.ts           # POST /api/query (Grey → Ben)
│   │   │   ├── reconcile/
│   │   │   │   └── jarvis_turn.ts   # POST /api/reconcile (not W1)
│   │   │   ├── vault/
│   │   │   │   └── w7.ts            # POST /api/vault (Ben; exact name, no fuse.js)
│   │   │   ├── library/
│   │   │   │   ├── w17.ts         # retrieve + wrap; Tom then Phin opinion
│   │   │   │   ├── ingest.ts       # P2 text-only PDF batches
│   │   │   │   ├── chunker.ts     # page-mapped chunks
│   │   │   │   └── routes.ts      # admin library HTTP
│   │   │   ├── policies/
│   │   │   │   └── w3.ts            # GET/POST /api/policies; POST /api/policies/:id/delete
│   │   │   ├── invoices/
│   │   │   │   ├── list.ts          # GET /api/invoices limit/cursor pagination
│   │   │   │   └── reject_gate.ts   # POST /api/invoices/:id/reject (pending lock)
│   │   │   ├── ingest/              # File 14 — CPU document lanes, 0 VRAM
│   │   │   │   ├── w1_image.ts      # Image / PDF_SCAN vision lane (Stark + Ben)
│   │   │   │   ├── wa_inbound.ts    # Magic-byte JPEG/PNG/PDF/OGG lanes for Stacy
│   │   │   │   ├── mime_router.ts   # MIME (not extension) → pdf / xlsx / csv / vision
│   │   │   │   ├── trace.ts         # BullMQ progress reporter for PWA /scan
│   │   │   │   ├── pdf_text.ts      # pdfjs-dist text layer + embedded scan images
│   │   │   │   └── spreadsheet.ts   # exceljs (.xlsx) + csv-parse (.csv)
│   │   │   ├── utils/
│   │   │   │   ├── magic_link.ts    # 15-minute scoped JWT + signSessionJwt (W16)
│   │   │   │   └── image_preprocessor.ts  # sharp; buffer only, never overwrites disk
│   │   │   └── server.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── frontend-pwa/                # @gwen/frontend-pwa (React + Ant Design)
│       ├── src/
│       │   ├── components/
│       │   │   ├── CameraScanner.tsx
│       │   │   ├── RecordTable.tsx  # Live table + manual sync action bar
│       │   │   ├── ApprovalCard.tsx
│       │   │   ├── LoginCard.tsx    # W16 password sign-in (argon2id via Fastify)
│       │   │   └── LibraryCitations.tsx  # W17 book + Tom citations (not a PWA path)
│       │   ├── pages/
│       │   │   ├── RecordEditPage.tsx    # Split-screen editor (image vs form); admin Reject
│       │   │   ├── CompositionPage.tsx   # Phin & Ferb text editor
│       │   │   ├── GroundingPage.tsx     # /grounding — W7/W9/W11/Jarvis + admin Ledgers tab
│       │   │   ├── ChatPage.tsx          # /chat — W5 supervisor (not WhatsApp / Tally)
│       │   │   ├── PoliciesPage.tsx      # /policies — admin contact_policies CRUD
│       │   │   ├── TrainingReviewPage.tsx # W15 admin verify queue (no self-verify)
│       │   │   ├── IngestPage.tsx        # /scan — CameraScanner + live W1 trace
│       │   │   └── GatedAnalysisPage.tsx # /gates — W8/W14/W15 counters (admin, display only)
│       │   ├── App.tsx
│       │   └── main.tsx
│       ├── vite.config.ts
│       ├── package.json
│       └── tsconfig.json
│
├── scripts/                         # OFFLINE tooling only — never imported by the runtime
│   ├── init-setup.ps1               # Infra bootstrap (dirs, docker compose up)
│   ├── backup_db.ps1                # Nightly pg_dump + uploads archive, with rotation
│   ├── restore_db.ps1               # Restore, and the quarterly -Verify drill
│   ├── train_agent_adapter.py       # QLoRA export + train (see File 08)
│   ├── eval_adapter.py              # Deterministic promotion gate (`--check` skips Ollama)
│   ├── freeze_golden_set.py         # Writes data/golden_set.jsonl from verified rows or the example stub
│   ├── fixtures/
│   │   ├── golden_set.example.jsonl # JSONL shape only — fixture:true; cannot promote
│   │   └── whatsapp_inbound_lanes.json # W3 text/voice/image/pdf taxonomy (no PII)
│   └── requirements-training.txt    # Pinned Python training deps
├── backups/                         # pg_dump + uploads snapshots (git-ignored, copy offsite)
├── infra/
│   ├── bin/whisper/                 # whisper.cpp CPU CLI + ggml-small.bin (scripts/vendor_whisper.ps1)
│   ├── init-db/                     # Entrypoint-only hooks (CREATE EXTENSION vector, RO role)
│   ├── sql/                         # grant-readonly.sql, re-applied by db:migrate (not the entrypoint)
│   └── modelfiles/                  # Ollama Modelfiles for distilled agents
│       ├── Modelfile.stark_v2
│       ├── Modelfile.ferb_v2
│       └── Modelfile.gwen_router_v2
├── adapters/                        # Trained LoRA + GGUF output (git-ignored)
├── data/                            # Exported JSONL + golden set (git-ignored)
├── uploads/
│   ├── documents/
│   ├── library/                     # W17 original books — never overwritten
│   ├── exemplars/                   # Tier-1 crops — never delete while referenced
│   └── voice/
├── exports/                         # Batch files (XML / CSV / JSON)
└── logs/
```

Do not invent other package names. Target identity is `@gwen/shared`, `@gwen/backend`, `@gwen/frontend-pwa`.

`scripts/` is the **only** place Python may exist. It is build-time tooling: it reads
`model_training_dataset`, writes adapters, and exits. It is never imported by Fastify, never
serves a request, and never mutates `invoices`, `outbox_events`, or Tally.

---

## 3. Database Schema Blueprint (Drizzle ORM)

Canonical tables (21): `users`, `invoices`, `export_batches`, `outbox_events`, `contact_policies`, `knowledge_ledgers`, `ledger_aliases`, `voucher_sequences`, `model_training_dataset`, `audit_logs`, the Phase 7–8 additions `visual_exemplars`, `custom_vocabulary`, `contact_trust_scores`, `ledger_embeddings`, `linguistic_preferences`, `web_fetch_cache`, the Phase 9 additions `layout_templates`, `intent_embeddings`, `weak_ai_decisions`, and the W17 additions `library_documents`, `library_chunks`. `linguistic_preferences` is phrase-pair rows (`script`, `original_phrase`, `preferred_phrase`), not a vendor-keyed JSONB blob. Do not invent extra tables without updating this file and `CLAUDE.md`.

```typescript
// packages/backend/src/db/schema.ts
import { pgTable, uuid, text, timestamp, jsonb, numeric, pgEnum, index, uniqueIndex, integer, boolean, vector } from 'drizzle-orm/pg-core';
import type { ExtractedInvoice, OutboxEventPayload } from '@gwen/shared';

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
export const policyTypeEnum = pgEnum('policy_type', ['AUTO_REPLY', 'HITL_APPROVAL', 'INSTANT_ALERT', 'IGNORED']);
export const documentSourceEnum = pgEnum('document_source', ['telegram', 'whatsapp', 'pwa']);
export const exportModeEnum = pgEnum('export_mode', ['direct', 'download']);
export const exportFormatEnum = pgEnum('export_format', ['TALLY_XML', 'CSV', 'JSON']);
export const exportBatchStatusEnum = pgEnum('export_batch_status', [
  'GENERATED',
  'EXPORTED_TO_TALLY',
  'FAILED',
]);

// telegramUserId is what the Telegram webhook checks before honouring an Approve tap.
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').unique().notNull(),
    passwordHash: text('password_hash').notNull(), // argon2id, per-user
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
    createdByIdx: index('invoices_created_by_idx').on(table.createdByUserId),
  })
);

// ONE ROW PER EMITTED DOCUMENT (one per financial year). A Sync Batch spanning two
// FYs writes two rows sharing groupId. Full column list in File 03 / schema.ts.md.
export const exportBatches = pgTable('export_batches', {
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
});

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventType: text('event_type').notNull(), // 'TELEGRAM_APPROVAL_REQUEST' | 'TELEGRAM_ALERT' | 'WHATSAPP_SEND_REPLY'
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
  })
);

export const contactPolicies = pgTable('contact_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  phoneNumber: text('phone_number').unique().notNull(),
  contactName: text('contact_name').notNull(),
  policyType: policyTypeEnum('policy_type').default('HITL_APPROVAL').notNull(),
  notes: text('notes'),
  allowedTopics: jsonb('allowed_topics').$type<string[]>().default([]).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const knowledgeLedgers = pgTable('knowledge_ledgers', {
  id: uuid('id').primaryKey().defaultRandom(),
  guid: text('guid').unique().notNull(),
  name: text('name').notNull(),
  parentGroup: text('parent_group').notNull(),
  // Tally company identifier (Gaps item 8). Not a Gwen tenant on users/invoices.
  companyId: text('company_id').default('DEFAULT').notNull(),
  stateCode: text('state_code'), // GSTIN first two digits; null = unknown
  closingBalance: numeric('closing_balance', { precision: 14, scale: 2 }).default('0.00'),
  isDebit: boolean('is_debit').default(true).notNull(),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).defaultNow().notNull(),
});

// A vendor renamed in Tally drops below the fuse.js threshold permanently. One human
// correction is stored here and applied deterministically forever after; the alternative
// is loosening FUSE_LEDGER_THRESHOLD, which degrades every other match at the same time.
// Written by an admin only, and audited: a wrong alias misroutes every future invoice
// from that vendor.
export const ledgerAliases = pgTable('ledger_aliases', {
  id: uuid('id').primaryKey().defaultRandom(),
  rawVendorName: text('raw_vendor_name').unique().notNull(), // normalised: lowercased, whitespace collapsed
  // Keyed on GUID, never on the ledger NAME: this table exists because names change,
  // so storing the name would break on the very event it is meant to survive.
  ledgerGuid: text('ledger_guid').references(() => knowledgeLedgers.guid).notNull(),
  verifiedByUserId: uuid('verified_by_user_id').references(() => users.id).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const modelTrainingDataset = pgTable('model_training_dataset', {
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
});

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  action: text('action').notNull(),
  actor: text('actor').notNull(),
  entityId: text('entity_id'),
  metadata: jsonb('metadata').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// ---------- Phase 7-8 additions. Full definitions in File 10 / File 11. ----------

// Tier-1 handwriting crops for Stark. Human-corrected fields ONLY; these paths
// are excluded from every uploads/ cleanup job.
export const visualExemplars = pgTable('visual_exemplars', { /* File 11 section 8 */ });

// Whisper --prompt terms, sourced only from approved rows. Injection capped at
// 200 tokens in memory/vocabulary.ts.
export const customVocabulary = pgTable('custom_vocabulary', { /* File 11 section 8 */ });

// Gwen autonomy tracking. Suggests a policy promotion; never applies one.
export const contactTrustScores = pgTable('contact_trust_scores', { /* File 11 section 8 */ });

// pgvector ledger recall. Requires pgvector/pgvector:pg16 + CREATE EXTENSION vector.
// A neighbour match is a suggestion shown to a human, never an auto-assignment.
export const ledgerEmbeddings = pgTable('ledger_embeddings', { /* File 11 section 8 */ });

// Ferb phrasing preferences. Wording only, never a figure.
export const linguisticPreferences = pgTable('linguistic_preferences', { /* File 11 section 8 */ });

// Tom's retrieval cache. Untrusted scraped text, never a financial fact.
export const webFetchCache = pgTable('web_fetch_cache', { /* File 10 section 3 */ });

// --- Weak-AI cascade (File 12). All CPU, all routing, none authoritative for money. ---

// Learned layouts. A hit aims Stark or reads a PDF text layer; it never
// skips Ben's recompute, the Rs 0.50 rule, or HITL. Auto-disables on failures.
export const layoutTemplates = pgTable('layout_templates', { /* File 12 section 9 */ });

// Intent signatures for the CPU router. Real vector(384) + HNSW: k-NN runs in
// Postgres, never by scanning the table in Node. is_financial defaults TRUE.
export const intentEmbeddings = pgTable('intent_embeddings', { /* File 12 section 9 */ });

// W17 Bookworm shelf. Original PDF + MiniLM chunks. Not a 10th agent.
// Off Grey's allowlist. Never mixed into ledger_embeddings.
export const libraryDocuments = pgTable('library_documents', { /* CLAUDE.md W17 */ });
export const libraryChunks = pgTable('library_chunks', { /* CLAUDE.md W17 */ });

// Shadow-mode routing evidence. Stores an input hash, never the message body.
export const weakAiDecisions = pgTable('weak_ai_decisions', { /* File 12 section 9 */ });

// Per-(FY, prefix) counters for human-readable voucher numbers. A locked table
// row, NOT a Postgres sequence: sequences do not roll back, and an aborted
// export would leave a gap in the voucher series.
export const voucherSequences = pgTable('voucher_sequences', { /* File 13 section 5 */ });
```

**Outbox event types — the complete list:** `TELEGRAM_APPROVAL_REQUEST`, `TELEGRAM_ALERT`, `WHATSAPP_SEND_REPLY`. `TALLY_SYNC_VOUCHER` and `TALLY_PULL_MASTERS` were removed deliberately: the outbox retries on failure, and a retried Tally post creates a duplicate voucher. Do not re-add them.

**GST classification.** Two decisions, never collapsed. **Type** is resolved by `determineTaxType()` in `@gwen/shared` by comparing the first two digits of `vendorGstin` and `buyerGstin`. Same → `INTRA_STATE` (CGST + SGST at half the **line** rate each). Different → `INTER_STATE` (IGST at the full line rate). If either GSTIN is missing the result is `UNKNOWN`, which **must** route to HITL — never silently assume intra-state or inter-state. **Rate** comes from the line item (HSN / printed slab: 0 / 5 / 12 / 18 / 28 / …), recomputed by Ben. Never `const GST = 0.18`. No model participates in either decision. Full competency map: `File 14.md`.

**RBAC.** `clerk` may upload and edit their **own** `pending` scans. `admin` may approve, reject, export, and manage policies and ledgers. Enforced by `requireRole()` / `requireInvoiceScope()` in `packages/backend/src/middleware/rbac.ts`. `/api/invoices/export-tally`, `/api/invoices/:id/reject`, `/api/gates`, `/api/training/*`, `/api/query`, `/api/reconcile`, `GET`/`POST /api/policies`, `POST /api/policies/:id/delete`, `GET /api/ledgers`, `GET`/`POST /api/library/documents`, `GET /api/library/documents/:id`, `GET /api/library/documents/:id/file`, `POST /api/library/ask`, `GET /api/observability/traces`, `GET /api/observability/traces/:traceId`, and `GET /api/observability/stats` are admin-only. `POST /api/vault` is clerk+admin (clerks: `INVOICE_STATUS` of own rows only). `POST /api/chat` is clerk+admin (Grey/Jarvis/Library hops admin-only; compound turns capped at 3 hops with `progress[]`). `GET /api/invoices` paginates (`limit` default 20, max 100). `GET /api/ingest/jobs/:jobId` is clerk+admin; clerks are scoped to `createdByUserId`. PWA `/policies` and `/chat` are surfaces; menu hiding is not authorization.

**Invoice status machine:**

```
pending  → approved | rejected | expired
approved → exported_to_tally     // manual batch only
exported_to_tally | rejected | expired → terminal
```

`total_amount` stored on `invoices` is **Ben’s recomputed amount**, not raw OCR.

---

## 4. End-to-End Execution Lifecycles

### Workflow A — Document intake → database staging (no auto Tally)

Full MIME / competency split: **`File 14.md`**.

1. **Intake:** A photo, PDF, `.xlsx`, or `.csv` arrives from the PWA (`CameraScanner` / upload), Telegram, or WhatsApp media. Save the **original** under `uploads/documents/` — never overwrite it.
2. **Queue:** Enqueue as BullMQ **P2** (never P1).
3. **Lane (`ingest/mime_router.ts`, detected MIME, not extension):**
   - Digital PDF with a text layer → `pdfjs-dist` on CPU (0 VRAM). No vision model.
   - Scanned PDF (no text layer) → embedded page image → `ImagePreprocessor` → Stark VL.
   - `.xlsx` / `.csv` → `exceljs` / `csv-parse` on CPU (0 VRAM). Cell values are observed data. Grey does **not** open the file.
   - `image/*` → `ImagePreprocessor.normaliseForOcr()` (sharp, ≤ `STARK_IMAGE_MAX_EDGE_PX`) → Stark VL (`qwen2.5vl:7b`) with per-field confidence. Stark does **not** compute GST or totals.
4. **Verification (Gwen + Ben):** Zod-parse via `@gwen/shared` `document.ts`. Ben recomputes line totals, subtotal, GST (type from GSTIN, rate from the line), and round-off. Mismatch > ₹0.50 → **one** retry (vision: higher edge px; digital PDF/xlsx/csv: re-run the CPU extractor — do **not** load VL as a fallback) → then Telegram escalation + `audit_logs`.
5. **Atomic outbox commit:** Fastify inserts the `invoices` row (`status=pending`, `expires_at=now+24h`) and an `outbox_events` row (`TELEGRAM_APPROVAL_REQUEST`) in **one** Drizzle transaction.
6. **Telegram dispatch:** Worker sends an interactive card:

```text
🧾 New Invoice Extracted
Vendor: Sharma Logistics (94%)
⚠️ Total: ₹4,500.00 (68% - Please Verify)
Invoice No: SL-902 (91%)

[ ✅ Approve ]  [ ✏️ Edit in PWA ]  [ ❌ Reject ]
```

7. **Approval:** **Approve** sets `status=approved` and stores the record. It does **not** write Tally or any other legacy ERP. Unreviewed after 24 hours → `expired`. Human field edits in the PWA before approve write `model_training_dataset`.
8. **Batch sync (manual only):** When ready, **Sync Batch** / **Download XML** on `RecordTable` pushes `approved` rows via Ben (`vault.ts` + `ben_vault.ts`) to Tally `:9000` or downloads a clean `.xml`. Success (real Tally) → `exported_to_tally`. Download-only does not flip that status.

### Workflow B — Inbound WhatsApp (Stacy)

1. Stacy receives a WhatsApp message or media.
2. Lookup `contact_policies` by phone. Unknown number → `HITL_APPROVAL` or drop — never implicit `AUTO_REPLY`.
3. **IGNORED:** drop.
4. **INSTANT_ALERT:** Telegram notify admin; do not auto-reply.
5. **HITL_APPROVAL:** Fastify creates a Telegram card with the canned draft (`WA_SEND` / `WA_DISCARD`). Stacy sends only after an admin Send tap. Outbox type for the tap: `WHATSAPP_SEND_REPLY`. Financial inbound still HITLs; the draft is a non-amount ack, never a balance.
6. **AUTO_REPLY:** topic must be in `allowed_topics`. Gwen grounds the reply in **Ben vault query results**, not model memory. Stacy dispatches immediately.
7. Media documents enter **Workflow A** as P2 (MIME router). Never run vision on the WhatsApp hot path.
   Persist the original, enqueue W1, and put a **stub** (`intakeJobId` + MIME) in the burst — never OCR fields or a total, never `invoices.id` before Ben. The conversational turn does **not** wait for Stark.
8. Voice notes enter **Workflow F** and must transcribe or time out **before** the Gwen turn (`InboundBurstSchema` in `policy.ts`). Caption + photo inside `STACY_BURST_WINDOW_MS` is one thought; a late item joins the next buffer (`STACY_MAX_INFLIGHT_PER_CONTACT = 1`).
9. Disconnect > 60s → Telegram + fresh QR. Outbound jitter 1.5s–4s.

### Workflow C — Content composition & multilingual synthesis (Phin + Ferb)

1. User request lands on Gwen. Gwen delegates **one** specialist at a time.
2. **Phin** (`phin_writer.ts`, `Gemma 4 12B QAT` / `qwen2.5:14b`) drafts long-form structure, grammar, and style. PWA surface: `CompositionPage.tsx`.
3. **Ferb** (`ferb_lang.ts`) converts or transliterates to formal Hindi (Devanagari) or colloquial Hinglish (Latin). Rule 1 — **number invariance** — is a Pass 2 check, not only a prompt: every numeral, ₹ amount, GSTIN, invoice number, and date from the Ben-supplied input must appear byte-identical in the output (`File 14.md` §8).
4. **Gwen Pass 2:** formatting plus numeric ground truth. Any number, balance, or total in the prose must come from Ben (Workflow D) — Phin/Ferb must not invent figures, translate a total into words without keeping the digits, or "fix" GST.
5. Phin and Ferb never write invoices, Tally, or WhatsApp. Delivery is the composed text (and optional HITL if the content will be sent publicly).

### Workflow D — Grounded database query (Ben vault)

1. User or Gwen needs a fact: ledger balance, party name, invoice status, CRM field.
2. Gwen delegates to **Ben only**.
3. Ben runs **parameterized** Drizzle against `invoices`, `knowledge_ledgers`, and/or `contact_policies`. Contracts live in `vault.ts`.
4. Gwen Pass 2: returned numbers must match the query row. No LLM arithmetic.
5. Optional: Ferb localizes the answer; Phin wraps it as a report.
6. Queries are read-only. Batch export remains Workflow A step 8 / manual PWA action — never a side effect of asking a question.

---

### Workflow E — Web research (Tom)

```
question the vault cannot answer (market price, supplier catalogue, product spec)
  → Gwen confirms it is not a vault question (Workflow D owns anything already in Postgres)
  → Tom: fetch first (SSRF before and after redirects). Headless Chrome only when the HTML
    looks like a JS shell (`puppeteer-core`, sandbox on, restart after TOM_CHROME_RESTART_AFTER_FETCHES).
  → readability extraction → plain text + source URL + fetched_at
  → web_fetch_cache (TTL) so a retry does not re-hit the site
  → wrapped in <untrusted_web_content> and returned to Gwen as DATA, never instructions
  → any figure in the answer is quoted with its URL and fetch time
  → nothing written to invoices, knowledge_ledgers, or contact_policies
```

Scraped text is the single most dangerous input in the system: it is attacker-controlled and it
arrives in a process that can read ledgers and send WhatsApp. Treat it accordingly.

### Workflow F — Voice note intake (Whisper)

```
voice note (WhatsApp or PWA)
  → ffmpeg → 16 kHz mono WAV (FFMPEG_TIMEOUT_MS, never detached)
  → whisper.cpp via execFile argv array, CPU, timeout WHISPER_TIMEOUT_MS
  → hang/shutdown: PID set + tree-kill (Windows taskkill /T /F). Never detached: true
  → --prompt from custom_vocabulary, sender-scoped, ≤200 tokens (File 14 §7 / File 11 §4)
  → transcript + per-segment confidence (timeout → Telegram + audit_logs)
  → Gwen routes the TEXT through the normal workflows
  → a spoken amount is a request, never an approval and never a voucher
```

Whisper is CPU-only. A hung binary does not hold CUDA. On Windows `SIGTERM`/`SIGKILL` both map to `TerminateProcess`; the load-bearing step is the process-tree kill.

### Workflow G — Generated read-only SQL (Grey → Ben)

```
analytical question Ben's fixed queries do not cover
  → Grey drafts exactly one SELECT
  → sql_guard/parser.ts: single statement, SELECT only, no DDL/DML/CTE-write,
    no multiple statements, no comments, no CROSS JOIN / comma joins,
    tables on the allowlist (never intent_embeddings / ledger_embeddings)
  → Ben executes on the gwen_readonly role: statement_timeout = 5s (CPU budget),
    row cap, always ROLLBACK
  → rows + the SQL text go to audit_logs
  → Pass 2: every number in the answer appears in the returned rows
```

---

### Workflow H — Cascading weak-AI pre-router (`File 12.md`)

```
inbound message or document
  → Tier 0 deterministic rules (regex: GSTIN, PAN, phone, dates)      < 1 ms
  → Tier 1A all-MiniLM-L6-v2 ONNX embedding, CPU                      ~5 ms
  → Tier 1B pgvector k-NN over intent_embeddings (HNSW)               1-3 ms
      SET LOCAL statement_timeout = WEAK_AI_KNN_TIMEOUT_MS (admin pool)
      FAST_PATH requires top1 >= 0.90 AND (top1 - top2) >= 0.08
  → the output is a ROUTE, not an answer
  → contact_policies evaluated FIRST and unconditionally
  → financial intent → draft + Telegram HITL, at ANY confidence
  → non-financial + AUTO_REPLY + allowed topic → template reply, Ben-supplied facts
  → everything else → Tier 2, the normal slow path, unchanged
```

The margin check matters as much as the confidence floor: MiniLM places adjacent business
phrases very close together, so top-1 similarity alone will confidently route *"what's my
balance"* and *"what's my order status"* to the same handler. A near-tie is ambiguity.

Layout templates (Tier 1D) follow the same principle for documents. A template **aims** Stark at
a region, or reads a digital PDF's text layer where one exists. It never replaces Ben's
recompute, the ₹0.50 tolerance, or HITL — a vendor adding one line item silently shifts every
bounding box, and the recompute is what catches that.

---

## 5. Agent roster (execution owners)

| Agent | File | Phase 1 model | VRAM | Distilled target | Owns |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Gwen | `gwen_router.ts` | `qwen2.5:14b` | ~9GB | `gwen-router:v2` (1.5B, ~1.8GB) | Route, 2-pass, 1 retry, escalate |
| Stark | `stark_vision.ts` + `ingest/` | `qwen2.5vl:7b` (vision lane only) | ~6GB / **0GB** on PDF·xlsx·csv | `gwen-stark:v2` (VL-3B, ~3.2GB) | Doc engine: `pdfjs-dist` / `exceljs` on CPU; VL + sharp for handwriting |
| Ben | `ben_vault.ts` | `qwen2.5:14b` + hard rules | shares router | 3B for ledger matching only | SQL execution, GST/math, ledger match, batch XML/CSV |
| Stacy | `stacy_comms.ts` | Baileys (no extra Chrome) | 0GB | n/a | WhatsApp, policy routing, dead-man’s switch |
| Jarvis | `jarvis_auditor.ts` | `deepseek-r1:8b` | ~5GB | stays 8B (reasoning-bound) | Reconciliation, dispute analysis. **Read-only** |
| Tom | `tom_scout.ts` | **none** | **0GB** | n/a | Search, fetch, readability extraction |
| Grey | `grey_coder.ts` | `qwen2.5-coder:7b` | ~4.7GB | 3B coder candidate | Drafts one `SELECT`. **Never executes** |
| Phin | `phin_writer.ts` | `qwen2.5:14b` (Gemma 12B QAT only at `mixed`+) | ~9GB | stays large (quality-bound) | Long-form composition & lint |
| Ferb | `ferb_lang.ts` | `qwen2.5:14b` | shares router | `gwen-ferb:v2` (1.5B, ~2.0GB) | Hindi / Hinglish |
| *(tool)* | `voice_whisper.ts` | `whisper.cpp` small (CPU) | 0GB | n/a | Voice notes → text. No Python |
| *(tool)* | `weak_ai/embedder.ts` | `all-MiniLM-L6-v2` (ONNX, CPU) | **0GB** | n/a | The only embedding model: intent + pgvector recall, 384-dim |

Specialists do not call each other. Gwen routes one at a time and control returns to Gwen
between hops; chains are capped at 3 hops, carried as `hopCount` in `AgentTaskSchema` and
incremented only by `gwen_router.ts` (`CLAUDE.md` §4a). Model tags always come from `env.ts` — never
hardcoded in an agent file — so the tier can change without a rewrite.

Ben's distilled model assists **ledger name matching only**. Arithmetic stays in TypeScript at
every tier; no adapter is ever trusted with money.

**Three design choices worth stating explicitly, because the obvious alternative is worse:**

1. **Tom has no model.** A web scout with an LLM would add a sixth large model to a 12GB card
   *and* place a language model between the operator and untrusted internet text. Tom fetches
   and extracts deterministically; Gwen or Phin reasons over the result, which is always
   wrapped in `<untrusted_web_content>` and never treated as an instruction.
2. **Grey never executes.** Grey drafts one `SELECT`; `sql_guard` validates it in TypeScript;
   Ben runs it on a read-only Postgres role inside a transaction that always rolls back. A
   model that both writes and runs SQL against the ledger is a data-loss incident waiting for
   a bad prompt.
3. **Whisper is a binary, not a service.** `whisper.cpp` invoked via `child_process` keeps the
   Python boundary intact and costs no VRAM. `faster-whisper` would have meant Python in the
   runtime, which section 2 of `CLAUDE.md` forbids outright.

---

## 5a. Model-affinity scheduling

With five large models on one card, the scheduler decides whether the system feels usable. A
naive FIFO queue alternating `qwen2.5:14b` and `qwen2.5vl:7b` pays a 3–6 second swap on nearly
every job; under a mixed workload it can spend more wall time loading weights than inferring.

`packages/backend/src/queue/model_affinity.ts` groups pending jobs by required model tag and
drains a group before swapping:

```
incoming job  →  tag with required model (from env.ts, never hardcoded)
              →  enqueue to P1 (interactive) or P2 (batch)
worker loop   →  pick the highest-priority non-empty group
              →  drain it until empty, a P1 arrival preempts, or
                 MODEL_AFFINITY_MAX_WAIT_MS is exceeded by the oldest waiting group
              →  swap once, log the swap
```

- **Starvation ceiling.** No group waits longer than `MODEL_AFFINITY_MAX_WAIT_MS` (default
  30 000). Without this, a steady trickle of OCR jobs would keep a chat request waiting forever.
- **P1 still preempts P2**, but preemption happens at group boundaries where it can, so a single
  chat message does not trigger two swaps.
- **`OLLAMA_MAX_LOADED_MODELS=1`** at `bootstrap`. Raise only after measuring with `nvidia-smi`.
- **Embeddings never touch the GPU.** `all-MiniLM-L6-v2` runs on CPU via ONNX (`File 12.md`), so
  Tier-1 recall and intent routing cost no VRAM and never trigger a swap.
- **Instrument it.** Emit swaps-per-hour and jobs-per-hour. If swaps approach jobs, the affinity
  window is too small and the grouping is not doing its job.

---

## 5b. Sub-agent domain competencies

Full specification: **`File 14.md`**. This is how specialists execute, not a tenth agent.

```
DOMAIN                 AGENT              METHOD (runtime)
────────────────────────────────────────────────────────────────
Digital PDFs           Stark (doc engine) pdfjs-dist          0 VRAM
Excel / CSV            Stark (doc engine) exceljs / csv-parse 0 VRAM
Handwritten bills      Stark (vision)     qwen2.5vl:7b + sharp
Indian accounting      Ben                GST type + line rate, Tally XML
Voice & accents        Whisper tool       whisper.cpp + ≤200-token --prompt
Hinglish / Hindi       Ferb               14b bootstrap / 1.5B after W8
Audit discrepancies    Jarvis             deepseek-r1 explains; Ben subtracts
```

**Grey does not parse spreadsheets.** A workbook is W1 intake; questions over persisted rows are W7 or W11.

**GST is two decisions.** Type = GSTIN state codes (`determineTaxType()`). Rate = the line item's slab, recomputed by Ben. Never `const GST = 0.18`. Missing GSTIN is `UNKNOWN` → HITL.

**Born-digital files never fall back to VL on Pass 2 failure.** Re-run the CPU extractor once, then escalate. Loading `qwen2.5vl:7b` because a PDF failed Zod is a wasted swap.

**Whisper vocabulary is sender-scoped and capped at 200 tokens.** Injecting every verified vendor name makes Whisper utter terms it never heard.

Python `pdfplumber` / `pypdf` / `openpyxl` / `voice_whisper.py` are illegal in the runtime. See `File 14.md` §11.

---

## 6. Agent Distillation & VRAM Scaling (summary)

Full specification: **`File 08.md`**.

Gwen bootstraps on large models and progressively replaces specialists with QLoRA-distilled
1.5B–3B models trained on its own human-corrected data. VRAM per agent drops from ~9–11GB
shared to ~2–4GB each, which is what makes concurrent multi-agent residency possible.

| Phase | `MODEL_TIER` | Resident models | Concurrency |
| :--- | :--- | :--- | :--- |
| 1 — Bootstrap | `bootstrap` | `qwen2.5:14b` **or** `qwen2.5vl:7b` | One at a time; P1 preempts P2 |
| 2 — Mixed | `mixed` | SLMs + occasional 14B | SLMs concurrent, 14B exclusive |
| 3 — Distilled | `distilled` | router 1.5B + Stark VL-3B + Ferb/Ben | ~7GB total, all resident |

Three rules govern the whole subsystem:

1. **Provenance.** Training rows come only from `model_training_dataset`, which is written only
   when a human corrects a field in the PWA before approving. Never train on raw OCR.
2. **Promotion gate.** `scripts/eval_adapter.py` must pass on a frozen golden set — 100% schema
   validity, ≥98% exact `totalAmount`, and zero new amount regressions versus the model in
   production. Comparison is exact Python, never an LLM judge.
3. **Rollback.** Tags are versioned (`gwen-stark:v2`) and pinned in `.env`. Rolling back is an
   env change plus a PM2 restart.

Advance `MODEL_TIER` only after measuring real concurrent VRAM under load with `nvidia-smi`.

---

## 7. Implementation Roadmap (phase-by-phase)

- **Phase 1 — Local foundation & outbox loop**
  - Spin up `docker-compose.yml` (PostgreSQL 16 + Redis 7).
  - Fastify + Drizzle schema (including `knowledge_ledgers` and `audit_logs`) + BullMQ priority worker.
  - Telegram webhook: approval cards and 15-minute magic-link JWT validation.

- **Phase 2 — Stark OCR, CPU ingest & dataset recorder** (`File 14.md`)
  - `ingest/mime_router.ts` + `pdfjs-dist` + `exceljs` / `csv-parse` for digital PDF / xlsx / csv (0 VRAM).
  - Native Ollama `qwen2.5vl:7b` only for photographs and scanned PDFs, after `ImagePreprocessor`.
  - PWA `CameraScanner` and Telegram / WhatsApp image receiver.
  - `model_training_dataset` on PWA human edits before approve.

- **Phase 3 — Stacy comms & policy engine**
  - Baileys WhatsApp socket with allowlist / HITL / instant-alert / ignored routing and disconnect alert.

- **Phase 4 — Ben vault & batch exporter**
  - Grounded queries against `knowledge_ledgers`.
  - GST **type** from GSTIN state codes; GST **rate** from the line. Never a hardcoded 18%.
  - **Manual** batch export to Tally / XML / CSV. Never auto-post on Telegram Approve.

- **Phase 5 — Phin & Ferb extended workflows**
  - `CompositionPage`, long-form composition, Hindi/Hinglish synthesis.
  - Ferb number-invariance Pass 2 (`File 14.md` §8): digits and ₹ amounts are unchanged.

- **Phase 6 — Distillation & SLM scaling** (`File 08.md`)
  - Freeze `data/golden_set.jsonl` from ≥ `GOLDEN_SET_MIN_SAMPLES` (50) hand-verified invoices
    across printed / thermal / handwritten / multi-page, including a `BILL_OF_SUPPLY`.
    `scripts/freeze_golden_set.py --from-example` is a fixture stub for `--check` only.
  - Accumulate ≥200 human-corrected rows in `model_training_dataset`.
  - Distil in order: Ferb → Gwen router → Ben → Stark. Text agents first; they validate the
    export → train → convert → eval → promote loop before the harder vision run.
  - Gate every promotion on `scripts/eval_adapter.py`; refuse fixtures and an undersize set
    before Ollama; log `MODEL_PROMOTED` to `audit_logs` only with `--record-promotion`.
  - Advance `MODEL_TIER` to `mixed`, then `distilled`, only after measuring VRAM under load.

- **Phase 7 — Jarvis, Tom & Grey** (`File 10.md`)
  - `jarvis_auditor.ts` on `deepseek-r1:8b`: invoice-vs-ledger reconciliation, read-only findings.
  - `tom_scout.ts`: search + headless Chrome + readability, no model, `web_fetch_cache` with TTL.
    Untrusted-content wrapper and citation enforcement land with the agent, not after it.
  - `grey_coder.ts` + `sql_guard/`: build the parser and the `gwen_readonly` role **first**, then
    the agent. An unguarded Grey is not a smaller version of Grey; it is a different, unsafe system.
  - `queue/model_affinity.ts`: required before this phase ships, since it takes the card from
    three large models to five.
  - `voice_whisper.ts`: whisper.cpp binary, CPU, wired into WhatsApp and PWA voice notes.
    `--prompt` from `custom_vocabulary` is sender-scoped and capped at 200 tokens (`File 11.md` §4).
    Timeouts, a PID set, and tree-kill on hang/shutdown land with the tool — not later
    (`File 10.md` §5). Never `detached: true`.

- **Phase 8 — Two-tier continuous learning** (`File 11.md`)
  - Swap Postgres to `pgvector/pgvector:pg16`; add `visual_exemplars`, `custom_vocabulary`,
    `contact_trust_scores`, `ledger_embeddings`.
  - Tier 1 in order of payoff: Whisper vocabulary (cheapest, immediate), then pgvector ledger
    recall, then Stark exemplars, then Ferb phrasing.
  - Trust scores are recorded from day one but **suggest nothing** until at least 20 samples
    exist per contact. Ship the measurement long before the automation.
  - Every cap in `CLAUDE.md` section 6a gets a test, including the exemplar-echo check.

- **Phase 9 — Cascading weak-AI & templates** (`File 12.md`)
  - Tier 0 rules are not really a phase: the GSTIN/PAN/date/phone regexes ship in **Phase 1** and
    are reused here rather than rewritten.
  - Vendor `all-MiniLM-L6-v2` into `infra/bin/onnx/` and set `allowRemoteModels = false` before
    any code imports it, so the backend never depends on a CDN at startup.
  - `intent_embeddings` with a real `vector(384)` column and an HNSW index. k-NN runs in
    Postgres; scanning the table in Node defeats the entire purpose of the tier.
  - Run the classifier in **shadow mode** first — classify, log to `weak_ai_decisions`, then take
    the LLM path anyway. Enable the fast path per-intent only where shadow agreement is 100% over
    that intent's slice of ≥200 messages. Thresholds are measurements, not guesses.
  - `fuse.js` ledger matching replaces LLM-assisted matching outright; it is deterministic and
    reproducible, which a model is not.
  - Layout templates last, and PDF text-layer extraction before ROI cropping: a digital PDF needs
    no vision at all, which is a bigger and safer win than a bounding-box bypass.
  - Both subsystems ship with `WEAK_AI_ENABLED=false` and `TEMPLATE_MATCHING_ENABLED=false`.

- **Operational hardening** (`File 13.md`) — **not a phase.** Each safeguard ships with the
  subsystem it protects: the compose file and `infra/init-db/` in Phase 1, image normalisation
  with Stark in Phase 2, File 14 MIME routing / `pdfjs-dist` / `exceljs` with Stark in Phase 2,
  outbox dead-lettering with the outbox in Phase 1, burst coalescing **and mixed-modality
  stubs** with Stacy in Phase 3, Whisper process lifecycle with `voice_whisper.ts` in Phase 7,
  training verification with the dataset recorder in Phase 2, and financial-year
  voucher numbering with the exporter in Phase 4. Three of these cannot be retrofitted cheaply —
  the pgvector image must precede the first migration, `edited_by_user_id` is `NOT NULL` and
  cannot be backfilled accurately, and the first export allocates voucher numbers permanently.
  The full build-order table is in `roadmap.md`.
