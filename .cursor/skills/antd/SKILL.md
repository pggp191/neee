---
name: antd
description: >
  Queries official Ant Design 5 APIs, props, tokens, and demos via @ant-design/cli for the Gwen PWA.
  Use when writing or debugging antd components, Table/Form/Button/Upload, theme tokens, or File 07 UI.
  Do not switch the kit to Tailwind, shadcn, or lucide-only. Do not run antd setup --client cursor.
---

# Ant Design 5 (Gwen wrapper)

Official CLI: [ant-design/ant-design-cli](https://github.com/ant-design/ant-design-cli).
Pointer folder: `skills/antd/SKILL.md` (no source clone — query the CLI).
Gwen UI spec: `File 07.md`. Pages/RBAC: `claude-erp-frontend`. Camera/PWA: `pwa-mobile-camera`.

**Do not** run `antd setup --client cursor`. That writes `AGENTS.md` / `.agents/skills/` and can
drift from `CLAUDE.md`. This adapter is the project skill.

## Version

File 07 pins `"antd": "^5.16.2"`. Pass that version on lookups:

```bash
antd info Table --version 5.16.2 --format json
antd demo Form basic --version 5.16.2 --format json
antd token Button --version 5.16.2 --format json
antd doc InputNumber --version 5.16.2 --lang en --format json
```

Theme in File 07: `#1677ff`. Icons: `@ant-design/icons`, not lucide-react.

## Setup (CLI only, not a Gwen runtime package)

`@ant-design/cli` is a **dev/agent** tool. Do not add it to `@gwen/frontend-pwa` or Fastify
unless the user asks and `CLAUDE.md` is updated.

```bash
where.exe antd
# if missing:
npm install -g @ant-design/cli
```

Always `--format json`. After writing antd code: `antd lint` on the changed files.

## Workflow

1. `antd info <Component> --version 5.16.2 --format json` — do not guess props.
2. `antd demo <Component> basic --version 5.16.2 --format json` — starting point only.
3. Implement in `packages/frontend-pwa` with react-router-dom (not a `currentView` switch).
4. `antd lint <file> --format json`.

## Gwen constraints (CLAUDE.md still wins)

- Hide vs show is not authorization. Clerk vs admin is Fastify RBAC.
- No GST / totals / OCR in the browser. Ben recomputes on the server.
- RecordTable Sync Batch is admin-only and is W2, not Approve.
- Magic-link editor is 15 minutes, scoped to one invoice.
- Do not migrate to antd 6, Tailwind, or a new design system.

Surfaces: `CameraScanner`, `RecordTable`, `ApprovalCard`, `RecordEditPage`, `CompositionPage`.
After UI changes, verify with `playwright-cli` (that skill), not a screenshot-only check.
