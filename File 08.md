# Architecture Plan — File 08 of 13: Agent Distillation, QLoRA Training & VRAM Scaling

This file defines the **Small Language Model (SLM) distillation subsystem**: how Gwen moves from two large bootstrap models to several compact fine-tuned specialists that fit concurrently in 12GB VRAM.

> **Safety boundary:** everything in this file is **offline tooling**. Python lives only in `scripts/`. It never runs inside Fastify, never serves a request, and never writes to `invoices`, `outbox_events`, or Tally. The runtime stack stays Fastify + Drizzle + TypeScript.

---

## 1. Low-Memory Custom Agent Strategy (1.5B – 3B SLMs + LoRA)

Bootstrap models consume ~9–11GB and force model swapping. Distilled adapters drop each specialist to ~2–4GB, allowing **concurrent residency**.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       AGENT DISTILLATION & VRAM SCALING                     │
│                                                                             │
│   Phase 1 (Bootstrap):                                                      │
│   • Base Models: qwen2.5:14b + qwen2.5vl:7b (~10 GB VRAM)                   │
│   • Serial execution only — P1 preempts P2, models swap                     │
│   • Logs ground-truth corrections into `model_training_dataset`             │
│                                                                             │
│   Phase 2 (Distillation via QLoRA):                                         │
│   • Train compact LoRA adapters on Qwen2.5-1.5B / 3B / VL-3B                │
│   • Promotion requires passing the golden-set eval gate                     │
│   • VRAM drops to ~2.2 GB per specialized agent                             │
│                                                                             │
│   Phase 3 (Concurrent Multi-Agent Memory Map on 12GB GPU):                  │
│   ┌───────────────────┬───────────────────┬───────────────────┐             │
│   │ Gwen Router (1.5B)│ Stark Vision (3B) │ Ferb/Ben (1.5B/3B)│ ◄─── ~7 GB  │
│   │ VRAM: ~1.8 GB     │ VRAM: ~3.2 GB     │ VRAM: ~2.0 GB     │      Total  │
│   └───────────────────┴───────────────────┴───────────────────┘             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Concurrency is phase-gated

The "never load two models at once" rule in `CLAUDE.md` applies to **Phase 1 bootstrap models**. It is lifted only when every resident model is a promoted SLM and the measured total stays under **9GB** (leaving ~3GB headroom for KV cache growth and the desktop compositor).

| Phase | `MODEL_TIER` | Concurrency | Queue behaviour |
| :--- | :--- | :--- | :--- |
| 1 — Bootstrap | `bootstrap` | One model resident | P1 preempts P2; OCR deferred |
| 2 — Mixed | `mixed` | SLMs concurrent, 14B exclusive | 14B jobs drain SLM queue first |
| 3 — Distilled | `distilled` | All specialists resident | P1/P2 run in parallel |

`MODEL_TIER` is an env var read by `env.ts`. **Code must not assume Phase 3.** Model names always come from config, never hardcoded in an agent file.

---

## 2. Training Pipeline

### A. Dataset provenance (non-negotiable)

Training rows come **only** from `model_training_dataset`, which is written **only** when a human edits fields in the PWA before approving. Never train on raw OCR output — that teaches the model its own mistakes (hallucination drift).

Additional gates enforced by the export script:

- **Verification, not just correction.** The export selects `WHERE is_verified_for_training = TRUE`
  only. "A human edited it" is not the same as "the edit is right": a clerk who mistypes a total
  produces a corrected-*looking* row that teaches the model that exact mistake, and the
  golden-set eval only catches it after a full training run — late and expensive. Verification
  requires an `admin` who is **not** the editor (`File 13.md` §4). Unverified rows are counted and
  reported separately so a stalled review queue is distinguishable from a genuine shortage of
  corrections.
- **Minimum volume:** refuse to train below `MIN_TRAINING_SAMPLES` (default 200), counting
  **verified rows only**. Counting unverified rows would satisfy the floor with unreviewed data
  and make the gate meaningless. Small LoRA runs on tiny datasets overfit to a single vendor's
  handwriting.
- **Train/validation split:** 90/10, deterministic seed, split **by invoice** so the same document never appears in both sets.
- **Image retention:** `model_training_dataset.image_path` must still resolve on disk for vision adapters. Any `uploads/` cleanup job must exclude referenced paths.
- **PII:** phone numbers and GSTINs are business data, not secrets, but exported JSONL lives in `data/` which is **git-ignored**.

### B. QLoRA training script (`scripts/train_agent_adapter.py`)

Two subcommands, `export` then `train`. Full source is committed at `scripts/train_agent_adapter.py`; the shape is:

```python
python scripts/train_agent_adapter.py export --agent stark --out ./data
python scripts/train_agent_adapter.py train  --agent stark --data ./data --out ./adapters/stark_v1_lora
```

| Agent | Base model | Modality | Notes |
| :--- | :--- | :--- | :--- |
| `gwen` | `Qwen/Qwen2.5-1.5B-Instruct` | text | Routing decisions; smallest, train first |
| `ferb` | `Qwen/Qwen2.5-1.5B-Instruct` | text | Hindi / Hinglish style transfer |
| `ben` | `Qwen/Qwen2.5-3B-Instruct` | text | Ledger name matching **only** — never arithmetic |
| `stark` | `Qwen/Qwen2.5-VL-3B-Instruct` | **vision** | Needs the image, not just the JSON pair |

> **Correction to earlier drafts:** Stark cannot be distilled from `qwen2.5-coder:3b` or `Qwen2.5-3B-Instruct`. Those are text-only and physically cannot read an image. A vision agent requires a **VL** base.

**Recommended order:** Ferb → Gwen router → Ben → Stark. The text agents validate the whole pipeline (export → train → convert → eval → promote) before you take on the harder vision run.

### C. Converting the adapter for Ollama

Ollama cannot load PEFT `safetensors` adapters directly. Convert to GGUF first:

```powershell
# One-time: clone llama.cpp for the converter
git clone https://github.com/ggerganov/llama.cpp ../llama.cpp

python ../llama.cpp/convert_lora_to_gguf.py `
  --base Qwen/Qwen2.5-1.5B-Instruct `
  --outfile ./adapters/ferb_v1_lora.gguf `
  ./adapters/ferb_v1_lora
```

The adapter's base architecture must match the `FROM` line in the Modelfile exactly, or Ollama will refuse to load it.

---

## 3. Custom Ollama Modelfiles (`infra/modelfiles/`)

Each Modelfile pins the base, attaches the adapter, sets deterministic sampling, and injects the agent persona.

```dockerfile
# infra/modelfiles/Modelfile.stark_v2
FROM qwen2.5vl:3b
ADAPTER ./adapters/stark_v1_lora.gguf

PARAMETER temperature 0.1
PARAMETER top_p 0.85
PARAMETER num_ctx 4096

SYSTEM """You are Stark-Lite, a specialized deterministic OCR and invoice schema parser.
You never hallucinate values. If a field is uncertain, output a low confidence score (e.g. 0.50).
You never calculate totals, tax, or GST — you only report what is visibly written.
Output strictly in the @gwen/shared JSON format."""
```

Build and register:

```powershell
ollama create gwen-stark:v2 -f infra/modelfiles/Modelfile.stark_v2
ollama create gwen-ferb:v2  -f infra/modelfiles/Modelfile.ferb_v2
ollama list
```

The `SYSTEM` block is a **persona and refusal boundary**, not a safety guarantee. Ben's TypeScript still recomputes every number regardless of what the model says.

---

## 4. Promotion Gate (`scripts/eval_adapter.py`)

**No adapter reaches production without passing a deterministic regression eval.** A fine-tune that improves vendor names while degrading amount accuracy is a net loss.

```powershell
python scripts/eval_adapter.py --check --golden ./scripts/fixtures/golden_set.example.jsonl
python scripts/eval_adapter.py --model gwen-stark:v2 --golden ./data/golden_set.jsonl
```

`--check` validates JSONL shape (Zod contract in TypeScript, subset in Python) **without calling Ollama**. Fixture rows are allowed there.

A promotion run (`--model`, optional `--record-promotion`) **refuses** any `fixture: true` row and any set smaller than `GOLDEN_SET_MIN_SAMPLES` (default **50**) before the first generate. Inventing fifty fake vendors is not a freeze.

The evaluator compares candidate output against the human-approved golden set using **exact field comparison in Python** — never an LLM judge.

| Metric | Threshold | Rationale |
| :--- | :--- | :--- |
| Schema validity (parses as `ExtractedInvoiceSchema`) | **100%** | An unparseable response fails Pass 2 anyway |
| `totalAmount` exact match | **≥ 98%** | Money errors are the expensive failure |
| `invoiceDate` exact match | ≥ 95% | Wrong period breaks Tally posting |
| `vendorName` exact match | ≥ 90% | Fuzzy-matched downstream, tolerant |
| Regression vs current production model | **0 new amount errors** | Never ship a worse money model |

Exit code is non-zero on failure so this can gate a script or CI step. Promotion is recorded in `audit_logs` with `action='MODEL_PROMOTED'` and metadata holding the model tag, adapter path, dataset row count, and every metric.

**Golden set** (`data/golden_set.jsonl`) is a frozen, hand-verified sample of ≥50 invoices spanning your real vendor mix: handwritten, printed, faded thermal, and multi-page, plus at least one Bill of Supply. It is **excluded from training data** and only changes when you deliberately add new document types.

Write it with `scripts/freeze_golden_set.py --from-verified` (SELECT of dual-key verified rows; never invoices/outbox/Tally). `--from-example` copies `scripts/fixtures/golden_set.example.jsonl` as a **fixture** stub for `--check` only.

---

## 5. Rollback

Model tags are versioned (`gwen-stark:v2`), never overwritten in place. `.env` pins the active tag:

```ini
MODEL_TIER=bootstrap
MODEL_VISION=qwen2.5vl:7b
MODEL_VISION_SLM=gwen-stark:v2
```

Rollback is an env change plus a PM2 restart — no rebuild, no migration. Keep the previous two tags on disk before pruning.

---

## 6. Directory additions

```text
gwen-core/
├── scripts/
│   ├── init-setup.ps1              # existing infra bootstrap
│   ├── train_agent_adapter.py      # export + QLoRA train (offline only)
│   ├── eval_adapter.py             # deterministic promotion gate (`--check` skips Ollama)
│   ├── freeze_golden_set.py        # writes data/golden_set.jsonl; never Tally
│   └── requirements-training.txt   # pinned Python training deps
├── infra/
│   └── modelfiles/
│       ├── Modelfile.stark_v2
│       ├── Modelfile.ferb_v2
│       └── Modelfile.gwen_router_v2
├── adapters/                       # trained LoRA output + GGUF (git-ignored)
└── data/                           # exported JSONL + golden set (git-ignored)
```

Add to `.gitignore`:

```gitignore
adapters/
data/
uploads/
exports/
logs/
.venv/
```

---

## 7. Definition of done for a distillation cycle

1. ≥ `MIN_TRAINING_SAMPLES` rows in `model_training_dataset` with `is_verified_for_training = true`,
   each verified by an admin other than the editor.
2. Export produced a clean train/val split with no invoice leakage.
3. Adapter trained and converted to GGUF against a matching base.
4. Modelfile builds and `ollama list` shows the new tag.
5. `eval_adapter.py` passes every threshold in section 4, with zero new amount regressions.
6. `audit_logs` has the `MODEL_PROMOTED` row.
7. `.env` updated; previous tag retained for rollback.
8. `MODEL_TIER` only advanced after measuring real concurrent VRAM with `nvidia-smi` under load.
