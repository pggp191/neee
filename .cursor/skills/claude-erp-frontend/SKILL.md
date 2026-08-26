---
name: claude-erp-frontend
description: >
  Implements the Gwen React + Vite + Ant Design PWA. Use when building or changing
  CameraScanner, RecordTable, ApprovalCard, RecordEditPage, CompositionPage, routing, or PWA UI.
---

# Gwen frontend PWA

The folder name `claude-erp-frontend` is historical. This is the **Gwen** PWA, not a prior ERP.

`File 07.md` + `CLAUDE.md` win. Kit: Ant Design 5 (`antd` skill, `--version 5.16.2`).
Camera/PWA: `pwa-mobile-camera`. Browser checks: `playwright-cli`.
Checklist: `skills/claude-erp-frontend/references/frontend-patterns.md`.

## Surfaces (do not invent pages)

- `CameraScanner` — original upload, `source='pwa'`, then W1
- `RecordTable` — admin batch bar: count/sum in TypeScript, Sync Batch / Download XML (W2)
- `RecordEditPage` — image \| form split, Ben recompute, then human Approve (W4)
- `CompositionPage` — Phin/Ferb; numbers must come from W7 first (W6)
- `ApprovalCard` — display only; Approve still must not enqueue Tally

## Hard rules

- **react-router-dom**. Hide vs show is not authorization. Clerk vs admin is Fastify RBAC.
- Currency via `formatInr()` → `₹1,23,456.78`. Dates `YYYY-MM-DD`.
- Do not run OCR or GST math in the browser.
- Magic-link JWT is 15 minutes and scoped to `targetInvoiceId`. Expired → re-issue from Telegram.
- After layout/behaviour changes: `playwright-cli` (desktop and a mobile viewport).
