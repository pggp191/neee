---
name: gwen-grounding
description: >
  Pointer only. Gwen grounding gates for Tom, Grey, whisper.cpp, and the W14 cascade.
  Use `.cursor/skills/gwen-grounding/SKILL.md`. Tom has no model. Grey never executes. Voice is not approval. The cascade routes, it does not answer.
---

# Grounding — source folder

This skill is **Gwen-native**. There is no vendor clone in this folder.

Read `.cursor/skills/gwen-grounding/SKILL.md`. `CLAUDE.md` wins.

| Piece | Lives in |
| :--- | :--- |
| Tom | `packages/backend/src/agents/tom_scout.ts` |
| Grey + sql_guard | `grey_coder.ts`, `sql_guard/` |
| Whisper | `voice_whisper.ts`; binary under `infra/bin/whisper/` |
| W14 cascade | `weak_ai/`; MiniLM ONNX under `infra/bin/onnx/` |

Do not install Firecrawl, `faster-whisper`, a second embedding model, or `natural` / Naive Bayes.
