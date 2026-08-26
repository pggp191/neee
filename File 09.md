# Architecture Plan — File 09 of 13: Cursor Build Prompt Sequence

Feed these to Cursor **in order**. Each assumes the previous one completed and compiled.
Every prompt inherits `CLAUDE.md`, `Architecture.md`, and `.cursorrules` — do not restate the
rules inside a prompt; if Cursor proposes something that breaks them, reject the output rather
than loosening the rule.

> Verify after each step: `pnpm -r run typecheck` must pass before moving on. A prompt that
> leaves the workspace red is not done.

---

## Prompt 1 — Monorepo & infrastructure scaffolding

```text
Scaffold the complete monorepo workspace for project "Gwen" based on CLAUDE.md and Architecture.md.
1. Create root `package.json` (workspace name: gwen-core), `pnpm-workspace.yaml`
   (`packages/*` only — never `skills/`), `tsconfig.base.json` (exclude `skills`, `adapters`,
   `data`, `uploads`), `.cursorignore` (vendor clones under `skills/`; keep `.cursor/skills/`),
   `.gitignore`, and `.env.example`.
2. Create `docker-compose.yml` with PostgreSQL 16 (container gwen-postgres, db gwen_erp,
   user gwen_admin) and Redis 7 (container gwen-redis), both bound strictly to 127.0.0.1
   with healthchecks and named volumes.
3. Create `ecosystem.config.cjs` for PM2 managing gwen-backend, gwen-outbox-worker,
   gwen-stacy-whatsapp, and gwen-pwa on Windows. Node apps that can spawn ffmpeg/whisper
   need `kill_timeout: 8000`.
4. Create the three workspace folders: packages/shared, packages/backend, packages/frontend-pwa.
5. `.gitignore` must exclude: adapters/, data/, uploads/, exports/, logs/, .venv/, .env.
   Do not gitignore `skills/` — only stop TypeScript/ESLint/indexer from parsing vendor clones.
Match File 01.md and File 02.md exactly. Do not bind any service to 0.0.0.0.
```

## Prompt 2 — Shared Zod contracts & Drizzle schema

```text
Implement packages/shared and the database layer in packages/backend:
1. In `packages/shared/src/schemas/`:
   - `document.ts`: ExtractedInvoiceSchema with per-field {value, confidence} pairs, line items,
     seller/buyer GSTIN fields, and an overall confidence score. Also DocumentTypeSchema
     (TAX_INVOICE / BILL_OF_SUPPLY / RECEIPT / OTHER / UNKNOWN) and isZeroTaxAcceptable(): a
     Bill of Supply reconciles perfectly at zero tax, so arithmetic alone cannot flag it.
     `taxRate` is nullable, not optional — null means "not found" (HITL), 0 means "read as zero".
     RECEIPT and OTHER have no automatic tax treatment — both HITL. No default on documentType.
   - `outbox.ts`: OutboxEventPayloadSchema for TELEGRAM_APPROVAL_REQUEST, TELEGRAM_ALERT,
     and WHATSAPP_SEND_REPLY.
   - `policy.ts`: ContactPolicySchema for AUTO_REPLY, HITL_APPROVAL, INSTANT_ALERT, IGNORED,
     plus InboundBurstSchema (text / document stub / voice transcript — W1 totals forbidden).
   - `vault.ts`: grounded query + batch export contracts. ExportBatchResultSchema.partitions
     is one entry PER FINANCIAL YEAR — never one merged XML, since Tally imports into
     whichever company/year is active.
   - `orchestrator.ts`: AgentNameSchema (all 9), SpecialistAgentSchema (excludes 'gwen' — the
     router must not be a delegation target), AgentTaskSchema, AgentTaskResultSchema,
     MAX_DELEGATION_HOPS = 3 and nextDelegation(). `hopCount` rides inside the task so the
     budget cannot be lost in transit; only gwen_router.ts increments it;
     AgentTaskResultSchema.suggestedNext is z.never().
   - `telegram.ts`: TelegramCallbackDataSchema and MagicLinkJwtPayloadSchema (including a
     mandatory `jti`).
   - `index.ts`: barrel exports.
2. In `packages/backend/src/db/`:
   - `schema.ts`: all 19 Drizzle tables exactly as in Architecture.md §3 / File 03.md /
     packages/backend/src/db/schema.ts.md: users, invoices, export_batches, outbox_events,
     contact_policies, knowledge_ledgers, ledger_aliases (ledger_guid FK, not a ledger name),
     voucher_sequences, model_training_dataset, audit_logs, visual_exemplars,
     custom_vocabulary, contact_trust_scores, ledger_embeddings, linguistic_preferences,
     web_fetch_cache, layout_templates, intent_embeddings, weak_ai_decisions.
   - `client.ts` (pool), `migrate.ts`, `seed.ts` (default contact policies + sample ledgers).
3. Generate the initial migration with drizzle-kit.
Every shared type must be inferred from a Zod schema. No standalone interfaces.
```

## Prompt 3 — Fastify server, Gwen orchestrator & priority outbox worker

```text
Build the backend core in packages/backend:
1. `src/config/env.ts`: strict Zod environment loader including MODEL_TIER and all model tags.
2. `src/outbox/producer.ts`: helper that inserts an entity row and its outbox event inside a
   single Drizzle transaction. Every caller must use this — no bare inserts.
3. `src/agents/gwen_router.ts`: 2-pass supervisor. Pass 1 selects exactly one specialist;
   Pass 2 validates against the Zod contract and ground truth, retries ONCE with concrete
   error feedback, then escalates to Telegram and writes an audit_logs row.
4. `src/outbox/worker.ts`: BullMQ worker with Priority 1 (comms) and Priority 2 (OCR),
   exponential backoff, and a sweep that flips pending invoices past expires_at to expired.
5. `src/server.ts`: Fastify with CORS, JWT, multipart, static media, the Telegram webhook,
   and POST /api/invoices/export-tally.
The export route must operate only on status='approved' rows and must never be reachable
from a webhook or an outbox event.
```

## Prompt 4 — Specialized agents & Telegram HITL engine

```text
Implement the specialized sub-agents and Telegram webhook handlers:
1. `src/agents/stark_vision.ts`: call Ollama with the vision model from env config; return
   structured fields with per-field confidence. No arithmetic anywhere in this file.
2. `src/agents/ben_vault.ts`: deterministic TypeScript for line totals, subtotal, CGST/SGST vs
   IGST (decided by comparing GSTIN state codes), 50-paisa round-off; parameterized Drizzle
   ledger fuzzy matching; and the Tally XML batch generator with a deterministic UUID in
   VOUCHERKEY/REFERENCE plus a pre-flight existence check before any retry.
3. `src/agents/stacy_comms.ts`: contact_policies evaluator, 60-second dead-man's switch that
   alerts Telegram with a fresh QR, and 1.5s-4s outbound jitter.
4. `src/agents/phin_writer.ts` and `src/agents/ferb_lang.ts`: composition and Hindi/Hinglish.
   Neither may emit a figure that did not come from a Ben query.
5. `src/telegram/card_templates.ts`: approval cards with [Approve] [Reject] [Edit in PWA].
6. `src/webhooks/telegram.ts`: callback queries, 15-minute magic links, photo intake.
On APPROVE, set status='approved' and stop. Do not enqueue any Tally event.
```

## Prompt 5 — React + Ant Design PWA

```text
Build the installable PWA in packages/frontend-pwa:
1. Configure Vite with vite-plugin-pwa for standalone Android installation.
2. `src/components/CameraScanner.tsx`: mobile camera capture with direct upload to Fastify.
3. `src/components/RecordTable.tsx`: live table with status tags, confidence progress bars,
   and the manual batch control bar showing the approved count and total (summed in
   TypeScript) with "Sync Batch" and "Download XML" actions.
4. `src/components/ApprovalCard.tsx`: detailed review card.
5. `src/pages/RecordEditPage.tsx`: deep-link target from Telegram, split-screen with the
   document photo on the left and an editable form on the right that reports field diffs.
6. `src/pages/CompositionPage.tsx`: Phin/Ferb editor surface.
7. `src/App.tsx`: navigation header and tab switcher.
Format all currency as ₹1,23,456.78. Batch actions are admin-only.
```

## Prompt 6 — Continuous training & SLM distillation subsystem

```text
Implement the agent distillation subsystem described in File 08.md:
1. In `packages/backend/src/server.ts`: verify POST /api/invoices/:id/approve computes the
   field diff and writes model_training_dataset BEFORE flipping status to 'approved'.
   Only human-changed fields are recorded.
2. Confirm `scripts/train_agent_adapter.py` (export + QLoRA train) and `scripts/eval_adapter.py`
   (promotion gate) run against the current schema, and that no uploads cleanup job deletes
   images still referenced by model_training_dataset.image_path.
3. Confirm `infra/modelfiles/` templates build: Modelfile.stark_v2 (VL base), Modelfile.ferb_v2,
   Modelfile.gwen_router_v2.
4. Add MODEL_TIER and the distilled model tags to env.ts and .env.example.
This subsystem is offline tooling. Do not import any Python from the Fastify runtime and do
not add a Python service to docker-compose or PM2.
```

## Prompt 7 — CPU document ingest (PDF / Excel) & competency lanes

```text
Implement File 14.md ingest lanes in packages/backend. Do not add Python.
1. Add npm packages already recorded in CLAUDE.md section 6b: pdfjs-dist, exceljs, csv-parse.
2. src/ingest/mime_router.ts: route on detected MIME, not file extension.
   - application/pdf with a text layer -> pdf_text.ts (no VL).
   - application/pdf with no text layer -> extract the embedded page image, then ImagePreprocessor, then Stark VL.
   - .xlsx -> spreadsheet.ts via exceljs. .csv -> csv-parse. Grey must not import these files.
   - image/* -> existing ImagePreprocessor + Stark VL path.
3. src/ingest/pdf_text.ts: pdfjs-dist. Pull embedded images for scans. Do not add canvas / @napi-rs/canvas.
4. src/ingest/spreadsheet.ts: read cell VALUES. Cached formula results are observed data. Ben still recomputes. Never evaluate Excel formulas in Node.
5. Pass 2 retry: vision lane retries at STARK_IMAGE_RETRY_EDGE_PX; PDF/xlsx/csv re-run the CPU extractor once and then HITL — never load qwen2.5vl because a digital file failed Zod.
6. Record ingestLane on extracted_data. Wire Ferb number-invariance Pass 2 (File 14 section 8).
7. GST: determineTaxType() for type; line taxRate for the slab. No const GST = 0.18.
Match File 14.md. CLAUDE.md W1 is the workflow.
```
