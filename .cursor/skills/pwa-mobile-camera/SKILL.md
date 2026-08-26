---
name: pwa-mobile-camera
description: >
  Implements Gwen CameraScanner and vite-plugin-pwa (manifest, service worker, standalone).
  Use when working on PWA install, service worker, mobile camera capture, or File 07 frontend.
---

# PWA + camera (Cursor adapter)

Vendor clone: `skills/pwa-mobile-camera/vite-plugin-pwa-main/` and `skills/pwa-mobile-camera/SKILL.md`.
Gwen spec: `File 07.md`. UI kit: Ant Design, not the plugin examples' Vue/Tailwind.

## VitePWA

Match File 07: `registerType: 'autoUpdate'`, standalone, portrait, theme `#1677ff`, 192/512 icons.
Do not add Workbox runtime caching of `/api/invoices` that could serve a stale **approved** total.

## CameraScanner

- Capture / file pick → multipart upload to Fastify as `source='pwa'`.
- Do not downscale in the browser to "save bandwidth" on the money path. Server sharp owns that.
- Success → user sees pending in RecordTable; Telegram card still required for approve.
- Offline: queueing an upload in the SW is optional and must not invent a new workflow; if added,
  it still lands as W1 on the server.

## Related skills

Frontend components: `claude-erp-frontend`. Ant Design APIs: `antd`. Image pipeline: `document-vision-ocr`.
Verify CameraScanner after changes: `playwright-cli` (desktop and `--mobile`).
