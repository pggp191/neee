# Architecture Plan — File 02 of 13: Monorepo Architecture & `@gwen/shared` Zod Contracts

This file establishes the monorepo workspace configuration and the `@gwen/shared` package, which houses the strictly typed Zod contracts used across the Fastify backend, Outbox workers, and React PWA.

  

### 1. Workspace Configuration

#### `pnpm-workspace.yaml`

YAML

```
packages:
  - 'packages/*'
```

`skills/` is **not** a workspace package. Vendor clones (BullMQ, Baileys, sharp, ollama, vite-plugin-pwa)
live there as read-only pattern libraries (`CLAUDE.md` rank 6). Adding them to this file would
make `pnpm install` and `pnpm -r` crawl those trees. Runtime dependencies are registry packages
in `packages/backend` / `packages/frontend-pwa`, never `file:../../skills/...`.

Nested `pnpm-workspace.yaml` files inside clones (for example
`skills/pwa-mobile-camera/vite-plugin-pwa-main/`) must not be used as the repo root. Always
install from `gwen-core/`.

#### Indexer isolation (create these with Prompt 1 — `File 09.md`)

The paralysis risk is the **editor**, not pnpm. Root `tsconfig.base.json` and package tsconfigs
must not `include` the vendor trees. Create alongside the workspace files:

| File | Purpose |
| :--- | :--- |
| `.cursorignore` | Cursor indexer skips `skills/**/*-master/**`, `skills/**/sharp-main/**`, `skills/**/vite-plugin-pwa-main/**`, `skills/**/ollama-main/**`, `skills/**/ollama-js-main/**`, `skills/**/bullmq-master/**`. Keep `.cursor/skills/` |
| `.vscode/settings.json` `files.watcherExclude` | Same globs so the file watcher does not recrawl clones |
| ESLint `ignorePatterns` | `skills/**` |
| Each `packages/*/tsconfig.json` | `"include": ["src/**/*"]` only |

Do **not** gitignore `skills/` — the adapters and SKILL.md files are source. Only stop TypeScript,
ESLint, and the indexer from parsing vendor source.

#### Root `package.json`

JSON

```
{
  "name": "gwen-core",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "build": "pnpm -r run build",
    "dev:backend": "pnpm --filter @gwen/backend dev",
    "dev:worker": "pnpm --filter @gwen/backend worker:dev",
    "dev:pwa": "pnpm --filter @gwen/frontend-pwa dev",
    "db:generate": "pnpm --filter @gwen/backend db:generate",
    "db:migrate": "pnpm --filter @gwen/backend db:migrate",
    "db:studio": "pnpm --filter @gwen/backend db:studio",
    "typecheck": "pnpm -r run typecheck"
  },
  "devDependencies": {
    "typescript": "^5.4.5",
    "tsx": "^4.7.2",
    "rimraf": "^5.0.5"
  }
}
```

#### Root `tsconfig.base.json`

JSON

```
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true
  },
  "exclude": [
    "node_modules",
    "dist",
    "skills",
    "adapters",
    "data",
    "uploads",
    "exports",
    "logs"
  ]
}
```

### 2. `@gwen/shared` Package Setup

#### `packages/shared/package.json`

JSON

```
{
  "name": "@gwen/shared",
  "version": "1.0.0",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": {
    "build": "rimraf dist && tsc",
    "dev": "tsc --watch",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "typescript": "^5.4.5"
  }
}
```

#### `packages/shared/tsconfig.json`

JSON

```
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "include": ["src/**/*"]
}
```

### 3. Zod Contract Schemas

#### A. Document & Invoice Extraction Schema (`packages/shared/src/schemas/document.ts`)

Defines the structure for OCR extraction (Stark) along with per-field confidence metrics.

> **Every numeric field here is an OBSERVATION, not a fact.** Stark reports what is printed or
> handwritten on the document. Ben recomputes subtotal, GST, and round-off in TypeScript and
> writes the authoritative figure to `invoices.total_amount`. A mismatch greater than ₹0.50
> fails Pass 2 and goes to HITL — it never reaches Tally.

> **The ₹0.50 rule cannot see a zero-tax document.** A composition dealer or an exempt
> supplier issues a Bill of Supply: valid GSTIN, no tax charged, no input tax credit for the
> buyer. `subtotal === total`, so the reconciliation passes cleanly and the document exports as
> a taxable purchase carrying no tax — which misfiles ITC. Arithmetic cannot catch this, so
> `documentType` carries it explicitly and `taxRate` is nullable rather than optional, keeping
> "not found" distinguishable from "genuinely 0%".

> **`documentType` must not carry a default, and never a fabricated confidence.** A proposed
> `.default({ value: 'TAX_INVOICE', confidence: 1.0 })` was rejected for two reasons. First, it
> is the same mistake this project already refused for GSTIN: `Gaps and Next Steps.md` item 1
> records that defaulting a missing GSTIN to intra-state was rejected because *"a default that
> is right most of the time is worse than no default — the flag gets cleared by a tired human
> who trusts the pre-filled value."* A defaulted `TAX_INVOICE` silently re-creates the exact ITC
> misfiling this field exists to prevent, and does it on the documents where extraction was
> weakest. Second, `confidence: 1.0` asserts perfect certainty about a field **nobody read**,
> which poisons every downstream confidence gate — `overall_confidence`, the 0.75 exemplar-echo
> threshold, and any future routing on confidence. An absent `documentType` is treated as
> `UNKNOWN` by Ben and goes to HITL, exactly like `taxType === 'UNKNOWN'`.

> **`OTHER` and `UNKNOWN` are not redundant.** `OTHER` means the page was read and it is some
> other kind of document. `UNKNOWN` means it could not be read at all. Both route to HITL today,
> but collapsing them would destroy the signal that tells you whether Stark is failing or your
> vendors are sending things the pipeline was never scoped for. `RECEIPT` likewise has **no**
> automatic tax treatment: a payment acknowledgement is not a purchase voucher, and until
> `CLAUDE.md` §3 gains a workflow for it, it is HITL.

  

TypeScript

```
import { z } from 'zod';

export const ConfidenceScoreSchema = z.number().min(0).max(1);

export const FieldWithConfidenceSchema = <T extends z.ZodTypeAny>(valueSchema: T) =>
  z.object({
    value: valueSchema,
    confidence: ConfidenceScoreSchema,
  });

// Standard 15-character Indian GSTIN:
// 2-digit state code | 5 letters PAN | 4 digits | 1 letter | entity code | 'Z' | checksum
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export const GstinFieldSchema = z.string().regex(GSTIN_REGEX, 'Invalid GSTIN format');

export const TaxTypeSchema = z.enum(['INTRA_STATE', 'INTER_STATE', 'UNKNOWN']);

/**
 * What kind of document this is, which is a SEPARATE question from the tax type.
 *
 * A composition dealer and an exempt supplier both issue a BILL_OF_SUPPLY: a valid
 * GSTIN on the page, zero tax charged, and no input tax credit for the buyer. Ben's
 * arithmetic reconciles such a bill perfectly (subtotal === total), so the Rs 0.50
 * rule cannot catch it. Without this discriminator the document is posted as a
 * taxable purchase carrying no tax, which misfiles ITC in Tally.
 *
 * UNKNOWN behaves like taxType UNKNOWN: stop and let a human pick. Never default.
 */
export const DocumentTypeSchema = z.enum([
  'TAX_INVOICE',     // GST charged; CGST+SGST or IGST per determineTaxType()
  'BILL_OF_SUPPLY',  // Composition / exempt / nil-rated. Zero tax is CORRECT here, not a miss
  'RECEIPT',         // Payment acknowledgement, not a purchase voucher -> HITL picks the treatment
  'OTHER',           // Read the page, it is some other document -> HITL
  'UNKNOWN',         // Could NOT read it. Distinct from OTHER, and also HITL
]);

export const LineItemSchema = z.object({
  id: z.string().uuid().optional(),
  description: FieldWithConfidenceSchema(z.string().min(1)),
  hsnCode: FieldWithConfidenceSchema(z.string()).optional(), // Required by Tally above the turnover threshold
  quantity: FieldWithConfidenceSchema(z.number().positive()),
  unitPrice: FieldWithConfidenceSchema(z.number().nonnegative()),
  // NOT `.optional()`. An absent key made "Stark could not read the rate" and "the rate
  // is genuinely 0%" the same value downstream, so a failed extraction became a
  // zero-rated invoice. `null` = not found (HITL). `0` = read as zero (legal on a
  // BILL_OF_SUPPLY, suspicious on a TAX_INVOICE).
  taxRate: FieldWithConfidenceSchema(z.number().nonnegative().nullable()),
  totalAmount: FieldWithConfidenceSchema(z.number().nonnegative()),
});

export const ExtractedInvoiceSchema = z.object({
  vendorName: FieldWithConfidenceSchema(z.string().min(1)),
  // Read off the page (a Bill of Supply must say so by law). Ben does not infer it
  // from "tax happened to be zero" — that is the failure mode this field exists for.
  //
  // NO DEFAULT, deliberately. See the note below on why defaulting to TAX_INVOICE
  // with confidence 1.0 would be worse than leaving this absent.
  documentType: FieldWithConfidenceSchema(DocumentTypeSchema).optional(),
  vendorGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  buyerGstin: FieldWithConfidenceSchema(GstinFieldSchema).optional(),
  invoiceNumber: FieldWithConfidenceSchema(z.string().min(1)).optional(),
  invoiceDate: FieldWithConfidenceSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)), // YYYY-MM-DD
  subtotal: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  // Observed tax splits. Ben recomputes these; never post these values to Tally directly.
  cgstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  sgstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  igstAmount: FieldWithConfidenceSchema(z.number().nonnegative()).optional(),
  totalAmount: FieldWithConfidenceSchema(z.number().positive()),
  currency: FieldWithConfidenceSchema(z.string().default('INR')),
  lineItems: z.array(LineItemSchema).default([]),
  rawSummaryNotes: z.string().optional(),
});

/**
 * Deterministic GST classification. Pure TypeScript — never an LLM decision.
 *
 * Same state code  -> CGST + SGST
 * Different codes  -> IGST
 * Either missing   -> UNKNOWN, which callers MUST escalate to HITL rather than assume.
 *
 * This answers WHICH LEDGERS, not WHETHER TAX APPLIES. A composition dealer in your
 * own state returns INTRA_STATE here and still charges nothing; `documentType` is the
 * field that decides that. Do not collapse the two — see DocumentTypeSchema.
 */
export function determineTaxType(
  vendorGstin?: string,
  buyerGstin?: string
): z.infer<typeof TaxTypeSchema> {
  if (!vendorGstin || !buyerGstin) return 'UNKNOWN';
  return vendorGstin.substring(0, 2) === buyerGstin.substring(0, 2)
    ? 'INTRA_STATE'
    : 'INTER_STATE';
}

/**
 * Is a zero-tax total legal on this document? Pure TypeScript, called by Ben before
 * the Rs 0.50 reconciliation is allowed to pass.
 *
 * Zero tax on a BILL_OF_SUPPLY is expected. Zero tax on a TAX_INVOICE means either
 * the vendor made an error or the extraction missed the tax block, and both of those
 * are HITL rather than a clean export.
 */
export function isZeroTaxAcceptable(
  documentType: z.infer<typeof DocumentTypeSchema> | undefined,
  lineRates: Array<number | null>
): boolean {
  // Absent is treated as UNKNOWN, never as TAX_INVOICE and never as acceptable.
  if (documentType !== 'BILL_OF_SUPPLY') return false;
  // A null rate is "not found", not "zero". Only an explicit 0 on every line qualifies.
  return lineRates.length > 0 && lineRates.every((rate) => rate === 0);
}

export const ApprovalStatusSchema = z.enum([
  'pending',           // Awaiting Telegram / PWA review
  'approved',          // Approved by Admin -> Stored safely in ERP DB
  'rejected',          // Discarded
  'exported_to_tally', // Synced during manual batch export
  'expired'            // Exceeded 24 hours without action
]);

export const InvoiceRecordSchema = z.object({
  id: z.string().uuid(),
  source: z.enum(['telegram', 'whatsapp', 'pwa']),
  imagePath: z.string(),
  extractedData: ExtractedInvoiceSchema,
  vendorGstin: z.string().nullable().optional(),
  buyerGstin: z.string().nullable().optional(),
  taxType: TaxTypeSchema.default('UNKNOWN'),           // Resolved by Ben, not by a model
  documentType: DocumentTypeSchema.default('UNKNOWN'), // Separate axis from taxType
  overallConfidence: ConfidenceScoreSchema,
  status: ApprovalStatusSchema,
  tallyVoucherGuid: z.string().nullable().optional(),
  createdByUserId: z.string().uuid().nullable().optional(), // RBAC ownership for clerks
  expiresAt: z.coerce.date(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});

export type ConfidenceScore = z.infer<typeof ConfidenceScoreSchema>;
export type TaxType = z.infer<typeof TaxTypeSchema>;
export type DocumentType = z.infer<typeof DocumentTypeSchema>;
export type LineItem = z.infer<typeof LineItemSchema>;
export type ExtractedInvoice = z.infer<typeof ExtractedInvoiceSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type InvoiceRecord = z.infer<typeof InvoiceRecordSchema>;
```

#### B. Transactional Outbox Event Contracts (`packages/shared/src/schemas/outbox.ts`)

Defines the schema for the atomic outbox queue that bridges Drizzle to Telegram and WhatsApp.

> **The outbox never touches Tally.** `TALLY_SYNC_VOUCHER` and `TALLY_PULL_MASTERS` were removed
> deliberately. An outbox event retries on failure, and a retried Tally post creates a duplicate
> voucher that cannot be cleanly reversed in accounting. Tally is reached only from the manual
> batch export route, which does its own pre-flight existence check. Do not re-add these members.

  

TypeScript

```
import { z } from 'zod';

// Outbox strictly handles asynchronous notifications and communications.
export const OutboxEventTypeSchema = z.enum([
  'TELEGRAM_APPROVAL_REQUEST',
  'TELEGRAM_ALERT',
  'WHATSAPP_SEND_REPLY',
]);

export const OutboxStatusSchema = z.enum(['queued', 'processing', 'completed', 'failed']);

// Payload: Request User Approval via Telegram Bot
export const TelegramApprovalPayloadSchema = z.object({
  invoiceId: z.string().uuid(),
  vendorName: z.string(),
  totalAmount: z.number(),
  currency: z.string().default('INR'),
  overallConfidence: z.number(),
  hasLowConfidenceFields: z.boolean(),
  lowConfidenceFieldsList: z.array(z.string()),
  photoUrl: z.string().optional(),
});

// Payload: Dispatch WhatsApp message via Stacy
export const WhatsAppReplyPayloadSchema = z.object({
  recipientPhone: z.string(),
  messageText: z.string(),
  conversationId: z.string().optional(),
  mediaUrl: z.string().optional(),
});

// NOTE: the Tally voucher payload deliberately lives in `vault.ts`, not here.
// It is a manual-export contract, not a dispatchable outbox event.

export const OutboxEventPayloadSchema = z.union([
  TelegramApprovalPayloadSchema,
  WhatsAppReplyPayloadSchema,
  z.record(z.unknown()),
]);

export const OutboxRecordSchema = z.object({
  id: z.string().uuid(),
  eventType: OutboxEventTypeSchema,
  payload: OutboxEventPayloadSchema,
  status: OutboxStatusSchema,
  retryCount: z.number().int().nonnegative(),
  maxRetries: z.number().int().positive().default(5),
  lastError: z.string().nullable().optional(),
  // Written AND compared from Postgres now() — never Node's clock (CLAUDE.md §2).
  nextRetryAt: z.coerce.date(),
  lockedAt: z.coerce.date().nullable().optional(),   // crash lease; reclaim past OUTBOX_LEASE_TIMEOUT_MS
  failedAt: z.coerce.date().nullable().optional(),
  alertedAt: z.coerce.date().nullable().optional(),  // set only after a SUCCESSFUL direct Telegram send
  createdAt: z.coerce.date(),
  processedAt: z.coerce.date().nullable().optional(),
});

export type OutboxEventType = z.infer<typeof OutboxEventTypeSchema>;
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;
export type TelegramApprovalPayload = z.infer<typeof TelegramApprovalPayloadSchema>;
export type WhatsAppReplyPayload = z.infer<typeof WhatsAppReplyPayloadSchema>;
export type OutboxRecord = z.infer<typeof OutboxRecordSchema>;
```

#### C. Contact Policy & Communication Rules (`packages/shared/src/schemas/policy.ts`)

Defines the permissions model for Stacy's automated vs. human-in-the-loop interactions.

  

TypeScript

```
import { z } from 'zod';

export const PolicyTypeSchema = z.enum([
  'AUTO_REPLY',       // Instant LLM grounded reply without human approval
  'HITL_APPROVAL',    // Generate draft -> alert Telegram -> wait for tap
  'INSTANT_ALERT',    // Notify on Telegram immediately with no automated reply
  'IGNORED',          // Silently log message to DB without responding
]);

export const ContactPolicySchema = z.object({
  id: z.string().uuid().optional(),
  phoneNumber: z.string().regex(/^\+?[1-9]\d{1,14}$/, 'Must be a valid international phone format'),
  contactName: z.string().min(1),
  policyType: PolicyTypeSchema,
  notes: z.string().optional(),
  allowedTopics: z.array(z.string()).default([]), // e.g. ["outstanding_balance", "ledger_statement"]
  createdAt: z.coerce.date().optional(),
  updatedAt: z.coerce.date().optional(),
});

export type PolicyType = z.infer<typeof PolicyTypeSchema>;
export type ContactPolicy = z.infer<typeof ContactPolicySchema>;

/**
 * One Stacy burst after STACY_BURST_WINDOW_MS closes (File 13 §3 / CLAUDE.md W3).
 * Documents are stubs — W1 owns OCR and totals. Voice is transcript text, or a timeout flag.
 */
export const BurstTextItemSchema = z.object({
  kind: z.literal('text'),
  body: z.string().min(1),
  receivedAt: z.coerce.date(),
});

export const BurstDocumentStubSchema = z.object({
  kind: z.literal('document'),
  intakeJobId: z.string().uuid(), // BullMQ / ingest id. NOT invoices.id — W1 inserts that after Ben
  mimeType: z.string().min(1),
  originalPath: z.string().min(1),
  receivedAt: z.coerce.date(),
});

export const BurstVoiceItemSchema = z.object({
  kind: z.literal('voice'),
  transcript: z.string(),
  sourcePath: z.string().min(1),
  timedOut: z.boolean().default(false),
  receivedAt: z.coerce.date(),
});

export const InboundBurstItemSchema = z.discriminatedUnion('kind', [
  BurstTextItemSchema,
  BurstDocumentStubSchema,
  BurstVoiceItemSchema,
]);

export const InboundBurstSchema = z.object({
  contactKey: z.string().min(1), // E.164 or group id
  items: z.array(InboundBurstItemSchema).min(1),
});

export type BurstTextItem = z.infer<typeof BurstTextItemSchema>;
export type BurstDocumentStub = z.infer<typeof BurstDocumentStubSchema>;
export type BurstVoiceItem = z.infer<typeof BurstVoiceItemSchema>;
export type InboundBurstItem = z.infer<typeof InboundBurstItemSchema>;
export type InboundBurst = z.infer<typeof InboundBurstSchema>;
```

#### D. Vault Query & Batch Export Contracts (`packages/shared/src/schemas/vault.ts`)

Ben's grounded read contracts and the manual Tally export payload. Nothing here is dispatchable
by the outbox worker — every export is initiated by an authenticated admin action.

  

TypeScript

```
import { z } from 'zod';

// ---------- Grounded read queries (Workflow W7) ----------

export const VaultQueryKindSchema = z.enum([
  'LEDGER_BALANCE',
  'INVOICE_STATUS',
  'VENDOR_HISTORY',
  'CONTACT_POLICY',
  'APPROVED_TOTALS',
]);

export const VaultQuerySchema = z.object({
  kind: VaultQueryKindSchema,
  ledgerName: z.string().optional(),
  invoiceId: z.string().uuid().optional(),
  phoneNumber: z.string().optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

// Every fact returned to an agent carries its provenance so Pass 2 can verify it.
export const VaultResultSchema = z.object({
  kind: VaultQueryKindSchema,
  rows: z.array(z.record(z.unknown())),
  rowCount: z.number().int().nonnegative(),
  queriedAt: z.coerce.date(),
});

// ---------- Manual batch export (Workflow W2) ----------

export const TallySyncVoucherPayloadSchema = z.object({
  invoiceId: z.string().uuid(),
  voucherType: z.enum(['Purchase', 'Payment', 'Journal', 'Receipt']),
  ledgerName: z.string(),
  amount: z.number(),          // Ben's recomputed figure, never the OCR value
  date: z.string(),            // YYYY-MM-DD internally; converted to YYYYMMDD in the XML
  narration: z.string(),
  voucherKey: z.string().uuid(), // Deterministic idempotency key for VOUCHERKEY/REFERENCE
  // Human-readable Indian-FY number, '2026-27/PUR/0142' (File 13 section 5).
  // Allocated ONCE from a locked voucher_sequences row and reused on every
  // retry. Deliberately NOT the idempotency key: a counter re-allocated on a
  // retry would slip past the pre-flight existence check and duplicate the
  // voucher. Optional because it does not exist until first export.
  voucherNumber: z.string().optional(),
  financialYear: z.string().optional(), // '2026-27', from the INVOICE date
  lineItems: z.array(
    z.object({
      itemLedger: z.string(),
      amount: z.number(),
      isDebit: z.boolean(),
    })
  ),
});

/**
 * Indian financial year: 1 April - 31 March. Deterministic TypeScript, on the
 * same footing as determineTaxType() - no model participates in deciding which
 * year a document belongs to.
 *
 * Takes the DOCUMENT date, never now(). An invoice dated 2026-03-31 belongs to
 * FY 2025-26 even when it is exported on 2026-04-02, and deriving it from the
 * current date misfiles every late-March document once a year, in a way that
 * only surfaces months later at filing time.
 */
// Named ResolvedFinancialYear, not FinancialYear: `FinancialYear` is already the
// z.infer of FinancialYearSchema (the '2026-27' label) further down this same file,
// and two exports of one name is a TS2300 duplicate-identifier error, not a style nit.
export interface ResolvedFinancialYear {
  label: string;      // '2026-27'
  startYear: number;  // 2026
  startDate: string;  // '2026-04-01'
  endDate: string;    // '2027-03-31'
}

export function resolveFinancialYear(isoDate: string): ResolvedFinancialYear {
  const [y, m] = isoDate.split('-').map(Number);
  const startYear = m >= 4 ? y : y - 1; // Jan-Mar belongs to the FY that began last April
  return {
    label: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    startYear,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
  };
}

/**
 * INR in Indian digit grouping: 1,23,456.78 - lakh/crore, not thousands.
 *
 * This exists because `₹${n.toFixed(2)}` renders ₹123456.78, with NO grouping at all,
 * and that pattern is currently in every draft that displays money (`File 04.md`,
 * `File 05.md`, `File 06.md`, `File 07.md`). CLAUDE.md section 2 requires ₹1,23,456.78.
 *
 * Display only. Never parse a number back out of this string, and never put the
 * output in Tally XML - <AMOUNT> takes a plain decimal.
 *
 * This is the ONE formatter. Do not add a second hand-rolled grouping helper
 * in utils/currency.ts — two implementations will drift.
 */
export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export const ExportModeSchema = z.enum(['direct', 'download']);

/** Indian FY label, e.g. '2025-26'. Produced only by resolveFinancialYear(). */
export const FinancialYearSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, 'Must be in YYYY-YY format (e.g. 2026-27)');

/** What the bytes are. Orthogonal to ExportModeSchema, which is whether Tally was posted to. */
export const ExportFormatSchema = z.enum(['TALLY_XML', 'CSV', 'JSON']);

export const ExportBatchRequestSchema = z.object({
  mode: ExportModeSchema,                          // 'direct' (post to :9000) | 'download'
  targetFormat: ExportFormatSchema.default('TALLY_XML'),
  invoiceIds: z.array(z.string().uuid()).optional(), // omit to export all 'approved'
  // Optional FILTER, not a required scope. When omitted the exporter still PARTITIONS by
  // FY and emits one document per year; it never merges two years into a single file.
  financialYear: FinancialYearSchema.optional(),
});

/** One document. A batch spanning two FYs produces two of these, never one merged file. */
export const ExportBatchPartitionSchema = z.object({
  financialYear: FinancialYearSchema,
  voucherCount: z.number().int().nonnegative(),
  totalAmount: z.number().nonnegative(),
  payload: z.string().optional(),   // present only when mode === 'download'
  filePath: z.string().optional(),  // present when the document was written to exports/
});

export const ExportBatchResultSchema = z.object({
  batchId: z.string().uuid(),
  mode: ExportModeSchema,
  targetFormat: ExportFormatSchema,
  voucherCount: z.number().int().nonnegative(),
  // Vouchers Tally already had, caught by the pre-flight existence check on the invoice
  // UUID. Dropping this field loses the only record of what the idempotency guard did.
  skippedExisting: z.array(z.string().uuid()).default([]),
  totalAmount: z.number().nonnegative(),
  // One entry per financial year present in the batch. Length > 1 is normal in April.
  partitions: z.array(ExportBatchPartitionSchema).min(1),
});

export type VaultQueryKind = z.infer<typeof VaultQueryKindSchema>;
export type VaultQuery = z.infer<typeof VaultQuerySchema>;
export type VaultResult = z.infer<typeof VaultResultSchema>;
export type TallySyncVoucherPayload = z.infer<typeof TallySyncVoucherPayloadSchema>;
export type ExportMode = z.infer<typeof ExportModeSchema>;
export type ExportFormat = z.infer<typeof ExportFormatSchema>;
// The '2026-27' label. The rich object is ResolvedFinancialYear, above.
export type FinancialYear = z.infer<typeof FinancialYearSchema>;
export type ExportBatchPartition = z.infer<typeof ExportBatchPartitionSchema>;
export type ExportBatchRequest = z.infer<typeof ExportBatchRequestSchema>;
export type ExportBatchResult = z.infer<typeof ExportBatchResultSchema>;
```

**`mode` and `targetFormat` are different questions.** `mode` is *did this reach Tally* —
`direct` posts to `127.0.0.1:9000`, `download` hands back a file. `targetFormat` is *what the
bytes are*. Collapsing them into one field loses the distinction W2 depends on: a downloaded
file is **not** automatically `exported_to_tally`, because nothing has confirmed the import.

**Why `financialYear` is an optional filter rather than a required scope.** Requiring it on the
request would also prevent merged exports, but it breaks the flow W2 actually specifies: the
RecordTable "Sync Batch" button exports *all* approved invoices, and the UI would first have to
discover which years exist and then loop. Partitioning in the exporter gets the same guarantee
without pushing calendar logic into the PWA. For the same reason `invoiceIds` stays optional —
`.min(1)` would make "export everything approved" impossible to express.

#### E. Delegation & Orchestration State (`packages/shared/src/schemas/orchestrator.ts`)

The 3-hop cap in `CLAUDE.md` §4a was prose in four documents and a field in none. That made the
single most safety-critical payload in the system the only one without a Zod contract, which
contradicts `CLAUDE.md` §1 step 3. A cap that lives only in prose is enforced by whoever
remembers it.

`hopCount` is carried in the task, incremented by `gwen_router.ts`, and **never** by a
specialist — a specialist that could increment its own budget could also decline to.

  

TypeScript

```
import { z } from 'zod';

/** All nine agents, for identity and logging. Not the same thing as "may be delegated to". */
export const AgentNameSchema = z.enum([
  'gwen',    // router / supervisor — never a delegation TARGET, see below
  'stacy',   // WhatsApp
  'ben',     // math, vault SQL, Tally XML
  'stark',   // vision + CPU document lanes
  'jarvis',  // reconciliation, read-only
  'tom',     // web retrieval, no model
  'grey',    // drafts one SELECT, never executes
  'phin',    // long-form writing
  'ferb',    // Hindi / Hinglish
]);

/**
 * The eight agents Gwen may delegate TO. Gwen is excluded deliberately: a router that can
 * target itself can recurse, and `hopCount` would be the only thing standing between a
 * validation-failure loop and an unbounded one.
 *
 * whisper.cpp and all-MiniLM-L6-v2 are deterministic TOOLS, not agents. They have no
 * reasoning role, never route, and never consume a hop.
 */
export const SpecialistAgentSchema = AgentNameSchema.exclude(['gwen']);

/** CLAUDE.md section 6a. Changing this changes a safety property — change it there first. */
export const MAX_DELEGATION_HOPS = 3;

/**
 * What Gwen hands a specialist. `hopCount` rides INSIDE the task so the budget cannot be
 * dropped in transit between the router and the specialist.
 */
export const AgentTaskSchema = z.object({
  taskId: z.string().uuid(),
  // One user turn. Hops are counted within a turn, never across a session.
  turnId: z.string().uuid(),
  parentJobId: z.string().uuid().optional(), // BullMQ job that spawned this, when there is one
  targetAgent: SpecialistAgentSchema,
  action: z.string().min(1),
  // Generic envelope. The SPECIALIST parses this against its own schema at its trust
  // boundary — `z.record` here is transport, not a licence to skip that parse.
  payload: z.record(z.unknown()),
  hopCount: z
    .number()
    .int()
    .min(0)
    .max(MAX_DELEGATION_HOPS, 'Maximum delegation depth of 3 hops exceeded'),
  // Tier-1 exemplars / vocabulary / pgvector neighbours, already capped by section 6a.
  // Carried here so Pass 2 can run the W12 exemplar-echo check against exactly what the
  // model was shown.
  injectedExemplars: z.array(z.string()).max(5).default([]),
  createdAt: z.coerce.date(),
});

export const AgentTaskResultSchema = z.object({
  taskId: z.string().uuid(),
  sourceAgent: AgentNameSchema,
  status: z.enum(['SUCCESS', 'VALIDATION_FAILED', 'ERROR']),
  data: z.record(z.unknown()).optional(),
  error: z.string().optional(),
  feedback: z.string().optional(), // concrete Pass 2 error, injected on the ONE retry
  executionTimeMs: z.number().nonnegative(),
  // Specialists report; they never route. A specialist naming its successor would be a
  // specialist calling a specialist, which CLAUDE.md section 4 forbids.
  suggestedNext: z.never().optional(),
});

/**
 * The only legal way to advance a chain. `gwen_router.ts` is the sole caller.
 *
 * Hitting the cap is an ESCALATION, not a reason to keep going (CLAUDE.md section 4a).
 * The caller must write audit_logs and send a Telegram card — it must not return the
 * partial chain as an answer, because a truncated chain looks exactly like a finished one
 * to whoever reads the reply.
 */
export function nextDelegation(
  current: z.infer<typeof AgentTaskSchema>,
  targetAgent: z.infer<typeof SpecialistAgentSchema>,
  action: string,
  payload: Record<string, unknown>
):
  | { ok: true; task: z.infer<typeof AgentTaskSchema> }
  | { ok: false; reason: 'HOP_LIMIT' } {
  if (current.hopCount >= MAX_DELEGATION_HOPS) return { ok: false, reason: 'HOP_LIMIT' };
  return {
    ok: true,
    task: {
      taskId: crypto.randomUUID(),
      turnId: current.turnId,
      parentJobId: current.parentJobId,
      targetAgent,
      action,
      payload,
      hopCount: current.hopCount + 1,
      injectedExemplars: [],
      createdAt: new Date(),
    },
  };
}

export type AgentName = z.infer<typeof AgentNameSchema>;
export type SpecialistAgent = z.infer<typeof SpecialistAgentSchema>;
export type AgentTask = z.infer<typeof AgentTaskSchema>;
export type AgentTaskResult = z.infer<typeof AgentTaskResultSchema>;
```

Three details are load-bearing and should not be "simplified" later:

- **`SpecialistAgentSchema` excludes `gwen`.** `AgentNameSchema` lists all nine because
  `sourceAgent` and audit logs need to name the router, but a `targetAgent` of `gwen` means the
  router delegating to itself, which is the shape a runaway loop takes.
- **`.max(MAX_DELEGATION_HOPS)` is on the schema as well as inside `nextDelegation()`.** The
  parse then fails at the trust boundary even if a future caller builds a task by hand instead
  of going through the helper. The named constant matters too: a bare `3` inlined here invites a
  second bare `3` in `gwen_router.ts`, and then the cap has two homes.
- **`suggestedNext: z.never()`** is what makes "specialists never call each other" a type error
  rather than a code-review convention.

#### F. Telegram Callback & Deep Link Auth (`packages/shared/src/schemas/telegram.ts`)

Defines the callback data structure for inline buttons and the magic deep-link JWT payload for the PWA.

  

TypeScript

```
import { z } from 'zod';

export const TelegramCallbackActionSchema = z.enum(['APPROVE', 'REJECT', 'EDIT_PWA']);

export const TelegramCallbackDataSchema = z.object({
  action: TelegramCallbackActionSchema,
  id: z.string().uuid(), // Invoice ID or Action ID
  ts: z.number().int(),  // Timestamp to prevent stale clicks
});

export const UserRoleSchema = z.enum(['admin', 'clerk']);

export const MagicLinkJwtPayloadSchema = z.object({
  sub: z.string().uuid(),     // users.id — never a shared or anonymous identity
  role: UserRoleSchema,       // clerks get links too; the guard decides what they may do
  targetInvoiceId: z.string().uuid().optional(), // when set, the token is scoped to this row only
  jti: z.string().uuid(),     // token identity, for revocation. See the note below
  exp: z.number().int(),      // Short lived (15 minutes)
});

export type UserRole = z.infer<typeof UserRoleSchema>;
export type TelegramCallbackAction = z.infer<typeof TelegramCallbackActionSchema>;
export type TelegramCallbackData = z.infer<typeof TelegramCallbackDataSchema>;
export type MagicLinkJwtPayload = z.infer<typeof MagicLinkJwtPayloadSchema>;
```

A token carrying `targetInvoiceId` must be rejected on any other invoice id. Without that check
a clerk's 15-minute link for one document becomes a general-purpose credential.

**`role` stays `UserRoleSchema`, and `sub` stays a UUID.** A proposed narrowing to
`role: z.literal('admin')` and `sub: z.string()` was rejected. `Gaps and Next Steps.md` item 3
records the original change and why: *"`MagicLinkJwtPayloadSchema.role` is now `UserRoleSchema`
rather than `z.literal('admin')`, since clerks receive links too."* `CLAUDE.md` §11 gives clerks
upload-and-edit-own-pending rights, and the **Edit in PWA** button is how they exercise them —
an admin-only literal makes every clerk link unparseable and silently removes a role from the
product. Widening `sub` to a bare string loses the constraint tying it to `users.id`, which
`requireRole()` relies on when it re-reads `is_active`.

**Why `jti` exists now, and what it does not yet do.** The link travels through Telegram, so it
persists in a chat history and can be reopened or forwarded until `exp`. Most of the replay risk
is already closed by two existing rules rather than by the token: status updates carry
`AND status = 'pending'` (`File 06.md`), so a replayed Approve is a no-op, and `requireRole()`
re-reads `is_active` from `users` on every call, so a deactivated user's live token is dead. The
residual exposure is repeated **edits** to a still-pending invoice.

`jti` is therefore mandatory in the payload from day one — adding a claim later invalidates
nothing, whereas adding it after tokens are in circulation means a flag day — while the Redis
revocation store stays deferred until there is more than one admin. Revoke on first **mutation**,
never on first view: Telegram's link preview crawler may fetch the URL before the human taps it,
and burning the token on a preview locks the admin out of their own approval.

#### G. Barrel Export (`packages/shared/src/index.ts`)

TypeScript

```
export * from './schemas/document.js';
export * from './schemas/outbox.js';
export * from './schemas/policy.js';
export * from './schemas/vault.js';
export * from './schemas/orchestrator.js';
export * from './schemas/telegram.js';
```

File 02 establishes all data contracts and TypeScript definitions across the stack.

  

Whenever you are ready, say **"continue"** to proceed to **File 03: PostgreSQL Storage Engine & Drizzle ORM Schema**.