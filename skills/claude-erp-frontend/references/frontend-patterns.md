# Frontend patterns (Gwen)

> Implement via `.cursor/skills/claude-erp-frontend/SKILL.md`. Ant Design 5 + react-router-dom. `File 07.md` wins.

- Kit: `antd@^5.16.2`, `@ant-design/icons`. Query props with the `antd` skill. No Tailwind, no lucide-only, no `currentView` switch.
- Auth: Fastify JWT / 15-minute magic link scoped to `targetInvoiceId`. Hide vs show is not authorization.
- Surfaces only: `CameraScanner`, `RecordTable`, `ApprovalCard`, `RecordEditPage`, `CompositionPage`.
- Money: `formatInr()` → `₹1,23,456.78`. Dates `YYYY-MM-DD`. No GST/OCR/totals in the browser.
- RecordTable Sync Batch is admin-only (W2). Approve on a card must not imply Tally.
- After UI changes: `playwright-cli` skill — click through, not a screenshot only.
