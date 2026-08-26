---
name: local-llm-ollama-ops
description: >
  Operates native Ollama for Gwen agents: model tags from env.ts, VRAM tiers, Modelfiles,
  ollama JS vs fetch, W8 Python training boundary. Use when changing models, Ollama clients,
  VRAM, LoRA, Modelfiles, or inference calls.
---

# Ollama ops (Cursor adapter)

Vendor clones: `skills/local-llm-ollama-ops/` (`SKILL.md`, `ollama-js-main`, `ollama-main`).
Engine is native Windows CUDA at `127.0.0.1:11434`. There is no `ollama-python` clone here.

## Runtime (Fastify)

- Read tags from `env.ts` (`MODEL_TIER`, vision, router, coder, etc.).
- File 05 uses `POST /api/generate` with `images: [base64]` for Stark. Keep `format: 'json'`,
  low temperature. `ollama` npm is optional — adding it updates CLAUDE.md.
- Never import `ollama-python` from `packages/backend`.

## VRAM law

| `MODEL_TIER` | Assume |
| :--- | :--- |
| `bootstrap` (default) | one large model; 3–6s swap |
| `mixed` | SLMs concurrent; 14B exclusive |
| `distilled` | co-residency after W8 eval; still no parallel fan-out |

Do not write code that assumes `distilled`. `OLLAMA_MAX_LOADED_MODELS=1` at bootstrap.
Affinity: `queue/model_affinity.ts`. Embeddings stay on CPU ONNX.

## Offline (Python in `scripts/` only)

W8: export verified rows → train QLoRA → GGUF → `ollama create` → `eval_adapter.py` gate →
`MODEL_PROMOTED` in `audit_logs` → pin tag in `.env`. Stark adapters need a **VL** base.

## Forbidden

Hardcoded model strings in agent files; loading 14B + VL-7B together at bootstrap; cloud offload
without a CLAUDE.md change; using Ollama for GST or totals.
Voice is `whisper.cpp` (`gwen-grounding`), not Ollama and not `faster-whisper`.
Embeddings stay on CPU ONNX (`gwen-grounding`); do not add a second embedding model.
