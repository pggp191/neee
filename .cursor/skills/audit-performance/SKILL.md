---
name: audit-performance
description: >
  Audits Gwen for N+1 queries, missing pagination, GPU model-swap thrash, unbounded image
  tokens, and queue starvation. Use when the user says audit performance, slow, bottleneck,
  latency, VRAM, N+1, or memory.
---

# Performance audit

Checklist: `skills/audit-performance/references/bottleneck-patterns.md`. `CLAUDE.md` wins.
Do not block the Node event loop on huge JSON/XML. Do not load two large models at bootstrap.

## GPU / Ollama

- Jobs grouped by model tag (`queue/model_affinity.ts`). Flag FIFO that alternates 14B and VL-7B.
- Starvation ceiling: no group waits more than `MODEL_AFFINITY_MAX_WAIT_MS`.
- `OLLAMA_MAX_LOADED_MODELS=1` at bootstrap.
- Embeddings on CPU ONNX — flag any plan to embed on GPU.
- Stark: raw 4000px photos. Must go through `ImagePreprocessor`. Retry at `STARK_IMAGE_RETRY_EDGE_PX`.
- P1 must not wait for P2 OCR. P2 depth > 3 must not starve P1.

## API / DB

- List endpoints paginated. Money sums in TypeScript.
- No `SELECT *` of `ledger_embeddings` / `intent_embeddings` into Node for k-NN.
- Outbox worker lease reclaim so `processing` rows don't sit forever.
- Stacy coalesces bursts; do not add a sleep that drops `INSTANT_ALERT`.
