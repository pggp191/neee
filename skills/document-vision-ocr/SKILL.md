---
name: document-vision-ocr
description: >
  Pattern library for Node image normalisation (sharp).
  Use when implementing Stark intake, ImagePreprocessor, camera/WhatsApp photo handling, or PDF rasterisation.
  Never use tesseract for invoice totals. Sharp does not replace Ben's recompute or HITL.
---

# Document vision / OCR — vendor pattern library

This folder is **source material**, not Gwen's runtime. Cursor-facing instructions live in
`.cursor/skills/document-vision-ocr/SKILL.md`. Read that adapter first.

## What is in here

| Clone | Use for |
| :--- | :--- |
| `sharp-main/` | libvips resize, EXIF rotate, JPEG output, decompression-bomb guard |

`tesseract.js` was removed. Stark is a VL model. Do not re-add tesseract as invoice OCR.

## Gwen mapping (W1)

```
file in → save ORIGINAL under uploads/documents/
  → ingest/mime_router.ts (magic bytes via file-type, not extension)
      digital PDF  → pdfjs-dist only if per-page chars ≥ PDF_TEXT_MIN_CHARS_PER_PAGE
      pages > PDF_MAX_PAGES → Telegram escalate, do not parse
      xlsx / csv   → exceljs / csv-parse (0 VRAM)
      scan / photo → ImagePreprocessor.normaliseForOcr()  // sharp, BUFFER
                   → Stark extracts fields + confidence  // no math, no documentType default
  → Zod + Ben recompute → HITL
```

Owner agent: **Stark**. Math owner: **Ben**. Workflow: **W1**. Spec: **`File 14.md`**.

## Hard rules

- Stark never sees a raw camera photo. `rotate()` then `resize()` to `STARK_IMAGE_MAX_EDGE_PX`.
- The normaliser returns a **buffer**. Never overwrite the file on disk.
- Resolution is the **retry** dimension (`STARK_IMAGE_RETRY_EDGE_PX`). Still one retry.
- Keep colour (stamps, red-ink corrections). No grayscale "optimisation".
- PDFs do not go through sharp. Digital PDF → `pdfjs-dist` (`File 14.md`). Scanned PDF →
  embedded page image, then this preprocessor. `.xlsx` / `.csv` never touch sharp or VL.
- Do not add tesseract.js, a second embedding model, a Python OCR sidecar, or `pdfplumber` / `openpyxl`.

## Where to look in the clones

- sharp: constructor options (`failOn`, 268 MP guard), `.rotate()`, `.resize({ fit: 'inside' })`, JPEG/mozjpeg
