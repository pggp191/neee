# Bounded contexts (Gwen)

> Implement via `.cursor/skills/audit-code-architecture/SKILL.md`. `CLAUDE.md` §3–4 wins.

| Context | Owner | Notes |
| :--- | :--- | :--- |
| Document intake W1 | Stark → Ben → HITL | Totals are Ben's. `documentType` from the page |
| Tally export W2 | Ben, admin route | Manual only. One XML per FY |
| WhatsApp W3 | Stacy | `contact_policies` first. Unknown ≠ AUTO_REPLY |
| Vault W7 | Ben | Parameterized Drizzle. Read-only questions |
| Web W9 | Tom | Untrusted. No model. No money fields |
| SQL W11 | Grey drafts, Ben runs | One SELECT. Always ROLLBACK |
| Voice W10 | `voice_whisper.ts` | Not an agent. Not an approval |
| Routing W14 | `weak_ai/` | Route, never answer |

Agents do not share a database file per module. One PostgreSQL `gwen_erp`. Value objects: GSTIN, INR via `formatInr()`, FY via `resolveFinancialYear(invoice_date)`.
