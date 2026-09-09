---
name: whatsapp-socket-automation
description: >
  Implements Stacy WhatsApp: Baileys socket, QR, contact_policies, outbound jitter,
  dead-man's switch, media → W1. Use when working on Stacy, WhatsApp, QR, allowlist, or
  Baileys. Never auto-reply to unknown numbers. Never send financial figures off HITL.
---

# WhatsApp / Stacy (Cursor adapter)

Vendor clones: `skills/whatsapp-socket-automation/` (`SKILL.md`, `Baileys-master`).
Workflow **W3**. Owner **Stacy**. Policy is TypeScript. `whatsapp-web.js` was removed (second Chrome).

## Transport

Prefer **Baileys** (no extra Chrome; Tom already uses Chrome). Adding
`@whiskeysockets/baileys` requires a CLAUDE.md update in the same change.
Treat `baileys_auth_info/` as a secret. Do not re-add whatsapp-web.js.

## Inbound

1. Coalesce burst → one Gwen turn (`STACY_BURST_WINDOW_MS`). Contract: `InboundBurstSchema`.
2. Evaluate `contact_policies` **first**, unconditionally (W14 does not skip this).
3. `IGNORED` drop. `INSTANT_ALERT` Telegram, no auto-reply. Unknown → HITL or drop.
4. `AUTO_REPLY` only if known + topic in `allowed_topics` + **non-financial**.
5. Facts in replies come from W7 (Ben). Media bills → W1 P2 as **stubs** (`intakeJobId` + MIME),
   not inline VL, not OCR fields in the turn. Do **not** wait for Stark before the reply.
6. Voice → W10 (`gwen-grounding`) **before** the Gwen turn; spoken "approve" is not an approval.
   Hang: timeouts + tree-kill, not an infinite `child_process`.

## Outbound / session

- Jitter 1.5s–4s between sends.
- Silent socket > 60s → Telegram + fresh QR (`telegram-hitl`).
- Group: key on group id; never AUTO_REPLY financial content.
- Weak-AI fast path produces a **route**, not an answer, and never around policy (`gwen-grounding`).

## Admin allowlist HTTP

`GET`/`POST /api/policies` and `POST /api/policies/:id/delete` are `requireRole('admin')`.
PWA `/policies`. Writing `AUTO_REPLY` is an explicit allowlist, not W13 trust-score promotion.
`decideContactPolicyWrite()` refuses financial topics. Unknown numbers stay HITL or drop.

## Forbidden

Mass messaging, scraping, implicit AUTO_REPLY, sending a balance because a classifier was
confident, fuzzy-matching a phone to a ledger as authorisation.
