---
name: multi-agent-orchestrator
description: >
  Pattern library for Redis job queues (BullMQ). Use when implementing Gwen Pass 1/2,
  BullMQ P1/P2, model-affinity grouping, or the outbox worker. Never install agent-squad.
---

# Multi-agent orchestrator — vendor pattern library

This folder is **source material**. Cursor-facing instructions live in
`.cursor/skills/multi-agent-orchestrator/SKILL.md`. Read that adapter first.

## What is in here

| Clone | Runtime? | Use for |
| :--- | :---: | :--- |
| `bullmq-master/` | **yes** — already in File 03 | P1 comms vs P2 OCR, retries, workers, `maxRetriesPerRequest: null` |

`agent-squad` was removed from this folder. Do not re-clone it. Gwen's router is `gwen_router.ts`.

## Gwen mapping (do not install `agent-squad`)

| agent-squad idea | Gwen equivalent |
| :--- | :--- |
| Orchestrator + classifier | `gwen_router.ts` Pass 1 |
| One agent per turn | CLAUDE.md §4 — specialists never call each other |
| GroundedAgent (facts then prose) | Pass 2 + Ben vault / Zod |
| ChainAgent | Sequential hops, cap **3**, control returns to Gwen |
| Supervisor calling sub-agents as tools | **Forbidden** — that is specialists calling each other |
| Bedrock / OpenAI / DynamoDB | **Forbidden** — local Ollama + Postgres + Redis |
| BullMQ queue | `outbox/worker.ts` + `queue/model_affinity.ts` |

## Hard rules

- One specialist in flight. Never two models at once (except measured `distilled` co-residency, still no fan-out).
- Do not add a second queue. Redis 7 + BullMQ is the only queue.
- Outbox events are Telegram + WhatsApp only. Never `TALLY_SYNC_VOUCHER`.
- Entity row + `outbox_events` in one Drizzle transaction.
- `locked_at` is a lease. Reclaim past `OUTBOX_LEASE_TIMEOUT_MS`.

## Where to look in BullMQ

- Worker `concurrency` (Gwen GPU worker is 1 at bootstrap)
- Job `priority` (P1 vs P2)
- Exponential backoff
- Connection: `maxRetriesPerRequest: null` is required for BullMQ workers
