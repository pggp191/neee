# Architecture Plan — File 12 of 13: Cascading Weak-AI & Template Subsystem


A CPU-only cascade that answers routine work in milliseconds and escalates everything else to
the heavy models. Implements workflow **W14** in `CLAUDE.md` §3, under the thresholds in §6b.

> `CLAUDE.md` remains law. The cascade is a **routing optimisation**. It never widens what the
> system is allowed to do, and it is not a second path around HITL, `contact_policies`, or Ben's
> recompute. If a tier is uncertain, it escalates — it never guesses cheaply.

---

## 1. The one rule that shapes everything here

**A cheaper tier may decide *where a request goes*. It may never decide *what the answer is*
when the answer is money, policy, or a write.**

The appeal of a cascade is skipping the slow path. That is exactly where it becomes dangerous:
a 3 ms classifier that is 97% right is a wonderful router and an unacceptable accountant. Every
tier below therefore produces a **route**, and the existing gates run unchanged afterwards.

---

## 2. Tier map

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       TIERED TECHNOLOGY SELECTION                           │
│                                                                             │
│  TIER          TOOL / LIBRARY                 RUNTIME / FOOTPRINT  LATENCY  │
│  ─────────────────────────────────────────────────────────────────────────  │
│  Tier 0        Native TypeScript & Regex      Fastify in-memory    < 1 ms   │
│  (Rules)       GSTIN, PAN, phone, IFSC, HSN   0 MB, 0 VRAM                  │
│                                                                             │
│  Tier 1A       @xenova/transformers (ONNX)    Node.js (CPU)        3-8 ms   │
│  (Intent)      all-MiniLM-L6-v2, 384-dim      ~45 MB RAM, 0 VRAM            │
│                                                                             │
│  Tier 1B       pgvector k-NN (HNSW)           Docker Postgres      1-3 ms   │
│  (Recall)      cosine over 384-dim vectors    included                      │
│                                                                             │
│  Tier 1C       fuse.js (Bitap fuzzy)          Node.js (CPU)        < 2 ms   │
│  (Names)       ledger / party name matching   ~5 MB RAM                     │
│                                                                             │
│  Tier 1D       PDF text layer / ROI crop      Node.js (CPU)        5-20 ms  │
│  (Layout)      layout_templates bounding box  ~10 MB RAM                    │
│                                                                             │
│  Tier 2        Native Ollama (12GB CUDA)      Windows GPU          2-4 sec  │
│  (Heavy LLM)   qwen2.5:14b / qwen2.5vl:7b     6-10 GB VRAM                  │
└─────────────────────────────────────────────────────────────────────────────┘
```

Everything above Tier 2 is CPU. The cascade adds **zero VRAM**, which is the point: it makes the
five-large-model roster in `File 10` viable by keeping routine traffic off the card entirely.

---

## 3. Dependencies

```jsonc
// packages/backend/package.json
{
  "dependencies": {
    "@xenova/transformers": "^2.17.2",  // ONNX embeddings in Node, no Python
    "fuse.js": "^7.0.0"                 // Bitap fuzzy match for ledger/party names
  }
}
```

**`natural` was deliberately not included.** The original proposal paired a Naive Bayes
classifier with the MiniLM embedding classifier. Two learned classifiers over the same input
means two things to train, two to calibrate, and two that can disagree — with no rule for which
wins. Regex handles the deterministic cases and MiniLM handles the fuzzy ones; there is no gap
between them for Naive Bayes to fill. Add it later only with a measurement showing MiniLM
failing on a class it handles.

### Model files must be vendored, not downloaded

`@xenova/transformers` fetches weights from the HuggingFace CDN on first use by default. In this
system that is three separate problems: an outbound network call from the backend, a cold-start
failure on a machine without internet, and a silent dependency on a remote artifact that could
change. Pin it locally, the same way `whisper.cpp` is:

```ts
// packages/backend/src/weak_ai/embedder.ts
import { env as xenovaEnv, pipeline } from '@xenova/transformers';

xenovaEnv.allowRemoteModels = false;                       // never phone home
xenovaEnv.localModelPath = env.ONNX_MODEL_PATH;            // ./infra/bin/onnx
xenovaEnv.backends.onnx.wasm.numThreads = 1;               // predictable under BullMQ
```

Download `Xenova/all-MiniLM-L6-v2` once into `infra/bin/onnx/` and commit the path, not the
binary (it is git-ignored like the whisper model). `scripts/init-setup.ps1` fetches it.

### One embedding model, one vector space

`File 11` originally specified `nomic-embed-text` (768-dim, via Ollama, ~0.3 GB VRAM) for
pgvector ledger recall. That is now **replaced by `all-MiniLM-L6-v2`** (384-dim, ONNX, CPU).

Two embedding models would mean two incompatible vector spaces in the same database, and the
first time someone compares a 384-dim intent vector against a 768-dim ledger vector the failure
is a dimension mismatch at best and a meaningless similarity score at worst. MiniLM is strong on
the short strings this system embeds — intent phrases and line-item descriptions — and it frees
the GPU entirely.

`ledger_embeddings.embedding` is therefore `vector(384)`. Any existing rows must be re-embedded;
there is no conversion between the spaces.

---

## 4. Tier 0 — deterministic rules

Pure TypeScript, no model, no learning, in `weak_ai/rules.ts`. These are facts about format, not
predictions:

| Rule | Use |
| :--- | :--- |
| GSTIN regex + state code | Already in `@gwen/shared`; reused, not reimplemented |
| PAN, IFSC, HSN shape | Field validation before anything expensive runs |
| Phone normalisation to E.164 | `contact_policies` lookup key |
| Currency and date parsing | `₹1,23,456.78` and `YYYY-MM-DD` |
| Keyword triggers (`STOP`, `BALANCE`) | Exact-match commands with no ambiguity |

A Tier 0 hit is authoritative for **format**, never for **meaning**. Matching the GSTIN regex
proves a string is shaped like a GSTIN; it does not prove the vendor exists.

---

## 5. Tier 1A/1B — intent routing

### The corrected classifier

Two changes from the original implementation, both load-bearing.

**k-NN belongs in Postgres.** The original selected every row from `intent_embeddings` into Node
and looped in JavaScript, while listing pgvector in the same stack table. At a few dozen intents
that is merely wasteful; at a few thousand it is a full table scan plus JSON parsing on every
inbound message. Store a real `vector(384)` column with an HNSW index and let Postgres do it.

**A nearest neighbour is not a decision.** Cosine similarity between MiniLM embeddings of short
business sentences is high for almost anything adjacent — *"what's my balance"* and *"what's my
order status"* sit closer together than intuition suggests. Top-1 similarity alone will
confidently route the wrong way. The classifier must also require a **margin** over the
runner-up; if the top two intents are near-tied, the request is ambiguous by definition and
belongs on the slow path.

```ts
// packages/backend/src/weak_ai/intent_classifier.ts
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { getEmbedder } from './embedder.js';
import { env } from '../config/env.js';

export interface IntentRoute {
  intent: string;              // 'BALANCE_INQUIRY' | ... | 'UNKNOWN'
  confidence: number;
  margin: number;              // top1 - top2; a near-tie is ambiguity, not a winner
  actionHandler: string | null;
  decision: 'FAST_PATH' | 'ESCALATE';
}

export class WeakAiClassifier {
  /**
   * Returns a ROUTE, never an answer. The caller still applies contact_policies,
   * RBAC, and HITL exactly as it would have without the cascade.
   */
  public static async classifyIntent(text: string): Promise<IntentRoute> {
    const pipe = await getEmbedder();
    const output = await pipe(text, { pooling: 'mean', normalize: true });
    const vec = Array.from(output.data as Float32Array);
    const literal = `[${vec.join(',')}]`;

    // pgvector: <=> is cosine distance, so similarity = 1 - distance.
    // HNSW index makes this ~1-3ms regardless of table size.
    const rows = await db.transaction(async (tx) => {
      // Admin pool does not inherit gwen_readonly statement_timeout. SET LOCAL
      // so a wedged HNSW scan cannot hold the writable role. Value is milliseconds.
      await tx.execute(
        sql`SELECT set_config('statement_timeout', ${String(env.WEAK_AI_KNN_TIMEOUT_MS)}, true)`,
      );
      return tx.execute<{
        intent_category: string;
        action_handler: string;
        similarity: number;
      }>(sql`
      SELECT intent_category,
             action_handler,
             1 - (embedding <=> ${literal}::vector) AS similarity
        FROM intent_embeddings
       WHERE is_active = true
       ORDER BY embedding <=> ${literal}::vector
       LIMIT 2
    `);
    });

    if (rows.length === 0) {
      return { intent: 'UNKNOWN', confidence: 0, margin: 0, actionHandler: null, decision: 'ESCALATE' };
    }

    const top = rows[0];
    const margin = rows.length > 1 ? top.similarity - rows[1].similarity : top.similarity;

    const confident =
      top.similarity >= env.WEAK_AI_MIN_CONFIDENCE &&   // 0.90
      margin >= env.WEAK_AI_MIN_MARGIN;                 // 0.08

    return {
      intent: confident ? top.intent_category : 'UNKNOWN',
      confidence: Number(top.similarity.toFixed(4)),
      margin: Number(margin.toFixed(4)),
      actionHandler: confident ? top.action_handler : null,
      decision: confident ? 'FAST_PATH' : 'ESCALATE',
    };
  }
}
```

### Calibration before trust

Thresholds of 0.90 and 0.08 are starting points, not measurements. Before the fast path is
enabled for any intent:

1. Run the classifier in **shadow mode** — classify, log, and then take the LLM path anyway.
2. Compare against what Gwen actually routed to, over at least 200 real messages.
3. Enable per-intent, only where shadow agreement is 100% on that intent's slice.

`intent_embeddings.is_active` exists for exactly this: an intent can be recorded and measured
long before it is allowed to route anything.

---

## 6. The fast path — what it may and may not do

The original integration sketch was:

```ts
// REJECTED — do not implement this
if (weakAiResult.confidence >= 0.90 && weakAiResult.actionHandler === 'BEN_LEDGER_BALANCE') {
  const balance = await BenVaultAgent.matchLedger(senderPhone);
  return `Aapka current outstanding balance ₹${balance} hai.`;
}
```

This is the most dangerous code in the proposal, for four independent reasons:

1. **It never consults `contact_policies`.** W3 requires a policy match before any WhatsApp
   reply. This replies to whoever sent the message.
2. **An unknown number gets a financial disclosure.** `CLAUDE.md` §3 W3 says unknown means HITL
   or drop. Here, anyone who messages the business — or spoofs a number — receives an
   outstanding balance.
3. **`matchLedger(senderPhone)` is fuzzy identity.** A phone number resolved to a ledger by
   similarity, then used to authorise disclosure of that ledger's balance, is an authorisation
   decision made by a fuzzy matcher.
4. **It auto-sends a financial figure.** §6a makes financial topics permanently HITL at any
   trust score. A 3 ms classifier does not get an exemption the trust system was denied.

### The legal equivalent

The classifier picks the lane; every existing gate still runs.

```ts
// packages/backend/src/agents/gwen_router.ts
export async function handleInboundMessage(messageText: string, senderPhone: string) {
  // Tier 0/1: routing only. ~5ms, no VRAM. Produces a lane, not a reply.
  const route = await WeakAiClassifier.classifyIntent(messageText);

  // The policy engine runs FIRST and unconditionally. The cascade cannot reach
  // around it, and an unknown number never gets a generated reply of any kind.
  const policy = await StacyComms.evaluatePolicy(senderPhone, route.intent);
  if (policy.action === 'IGNORE') return null;
  if (policy.action === 'ALERT_ONLY') return escalateToTelegram(senderPhone, messageText);

  if (route.decision === 'FAST_PATH' && policy.action === 'AUTO_REPLY') {
    // Financial intents are never auto-sent, however confident the classifier is.
    if (FINANCIAL_INTENTS.has(route.intent)) {
      return draftForHitl(route, senderPhone, messageText);
    }
    // Non-financial, policy-approved, topic on the allowlist: answer from a
    // template with Ben-supplied facts. No LLM, no VRAM, no invented numbers.
    return await FastPath.render(route, senderPhone);
  }

  // Everything else: the normal, unchanged, slow path.
  return await GwenOrchestrator.executeWithVerification({ messageText, senderPhone, route });
}
```

`FINANCIAL_INTENTS` covers balances, amounts due, payment status, credit limits, and settlement
dates. A balance inquiry can still be *recognised* in 3 ms and *drafted* instantly — it just
lands on a Telegram card instead of the customer's phone.

---

## 7. Tier 1D — layout templates

### What the original design missed

Cropping a bounding box yields **pixels, not text**. "Bypass Stark with a bounding box" needs a
text engine behind it, and none was specified. There are three real options, and they are not
equally safe:

| Path | Applies to | Verdict |
| :--- | :--- | :--- |
| **PDF text layer** (`pdfjs-dist`) | Digital PDF invoices | **Best.** Text is already present; no OCR, no vision, fully deterministic. Biggest win. Full ingest lanes (including Excel) are in `File 14.md` |
| **ROI crop → Stark** | Photographed printed invoices | **Default.** Not a bypass; a smaller, targeted image is faster *and* more accurate than the full page |
| **Tesseract on a crop** | Clean printed text only | **Rejected for this system.** Handwritten Indian receipts are the core use case and Tesseract is poor at them. A confident wrong digit is worse than a slow correct one |

So Tier 1D is: use the text layer when there is one, otherwise use the template to *aim* Stark
rather than to replace it. The saving is real — a cropped region is a fraction of the tokens of
a full page — without introducing a second, weaker OCR engine on the money path.

### Templates never bypass the money gates

Whatever produced the numbers, the pipeline is unchanged from W1:

```
template hit (PDF text layer or ROI crop)
  → Zod parse ExtractedInvoiceSchema
  → Ben recomputes every line, subtotal, GST, round-off in TypeScript
  → |stated - computed| > ₹0.50 → template MISS
        vision: the full-page VL already ran; ROI crop is the one permitted retry (not a third VL, not a higher-edge retry on top)
        PDF text layer: re-run pdfjs-dist ONCE. Never load qwen2.5vl (File 14)
  → status=pending, Telegram approval card, human decides
```

Tesseract on a crop remains **rejected**. `TEMPLATE_MATCHING_ENABLED` stays false until shadow evidence; Gates cannot flip it. Approve persists an inactive candidate (`is_active=false`); a new fingerprint is a new row.

A template drifts silently: the vendor adds a line item, the page shifts, and yesterday's
`totalAmountBox` now sits over a subtotal. Ben's recompute is what catches that, so the template
path must never be allowed to skip it.

### Failure tracking and auto-disable

The original schema had `successCount` and no way to ever go down. A template that starts
failing would keep being used forever. Templates need both counters and a kill switch:

```
recompute mismatch, or a human corrects a template-extracted field
  → failure_count += 1
  → failure_count >= 3 in the last 20 uses  → is_active = false
  → audit_logs TEMPLATE_DISABLED; next document uses the normal W1 lane (full-page VL or PDF CPU), never a disabled template
```

Templates are also keyed carefully. `vendorGstin` is nullable in this system (`UNKNOWN` is a
legal state), so it cannot be a `NOT NULL` primary lookup. The key is
`(vendor_gstin, layout_fingerprint)` with a vendor-name fallback, and a new fingerprint creates
a new template rather than mutating the old one.

---

## 8. Tier 1C — fuzzy name matching

`fuse.js` replaces LLM-assisted ledger matching outright. Bitap over a few thousand ledger names
is sub-millisecond, deterministic, and reproducible — three properties a model cannot offer.

The existing rule is unchanged and now easier to enforce: a match below threshold is **not** a
match, and an unmatched ledger goes to HITL. `fuse.js` returns a score, so the threshold is a
number in `env.ts` rather than a vibe.

---

## 9. Schema

```typescript
// packages/backend/src/db/schema.ts (additions)

// Learned document layouts. A hit AIMS Stark or reads a PDF text layer;
// it never skips Ben's recompute or HITL.
export const layoutTemplates = pgTable(
  'layout_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorGstin: text('vendor_gstin'),               // nullable: UNKNOWN is legal here
    vendorName: text('vendor_name').notNull(),
    layoutFingerprint: text('layout_fingerprint').notNull(), // anchor set hash; a new layout = a new row
    anchorKeywords: jsonb('anchor_keywords').$type<string[]>().notNull(),
    fieldBoundingBoxes: jsonb('field_bounding_boxes').$type<
      Record<string, { x: number; y: number; width: number; height: number }>
    >().notNull(),
    sourceKind: text('source_kind').notNull(),       // 'PDF_TEXT_LAYER' | 'ROI_CROP'
    successCount: integer('success_count').default(0).notNull(),
    failureCount: integer('failure_count').default(0).notNull(),
    isActive: boolean('is_active').default(false).notNull(), // shadow first, enable on evidence
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    lookupIdx: index('layout_templates_lookup_idx').on(table.vendorGstin, table.layoutFingerprint),
    vendorIdx: index('layout_templates_vendor_idx').on(table.vendorName),
  })
);

// Intent signatures for the CPU router. Real pgvector column, not jsonb:
// k-NN runs in Postgres against an HNSW index, not by scanning in Node.
export const intentEmbeddings = pgTable(
  'intent_embeddings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    intentCategory: text('intent_category').notNull(),
    sampleText: text('sample_text').notNull(),
    embedding: vector('embedding', { dimensions: 384 }).notNull(), // all-MiniLM-L6-v2
    actionHandler: text('action_handler').notNull(),
    isFinancial: boolean('is_financial').default(true).notNull(),  // safe default: financial => HITL
    isActive: boolean('is_active').default(false).notNull(),       // shadow mode until calibrated
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    categoryIdx: index('intent_embeddings_category_idx').on(table.intentCategory),
  })
);

// Shadow-mode evidence. Written on every classification, fast-pathed or not.
export const weakAiDecisions = pgTable(
  'weak_ai_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inputHash: text('input_hash').notNull(),        // hash, not the message body
    predictedIntent: text('predicted_intent').notNull(),
    confidence: numeric('confidence', { precision: 5, scale: 4 }).notNull(),
    margin: numeric('margin', { precision: 5, scale: 4 }).notNull(),
    decision: text('decision').notNull(),           // 'FAST_PATH' | 'ESCALATE' | 'SHADOW'
    actualRoute: text('actual_route'),              // what the LLM path chose, for comparison
    wasCorrect: boolean('was_correct'),             // null until adjudicated
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    intentIdx: index('weak_ai_decisions_intent_idx').on(table.predictedIntent),
  })
);
```

Two index migrations, written by hand:

```sql
CREATE INDEX intent_embeddings_vec_idx
  ON intent_embeddings USING hnsw (embedding vector_cosine_ops);

-- ledger_embeddings moves from 768 to 384 dims with the MiniLM consolidation.
CREATE INDEX ledger_embeddings_vec_idx
  ON ledger_embeddings USING hnsw (embedding vector_cosine_ops);
```

`weak_ai_decisions` stores a hash of the input rather than the text. The table exists to measure
routing accuracy, and keeping a permanent plaintext copy of every customer message for that
purpose is a privacy cost with no analytical benefit.

---

## 10. Environment

```bash
# --- Cascading weak AI ---
ONNX_MODEL_PATH=./infra/bin/onnx
WEAK_AI_ENABLED=false            # shadow mode until calibrated (section 5)
WEAK_AI_MIN_CONFIDENCE=0.90      # top-1 cosine similarity
WEAK_AI_MIN_MARGIN=0.08          # top1 - top2; a near-tie is ambiguity
WEAK_AI_SHADOW_SAMPLES=200       # required before any intent may fast-path
WEAK_AI_KNN_TIMEOUT_MS=2000      # SET LOCAL; admin pool has no gwen_readonly timeout

# --- Templates ---
TEMPLATE_MATCHING_ENABLED=false
TEMPLATE_MAX_FAILURES=3          # in the last 20 uses, then auto-disable
TEMPLATE_MIN_ANCHOR_MATCHES=2    # anchors that must hit before a template applies

# --- Fuzzy name matching ---
FUSE_LEDGER_THRESHOLD=0.30       # fuse.js score; lower is a closer match

# --- Removed: nomic-embed-text. One embedding model now (all-MiniLM-L6-v2, CPU). ---
```

Both subsystems default to **off**. They are optimisations, and an optimisation that has not
been measured against the path it replaces is a guess.

---

## 11. What this actually buys

The headline claim was an 80% GPU load reduction. The honest version:

- **Routing** genuinely moves to CPU for recognised intents — this is the real win, and it is
  large, because most inbound WhatsApp traffic is repetitive.
- **Answers** to financial questions do not move. They are drafted instantly and still wait for
  a human, so the *latency to draft* improves while the *time to send* is unchanged by design.
- **Vision** improves via ROI cropping rather than disappearing. Stark still reads the numbers.
- **Ledger matching** genuinely leaves the GPU entirely, via `fuse.js`.

Measure it with the counters already specified in `File 10` §6 (swaps and jobs per hour) plus
`weak_ai_decisions`. If fast-path share is high but escalation-after-fast-path is also high, the
thresholds are too loose.

---

## 12. Definition of done

1. Tier 0/1 produce a **route**, never a reply. `contact_policies` is evaluated before any
   generated response, cascade or not.
2. No financial intent auto-sends at any confidence. `FINANCIAL_INTENTS` is enforced in code and
   `intent_embeddings.is_financial` defaults to `true`.
3. k-NN runs in Postgres via `vector(384)` + HNSW, `LIMIT 2`, and `SET LOCAL statement_timeout`.
   No full-table scan in Node. Grey cannot `SELECT` this table.
4. The classifier requires both a confidence floor and a margin over the runner-up.
5. `@xenova/transformers` runs with `allowRemoteModels = false` against a vendored local model.
6. Exactly one embedding model exists in the system; `ledger_embeddings` is `vector(384)`.
7. Template hits still pass Zod, Ben's recompute, the ₹0.50 rule, and HITL. A mismatch disables
   the template and falls back to full Stark.
8. Both subsystems ship disabled and are enabled per-intent on shadow-mode evidence.
9. `CLAUDE.md` §3 (W14), §6b, §12 and `Architecture.md` §3 already describe all of this — verify
   they still match after any change here.
