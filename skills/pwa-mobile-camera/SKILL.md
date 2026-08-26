---
name: pwa-mobile-camera
description: >
  Pattern library for vite-plugin-pwa (service worker, manifest, standalone install) and mobile camera capture.
  Use when configuring the Gwen PWA, CameraScanner, offline shell, or Android add-to-home-screen.
---

# PWA + mobile camera — vendor pattern library

This folder is **source material**, not Gwen's UI kit. Cursor-facing instructions live in
`.cursor/skills/pwa-mobile-camera/SKILL.md`. Read that adapter first.

## What is in here

| Clone | Use for |
| :--- | :--- |
| `vite-plugin-pwa-main/` | `VitePWA()` in `vite.config.ts`, Workbox, manifest, `registerType` |

Gwen's PWA is **React + Vite + Ant Design + react-router-dom**, specified in `File 07.md`.
This clone does not include the camera component — that is `CameraScanner.tsx`.

## Gwen mapping (W1 + W4)

- Camera capture uploads the **original** file to Fastify. Do not resize in the browser to "help" Stark.
- Server-side `ImagePreprocessor` owns normalisation.
- Magic-link edit (`W4`) is a 15-minute JWT scoped to one invoice — not a shared admin cookie.
- `vite-plugin-pwa` is already in the File 07 package list. Do not add Capacitor, Cordova, or a native wrapper.

## Hard rules

- Do not switch the design system to Tailwind because this plugin's examples use it.
- Do not drop `react-router-dom` for a `currentView` switch.
- Clerk vs admin is enforced by Fastify RBAC, not by hiding a button.
- A PWA camera shot is `source='pwa'`. It still goes through W1 (Stark → Ben → HITL). Never Tally.
