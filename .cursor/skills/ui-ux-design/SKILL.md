---
name: ui-ux-design
description: >
  Designs and audits Gwen PWA UX for ERP density, HITL approvals, camera capture, and
  accessibility. Use when the user says design the UI, improve UX, wireframe, dashboard,
  mobile responsive, UI audit, or accessibility.
---

# UI/UX (adapter)

Checklist: `skills/ui-ux-design/references/design-requirements-checklist.md`.
Visual system is **Ant Design 5**, theme `#1677ff` (`File 07.md`).

## Protocol

1. Identify the screen (`CameraScanner`, `RecordTable`, `RecordEditPage`, `CompositionPage`, Telegram card copy).
2. Write a compact UX requirements block (goal, 1–3 actions, empty/loading/error, clerk vs admin).
3. Extend Ant Design tokens (`#1677ff` theme in File 07). Do not replace the kit.
4. If implementing, follow `claude-erp-frontend` + `pwa-mobile-camera`.

## ERP density rules (keep)

- Actions next to the data they affect.
- Status as **text plus colour**, never colour alone (`pending` / `approved` / …).
- Destructive actions separated (Reject, never near Approve as the same visual weight).
- RecordTable: show count + sum of `approved` in TypeScript; Sync Batch is admin-only.

## HITL-specific

- Telegram cards: Approve / Reject / Edit in PWA. Approve must not imply "sent to Tally".
- Magic-link editor: image vs form split; expired JWT is a dead end with a re-issue path.
- Never display a Tom-sourced figure without URL + fetch time.
- Financial amounts in CompositionPage are supplied by W7, not invented by Phin.

## Accessibility baseline

WCAG AA contrast, visible focus, keyboard for forms/dialogs, labels not placeholders-only,
tap targets on CameraScanner.
