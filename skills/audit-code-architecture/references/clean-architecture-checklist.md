# Clean architecture (Gwen)

> Implement via `.cursor/skills/audit-code-architecture/SKILL.md`. Measure `.ts` under `packages/`. Exclude `skills/**`.

God file: >500 lines **and** 2+ of {HTTP, SQL, LLM, GST math, WhatsApp socket}.

| Layer | May |
| :--- | :--- |
| Fastify routes | HTTP, RBAC, parse Zod, call Ben/outbox |
| `ben_vault.ts` | Math, Drizzle, Tally XML on W2 only |
| Specialist agents | Their CLAUDE.md §4 column only |
| `gwen_router.ts` | Pass 1/2, one retry, escalate, increment `hopCount` |
| `skills/` | Must not be imported by `packages/` |

Defects: specialist→specialist; two Ollama calls in flight; LLM GST/totals/FY; Python imported from Fastify; tenth agent; OCR+XML+WhatsApp in one file.
