---
name: code-architect-pro
description: >
  Designs and refactors Gwen TypeScript modules with clean layer splits. Use when the user says
  refactor, split this file, add a module, separate concerns, clean architecture, or decouple.
---

# Code architecture

`CLAUDE.md` wins. Checklist: `skills/code-architect-pro/references/refactoring-playbook.md`.

## New module sequence

1. **Zod contract** in `packages/shared/src/schemas/` — no ad-hoc route interfaces.
2. **Drizzle tables** in `src/db/schema.ts` only if CLAUDE.md §12 already lists them (or update CLAUDE.md + Architecture.md in the same change).
3. **Domain / state machine** in TypeScript (Ben or Fastify). Invoice transitions are fixed in CLAUDE.md §5.
4. **Fastify routes** with explicit `requireRole(...)`; invoice routes also `requireInvoiceScope()`.
5. **Agent file** only if an existing specialist owns the work. Never a 10th agent.

## Layer split

| Concern | Lives in |
| :--- | :--- |
| HTTP, auth, status codes | Fastify route + `middleware/rbac.ts` |
| Payload shape | `@gwen/shared` Zod |
| Arithmetic, GST, FY, XML | `ben_vault.ts` / Fastify TS |
| LLM / vision / language | One named agent file; model tag from `env.ts` |
| SQL | Drizzle in Ben or `db/`; Grey drafts SELECT only |

Propose the split **before** executing. Do not "simplify" by removing HITL, outbox, or Ben's math.
Agent calling another agent → return to Gwen; increment `hopCount` only in `gwen_router.ts`.
