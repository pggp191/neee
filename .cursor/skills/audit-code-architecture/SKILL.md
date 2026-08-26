---
name: audit-code-architecture
description: >
  Audits Gwen TypeScript architecture: god files, layer mixing, agent boundary violations,
  hop caps, and Zod/Drizzle placement. Use when the user says audit architecture, audit code,
  god files, SOLID, coupling, or DDD.
---

# Architecture audit

Measure `.ts` files under `packages/`. Exclude `skills/**`.
Checklists: `skills/audit-code-architecture/references/`. `CLAUDE.md` wins.

## Layer table

| Layer | Allowed |
| :--- | :--- |
| Fastify routes | HTTP, RBAC preHandlers, parse Zod, call Ben/outbox |
| `ben_vault.ts` | Math, Drizzle, Tally XML (W2 path only) |
| Specialist agents | Their column in CLAUDE.md §4 only |
| `gwen_router.ts` | Pass 1/2, one retry, escalate, increment `hopCount` |
| `skills/` | Must not be imported by `packages/` |

## Defects

- Specialist calling another specialist; `suggestedNext` is `z.never()`
- Two Ollama calls in flight; hop 4
- LLM doing GST / totals / FY
- Python imported from Fastify
- New agent or model not in CLAUDE.md
- God file: >500 lines **and** 2+ of {HTTP, SQL, LLM, GST math, WhatsApp socket}
