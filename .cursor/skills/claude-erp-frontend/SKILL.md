---
name: claude-erp-frontend
description: >
  Implements the Gwen React + Vite + Ant Design PWA. Use when building or changing
  LoginCard, CameraScanner, RecordTable, ApprovalCard, RecordEditPage, CompositionPage,
  ChatPage, PoliciesPage, TrainingReviewPage, GroundingPage, routing, or PWA UI.
---

# Gwen frontend PWA

The folder name `claude-erp-frontend` is historical. This is the **Gwen** PWA, not a prior ERP.

`File 07.md` + `CLAUDE.md` win. Kit: Ant Design 5 (`antd` skill, `--version 5.16.2`).
Camera/PWA: `pwa-mobile-camera`. Browser checks: `playwright-cli`.
Checklist: `skills/claude-erp-frontend/references/frontend-patterns.md`.

## Surfaces (do not invent pages)

- `LoginCard` — W16 password sign-in (`POST /api/auth/login`). Never a PIN.
- `CameraScanner` — original upload, `source='pwa'`, then W1
- `RecordTable` — admin batch bar: count/sum in TypeScript, Sync Batch / Download XML (W2)
- `RecordEditPage` — image \| form split, Ben recompute, then human Approve or Reject (W4). Reject is admin, pending, `expectedUpdatedAt` lock, no Tally.
- `CompositionPage` — Phin/Ferb; numbers must come from W7 first (W6)
- `ApprovalCard` — display only; Approve still must not enqueue Tally
- `TrainingReviewPage` — W15 admin queue (`/training-review`). Verify requires a different admin than the editor. Reject does not delete the row.
- `IngestPage` (`/scan`) — CameraScanner plus live W1 trace from `GET /api/ingest/jobs/:jobId`.
- `GatedAnalysisPage` (`/gates`) — admin shadow / distillation counters, pinned MODEL_* tags, and env folder paths. Display only; cannot enable Weak-AI or rewrite `.env`.
- `GroundingPage` (`/grounding`) — W7 vault, W9 research, W11 Grey (admin), Jarvis reconcile (admin), admin Ledgers tab (`GET /api/ledgers`), admin Library tab (W17 Bookworm). Never Tally or WhatsApp send.
- `ChatPage` (`/chat`) — W5 `POST /api/chat`. Not WhatsApp. Not Tally. Clerks: Tom + own invoice status.
- `PoliciesPage` (`/policies`) — admin `contact_policies` upsert/delete plus live Stacy QR. AUTO_REPLY is an explicit allowlist, not W13 promotion. Financial topics refused.

## Hard rules

- **react-router-dom**. Hide vs show is not authorization. Clerk vs admin is Fastify RBAC.
- Currency via `formatInr()` → `₹1,23,456.78`. Dates `YYYY-MM-DD`.
- Do not run OCR or GST math in the browser.
- Magic-link JWT is 15 minutes and scoped to `targetInvoiceId`. Expired → re-issue from Telegram.
- Password-session JWT has **no** `targetInvoiceId`. TTL is `JWT_EXPIRY`. Menu hiding is not RBAC.
- After layout/behaviour changes: `playwright-cli` (desktop and a mobile viewport).
