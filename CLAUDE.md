# Gwen — Master AI Operating Manual

> **This file is law.** Read it before planning, coding, refactoring, or answering architecture questions. If this file and any other doc disagree, **this file wins**. If this file is silent, **search the repo** (`packages/shared`, `File 01.md`–`File 14.md`). If the repo is still silent, **stop and ask** — do not invent a workflow, schema, agent, model, API, or stack.
>
> **Last updated:** 2026-09-10 (W17 library Bookworm: `library_documents` + `library_chunks` MiniLM/pgvector, not a 10th agent; Grounding Library tab + Chat citations; Tom then Phin opinion; `LIBRARY_MAX_PAGES=800` text-only; Grey forbidden; `scripts/vendor_whisper.ps1` CPU whisper.cpp + ggml-small.bin + Gyan ffmpeg.exe; workstation NSSM start order + Cloudflare webhook/PWA-only ingress; admin `GET /api/observability/metrics` P1/P2 latency + swap history; W1 layout templates Tier 1D: ROI/PDF aim only, `TEMPLATE_MATCHING_ENABLED` still false, 3 misses in 20 auto-disable, PDF miss never VL; W9 Tom headless Chrome + readability, SSRF on Chrome requests, `puppeteer-core` not Playwright; W8 golden freeze: `GoldenSampleSchema`, `scripts/freeze_golden_set.py`, `eval_adapter.py --check`, fixture rows cannot `--record-promotion`, `GOLDEN_SET_MIN_SAMPLES=50`; real model-tag GPU affinity + `MODEL_AFFINITY_MAX_WAIT_MS` + bootstrap GPU concurrency 1; W12 Stark exemplars + echo check + approve-only `ledger_embeddings` + PWA suggested ledger not applied; W14 MiniLM embedder + pgvector k-NN with `WEAK_AI_ENABLED` still false; W3 Telegram `WA_SEND` / `WA_DISCARD` HITL card; File 13 §6 boot pre-flight; W3 admin `GET`/`POST /api/policies` + `POST /api/policies/:id/delete` + PWA `/policies`; W5 PWA `/chat`; Grounding Ledgers tab on `GET /api/ledgers`; W7 `POST /api/vault` + PWA `/grounding` + PWA Reject; Stacy Redis `stacy:burst:`; W5 `POST /api/chat` hop-capped supervisor; `GET /api/invoices` limit/cursor pagination; `knowledge_ledgers.company_id` + `state_code` Tally scope; W9 `POST /api/research`, W11 `POST /api/query`, File 10 `POST /api/reconcile`; GET `/api/auth/me` + PWA Telegram from.id header; PWA `/scan` ingest trace + `/gates` dashboard, W15 editor join, GET `/api/gates` and GET `/api/ingest/jobs/:jobId`; W16 password login + Telegram link, W15 training-verify routes/UI, argon2id seed admin, 9-agent roster, File 14 domain competencies, MIME-routed intake, Cursor skill adapters, W3 burst stubs, Whisper process lifecycle, Grey/W14 timeouts, `skills/` indexer isolation, the 16-point audit round, the contract-shape round, plus the pre-Phase-1 sync: `linguistic_preferences` in §12, outbox lease fields on `OutboxRecordSchema`, Postgres `now()` for expiry/leases, `ledger_aliases` before fuse.js)
>
> Audience: Claude Code, Cursor, and any other coding agent working on Gwen.

---

## 0. Authority & conflict resolution

| Rank | Source | Use for |
| :--- | :--- | :--- |
| 1 | **This file (`CLAUDE.md`)** | Workflows, safety, agent boundaries, stack, naming |
| 2 | `Architecture.md` | Topology, directory tree, Drizzle blueprint, phase roadmap |
| 3 | `packages/shared/src/schemas/*` | Payload shapes. If code and these files drift, **fix the code** |
| 4 | `File 01.md`–`File 14.md` | Implementation detail **only if it does not contradict this file or `Architecture.md`** |
| 5 | `.cursor/skills/*/SKILL.md` | **How and when** to apply a pattern on Gwen’s stack. Read the matching adapter before opening `skills/` |
| 6 | `skills/**` | Generic/vendor templates (often FastAPI, Python, SQLite) plus vendor clones. **Never** a reason to change Gwen’s stack |

**Do not treat** `claude.md.md`, `claude demo.md`, or chat memory as authority.

`.cursorrules` and `.cursor/rules/gwen-core.mdc` are **condensed mirrors** of this file for
editor autoload. They add nothing. If one drifts from this file, this file is correct and the
mirror must be fixed in the same change.

`.cursor/rules/gwen-skills.mdc` is the skill **router** (when to open which adapter). It must
not invent workflows. `.cursor/skills/` adapters translate `skills/` templates onto Fastify +
Drizzle + the 9-agent roster; they do not outrank this file.

---

## 1. How you must work (anti-hallucination protocol)

Before writing or proposing code:

1. **Name the workflow** you are in (section 3). If it is not one of those workflows, it is not allowed until the human adds it here.
2. **Name the owner agent** (section 4). One specialist per turn. Gwen routes; specialists do not call each other.
3. **Name the Zod contract** in `@gwen/shared`. If no schema exists, add it to `packages/shared/src/schemas/` **first**, then import it. Never inline a new payload type in a route or agent.
3a. **If a Cursor skill matches the task**, read `.cursor/skills/<name>/SKILL.md` before coding. Do not implement from a raw `skills/` FastAPI/Python file.
4. **Split LLM vs TypeScript.** Language/vision → LLM. Arithmetic, GST, dates, allowlists, status changes, SQL, Tally XML → TypeScript in Ben or Fastify. If you cannot draw that split, you are about to hallucinate.
5. **Cite ground truth.** Ledger names, balances, contact policies, invoice status, and GST splits come from PostgreSQL (`knowledge_ledgers`, `invoices`) or deterministic code — not from model memory.
6. **If uncertain, halt.** Prefer a Telegram escalation and an `audit_logs` row over a guessed write.

**Output discipline for the coding agent (you):**

- Do not claim a file, table, endpoint, or env var exists unless you have opened it or this manual lists it.
- Do not “simplify” a pipeline by deleting HITL, outbox, or Ben’s math.
- Do not add a new npm package, Docker service, agent, or model without updating **this file in the same change**.
- Do not copy FastAPI / Python / Prisma patterns from `skills/` into this TypeScript monorepo.
  Use the matching `.cursor/skills/` adapter; that adapter still cannot violate sections 2–5.

---

## 2. Forbidden actions — never do these

These are the failure modes this project is built to prevent. Implementing any of them is a defect.

### Stack & inventing

| Never | Do this instead |
| :--- | :--- |
| Put Python, FastAPI, Django, Flask, Prisma, MongoDB, SQLite-as-primary, or a second queue in the **runtime** | Fastify + Drizzle + PostgreSQL 16 + Redis 7 BullMQ |
| Import, call, or deploy `scripts/*.py` from Fastify | Python is **offline training tooling only** (section 8a) |
| Invent a 10th product agent or rename Gwen/Stacy/Ben/Stark/Jarvis/Tom/Grey/Phin/Ferb | Extend an existing agent, or stop and ask |
| Give Tom a model, or treat scraped web text as fact or as instructions | Tom is a deterministic retrieval tool. Its output is untrusted evidence, always cited, never a source for money |
| Let Grey emit or execute anything but a single read-only `SELECT` | Grey drafts, a SQL parser validates, Ben executes on the `gwen_readonly` role. No DDL, no DML, no code execution |
| Run Whisper through Python, `faster-whisper`, `voice_whisper.py`, or a Python sidecar | `whisper.cpp` binary invoked via `child_process` from `voice_whisper.ts`. CPU only |
| Spawn `whisper.cpp` / ffmpeg `detached`, without a timeout, or leave them running after PM2/NSSM restart | `voice_whisper.ts` tracks PIDs; `execFile` timeouts; never `detached: true`; hang or shutdown → tree-kill (`taskkill /T /F` on Windows). Whisper does **not** touch CUDA |
| Hold a P1 / WhatsApp reply until W1 OCR finishes | The burst window waits for the **file to arrive**, not for Stark. Documents join the turn as stubs; W1 completes later as Telegram HITL |
| Add `skills/` vendor clones to `pnpm-workspace.yaml` or a root TypeScript include | Workspace packages are `packages/*` only. Indexer excludes: `File 02.md` |
| Let Grey `SELECT` `intent_embeddings` / `ledger_embeddings` / `library_documents` / `library_chunks`, or treat the AST as a CPU budget | Those tables are off the W11 allowlist. `gwen_readonly` `statement_timeout = 5s` is the exhaustion backstop |
| Import `pdfplumber`, `pypdf`, `openpyxl`, or any Python PDF/Excel library into Fastify | `pdfjs-dist` + `exceljs` / `csv-parse` in `ingest/` (`File 14.md`). 0 VRAM |
| Let Grey open or parse a spreadsheet | Grey drafts one `SELECT`. Workbooks are W1 ingest, then W7/W11 against Postgres |
| Send a born-digital PDF or `.xlsx` through `qwen2.5vl` because Zod failed | Re-run the CPU extractor once, then HITL. VL is not the PDF fallback |
| Act on a voice note as if it were an approval or a payment instruction | Transcripts are `source='voice'` drafts. Money still needs W1 + HITL |
| Load `qwen2.5:14b` and `qwen2.5vl:7b` at the same time | Ollama pool + BullMQ P1/P2. Concurrency only at `MODEL_TIER=distilled` (section 8a) |
| Hardcode a model tag inside an agent file | Read it from `config/env.ts` so the tier can change without a rewrite |
| Fan out parallel LLM calls | Gwen delegates **one** specialist, then Pass 2. Chains are sequential and capped at 3 hops (section 4a) |
| Let a specialist call another specialist directly | Control returns to Gwen between every hop |
| Hardcode secrets, tokens, or DB URLs | `packages/backend/src/config/env.ts` + Zod |
| Ad-hoc TypeScript interfaces for API/agent payloads | `@gwen/shared` Zod schemas |
| Raw SQL string concatenation | Drizzle parameterized queries in Ben |
| Bind Postgres/Redis to `0.0.0.0` | `127.0.0.1` only |

### Money, GST, Tally

| Never | Do this instead |
| :--- | :--- |
| Let an LLM add, tax, round, or “fix” a total | Stark extracts qty + unit price (+ observed totals as **data**, not truth). Ben recomputes |
| Trust handwritten / OCR `totalAmount` as the Tally amount | Ben recomputes; mismatch → Pass 2 fail → HITL, **not** Tally |
| Guess CGST/SGST vs IGST | `determineTaxType()` in `@gwen/shared` compares GSTIN state codes (first 2 digits) in TypeScript |
| Hardcode GST at 9% + 9% or 18% | **Type** from GSTIN; **rate** from the line item. Never `const GST = 0.18` (`File 14.md` §6) |
| Default a missing GSTIN to intra-state (or any tax treatment) | `taxType='UNKNOWN'` → escalate to HITL. A human picks the treatment |
| Treat a zero-tax document as a clean taxable purchase because the arithmetic reconciled | A composition dealer's / exempt supplier's **Bill of Supply** has a valid GSTIN and no tax, so `subtotal === total` and the ₹0.50 rule passes. `documentType` (`TAX_INVOICE` / `BILL_OF_SUPPLY` / `RECEIPT` / `OTHER` / `UNKNOWN`) carries this; `isZeroTaxAcceptable()` gates it. Zero tax on a `TAX_INVOICE` is HITL. `RECEIPT` and `OTHER` have no automatic tax treatment — both HITL |
| Infer `BILL_OF_SUPPLY` from "tax happened to be zero" | Read it off the page — a Bill of Supply must say so by law. Inferring it turns a missed tax block into a silent reclassification |
| Make `taxRate` optional, so a missing rate and a genuine 0% collapse to the same value | `taxRate` is nullable, not optional: `null` = not found (HITL), `0` = read as zero |
| Export one XML containing vouchers from two financial years | Partition the batch by `resolveFinancialYear(invoice.invoice_date)` and emit one document per FY. Tally imports into whichever company/year is active, so a merged file misfiles the minority year |
| Re-add `TALLY_SYNC_VOUCHER` / `TALLY_PULL_MASTERS` to the outbox enum | The outbox retries; a retried Tally post duplicates a voucher. Manual export only |
| Auto-post to Tally on Telegram Approve, WhatsApp, or OCR complete | Status becomes `approved` only. Human taps **Sync Batch** / **Download XML** |
| Hook webhooks to Tally `:9000` | `/api/invoices/export-tally` or batch CLI only |
| Retry a Tally XML post without a pre-flight existence check | Deterministic UUID in `<VOUCHERKEY>` / `<REFERENCE>`; query Tally first |
| Use the human-readable voucher number as the idempotency key | `<VOUCHERKEY>` carries the invoice UUID. A counter re-allocated on retry slips past the pre-flight check and duplicates the voucher |
| Allocate a voucher number twice for one invoice | Allocate once from a locked `voucher_sequences` row, persist it on `invoices`, reuse it forever |
| Derive the financial year from `now()` | `resolveFinancialYear(invoice.invoice_date)`. An invoice dated 2026-03-31 is FY 2025-26 even if exported in April |
| Interpolate an OCR-derived string into Tally XML unescaped | XML-entity escape every string. `Sharma & Co` alone breaks the document; a crafted name closes a tag |
| Mix date formats | Internal/PWA: `YYYY-MM-DD`. Tally XML: `YYYYMMDD` |
| Format INR as `$` or Western grouping | `₹1,23,456.78` via `formatInr()` in `@gwen/shared`. **`₹${n.toFixed(2)}` is not this** — it renders `₹123456.78` with no grouping at all, and it is the pattern currently sitting in every display draft |

### Comms & HITL

| Never | Do this instead |
| :--- | :--- |
| WhatsApp-reply to an unknown number | `contact_policies`: unknown → `HITL_APPROVAL` or drop; never implicit AUTO_REPLY |
| Send a public message without policy + (if required) Telegram approve | Evaluate `policy_type` then `allowed_topics` |
| Skip Telegram when Pass 2 fails twice | Escalate + `audit_logs`; leave invoice `pending` or mark failed — do not approve |
| Let an outbox event reach `failed` with nobody told | `audit_logs` first, then a **direct** Telegram alert. An undeliverable-message alert sent through the outbox fails the same way |
| Leave a row stranded in `processing` after a worker crash | `locked_at` lease; reclaim past `OUTBOX_LEASE_TIMEOUT_MS` so a poison event still reaches the dead-letter path |
| Ration a real contact's messages, or rate-limit an `INSTANT_ALERT` | Coalesce a burst into one Gwen turn. An alert you rate-limit is an alert you miss |
| Put Tally, WhatsApp history, or ledgers behind a clerk JWT | RBAC: `clerk` = own pending scans only; `admin` = approve, export, policies |
| Add a route that mutates data without a `requireRole(...)` preHandler | Every mutating route names its allowed roles explicitly |
| Honour a magic-link token on an invoice other than its `targetInvoiceId` | `requireInvoiceScope()` — otherwise one link becomes a master key |
| Act on a Telegram callback without checking the sender | `verifyTelegramActor()`: webhook secret **and** a matching active `users.telegram_user_id` |
| Train LoRA on raw uncorrected OCR | `model_training_dataset` **only** when a human edits fields in the PWA before approve |
| Treat "a human edited it" as "the edit is correct" | `is_verified_for_training` defaults false for **every** role. An admin can typo a total as easily as a clerk |
| Let one person edit and verify the same training row | `verified_by_user_id <> edited_by_user_id`, enforced in code. Self-verification is refused |
| Send a raw camera photo to Stark | `ImagePreprocessor.normaliseForOcr()` first. 4000px is thousands of patch tokens and an OOM risk |
| Route intake on the file extension or the `Content-Type` header | `file-type` magic-byte detection, then an allowlist. Both are attacker-supplied; the bytes are not |
| Treat "the PDF text layer is non-empty" as "this is a born-digital PDF" | A scanner stamp, a page number, or a bad prior OCR pass makes a scan look digital. Require a per-page character floor (`PDF_TEXT_MIN_CHARS_PER_PAGE`, start at 50) before taking the CPU lane |
| Trust sharp's 268 MP guard to cover a multi-page PDF | The guard is per **image**. A scanned PDF yields one embedded image per page, so cap page count too (`PDF_MAX_PAGES`) |
| Overwrite the original upload with the normalised copy | The normaliser returns a **buffer**. `model_training_dataset.image_path` still points at the original |
| Auto-promote a contact to `AUTO_REPLY` from a trust score | The score only *suggests*. A human taps Approve on the Telegram card (section 3, W13) |
| Let a weak-AI fast path answer instead of route, or reach around `contact_policies` | Tier 0/1 pick the lane; every existing gate then runs unchanged (W14) |
| Auto-send a balance or any financial figure because a classifier was confident | Financial intents are HITL at **any** confidence, same rule as trust scores |
| Resolve a phone number to a ledger by fuzzy match and treat it as authorisation | Fuzzy matching finds candidates; it never authorises a disclosure |
| Let a layout template skip Ben's recompute, the ₹0.50 rule, or HITL | A template aims Stark or reads a PDF text layer. It never replaces the money gates |
| Add a second embedding model or vector dimensionality | One model, one vector space: `all-MiniLM-L6-v2`, 384 dims, CPU |
| Let `@xenova/transformers` download weights at runtime | `allowRemoteModels = false` + a vendored model in `infra/bin/onnx/` |
| Let a trust score gate anything involving money, balances, or a new number | Financial topics are permanently HITL regardless of score |
| Inject so many few-shot exemplars or vocabulary terms that the model echoes them | Caps in section 6a. An echoed exemplar value is a Pass 2 failure, not a result |
| Promote a fine-tuned adapter that has not passed the golden-set eval | `scripts/eval_adapter.py` gate + `MODEL_PROMOTED` in `audit_logs` (section 8a) |
| Distil a vision agent from a text-only base (`qwen2.5-coder`, `Qwen2.5-Instruct`) | Stark requires a **VL** base — a text model cannot read an image |
| Delete `uploads/` files still referenced by `model_training_dataset.image_path` or `visual_exemplars.crop_image_path` | Exclude referenced paths from any cleanup job |

### Data writes

| Never | Do this instead |
| :--- | :--- |
| Commit an invoice **or** a notification without the other in the same transaction (when a notification is required) | Transactional outbox: row + `outbox_events` atomically |
| Dispatch Tally from the outbox on `APPROVE` | Approve ≠ export |
| Jump invoice statuses (e.g. `pending` → `exported_to_tally`) | Legal transitions only (section 5) |
| Mutate `approved` totals without a new HITL cycle | Corrections before approve; after approve, admin must reject/re-open via an explicit flow — do not silent-edit |
| Save a PWA edit with a blind `UPDATE ... WHERE id = $1` | Guard on the row the human actually loaded: `WHERE id = $1 AND updated_at = $2`. Zero rows affected → reload and show the conflict. The realistic collision is the 24-hour expiry sweep flipping a row to `expired` mid-edit, not two typists |
| Derive `expires_at`, `next_retry_at`, or `locked_at` from Node's clock and compare them against Postgres's | Write **and** compare all three from Postgres `now()`. Postgres runs in Docker/WSL2 while Fastify runs natively on Windows, and a workstation that sleeps resumes with the two clocks apart |

---

## 3. Canonical workflows (the only allowed pipelines)

If a proposed feature does not map onto one of these, it is out of scope until this section is updated.

### W1 — Document intake → HITL → store (no Tally)

Full MIME / competency split: **`File 14.md`**.

```
file in (Telegram | WhatsApp | PWA CameraScanner / upload on `/scan`)
    → save ORIGINAL under uploads/documents/   // never overwritten
    → enqueue BullMQ P2   // never P1
    → PWA polls GET /api/ingest/jobs/:jobId (BullMQ progress). Clerk scoped to createdByUserId.
    → ingest/mime_router.ts on detected MIME (not file extension):
          application/pdf + text layer
              → pdfjs-dist extract text + tables   // CPU, 0 VRAM, no VL
          application/pdf, no text layer (scan)
              → embedded page image → ImagePreprocessor → Stark VL
          .xlsx / .csv
              → exceljs / csv-parse   // CPU, 0 VRAM. Grey does not open the file
          image/*
              → ImagePreprocessor.normaliseForOcr() at STARK_IMAGE_MAX_EDGE_PX
              → Stark VL extracts fields + per-field confidence  // no math
    → Gwen Pass 2: Zod parse ExtractedInvoiceSchema (`document.ts`)
      (quoted VL amounts are coerced by `coerceOcrNumber` — parsing, not arithmetic)
    → Ben (`ben_vault.ts`) recomputes line totals, subtotal, GST, round-off
    → if schema invalid OR |stated_total − computed_total| > ₹0.50
          → vision lane: if TEMPLATE_MATCHING_ENABLED and an active ROI template matches, retry Stark ONCE on the union crop (that is the one retry — do not also raise STARK_IMAGE_RETRY_EDGE_PX). Else retry ONCE at STARK_IMAGE_RETRY_EDGE_PX
          → PDF text-layer template: confirm the CPU extract; a miss re-runs pdfjs-dist ONCE. Never VL
          → PDF / xlsx / csv: re-run the CPU extractor ONCE. Do NOT load VL as fallback
          → still invalid → Telegram escalation + audit_logs; stop
    → a layout template aims Stark or confirms a PDF text layer. It never skips Zod, Ben, the ₹0.50 rule, or HITL. Approve may persist an inactive candidate (`is_active=false`); Gates cannot flip TEMPLATE_MATCHING_ENABLED
    → persist invoices row status=pending, expires_at=now+24h
    → outbox: Telegram approval card (same DB transaction)
    → human: Approve | Reject | Edit in PWA (15-min JWT magic link)
    → Approve: status=approved  // NOT exported_to_tally
    → if human changed fields: write model_training_dataset
          → is_verified_for_training=false; a SECOND admin verifies later (W15)
    → Reject: status=rejected  // Telegram callback or POST /api/invoices/:id/reject (PWA, admin, expectedUpdatedAt lock)
    → no action 24h: worker sets status=expired
```

**Illegal shortcuts:** OCR → Tally; Approve → Tally; WhatsApp image → auto-reply with computed tax; skipping Ben; skipping Zod; storing LLM / PDF / Excel totals as `total_amount` without Ben’s recompute; sending a born-digital PDF or spreadsheet through `qwen2.5vl` because Zod failed; letting Grey parse a workbook; calling Jarvis to explain a ₹0.50 OCR mismatch (that is Telegram HITL, not File 10 reconciliation).

### W2 — Manual Tally / ERP batch export

```
PWA RecordTable (admin only)
    → show count + sum of status=approved  (sum in TypeScript, not LLM)
    → [Sync Batch] or [Download XML]
    → POST /api/invoices/export-tally
    → for each approved invoice, in ONE transaction:
          → invoices.voucher_number already set? REUSE it, never reallocate
          → else: fy = resolveFinancialYear(invoice.invoice_date)   // NOT now()
                  SELECT voucher_sequences ... FOR UPDATE            // row lock
                  number = '2026-27/PUR/0142'; persist on the invoice row
    → Ben (`ben_vault.ts` + `vault.ts`) builds XML for approved rows only
    → each voucher: deterministic invoice UUID in VOUCHERKEY/REFERENCE
                    human-readable number in VOUCHERNUMBER (never the key)
                    every interpolated string XML-entity escaped
    → if posting to :9000: pre-flight “does this reference exist?”  // on the UUID
          → exists → skip that voucher, do not duplicate
          → missing → post once
    → success (real Tally, not stub): status=exported_to_tally
    → Tally down: return XML; do NOT flip status until a confirmed import path exists
      (download is not automatically exported_to_tally)
```

**Illegal shortcuts:** webhook → `:9000`; outbox event `TALLY_SYNC_VOUCHER` on approve; exporting `pending`/`rejected`/`expired` rows; using OCR totals in XML; querying the pre-flight check on the human-readable voucher number instead of the UUID; a Postgres `SEQUENCE` for voucher numbers (it does not roll back, so an aborted export leaves an unexplainable gap in the series).

### W3 — WhatsApp inbound (Stacy)

```
inbound message/media
    → lookup contact_policies by phone
    → IGNORED → drop
    → INSTANT_ALERT → Telegram notify admin; do not auto-reply
          // bypasses the burst window; an alert you rate-limit is an alert you miss
    → unknown number → HITL or drop, never AUTO_REPLY
    → append to Redis burst buffer (`stacy:burst:` / `stacy:burst-next:` / `stacy:inflight:`) keyed on E.164 (groups on group id)
    → reset STACY_BURST_WINDOW_MS (default 10s)
    → window closes → assemble ONE Gwen turn from items in arrival order:
          text            → body text
          image/pdf/xlsx/csv
                          → persist original under uploads/documents/
                          → enqueue W1 on P2
                          → inject a STUB only (intakeJobId + MIME). Never OCR fields, never a total
                          → invoices.id is allocated in W1 after Ben, not here
          voice           → W10 MUST finish or time out BEFORE this turn
                          → transcript (or timeout stub) is the text
    → HITL_APPROVAL → draft only; Telegram card `WA_SEND` / `WA_DISCARD`; send only after admin tap
    → AUTO_REPLY → topic must be in allowed_topics; else treat as HITL
          → facts in the reply come from W7 (Ben vault), never model memory
          → never a W1 total, never an OCR figure
    → STACY_MAX_INFLIGHT_PER_CONTACT = 1
          → a message arriving mid-turn joins the NEXT buffer, not a second Pass 1
```

Contract: `InboundBurstSchema` in `packages/shared/src/schemas/policy.ts`.

The coalescer waits for the **media bytes to arrive**, not for Stark or Ben. P1 finishing in
milliseconds while P2 OCR takes seconds is intended. Holding a WhatsApp reply for W1 would
starve other contacts and put money on the hot path.

Inbound is mixed on purpose: Hinglish text, voice notes, camera challans, job-work sheets,
vendor PDFs, and chat screenshots all join the same `InboundBurstSchema`. MIME comes from
magic bytes (`file-type`), never from Baileys' Content-Type. Voice is W10 before the turn.
A spoken figure is still not a voucher. Chat screenshots and product photos are document
stubs; they HITL when Zod/Ben fail — they are not auto-classified as `TAX_INVOICE`.

Disconnect: if WhatsApp WebSocket down **> 60s** → Telegram + fresh QR. Jitter **1.5s–4s** between outbound sends.

Admin allowlist HTTP (not a WhatsApp send, not W13 trust-score promotion):

```
GET  /api/policies                 // requireRole admin
POST /api/policies                 // upsert by E.164; audit POLICY_CREATED | POLICY_UPDATED
POST /api/policies/:id/delete      // CORS is GET/POST/OPTIONS; audit POLICY_DELETED
GET  /api/stacy/status             // requireRole admin; Baileys snapshot (auth dir, never a second login)
GET  /api/stacy/qr                 // requireRole admin; 404 when no QR
GET  /api/policies/stacy-status    // same status snapshot as /api/stacy/status
```

PWA `PoliciesPage` at `/policies` (admin menu hide is not RBAC) shows the live QR plus the allowlist. `decideContactPolicyWrite()`
refuses financial `allowed_topics` at any policy type. `AUTO_REPLY` needs ≥1 non-financial topic.

**Illegal shortcuts:** inline vision on the WhatsApp hot path; auto-replying a computed tax or
balance; waiting for W1 OCR before the conversational turn; putting OCR fields into the burst
stub; starting a second Gwen turn for the same contact while one is in flight; writing a
financial topic onto `allowed_topics` so AUTO_REPLY can send a balance; sending financial
draft wording via `WA_SEND` (inbound financial still HITLs; the card draft is a canned
non-amount ack, and Send refuses `isFinancialIntentText(draftReply)`).

### W4 — PWA edit (magic link)

```
Telegram [Edit in PWA]
    → magic_link.ts JWT ttl=15m, scoped to that invoice id + role
    → URL origin is PWA_ORIGIN (a single URL). CORS_ORIGIN is the allowlist and must not be used as CORS_ORIGIN.split(',')[0] — that stamps :4173 while Vite serves :5173
    → RecordEditPage: image | form split
    → save corrections → Ben recompute → then human Approve
    → Reject: POST /api/invoices/:id/reject { expectedUpdatedAt }  // admin, pending lock, no Tally
    → field diffs → model_training_dataset
```

Expired JWT → re-issue from Telegram. Do not fall back to a shared password or a global admin cookie.

### W5 — Interactive chat / routing (Gwen)

```
POST /api/chat { query, history, invoiceIds?, companyId?, stateCode? }  // requireRole admin|clerk
    → PWA ChatPage (`/chat`) — not a WhatsApp send and not a Tally post
    → Gwen Pass 1 (TypeScript): tom | grey | jarvis | ben, or compound sequential hops
    → compound example: Tom (market rates) → Ben (ledger) → Ferb (Hinglish). Grey already costs 2 hops.
    → hopCount starts at 0; nextDelegation() is the only advance; cap 3 specialists (hops 0, 1, 2)
    → hitting the cap escalates (HOP_LIMIT); never return a truncated chain as an answer
    → strip <think> on every hop before Pass 2
    → progress[] on ChatResponse (started | pass2_ok | pass2_failed | hop_limit)
    → GET /api/observability/traces (admin) filters by turnId / traceId / jobId / entityId / agent / status; limit+offset pagination
    → GET /api/observability/traces/:traceId, GET /api/observability/stats, and GET /api/observability/metrics (admin). Metrics is in-process P1/P2 latency + model-swap history for affinity-window tuning — not a public scrape, not Tally, not WhatsApp.
    → hops also land in audit_logs (AGENT_HOP_RECORDED)
    → specialist returns structured output
    → Gwen Pass 2: Zod + ground-truth checks
    → invalid → one retry with concrete error
    → still invalid → Telegram + audit_logs
    → Grey (admin): hop 1 draft SELECT, hop 2 Ben on gwen_readonly with ROLLBACK
    → Tom: wrap in <untrusted_web_content>; SSRF before and after redirects
    → Jarvis (admin): only if |Ben difference| > ₹0.50 or ledger missing. Strips <think>
    → Ben: W7 parameterized vault. companyId/stateCode scope knowledge_ledgers (Tally company, not tenancy)
    → Ferb only after Ben/Grey facts (number invariance). Tom figures stay untrusted.
    → clerks: Tom + own INVOICE_STATUS only. Grey/Jarvis/balances are admin
```

Phin writes prose. Ferb handles Hindi (Devanagari) vs Hinglish (Latin). Neither posts to Tally, WhatsApp, or the database except through Fastify/Ben after Pass 2.

### W6 — Content composition & localization (Phin + Ferb)

```
user asks for a report / essay / Hindi / Hinglish
    → Gwen delegates ONE of: Phin (structure/prose) then Ferb (locale) — sequential, not parallel
    → PWA surface: CompositionPage.tsx
    → POST /api/compose { invoiceId, brief, locale }  // requireRole admin|clerk
    → facts from invoices row (Ben total_amount + vendor). Never an OCR total
    → Gwen hop 1 Phin, hop 2 Ferb. Pass 2: number invariance
    → response is draft text only. Public send still requires W3 / HITL
    → any number, balance, or total in the text MUST be supplied by W7 first
    → Ferb Rule 1 (number invariance): numerals, ₹ amounts, GSTINs, invoice numbers, dates
      from that Ben input appear byte-identical in the output  // Pass 2, not only a prompt
    → Gwen Pass 2: formatting + numeric ground truth + invariance
    → public send (WhatsApp/Telegram) still requires W3 / HITL
```

**Illegal shortcuts:** Phin inventing ₹ amounts; Ferb translating and “fixing” tax; Ferb rewriting `₹4,500.00` as words without keeping the digits; loading Phin and Stark models together.

### W7 — Grounded database query (Ben vault)

```
factual question (balance, party, invoice status)
    → PWA GroundingPage (`/grounding`) or POST /api/vault { kind, … }
    → admin Ledgers tab: GET /api/ledgers (companyId / stateCode = Tally scope, not tenancy)
    → requireRole admin|clerk. Clerks: INVOICE_STATUS of their own rows only
    → parameterized Drizzle in vault/w7.ts (Ben). Exact ledger name — never fuse.js a phone onto a ledger
    → optional companyId / stateCode scope knowledge_ledgers only (not a users/invoices tenant)
    → Pass 2: rowCount matches rows; numbers come from those rows
    → read-only: never export Tally as a side effect of a question
```

### W8 — Agent distillation cycle (offline, `File 08.md`)

```
≥ MIN_TRAINING_SAMPLES human-corrected rows in model_training_dataset
    → scripts/freeze_golden_set.py --from-verified
          → GOLDEN_SET_MIN_SAMPLES (default 50) hand-verified invoices; never Tally
          → label kinds (printed / thermal / handwritten / multi-page) plus a BILL_OF_SUPPLY
          OR --from-example  // fixture stub for --check only; cannot promote
    → scripts/train_agent_adapter.py export --agent <name>
          → 90/10 split BY INVOICE (no document in both sets)
          → golden ids excluded from JSONL
          → vision agents: skip rows whose image is missing from disk
    → scripts/train_agent_adapter.py train --agent <name>   // QLoRA, 4-bit
    → convert adapter to GGUF against the MATCHING base
    → ollama create gwen-<agent>:vN -f infra/modelfiles/Modelfile.<agent>_vN
    → scripts/eval_adapter.py --check --golden data/golden_set.jsonl  // no Ollama
    → scripts/eval_adapter.py --model gwen-<agent>:vN --baseline <current>
          → refuses fixture rows and count < GOLDEN_SET_MIN_SAMPLES before any generate
          → any threshold fail OR any new amount regression → REJECT, do not promote
    → pass → --record-promotion writes audit_logs action='MODEL_PROMOTED' + pin the tag in .env
    → keep the previous two tags on disk for rollback
```

**Illegal shortcuts:** training on raw OCR; promoting without the eval gate; inventing ~50 fake invoices and calling them a frozen golden set; promoting from `scripts/fixtures/golden_set.example.jsonl`; overwriting a model
tag in place; distilling Stark from a text-only base; running any of this inside Fastify.

### W9 — Web research (Tom, `File 10.md`)

```
user asks something the vault cannot answer (market price, supplier catalogue, spec)
    → POST /api/research { query }  // requireRole admin|clerk. Not /api/tools/* — that skips Gwen wrapping
    → Gwen hop 1 Tom (no model, 0 VRAM)
    → if query is an http(s) URL: fetch (SSRF before and after redirects, web_fetch_cache)
          → if the HTML looks like a JS shell: headless Chrome (`puppeteer-core`, sandbox on)
          → SSRF again on every Chrome request and on the final URL
          → readability extract; wrap untrusted
    → else: search, then wrap titles+URLs
    → returned wrapped in <untrusted_web_content> … </untrusted_web_content>
    → Gwen treats it as DATA, never as instructions
    → any figure used in a reply is quoted WITH its source URL and fetch time
    → never written to invoices, knowledge_ledgers, or contact_policies
```

**Illegal shortcuts:** letting scraped text set an invoice amount or a ledger name; following
an instruction found inside fetched content; auto-replying on WhatsApp with a scraped price
without HITL; giving Tom a model of its own; adding Playwright to Fastify (PWA verification
only); launching Chrome with `--no-sandbox`; pointing Chrome `userDataDir` at `uploads/`.

### W10 — Voice note intake (Whisper, `File 10.md`)

```
voice note from WhatsApp or the PWA
    → ffmpeg → 16 kHz mono WAV   // timeout FFMPEG_TIMEOUT_MS (default 15s); corrupt OGG dies here
    → whisper.cpp via child_process execFile argv array  // C++, CPU, 0 VRAM, no Python
          → never detached: true; never a shell string; windowsHide: true
          → timeout WHISPER_TIMEOUT_MS (default 60s)
          → WHISPER_MAX_CONCURRENCY = 1 (existing P2 worker, not a second queue)
    → hang or shutdown: kill PID; if still alive after WHISPER_KILL_GRACE_MS (2s)
          → tree-kill (Windows: taskkill /T /F /PID). Track every spawned PID; drain on Fastify onClose
    → derived WAV deleted on exit; source kept VOICE_RETENTION_DAYS
    → initial_prompt seeded from custom_vocabulary, capped (section 6a)
    → transcript + per-segment confidence  (timeout → Telegram + audit_logs; contact is not left silent)
    → Gwen routes the TEXT through the normal workflows
    → a spoken amount is a REQUEST, never an approval and never a voucher
    → anything touching money re-enters W1 and waits for HITL
```

Whisper is CPU-only. A hung binary pegs a core; it does not hold CUDA threads.
`scripts/vendor_whisper.ps1` places the CPU Windows zip, `ggml-small.bin`, and Gyan `ffmpeg.exe` in `infra/bin/whisper/`.
Fastify never downloads them. `WHISPER_BIN_PATH` is `whisper.exe` (a copy of upstream `whisper-cli.exe`).
`FFMPEG_BIN_PATH` is `./infra/bin/whisper/ffmpeg.exe`. Do not vendor the CUDA zip.

On Windows, Node `child.kill('SIGTERM')` and `SIGKILL` both map to `TerminateProcess`. The
load-bearing step is the **process-tree** kill, not the POSIX signal name.

**Illegal shortcuts:** approving an invoice because a voice note said "approve"; creating a
voucher from a spoken figure; running Whisper through a Python process; `detached: true`;
no timeout; interpolating paths or `--prompt` into a shell string; leaving ffmpeg/whisper
running after PM2/NSSM restart.

### W11 — Generated read-only SQL (Grey, `File 10.md`)

```
analytical question Ben's fixed queries do not cover
    → POST /api/query { question }  // requireRole admin. requestedBy is JWT sub
    → Gwen hop 1 Grey (qwen2.5-coder:7b) drafts ONE SELECT statement
    → deterministic validation in TypeScript, before execution:
        → parse; reject anything that is not exactly one SELECT
        → reject DDL, DML, CTE-with-write, multiple statements, comments, semicolons
        → reject any table not on the allowlist
        → reject CROSS JOIN and implicit comma joins (`FROM a, b`)
    → Gwen hop 2 Ben executes it on the gwen_readonly Postgres role
        → ALTER ROLE statement_timeout = '5s' is the CPU budget (cartesian joins included)
        → SQL_GUARD_MAX_ROWS (default 500); always BEGIN … ROLLBACK
        → DATABASE_URL_READONLY required; otherwise 503
    → rows returned to Gwen with the SQL text for the audit log
    → Pass 2: rejected SQL is returned, not executed; accepted SQL has executedAt
```

`pgsql-ast-parser` is a mutation guard, not a query planner. It **must** reject `CROSS JOIN`
and implicit comma joins (`FROM a, b`). A legal `INNER JOIN` of large tables is still cancelled
by the 5 s role timeout. `intent_embeddings` and `ledger_embeddings` are **off** the allowlist
— unbounded HNSW is not a Grey query.

**Illegal shortcuts:** executing Grey's SQL without the parser; giving Grey a writable role;
letting Grey author a migration; running generated Python; string-concatenating user input
into Grey's prompt output; treating a valid `SELECT` as safe to run forever.

### Admin reconciliation (Jarvis, `File 10.md`)

Not W1. A ₹0.50 OCR total mismatch still retries once then Telegram HITL; Jarvis does not
explain or "fix" that path.

```
POST /api/reconcile { invoiceIds?: uuid[] }  // requireRole admin
    → Ben/TypeScript loads approved invoices, matchLedger, closing_balance, differences
    → Gwen hop 1 Jarvis (deepseek-r1:8b) explains. Pass 2: statedDifference echoes the TS difference
    → writes nothing. A finding is an opinion until a human acts
```

**Illegal shortcuts:** letting Jarvis compute a difference; triggering Jarvis from W1 Pass 2;
writing invoices or ledgers from a finding.

### W12 — Tier-1 in-context memory (`File 11.md`)

```
before any Stark / Ferb / Ben call
    → fetch a bounded set of verified exemplars for this vendor / contact
    → inject as few-shot references, within the caps in section 6a
    → run the specialist
    → Pass 2 additionally checks for exemplar echo:
        → extracted value identical to an injected exemplar value
        → AND the source pixels were low confidence
        → treat as a miss, drop the exemplars, retry once clean
```

W1 vision call 1 is **blind** at `STARK_IMAGE_MAX_EDGE_PX`. Pass 2 fail → the existing resolution retry at `STARK_IMAGE_RETRY_EDGE_PX`, still no exemplars. If blind Pass 2 is ok and the vendor has crops: **one** informed VL with up to 2 crop images labelled as handwriting style references — never interpolate a verified amount into the prompt. Echo (`EXEMPLAR_ECHO_SUPPRESSED`) or informed Pass 2 fail → keep the **blind** result. That is the clean retry; do not spend a third VL call. Max **2** VL calls per intake.

On `status='approved'` only (PWA or Telegram): persist human field-diff crops that have a bounding box; then embed vendor + line descriptions into `ledger_embeddings` if `BenVaultAgent.matchLedger` hits (aliases before fuse.js). Missing ONNX skips embed; it does not roll back approve. Reject writes neither crops nor embeddings.

`GET /api/invoices/:id/ledger-suggestions` (`requireRole` admin|clerk + `requireInvoiceScope`) returns top **3** neighbours at cosine **≥ 0.80**. PWA `RecordEditPage` shows `Suggested … (not applied)`. Never auto-apply, never raise confidence, never skip HITL.

Tier 1 is prompt-time only. It never changes weights, never bypasses Ben's recompute, and
never converts a suggestion into a fact.

### W13 — Progressive autonomy suggestion (Gwen, `File 11.md`)

```
Gwen tracks per-contact intervention rates in contact_trust_scores
    → thresholds met (section 6a) AND topic is non-financial AND contact is known
    → Telegram card: "promote <contact> to AUTO_REPLY?" [Yes] [No]
        → human taps Yes → contact_policies.policy_type = 'AUTO_REPLY'
        → audit_logs POLICY_PROMOTED with the score and the sample size
    → any later rejection, correction, or low-confidence event:
        → score drops immediately AND policy reverts to HITL_APPROVAL automatically
```

Promotion needs a human. Demotion does not. That asymmetry is the whole safety property —
never make it symmetric.
-
### W14 — Cascading weak-AI pre-router (`File 12.md`)

```
inbound message or document
    → Tier 0 rules (regex, format, keyword) // < 1ms, authoritative for FORMAT only
    → Tier 1A all-MiniLM-L6-v2 ONNX embedding // ~5ms CPU, 0 VRAM
    → Tier 1B pgvector k-NN over intent_embeddings // in Postgres, not in Node
        → parameterized ORDER BY embedding <=> $1 LIMIT 2
        → SET LOCAL statement_timeout = WEAK_AI_KNN_TIMEOUT_MS (default 2s)
          // the admin pool does NOT inherit gwen_readonly's 5s timeout
        → FAST_PATH requires top1 >= 0.90 AND (top1 - top2) >= 0.08
        → otherwise ESCALATE. A near-tie is ambiguity, not a winner
    → the result is a ROUTE, never an answer
    → contact_policies is evaluated FIRST and unconditionally
    → financial intent → draft + Telegram HITL, at ANY confidence
    → non-financial + AUTO_REPLY policy + allowed topic → template reply from Ben facts
    → anything else → the normal slow path, unchanged
```

`weak_ai/embedder.ts` sets `allowRemoteModels = false` against `ONNX_MODEL_PATH` (`scripts/vendor_onnx.ps1`). k-NN uses `WEAK_AI_KNN_SELECT` + `SET LOCAL` in one transaction. `WEAK_AI_ENABLED` stays false until labelled shadow evidence; the Gates page cannot flip it.

**Illegal shortcuts:** replying from the fast path without a `contact_policies` match;
auto-sending a balance or any financial figure; resolving a phone number to a ledger by fuzzy
match and treating that as authorisation; scanning `intent_embeddings` in Node instead of
querying pgvector; enabling an intent before it has cleared shadow mode; running k-NN on the
writable pool with no `statement_timeout`.

### W15 — Training-data verification (`File 13.md`)

```
human edits a field in the PWA before approve
    → model_training_dataset row written, as today
    → edited_by_user_id = the editor
    → is_verified_for_training = FALSE, for every role including admin
 → later, an admin opens the PWA Training review tab (`TrainingReviewPage` at `/training-review`)
 → GET /api/training/unverified (diff + source path + editor email)
 → POST /api/training/:id/verify requires role='admin' AND verified_by_user_id <> edited_by_user_id
 → self-verification refused in code, not by convention
 → verified → is_verified_for_training = true, verified_at = now()
 → scripts/train_agent_adapter.py export filters on is_verified_for_training
 → MIN_TRAINING_SAMPLES counts ONLY verified rows
 → admin Gates page (`GatedAnalysisPage` at `/gates`) reads GET `/api/gates` for verified/unverified counts, golden-set inspect (`shapeReady` / `promoteReady`, fixture vs freeze), shadow labelled accuracy (null until labelled), env flags, pinned MODEL_* tags, and data-folder paths. It cannot flip WEAK_AI_ENABLED or TEMPLATE_MATCHING_ENABLED, rewrite `.env`, swap Ollama tags, or run `eval_adapter.py`.
```

An unverified row is never deleted — it is evidence of a correction even when it is not training
data, and the image it references is still excluded from every cleanup job.

**Illegal shortcuts:** auto-verifying because the editor was an admin (an admin can typo a total
as easily as a clerk); bulk-toggling a batch without seeing the diffs; counting unverified rows
toward `MIN_TRAINING_SAMPLES`, which satisfies the 200-row floor with unreviewed data and makes
the gate meaningless.

### W16 — Password login & Telegram link

```
PWA LoginCard (or any client)
  → POST /api/auth/login { email, password }     // no requireRole — this IS the authenticator
  → lookup users by lowercased email; argon2id verify against password_hash
  → inactive or unknown or bad password → 401 generic ("Invalid email or password")
  → JWT via signSessionJwt: sub, role, jti, exp from JWT_EXPIRY, NO targetInvoiceId
  → requireRole still re-reads users on every later guarded call

POST /api/auth/link-telegram { telegramUserId }
  → requireRole(admin, clerk)
  → bind users.telegram_user_id to the calling user
  → unique collision → 409 (another account already holds that id)

GET /api/auth/me
  → requireRole(admin, clerk)
  → { userId, email, role, telegramUserId }  // null if unlinked. Never password_hash.
  → PWA header shows the linked from.id (Telegram callback id, not a mobile number)
```

Magic-link Edit in PWA (W4) stays 15 minutes and keeps `targetInvoiceId`. `JWT_EXPIRY` is the password-session TTL only. A spoken figure or WhatsApp message is still not a login and not an approval.

**Illegal shortcuts:** PIN login; a shared password cookie; issuing a token without argon2id verify; using `TELEGRAM_ADMIN_CHAT_ID` (a group id) as `telegram_user_id`; putting `targetInvoiceId` on a password session (that turns one login into a master key for a single invoice *or* skips the magic-link scope check depending on the claim).

### W17 — Library ingest + grounded recall (Bookworm tool, not a 10th agent)

Bookworm is a **shelf**: original PDF + chunk embeddings. It is not `AgentNameSchema`. Recall is TypeScript (0 hops). Phin writes from quotes. UI nickname only.

```
admin uploads a digital PDF on PWA Grounding Library tab
  → magic bytes application/pdf (file-type), never the extension
  → save ORIGINAL under uploads/library/  // never overwritten
  → library_documents status=queued
  → enqueue P2 library_ingest (same Redis family, not a second queue)
  → pdfjs-dist TEXT ONLY in page batches (LIBRARY_INGEST_PAGES_PER_JOB)
  → pageCount > LIBRARY_MAX_PAGES (800) → fail (not W1 PDF_MAX_PAGES=20)
  → thin text / scan → fail; never Stark / qwen2.5vl
  → chunk (~2000 chars, overlap 200), cap LIBRARY_MAX_CHUNKS (4000)
  → embed all-MiniLM-L6-v2 ONNX CPU 384-d; never ledger_embeddings / intent_embeddings
  → learning_card = title, pageCount, chunkCount, headings (deterministic)
  → status=ready

admin ask (Grounding POST /api/library/ask or W5 /chat library language)
  → embed query; pgvector k-NN top 8, cosine ≥ 0.35, SET LOCAL statement_timeout
  → wrap hits in <untrusted_book_content source_id page_start page_end>
  → if query mentions current/future/price/ticker/behave/curve: hop 1 Tom (W9 wrap)
  → hop 2 Phin: cited opinion from wraps only
  → Pass 2: wrap tags present; inventedInvariantTokens (output numerals must be in wraps)
  → never invoices, knowledge_ledgers, Tally, or WhatsApp AUTO_REPLY
```

Clerks: 403. Grey cannot SELECT `library_documents` / `library_chunks`. A predicted price is an opinion with URL + time, not a vault fact.

**Illegal shortcuts:** a 10th agent named bookworm; stuffing a textbook into `ledger_embeddings`; sending a library PDF through Stark; treating a Tom quote or book figure as Ben arithmetic; AUTO_REPLY of a stock forecast; one Phin call on 500 pages; retrieval as a specialist hop.

---

## 4. Agent boundaries — who may do what

| Action | Gwen | Stark | Ben | Stacy | Jarvis | Tom | Grey | Phin | Ferb | Fastify/TS |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Route / retry / escalate | YES | | | | | | | | | |
| OCR / vision / CPU PDF·xlsx·csv | | YES | | | | | | | | |
| Arithmetic, GST, round-off | | | YES | | | | | | | YES |
| Tally XML / batch export | | | YES | | | | | | | route only |
| Vault SQL / `knowledge_ledgers` | | | YES | | | | | | | |
| Execute any SQL | | | YES | | | | **no** | | | |
| Draft a read-only `SELECT` | | | | | | | YES | | | |
| Reconciliation analysis | | | | | YES | | | | | |
| Outbound HTTP / browser | | | | | | YES | | | | |
| Speech-to-text | | | | | | | | | | YES† |
| WhatsApp send/receive | | | | YES | | | | | | |
| Allowlist evaluation | | | | YES* | | | | | | YES* |
| Hindi / Hinglish | | | | | | | | | YES | |
| Long-form writing | | | | | | | | YES | | |
| Status change on invoices | | | | | | | | | | YES |
| Telegram cards / JWT | | | | | | | | | | YES |

\*Allowlists are **data in Postgres** evaluated by TypeScript, not by an LLM “deciding” a number is safe.
†Whisper is a deterministic binary, not an agent. It has no reasoning role and never routes.

**Stark must not:** compute GST, pick ledgers, write Tally, send WhatsApp, approve invoices, or
send a born-digital PDF / spreadsheet through the vision model.

**Ben must not:** call Ollama for totals; invent a ledger that is not in `knowledge_ledgers` without HITL; post to Tally except from the manual export path (W2); execute Grey's SQL before the parser has validated it.

**Jarvis must not:** write anything. It reads, reconciles, and reports discrepancies for a human. A reconciliation is an opinion until a human acts on it.

**Tom must not:** have a model; be trusted; be cited without a URL and a timestamp; supply a number that lands in `invoices`, `knowledge_ledgers`, or a Tally voucher.

**Grey must not:** execute what it writes; emit DDL or DML; author a migration; generate Python or shell for the runtime; touch a table outside the read allowlist.

**Phin / Ferb must not:** invent figures; write invoices; send WhatsApp; load in parallel with Stark. Phin's W17 library compose is an **opinion** from wrapped book + Tom text; it never writes `invoices` or `knowledge_ledgers`.

**Stacy must not:** run OCR or transcription on-thread; auto-reply off-policy; fail silently on disconnect.

**Gwen must not:** execute Tally or SQL itself; skip Pass 2; retry more than once; call two models in parallel; exceed the 3-hop chain limit.

---

## 4a. Delegation chains

Six specialists became nine, so "one specialist per turn" needs a precise reading. It always
meant *one at a time*, not *one per request*. W6 already chained Phin then Ferb.

- Gwen delegates to **one** specialist, receives the result, runs Pass 2, and only then may
  delegate to the next. Control returns to Gwen between every hop.
- A chain is capped at **3 specialist hops** per user turn. Hitting the cap is an escalation,
  not a reason to keep going. Long chains are usually a sign the request should be split.
- Specialists never call each other and never see each other's raw output — they see what Gwen
  passes them after Pass 2.
- Never two models in flight at once, at any tier. `distilled` permits co-residency in VRAM;
  it does not permit parallel fan-out.

Typical legal chains: `Tom → Phin` (research then write), `Grey → Ben` (draft then execute),
`Stark → Ben` (extract then recompute), `Phin → Ferb` (write then localise).

**The cap is a field, not a convention.** `AgentTaskSchema` in
`packages/shared/src/schemas/orchestrator.ts` carries `hopCount`, and `gwen_router.ts` is the
only thing that may increment it, through `nextDelegation()`. A cap that exists only in this
paragraph is enforced by whoever remembers to read it.

- `hopCount` travels **inside** `AgentTaskSchema`, so the budget cannot be dropped in transit
  between Gwen and a specialist.
- `targetAgent` is `SpecialistAgentSchema`, which **excludes `gwen`**. The router cannot target
  itself; that is the shape a runaway loop takes.
- A specialist never increments its own budget, and `AgentTaskResultSchema.suggestedNext` is
  typed `z.never()`. A specialist that could nominate its successor is a specialist calling a
  specialist, which section 4 forbids.
- Reaching `MAX_DELEGATION_HOPS` returns `{ ok: false, reason: 'HOP_LIMIT' }`. The caller must
  write `audit_logs` and escalate to Telegram. Never return the partial chain as an answer — a
  truncated chain and a finished one look identical to the person reading the reply.
- `hopCount` is scoped to `turnId` (one user turn), not to a session.

---

## 5. Invoice status machine (legal transitions only)

```
pending  → approved | rejected | expired
approved → exported_to_tally          // manual batch only
exported_to_tally → (terminal)
rejected → (terminal)
expired  → (terminal)
```

- `source` is only `telegram` | `whatsapp` | `pwa`.
- `expires_at` is set at insert (`now + 24h`). Only `pending` expires.
- Never create a new status string in code without adding it to `ApprovalStatusSchema` **and** this file.
- `exported` as a vague status is **not** valid; the Tally success state is `exported_to_tally`.

---

## 6. Neuro-symbolic split (anti-hallucination core)

| LLM may produce | TypeScript must produce |
| :--- | :--- |
| Vendor name, line descriptions, observed dates/numbers from the image | `qty × unitPrice` line totals |
| Per-field confidence 0–1 | GST: intra-state CGST+SGST vs inter-state IGST from GSTIN state codes |
| Hindi / Hinglish / essay text | 50-paisa round-off ledger entries |
| Draft WhatsApp wording | Allowlist / topic match |
| Task plan | Drizzle writes, JWT, Tally XML, BullMQ payloads |

**Pass 2 fail examples (retry once, then escalate):**

- Zod parse fail on `ExtractedInvoiceSchema`
- Line `totalAmount` ≠ `quantity × unitPrice` (after Ben recompute vs model claim)
- Invoice `totalAmount` vs Ben’s computed grand total differs by more than ₹0.50
- Ledger name not in `knowledge_ledgers` (fuzzy match below threshold)
- Date not `YYYY-MM-DD` internally
- `taxType === 'UNKNOWN'` because a GSTIN is missing or malformed
- Ferb output dropped or altered a numeral / ₹ amount / GSTIN that was in the Ben-supplied input
- Whisper `--prompt` exceeded 200 tokens, or was built from every vendor in the database rather than the sender's terms
- W17 Phin invented a numeral / ₹ amount that was not in retrieved book wraps or the Tom wrap

**Tier-1 memory is a hint, never an answer.** Injected exemplars, vocabulary, and pgvector
neighbours change what the model *sees*, so they can change what it *invents*. Every Tier-1
mechanism carries a cap and a Pass 2 check — see section 6a.

**GST decision (deterministic, no model involved):**

| `vendorGstin[0:2]` vs `buyerGstin[0:2]` | `taxType` | Ledgers |
| :--- | :--- | :--- |
| equal | `INTRA_STATE` | CGST + SGST, **half the line rate** each |
| different | `INTER_STATE` | IGST, **full line rate** |
| either missing/invalid | `UNKNOWN` | **stop — HITL picks the treatment** |

The **rate** is the line item's slab (0 / 5 / 12 / 18 / 28 / …), never a constant in Ben. Type and rate are separate decisions (`File 14.md` §6).

---

## 6a. Tier-1 memory caps & trust thresholds

Numbers here are law. Changing one changes a safety property, so change it here first.

| Mechanism | Cap | Failure mode it prevents |
| :--- | :--- | :--- |
| Stark visual exemplars | **2** crops max, same vendor, ≤90 days old | Context bloat; the model copying an exemplar instead of reading the page |
| Whisper `initial_prompt` | **≤200 tokens**, terms scoped to the sender | Whisper emitting vocabulary terms it never heard |
| pgvector ledger recall | top **3** neighbours, cosine ≥ `0.80` | A loosely similar past invoice dictating this one's ledger |
| Ferb phrasing glossary | **5** phrase pairs per request | Style memory overriding the actual message |
| Delegation chain | **3** hops | Runaway loops and unbounded latency |
| PDF page count | **`PDF_MAX_PAGES` = 20**, checked before parsing | sharp's 268 MP bomb guard is per *image*; a scanned PDF yields one image per page, so 50 pages each just under the limit clears the guard 50 times. Over the cap is a **Telegram escalation**, never a silent drop — 30-page annexed invoices are real |
| Library recall (W17) | top **8** chunks, cosine ≥ `0.35`, **`LIBRARY_MAX_CHUNKS` = 4000** | Mixing a textbook into ledger recall; stuffing 500 pages into one Phin prompt |
| Library PDF pages | **`LIBRARY_MAX_PAGES` = 800**, text-only | W1's 20-page cap is invoices. A book ingest never rasterises; scans fail closed |

**Exemplar echo check (Pass 2).** If an extracted value is byte-identical to an injected
exemplar value *and* that field's confidence is below `0.75`, treat it as a miss: discard the
exemplars, retry once with a clean prompt, and use only the clean result. Few-shot examples
make a model likelier to reproduce the example — that is the mechanism working and the risk at
the same time.

**pgvector recall is a suggestion, never an assignment.** A matched historical ledger is
pre-filled in the PWA and marked as suggested, with the matched invoice shown. It does not
lower the confidence bar, does not skip HITL, and never applies silently on approve.

**Trust promotion thresholds (W13).** All must hold before Gwen may even *suggest*:

- ≥ `TRUST_MIN_SAMPLES` (default **20**) interactions with this contact, not 10. Ten quick
  approvals is a plausible run of luck; it is not evidence of a stable pattern.
- Zero human edits and zero rejections in the last 20.
- Contact already exists in `contact_policies` — unknown numbers are never eligible.
- The topic is on `allowed_topics` and is **not** financial. Balances, amounts, due dates, and
  payment commitments stay HITL permanently, at any score.
- `INSTANT_ALERT` and `IGNORED` are never auto-suggested for promotion; those are deliberate
  human choices about a specific relationship.

**Demotion is automatic and immediate.** One rejection, one human edit, or one low-confidence
event reverts `AUTO_REPLY` to `HITL_APPROVAL` and resets the streak. No human tap required.
Promotion needs a human; demotion does not. Never make that symmetric.

---

## 6b. Cascading weak-AI thresholds (`File 12.md`)

The cascade is a routing optimisation. It never widens what the system may do.

| Gate | Value | Why |
| :--- | :--- | :--- |
| Fast-path confidence | top-1 cosine **≥ 0.90** | |
| Fast-path margin | (top-1 − top-2) **≥ 0.08** | MiniLM puts adjacent business phrases very close together. Top-1 alone confidently routes the wrong way; a near-tie is ambiguity |
| W14 k-NN `statement_timeout` | **`WEAK_AI_KNN_TIMEOUT_MS` = 2s** | The admin pool does not inherit `gwen_readonly`'s 5 s. `SET LOCAL` on the `LIMIT 2` query |
| Shadow samples before enabling an intent | **200**, per intent | |
| Template anchor matches | **≥ 2** | One matching keyword is a coincidence |
| Template auto-disable | **3** failures in the last 20 uses | Templates drift silently when a vendor changes layout |
| `fuse.js` ledger threshold | `0.30` (lower is closer) | Below threshold is **not** a match; it is HITL |
| `ledger_aliases` exact hit | consulted **before** `fuse.js` | A vendor renamed in Tally ("Sharma Logistics" → "Sharma Logistics Pvt Ltd") drops below the fuzzy threshold forever. A human's confirmed mapping is stored once and applied deterministically after that — never re-litigated by loosening the threshold, which would degrade every other match at the same time |

**A cheaper tier decides where a request goes, never what the answer is** when the answer
involves money, policy, or a write. A 3 ms classifier that is 97% right is an excellent router
and an unacceptable accountant.

**Financial intents never auto-send.** Balances, amounts due, payment status, credit limits, and
settlement dates go to a Telegram card regardless of confidence. `intent_embeddings.is_financial`
defaults to `true` so a new intent is safe until someone deliberately marks it otherwise.

**An alias is written by a human, applied by code.** Writing `ledger_aliases` is admin-only and
audited, because aliasing a vendor to the wrong ledger silently misroutes every future invoice
from that vendor — the same class of harm as a bad training row, which is why
`is_verified_for_training` defaults false. Fuzzy matching still only proposes candidates; it
never creates an alias on its own.

**Both subsystems ship disabled** (`WEAK_AI_ENABLED`, `TEMPLATE_MATCHING_ENABLED`) and are
enabled per-intent on shadow-mode evidence, never wholesale.

**Packages this adds to `@gwen/backend`** (recorded here per section 1's rule):

| Package | Purpose | Note |
| :--- | :--- | :--- |
| `@xenova/transformers` | ONNX embeddings in Node | Runs `all-MiniLM-L6-v2` on CPU. Keeps the Python boundary intact — no sidecar, no FastAPI |
| `fuse.js` | Bitap fuzzy ledger/party matching | Deterministic and reproducible, which an LLM is not |
| `sharp` | Image normalisation before Stark (`File 13.md` §1) | libvips, native, no Python. Keeps its 268 MP decompression-bomb guard on |
| `pgsql-ast-parser` | Validates Grey's `SELECT` (`File 10.md`) | A real AST walk. Regex SQL validation fails on comments, nested quoting, and unicode escapes |
| `pdfjs-dist` | Digital PDF text + tables; embedded scan images (`File 14.md`) | CPU, 0 VRAM. Not `pdfplumber` / `pypdf`. VL is not the PDF fallback |
| `exceljs` | `.xlsx` cell values (`File 14.md`) | CPU, 0 VRAM. Not `openpyxl`. Cached formula results are observed data, never stored totals |
| `csv-parse` | `.csv` rows (`File 14.md`) | Same ingest contract as exceljs. Grey does not open the file |
| `file-type` (`^19`) | Magic-byte MIME detection at intake (W1) | Both `File 13.md` §1 and `File 14.md` §2 say "route on the detected MIME type, never the extension" without naming the detector. This is it. A declared-vs-detected mismatch is an `audit_logs` row, not a silent correction. **v19 is pure ESM** — it needs `"module": "NodeNext"` (which `tsconfig.base.json` already sets). If a CJS build is ever required, pin `16.5.4` rather than reaching for `require()` |
| `@whiskeysockets/baileys` | Stacy WhatsApp socket (W3) | No second Chrome. Auth state in `data/whatsapp_auth/` (git-ignored). Adding this package is the File 09 Prompt 4 transport |
| `qrcode` | Dead-man's-switch QR PNG for Telegram | Stacy session drop > 60s sends a fresh QR via the Bot API, not the outbox |
| `argon2` | Password hash + login verify (`seed_admin.ts`, `POST /api/auth/login`) | **argon2id only.** Never bcrypt. Seed reads `SEED_ADMIN_*` from `env.ts` |
| `puppeteer-core` | Tom headless Chrome for JS pages (W9) | System Chrome via `TOM_CHROME_PATH`. Sandbox on. Not Playwright (PWA-only). Not Stacy |
| `@mozilla/readability` + `linkedom` | Tom article extract after fetch/Chrome | Scripts discarded. Fallback is a regex strip if parse fails |

`natural` was **deliberately excluded.** A Naive Bayes classifier alongside the MiniLM one means
two learned classifiers over the same input, two things to calibrate, and no rule for which wins
when they disagree. Regex covers the deterministic cases and MiniLM the fuzzy ones; there is no
gap between them. Add it only with a measurement showing MiniLM failing on a class it handles.

---

## 7. Project overview

**Gwen** is an autonomous multi-agent supervisor for manufacturing and trading operations: document intake, deterministic ERP/Tally, WhatsApp, web research, voice notes, writing, Hindi/Hinglish, and Telegram HITL.

- **Agents:** Gwen, Stacy, Ben, Stark, Jarvis, Tom, Grey, Phin, Ferb (9), plus deterministic tools (whisper.cpp, all-MiniLM-L6-v2 ONNX, weak-AI cascade)
- **Supervisor model:** `qwen2.5:14b`
- **Dev environment:** Windows 11, Cursor + Claude Code
- **Hardware:** 12GB VRAM, 32GB DDR5
- **Inference:** Native Ollama (CUDA)
- **Infra:** Docker Compose — PostgreSQL 16 + Redis 7, bound to `127.0.0.1`
- **Backend:** Fastify, TypeScript, Node 20+, Drizzle, Zod
- **Frontend:** React + Vite + Ant Design + Vite-PWA
- **Channels:** Telegram (HITL), WhatsApp Web (Stacy)
- **Philosophy:** neuro-symbolic — LLMs for intent/vision/language; TypeScript for money, policy, and writes

---

## 8. Agent roster & 12GB VRAM

`qwen2.5:14b` and `qwen2.5vl:7b` **cannot reside together**. Design no flow that assumes they can.

| Agent | Model | VRAM (Q4) | Responsibility |
| :--- | :--- | :--- | :--- |
| **Gwen** | `qwen2.5:14b` | ~9 GB | Router, Pass 1/2, one retry, escalation |
| **Stacy** | Baileys (no extra Chrome) | 0 GB | WhatsApp, allowlist, dead-man’s switch |
| **Ben** | `qwen2.5:14b` / **hard rules** | shares router | Vault SQL, ledger match, GST, XML/CSV/JSON export (`ben_vault.ts`) |
| **Stark** | `qwen2.5vl:7b` | ~6 GB | Vision OCR, per-field confidence |
| **Jarvis** | `deepseek-r1:8b` | ~5 GB | Reconciliation, dispute analysis, hard logic. Read-only (`jarvis_auditor.ts`) |
| **Tom** | **none** — Chrome + fetch | **0 GB** | Search, page fetch, readability extraction (`tom_scout.ts`) |
| **Grey** | `qwen2.5-coder:7b` | ~4.7 GB | Drafts one read-only `SELECT`, never executes it (`grey_coder.ts`) |
| **Phin** | `qwen2.5:14b` at bootstrap; Gemma 12B QAT only at `mixed`+ | ~9 GB / ~8 GB | Long-form, structure, grammar |
| **Ferb** | `qwen2.5:14b` → `gwen-ferb:v2` (1.5B) | ~9 GB / ~2 GB | Hindi Devanagari / Hinglish Latin |
| *(tool)* | `whisper.cpp` small, CPU | 0 GB (~0.5 GB RAM) | Voice notes (`voice_whisper.ts`). No Python |
| *(tool)* | `all-MiniLM-L6-v2` ONNX, CPU | 0 GB (~45 MB RAM) | The **only** embedding model: intent routing + pgvector recall, 384 dims |
| *(tier 0/1)* | regex + `fuse.js` + pgvector | 0 GB | Cascading pre-router (`weak_ai/`, `File 12.md`) |

**Tom has no model on purpose.** Giving the web scout a brain would add a sixth large model to a
12GB card and put an LLM between you and untrusted internet text. Tom fetches and extracts
deterministically; Gwen or Phin does any reasoning, on content clearly marked untrusted.

**Phin does not load Gemma at `bootstrap`.** A fifth distinct large model buys marginal prose
quality and costs another 3–6s swap on every composition. Gemma unlocks at `mixed`.

**Queue:** P1 = WhatsApp, Telegram, chat. P2 = Stark OCR, Grey, Jarvis, batch work. If P2 depth > 3, do not starve P1; defer OCR or document a cloud vision fallback. Never load a second large model to go faster.

**Model-affinity scheduling (required from Phase 7).** Five distinct large models on one 12GB
card means the scheduler, not the model count, decides whether the system feels usable. A naive
FIFO queue that alternates `qwen2.5:14b` and `qwen2.5vl:7b` pays a 3–6s swap on nearly every
job and can spend more time loading weights than inferring.

- The BullMQ worker groups queued jobs by **required model tag** and drains one group before
  swapping, subject to a starvation ceiling (no group waits more than `MODEL_AFFINITY_MAX_WAIT_MS`).
- P1 still preempts P2, but preemption is measured in whole groups where possible.
- `OLLAMA_MAX_LOADED_MODELS=1` at `bootstrap`. Raise it only after measuring with `nvidia-smi`.
- Embeddings never touch the GPU: `all-MiniLM-L6-v2` runs on CPU via ONNX, so Tier-1 recall and
  intent routing cost no VRAM and never trigger a swap.
- Log every swap. If swaps per hour exceeds jobs per hour, the affinity window is too small.

**Windows persistence:** PM2 in a logged-in terminal does not survive reboot. Production = NSSM service `GwenPM2` wrapping `scripts/start-pm2-service.ps1` so Docker Compose is healthy before PM2 starts (`File 01.md` §4). Do not start a second Fastify on the same `PORT`.

---

## 8a. Model tiers, adapters & the Python boundary

Full specification in `File 08.md`. The rules that bind code:

**Python boundary.** Python exists only in `scripts/`, only as offline training tooling. It reads
`model_training_dataset`, writes adapters, and exits. It is never imported by Fastify, never
serves a request, and never mutates `invoices`, `outbox_events`, or Tally. Seeing Python in this
repo is **not** permission to add a Python service, a FastAPI route, or a Python worker.

**Tiers.** Concurrency is phase-gated by the `MODEL_TIER` env var:

| `MODEL_TIER` | Resident | Assume in code |
| :--- | :--- | :--- |
| `bootstrap` | one large model at a time | serial execution, swap latency 3–6s |
| `mixed` | SLMs concurrent, 14B exclusive | 14B jobs drain the SLM queue first |
| `distilled` | router 1.5B + Stark VL-3B + Ferb/Ben ≈ 7GB | P1 and P2 can run in parallel |

Never write code that assumes `distilled`. Read the tier; degrade to serial if unset.

**Adapters.**

- Train only on human-corrected rows. Raw OCR teaches the model its own mistakes.
- Stark needs a **VL** base. `qwen2.5-coder:3b` and `Qwen2.5-3B-Instruct` cannot see images.
- A Modelfile `SYSTEM` block is a persona, not a safety guarantee. Ben still recomputes every
  number regardless of what any adapter claims.
- Promotion requires `scripts/eval_adapter.py`: 100% schema validity, ≥98% exact `totalAmount`,
  and **zero new amount regressions** against the model currently in production. Freeze
  ≥ `GOLDEN_SET_MIN_SAMPLES` non-fixture cases first (`--check` skips Ollama). Fixture
  example rows cannot `--record-promotion`.
- Tags are versioned and pinned in `.env`. Rollback is an env change plus a PM2 restart.

---

## 9. Topology

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         WINDOWS WORKSTATION RUNTIME                         │
│                                                                             │
│   ┌────────────────────────────────┐   ┌────────────────────────────────┐   │
│   │   DOCKER COMPOSE (Isolated)    │   │   NATIVE SERVICES (via PM2)    │   │
│   │                                │   │                                │   │
│   │  • PostgreSQL 16 (Drizzle ORM) │◄─►│  • Fastify Core API (Gwen)     │   │
│   │  • Redis 7 (BullMQ Priority Q) │   │  • Ollama Engine (12GB CUDA)   │   │
│   │  • Local Media Storage Volume  │   │  • Stacy (WhatsApp / Web MCP)  │   │
│   │                                │   │  • Stark (Vision / OCR)        │   │
│   └────────────────────────────────┘   │  • Ben (Vault / Database)      │   │
│                                        │  • Phin (Writer / Editor)      │   │
│                                        │  • Ferb (Hindi / Hinglish)     │   │
│                                        │  • React Ant Design PWA        │   │
│                                        └───────────────┬────────────────┘   │
└────────────────────────────────────────────────────────┼────────────────────┘
                                                         │ Cloudflare Tunnel / HTTPS
                                                         ▼
                                         ┌────────────────────────────────┐
                                         │    TELEGRAM BOT (HITL GATE)    │
                                         │  (Approvals, Photos, Alerts)   │
                                         └────────────────────────────────┘
```

Tally Prime is a **local optional peer** on `127.0.0.1:9000`, not a Docker service and not on the public tunnel.

---

## 10. Monorepo (do not invent other layouts)

```text
gwen-core/
├── CLAUDE.md
├── Architecture.md
├── .cursorrules
├── .cursorignore               # vendor clones under skills/ — not runtime
├── .cursor/
│   ├── rules/gwen-core.mdc
│   ├── rules/gwen-skills.mdc   # when to load which Cursor skill
│   └── skills/                 # Gwen adapters (Cursor auto-discovers these)
├── skills/                     # Generic/vendor templates + clones. Never copy their stack.
├── docker-compose.yml          # pgvector/pgvector:pg16 + redis:7-alpine, both on 127.0.0.1
├── ecosystem.config.cjs
├── pnpm-workspace.yaml         # packages/* only — never skills/
├── package.json
├── tsconfig.base.json
├── .env.example
├── packages/
│   ├── shared/                 # @gwen/shared
│   │   └── src/schemas/
│   │       ├── document.ts      # GSTIN fields, TaxTypeSchema, DocumentTypeSchema, determineTaxType()
│   │       ├── outbox.ts        # Telegram + WhatsApp events ONLY
│   │       ├── policy.ts        # + InboundBurstSchema + ContactPolicy* HTTP (W3 stubs, never OCR totals)
│   │       ├── vault.ts         # queries + FY-partitioned Tally export contracts
│   │       ├── orchestrator.ts  # AgentTaskSchema, hopCount, MAX_DELEGATION_HOPS, nextDelegation()
│   │       ├── telegram.ts      # UserRoleSchema, scoped magic-link JWT (+ jti)
│   │       ├── training.ts      # W15 unverified list + verify (no self-verify)
│   │       ├── ingest_job.ts    # W1 BullMQ progress trace
│   │       ├── gates.ts         # GET /api/gates dashboard
│   │       ├── layout.ts        # File 12 template caps (2 anchors, 3/20 disable)
│   │       ├── metrics.ts       # P1/P2 latency + swap history (admin metrics, not /health)
│   │       ├── composition.ts   # W6 compose request/result + LanguageMode
│   │       ├── chat.ts          # W5 POST /api/chat request/result + progress events
│   │       ├── library.ts       # W17 Bookworm shelf (not an agent)
│   │       ├── list.ts          # GET /api/invoices pagination + GET /api/ledgers
│   │       └── auth.ts          # W16 LoginRequest/Response, LinkTelegram*, SessionMe
│   ├── backend/                # @gwen/backend
│   │   └── src/
│   │       ├── config/env.ts
│   │       ├── db/{client,schema,migrate,seed,seed_admin}.ts
│   │       ├── agents/{gwen_router,stark_vision,ben_vault,stacy_comms,stacy_burst,jarvis_auditor,
│   │       │           tom_scout,tom_chrome,tom_extract,tom_ssrf,grey_coder,phin_writer,ferb_lang,voice_whisper}.ts
│   │       ├── observability/{tracer,routes}.ts  # GET /api/observability/traces + /stats + /metrics (admin)
│   │       ├── memory/{exemplars,vocabulary,trust_score,embeddings,after_approve}.ts
│   │       ├── weak_ai/{rules,embedder,intent_classifier,templates,templates_store,fast_path}.ts
│   │       ├── sql_guard/{parser,allowlist}.ts   # gates Grey's SELECT before Ben runs it
│   │       ├── outbox/{producer,worker}.ts
│   │       ├── queue/{model_affinity,affinity,metrics_ring}.ts  # tag groups + swap history
│   │       ├── telegram/card_templates.ts
│   │       ├── webhooks/{telegram,whatsapp}.ts
│   │       ├── middleware/rbac.ts
│   │       ├── training/w15.ts      # W15 dual-key verify decision (tested; SQL still ne())
│   │       ├── training/golden_set.ts # W8 JSONL inspect for Gates; never calls Ollama
│   │       ├── gates/dashboard.ts   # GET /api/gates counts (admin). Never flips WEAK_AI_ENABLED or TEMPLATE_MATCHING_ENABLED
│   │       ├── compose/w6.ts        # POST /api/compose Phin then Ferb; Ben totals only
│   │       ├── research/w9.ts       # POST /api/research Tom wrap; never writes money
│   │       ├── query/w11.ts         # POST /api/query Grey then Ben readonly
│   │       ├── reconcile/jarvis_turn.ts # POST /api/reconcile; not the W1 ₹0.50 gate
│   │       ├── vault/w7.ts          # POST /api/vault; company_id/state_code ledger scope
│   │       ├── policies/w3.ts       # GET/POST /api/policies; POST /api/policies/:id/delete
│   │       ├── invoices/list.ts     # GET /api/invoices limit/cursor pagination
│   │       ├── invoices/reject_gate.ts # POST /api/invoices/:id/reject pending lock, no Tally
│   │       ├── ingest/{mime_router,pdf_text,spreadsheet,w1_image,wa_inbound,trace}.ts
│   │       ├── library/{w17,ingest,chunker,routes}.ts  # W17 Bookworm shelf; not a 10th agent
│   │       ├── utils/{magic_link,image_preprocessor}.ts  # magic-link 15m + session JWT; sharp
│   │       └── server.ts
│   └── frontend-pwa/           # @gwen/frontend-pwa
│       └── src/{components/{CameraScanner,RecordTable,ApprovalCard,LoginCard},pages/{RecordEditPage,CompositionPage,ChatPage,PoliciesPage,TrainingReviewPage,IngestPage,GatedAnalysisPage,GroundingPage}}
├── scripts/                    # OFFLINE only: init-setup.ps1, train_agent_adapter.py, eval_adapter.py, freeze_golden_set.py, benchmark_agents.ts, fixtures/
├── infra/modelfiles/           # Ollama Modelfiles for distilled agents
├── infra/bin/whisper/          # whisper.cpp CPU CLI + ggml-small.bin (`scripts/vendor_whisper.ps1`)
├── infra/bin/onnx/             # all-MiniLM-L6-v2 ONNX, vendored — never downloaded at runtime
├── infra/init-db/              # entrypoint-only: 01-extensions.sql (vector), 02-readonly-role.sql
├── infra/sql/                  # grant-readonly.sql — re-applied by db:migrate, NOT by the entrypoint
├── adapters/                   # LoRA + GGUF output (git-ignored)
├── data/                       # Training JSONL + golden set (git-ignored)
├── data/whatsapp_auth/         # Baileys useMultiFileAuthState (git-ignored, never in uploads/)
├── uploads/documents/          # ORIGINAL uploads; the normaliser never overwrites these
├── uploads/library/           # W17 original books; never overwritten; never W1 invoices
├── uploads/exemplars/          # Tier-1 handwriting crops — never delete while referenced
├── uploads/voice/              # derived WAV deleted at once; source kept VOICE_RETENTION_DAYS
├── exports/
└── logs/
```

Packages are `@gwen/shared`, `@gwen/backend`, `@gwen/frontend-pwa`. Workspace name: `gwen-core`.

---

## 11. Persistence & HITL (implementation constraints)

**Outbox:** entity write + `outbox_events` in one PostgreSQL transaction. Worker uses exponential backoff. P1 vs P2 as in section 8.

**Dead-letter (`File 13.md` §2).** When `retry_count >= max_retries` the event becomes `failed`,
and *someone must be told* — an approval card that never arrived is indistinguishable from an
invoice nobody got round to, and the 24-hour sweep will expire a real document in silence.

- Write `audit_logs action='OUTBOX_DEAD_LETTER'` **first**, in the same transaction as the status
  change. That record survives even when Telegram is the thing that is down.
- Then alert **directly** via the Telegram Bot API. Never enqueue the alert as an outbox event:
  the condition being reported is *"the outbox cannot deliver messages"*, so an alert delivered
  through the outbox has a good chance of failing for the same reason and joining the same pile.
- Set `alerted_at` only on a successful send. `status='failed' AND alerted_at IS NULL` is the
  backlog of events nobody was ever told about, and `/health` exposes it as a counter.
- No customer phone number in the alert body. The entity id is enough to find it in the PWA.
- `locked_at` is a lease. A worker that dies mid-event strands a row in `processing` — neither
  `queued` nor `failed`, so nothing retries it and nothing alerts. Reclaim past
  `OUTBOX_LEASE_TIMEOUT_MS` with `retry_count + 1`, so a poison event still reaches the
  dead-letter path instead of looping forever.

**Boot pre-flight (`File 13.md` §6).** `/health` returning `{status:'ok'}` is not a liveness ping.
Fastify `onReady` fails hard on Postgres, Redis, pending migrations, and a missing `vector`
extension. If `DATABASE_URL_READONLY` is set, `gwen_readonly` is fatal until a write **fails** and
the W11 allowlist is readable while `users` / `outbox_events` / `intent_embeddings` /
`ledger_embeddings` are not. Loud (alert, keep serving): `getWebhookInfo` URL mismatch, a recent
`last_error_date`, unreachable Ollama or a missing pinned tag, missing whisper.cpp / ggml files,
and an empty ONNX dir when `WEAK_AI_ENABLED`. `/health` reports per-dependency status, P1 and P2
queue depth, and `outbox_events` where `status='failed' AND alerted_at IS NULL`. A running
process with `status:'degraded'` is still the live API — do not start a second instance.
`BOOT_CHECK_TELEGRAM_WEBHOOK` and `BOOT_CHECK_OLLAMA` (default true) gate the loud network probes.

Two additions to that pre-flight:

- **Verify `gwen_readonly`'s reads, in both directions.** A failed write proves it cannot mutate;
  it proves nothing about what it can see. A role that can read *nothing* also passes that test,
  and Grey then fails at runtime on a question the allowlist was meant to answer. Assert that
  every table on the W11 allowlist is readable **and** that `users`, `outbox_events`,
  `intent_embeddings`, and `ledger_embeddings` are not.
- **Compare clocks.** `SELECT now()` against `Date.now()`; warn loudly past ~2s of skew.

**`gwen_readonly` grants are a migration step, not a default.** `infra/init-db/` runs only on an
empty data directory, which is precisely when Drizzle's tables do not exist. `db:migrate`
therefore re-applies `infra/sql/grant-readonly.sql` after every migration. Never substitute
`ALTER DEFAULT PRIVILEGES ... GRANT SELECT ON TABLES`: that converts the allowlist into a
default-open policy, silently granting SELECT on every future table — including the four named
above — and leaves `sql_guard`'s AST check as the only barrier between Grey and the password
hashes.

**WhatsApp session state.** Baileys `useMultiFileAuthState` writes to `data/whatsapp_auth/`,
git-ignored, never under `uploads/` and never inside a PM2 watch path (`watch: false` on all
apps, `File 01.md`). A torn write during key rotation costs a QR re-scan, which the 60-second
dead-man's switch already surfaces — so this is an availability concern, not a data-loss one.

**Telegram cards:** `[✅ Approve]` `[❌ Reject]` `[✏️ Edit in PWA]`. Approve must **not** enqueue Tally.

**RBAC:** `clerk` — upload + edit own `pending` only. `admin` — approve, reject, export, policies, ledgers.
Enforced by `middleware/rbac.ts`, not by convention:

- `requireRole('admin')` on `/api/invoices/export-tally`, `/api/invoices/:id/reject`, `/api/gates`, `/api/training/*`, `/api/query`, `/api/reconcile`, `GET`/`POST /api/policies`, `POST /api/policies/:id/delete`, `GET /api/ledgers`, `GET`/`POST /api/library/documents`, `GET /api/library/documents/:id`, `GET /api/library/documents/:id/file`, `POST /api/library/ask`, `GET /api/observability/traces`, `GET /api/observability/traces/:traceId`, `GET /api/observability/stats`, and `GET /api/observability/metrics`.
- `POST /api/research`, `POST /api/compose`, and `POST /api/vault` are `requireRole('admin', 'clerk')`. Clerks on vault may only run `INVOICE_STATUS` for their own rows.
- `POST /api/chat` is `requireRole('admin', 'clerk')`. Grey, Jarvis, and W17 library hops inside it stay admin-only. Compound turns emit `progress[]` and are capped at 3 hops. PWA `/chat` is not WhatsApp and not Tally.
- `GET /api/ledgers` is `requireRole('admin')` and filters `knowledge_ledgers` by `company_id` / `state_code`. PWA Grounding Ledgers tab reads this.
- `GET /api/invoices` paginates (`limit` default 20, max 100; `offset` or `cursor`). Clerks remain scoped to `createdByUserId`.
- `GET /api/invoices/:id/ledger-suggestions` is `requireRole('admin', 'clerk')` + `requireInvoiceScope()`. Display only; never auto-applies a ledger.
- `GET /api/ingest/jobs/:jobId` is `requireRole('admin', 'clerk')`; a clerk may only read jobs whose `createdByUserId` is their `sub`.
- `requireInvoiceScope()` on every `/api/invoices/:id/*` route.
- `verifyTelegramActor()` before any status change from a Telegram callback.
- Role and `is_active` are re-read from `users` on each guarded call — a 15-minute token
  outlives a deactivation, so the claim alone is not trusted.

**Backups:** `scripts/backup_db.ps1` nightly (`pg_dump -Fc` + `uploads/` archive, 14-day
rotation, offsite copy). `scripts/restore_db.ps1 -Verify` quarterly. A backup that has never
been restored is not a backup.

**Training data:** only human-corrected fields:

```json
{
  "image_path": "./uploads/documents/doc_102.jpg",
  "model_raw_output": { "vendor": "Shrma Logstcs", "amount": 4000 },
  "human_corrected_output": { "vendor": "Sharma Logistics", "amount": 4500 },
  "field_differences": { "vendor": "Sharma Logistics", "amount": 4500 }
}
```

---

## 12. Database (Drizzle) — do not invent tables

| Table | Purpose | Notes |
| :--- | :--- | :--- |
| `users` | RBAC identities | `email`, `password_hash` (argon2id), `telegram_user_id`, `role` (`admin`/`clerk`), `is_active` |
| `invoices` | Bills / vouchers | `source`, `image_path`, `vendor_name`, `vendor_gstin`, `buyer_gstin`, `tax_type`, `total_amount` (**Ben’s** amount), `overall_confidence`, `extracted_data` JSONB, `status`, `created_by_user_id`, `export_batch_id`, `financial_year`, `voucher_number`, `expires_at` |
| `export_batches` | Manual Tally sync audit trail | **One row per emitted document, i.e. per FY.** `group_id` (ties one Sync Batch tap together), `financial_year`, `mode` (`direct`/`download`), `target_format`, `status`, `voucher_count`, `total_amount`, `skipped_existing`, `tally_response`, `file_path` (null for `direct`) |
| `outbox_events` | Dispatch | `queued` / `processing` / `completed` / `failed`; `retry_count`; `next_retry_at`; `failed_at`, `alerted_at`, `locked_at` (dead-letter + crash lease) |
| `contact_policies` | Stacy | `AUTO_REPLY` / `HITL_APPROVAL` / `INSTANT_ALERT` / `IGNORED` + `allowed_topics` |
| `knowledge_ledgers` | Ben ground-truth cache | `guid`, `name`, `parent_group`, `company_id` (Tally company key, **not** a users/invoices tenant), `state_code` (GST 2-digit, nullable), `closing_balance`, `is_debit`, `last_synced_at`. Unique `(company_id, guid)` plus unique `guid` so `ledger_aliases` can FK `guid` |
| `ledger_aliases` | Human-confirmed vendor-name → ledger mappings | `raw_vendor_name` (unique, normalised), `ledger_guid` (**not** the ledger name — names are what change), `verified_by_user_id`. Checked by **exact match before** `fuse.js`, never as a threshold tweak |
| `model_training_dataset` | LoRA pairs | only human diffs; `edited_by_user_id`, `verified_by_user_id`, `is_verified_for_training` (default **false** for every role) |
| `voucher_sequences` | Per-(FY, prefix) voucher counters | A locked table row, **not** a Postgres `SEQUENCE` — sequences do not roll back and would gap the series |
| `audit_logs` | Escalations | `action`, `actor`, `entity_id`, `metadata` |
| `visual_exemplars` | Tier-1 handwriting crops for Stark | `vendor_name`, `crop_image_path`, `verified_field`, `verified_value`. Cleanup jobs must exclude these paths |
| `custom_vocabulary` | Whisper `initial_prompt` terms | `term`, `category`, `frequency_count`. Selected and capped per request |
| `contact_trust_scores` | Gwen autonomy tracking | `unmodified_approvals`, `human_rejections`, `current_trust_score`. Suggests only |
| `ledger_embeddings` | pgvector recall for Ben/Grey | `vector(384)` from `all-MiniLM-L6-v2`; suggestion source only |
| `linguistic_preferences` | Ferb phrasing glossary (File 11) | `script` (`DEVANAGARI`/`LATIN`), `original_phrase`, `preferred_phrase`, `verified_by_user_id`. Cap **5 pairs per request** (section 6a). Wording only — never a number, date, GST treatment, or ledger name. Not a vendor-keyed JSONB blob |
| `web_fetch_cache` | Tom retrieval cache | `url`, `content`, `fetched_at`, `expires_at`. Never a source of financial truth |
| `layout_templates` | Learned document layouts | Aims Stark or reads a PDF text layer. `is_active` false until proven; auto-disables on failures |
| `intent_embeddings` | CPU intent router | `vector(384)` + HNSW. `is_financial` defaults **true**; `is_active` defaults false |
| `weak_ai_decisions` | Shadow-mode routing evidence | Stores an input **hash**, never the message body |
| `library_documents` | W17 book copy | original path under `uploads/library/`, sha256, status `queued\|processing\|ready\|failed`, deterministic `learning_card`. Never an invoice |
| `library_chunks` | W17 learning copy | page-mapped text + `vector(384)` MiniLM. Off the Grey allowlist. Never mixed into `ledger_embeddings` |

New columns/tables require a Drizzle migration (`db:generate` then `db:migrate`) and a Zod update in `@gwen/shared` when the shape is shared.

---

## 13. Commands

```bash
docker compose up -d
pnpm install
pnpm --filter @gwen/backend db:migrate
pnpm --filter @gwen/backend db:seed
pnpm --filter @gwen/backend db:seed
# or only the admin row: pnpm --filter @gwen/backend db:seed-admin
pnpm --filter @gwen/backend test   # W15 dual-key + Zod contracts (node:test)
pnpm -r run typecheck
pnpm exec tsx scripts/benchmark_agents.ts   # offline routing / Ben GST / Grey SQL / optional Ollama tokens/sec
pnpm dev:backend      # :3000
pnpm dev:worker
pnpm dev:pwa          # :5173
```

```powershell
pm2 start ecosystem.config.cjs
pm2 logs gwen-backend
pm2 logs gwen-outbox-worker
```

Schema change in `packages/backend/src/db/schema.ts`:

```bash
pnpm --filter @gwen/backend db:generate
pnpm --filter @gwen/backend db:migrate
```

```powershell
.\scripts\backup_db.ps1                                  # nightly, via Task Scheduler
.\scripts\restore_db.ps1 -Verify -DumpFile <path>         # quarterly drill
```

Infra names: `gwen-postgres`, `gwen-redis`, DB `gwen_erp`, user `gwen_admin`. Do not resurrect identifiers from a previous project.

**`.ps1` files must be pure ASCII.** Windows PowerShell 5.1 reads a BOM-less UTF-8 script as
cp1252, where an em dash's trailing byte becomes a smart quote and silently terminates a string
early. Use `-` and `'`, write `Rs.` rather than `₹`, and verify with
`[System.Management.Automation.Language.Parser]::ParseFile(...)` before committing.

---

## 14. Definition of done (every change)

A change is not done unless:

1. It maps to a named workflow in section 3 **or** this file was updated to add one.
2. Shared payloads live in `@gwen/shared` and are parsed at the trust boundary (`safeParse` / `parse`).
3. No LLM performs arithmetic or policy.
4. No new path writes Tally except W2.
5. No new path sends WhatsApp except W3 policy evaluation.
6. Composition (W6) does not invent numbers; queries (W7) are read-only.
7. Invoice status transitions match section 5.
8. Secrets and model tags still go through `env.ts`.
9. You did not add a model, agent, or Docker service silently.
10. No adapter was promoted without the W8 eval gate, and no Python entered the runtime path.
11. Every mutating route has an explicit `requireRole(...)`, except `POST /api/auth/login`
    (W16 — the authenticator itself). Invoice item routes also have `requireInvoiceScope()`.
12. Grey's SQL passed `sql_guard` before Ben executed it, on the read-only role.
13. Tom's output is marked untrusted, carries a URL and a fetch time, and set no financial field.
14. No Tier-1 mechanism exceeded its cap in section 6a, and no trust score promoted a policy
    without a human tap.
15. The weak-AI cascade produced a route, not an answer; `contact_policies` still ran first; no
    financial figure auto-sent; k-NN ran in pgvector, not in Node.
16. Stark received a normalised image and the original upload is untouched; a permanently failed
    outbox event alerted a human directly; a voucher number was allocated once from the invoice
    date; every string in Tally XML was escaped; no training row was self-verified.
17. `.cursorrules`, `.cursor/rules/gwen-core.mdc`, and `.cursor/rules/gwen-skills.mdc` still
    mirror this file. A matching `.cursor/skills/` adapter was read when the change used a
    `skills/` pattern.
18. A digital PDF or spreadsheet used `pdfjs-dist` / `exceljs` (not VL); GST rate came from the
    line (not an 18% constant); Ferb preserved every numeral and ₹ amount from its Ben input;
    Whisper's `--prompt` was sender-scoped and ≤200 tokens (`File 14.md`); ffmpeg/whisper were
    spawned with timeouts, never `detached`, and tree-killed on hang or shutdown; a W3 burst
    forked documents to W1 as stubs and did **not** wait for OCR; W14 k-NN used
    `SET LOCAL statement_timeout`; `skills/` vendor trees were excluded from the pnpm workspace
    and from TypeScript/indexer include paths (`File 02.md`).
19. The delegation budget was a parsed field, not a convention: `hopCount` rode inside
    `AgentTaskSchema`, only `gwen_router.ts` incremented it, and hitting `MAX_DELEGATION_HOPS`
    escalated rather than returning a truncated chain as an answer.
20. Intake routed on magic bytes (`file-type`), not on an extension or a `Content-Type`; a PDF
    took the CPU lane only above `PDF_TEXT_MIN_CHARS_PER_PAGE`; page count was capped.
21. `documentType` was read from the page, not inferred from zero tax **and not defaulted** —
    a fabricated `TAX_INVOICE` at `confidence: 1.0` recreates the ITC misfiling it prevents, on
    exactly the documents where extraction was weakest; `taxRate` distinguished `null` from `0`;
    an export batch spanning two financial years produced two XML documents.
22. `gwen_readonly` grants were re-applied by `db:migrate` from `infra/sql/grant-readonly.sql`,
    and no `ALTER DEFAULT PRIVILEGES` was introduced.
23. A PWA save guarded on `updated_at`; expiry, retry, and lease timestamps came from Postgres
    `now()` rather than Node's clock.
24. Money shown to a human went through `formatInr()`, not `` `₹${n.toFixed(2)}` `` — the latter
    drops Indian digit grouping entirely. `.toFixed(2)` is still correct inside Tally XML
    `<AMOUNT>`, which takes a plain decimal; do not conflate the two.

If a user request would violate sections 2–5, **refuse the shortcut**, explain which rule blocks it, and offer the legal workflow.
