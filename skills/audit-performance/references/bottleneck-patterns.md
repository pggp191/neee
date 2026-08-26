# Performance (Gwen)

> Implement via `.cursor/skills/audit-performance/SKILL.md`.

## GPU / Ollama (this machine)

- Group jobs by model tag (`queue/model_affinity.ts`). FIFO across 14B and VL-7B thrashes VRAM.
- `OLLAMA_MAX_LOADED_MODELS=1` at bootstrap. No parallel fan-out.
- Embeddings: `all-MiniLM-L6-v2` ONNX on CPU. Never on GPU.
- Stark: `ImagePreprocessor` first. Raw 4000px is OOM / slow. Retry edge is `STARK_IMAGE_RETRY_EDGE_PX`.
- P1 must not wait for P2 OCR. P2 depth > 3 must not starve P1.

## API / DB

- Paginate lists. Sums of money in TypeScript, not LLM.
- k-NN in Postgres with `SET LOCAL statement_timeout`.
- Outbox lease reclaim so `processing` rows do not sit forever.
- Stacy coalesces; never sleep-drop `INSTANT_ALERT`.
