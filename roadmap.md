# Gwen — Document Roadmap

**Authority order:** `CLAUDE.md` (operating law) → `Architecture.md` (system spec) →
`packages/shared/src/schemas/*` → the numbered files below.

- **File 01: Infrastructure, Docker & Windows Runtime Engine**

- **File 02: Monorepo Architecture & `@gwen/shared` Zod Contracts**

- **File 03: PostgreSQL Storage Engine & Drizzle ORM Schema**

- **File 04: Fastify Backend, Gwen Orchestrator & Outbox Worker**

- **File 05: Agent Subsystems (Stark OCR, Ben Vault/Tally, Stacy WhatsApp, Ferb Language)**

- **File 06: Telegram Bot & Human-in-the-Loop (HITL) Engine**

- **File 07: React + Ant Design PWA (Camera Scanner & Record Views)**

- **File 08: Agent Distillation, QLoRA Training & VRAM Scaling**

- **File 09: Cursor Build Prompt Sequence**

- **File 10: Jarvis, Tom, Grey & the Voice Pipeline** — the 9-agent expansion. Reconciliation,
  web retrieval with no model, guarded SQL drafting, and whisper.cpp. Workflows W9–W11.

- **File 11: Two-Tier Continuous Learning** — in-context memory (exemplars, vocabulary,
  pgvector, phrasing) and progressive autonomy. Workflows W12–W13.

- **File 12: Cascading Weak-AI & Template Subsystem** — a zero-VRAM CPU cascade in front of the
  agents: regex, `all-MiniLM-L6-v2` ONNX embeddings, pgvector k-NN, `fuse.js`, and layout
  templates. Workflow W14.

- **File 13: Operational Hardening & Pre-Flight** — the safeguards that are invisible until the
  day they are missing: Stark image normalisation, outbox dead-letter alerting, Stacy burst
  coalescing, training-data verification, Indian financial-year voucher numbering, and boot
  checks. Workflow W15. **Not a late phase** — see the build order below.

- **File 14: Sub-Agent Domain Competencies** — how specialists execute: `pdfjs-dist` / `exceljs`
  CPU ingest (0 VRAM), Stark VL + sharp for handwriting, Ben GST type vs rate, capped Whisper
  `--prompt`, Ferb number invariance, Jarvis explains / Ben subtracts. Extends W1 / W2 / W6 /
  W10. **Not a new phase** — lands with Phases 2, 4, 5, and 7. Cursor prompt: File 09 Prompt 7.

## Build order

Files 01–07 are Phases 1–5. File 08 is Phase 6 (distillation). Files 10 and 11 are Phases 7
and 8: **do not start them before the money path in Phases 1–4 is working**, because both add
attack surface (scraped text, generated SQL) and both assume a corpus of human-verified
corrections that only exists after the system has been in real use.

File 12 is Phase 9, with one exception: its **Tier 0 regexes ship in Phase 1** and are reused
rather than rewritten. The rest is deliberately last, because a cascade can only be calibrated
against a slow path that already works — you cannot measure what a router should have done
before something is doing it correctly. It is nonetheless the cheapest VRAM win in the project,
since work that never reaches Ollama costs nothing to schedule.

**File 13 does not map onto one phase, and must not be deferred to the end.** Each item belongs
with the subsystem it protects, because retrofitting it means retrofitting a data migration too.
**File 14 is the same shape:** MIME routing and `pdfjs-dist` / `exceljs` ship in **Phase 2** with
Stark, Ben's type-vs-rate GST in **Phase 4**, Ferb invariance in **Phase 5**, Whisper vocabulary
in **Phase 7–8**. Do not treat File 14 as a late "competency phase".

| Item | Lands with | Why not later |
| :--- | :--- | :--- |
| `docker-compose.yml` + `infra/init-db/` | **Phase 1** | The pgvector image and the `vector` extension must exist before the first migration runs |
| Image normalisation | **Phase 2**, with Stark | It is the first thing the OCR path touches; adding it later invalidates every stored confidence score |
| Outbox dead-letter + lease | **Phase 1**, with the outbox | A silent drop in Phase 1 is a lost invoice you never learn about |
| Burst coalescing | **Phase 3**, with Stacy | Retrofitting flow control after the hot path exists means rewriting it |
| Training verification | **Phase 2**, with the dataset recorder | The columns are `NOT NULL`; adding `edited_by_user_id` after rows exist requires a backfill nobody can do accurately |
| FY voucher numbering | **Phase 4**, with the exporter | The first export allocates numbers permanently. Getting the FY boundary wrong once is a filing problem, not a bug |
| Boot pre-flight | **Phase 1** | Cheapest possible check, and it is what tells you the tunnel died |

## Supporting documents

- **`Gaps and Next Steps.md`** — open contradictions and missing pieces, ranked P0/P1/P2.
  Read this before starting Phase 1; the P0 round is closed but item 16 blocks Phase 1 code.
- **`.cursorrules`, `.cursor/rules/gwen-core.mdc`** — condensed mirrors of `CLAUDE.md` for
  editor autoload.

`Important notes we miss.md` was **deleted** on 2026-08-26. All seven of its scaling topics are
in `CLAUDE.md` (§8 VRAM, §2/W2 Tally idempotency, §6 GST rounding, W3 WhatsApp, §8 Windows
persistence, W15 training quality, §11 RBAC), and its "Files to Update" half had already been
applied. See `Gaps and Next Steps.md` §23.

## Known drift

`File 01`–`File 07` predate the current naming. All of it is now corrected:
`tally_ledgers` → `knowledge_ledgers` and `invoice.ts` → `document.ts` during the P0 patch round;
`ben_erp.ts` / `BenErpAgent` → `ben_vault.ts` / `BenVaultAgent`, `LedgerTable` → `RecordTable`,
and `InvoiceEditPage` → `RecordEditPage` on 2026-08-26. `Architecture.md` and `CLAUDE.md` remain
authoritative where anything else disagrees.

`File 05` is titled for four agents and now describes four of nine. Jarvis, Tom, Grey, and the
voice pipeline live in `File 10`; `File 05` was not renamed to avoid churning six cross-references.

`File 11` originally specified `nomic-embed-text` at 768 dimensions. `File 12` consolidated the
system onto a single embedding model — `all-MiniLM-L6-v2`, 384 dimensions, CPU/ONNX — and
`ledger_embeddings` changed with it. Two embedding models would mean two incompatible vector
spaces in one database. Any rows written under the old model must be re-embedded; there is no
conversion between the spaces.
