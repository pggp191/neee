# Architecture Plan — File 13 of 13: Operational Hardening & Pre-Flight


Six safeguards that are invisible until the day they are missing. None of them adds a feature;
each one removes a way the system fails quietly.

> `CLAUDE.md` remains law. Nothing here relaxes HITL, Ben's recompute, `contact_policies`, or the
> manual-export gate. Where an item touches the money path (§5, financial-year numbering) it is
> constrained *harder* than the surrounding code, not softer.

**Two items from the original audit are deliberately absent from this file.** Grey's SQL guard
is already specified in `File 10.md` §§207–255 with a real AST walk, a table **allowlist**, and
the `gwen_readonly` role — stronger than a substring blocklist, and unchanged here. Tally
idempotency via a deterministic `<VOUCHERKEY>` is already in `CLAUDE.md` W2. §5 below extends it
without weakening it.

---

## 1. Stark image normalisation (`utils/image_preprocessor.ts`)

### The problem

Today Stark reads the file straight off disk and base64-encodes it (`File 05.md` :47). A modern
phone produces 12–48 MP images. A 4000×3000 photo becomes thousands of visual patch tokens,
which inflates VRAM, stretches a 1.5 s inference toward 12 s, and on a 12 GB card that is
already swapping between five large models can push a job into CUDA OOM.

### The part the original fix got wrong

Downscaling is not purely a performance decision — **it is a decision about the money path.** An
A4 invoice photographed at 4000 px and squeezed to 1920 px renders handwritten digits at roughly
half their original pixel height. A `4500` misread as `4300` is precisely the failure Ben's
recompute cannot always catch, because if the line items are misread consistently the recomputed
total agrees with the stated total and the ₹0.50 gate stays silent.

So resolution becomes a **retry dimension** rather than a fixed ceiling. This does not add a
retry; it makes the one retry that W1 already allows smarter:

```
normalise at STARK_IMAGE_MAX_EDGE_PX (default 1920)
  → Stark extract → Zod → Ben recompute
  → Pass 2 fails (schema invalid, or |stated - computed| > ₹0.50, or low field confidence)
      → the SAME single retry W1 already permits, but at
        STARK_IMAGE_RETRY_EDGE_PX (default 2560) + the error feedback
  → still failing → Telegram escalation + audit_logs. Never a third attempt.
```

### Implementation

```ts
// packages/backend/src/utils/image_preprocessor.ts
import sharp from 'sharp';
import { env } from '../config/env.js';

export interface NormalisedImage {
  buffer: Buffer;
  width: number;
  height: number;
  edgePx: number;      // what cap produced this, recorded on the invoice for audit
}

export class ImagePreprocessor {
  /**
   * Normalises a camera photo for Stark. Returns a BUFFER: the original file on
   * disk is never modified or replaced, because model_training_dataset.image_path
   * and visual_exemplars.crop_image_path point at it (CLAUDE.md section 2).
   */
  public static async normaliseForOcr(
    inputBuffer: Buffer,
    maxEdgePx: number = env.STARK_IMAGE_MAX_EDGE_PX
  ): Promise<NormalisedImage> {
    const pipeline = sharp(inputBuffer, {
      // Explicit: do not rely on the default remaining 268MP if a later
      // caller passes limitInputPixels: false.
      limitInputPixels: 268402689,
      failOn: 'error',
    })
      .rotate()                     // bake EXIF orientation, then metadata is dropped
      .resize(maxEdgePx, maxEdgePx, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85, mozjpeg: true });

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return { buffer: data, width: info.width, height: info.height, edgePx: maxEdgePx };
  }
}
```

**No grayscale.** The original proposal's prose said grayscale/WebP while its code emitted
JPEG. Colour is kept deliberately: a paid stamp, a red-ink correction, and a signature all carry
meaning on Indian receipts, and discarding chroma to save ~200 KB on a local socket is a bad
trade.

**`.rotate()` before `.resize()`,** always. Reversing them resizes to the wrong aspect ratio on
any portrait photo whose EXIF orientation is 6 or 8.

**PDFs do not go through `sharp`** — it has no PDF decoder. A digital PDF goes to
`ingest/pdf_text.ts` (`File 14.md` §3 / `File 12.md` §7). A scanned PDF yields its embedded
page image, then this preprocessor. Excel / CSV never touch `sharp` or VL. Route on the
detected MIME type, not the file extension, which is attacker-supplied.

### Recorded, not just done

`invoices.extracted_data` records the `edgePx` that produced the accepted extraction. When a
vendor's documents start needing the retry tier every time, that is the signal to raise the
default rather than keep paying for two passes.

---

## 2. Outbox dead-letter alerting (`outbox/worker.ts`)

### The problem

`File 04.md` :279 marks an event `failed` once `retryCount >= maxRetries` and stops. Nothing
tells anyone. A Telegram approval card that never arrives looks identical to an invoice nobody
has got round to approving — it sits `pending` until the 24-hour sweep expires it, and a real
document is silently dropped.

### The trap: the alert cannot use the outbox

The obvious implementation enqueues a `TELEGRAM_ALERT` outbox event. That is circular. The
condition being reported is *"the outbox could not deliver a message"*, so an alert delivered
through the outbox has a decent chance of failing for exactly the same reason and joining the
same dead-letter pile in silence.

The DLQ alert therefore goes **direct** to the Telegram Bot API, bypassing the outbox entirely,
with `audit_logs` as the floor beneath it:

```
retryCount >= maxRetries
  → status='failed', failed_at=now(), last_error=<message>
  → audit_logs action='OUTBOX_DEAD_LETTER'   // written FIRST, in the same transaction
  → direct Telegram sendMessage (no outbox, no queue, no retry loop)
  → success → alerted_at=now()
  → failure → log at error level and leave alerted_at NULL
```

Writing `audit_logs` first means the record survives even if Telegram is the thing that is down.
`alerted_at IS NULL AND status='failed'` is then a queryable backlog of events nobody was told
about, which `/health` exposes as a counter.

```
🚨 Outbox Event Failed Permanently
Event: WHATSAPP_SEND_REPLY
Entity: invoice 3f9c…a41
Attempts: 5
Error: Socket timeout after 5 attempts
[ Inspect in PWA ]
```

The recipient phone number is **not** in the card body. A permanently-failed WhatsApp reply is
an operational event, and pasting a customer's number into a Telegram chat to report it is an
unnecessary disclosure — the entity id is enough to find it in the PWA.

### The related gap: orphaned `processing` rows

Worth fixing in the same change, because it has the same symptom and no owner. If the worker
process dies between `status='processing'` and completion, that row is stranded forever: it is
not `queued`, so nothing picks it up, and not `failed`, so nothing alerts.

Add `locked_at` and treat any row `processing` for longer than `OUTBOX_LEASE_TIMEOUT_MS`
(default 120 s) as reclaimable — reset it to `queued` and increment `retryCount`, so a
poison event still reaches the dead-letter path rather than looping forever.

### Schema additions

```typescript
// outbox_events (additions)
failedAt:  timestamp('failed_at',  { withTimezone: true }),
lastError: text('last_error'),
alertedAt: timestamp('alerted_at', { withTimezone: true }),
lockedAt:  timestamp('locked_at',  { withTimezone: true }),  // lease for crash recovery
```

---

## 3. Stacy inbound burst control

### The stated risk does not exist; a different one does

The audit's premise was that 50 inbound messages "queue 50 parallel LLM tasks, locking the 12GB
GPU." They cannot. `OLLAMA_MAX_LOADED_MODELS=1`, Gwen is forbidden from parallel fan-out
(`CLAUDE.md` §4a), and BullMQ serialises P1. Fifty messages queue *sequentially*.

The real damage is a **backlog**: fifty serial 2–4 s inferences is three minutes of P1 occupancy,
during which every other contact waits and `model_affinity` thrashes. And there is a second
failure the original fix would have introduced — "5 messages per 60 seconds, then an hourly
digest" silently delays a genuine customer who sends six quick messages, and an hour-late digest
of unanswered questions is worse than a slow answer.

### The fix: coalesce, don't ration

A burst from one person is almost always **one thought split across several bubbles** — that is
simply how people type on WhatsApp. So merge it instead of rationing it:

```
inbound message from a known contact
  → policy lookup FIRST (unchanged: IGNORED drops here, before any budget is spent)
  → INSTANT_ALERT bypasses everything below   // an alert you rate-limit is an alert you miss
  → append to a Redis burst buffer keyed on the E.164 number
  → reset a STACY_BURST_WINDOW_MS timer (default 10s)
  → window closes quietly → concatenate the buffered messages in order
  → ONE Gwen turn for the whole burst
  → at most STACY_MAX_INFLIGHT_PER_CONTACT (default 1) turn in flight per contact;
    a message arriving mid-turn joins the next buffer rather than starting a second turn
```

A token bucket sits behind that purely as an abuse ceiling, not as normal-path flow control:
`STACY_MAX_MESSAGES_PER_HOUR` (default 60) per number. Crossing it stops coalescing, alerts the
admin **once** per contact per hour, and leaves the messages stored and unanswered — visible in
the PWA, never silently discarded.

**Group chats are keyed on the group, not the sender.** A 40-member group generates bursts from
different numbers that are all one conversation, and — the same reasoning as
`verifyTelegramActor()` — a group id identifies a room, not a person. `contact_policies` for a
group must be evaluated against the group, and a group is never eligible for `AUTO_REPLY` of
anything financial.

Coalescing is not a substitute for the existing gates. The merged text still goes through
`contact_policies`, the weak-AI cascade (`File 12.md`), and HITL exactly as a single message
would.

### Mixed modalities: stubs, not a join-wait

P1 text finishing in tens of milliseconds while P2 OCR takes seconds is **intended**. W3
forbids inline vision on the WhatsApp hot path. W1 forbids auto-replying a computed total.
Waiting for Stark before Gwen speaks would hold P1 for P2 and put money on the conversational
path. The legal assembly (`InboundBurstSchema` in `policy.ts`):

```
window (STACY_BURST_WINDOW_MS) collects items in arrival order
  text            → stay in the buffer as text
  image/pdf/xlsx/csv
                  → persist original, enqueue W1 P2, put a STUB in the buffer
                    (intakeJobId + MIME). Never OCR fields, never a total.
                    invoices.id is allocated in W1 after Ben, not here
  voice           → W10 must finish or time out BEFORE the Gwen turn
                    (the turn's input IS the transcript — File 10 §5)
window close → ONE Gwen turn on assembled text + stubs
W1 completes later → Telegram HITL, independent of the WhatsApp reply
```

The coalescer waits for the **file to arrive**, not for OCR to finish. Caption then photo
inside 10 s is one thought. "What's the total on this bill?" is a financial intent: W14 →
Telegram HITL at any confidence; the number still comes from Ben after W1.

`STACY_MAX_INFLIGHT_PER_CONTACT = 1` already stops a second Pass 1 from racing the first. A
late photo joins the **next** buffer.

---

## 4. Training-data verification

### The problem

`model_training_dataset` is written whenever a human edits a field before approve
(`File 08.md` :53). "A human" is doing a lot of work in that sentence. A clerk who mistypes a
total creates a training row that teaches the model to make that mistake, and the golden-set
eval gate only catches it *after* a training run — late, and expensive.

The current stubs narrow the window (`File 04.md` :442 puts `requireRole('admin')` on approve, so
a clerk cannot approve their own edit) but do not close it: the clerk edits the fields, an admin
approves without re-reading them, and the row is written.

### The fix: two names, and they must differ

The audit proposed auto-verifying admin edits. That still trusts a single pair of eyes, and an
admin can typo a total as easily as a clerk. Record both parties instead:

```typescript
// model_training_dataset (additions)
editedByUserId:   uuid('edited_by_user_id').references(() => users.id).notNull(),
verifiedByUserId: uuid('verified_by_user_id').references(() => users.id),
isVerifiedForTraining: boolean('is_verified_for_training').default(false).notNull(),
verifiedAt: timestamp('verified_at', { withTimezone: true }),
```

Rules:

- A row is written on every human field edit, as today. Provenance is not the same as approval.
- `is_verified_for_training` starts `false` **regardless of the editor's role**.
- Setting it true requires an `admin` **and** `verified_by_user_id <> edited_by_user_id`.
  Self-verification is refused in code, not by convention.
- `scripts/train_agent_adapter.py export` filters on `is_verified_for_training = true`, and
  `MIN_TRAINING_SAMPLES` counts only verified rows. Otherwise the 200-row floor is satisfied by
  unreviewed data and the gate means nothing.
- An unverified row is never deleted. It is evidence of a correction even when it is not
  training data, and the image it references still must not be swept.

The PWA gets an admin review queue — a batch view of unverified diffs with the source crop
beside each one. Verifying is a deliberate act on a specific field change, not a bulk toggle.

---

## 5. Indian financial year & voucher numbering

### The rule

Indian books run **1 April to 31 March**. FY 2026-27 begins 2026-04-01 and ends 2027-03-31.

### The trap that makes this dangerous

`2026-27/PUR/0142` contains a **counter**, and W2's entire duplicate-voucher protection rests on
the voucher reference being *deterministic*. If the number is drawn from a sequence at export
time, then a retry after a partial failure — or two admins exporting concurrently — allocates a
*different* number for the same invoice. The pre-flight "does this reference exist?" query looks
for the new number, finds nothing, and posts a second voucher for an invoice Tally already has.
Duplicate vouchers are the one class of error this architecture treats as unrecoverable.

So the two identifiers stay separate and do different jobs:

| Field | Value | Purpose |
| :--- | :--- | :--- |
| `<VOUCHERKEY>`, `<REFERENCE>` | the invoice UUID | **Idempotency.** Deterministic, allocated at intake, never changes |
| `<VOUCHERNUMBER>` | `2026-27/PUR/0142` | **Human readability.** Allocated once, then persisted and reused |

The pre-flight existence check queries on the **UUID**, never on the human-readable number.

### Allocation

```
export batch begins (single Drizzle transaction)
  → for each approved invoice:
      → if invoices.voucher_number IS NOT NULL → REUSE it. Never reallocate
      → else:
          → fy = resolveFinancialYear(invoice.invoice_date)   // NOT now()
          → SELECT ... FROM voucher_sequences
              WHERE financial_year = fy AND prefix = 'PUR'
              FOR UPDATE                                       // row lock, not a sequence
          → number = fy + '/PUR/' + pad(next_number, 4)
          → UPDATE voucher_sequences SET next_number = next_number + 1
          → persist invoices.financial_year + invoices.voucher_number
  → commit with the export_batches row
```

**A table row with `FOR UPDATE`, not a Postgres `SEQUENCE`.** Sequences do not roll back, so a
failed transaction burns a number and leaves a gap in the voucher series. Auditors ask about
gaps in voucher numbering, and "the database allocated it and then we aborted" is a conversation
worth engineering away.

**`resolveFinancialYear()` takes the invoice date, not the current date.** An invoice dated
2026-03-31 belongs to FY 2025-26 even when it is exported on 2026-04-02. Deriving the year from
`now()` misfiles every late-March document, once a year, in a way that surfaces months later
during filing.

```ts
// packages/shared/src/schemas/vault.ts (addition)
//
// NOT named `FinancialYear`: that identifier is already the z.infer of
// FinancialYearSchema (the '2026-27' string label) in this same file, and two
// exports of one name is a TS2300 duplicate-identifier error.
export interface ResolvedFinancialYear {
  label: string;      // '2026-27'
  startYear: number;  // 2026
  startDate: string;  // '2026-04-01'
  endDate: string;    // '2027-03-31'
}

/** Indian FY: 1 April - 31 March. Derived from the DOCUMENT date, never from now(). */
export function resolveFinancialYear(isoDate: string): ResolvedFinancialYear {
  const [y, m] = isoDate.split('-').map(Number);
  const startYear = m >= 4 ? y : y - 1;   // Jan-Mar belongs to the FY that began last April
  return {
    label: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    startYear,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
  };
}
```

This is deterministic TypeScript, in `@gwen/shared`, on the same footing as `determineTaxType()`.
No model participates in deciding which year a document belongs to.

### Schema additions

```typescript
// invoices (additions)
financialYear: text('financial_year'),        // '2026-27', set at export
voucherNumber: text('voucher_number'),        // '2026-27/PUR/0142', allocated ONCE

// new table
export const voucherSequences = pgTable(
  'voucher_sequences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    financialYear: text('financial_year').notNull(),
    prefix: text('prefix').notNull(),           // 'PUR' | 'SAL' | 'JRN'
    nextNumber: integer('next_number').default(1).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    fyPrefixUq: uniqueIndex('voucher_sequences_fy_prefix_uq').on(table.financialYear, table.prefix),
  })
);
```

### XML builder — current law (`File 05.md`)

`File 05.md` now emits `<VOUCHERKEY>` / `<REFERENCE>` (the invoice UUID) and runs every
interpolated string through `xmlEscape` (`&` → `&amp;`, `<` → `&lt;`, plus `>`, `"`, `'`).
`voucherKey` is escaped too, even though it is a UUID today.

Do not copy an older sample that omitted the key or interpolated OCR strings raw.
Ledger matching is `ledger_aliases` exact, then `fuse.js` at `FUSE_LEDGER_THRESHOLD`;
unmatched is HITL, never an invented ledger name.

---

## 6. Boot-time pre-flight checks (`server.ts`)

### The problem

`File 04.md` :425 exposes `/health` returning `{ status: 'ok' }`, which reports that Fastify is
running and nothing else. A stale Cloudflare tunnel URL means Telegram silently posts approvals
into the void: the bot looks fine, the backend looks fine, and approvals just stop arriving.

### The checks

Run on `onReady`, and distinguish fatal from loud:

| Check | On failure |
| :--- | :--- |
| Postgres reachable, migrations current | **Fatal.** Refuse to start |
| `vector` extension present | **Fatal** once Phase 8 ships — a missing extension surfaces as a confusing query error much later |
| Redis reachable | **Fatal.** No queue means no OCR and no outbox |
| `gwen_readonly` role exists and is read-only | **Fatal** if Grey is enabled — verify by attempting a write and requiring it to fail |
| Telegram `getWebhookInfo` matches `TELEGRAM_WEBHOOK_URL` | **Loud.** Alert admin, keep serving; the PWA still works |
| `getWebhookInfo.last_error_date` recent, or `pending_update_count` high | **Loud.** The tunnel is up but deliveries are failing |
| Ollama reachable and required model tags present | **Loud.** Jobs queue rather than crash; a missing pinned adapter tag is a config error worth naming at boot |
| `whisper.cpp` binary + ggml model on disk (`scripts/vendor_whisper.ps1`) | **Loud** if voice is enabled |
| `infra/bin/onnx/` model present | **Loud** if `WEAK_AI_ENABLED` |

Verifying `gwen_readonly` by *attempting a write and requiring failure* is the only check that
proves the grant, rather than proving a role with that name exists.

`/health` then returns something worth alerting on: per-dependency status, queue depth for P1 and
P2, and the count of `outbox_events` where `status='failed' AND alerted_at IS NULL`.
`GET /api/observability/metrics` (admin JWT) is the rolling history — P1/P2 p50/p95 and
model-swap count — so you can tell whether the affinity window is getting worse. It is not a
public scrape and must not be on a Cloudflare catch-all to `:3000`.

---

## 7. Environment

```bash
# --- Stark image normalisation (File 13 section 1) ---
# Resolution is a retry dimension, not a fixed ceiling: a Pass 2 failure re-runs
# the ONE permitted retry at the larger cap before escalating to a human.
STARK_IMAGE_MAX_EDGE_PX=1920
STARK_IMAGE_RETRY_EDGE_PX=2560

# --- Outbox dead-letter (section 2) ---
# The DLQ alert goes DIRECT to Telegram, never through the outbox it is reporting on.
OUTBOX_MAX_RETRIES=5
OUTBOX_LEASE_TIMEOUT_MS=120000   # reclaim rows stranded in 'processing' by a worker crash

# --- Stacy burst control (section 3) ---
# Coalesce a burst into one turn; do not ration a real customer's messages.
STACY_BURST_WINDOW_MS=10000
STACY_MAX_INFLIGHT_PER_CONTACT=1
STACY_MAX_MESSAGES_PER_HOUR=60   # abuse ceiling only, not normal-path flow control

# --- Whisper / ffmpeg process lifecycle (File 10 section 5) ---
# Hang or corrupt OGG must not orphan a C++ binary after PM2 restart.
WHISPER_TIMEOUT_MS=60000
FFMPEG_TIMEOUT_MS=15000
WHISPER_KILL_GRACE_MS=2000
WHISPER_MAX_CONCURRENCY=1

# --- Voucher numbering (section 5) ---
# The FY comes from the INVOICE date, never from now().
VOUCHER_PREFIX_PURCHASE=PUR
VOUCHER_NUMBER_PAD=4

# --- Boot pre-flight (section 6) ---
BOOT_CHECK_TELEGRAM_WEBHOOK=true
BOOT_CHECK_OLLAMA=true
```

---

## 8. Voice file retention

`uploads/voice/` has a directory (`File 01.md` :259) and an ffmpeg conversion step
(`File 10.md` :315) but no retention rule, so audio accumulates forever.

Immediate `fs.unlink` after transcription — the original proposal — is too aggressive in one
specific case: if a voice note seeded an invoice draft that a human later disputes, the audio is
the only evidence of what was actually said. Split the two artifacts:

| Artifact | Policy |
| :--- | :--- |
| Derived 16 kHz mono WAV | Delete immediately after `whisper.cpp` exits. It is reproducible from the source |
| Source OGG/Opus from WhatsApp | Retain `VOICE_RETENTION_DAYS` (default 7), then sweep |
| Source referenced by an `audit_logs` escalation | **Excluded from the sweep,** same carve-out `visual_exemplars` and `model_training_dataset.image_path` already have |

```bash
VOICE_RETENTION_DAYS=7
```

A transcript is `source='voice'` text in the normal HITL flow either way. Retention changes what
can be re-checked later; it changes nothing about what a voice note is allowed to authorise,
which remains nothing.

---

## 9. Definition of done

1. Stark never receives an unnormalised camera image, and the original file on disk is never
   modified or replaced.
2. A Pass 2 failure re-runs the single permitted retry at the larger resolution. There is still
   no third attempt.
3. A permanently failed outbox event writes `audit_logs` **first**, then alerts Telegram
   **directly** — never through the outbox — and no customer phone number appears in the alert.
4. Rows stranded in `processing` past the lease are reclaimed and can still reach the DLQ.
5. Stacy coalesces a burst into one Gwen turn. Documents join as W1 stubs, not OCR fields;
   voice transcribes (or times out) before the turn; the reply does **not** wait for Stark.
   `IGNORED` drops before the budget is spent; `INSTANT_ALERT` bypasses the limiter; nothing
   is silently discarded.
6. `is_verified_for_training` defaults false for every role, requires an admin, and refuses
   self-verification. The training exporter and `MIN_TRAINING_SAMPLES` count only verified rows.
7. A voucher number is allocated once from a `FOR UPDATE` row, reused on every retry, and
   derived from the **invoice** date. `<VOUCHERKEY>` still carries the UUID, and the pre-flight
   existence check still queries the UUID.
8. Every string interpolated into Tally XML is entity-escaped.
9. Boot fails on Postgres, Redis, or a missing `vector` extension; it alerts loudly on a
   webhook, Ollama, or model-file mismatch. `gwen_readonly` is verified by a write that fails.
10. `/health` reports per-dependency status, P1/P2 queue depth, and the unalerted dead-letter
    count.
