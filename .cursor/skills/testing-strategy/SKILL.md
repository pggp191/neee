---
name: testing-strategy
description: >
  Designs TypeScript tests for Gwen Fastify routes, Ben math, status machines, RBAC, and Zod
  contracts. Use when the user says write tests, test plan, coverage, unit test, or integration test.
---

# Testing strategy

Gwen tests are **TypeScript**. Checklist: `skills/testing-strategy/references/fixture-patterns.md`.
There is no mandated runner in CLAUDE.md yet — prefer `node:test` (no new package).
Adding Vitest/Jest updates `CLAUDE.md` in the same change.

## What must be tested (money path)

1. Ben recompute: line totals, GST split, round-off, ₹0.50 mismatch → fail.
2. `determineTaxType()`: equal codes, different codes, missing → `UNKNOWN`.
3. `documentType` / `isZeroTaxAcceptable()` — five values including `RECEIPT` / `OTHER` (HITL). Do not infer Bill of Supply from zero tax. Extract schema has **no** `documentType` default.
4. Invoice status transitions — illegal jumps rejected.
5. `requireRole` / `requireInvoiceScope` / `verifyTelegramActor`.
6. Outbox: entity + event commit together; Tally **not** enqueued on approve.
7. Grey: non-SELECT rejected; allowlist; readonly role cannot write.
8. Voucher FY from invoice date; export spanning two FYs → two documents.
9. Training verify: `verified_by_user_id <> edited_by_user_id`.
10. W17: chunker keeps page ranges; scan/thin-text refused; Grey cannot SELECT library tables; `inventedInvariantTokens` catches a fabricated ₹; admin library+live is Tom then Phin; clerks get 0 hops.

## Fixtures

Isolated Postgres. Auth as `users` rows (`admin` / `clerk`). Never assert LLM totals.
PWA click-through: `playwright-cli` skill.
