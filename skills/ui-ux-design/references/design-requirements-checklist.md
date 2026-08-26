# UX requirements (Gwen)

> Implement via `.cursor/skills/ui-ux-design/SKILL.md`. Visual system: Ant Design 5, theme `#1677ff` (`File 07.md`).

Identify the surface: CameraScanner, RecordTable, RecordEditPage, CompositionPage, Telegram card copy.

- Clerk vs admin is Fastify RBAC, not a hidden button.
- Status as text plus colour. Destructive (Reject) separated from Approve.
- RecordTable: count + sum of `approved` in TypeScript; Sync Batch admin-only.
- Telegram: Approve / Reject / Edit in PWA. Approve must not imply "sent to Tally".
- Magic-link editor: image \| form; expired JWT is a dead end with a re-issue path.
- Never show a Tom figure without URL + fetch time. Composition numbers come from W7.
- WCAG AA contrast, visible focus, labels not placeholders-only, tap targets on CameraScanner.
