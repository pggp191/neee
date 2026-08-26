---
name: local-llm-ollama-ops
description: >
  Pattern library for native Ollama and the ollama JS client.
  Use when wiring agent inference, Modelfiles, VRAM swaps, or training/eval scripts.
  Never import ollama-python into Fastify.
---

# Local LLM / Ollama — vendor pattern library

This folder is **source material**. Cursor-facing instructions live in
`.cursor/skills/local-llm-ollama-ops/SKILL.md`. Read that adapter first.

## What is in here

| Clone | Runtime? | Use for |
| :--- | :---: | :--- |
| `ollama-main/` | native engine on Windows | `ollama create`, Modelfiles, CUDA, `OLLAMA_MAX_LOADED_MODELS` |
| `ollama-js-main/` | **yes** — Fastify may call it | chat/generate, vision `images: []`, streaming |

`ollama-python` was removed from this folder. W8 training stays in `scripts/*.py`. Never import Python Ollama from Fastify.

## Gwen mapping

- Engine: native Ollama at `http://127.0.0.1:11434` (never Dockerise the GPU process).
- Model **tags** come from `packages/backend/src/config/env.ts`. Never hardcode in an agent file.
- File 05 currently uses `fetch` to `/api/generate`. `ollama` JS is an allowed equivalent; adding the npm package requires updating `CLAUDE.md` in the same change.
- Training: `scripts/train_agent_adapter.py` + `scripts/eval_adapter.py` (W8). Python stops at the process boundary.

## Hard rules

- Do not load `qwen2.5:14b` and `qwen2.5vl:7b` together at `MODEL_TIER=bootstrap`.
- Do not fan out parallel LLM calls. Gwen delegates one specialist; max 3 hops.
- Route jobs through `queue/model_affinity.ts`. FIFO across five models spends more time swapping than inferring.
- `ollama-python` must not appear in `packages/backend`.
- Cloud Ollama / hosted models are out of scope unless `CLAUDE.md` is updated.
- Embeddings are **not** Ollama: `all-MiniLM-L6-v2` ONNX on CPU, vendored, `allowRemoteModels = false`.
