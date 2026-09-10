---
name: playwright-cli
description: >
  Verifies the Gwen PWA in a real browser via Microsoft playwright-cli (CameraScanner,
  RecordTable, RecordEditPage, CompositionPage, desktop and mobile). Use when checking UI
  behaviour, layout, console errors, or after frontend changes. Dev-only — never a Fastify
  dependency. Not Tom's Chrome and not Stacy's WhatsApp session.
---

# Playwright CLI (Gwen wrapper)

Official: [microsoft/playwright-cli](https://github.com/microsoft/playwright-cli).
Pointer folder: `skills/playwright-cli/SKILL.md` (no source clone — CLI on the agent machine).
Unit/integration tests stay in `testing-strategy`. This skill is **browser verification** of the PWA.

## Install (agent machine, not the Gwen runtime)

Do **not** `pnpm add playwright` inside `@gwen/backend` or `@gwen/frontend-pwa` unless the user
asks and `CLAUDE.md` is updated.

```bash
where.exe playwright-cli
# if missing, prefer npx when a local playwright exists:
npx --no-install playwright --version
# otherwise:
npm install -g @playwright/cli@latest
```

If `playwright-cli` is missing, use `npx playwright cli …` for the same commands.

Windows URLs with `&`: `playwright-cli --% goto "http://127.0.0.1:5173/path?a=1&b=2"`

## What to exercise

Default app: `http://127.0.0.1:5173` (dev) or `:4173` (preview). Confirm the port from the
running terminal before opening.

| After changing | Check |
| :--- | :--- |
| `CameraScanner` | capture/upload path, error if Fastify down, original file not rewritten in the UI |
| `RecordTable` | pending vs approved tags, admin Sync Batch visible, clerk cannot export |
| `RecordEditPage` | image \| form split, save triggers recompute, expired JWT dead-end |
| `CompositionPage` | numbers were supplied, not typed as invented totals |
| `GroundingPage` | Vault / Research / admin Ledgers + admin Library (Bookworm) tabs; Grey, Reconcile, and Library hidden for clerks; no Tally send |
| `ChatPage` | submit a vault-style question; clerk Grey/Jarvis/Library stays 403 from Fastify; admin library answers render citations |
| `PoliciesPage` | admin table + upsert; clerk menu hidden; API still 403 |
| layout / CSS | desktop **and** a `--mobile` (or `--device`) pass |

A screenshot alone is not verification. Click, type, submit, and read `console` + failed `requests`.

## Command pattern

```bash
playwright-cli open http://127.0.0.1:5173
playwright-cli snapshot
playwright-cli click eN
playwright-cli fill eN "value"
playwright-cli console
playwright-cli requests
playwright-cli close
```

Use snapshot **refs** (`e15`), not brittle CSS, unless a test-id exists.

## Hard rules

- This browser is **not** Tom. Do not fetch arbitrary internet pages here for W9.
- Do not attach to Stacy/Baileys or load `baileys_auth_info`.
- Do not open `127.0.0.1:11434` (Ollama) or `:9000` (Tally).
- Do not treat a Playwright click on a mock Approve as a real invoice approval.
- Do not record customer phone numbers in traces checked into git.
- Prefer Cursor's built-in browser if playwright-cli is unavailable; still exercise the flow.

Full command list: official `SKILL.md` on GitHub (goto, tabs, `--mobile`, screenshot, tracing).
