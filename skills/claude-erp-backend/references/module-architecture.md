# Module layout (Gwen)

> Implement via `.cursor/skills/claude-erp-backend/SKILL.md` and `.cursor/skills/code-architect-pro/SKILL.md`. `CLAUDE.md` wins.

| Concern | Lives in |
| :--- | :--- |
| HTTP + RBAC | Fastify routes + `middleware/rbac.ts` |
| Payloads | `@gwen/shared` Zod, parsed at the trust boundary |
| Money, GST, FY, Tally XML | `ben_vault.ts` / Fastify TypeScript |
| Vision / language | One named agent; model tag from `env.ts` |
| SQL | Drizzle in Ben/`db/`. Grey **drafts** one SELECT; Ben runs it read-only |
| WhatsApp | `stacy_comms.ts` after `contact_policies` |
| Telegram HITL | `webhooks/telegram.ts` + `telegram-hitl` |

Never a tenth agent. Specialists never call each other. Max 3 hops; `hopCount` only in `gwen_router.ts`.
Approve ≠ Tally. Entity row + required `outbox_events` in one Drizzle transaction.
