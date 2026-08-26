# Refactoring (Gwen)

> Implement via `.cursor/skills/code-architect-pro/SKILL.md`. Propose the split **before** executing.

1. Zod contract in `packages/shared/src/schemas/` first.
2. Drizzle only for tables in CLAUDE.md §12 (or update docs in the same change).
3. Fastify route + `requireRole`; invoice routes + `requireInvoiceScope()`.
4. Agent file only if an existing specialist owns it. Never a 10th agent.

| Symptom | Action |
| :--- | :--- |
| File > 500 lines, mixed concerns | Split route / agent / db helper |
| SQL or GST in a route | Move to Ben / Drizzle |
| Zod duplicated in a route | Move to `@gwen/shared` |
| Agent calling another agent | Return to Gwen; `hopCount` |

Do not "simplify" by removing HITL, the outbox, or Ben's math.
