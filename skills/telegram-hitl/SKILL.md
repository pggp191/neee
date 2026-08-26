---
name: telegram-hitl
description: >
  Pointer only. Gwen Telegram HITL is Fastify fetch to the Bot API.
  Use `.cursor/skills/telegram-hitl/SKILL.md`. Do not add grammY, Telegraf, or Cloudflare Workers. Approve never posts to Tally.
---

# Telegram HITL — source folder

This skill is **Gwen-native**. There is no vendor clone in this folder.

Read `.cursor/skills/telegram-hitl/SKILL.md`. `CLAUDE.md` wins.

Transport is `packages/backend/src/webhooks/telegram.ts` + `telegram/card_templates.ts`.
Approve sets `status='approved'` only. Dead-letter alerts go **direct** to Telegram, never through the outbox.
