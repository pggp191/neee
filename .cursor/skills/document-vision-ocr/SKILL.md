---
name: document-vision-ocr
description: >
  Implements Gwen document intake: sharp ImagePreprocessor, Stark VL OCR, PDF text-layer vs
  scanned raster, W1 retry at higher edge px. Use when working on Stark, OCR, camera photos,
  WhatsApp media bills, sharp, or image normalisation. Never use tesseract for invoice totals.
---

# Document vision (Cursor adapter)

Vendor clones: `skills/document-vision-ocr/` (`SKILL.md` + `sharp-main`). `tesseract.js` was removed.
Implementation target: `packages/backend/src/utils/image_preprocessor.ts`, `agents/stark_vision.ts`,
and `ingest/{mime_router,pdf_text,spreadsheet}.ts` (`File 14.md`).
Workflow **W1**. Owner **Stark**. Totals **Ben**.

## Pipeline

1. Save the **original** under `uploads/documents/`.
2. `ingest/mime_router.ts` on **magic bytes** (`file-type`), never extension or Content-Type:
   - Digital PDF: text layer only if per-page chars ≥ `PDF_TEXT_MIN_CHARS_PER_PAGE` (start 50) → `pdfjs-dist` (CPU, 0 VRAM). No VL.
   - Scanned PDF / thin text layer → embedded page image → step 3. Cap `PDF_MAX_PAGES` (20) **before** parsing; over cap is Telegram escalation, not a silent drop.
   - `.xlsx` / `.csv` → `exceljs` / `csv-parse`. Grey does not open the file.
   - `image/*` → step 3.
3. `ImagePreprocessor.normaliseForOcr(buffer, maxEdgePx)` — sharp: `failOn: 'error'`, `.rotate()`,
   `.resize(max, max, { fit: 'inside', withoutEnlargement: true })`, JPEG quality 85, keep colour.
4. Stark (`env.MODEL_VISION`) extracts fields + confidence. No arithmetic. `documentType` is read off the page (`TAX_INVOICE` / `BILL_OF_SUPPLY` / `RECEIPT` / `OTHER` / `UNKNOWN`) — **no Zod default** (do not fabricate `TAX_INVOICE` at `confidence: 1.0`).
5. Pass 2: Zod `ExtractedInvoiceSchema` + Ben recompute. Mismatch > ₹0.50 → one retry
   (vision: `STARK_IMAGE_RETRY_EDGE_PX`; PDF/xlsx/csv: re-run CPU extractor — **not** VL).
   Still bad → Telegram + `audit_logs`.
6. Persist `pending`, `expires_at = now+24h`, outbox approval card in the same transaction.

## PDF / Excel

- Digital PDF: `pdfjs-dist` only above `PDF_TEXT_MIN_CHARS_PER_PAGE`. A stamp or page number is not "born-digital". Still Ben + HITL.
- Scanned PDF: embedded image (not a Node canvas addon), then the image path above. `PDF_MAX_PAGES` before parse — sharp's 268 MP guard is per image.
- Spreadsheets: cell **values**. Cached formula results are observed data, never stored totals.
- Route on magic bytes (`file-type`), not the attacker-supplied extension or Content-Type.

## Forbidden

- Overwriting the original file
- tesseract.js (or any OCR) writing `total_amount`
- Sending raw camera bytes to Ollama
- Python `pdfplumber` / `pypdf` / `openpyxl` / EasyOCR sidecars
- Loading `qwen2.5vl` because a digital PDF failed Zod
- Letting Grey parse a workbook (`gwen-grounding`)
- Skipping HITL because "OCR confidence was high"
