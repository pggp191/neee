# CWE mapping (Gwen)

> Use with `.cursor/skills/audit-security/SKILL.md`. Findings: file + line, CWE, Fastify/Drizzle fix.

| CWE | Name | Gwen detection |
| :--- | :--- | :--- |
| CWE-89 | SQL injection | String-concat SQL; Grey SQL before `sql_guard` |
| CWE-22 | Path traversal | User path not resolved under `uploads/` |
| CWE-306 | Missing authentication | Mutating route without `requireRole` |
| CWE-862 | Missing authorization | Invoice route without `requireInvoiceScope`; Telegram `chat_id` only |
| CWE-639 | BOLA | Clerk JWT used as a master key across invoices |
| CWE-915 | Mass assignment | Inline TS interface instead of Zod |
| CWE-918 | SSRF | Tom fetch without post-redirect check |
| CWE-770 | Unbounded | No pagination; no `PDF_MAX_PAGES`; k-NN scan in Node |
| CWE-312 | Cleartext secrets | Secrets outside `env.ts`; phones in dead-letter text |
| CWE-798 | Hardcoded credentials | Owner email bypass, API keys in source |
