# Architecture Plan — File 05 of 13: Agent Subsystems (Stark OCR, Ben ERP/Tally, Stacy WhatsApp, Ferb Language)

This file defines the implementation of the four specialized sub-agents:

  

1. **Stark (`stark_vision.ts`)**: Vision & Handwritten OCR parser with confidence scoring using `qwen2.5vl:7b`.
    
      
    
2. **Ben (`ben_vault.ts`)**: ERP integration, fuzzy ledger matching, and Tally XML voucher generator.
    
      
    
3. **Stacy (`stacy_comms.ts`)**: WhatsApp Web client with policy engine (Allowlist vs. HITL).
    
      
    
4. **Ferb (`ferb_lang.ts`)**: Dual-stream Hindi (Devanagari) and Hinglish (Latin) linguistic engine.
    
      
    

### 1. Stark: Vision & Handwritten OCR Extractor (`packages/backend/src/agents/stark_vision.ts`)

Uses native Ollama (`qwen2.5vl:7b`) **only for photographs and scanned PDFs**. Born-digital PDFs and spreadsheets take the CPU lanes in `ingest/` (`File 14.md`) and never load the vision model. The VL path still parses handwritten receipts and photographed bills into strictly typed schemas with confidence ratings.

  

TypeScript

```
import fs from 'fs/promises';
import { env } from '../config/env.js';
import { ExtractedInvoiceSchema, type ExtractedInvoice } from '@gwen/shared';
import { ImagePreprocessor } from '../utils/image_preprocessor.js';

export interface StarkOcrResult {
  extractedData: ExtractedInvoice;
  overallConfidence: number;
  rawJson: string;
}

export class StarkVisionAgent {
  /**
   * Extracts structured data and confidence scores from an image file.
   */
  public static async parseDocument(
    imagePath: string,
    feedbackPrompt?: string,
    maxEdgePx: number = env.STARK_IMAGE_MAX_EDGE_PX
  ): Promise<StarkOcrResult> {
    const rawBuffer = await fs.readFile(imagePath);

    // Never send a raw camera photo. A 4000px image becomes thousands of visual
    // patch tokens: slow, and an OOM risk on a card already swapping five large
    // models. The normaliser returns a BUFFER and never touches the file on
    // disk, which model_training_dataset.image_path still points at.
    //
    // maxEdgePx is a parameter, not a constant, because resolution is the
    // retry dimension: Gwen re-runs the ONE retry W1 permits at
    // STARK_IMAGE_RETRY_EDGE_PX before escalating. See File 13 section 1.
    const { buffer } = await ImagePreprocessor.normaliseForOcr(rawBuffer, maxEdgePx);
    const base64Image = buffer.toString('base64');

    const systemPrompt = `You are Stark, an expert OCR vision agent specialized in handwritten and digital Indian accounting receipts, bills, and vouchers.
Extract key fields strictly in valid JSON with confidence scores (0.00 to 1.00) per field.

Report ONLY what is visibly printed or written on the document. Never calculate, correct,
or infer a number. If a field is absent, omit it — do not compute it from the others.
Omit any field you cannot actually read rather than guessing a plausible value.

Required JSON format:
{
  "vendorName": { "value": "string", "confidence": 0.95 },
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
      "totalAmount": { "value": 4000.00, "confidence": 0.90 }
    }
  ],
  "rawSummaryNotes": "Brief observation about handwriting clarity or discrepancies."
}
A GSTIN is exactly 15 characters: 2 digits, 5 letters, 4 digits, 1 letter, 1 alphanumeric,
the letter Z, then 1 alphanumeric. Report it verbatim; do not repair a partial one.
Do NOT wrap output in markdown tags. Return raw JSON only.`;

    const userPrompt = feedbackPrompt 
      ? `Re-evaluating with feedback: ${feedbackPrompt}. Please correct and parse accurately.` 
      : 'Extract all invoice fields, amounts, and dates from this image.';

    const response = await fetch(`${env.OLLAMA_BASE_URL}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env.MODEL_VISION,
        system: systemPrompt,
        prompt: userPrompt,
        images: [base64Image],
        stream: false,
        format: 'json',
        options: { temperature: 0.1 },
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama Stark OCR failed with status ${response.status}`);
    }

    const data = (await response.json()) as { response: string };
    const parsedJson = JSON.parse(data.response);

    // Validate through Shared Zod Schema
    const validatedData = ExtractedInvoiceSchema.parse(parsedJson);

    // Calculate weighted overall confidence
    const vendorConf = validatedData.vendorName.confidence;
    const amountConf = validatedData.totalAmount.confidence;
    const dateConf = validatedData.invoiceDate.confidence;
    const overallConfidence = (vendorConf * 0.4 + amountConf * 0.4 + dateConf * 0.2);

    return {
      extractedData: validatedData,
      overallConfidence: Number(overallConfidence.toFixed(2)),
      rawJson: data.response,
    };
  }
}
```

### 2. Ben: ERP & Tally XML Bridge (`packages/backend/src/agents/ben_vault.ts`)

Handles ERP ground-truth matching and generates native Tally XML requests over HTTP (port 9000).

  

TypeScript

```
import { db } from '../db/client.js';
import { knowledgeLedgers, ledgerAliases } from '../db/schema.js';
import { env } from '../config/env.js';
import { eq } from 'drizzle-orm';
import Fuse from 'fuse.js';
import type { ExtractedInvoice, TallySyncVoucherPayload } from '@gwen/shared';
import { determineTaxType, isZeroTaxAcceptable } from '@gwen/shared';

/** OCR vendor strings are normalised the same way ledger_aliases.raw_vendor_name is written. */
function normaliseVendorName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Vendor names, narrations, and ledger names all originate in OCR of a document
 * supplied by whoever sent it. "Sharma & Co" alone produces malformed XML, and a
 * crafted string can close a tag and open another inside a Tally import.
 * Numbers are safe via toFixed(2); every string is not.
 */
const xmlEscape = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export class BenVaultAgent {
  /**
   * Deterministic matching: exact ledger_aliases first, then fuse.js.
   * Unmatched is HITL — never invent a ledger from the OCR string.
   */
  public static async matchLedger(
    rawVendorName: string
  ): Promise<{ matched: boolean; ledgerGuid?: string; ledgerName?: string }> {
    const cleanName = normaliseVendorName(rawVendorName);

    const [aliasMatch] = await db
      .select({
        ledgerGuid: ledgerAliases.ledgerGuid,
        ledgerName: knowledgeLedgers.name,
      })
      .from(ledgerAliases)
      .innerJoin(knowledgeLedgers, eq(ledgerAliases.ledgerGuid, knowledgeLedgers.guid))
      .where(eq(ledgerAliases.rawVendorName, cleanName))
      .limit(1);

    if (aliasMatch) {
      return { matched: true, ledgerGuid: aliasMatch.ledgerGuid, ledgerName: aliasMatch.ledgerName };
    }

    const allLedgers = await db.select().from(knowledgeLedgers);
    const fuse = new Fuse(allLedgers, {
      keys: ['name'],
      includeScore: true,
      threshold: env.FUSE_LEDGER_THRESHOLD, // 0.30; lower is closer. CLAUDE.md §6b
    });
    const searchResults = fuse.search(cleanName);
    const top = searchResults[0];
    if (top && top.score !== undefined && top.score <= env.FUSE_LEDGER_THRESHOLD) {
      return {
        matched: true,
        ledgerGuid: top.item.guid,
        ledgerName: top.item.name,
      };
    }

    return { matched: false };
  }

  /**
   * Pure TypeScript. Never an LLM. Call this before persisting invoices.total_amount
   * and before the Rs 0.50 Pass 2 check is allowed to pass.
   */
  public static recomputeTotals(extracted: ExtractedInvoice): {
    subtotal: number;
    taxAmount: number;
    grandTotal: number;
    taxType: ReturnType<typeof determineTaxType>;
    zeroTaxAcceptable: boolean;
    hitlReason?: string;
  } {
    const documentType = extracted.documentType?.value;
    const lineRates = extracted.lineItems.map((line) => line.taxRate.value);
    const zeroTaxAcceptable = isZeroTaxAcceptable(documentType, lineRates);
    const taxType = determineTaxType(extracted.vendorGstin?.value, extracted.buyerGstin?.value);

    if (taxType === 'UNKNOWN') {
      return { subtotal: 0, taxAmount: 0, grandTotal: 0, taxType, zeroTaxAcceptable, hitlReason: 'UNKNOWN_TAX_TYPE' };
    }
    if (documentType !== 'BILL_OF_SUPPLY' && documentType !== 'TAX_INVOICE') {
      return { subtotal: 0, taxAmount: 0, grandTotal: 0, taxType, zeroTaxAcceptable, hitlReason: 'DOCUMENT_TYPE_HITL' };
    }

    let subtotal = 0;
    let taxAmount = 0;
    for (const line of extracted.lineItems) {
      if (line.taxRate.value === null) {
        return { subtotal: 0, taxAmount: 0, grandTotal: 0, taxType, zeroTaxAcceptable, hitlReason: 'TAX_RATE_NOT_FOUND' };
      }
      const lineSubtotal = line.quantity.value * line.unitPrice.value;
      subtotal += lineSubtotal;
      const rate = line.taxRate.value / 100;
      taxAmount += lineSubtotal * rate;
    }

    if (taxAmount === 0 && !zeroTaxAcceptable) {
      return { subtotal, taxAmount: 0, grandTotal: subtotal, taxType, zeroTaxAcceptable, hitlReason: 'ZERO_TAX_NOT_BILL_OF_SUPPLY' };
    }

    // BILL_OF_SUPPLY: tax is Rs 0 regardless of GSTIN state-code match.
    const appliedTax = documentType === 'BILL_OF_SUPPLY' ? 0 : taxAmount;
    const grandTotal = Math.round((subtotal + appliedTax) * 100) / 100;
    return { subtotal, taxAmount: appliedTax, grandTotal, taxType, zeroTaxAcceptable };
  }

  /**
   * Builds native Tally XML Envelope for voucher insertion.
   */
  public static buildTallyVoucherXml(payload: TallySyncVoucherPayload): string {
    const formattedDate = payload.date.replace(/-/g, ''); // YYYYMMDD format for Tally

    return `
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="${xmlEscape(payload.voucherType)}" ACTION="Create">
            <DATE>${formattedDate}</DATE>
            <!-- Idempotency. The deterministic invoice UUID, and the ONLY field
                 the pre-flight existence check queries on. Never a counter. -->
            <VOUCHERKEY>${xmlEscape(payload.voucherKey)}</VOUCHERKEY>
            <REFERENCE>${xmlEscape(payload.voucherKey)}</REFERENCE>
            <!-- Human-readable '2026-27/PUR/0142'. Allocated once and reused;
                 see File 13 section 5. Absent until the invoice is exported. -->
            ${payload.voucherNumber ? `<VOUCHERNUMBER>${xmlEscape(payload.voucherNumber)}</VOUCHERNUMBER>` : ''}
            <NARRATION>${xmlEscape(payload.narration)}</NARRATION>
            <VOUCHERTYPENAME>${xmlEscape(payload.voucherType)}</VOUCHERTYPENAME>
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${xmlEscape(payload.ledgerName)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>${payload.amount.toFixed(2)}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            ${payload.lineItems.map(item => `
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${xmlEscape(item.itemLedger)}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>${item.isDebit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
              <AMOUNT>-${item.amount.toFixed(2)}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>
            `).join('')}
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`.trim();
  }

  /**
   * Posts XML to Tally Prime on local port 9000 with timeout handling.
   */
  public static async pushToTally(xmlPayload: string): Promise<{ success: boolean; responseText: string }> {
    if (!env.TALLY_SYNC_ENABLED) {
      console.log('[Ben ERP] Tally Sync is disabled in .env. Skipping XML post (Stub mode).');
      return { success: true, responseText: '<RESPONSE>Stub Success</RESPONSE>' };
    }

    const tallyUrl = `http://${env.TALLY_HOST}:${env.TALLY_PORT}`;

    const response = await fetch(tallyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml;charset=utf-8' },
      body: xmlPayload,
      signal: AbortSignal.timeout(5000), // 5s timeout
    });

    const responseText = await response.text();
    const isSuccess = response.ok && !responseText.includes('<LINEERROR>');

    return { success: isSuccess, responseText };
  }
}
```

### 3. Stacy: WhatsApp Client & Policy Engine (`packages/backend/src/agents/stacy_comms.ts`)

Evaluates inbound contacts against the database policy rules (Auto-Reply vs. HITL). If the WhatsApp WebSocket is silent for more than 60 seconds, the dead-man's switch sends a Telegram alert with a fresh QR code.

  

TypeScript

```
import { db } from '../db/client.js';
import { contactPolicies, outboxEvents, auditLogs } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { env } from '../config/env.js';
import type { PolicyType } from '@gwen/shared';

export class StacyCommsAgent {
  private static lastHeartbeatAt = Date.now();
  private static deadManTimer: ReturnType<typeof setInterval> | null = null;
  private static disconnectAlertSent = false;
  private static latestQrDataUrl: string | null = null;

  /**
   * Evaluates inbound WhatsApp sender against database allowlist policy.
   */
  public static async evaluateInboundMessage(phoneNumber: string, messageText: string, mediaPath?: string) {
    const [policy] = await db
      .select()
      .from(contactPolicies)
      .where(eq(contactPolicies.phoneNumber, phoneNumber));

    const policyType: PolicyType = policy ? policy.policyType : 'HITL_APPROVAL';

    console.log(`[Stacy] Evaluating message from ${phoneNumber}. Policy: ${policyType}`);

    if (policyType === 'IGNORED') {
      return { actionTaken: 'IGNORED' };
    }

    if (policyType === 'AUTO_REPLY') {
      // 1. In allowlist: Auto-respond grounded in DB data
      return {
        actionTaken: 'AUTO_REPLY',
        requiresApproval: false,
      };
    }

    // 2. Default / HITL: Queue approval card in Telegram
    await db.insert(outboxEvents).values({
      eventType: 'TELEGRAM_APPROVAL_REQUEST',
      payload: {
        type: 'WHATSAPP_HITL',
        senderPhone: phoneNumber,
        contactName: policy?.contactName || 'Unknown Contact',
        messageText,
        mediaPath,
      },
      status: 'queued',
    });

    await db.insert(auditLogs).values({
      action: 'WHATSAPP_HITL_QUEUED',
      actor: 'STACY_AGENT',
      entityId: phoneNumber,
      metadata: { messageText, mediaPath },
    });

    return {
      actionTaken: 'QUEUED_FOR_TELEGRAM_HITL',
      requiresApproval: true,
    };
  }

  /**
   * Dead-Man's Switch: if WhatsApp WebSocket is silent for > 60s, alert Telegram with a fresh QR.
   */
  public static startSessionWatch() {
    if (this.deadManTimer) return;
    this.deadManTimer = setInterval(async () => {
      const silentForMs = Date.now() - this.lastHeartbeatAt;
      if (silentForMs > 60_000 && !this.disconnectAlertSent) {
        this.disconnectAlertSent = true;
        await this.sendDisconnectAlert();
      }
    }, 5_000);
  }

  public static onWhatsAppReady() {
    this.lastHeartbeatAt = Date.now();
    this.disconnectAlertSent = false;
    this.startSessionWatch();
  }

  public static onWhatsAppHeartbeat() {
    this.lastHeartbeatAt = Date.now();
    this.disconnectAlertSent = false;
  }

  public static onQrCode(qrDataUrl: string) {
    this.latestQrDataUrl = qrDataUrl;
  }

  public static onWhatsAppDisconnected() {
    this.lastHeartbeatAt = 0;
  }

  private static async sendDisconnectAlert() {
    const caption =
      '🚨 *Stacy WhatsApp session dropped*\n\nNo heartbeat for 60 seconds. Rescan the QR below to restore the session.';

    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
        text: caption,
        parse_mode: 'Markdown',
      }),
    });

    if (this.latestQrDataUrl) {
      await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_ADMIN_CHAT_ID,
          photo: this.latestQrDataUrl,
          caption: 'Scan this QR in WhatsApp → Linked Devices.',
        }),
      });
    }

    await db.insert(outboxEvents).values({
      eventType: 'TELEGRAM_ALERT',
      payload: { type: 'WHATSAPP_DISCONNECT', silentForMs: 60_000 },
      status: 'queued',
    });
  }
}
```

### 4. Ferb: Hindi & Hinglish Linguistic Engine (`packages/backend/src/agents/ferb_lang.ts`)

The three structural rules below are **law**, not flavour. Rule 1 is enforced by Gwen Pass 2 in TypeScript (`File 14.md` §8): every numeral, ₹ amount, GSTIN, invoice number, and date from the Ben-supplied input must appear byte-identical in the output. A prompt that says "never alter numbers" is not sufficient on its own.

Translates and formats accounting messages into natural Devanagari Hindi or conversational Latin-script Hinglish.

  

TypeScript

```
import { env } from '../config/env.js';
import { formatInr } from '@gwen/shared';

export type LanguageMode = 'hindi_formal' | 'hinglish_conversational' | 'english_standard';

export class FerbLanguageAgent {
  /**
   * Generates localized messages preserving financial figures accurately.
   */
  public static async formatMessage(
    summaryData: { vendor: string; amount: number; invoiceNo?: string },
    mode: LanguageMode
  ): Promise<string> {
    if (mode === 'english_standard') {
      return `Invoice from ${summaryData.vendor} for ${formatInr(summaryData.amount)} is ready for approval.`;
    }

    const systemPrompt = `You are Ferb, a linguistic engine specializing in business Hindi and Indian colloquial Hinglish (Latin script).
Translate the given invoice summary into natural phrasing.
Strict rules:
1. NEVER alter numerical values or rupee symbols (₹).
2. For 'hinglish_conversational': Use natural Latin script (e.g. "Bhai, Sharma Logistics ka ₹4,500 ka bill confirm ho gaya hai").
3. For 'hindi_formal': Use clean Devanagari script (e.g. "शर्मा लॉजिस्टिक्स का ₹4,500 का बिल सत्यापन के लिए तैयार है।").
Return ONLY the formatted sentence.`;

    const prompt = `Target Mode: ${mode}\nData: Vendor=${summaryData.vendor}, Amount=${formatInr(summaryData.amount)}, InvoiceNo=${summaryData.invoiceNo || 'N/A'}`;

    const response = await fetch(`${env.OLLAMA_BASE_URL}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env.MODEL_ROUTER,
        system: systemPrompt,
        prompt,
        stream: false,
        options: { temperature: 0.2 },
      }),
    });

    if (!response.ok) {
      // Fallback to template if local model is busy. Amounts still go through formatInr()
      // (Indian grouping). Devanagari body is the hindi_formal mode; digits stay ASCII.
      const amount = formatInr(summaryData.amount);
      return mode === 'hindi_formal'
        ? `${summaryData.vendor} ka ${amount} ka bill prapt hua.`
        : `${summaryData.vendor} ka ${amount} ka bill check ho gaya hai.`;
    }

    const result = (await response.json()) as { response: string };
    return result.response.trim();
  }
}
```

File 05 delivers all four specialized agents with schema validation, Ollama connectivity, and Tally/WhatsApp bridges.

  

Whenever you are ready, say **"continue"** to proceed to **File 06: Telegram Bot & Human-in-the-Loop (HITL) Engine**.