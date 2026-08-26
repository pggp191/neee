# Architecture Plan — File 14 of 14: Sub-Agent Domain Competencies

How each specialist **learns and executes** its domain: deterministic CPU engines where the
input is already digital, a vision model only where the input is pixels, and hard TypeScript
rules for money, speech bias, and bilingual output.

This file implements the competency map behind workflows **W1**, **W2**, **W6**, **W10**, and
**W11**. It does not add a tenth agent.

> `CLAUDE.md` remains law. The source draft of this map named Python libraries (`pdfplumber`,
> `pypdf`, `openpyxl`, `voice_whisper.py`) and hardcoded GST at 9% / 18%. Those are **rejected**
> in section 11. The TypeScript equivalents below are the only legal runtime.

---

## 1. Competency map

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       SUB-AGENT COMPETENCY ARCHITECTURE                     │
│                                                                             │
│  DOMAIN / TASK           HANDLING AGENT      EXECUTION METHOD               │
│  ─────────────────────────────────────────────────────────────────────────  │
│  1. Digital PDFs         Stark (Doc Engine)  pdfjs-dist (CPU, 0 VRAM)       │
│  2. Excel (.xlsx / .csv) Stark (Doc Engine)  exceljs / csv-parse (0 VRAM)   │
│  3. Handwritten bills    Stark (Vision)      qwen2.5vl:7b + sharp           │
│  4. Indian accounting    Ben (Data Vault)    GST type + rate, Tally XML     │
│  5. Voice & accents      Whisper pipeline    capped vocabulary --prompt     │
│  6. Hinglish & dialects  Ferb (Linguist)     14b bootstrap / 1.5B distilled │
│  7. Audit discrepancies  Jarvis (Reconciler) deepseek-r1:8b explains only   │
└─────────────────────────────────────────────────────────────────────────────┘
```

**Grey is not on row 2.** Grey drafts one read-only `SELECT` (`File 10.md`). It never opens a
spreadsheet. A workbook is document intake (W1); questions about rows that are already in
Postgres are W7 or W11.

Every lane still ends at Zod + Ben's recompute + HITL. A faster extractor is not a quieter
accountant.

---

## 2. MIME router (`ingest/mime_router.ts`)

W1 used to assume every document was a photograph. Born-digital PDFs and ledgers are the
common case in trading operations, and sending them through `qwen2.5vl:7b` wastes a 3–6 s
model swap for text that is already in the file.

Route on the **detected MIME type**, never the attacker-supplied extension (`File 13.md` §1).

```
file in (Telegram | WhatsApp | PWA)
  → save ORIGINAL under uploads/documents/     // never overwritten
  → enqueue BullMQ P2
  → ingest/mime_router.ts
        application/pdf + text layer present
            → ingest/pdf_text.ts (pdfjs-dist). No VL. 0 VRAM.
        application/pdf, no text layer (scan)
            → extract embedded page image(s) → ImagePreprocessor → Stark VL
        .xlsx (Office Open XML)
            → ingest/spreadsheet.ts (exceljs). No VL. 0 VRAM.
        text/csv
            → ingest/spreadsheet.ts (csv-parse). No VL. 0 VRAM.
        image/*
            → ImagePreprocessor.normaliseForOcr() → Stark VL
  → Gwen Pass 2: Zod ExtractedInvoiceSchema
  → Ben recomputes line totals, subtotal, GST, round-off
  → |stated − computed| > Rs 0.50 → retry rule below → else HITL
```

**Retry is lane-specific, and it is still ONE retry.**

| Lane | The one retry | What it is not |
| :--- | :--- | :--- |
| Vision (image / scanned PDF) | Re-run Stark at `STARK_IMAGE_RETRY_EDGE_PX` | A second model, a third pass, or sending the original 4000 px file |
| Digital PDF / xlsx / csv | Re-run the CPU extractor with the Pass 2 error | A reason to load `qwen2.5vl:7b`. A born-digital file that fails Zod goes to HITL, not to VL |

`extracted_data` records `ingestLane: 'PDF_TEXT' | 'PDF_SCAN' | 'XLSX' | 'CSV' | 'VISION'` so
an audit can see which engine produced the row.

---

## 3. Digital PDFs — `ingest/pdf_text.ts`

**Package:** `pdfjs-dist` (Mozilla PDF.js). **VRAM:** 0. **Owner:** Stark's document engine,
not a new agent.

A digital vector PDF already contains text and table operators. Extracting them in-process is
the biggest VRAM saving on the intake path (`File 12.md` §7). Approximate latency on a
typical one-page invoice is tens of milliseconds, not seconds.

```
pdfjs getDocument(buffer)
  → reject before parsing if pageCount > PDF_MAX_PAGES
  → for each page:
        chars >= PDF_TEXT_MIN_CHARS_PER_PAGE  → extract text items + table row groups
        below the floor                       → take the largest embedded image as a scan
  → map rows onto ExtractedInvoiceSchema field names
  → observed totals stay observed (data, not truth)
```

**"Non-empty" is not the test.** A copier stamp, a page number, or a bad prior OCR pass leaves a
scan with a thin text layer, and a naive emptiness check then sends that junk down the CPU lane
and treats it as a born-digital extraction. The floor is a per-page character count
(`PDF_TEXT_MIN_CHARS_PER_PAGE`, starting at 50). Treat that number as provisional: calibrate it
against the golden set once it exists (`Gaps and Next Steps.md` item 9), the same way every
other threshold in this project is meant to be measured rather than inherited.

**The page cap is a bomb guard, not a performance limit.** `sharp`'s 268 MP protection applies
per *image*. A scanned PDF produces one embedded image per page, so a 50-page document passes
that guard 50 times and can still exhaust memory. `PDF_MAX_PAGES` is what bounds the total.

**Embedded-image extraction, not a Node canvas.** A scanned PDF is usually one JPEG/PNG per
page already inside the file. Pull that buffer and hand it to `ImagePreprocessor`. Do not add
`canvas` / `@napi-rs/canvas` to rasterise a page that already has a bitmap. If a future vendor
sends a scan that is vector-traced with no embedded image, escalate to HITL rather than
introducing a second native imaging stack next to `sharp`.

**Layout templates** (`File 12.md` Tier 1D) may *aim* this extractor at a region. They still
do not skip Zod, Ben, the Rs 0.50 rule, or HITL.

---

## 4. Excel & CSV — `ingest/spreadsheet.ts`

**Packages:** `exceljs` for `.xlsx`, `csv-parse` for `.csv`. **VRAM:** 0. **Owner:** Stark's
document engine.

```
workbook = exceljs.read(buffer)          // or csv-parse for csv
  → pick the sheet that looks like an invoice / ledger (first sheet unless a
     tab is named Invoice / Bill / Tax Invoice)
  → read CELL VALUES, not unevaluated formula text
  → cached formula results (cell.value when Excel stored a result) are OBSERVED
  → Ben recomputes qty × unitPrice, row sums, and the grand total
```

**Never execute Excel formulas in Node.** Formula text is attacker-controlled. The cached
result is treated exactly like an OCR `totalAmount`: evidence for Pass 2, never the stored
`invoices.total_amount`.

**Never let Grey open the file.** If a human asks "what is the sum of column D?", the legal
path is: ingest via this engine into `invoices` / a HITL draft, then W7 or W11 against
Postgres. Grey drafting SQL against a workbook sitting on disk would be a second, unguarded
database.

Multi-tab ledgers: extract every sheet's used range as observed rows; Pass 2 still requires a
single `ExtractedInvoiceSchema` (or a HITL "which sheet?" card if more than one sheet has a
plausible total). Do not silently concatenate tabs.

---

## 5. Handwritten & photographed bills — Stark VL

Unchanged from `File 05.md` + `File 13.md` §1.

- `ImagePreprocessor.normaliseForOcr()` first (`sharp`: EXIF rotate, then resize to
  `STARK_IMAGE_MAX_EDGE_PX`, default 1920). Returns a **buffer**. The file on disk is the
  original.
- `qwen2.5vl:7b` reports what is written, with per-field confidence. No arithmetic.
- Resolution is the retry dimension: the one permitted retry uses `STARK_IMAGE_RETRY_EDGE_PX`.
- Tier-1 visual exemplars: max **2** crops, same vendor, ≤90 days (`CLAUDE.md` §6a), plus the
  exemplar-echo check.

---

## 6. Indian accounting — Ben (`ben_vault.ts`)

Ben is a rule engine that sometimes shares a model for ledger-name matching. Arithmetic,
GST **type**, round-off, voucher numbering, and Tally XML are TypeScript at every
`MODEL_TIER`.

### 6a. GST type vs GST rate (do not collapse these)

The source draft said "same state → CGST 9% + SGST 9%; different state → IGST 18%". That
hardcodes a slab. Indian GST has 0 / 5 / 12 / 18 / 28 (and others). The slab is **on the
line**, not in Ben's source code.

| Decision | Who | Rule |
| :--- | :--- | :--- |
| **Tax type** | `determineTaxType()` in `@gwen/shared` | Compare digits 0..1 of vendor vs buyer GSTIN. Same → `INTRA_STATE` (CGST + SGST, **half the line rate** each). Different → `INTER_STATE` (IGST, **full line rate**). Either missing or malformed → `UNKNOWN` → HITL. Never default. |
| **Tax rate** | The line item (HSN / printed rate), recomputed by Ben | `line.taxRate` from extraction, applied in TypeScript. Never `const GST = 0.18`. Nullable, not optional: `null` = not found → HITL, `0` = read as zero. |
| **Document type** | Read off the page by Stark / the CPU lane | `TAX_INVOICE` vs `BILL_OF_SUPPLY` vs `UNKNOWN`. A **third** decision, independent of the two above. |
| **Observed CGST/SGST/IGST** | Stark / PDF / Excel | Data. Ben recomputes; mismatch > Rs 0.50 fails Pass 2. |

### 6a-i. The zero-tax document arithmetic cannot catch

A composition dealer or an exempt supplier issues a **Bill of Supply**: a valid GSTIN on the
page and no tax charged, so the buyer gets no input tax credit. `subtotal === total`, which
means Ben's recompute reconciles perfectly and the Rs 0.50 rule passes. Every numeric guard in
this project agrees the document is clean, and it still posts as a taxable purchase carrying
zero tax — misfiling ITC in a way that surfaces at filing time.

`determineTaxType()` does **not** solve this. A composition dealer in your own state is
correctly `INTRA_STATE`; that answers *which ledgers*, not *whether tax applies*. The two are
separate axes and collapsing them is the bug.

```
isZeroTaxAcceptable(documentType, lineRates):
    BILL_OF_SUPPLY and every line rate === 0   → legal, proceed
    anything else with zero tax                → HITL
```

Read `documentType` from the page — a Bill of Supply is legally required to say so. Never infer
it from "tax happened to be zero", which would silently reclassify a missed tax block as an
exempt supply.

```
INTRA_STATE:  cgst = round(taxable * rate / 2), sgst = round(taxable * rate / 2), igst = 0
INTER_STATE:  igst = round(taxable * rate),     cgst = 0, sgst = 0
UNKNOWN:      stop. Telegram card. A human picks the treatment. Nothing is pre-selected.
```

### 6b. Mathematical reconciliation

```
computed = subtotal + taxes ± roundOff     // 50-paisa ledger, TypeScript
if (|stated_total − computed| > 0.50) fail Pass 2
```

`invoices.total_amount` stores **computed**, never the OCR / PDF / Excel figure.

### 6c. Financial year & voucher numbers

`resolveFinancialYear(invoice.invoice_date)` — Indian FY, 1 April – 31 March, **never**
`now()`. Format `2026-27/PUR/0142`. Allocated once from a locked `voucher_sequences` row
(`File 13.md` §5). `<VOUCHERKEY>` is the invoice UUID.

### 6d. Tally XML

Ledger names must match `knowledge_ledgers` (Sundry Creditors, Bank Accounts, the actual
masters pulled from Tally). Unmatched name → HITL, not a invented ledger. Every interpolated
string is XML-entity escaped. Export is W2 only.

---

## 7. Voice & regional terms — Whisper (`voice_whisper.ts`)

**Engine:** `whisper.cpp` via `child_process`. **Not** Python, **not** `faster-whisper`,
**not** `voice_whisper.py`. Spec: `File 10.md` §5. Vocabulary builder: `File 11.md` §4.

Indian business terms (Challan, Bilty, Maal, Hundi, GSTIN, E-Way Bill) and vendor names
(Sharma Logistics, Moradabad Brass) are exactly the tokens a general ASR model distorts.

```
custom_vocabulary  →  memory/vocabulary.ts  →  whisper.cpp --prompt
```

**The cap is the safety property.** Injection is:

1. Scoped to the sender (this contact's vendors and terms), not "every verified name in the
   database".
2. Ordered by `frequency_count` descending.
3. **Hard-stopped at 200 tokens** (`CLAUDE.md` §6a). Truncate. Never exceed.

An unbounded prompt makes Whisper emit vocabulary it never heard. A spuriously inserted
vendor name that later informs a payment is the failure this cap exists to prevent. Terms
enter `custom_vocabulary` only from rows a human already approved.

A transcript is `source='voice'` draft text. It is never an approval and never a voucher.

ffmpeg and `whisper.cpp` are spawned with timeouts, never `detached: true`, and tree-killed
on hang or shutdown (`File 10.md` §5 / `CLAUDE.md` W10). A corrupt WhatsApp `.ogg` must fail
in ffmpeg (`FFMPEG_TIMEOUT_MS`), not hang the C++ binary.

---

## 8. Hinglish & Devanagari — Ferb (`ferb_lang.ts`)

**Bootstrap model:** `qwen2.5:14b` (shares the router). **Distilled target:** `gwen-ferb:v2`
(1.5B) after the W8 eval gate. Ferb does not load a second large model at `bootstrap`.

Numbers are supplied by W7 **before** Ferb runs (`CLAUDE.md` W6). Ferb localises wording.
Three structural rules, of which rule 1 is enforced in TypeScript, not only in the prompt:

| Rule | Meaning | Enforcement |
| :--- | :--- | :--- |
| **1. Number invariance** | Numerals, ₹ amounts, GSTINs, invoice numbers, and dates in the Ben-supplied input appear byte-identical in the output | Gwen Pass 2: extract those tokens from the input; every one must occur in the output. Fail → one retry with the list of missing tokens → then HITL |
| **2. Phonetic Hinglish** | Conversational Latin script (`Bhai, Sharma Logistics ka ₹4,500 ka bill confirm ho gaya hai`) | Prompt + `linguistic_preferences` (max 5 phrase pairs, `CLAUDE.md` §6a) |
| **3. Formal Devanagari** | Official Hindi when `mode='hindi_formal'` | Prompt. Still bound by rule 1 — `₹4,500.00` is not rewritten as `चार हजार पांच सौ` |

Ferb must not "correct" a total, "fix" a GST split, or translate a number into words unless
the human asked for a prose amount **and** the digits remain in the same message.

---

## 9. Audit discrepancies — Jarvis (`jarvis_auditor.ts`)

**Model:** `deepseek-r1:8b` (chain-of-thought). **Writes:** none. Spec: `File 10.md` §2.

CoT is how Jarvis *explains*. It is not how differences are *computed*. Ben subtracts in
TypeScript from the rows Jarvis was handed; Jarvis narrates what the difference means.
`<think>` traces are stripped before storage. A finding is an opinion until a human acts.

---

## 10. Packages this adds to `@gwen/backend`

Recorded here and in `CLAUDE.md` §6b per the "no silent package" rule.

| Package | Purpose | Note |
| :--- | :--- | :--- |
| `pdfjs-dist` | Digital PDF text + tables; pull embedded images from scans | CPU, 0 VRAM. Not `pdfplumber` / `pypdf` |
| `exceljs` | `.xlsx` cell values | CPU, 0 VRAM. Not `openpyxl`. Do not evaluate formulas |
| `csv-parse` | `.csv` rows | CPU, 0 VRAM. Same ingest contract as exceljs |

`sharp` is already recorded (`File 13.md`). No new embedding model, no Python PDF/Excel
library, no Node canvas addon.

---

## 11. Rejected from the source draft (do not resurrect)

| Draft said | Why it is illegal here | Legal substitute |
| :--- | :--- | :--- |
| `pdfplumber` / `pypdf` | Python in the runtime | `pdfjs-dist` |
| `openpyxl` | Python in the runtime | `exceljs` |
| `voice_whisper.py` / `faster-whisper` | Python in the runtime | `voice_whisper.ts` + `whisper.cpp` |
| Hardcoded CGST 9% + SGST 9% / IGST 18% | Invents a slab; missing GSTIN would silently tax | `determineTaxType()` + line `taxRate`; `UNKNOWN` → HITL |
| Inject *all* verified vendor names into Whisper | Unbounded prompt; Whisper will utter them | Sender-scoped `custom_vocabulary`, ≤200 tokens |
| Grey parses Excel | Grey drafts SQL; it does not read files | `ingest/spreadsheet.ts` then W7/W11 |
| Tesseract on handwriting | Confident wrong digits on Indian receipts (`File 12.md` §7) | Stark VL after `sharp` |
| Loading Ferb 1.5B at bootstrap | Distilled tag exists only after W8 | `qwen2.5:14b` until `MODEL_TIER=distilled` and `gwen-ferb:v2` is promoted |

---

## 12. Where this lands in the build order

Not a new phase. Each competency ships with the subsystem that already owns it:

| Competency | Lands with | File |
| :--- | :--- | :--- |
| MIME router + `pdfjs-dist` + `exceljs` / `csv-parse` | **Phase 2**, with Stark | this file; `File 12.md` §7; `File 13.md` §1 |
| `sharp` normalisation + VL handwriting | **Phase 2** | `File 13.md` §1, `File 05.md` |
| Ben GST type/rate, Rs 0.50, FY vouchers, XML | **Phase 4** | `File 05.md`, `File 13.md` §5 |
| Whisper `--prompt` biasing | **Phase 7** engine, **Phase 8** vocabulary table | `File 10.md` §5, `File 11.md` §4 |
| Ferb number-invariance Pass 2 | **Phase 5** | `File 05.md` §4; this file §8 |
| Jarvis explains, Ben subtracts | **Phase 7** | `File 10.md` §2 |

Cursor build prompt: `File 09.md` Prompt 7.

---

## 13. Definition of done (this file)

A change that touches intake, GST, voice, or Ferb is not done unless:

1. The MIME router picked a CPU lane for digital PDF / xlsx / csv and did not load VL for
   those.
2. Scanned PDFs used an embedded page image + `sharp`, not a new canvas package.
3. Excel cached formula results were treated as observed data; Ben's recompute is what was
   stored.
4. Grey did not open a workbook.
5. GST **type** came from GSTIN state codes and GST **rate** came from the line — no `0.18`
   constant. `documentType` was read from the page, not inferred from zero tax, and a zero-tax
   total was accepted only on a `BILL_OF_SUPPLY`.
5a. The MIME lane was chosen on magic bytes (`file-type`), and a PDF took the CPU lane only
   above `PDF_TEXT_MIN_CHARS_PER_PAGE`, within `PDF_MAX_PAGES`.
6. Whisper's `--prompt` was sender-scoped and ≤200 tokens. ffmpeg/whisper used timeouts and
   were tree-killed on hang; never `detached`.
7. Ferb output contained every numeral and ₹ amount from its Ben-supplied input.
8. Jarvis explained a difference Ben had already computed.
9. No Python PDF, Excel, or ASR library entered `packages/backend`.
