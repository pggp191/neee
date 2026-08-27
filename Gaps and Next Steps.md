# Gwen — Gaps, Contradictions & Next Steps

Audit of `CLAUDE.md`, `Architecture.md`, `File 01`–`File 09`.
Ranked by whether it **blocks correctness** (P0), **blocks a stated feature** (P1), or is
**hardening** (P2). Each item names the file to change.

- **Audited:** 2026-08-25
- **P0 patches applied:** 2026-08-26
- **16-point subtle-invariant audit applied:** 2026-08-26 (item 21 below)

---

## Resolved — P0 patch round (2026-08-26)

All four P0 items are closed. Two P1 items and one P2 item were folded in because the same
files were already open.

### 1. GSTIN fields — RESOLVED

`document.ts` now carries `GSTIN_REGEX`, `GstinFieldSchema`, `vendorGstin`, `buyerGstin`, and
observed `cgstAmount` / `sgstAmount` / `igstAmount`, plus a pure `determineTaxType()` helper.
`invoices` gained `vendor_gstin`, `vendor_gstin_confidence`, `buyer_gstin`, and a
`tax_type` enum column.

**One decision changed from the original recommendation.** This document previously proposed
defaulting a missing GSTIN to intra-state and flagging for HITL. That was rejected: a default
that is right most of the time is worse than no default, because the flag gets cleared by a
tired human who trusts the pre-filled value. `determineTaxType()` returns `UNKNOWN`, which
fails Pass 2 outright. A human must pick the treatment; nothing is pre-selected.

### 2. `TALLY_SYNC_VOUCHER` in the outbox — RESOLVED

Both Tally members are gone from `OutboxEventTypeSchema`. `TallySyncVoucherPayloadSchema` moved
to the new `vault.ts` (a manual-export contract, not a dispatchable event) and gained a
`voucherKey` field for the pre-flight idempotency check. `File 02.md`, `.cursorrules`,
`CLAUDE.md`, and `Architecture.md` all carry a note explaining why, so a future reader does not
"helpfully" re-add them.

### 3. No `users` table — RESOLVED

`users` exists with `email`, `passwordHash`, `fullName`, `telegramUserId`, `role`, `isActive`.
`invoices.created_by_user_id` scopes clerks to their own scans.
`MagicLinkJwtPayloadSchema.role` is now `UserRoleSchema` rather than `z.literal('admin')`, since
clerks receive links too.

`packages/backend/src/middleware/rbac.ts` provides the enforcement. Three notes on its design:

- `requireRole(...roles)` takes an allowlist, not a single role. A single-role signature with
  an `allowedRole === 'admin'` check silently lets **every authenticated caller** through
  `requireRole('clerk')`.
- It re-reads `role` and `is_active` from `users` on each call. A 15-minute token outlives a
  deactivation, so the JWT claim alone is not authoritative.
- `requireInvoiceScope()` is separate and mandatory on `/api/invoices/:id/*`. Without it a
  token carrying `targetInvoiceId` still works against every other invoice, which makes a
  clerk's edit link a master key.

### 4. Telegram approval identity — RESOLVED

`verifyTelegramActor()` checks the webhook secret **and** resolves `callback_query.from.id`
against an active `users` row. The old `chat_id === TELEGRAM_ADMIN_CHAT_ID` check was not
sufficient: in a group chat every member shares that id, so any member could approve a payable.

Two related bugs fixed in the same handler:

- The secret check was gated on `NODE_ENV === 'production'`. It is now unconditional — a
  dev-only bypass becomes a production hole the moment the env var is set wrong.
- Status updates now carry `AND status = 'pending'` in the WHERE clause, so a stale card tapped
  twice cannot resurrect an expired or already-exported invoice. Reject now writes an audit row
  too; previously only Approve did.

### 6. Export batch record — RESOLVED (was P1)

`export_batches` added with `mode`, `voucher_count`, `total_amount`, `skipped_existing`,
`tally_response`, plus `invoices.export_batch_id`.

### 7. HSN code — RESOLVED (was P1)

`hsnCode` added to `LineItemSchema`.

### 5. The 24-hour expiry sweep — RESOLVED (was P1)

`File 04.md` `processOutboxBatch()` now flips `pending` rows with `expires_at <= NOW()` to
`expired`, compares against Postgres `now()` (not Node's clock), and writes one
`audit_logs` row per sweep (`INVOICE_EXPIRY_SWEEP`).

### 19. RESOLVED — operational hardening round (`File 13`, 2026-08-26)

Six safeguards were specified and wired into the phases that own them (see `roadmap.md` build
order — none of these is a late phase):

| Item | Resolution |
| :--- | :--- |
| Stark OOM on 4K photos | `utils/image_preprocessor.ts` (sharp). Returns a **buffer**, never overwrites the original. Resolution became the *retry dimension* rather than a fixed ceiling, so a squeezed handwritten digit gets a second look at 2560px before a human is bothered |
| Silent outbox drops | `audit_logs` first, then a **direct** Telegram alert — not an outbox event, since the condition being reported is that the outbox cannot deliver. Plus `locked_at` to reclaim rows stranded in `processing` by a worker crash |
| WhatsApp inbound flood | Burst **coalescing** into one Gwen turn, not message rationing. `IGNORED` drops before any budget; `INSTANT_ALERT` bypasses the limiter |
| Training-data poisoning | `is_verified_for_training` false for **every** role; verifying needs an admin who is not the editor. Exporter and `MIN_TRAINING_SAMPLES` count verified rows only |
| Indian FY numbering | `resolveFinancialYear()` from the **invoice** date; number allocated once from a locked `voucher_sequences` row and reused. `<VOUCHERKEY>` still carries the UUID |
| Stale tunnel / no boot checks | `onReady` pre-flight, fatal vs loud. Supersedes part of item 14 |

Also fixed in the same round: the `postgres:16-alpine` versus `pgvector/pgvector:pg16`
contradiction (a real `docker-compose.yml` now exists at the repo root, which it did not before),
the missing `<VOUCHERKEY>` in `File 05.md`'s XML sample, and unescaped OCR-derived strings
interpolated into that XML.

**Two audit items were rejected as regressions.** A substring blocklist for Grey's tables is
weaker than the allowlist `File 10.md` already specifies — a table added next year would be
readable by default — and PostgreSQL has no `DENY` statement to grant. Immediate `fs.unlink` of
voice notes was replaced by a split policy: the derived WAV goes at once, the source OGG is kept
`VOICE_RETENTION_DAYS`, because a disputed transcript needs the audio as evidence.

### 20. Process lifecycle, burst stubs, Grey CPU budget, indexer isolation — RESOLVED (2026-08-26)

Written into `CLAUDE.md` W3/W10/W11/W14 before any `pnpm-workspace.yaml` scaffold:

| Collision | Law |
| :--- | :--- |
| Text vs OCR race | Burst window waits for the **file**, not Stark. Documents are `InboundBurstSchema` stubs; W1 HITL is later. Voice transcribes or times out **before** the Gwen turn |
| Orphan `whisper.cpp` / hung ffmpeg | `execFile` timeouts, never `detached`, PID set, Windows `taskkill /T /F`, PM2 `kill_timeout: 8000` |
| Grey cartesian / HNSW | `gwen_readonly` `statement_timeout = 5s`; reject `CROSS JOIN`; embedding tables off the W11 allowlist; W14 k-NN `SET LOCAL` + `LIMIT 2` |
| `skills/` vendor bloat | `pnpm-workspace.yaml` is `packages/*` only; `tsconfig` exclude + `.cursorignore` in `File 02.md` / Prompt 1 |

### 21. Subtle invariants & edge cases — RESOLVED (16-point audit, 2026-08-26)

A targeted audit of subprocess isolation, media ingestion, orchestration state, Indian
accounting edge cases, and host DR. Six checkpoints were already covered, **two proposed fixes
were rejected as regressions**, and eight were real gaps now closed in the contracts.

#### Rejected — the proposal was weaker than what already exists

| Proposal | Why it was refused |
| :--- | :--- |
| `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO gwen_readonly` | Converts an allowlist into a default-open policy. Every future migration would silently grant SELECT on whatever it creates — including `users` (`password_hash`), `outbox_events`, and the two embedding tables that are deliberately off the W11 allowlist — leaving `sql_guard`'s AST walk as the only barrier. The underlying risk was real, so the fix went the other way: `infra/sql/grant-readonly.sql`, re-applied by `db:migrate`, restating the allowlist in full and revoking the four forbidden tables every time |
| Boot-only sweep resetting `processing` rows to `queued` | `File 13.md` §2 already specifies a **continuous** lease at `OUTBOX_LEASE_TIMEOUT_MS`, and critically resets with `retry_count + 1`. The proposal dropped the increment, which lets a poison event loop forever — the exact failure the lease exists to prevent. A boot-only sweep also never fires for a worker that is hung rather than dead |

#### Already covered — no change needed

`whisper.cpp` argv isolation (`File 10.md` §5; note the spec uses `--output-json` for
per-segment confidence and a 60 s budget, where ffmpeg's is 15 s). ONNX offline enclosure
(`File 12.md`: `allowRemoteModels = false`, `localModelPath`, `numThreads = 1`). sharp's
decompression guard (`File 13.md` §1 keeps the 268 MP default the proposal restated).
`restore_db.ps1` (exists, restores to a scratch database and drops it).

#### Closed in this round

| Gap | Resolution |
| :--- | :--- |
| **Hop cap was prose in four files and a field in none** — the most safety-critical payload was the only one without a Zod contract, contradicting `CLAUDE.md` §1 step 3 | New `schemas/orchestrator.ts` (renamed from `agent.ts` in §22): `AgentTaskSchema` carries `hopCount`, `nextDelegation()` is the only way to advance, `AgentTaskResultSchema.suggestedNext` is `z.never()`. Cap breach escalates rather than returning a truncated chain |
| **Bill of Supply misfiled as a taxable purchase** — a composition/exempt vendor has a valid GSTIN and zero tax, so `subtotal === total` and the ₹0.50 rule passes cleanly. Arithmetic structurally cannot catch this | `DocumentTypeSchema` (`TAX_INVOICE` / `BILL_OF_SUPPLY` / `UNKNOWN`) read from the page, plus `isZeroTaxAcceptable()`. Zero tax on a `TAX_INVOICE` is HITL |
| **`taxRate` was `.optional()`** so "Stark could not read it" and "genuinely 0%" were the same absent value | Now nullable, not optional: `null` = not found → HITL, `0` = read as zero |
| **Export could merge two FYs into one XML** — `financial_year` was on `invoices` but absent from both export schemas. Tally imports into whichever company/year is active | `ExportBatchPartitionSchema`; the exporter partitions by FY and emits one document per year. Length > 1 is normal in April |
| **No `ledger_aliases`** — a vendor renamed in Tally drops below `FUSE_LEDGER_THRESHOLD` permanently | Table added; exact match consulted **before** `fuse.js`. Admin-only and audited, since a wrong alias misroutes every future invoice from that vendor |
| **MIME detection named nowhere** — both `File 13.md` §1 and `File 14.md` §2 say "detected MIME type, never the extension" without naming a detector, while every other dependency is named to the package | `file-type` recorded in `CLAUDE.md` §6b. Declared-vs-detected mismatch is an `audit_logs` row |
| **"Text layer non-empty" is not "born-digital"** — a scanner stamp or page number makes a scan look digital | Per-page floor `PDF_TEXT_MIN_CHARS_PER_PAGE` (start at 50). Also `PDF_MAX_PAGES`: sharp's bomb guard is per **image**, and a scanned PDF yields one image per page |
| **Clock skew between Node and Postgres** — Postgres runs in Docker/WSL2, Fastify runs natively on Windows, and a workstation that sleeps resumes with them apart | `expires_at`, `next_retry_at`, and `locked_at` are written **and** compared from Postgres `now()`, which removes the class of bug rather than detecting it. A skew check joins the `File 13.md` §6 pre-flight for JWT `exp`, which genuinely spans both clocks |
| **`restore_db.ps1` verified 8 tables while the schema had 17** — a dump missing `voucher_sequences` passed clean, and that is the one table where loss is unrecoverable (a stale counter re-issues numbers that already exist in Tally) | Replaced the hardcoded list with a live-vs-restored table diff, snapshotted **before** `pg_restore` runs so `-Force` does not compare the restore against itself. Plus a `vector` extension check and a guard against verifying an empty database |
| **Magic-link replay** | `jti` is now mandatory in `MagicLinkJwtPayloadSchema` — free to add now, a flag day later. Redis revocation deferred until there is a second admin, since `AND status = 'pending'` already makes a replayed Approve a no-op. Revoke on first **mutation**, never first view: Telegram's link preview crawler would otherwise burn the token before the human taps it |
| **`gwen_readonly` reads never verified** — `File 13.md` §6 proved it cannot write, which a role that can read nothing also passes | Pre-flight now asserts both directions: every W11 allowlist table readable, the four forbidden tables not |
| **WhatsApp auth state had no home** | `data/whatsapp_auth/`, git-ignored, never under `uploads/`, never in a PM2 watch path. A torn write costs a QR re-scan, which the 60 s dead-man's switch already surfaces |

#### One item reframed rather than adopted

Optimistic concurrency (`updated_at` in the `WHERE`) was proposed for a PWA-vs-Stacy collision.
That collision cannot occur as specified: W3 forks documents to W1 as stubs and `invoices.id` is
allocated in W1 after Ben, so Stacy never writes an invoice row. The collision that *can* happen
is the **24-hour expiry sweep** flipping a row to `expired` while an admin is mid-edit — which
also makes this a second reason to close item 5 below. The guard is now required on PWA saves.

### 10. Backup and restore — RESOLVED (was P2)

`scripts/backup_db.ps1` and `scripts/restore_db.ps1`.

The originally proposed one-liner `docker exec -t ... pg_dump | gzip > $file` would have
produced **silently corrupt backups on Windows** — the worst possible failure mode, since it
reports success and only fails when you need it. Four separate reasons:

1. `gzip` is not present on stock Windows.
2. In Windows PowerShell 5.1, `>` writes UTF-16LE, corrupting the dump bytes.
3. `docker exec -t` allocates a TTY, which mangles binary stream output.
4. `$LASTEXITCODE` after a pipeline reflects the last command, so a failed `pg_dump` piped into
   a successful `gzip` reports exit 0.

The script instead uses `pg_dump -Fc` (custom format, already compressed) written inside the
container, then `docker cp`. It checks each step's exit code, rejects implausibly small dumps,
also archives `uploads/`, and warns when backups sit on the same physical drive as the project.

`restore_db.ps1 -Verify` restores into a scratch database, counts rows in all eight tables, and
drops it. Run it quarterly — an untested backup is not a backup.

---

## P1 — Blocks a stated feature. Still open.

### 8. `knowledge_ledgers` has no company or state scope — RESOLVED (Track 2, 2026-08-27)

`company_id` (Tally company identifier, default `DEFAULT`) and `state_code` (GST 2-digit, nullable) are on `knowledge_ledgers`. Unique `(company_id, guid)` plus unique `guid` so `ledger_aliases.ledger_guid` can keep its FK. This is **not** `company_id` tenancy on `users` / `invoices`. `GET /api/ledgers` and W7 `LEDGER_BALANCE` filter on both columns. A Tally GUID that collides across companies must be namespaced at ingest.

### 9. Golden set does not exist yet

`File 08.md` gates every model promotion on `data/golden_set.jsonl`, and nothing creates it.
This should be built during Phase 2, not when you first want to distil.

**Fix:** as soon as OCR runs, set aside ~50 hand-verified invoices spanning handwritten,
printed, faded thermal, and multi-page. Freeze them and exclude them from training exports.

### 17. Phase 7–8 prerequisites not yet built (new, created by the 9-agent expansion)

`File 10` and `File 11` specify Jarvis, Tom, Grey, Whisper, and two-tier learning. Four
prerequisites must exist before any of that code is written, and each is a hard gate:

| Prerequisite | Blocks | Why it cannot come second |
| :--- | :--- | :--- |
| `sql_guard/parser.ts` + `gwen_readonly` role | Grey | An unguarded Grey is a different, unsafe system, not an early version of a safe one |
| `queue/model_affinity.ts` | Jarvis, Grey | These take the card from three large models to five; naive FIFO will thrash |
| `pgvector/pgvector:pg16` image swap | Tier-1 recall | Changing the Postgres image after data exists is a migration, not a config edit |
| Bounding boxes in Stark's output | Visual exemplars | You cannot crop a field you never localised |

Also note: the trust-score table should start recording during Phase 3, long before W13 is
enabled. Shipping the measurement early costs nothing and means the threshold of 20 can be
validated against real traffic instead of guessed.

### 18. Weak-AI cascade cannot be calibrated before the slow path works (new, from `File 12`)

The cascade's thresholds (0.90 confidence, 0.08 margin) are starting points copied from the
proposal, not measurements. They cannot be validated until there is a correct slow path to
compare against, which is the entire reason Phase 9 is last.

Three specific things to watch when it is built:

| Risk | Why it bites | Mitigation already specified |
| :--- | :--- | :--- |
| Cosine similarity is generous on short business phrases | *"what's my balance"* and *"what's my order status"* sit closer than intuition suggests, so top-1 alone mis-routes confidently | Margin gate: top-1 − top-2 ≥ 0.08, else escalate |
| A template silently drifts | A vendor adds a line item and yesterday's `totalAmountBox` now covers a subtotal | Ben's recompute + ₹0.50 rule catches it; `failure_count` ≥ 3 in 20 auto-disables the template |
| ONNX weights fetched from a CDN at boot | Backend fails to start on a fresh or offline machine | `allowRemoteModels = false`, model vendored into `infra/bin/onnx/` |

**Specified in `File 14.md` (2026-08-26).** Digital PDFs use `pdfjs-dist` (text layer, 0 VRAM);
scanned PDFs yield an embedded page image then `sharp` + Stark VL; `.xlsx` / `.csv` use
`exceljs` / `csv-parse`. Tesseract remains rejected on the handwriting path. The remaining
question is empirical: once the golden set (item 9) exists, measure the digital-PDF vs
photograph split. If most invoices are photographs, Tier 1D ROI crops stay low-value; if most
are digital PDFs, the CPU lane is the bigger win and should ship in Phase 2 with Stark.

### 16. No auth routes or seed admin — RESOLVED (W16, 2026-08-26)

`POST /api/auth/login` (argon2id + `signSessionJwt`), `POST /api/auth/link-telegram`,
`db:seed` / `db:seed-admin` from `SEED_ADMIN_*` (placeholders refused), PWA `LoginCard`,
and W15 `TrainingReviewPage` for admins. Magic-link Edit in PWA is unchanged (15m +
`targetInvoiceId`). Do not run seed until `SEED_ADMIN_PASSWORD` and a numeric
`SEED_ADMIN_TELEGRAM_ID` are set.

---

## P2 — Hardening.

### 11. No health, metrics, or queue-depth visibility — PARTLY RESOLVED by `File 13` §6

`Important notes we miss.md` (since deleted — see §23) said to defer OCR when queue depth exceeds
3, but nothing exposed the depth. That rule now lives in `CLAUDE.md` §8. `File 13` §6 specifies
`GET /health` with per-dependency status (Postgres, Redis,
Ollama, WhatsApp session), P1/P2 queue depth, and the count of `outbox_events` where
`status='failed' AND alerted_at IS NULL`.

**Still open:** `GET /metrics` with *history* — P1/P2 latency over time and a model-swap counter.
`File 13`'s checks answer "is it broken now"; nothing yet answers "is it getting worse", which is
what the affinity-window tuning in `CLAUDE.md` §8 actually needs.

### 12. No test strategy for the money path

`skills/testing-strategy` exists but no file specifies tests. The GST split, round-off, and
XML generation in `ben_vault.ts` are pure functions — the easiest and highest-value unit tests
in the codebase. Add a fixture set of ~20 invoices with hand-computed expected totals covering
intra-state, inter-state, mixed rates, and 50-paisa boundaries. `determineTaxType()` is now
also a pure function and should be in this set, including the `UNKNOWN` paths.

### 13. `Important notes we miss.md` is stale — RESOLVED (deleted 2026-08-26)

Its "files to update" section listed patches that had already been applied, and it still
referenced `LedgerTable.tsx` and `invoice.ts`. The earlier plan was to rename it to
`Scaling Notes.md` and keep sections 1–7. On review, those seven bottleneck analyses were
already carried in `CLAUDE.md` in more precise form — §8 (VRAM and model affinity), §2/W2
(Tally idempotency), §6 (GST and 50-paisa rounding), W3 (WhatsApp session drops), §8 (Windows
persistence via NSSM), W15 (training data quality), §11 (RBAC) — so keeping a second copy
created a file that could drift from law without anyone noticing. Deleted instead. §23 records
the check that nothing unique was lost.

### 14. Cloudflare tunnel exposure is undefined — PARTLY RESOLVED by `File 13` §6

A boot-time `getWebhookInfo` check now detects a stale tunnel URL, a recent `last_error_date`, and
a high `pending_update_count`, which was the failure that actually bites: Telegram posting
approvals into the void while the bot and the backend both look healthy. Still open, and it is
the original point:

The topology shows a public tunnel to the Telegram webhook and the PWA. No file states which
routes are public. The tunnel must expose **only** `/webhooks/telegram` and the PWA static
bundle — never `/api/invoices/export-tally`, never Drizzle Studio, never Ollama on 11434.

### 15. Windows service persistence is mentioned but not specified

`CLAUDE.md` §8 says use NSSM. No file contains the actual commands, service names, or start
order (Docker must be healthy before PM2 starts the backend). Add this to `File 01.md`.

---

## 22. Contract-shape proposals reviewed and partly rejected — 2026-08-26

A follow-up specification proposed concrete Zod and Drizzle shapes for the items closed in §21.
Most of it was adopted. Six changes were **not**, because each removed a safety property that a
previous round had deliberately added. Recording them here so they are not re-proposed.

### Adopted

| Proposal | Outcome |
| :--- | :--- |
| Rename `schemas/agent.ts` → `schemas/orchestrator.ts` | Applied. `agent.ts` sat one letter from `agents/` in the backend; `orchestrator.ts` reads better against `gwen_router.ts` |
| `AgentTaskSchema` shape: `taskId` / `targetAgent` / `action` / `payload` / `createdAt`; `AgentTaskResultSchema` with `status` / `feedback` / `executionTimeMs` | Applied. `feedback` in particular names the "one retry with a concrete error" from W5, which was previously implicit |
| `AgentNameSchema` listing all nine agents | Applied, **plus** `SpecialistAgentSchema = AgentNameSchema.exclude(['gwen'])` for `targetAgent`. All nine are needed for `sourceAgent` and audit logs; only eight are legal delegation targets |
| `documentType` gains `RECEIPT` and `OTHER` | Applied, alongside `UNKNOWN`. `OTHER` = read the page, it is something else; `UNKNOWN` = could not read it. Both HITL, but collapsing them hides whether Stark is failing or the vendor mix changed |
| `targetFormat: 'TALLY_XML' \| 'CSV' \| 'JSON'` on the export contracts | Applied as `ExportFormatSchema`, **alongside** `mode`, not replacing it |
| `ledger_aliases` field names `raw_vendor_name` / `verified_by_user_id` | Applied |
| `export_batches` gains `financial_year`, `status`, `file_path`, `created_by_id` | Applied as an **extension**, not a replacement |
| `ledger_aliases` and `voucher_sequences` added to Grey's read allowlist | Applied in `infra/sql/grant-readonly.sql`. Eight tables now |
| Explicit critical-table list in `restore_db.ps1` | Applied as a **floor beneath** the live diff, not instead of it — see below |
| `PDF_MAX_PAGES = 20`; `file-type ^19` recorded | Applied. Name kept as `PDF_MAX_PAGES` (already in six files); value lowered 25 → 20 |

### Rejected, with reasons

**1. `documentType: FieldWithConfidenceSchema(DocumentTypeSchema).default({ value: 'TAX_INVOICE', confidence: 1.0 })`.**
This is item 1 of this document repeating itself. Defaulting a missing GSTIN to intra-state was
rejected because *"a default that is right most of the time is worse than no default — the flag
gets cleared by a tired human who trusts the pre-filled value."* A defaulted `TAX_INVOICE`
recreates the ITC misfiling `documentType` was added to prevent, and does it precisely on the
documents where extraction was weakest. The fabricated `confidence: 1.0` is the worse half:
it asserts perfect certainty about a field nobody read, poisoning `overall_confidence` and the
0.75 exemplar-echo threshold. `documentType` is `.optional()`; absent is treated as `UNKNOWN`.

**2. Dropping `UNKNOWN` from `DocumentTypeSchema`.** Without it there is no way to say "not
determinable", so the model is forced to pick a wrong answer. `RECEIPT` was added but given no
automatic tax treatment — a payment acknowledgement is not a purchase voucher, and inventing a
treatment for it would be a new workflow, which `CLAUDE.md` §1 forbids.

**3. `role: z.literal('admin')` on `MagicLinkJwtPayloadSchema`.** Reverts item 3 above. Clerks
receive Edit-in-PWA links too (`CLAUDE.md` §11 grants them edit-own-pending), so an admin-only
literal makes every clerk link unparseable and silently deletes a role from the product.
Widening `sub` from `z.string().uuid()` to `z.string()` also loses the tie to `users.id` that
`requireRole()` re-reads `is_active` against. `jti` was the actual addition and is kept.

**4. Collapsing `ExportBatchResultSchema` back to one `financialYear` + one `xmlPayload`.**
Requiring `financialYear` on the *request* does prevent merged exports, so the intent was sound.
But it breaks W2: the RecordTable "Sync Batch" button exports all approved invoices, and the PWA
would have to discover which years exist and loop. Partitioning in the exporter gets the same
guarantee without pushing calendar logic into the frontend. Two fields were also dropped that
are load-bearing: `skippedExisting` is the only record that the pre-flight idempotency check ran
and what it caught, and `mode` (`direct` vs `download`) is what keeps "a downloaded file is not
automatically `exported_to_tally`" expressible. `targetFormat` is orthogonal to both and was added.

**5. `ledger_aliases.canonicalLedgerName` (text) instead of `ledger_guid` (FK).** This table
exists because *ledgers get renamed in Tally* — §21 records the "Sharma Logistics" →
"Sharma Logistics Pvt Ltd" case. Storing the ledger **name** means the mapping breaks on exactly
the event it was created to survive; the next rename orphans every alias. The GUID is stable
across renames, so the FK is the point of the table. Also removed: a redundant
`index()` on a column already carrying `.unique()`.

**6. Putting `GRANT SELECT` into `infra/init-db/02-readonly-role.sql`.** The Postgres entrypoint
runs that directory with `psql -v ON_ERROR_STOP=1`, on an empty data directory — the one moment
Drizzle's tables provably do not exist. A `GRANT SELECT ON invoices` there does not warn and
skip; it **aborts container initialisation** and leaves the data directory half-built. The
grants live in `infra/sql/grant-readonly.sql`, run by `db:migrate`. The proposal also dropped
`REVOKE ALL ON SCHEMA public FROM PUBLIC` and `default_transaction_read_only = on`, both of which
are the defence-in-depth layer that makes `sql_guard` not load-bearing alone.

### `restore_db.ps1`: floor added, live diff kept

The proposed verification loop had three defects worth recording, since each is easy to
reintroduce:

- It queried `-d gwen_erp`, the **live** database, rather than the scratch restore target. It
  would have verified production and reported the backup as sound regardless of the dump.
- `docker exec -t` allocates a TTY, which appends `\r` to every line (§21 already records this
  for the binary stream in `backup_db.ps1`). `"1`r" -ne 1` is true, so the loop would have
  failed on every table.
- The status output used `❌` / `✅`. `CLAUDE.md` §13 requires `.ps1` files to be pure ASCII,
  because Windows PowerShell 5.1 reads a BOM-less UTF-8 script as cp1252.

The fixed-list-goes-stale problem that the live diff solves is real and remains solved. But the
diff has a genuine blind spot the proposal was right to worry about: it only proves *the copy
matches production*. If production itself has lost a table, the diff compares two equally broken
databases and passes. So the list is now a **floor beneath** the diff — 19 names asserted
explicitly, unioned with whatever production actually has. It is deliberately allowed to go
stale: a name here that no longer exists is a loud failure someone must look at.

---

## 23. Staleness sweep before Phase 1 scaffolding — 2026-08-26

Requested check: does anything in the repo still carry pre-audit data that Phase 1 would copy?
Two genuine defects and one naming drift were found. Everything else is either already recorded
or is an intentional draft.

### Fixed in this pass

**`FinancialYear` was declared twice in `vault.ts`** — once as `export interface FinancialYear`
(the rich `{ label, startYear, startDate, endDate }` object returned by `resolveFinancialYear()`)
and once as `export type FinancialYear = z.infer<typeof FinancialYearSchema>` (the `'2026-27'`
string). That is a TS2300 duplicate-identifier error, so `packages/shared` would not have
compiled. The interface is now `ResolvedFinancialYear`; the string label keeps `FinancialYear`.

**INR was never actually formatted to the Indian grouping the rules require.** `CLAUDE.md` §2
mandates `₹1,23,456.78`, but no formatter existed anywhere in the repo, and every draft that
displays money uses `` `₹${n.toFixed(2)}` `` — which produces `₹123456.78`, with no grouping at
all. Affected: `File 04.md` (Telegram card body), `File 05.md`, `File 06.md`, `File 07.md`
(RecordTable total, amount column), and the two component drafts. `formatInr()` is now in
`@gwen/shared` (`Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`) and the
rule in `CLAUDE.md` §2 now says explicitly that `.toFixed(2)` is not it. Note the boundary:
`.toFixed(2)` remains **correct** inside Tally XML `<AMOUNT>`, which takes a plain decimal —
the two uses must not be conflated when the drafts are updated.

### Naming drift — RESOLVED

`roadmap.md` recorded that `File 04.md`–`File 07.md` predate the current names. Renamed
throughout on 2026-08-26, so `CLAUDE.md` §10 and the implementation files now agree:

| Was | Now (`CLAUDE.md` §10) | Files touched |
| :--- | :--- | :--- |
| `agents/ben_erp.ts`, `BenErpAgent` | `agents/ben_vault.ts`, `BenVaultAgent` | `File 04.md`, `File 05.md`, `File 12.md` |
| `LedgerTable.tsx` | `components/RecordTable.tsx` | `File 07.md` |
| `InvoiceEditPage.tsx` | `pages/RecordEditPage.tsx` | `File 07.md` |

### Pre-audit drafts — DELETED

Three files contradicted the current contracts while sitting in the exact paths Phase 1
scaffolds into, which is the worst place for stale code to wait. None were authoritative under
`CLAUDE.md` §0, and each duplicated content that `File 04.md` / `File 07.md` / this file now
hold correctly. Deleted 2026-08-26:

- `packages/backend/src/server.ts.md` — returned `xmlContent` as a single field (superseded by
  `partitions[]`), imported `ben_erp.js`, and exposed `/health` as flat `{ status: 'ok' }`,
  which `File 13.md` §6 replaced with the boot pre-flight.
- `packages/frontend-pwa/src/components/LedgerTable.tsx.md` — same single-`xmlContent` download
  path, hardcoded `http://localhost:3000`, **no `Authorization` header on an admin-only export
  route**, and `₹${...toFixed(2)}`.
- `Important notes we miss.md` — a pre-audit changelog. Checked section by section first: all
  seven scaling topics were already in `CLAUDE.md` in more precise form, and the "files to
  update" half had already been applied. Nothing unique was lost; the NSSM commands gap that
  §15 tracks was never in it either.

The four remaining `.ts.md` drafts (`schema.ts.md`, `document.ts.md`, `rbac.ts.md`,
`telegram.ts.md`) were then checked line by line against the current contracts. Three are
consistent. One was not:

**`rbac.ts.md` read `process.env.TELEGRAM_WEBHOOK_SECRET` directly** in
`verifyTelegramActor()`, which `CLAUDE.md` §2 forbids — every secret goes through the
Zod-validated `config/env.ts`. The failure mode is specific and bad: with the variable unset,
`undefined !== undefined` is **false** for a request that also omits the header, so the webhook
authenticates anyone. Now reads `env.TELEGRAM_WEBHOOK_SECRET` with an explicit `typeof` guard.

### Hardcoded database credentials in `File 03.md` — fixed

Both `drizzle.config.ts` and `db/client.ts` carried
`process.env.DATABASE_URL || 'postgresql://gwen_admin:gwen_secure_password@127.0.0.1:5432/gwen_erp'`.
That is worse than a missing value in two ways: it commits a real-looking credential, and an
unset or typo'd `DATABASE_URL` does not fail — it connects to something plausible, which is how
a migration lands in the wrong database. `db/client.ts` now uses `env.DATABASE_URL`.
`drizzle.config.ts` cannot import `config/env.ts` (it is CLI tooling outside the Fastify
process, and that module validates the *whole* runtime env), so it keeps a direct read but
throws when the variable is absent instead of defaulting.

`scripts/train_agent_adapter.py` had the same fallback. Fixed the same way, with one wrinkle:
the check is at point of use rather than at import, because the `train` subcommand reads JSONL
off disk and needs no database — raising at import would break a command that has nothing to do
with the credential. `scripts/eval_adapter.py`'s `OLLAMA_BASE_URL` default is a plain localhost
URL with no credential in it and was left alone.

### Prompt 1 — DONE (2026-08-26)

`pnpm-workspace.yaml`, root + 3 package `package.json`, `tsconfig.base.json`, `.env.example`,
`ecosystem.config.cjs`, `.cursorignore`, `.eslintignore`, `.vscode/settings.json`,
`scripts/init-setup.ps1`. `docker-compose.yml` was already present (`pgvector/pgvector:pg16`,
bound to `127.0.0.1`) and was not rewritten. `.gitignore` tracks `infra/**/*.sql` (dump
artifacts only: `*.sql.gz`). `pnpm -r run typecheck` passes on empty package stubs. Prompt 2
fills Zod + Drizzle.

### Verified clean

- Both `.ps1` scripts: UTF-8 BOM present (which is what stops PowerShell 5.1 falling back to
  cp1252), zero non-ASCII bytes in the body, zero parse errors under `Parser::ParseFile`.
- No `TALLY_SYNC_VOUCHER` / `TALLY_PULL_MASTERS` in any outbox enum — every occurrence is a
  prohibition.
- No `const GST = 0.18` anywhere — every occurrence is a prohibition.
- No `z.literal('admin')` in a live schema — the only occurrences are this file's two records of
  why it was rejected.

---

## 24. Pre-Phase-1 questionnaire patches — 2026-08-26

A follow-up 20-assertion questionnaire proposed six draft patches. The legal ones were already
in the contracts (or applied in this pass). Four snippets were **refused** because they undo
closed decisions:

| Proposal | Why refused |
| :--- | :--- |
| `linguistic_preferences` as `vendor_name` + `custom_phrases` JSONB | File 11 / `schema.ts.md` are phrase-pair rows (`script`, `original_phrase`, `preferred_phrase`), capped at 5 pairs. A vendor-keyed blob is a different table |
| Hand-rolled `formatInr()` in `utils/currency.ts` | `File 02.md` already has `Intl.NumberFormat('en-IN')` in `@gwen/shared`. A second helper will drift. `.toFixed(2)` stays correct only inside Tally `<AMOUNT>` |
| Set `alertedAt` in the same update as `status='failed'` | `alerted_at` is set **only after a successful direct Telegram send**. The backlog is `failed AND alerted_at IS NULL` |
| `action: 'OUTBOX_TERMINAL_FAILURE'` | Law is `OUTBOX_DEAD_LETTER` |
| Hardcoded 2-minute lease + `sql.raw` INTERVAL | `OUTBOX_LEASE_TIMEOUT_MS` from `env.ts`. `sql.raw` is how a later edit becomes injection |
| Fuse `score < 0.25` after `threshold: 0.3` | One threshold: `FUSE_LEDGER_THRESHOLD` (0.30). Aliases still run first |
| Replace restore live-diff with `$ExpectedTables` only | The floor is `$CriticalTables` **under** the live diff. A hardcoded list going stale is the bug the diff exists to catch |
| PWA save as `WHERE id AND status='pending'` only | Also `AND updated_at = $2` (expiry-sweep collision). Telegram Approve is `id + status='pending'` |

Applied in this pass: File 06 webhook aligned with `telegram.ts.md` (unconditional secret,
`verifyTelegramActor`, pending guard, Postgres `NOW()`, `jti` on magic links, `formatInr`,
Approve button not "Approve to ERP"); Gaps item 5 closed.

---

## Suggested order

1. ~~P0 items 1–4~~ — done.
2. **Item 16 (auth routes + seed admin) next.** The RBAC patch is inert until a token can be
   issued, and Phase 1 code will need to log in.
3. **P1 item 8** during Phase 1–4, as that subsystem is built.
4. **Run `restore_db.ps1 -Verify` once** as soon as the first real invoice is stored, then
   quarterly. Schedule `backup_db.ps1` in Task Scheduler at the same time.
5. **Item 9 (golden set) during Phase 2**, so Phase 6 distillation is not blocked.
6. **Item 17 prerequisites before Phase 7.** Build `sql_guard` and `model_affinity` first; they
   are the two things that make the 9-agent roster safe and usable respectively.
7. **`File 13` is not a phase — distribute it.** Every item lands with the subsystem it protects
   (the table in `roadmap.md`). Three of them cannot be retrofitted cheaply: the pgvector image
   and the `vector` extension must precede the first migration; `model_training_dataset`'s
   `edited_by_user_id` is `NOT NULL` and cannot be backfilled accurately once rows exist; and the
   first Tally export allocates voucher numbers permanently, so the FY boundary has to be right
   the first time.
8. **Item 18 during Phase 9, but start logging in Phase 3.** Same argument as the trust score:
   run the classifier in shadow mode and write `weak_ai_decisions` from the moment Stacy is
   live. By the time the fast path is switched on, the thresholds are measured rather than
   inherited from a proposal. Decide whether Tier 1D is worth building only after the golden
   set shows the real digital-PDF versus photograph split.
