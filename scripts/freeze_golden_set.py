"""
scripts/freeze_golden_set.py

Offline W8 helper. Writes data/golden_set.jsonl and exits.

Never imported by Fastify. Never mutates invoices, outbox_events, or Tally.
train_agent_adapter.py already excludes golden ids from training JSONL.

Usage:
    python scripts/freeze_golden_set.py --from-example
    python scripts/freeze_golden_set.py --from-verified
    python scripts/freeze_golden_set.py --from-verified --allow-partial

--from-example copies the committed shape stub (fixture: true). That is for
scripts/eval_adapter.py --check only. It is not a production freeze.

--from-verified SELECTs is_verified_for_training rows. kind starts as "other";
label printed / thermal / handwritten / multi-page in the JSONL before eval.
A freeze below GOLDEN_SET_MIN_SAMPLES (default 50) is refused unless
--allow-partial, and even then promote_ready stays false.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
EXAMPLE_PATH = REPO_ROOT / "scripts" / "fixtures" / "golden_set.example.jsonl"
DEFAULT_OUT = REPO_ROOT / "data" / "golden_set.jsonl"
MIN_GOLDEN_DEFAULT = 50
PROMPT = "Extract all invoice fields from this document. Never calculate totals or GST."


def load_repo_env() -> None:
    env_path = REPO_ROOT / ".env"
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def min_cases() -> int:
    return int(os.getenv("GOLDEN_SET_MIN_SAMPLES", str(MIN_GOLDEN_DEFAULT)))


def write_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    body = "\n".join(json.dumps(row, ensure_ascii=True, separators=(",", ":")) for row in rows)
    path.write_text(body + "\n", encoding="utf-8")


def freeze_from_example(out: Path, force: bool) -> None:
    if not EXAMPLE_PATH.is_file():
        raise SystemExit(f"Example fixture missing at {EXAMPLE_PATH}")
    if out.exists() and not force:
        raise SystemExit(f"{out} already exists. Pass --force to overwrite a local stub.")
    rows: list[dict] = []
    for line in EXAMPLE_PATH.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        row["fixture"] = True
        rows.append(row)
    write_jsonl(out, rows)
    print(f"Wrote {len(rows)} FIXTURE rows to {out}")
    print("Shape stub only. Run: python scripts/eval_adapter.py --check --golden", out)
    print("Do not --record-promotion against this file.")


def freeze_from_verified(out: Path, force: bool, allow_partial: bool) -> None:
    import psycopg2

    url = os.getenv("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is not set. Copy .env.example to .env first.")
    if out.exists() and not force:
        raise SystemExit(f"{out} already exists. Pass --force to overwrite.")

    with psycopg2.connect(url) as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT invoice_id, image_path, human_corrected_output
            FROM model_training_dataset
            WHERE is_verified_for_training = TRUE
            ORDER BY created_at ASC;
            """
        )
        db_rows = cur.fetchall()

    floor = min_cases()
    if len(db_rows) < floor and not allow_partial:
        raise SystemExit(
            f"Refusing production freeze: {len(db_rows)} verified rows, "
            f"minimum is {floor}. Do not invent fixture vendors to pad the set. "
            f"Use --from-example for a local --check stub, or --allow-partial "
            f"to write an unlabeled draft that still cannot promote."
        )

    rows: list[dict] = []
    for invoice_id, image_path, corrected in db_rows:
        expected = corrected
        if isinstance(expected, str):
            expected = json.loads(expected)
        invoice_key = str(invoice_id)
        rows.append(
            {
                "id": invoice_key,
                "invoice_id": invoice_key,
                "kind": "other",
                "fixture": False,
                "image_path": str(image_path),
                "prompt": PROMPT,
                "expected": expected,
            }
        )

    write_jsonl(out, rows)
    print(f"Wrote {len(rows)} verified rows to {out} (kind=other until you label them).")
    print("Label printed / thermal / handwritten / multi-page and keep a BILL_OF_SUPPLY case.")
    print("Those ids stay excluded from train_agent_adapter.py export.")
    if len(rows) < floor:
        print(f"BELOW GOLDEN_SET_MIN_SAMPLES={floor} — eval will refuse promotion.")


def main() -> None:
    load_repo_env()
    parser = argparse.ArgumentParser(description="Freeze data/golden_set.jsonl (offline, no Tally).")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--from-example",
        action="store_true",
        help="Copy scripts/fixtures/golden_set.example.jsonl as a fixture stub.",
    )
    source.add_argument(
        "--from-verified",
        action="store_true",
        help="SELECT verified model_training_dataset rows. Read-only.",
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--force", action="store_true")
    parser.add_argument(
        "--allow-partial",
        action="store_true",
        help="Allow a verified export below GOLDEN_SET_MIN_SAMPLES (still not promote-ready).",
    )
    args = parser.parse_args()

    if args.from_example:
        freeze_from_example(args.out, args.force)
        return
    freeze_from_verified(args.out, args.force, args.allow_partial)


if __name__ == "__main__":
    main()
