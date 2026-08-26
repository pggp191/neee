# Architecture Plan — File 11 of 13: Two-Tier Continuous Learning

How Gwen improves from daily operations without touching model weights on the hot path, and
without letting "learning" quietly become "guessing". Implements **W12** and **W13** from
`CLAUDE.md` §3, under the caps in `CLAUDE.md` §6a.

> `CLAUDE.md` remains law. Every cap and threshold in this file is duplicated in §6a; if the two
> ever disagree, §6a is correct and this file must be fixed.

---

## 1. The two tiers

| | Tier 1 — In-context | Tier 2 — QLoRA (`File 08.md`) |
| :--- | :--- | :--- |
| Mechanism | Retrieve verified examples, inject into the prompt | Offline fine-tune, produce an adapter |
| Latency to effect | Immediate, next request | Days to weeks |
| GPU cost | None (prompt tokens only) | Hours of training, offline |
| Storage | PostgreSQL + pgvector | `adapters/`, GGUF, Ollama tags |
| Reversible | Delete a row | Re-pin the previous tag in `.env` |
| Gate | Caps in §6a + Pass 2 | `scripts/eval_adapter.py` golden set |

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                  CONTINUOUS LEARNING & ADAPTATION MAP                       │
│                                                                             │
│  AGENT      LEARNING DOMAIN            TIER 1 (instant)      TIER 2 (QLoRA) │
│  ─────────────────────────────────────────────────────────────────────────  │
│  STARK      Handwriting & layouts      <=2 verified crops     Vision adapter│
│  WHISPER    Voice & regional accents   <=200 tok vocabulary   (no Tier 2)   │
│  BEN/GREY   Historical ERP & ledgers   top-3 pgvector, >=0.80 SQL generator │
│  FERB       Hinglish & dialect         <=5 phrase pairs       1.5B SLM tune │
│  GWEN       Autonomy & trust policy    Trust score (suggests) Router adapter│
└─────────────────────────────────────────────────────────────────────────────┘
```

**Whisper has no Tier 2.** Acoustic fine-tuning needs labelled audio, and nothing in this system
produces verified audio-transcript pairs at the volume that would require. Vocabulary biasing
gets most of the benefit at none of the cost.

---

## 2. The risk that governs the whole design

Tier 1 works by changing what the model sees. That is also how it fails.

Show a vision model two prior invoices from Sharma Logistics where the total was ₹4,500 and ask
it to read a third, and you have raised the probability of "₹4,500" for reasons that have
nothing to do with the pixels in front of it. Few-shot prompting increases the likelihood of
outputs resembling the examples — that is the mechanism working as intended, and it is
simultaneously the hazard. The same applies to Whisper's `initial_prompt`, which will happily
emit a vendor name from its bias list that nobody said.

So every Tier-1 mechanism carries three things:

1. **A hard cap** on how much is injected (§6a).
2. **A Pass 2 check** that can detect the specific failure it enables.
3. **No authority.** A retrieved suggestion never lowers a confidence bar, skips HITL, or
   substitutes for Ben's recompute.

Tier 1 makes the model better informed. It never makes it trusted.

---

## 3. Stark — handwriting & layout exemplars

**Capture.** When a human corrects a field in `RecordEditPage`, the PWA already knows the
bounding box Stark reported for that field. Crop it, save under `uploads/exemplars/`, and write
a `visual_exemplars` row with the verified value. Only human-corrected fields qualify — the
same provenance rule as `model_training_dataset`. Storing Stark's own uncorrected output would
teach it its own mistakes.

**Injection.** On the next document from that vendor, `memory/exemplars.ts` fetches at most
**2** crops, same vendor, no older than 90 days, preferring the fields that are historically
weakest for this vendor. They are labelled in the prompt as handwriting-style references.

**The echo check (mandatory).** After extraction, Pass 2 compares each extracted value against
the injected exemplar values:

```
extracted value == an injected exemplar value
  AND that field's confidence < 0.75
  → treat as a probable echo, not a reading
  → discard exemplars, retry once with a clean prompt
  → use only the clean result; log EXEMPLAR_ECHO_SUPPRESSED to audit_logs
```

A high-confidence match is fine — a vendor genuinely does bill the same amount twice. A
*low-confidence* match to something we just showed the model is the signature of copying.

**Cleanup.** `uploads/exemplars/` paths referenced by `visual_exemplars` are excluded from every
cleanup job, exactly as `model_training_dataset.image_path` already is (`CLAUDE.md` §2).

---

## 4. Whisper — domain vocabulary

Indian vendor names, place names, and trade terms are the words a general ASR model is worst at
and the words that matter most here. "Moradabad Brass" becomes "more of a bad brass" without
help.

**Capture.** `custom_vocabulary` is populated from ground truth already in the system: vendor
names from approved invoices, ledger names from `knowledge_ledgers`, contact names from
`contact_policies`. `frequency_count` increments on each real occurrence.

**Injection.** `memory/vocabulary.ts` builds the `--prompt` string:

- Scope to the sender first — this contact's vendor names, their usual terms (Challan, Bilty,
  Maal, Hundi, GSTIN, and the names they actually use).
- Order by `frequency_count` descending.
- **Hard stop at 200 tokens.** Truncate; never "just this once" exceed it.
- **Never dump the whole vendor table into `--prompt`.** That is the failure mode `File 14.md`
  §7 exists to prevent.

The cap is the safety property. An overlong bias list causes Whisper to insert terms that were
never spoken, and a spuriously inserted vendor name in a transcript that later informs a payment
is exactly the failure mode this system exists to prevent.

Terms are never invented for this table. Everything in it came from a row a human already
approved.

---

## 5. Ben & Grey — pgvector historical recall

**Setup.** Postgres becomes `pgvector/pgvector:pg16`; `infra/init-db/` runs
`CREATE EXTENSION IF NOT EXISTS vector`. Embeddings come from `all-MiniLM-L6-v2` via ONNX on CPU
(384 dims, ~45 MB RAM, see `File 12.md`). No VRAM, so no swap and no affinity exemption needed.

**Capture.** On approval, embed the line-item descriptions plus vendor name and store the row's
chosen ledger in `ledger_embeddings`. Only approved invoices — a rejected invoice's ledger
choice is not a precedent.

**Recall.** For a new line like "Packing Material", find the top **3** neighbours with cosine
similarity **≥ 0.80** and surface the ledger those invoices used:

> Suggested: `5020 - Corrugated Box Expenses` — used on 4 prior Sharma Logistics invoices,
> most recently 2026-07-14. [Accept] [Choose another]

**What this must never become.** The suggestion is pre-filled and visibly marked as a
suggestion, with the matching invoice linked so the human can check the precedent in one click.
It does not auto-apply on approve, does not raise `overall_confidence`, and does not let an
invoice skip HITL. A similarity score of 0.83 between two line descriptions is a hint about
wording, not a fact about accounting treatment.

Below 0.80, show nothing. A weak suggestion is worse than no suggestion, because it anchors the
human toward a wrong answer they would not have considered.

---

## 6. Ferb — phrasing preferences

**Capture.** When a human edits Ferb's draft in the PWA, store the `(original, edited)` pair in
`linguistic_preferences` with the detected script (Devanagari or Latin).

**Injection.** Up to **5** recent pairs for the same script and register, as style guidance:
whether you say *"Bill verify ho gaya hai"* or *"Invoice check kar liya gaya hai"*.

**Boundary.** Phrasing memory covers wording only. It never alters a number, a date, a GST
treatment, or a ledger name. If a stored preference would change a figure, that is a corrupted
row — Ferb's edits should never have touched a figure in the first place (`CLAUDE.md` §4).

---

## 7. Gwen — progressive autonomy (W13)

The most dangerous feature in this file, because it modifies a safety gate.

**Measure from day one, automate much later.** `contact_trust_scores` starts recording
immediately; it may not *suggest* anything until the thresholds below are met. Shipping the
measurement early costs nothing and gives you real data before any automation depends on it.

### Thresholds (all must hold)

| Condition | Value | Reasoning |
| :--- | :--- | :--- |
| Interactions with this contact | ≥ **20** | Ten consecutive approvals is a plausible run of luck. Twenty with zero edits is a pattern |
| Human edits in the window | **0** | An edit means the draft was wrong, however slightly |
| Rejections in the window | **0** | |
| Contact in `contact_policies` | required | Unknown numbers are never eligible, at any score |
| Topic on `allowed_topics` | required | |
| Topic is financial | **must be false** | Permanently HITL — see below |
| Current policy | `HITL_APPROVAL` only | `INSTANT_ALERT` and `IGNORED` are deliberate human choices about a relationship, not defaults to optimise away |

### Financial topics are permanently HITL

No score promotes a conversation involving balances, amounts, due dates, or payment commitments.
The trust score measures how often Gwen drafts an acceptable *message*; it says nothing about
whether the *number* in the next message is right. Those are unrelated properties, and conflating
them is how a system that has been correct for six months sends a wrong balance to a customer.

### The suggestion

Gwen sends a Telegram card. It does not act.

```
💡 Sharma Logistics — 23 replies, 0 edits, 0 rejections (trust 0.94)
   Promote to AUTO_REPLY for topics: order_status, delivery_eta?
   [ Yes, promote ]  [ No, keep HITL ]
```

A human tap writes `contact_policies.policy_type = 'AUTO_REPLY'` and an `audit_logs`
`POLICY_PROMOTED` row carrying the score, the sample size, and the topic list. The card goes
through `verifyTelegramActor()` and requires `role='admin'` like any other policy change.

### Demotion is automatic and immediate

One rejection, one human edit, or one low-confidence generation reverts `AUTO_REPLY` to
`HITL_APPROVAL`, resets the streak, and writes `POLICY_DEMOTED`. No human tap.

**That asymmetry is the entire safety property.** Promotion requires a human because it removes
a check; demotion does not because it restores one. Making them symmetric — "auto-promote after
20, auto-demote after 1" — would let the system quietly grant itself authority. Never do it.

---

## 8. Schema

```typescript
// packages/backend/src/db/schema.ts (additions)
import { vector } from 'drizzle-orm/pg-core';

// 1. Handwriting & visual exemplars for Stark (Tier 1)
// Human-corrected fields ONLY. Storing raw OCR crops would teach Stark its own mistakes.
export const visualExemplars = pgTable(
  'visual_exemplars',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorName: text('vendor_name').notNull(),
    invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
    cropImagePath: text('crop_image_path').notNull(), // excluded from uploads cleanup
    verifiedField: text('verified_field').notNull(),  // 'totalAmount', 'invoiceDate', ...
    verifiedValue: text('verified_value').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    vendorFieldIdx: index('visual_exemplars_vendor_field_idx').on(table.vendorName, table.verifiedField),
  })
);

// 2. Domain vocabulary for whisper.cpp --prompt
// Sourced only from approved rows; never invented.
export const customVocabulary = pgTable(
  'custom_vocabulary',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    term: text('term').unique().notNull(),
    category: text('category').notNull(), // 'VENDOR' | 'PRODUCT' | 'LEDGER' | 'TERM'
    frequencyCount: integer('frequency_count').default(1).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    freqIdx: index('custom_vocabulary_freq_idx').on(table.frequencyCount),
  })
);

// 3. Contact autonomy & trust scores for Gwen (W13)
// Records from day one; suggests only past the section 6a thresholds.
export const contactTrustScores = pgTable('contact_trust_scores', {
  id: uuid('id').primaryKey().defaultRandom(),
  phoneNumber: text('phone_number')
    .unique()
    .notNull()
    .references(() => contactPolicies.phoneNumber),
  totalInteractions: integer('total_interactions').default(0).notNull(),
  unmodifiedApprovals: integer('unmodified_approvals').default(0).notNull(),
  humanEdits: integer('human_edits').default(0).notNull(),
  humanRejections: integer('human_rejections').default(0).notNull(),
  currentStreak: integer('current_streak').default(0).notNull(), // resets to 0 on any edit/reject
  currentTrustScore: numeric('current_trust_score', { precision: 3, scale: 2 }).default('0.00').notNull(),
  isAutoPromoted: boolean('is_auto_promoted').default(false).notNull(),
  lastSuggestedAt: timestamp('last_suggested_at', { withTimezone: true }), // do not nag
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 4. pgvector ledger recall for Ben & Grey
export const ledgerEmbeddings = pgTable('ledger_embeddings', {
  id: uuid('id').primaryKey().defaultRandom(),
  invoiceId: uuid('invoice_id').references(() => invoices.id).notNull(),
  vendorName: text('vendor_name').notNull(),
  sourceText: text('source_text').notNull(),          // line description + vendor
  embedding: vector('embedding', { dimensions: 384 }).notNull(), // all-MiniLM-L6-v2 (CPU/ONNX)
  chosenLedgerName: text('chosen_ledger_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 5. Ferb phrasing preferences
export const linguisticPreferences = pgTable('linguistic_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  script: text('script').notNull(), // 'DEVANAGARI' | 'LATIN'
  originalPhrase: text('original_phrase').notNull(),
  preferredPhrase: text('preferred_phrase').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 6. Tom's retrieval cache — never a source of financial truth
export const webFetchCache = pgTable(
  'web_fetch_cache',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    url: text('url').unique().notNull(),
    finalUrl: text('final_url').notNull(),
    title: text('title'),
    content: text('content').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    expiryIdx: index('web_fetch_cache_expiry_idx').on(table.expiresAt),
  })
);
```

The pgvector index is created in a migration, not inferred:

```sql
CREATE INDEX ledger_embeddings_vec_idx
  ON ledger_embeddings USING hnsw (embedding vector_cosine_ops);
```

---

## 9. Rollout order

Cheapest and safest first, so each step is verifiable before the next depends on it.

1. **Whisper vocabulary.** No new extension, no new model, immediate accuracy gain. Verify the
   200-token cap holds under a large vendor list.
2. **Trust score recording.** Measure only. No suggestions, no policy changes. Collect real
   distributions before deciding whether 20 is the right threshold for your traffic.
3. **pgvector ledger recall.** Requires the Postgres image swap and the ONNX embedder from
   `File 12.md` (`all-MiniLM-L6-v2`, 384-dim, CPU). Ship it
   read-only in the PWA before wiring it into Ben's flow.
4. **Stark exemplars.** Requires bounding boxes in Stark's output. Build the echo check in the
   same change — never after.
5. **Ferb phrasing.** Lowest risk, lowest urgency.
6. **Trust suggestions (W13).** Last. Only after step 2 has produced months of data, and only
   with the demotion path tested first.

---

## 10. Definition of done

1. Every cap in `CLAUDE.md` §6a is enforced in code and covered by a test, including the
   exemplar-echo suppression path.
2. No Tier-1 mechanism can raise a confidence score, skip HITL, or replace Ben's recompute.
3. `visual_exemplars` and `custom_vocabulary` contain only human-verified data.
4. `uploads/exemplars/` is excluded from cleanup while referenced.
5. Trust scores suggest via Telegram and never self-apply; demotion is automatic and tested
   before promotion is enabled.
6. Financial topics cannot be promoted to `AUTO_REPLY` at any score.
7. Tom's cache is never read as a financial fact.
8. `CLAUDE.md` §6a and §12 and `Architecture.md` §3 list every table added here.
