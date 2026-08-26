# GST / Tally checklist (Gwen)

> Implement via `.cursor/skills/indian-compliance/SKILL.md`. Math is TypeScript in Ben. `CLAUDE.md` wins.

## Type vs rate

| GSTIN state codes (first 2 digits) | `taxType` |
| :--- | :--- |
| equal | `INTRA_STATE` — CGST + SGST, half the **line** rate each |
| different | `INTER_STATE` — IGST, full line rate |
| either missing/invalid | `UNKNOWN` — HITL. **Never** default intra-state |

Rate is the line slab (0 / 5 / 12 / 18 / 28 / …). Never `const GST = 0.18`.

## Bill of Supply

Read `documentType` off the page (`TAX_INVOICE` / `BILL_OF_SUPPLY` / `RECEIPT` / `OTHER` / `UNKNOWN`). **No Zod default** on the extract schema.
`RECEIPT` and `OTHER` → HITL (no automatic tax treatment). Never infer Bill of Supply from zero tax.
`taxRate`: `null` = not found (HITL), `0` = read as zero.
Gate with `isZeroTaxAcceptable()` — only `BILL_OF_SUPPLY` with every line rate `=== 0` is acceptable.
Zero tax on a `TAX_INVOICE` is HITL.

## Money, dates, Tally (W2 only)

- Pass 2: `|stated_total − computed_total| > ₹0.50` fails.
- Display: `formatInr()`. Tally XML `<AMOUNT>` is a plain decimal (`.toFixed(2)`).
- FY from `resolveFinancialYear(invoice.invoice_date)`. Partition export: **one XML per FY**.
- `<VOUCHERKEY>` = invoice UUID. Voucher number from locked `voucher_sequences`, allocated once.
- XML-entity escape every interpolated string. Approve does not post.

Out of scope until CLAUDE.md adds a workflow: e-invoicing IRN, TDS/TCS, reverse charge, GSTR filing.
