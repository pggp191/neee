---
name: whatsapp-socket-automation
description: >
  Pattern library for the Baileys WhatsApp WebSocket client.
  Use when implementing Stacy: session, QR, inbound media, outbound jitter, disconnect alerts.
  Always evaluate contact_policies first. Never auto-reply to an unknown number.
---

# WhatsApp socket — vendor pattern library

This folder is **source material**. Cursor-facing instructions live in
`.cursor/skills/whatsapp-socket-automation/SKILL.md`. Read that adapter first.

## What is in here

| Clone | Transport | Use for |
| :--- | :--- | :--- |
| `Baileys-master/` | Native WhatsApp Web protocol (no browser) | Persistent socket, QR, media download, send text/image |

`whatsapp-web.js` (Puppeteer) was removed. Tom already owns Chrome; a second browser would drop
Stacy's socket. Adding `@whiskeysockets/baileys` still requires updating `CLAUDE.md` in the same change.

## Gwen mapping (W3)

```
inbound → lookup contact_policies by phone
  IGNORED → drop
  INSTANT_ALERT → Telegram; no auto-reply
  HITL_APPROVAL → draft; send after admin approve
  AUTO_REPLY → topic in allowed_topics; facts from Ben (W7)
  unknown number → HITL or drop, never AUTO_REPLY
media bills → W1 (P2 OCR) as stubs in the burst, never inline vision, never wait for Stark
voice → W10 must finish or time out before the Gwen turn (`InboundBurstSchema`)
```

Owner agent: **Stacy**. Policy evaluation is TypeScript, not an LLM.

## Hard rules

- Dead-man's switch: WebSocket silent **> 60s** → Telegram + fresh QR.
- Outbound jitter **1.5s–4s**. Coalesce bursts (`STACY_BURST_WINDOW_MS`); do not ration real contacts.
- `INSTANT_ALERT` bypasses the limiter. Nothing is silently discarded.
- Group chats keyed on the group, never AUTO_REPLY of financial content.
- Auth state (`baileys_auth_info/`) is a credential. Git-ignore it. Never paste it into chat.
- Do not mass-message, scrape contacts, or evade WhatsApp anti-spam. Stacy is HITL-gated ops.
- A voice note is never an approval. Transcripts re-enter W10 → normal HITL.

## Where to look in Baileys

- `Example/example.ts` — QR, reconnect, `useMultiFileAuthState`
- `AGENTS.md` / `SECURITY.md` — session files are long-lived keys
- Media download helpers — save under `uploads/documents/` as the ORIGINAL
