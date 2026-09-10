import { readFile } from 'node:fs/promises';
import { ExtractedInvoiceSchema, STARK_EXEMPLAR_CAP, type ExtractedInvoice } from '@gwen/shared';
import { env } from '../config/env.js';
import { ImagePreprocessor } from '../utils/image_preprocessor.js';
import { ollamaGenerate } from '../utils/ollama.js';

export interface StarkOcrResult {
  extractedData: ExtractedInvoice;
  overallConfidence: number;
  rawJson: string;
  edgePx: number;
}

const SYSTEM_PROMPT = `You are Stark, an expert OCR vision agent specialised in Indian receipts, bills, and vouchers.
Extract key fields strictly as JSON with confidence scores (0.00 to 1.00) per field.

Report ONLY what is visibly printed or written. Never calculate, correct, or infer a number.
If a field is absent, omit it. Do not guess a document type — if you cannot read TAX INVOICE,
BILL OF SUPPLY, RECEIPT, or similar on the page, omit documentType.

Optional per-field boundingBox uses milli units (0-1000 of the page). Omit the box if you cannot localise the field.

Required JSON shape:
{
  "vendorName": { "value": "string", "confidence": 0.95, "boundingBox": { "x": 40, "y": 60, "width": 400, "height": 50, "unit": "milli" } },
  "documentType": { "value": "TAX_INVOICE|BILL_OF_SUPPLY|RECEIPT|OTHER|UNKNOWN", "confidence": 0.80 },
  "vendorGstin": { "value": "27AAAPA1234A1Z5", "confidence": 0.88 },
  "buyerGstin": { "value": "29AAAPB5678B1Z3", "confidence": 0.86 },
  "invoiceNumber": { "value": "string", "confidence": 0.90 },
  "invoiceDate": { "value": "YYYY-MM-DD", "confidence": 0.85 },
  "subtotal": { "value": 4000.00, "confidence": 0.90 },
  "cgstAmount": { "value": 250.00, "confidence": 0.88 },
  "sgstAmount": { "value": 250.00, "confidence": 0.88 },
  "igstAmount": { "value": 0.00, "confidence": 0.88 },
  "totalAmount": { "value": 4500.00, "confidence": 0.94 },
  "currency": { "value": "INR", "confidence": 0.99 },
  "lineItems": [
    {
      "description": { "value": "Item name", "confidence": 0.90 },
      "hsnCode": { "value": "8471", "confidence": 0.80 },
      "quantity": { "value": 2, "confidence": 0.95 },
      "unitPrice": { "value": 2000.00, "confidence": 0.90 },
      "taxRate": { "value": 18, "confidence": 0.80 },
      "totalAmount": { "value": 4000.00, "confidence": 0.90 }
    }
  ],
  "rawSummaryNotes": "Observation about handwriting or missing fields."
}
taxRate.value is the printed slab, or null if you cannot read a rate. 0 means you read zero.
A GSTIN is exactly 15 characters. Report it verbatim; do not repair a partial one.
Do NOT wrap output in markdown. Return raw JSON only.`;

/** Style references only. Never interpolate a verified amount, GSTIN, or date into this string. */
export const INFORMED_STARK_USER_PROMPT =
  'The first image is the invoice to extract. Additional images are handwriting STYLE references from the same vendor. Read the first image only. Do not copy numbers, dates, GSTINs, or invoice numbers from the reference crops.';

export class StarkVisionAgent {
  public static async parseDocument(
    imagePath: string,
    feedbackPrompt?: string,
    maxEdgePx: number = env.STARK_IMAGE_MAX_EDGE_PX,
  ): Promise<StarkOcrResult> {
    const rawBuffer = await readFile(imagePath);
    return this.parseImageBuffer(rawBuffer, feedbackPrompt, maxEdgePx);
  }

  public static async parseImageBuffer(
    rawBuffer: Buffer,
    feedbackPrompt?: string,
    maxEdgePx: number = env.STARK_IMAGE_MAX_EDGE_PX,
    exemplarCrops: Buffer[] = [],
  ): Promise<StarkOcrResult> {
    const { buffer, edgePx } = await ImagePreprocessor.normaliseForOcr(rawBuffer, maxEdgePx);
    const base64Image = buffer.toString('base64');
    const cropImages = exemplarCrops
      .slice(0, STARK_EXEMPLAR_CAP)
      .map((crop) => crop.toString('base64'));

    const userPrompt = cropImages.length
      ? INFORMED_STARK_USER_PROMPT
      : feedbackPrompt
        ? `Re-evaluating with feedback: ${feedbackPrompt}. Correct and parse accurately.`
        : 'Extract all invoice fields, amounts, dates, and document type from this image.';

    const rawJson = await ollamaGenerate({
      model: env.MODEL_VISION,
      system: SYSTEM_PROMPT,
      prompt: userPrompt,
      images: [base64Image, ...cropImages],
      format: 'json',
      temperature: 0.1,
    });

    const parsedJson: unknown = JSON.parse(rawJson);
    if (parsedJson && typeof parsedJson === 'object' && 'ingestLane' in parsedJson) {
      delete (parsedJson as { ingestLane?: unknown }).ingestLane;
    }
    const validatedData = ExtractedInvoiceSchema.parse(parsedJson);

    const overallConfidence = Number(
      (
        validatedData.vendorName.confidence * 0.4 +
        validatedData.totalAmount.confidence * 0.4 +
        validatedData.invoiceDate.confidence * 0.2
      ).toFixed(2),
    );

    return {
      extractedData: validatedData,
      overallConfidence,
      rawJson,
      edgePx,
    };
  }
}
