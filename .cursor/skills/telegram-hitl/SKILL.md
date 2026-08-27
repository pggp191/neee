---
name: telegram-hitl
description: >
  Implements Gwen Telegram HITL: approval cards, inline callbacks, magic-link Edit in PWA,
  verifyTelegramActor, dead-letter alerts that bypass the outbox. Use when changing Telegram
  webhooks, card_templates, magic_link JWT, Approve/Reject, or outbox Telegram events.
  Approve never posts to Tally.
---

# Telegram HITL

Pointer folder: `skills/telegram-hitl/SKILL.md` (Gwen-native, no vendor clone).
Workflows **W1**, **W3**, **W4**. Transport is Fastify `fetch` to the Bot API (`File 04.md` /
`File 05.md` / `webhooks/telegram.ts`). Do **not** add grammY, Telegraf, or Cloudflare Workers.

Zod: `packages/shared/src/schemas/telegram.ts`. RBAC: `middleware/rbac.ts`.

## Cards (CLAUDE.md wins over File 04 copy)

File 04 labels Approve as "Approve to ERP". **That wording is illegal.** Buttons are:

- `[✅ Approve]` — `status='approved'` only. No Tally, no `TALLY_SYNC_VOUCHER`, no `:9000`.
- `[❌ Reject]` — `status='rejected'` + `audit_logs`. Same from PWA `POST /api/invoices/:id/reject` (admin, `expectedUpdatedAt`). Never Tally.
- `[✏️ Edit in PWA]` — 15-minute JWT magic link scoped to **that** invoice id + role.

```
pending → approved | rejected | expired
approved → exported_to_tally   // W2 in the PWA, never this card
```

Status updates must include `AND status = 'pending'` so a stale tap cannot resurrect expired rows.

## Identity (`verifyTelegramActor`)

Never act on `chat_id` alone (a group shares it). Require:

1. Telegram webhook secret (unconditional — not `NODE_ENV === 'production'`).
2. `callback_query.from.id` matches an **active** `users.telegram_user_id`.

Re-read `role` and `is_active` from `users` on each call. A 15-minute token outlives a deactivation.

## Magic link (W4)

- JWT ttl **15 minutes**, `targetInvoiceId` + role.
- `requireInvoiceScope()` on `/api/invoices/:id/*` — one link is not a master key.
- Expired → re-issue from Telegram. No shared password, no global admin cookie.

## Outbox vs direct API

| Event | Path |
| :--- | :--- |
| Normal approval card / WhatsApp HITL card | Transactional outbox (`TELEGRAM_*` only) |
| Outbox reached `failed` | `audit_logs` `OUTBOX_DEAD_LETTER` **first**, then **direct** `sendMessage`. Never enqueue the alert |
| WhatsApp socket dead > 60s | Telegram + QR (`stacy_comms`). Disconnect alert may use Bot API immediately |

No customer phone number in dead-letter text. Entity id is enough. Set `alerted_at` only on
successful send. `/health` counts `status='failed' AND alerted_at IS NULL`.

`locked_at` is a lease. Reclaim `processing` past `OUTBOX_LEASE_TIMEOUT_MS` with `retry_count + 1`.

## Payload / parse

- `callback_data` must stay within Telegram's 64-byte limit; put the invoice UUID in the contract.
- Markdown in cards: escape vendor names from OCR (`*` `_` `` ` ``).
- Totals on the card are **Ben's** `total_amount`, formatted `₹1,23,456.78`.

## Forbidden

- grammY / Telegraf / Prisma Telegram skills
- Webhook → Tally `:9000`
- Honouring a magic link on a different invoice
- Treating a Telegram voice note as Approve (W10 → `gwen-grounding`)
