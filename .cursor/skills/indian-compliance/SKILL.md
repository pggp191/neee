---
name: indian-compliance
description: >
  Indian GST, GSTIN, HSN, INR formatting, Indian fiscal year, and Tally XML for Gwen.
  Use when the user mentions GST, CGST, SGST, IGST, GSTIN, HSN, Tally, fiscal year, INR, lakh, or crore.
  Math is TypeScript in Ben — never an LLM. Missing GSTIN is UNKNOWN, not intra-state.
---

# Indian compliance (adapter)

Source: `skills/indian-compliance/references/gst-calculation-guide.md`.
Missing or invalid GSTIN → `taxType='UNKNOWN'` → HITL. **Never** default intra-state.

## Who does what

| Task | Owner |
| :--- | :--- |
| Read GSTIN / HSN / printed totals off the page | Stark (data, not truth) |
| `qty × unitPrice`, GST split, ₹0.50 round-off | Ben in TypeScript |
| CGST+SGST vs IGST | `determineTaxType()` comparing GSTIN state codes (first 2 digits) |
| Tally XML | Ben, manual W2 only, every string XML-escaped |

## Tax type (law)

| `vendorGstin[0:2]` vs `buyerGstin[0:2]` | `taxType` |
| :--- | :--- |
| equal | `INTRA_STATE` — CGST + SGST, half rate each |
| different | `INTER_STATE` — IGST, full rate |
| either missing or invalid | `UNKNOWN` — **stop, HITL picks**. No pre-filled treatment |

Pass 2 fails if `|stated_total − computed_total| > ₹0.50` or `taxType === 'UNKNOWN'`.
The **rate** is the line item's slab (0 / 5 / 12 / 18 / 28 / …), never `const GST = 0.18`
(`File 14.md` §6). Display amounts with `formatInr()` (`₹1,23,456.78`), not `` `₹${n.toFixed(2)}` ``.

## Bill of Supply (do not infer)

A composition / exempt vendor's **Bill of Supply** has a valid GSTIN and **zero tax**, so
`subtotal === total` and the ₹0.50 rule can pass. Arithmetic cannot catch the misfile.

- Read `documentType` off the page: `TAX_INVOICE` / `BILL_OF_SUPPLY` / `RECEIPT` / `OTHER` / `UNKNOWN`. **No Zod default** on `ExtractedInvoiceSchema` (a fabricated `TAX_INVOICE` at `confidence: 1.0` recreates the ITC misfile).
- `RECEIPT` and `OTHER` have **no** automatic tax treatment — both HITL. Only `BILL_OF_SUPPLY` may pass `isZeroTaxAcceptable()`.
- Never infer `BILL_OF_SUPPLY` from "tax happened to be zero".
- `taxRate` is **nullable**, not optional: `null` = not found (HITL), `0` = read as zero.
- Zero tax on a `TAX_INVOICE` is HITL.

## Dates and money

- Internal / PWA: `YYYY-MM-DD`. Tally XML: `YYYYMMDD`.
- FY = 1 April–31 March from the **invoice date**.
- Display: `₹1,23,456.78` (Indian grouping). Never `$`.

## Tally XML (W2 only — Ben, never the outbox)

Approve does not post. Human taps **Sync Batch** or **Download XML** on RecordTable (admin).
Route: `POST /api/invoices/export-tally` with `requireRole('admin')`.

| Field | Rule |
| :--- | :--- |
| `<VOUCHERKEY>` / `<REFERENCE>` | Invoice UUID (idempotency). Pre-flight existence on **this**, not the pretty number |
| `<VOUCHERNUMBER>` | Human-readable, allocated **once** from a locked `voucher_sequences` row, then reused |
| Financial year | `resolveFinancialYear(invoice.invoice_date)` — never `now()`. 2026-03-31 is FY 2025-26 |
| FY partition | One XML per FY. `ExportBatchResultSchema.partitions`; length > 1 is normal in April |
| Dates inside XML | `YYYYMMDD` only |
| Every interpolated string | XML-entity escape (`&` `<` `>` `"` `'`). OCR vendor names are hostile input |
| Status after a real Tally post | `exported_to_tally`. A file download is **not** automatically that status |
| Retry | Query Tally for the UUID first. Exists → skip. Missing → post once |

Do not: Postgres `SEQUENCE` for voucher numbers; webhook → `:9000`; `TALLY_SYNC_VOUCHER` in
the outbox; using OCR `totalAmount` in XML (use Ben's recompute).

## Out of scope until CLAUDE.md adds a workflow

E-invoicing IRN, TDS/TCS, reverse charge, GSTR filing.
Do not add columns or routes for them. Composition **scheme registration** is out of scope; a **Bill of Supply** on the page is in scope (above).
