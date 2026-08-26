---
name: multi-agent-orchestrator
description: >
  Implements Gwen routing and BullMQ: Pass 1/2, one specialist at a time, 3-hop cap,
  P1 vs P2, model affinity, transactional outbox. Use when changing gwen_router, workers,
  queues, hops, or orchestration. Never install agent-squad.
---

# Orchestration (Cursor adapter)

Vendor clones: `skills/multi-agent-orchestrator/` (`SKILL.md`, `bullmq-master`).
**Do not `pnpm add agent-squad`.** Do not re-clone it. Gwen's orchestrator is `gwen_router.ts`.

## Delegation (CLAUDE.md §4a)

```
Gwen Pass 1 → one specialist → Pass 2 (Zod + ground truth)
  invalid → retry once with the error
  still invalid → Telegram + audit_logs
  else → optional next hop (control returns to Gwen)
cap 3 hops / user turn
```

Legal examples: `Stark → Ben`, `Grey → Ben`, `Phin → Ferb`, `Tom → Phin`.
Illegal: specialist-to-specialist, parallel models, hop 4 "just this once".

## BullMQ

- Single Redis 7 queue family. P1 = WhatsApp/Telegram/chat. P2 = Stark/Grey/Jarvis/batch.
  Do **not** hold a P1 reply until P2 OCR finishes. W3 burst stubs; W1 HITL is a later event.
- GPU worker concurrency 1 at bootstrap. Group by model tag before swapping.
- Outbox: Telegram + WhatsApp events only. Dead-letter: `audit_logs` first, then **direct**
  Telegram API (never enqueue the alert). Reclaim `locked_at` leases.

## agent-squad ideas that are already covered

Classifier → Pass 1. Grounded presenter → Pass 2 + Ben. Chains → hop cap.
Supervisor-with-tools and Bedrock/OpenAI storage → reject.
