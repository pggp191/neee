"""
scripts/eval_adapter.py

Deterministic promotion gate for distilled Gwen agents (File 08 / W8).

A fine-tune that improves vendor names while degrading amounts is a net loss.
No adapter reaches production until it clears every threshold here.

Comparison is exact and done in Python. An LLM is never used as a judge.

Usage:
    python scripts/eval_adapter.py --model gwen-stark:v2 --golden ./data/golden_set.jsonl
    python scripts/eval_adapter.py --model gwen-stark:v2 --baseline qwen2.5vl:7b

Exit code 0 = promotable. Non-zero = rejected.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
GSTIN_RE = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
DOCUMENT_TYPES = {"TAX_INVOICE", "BILL_OF_SUPPLY", "RECEIPT", "OTHER", "UNKNOWN"}
REQUEST_TIMEOUT_S = 180

THRESHOLDS: dict[str, float] = {
    "schema_valid": 1.00,
    "totalAmount": 0.98,
    "invoiceDate": 0.95,
    "vendorName": 0.90,
}

REQUIRED_FIELDS = ("vendorName", "invoiceDate", "totalAmount")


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


def unwrap(field: object) -> object:
    """Fields arrive as {value, confidence}; comparison only cares about value."""
    if isinstance(field, dict) and "value" in field:
        return field["value"]
    return field


def confidence_ok(field: object) -> bool:
    if not isinstance(field, dict) or "confidence" not in field:
        return True
    try:
        score = float(field["confidence"])
    except (TypeError, ValueError):
        return False
    return 0.0 <= score <= 1.0


def schema_valid(actual: object) -> bool:
    """Subset of ExtractedInvoiceSchema. Absent documentType is valid (UNKNOWN / HITL)."""
    if not isinstance(actual, dict):
        return False
    if not all(key in actual for key in REQUIRED_FIELDS):
        return False
    vendor = unwrap(actual.get("vendorName"))
    invoice_date = unwrap(actual.get("invoiceDate"))
    total = unwrap(actual.get("totalAmount"))
    if not isinstance(vendor, str) or not vendor.strip():
        return False
    if not isinstance(invoice_date, str) or not DATE_RE.match(invoice_date):
        return False
    try:
        if Decimal(str(total)) <= 0:
            return False
    except (InvalidOperation, TypeError, ValueError):
        return False
    for key in REQUIRED_FIELDS:
        if not confidence_ok(actual.get(key)):
            return False
    document_type = unwrap(actual["documentType"]) if "documentType" in actual else None
    if document_type is not None and document_type not in DOCUMENT_TYPES:
        return False
    for gstin_key in ("vendorGstin", "buyerGstin"):
        if gstin_key not in actual:
            continue
        gstin = unwrap(actual.get(gstin_key))
        if gstin in (None, ""):
            continue
        if not isinstance(gstin, str) or not GSTIN_RE.match(gstin):
            return False
    return True


def values_match(field_name: str, expected: object, actual: object) -> bool:
    expected, actual = unwrap(expected), unwrap(actual)

    if field_name == "totalAmount":
        try:
            return Decimal(str(expected)).quantize(Decimal("0.01")) == Decimal(str(actual)).quantize(
                Decimal("0.01")
            )
        except (InvalidOperation, TypeError, ValueError):
            return False

    if isinstance(expected, str) and isinstance(actual, str):
        return expected.strip().casefold() == actual.strip().casefold()

    return expected == actual


def load_image_b64(sample: dict) -> str | None:
    if image_b64 := sample.get("image_base64"):
        return str(image_b64)
    image_path = sample.get("image_path")
    if not image_path:
        return None
    path = Path(image_path)
    if not path.is_file():
        path = REPO_ROOT / image_path
    if not path.is_file():
        return None
    return base64.b64encode(path.read_bytes()).decode("ascii")


def query_model(model: str, sample: dict, ollama_base: str) -> dict | None:
    """Run one golden-set sample through Ollama. Returns parsed JSON or None."""
    import requests

    payload: dict[str, object] = {
        "model": model,
        "prompt": sample.get("prompt", "Extract all invoice fields from this document."),
        "stream": False,
        "format": "json",
        "options": {"temperature": 0.1},
    }
    image_b64 = load_image_b64(sample)
    if image_b64:
        payload["images"] = [image_b64]
    if system := sample.get("system"):
        payload["system"] = system

    try:
        response = requests.post(
            f"{ollama_base}/api/generate", json=payload, timeout=REQUEST_TIMEOUT_S
        )
        response.raise_for_status()
        return json.loads(response.json()["response"])
    except (requests.RequestException, json.JSONDecodeError, KeyError, TypeError):
        return None


def evaluate(model: str, samples: list[dict], ollama_base: str) -> dict:
    """Score one model against the golden set. Exact Python comparison only."""
    total = len(samples)
    schema_hits = 0
    field_hits = dict.fromkeys(REQUIRED_FIELDS, 0)
    amount_failures: set[str] = set()
    vendor_failures: set[str] = set()

    for index, sample in enumerate(samples):
        sample_id = str(sample.get("id") or sample.get("invoice_id") or f"sample_{index}")
        expected = sample["expected"]
        actual = query_model(model, sample, ollama_base)

        if not schema_valid(actual):
            amount_failures.add(sample_id)
            vendor_failures.add(sample_id)
            continue

        schema_hits += 1
        assert actual is not None
        for field in REQUIRED_FIELDS:
            if values_match(field, expected.get(field), actual.get(field)):
                field_hits[field] += 1
            elif field == "totalAmount":
                amount_failures.add(sample_id)
            elif field == "vendorName":
                vendor_failures.add(sample_id)

    scores = {"schema_valid": schema_hits / total}
    scores.update({field: hits / total for field, hits in field_hits.items()})
    return {
        "scores": scores,
        "amount_failures": amount_failures,
        "vendor_failures": vendor_failures,
    }


def record_promotion(model: str, golden: Path, result: dict, baseline: str | None) -> None:
    import psycopg2

    url = os.getenv("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is not set; cannot write MODEL_PROMOTED.")
    metadata = {
        "model": model,
        "golden": str(golden),
        "baseline": baseline,
        "scores": result["scores"],
        "amount_failures": sorted(result["amount_failures"]),
        "vendor_failures": sorted(result["vendor_failures"]),
    }
    with psycopg2.connect(url) as conn, conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO audit_logs (action, actor, metadata)
            VALUES ('MODEL_PROMOTED', 'eval_adapter.py', %s::jsonb);
            """,
            (json.dumps(metadata),),
        )
        conn.commit()
    print("Wrote audit_logs action='MODEL_PROMOTED'. Pin the tag in .env; keep the previous two tags.")


def main() -> None:
    load_repo_env()
    parser = argparse.ArgumentParser(description="Gwen adapter promotion gate.")
    parser.add_argument("--model", required=True, help="Candidate Ollama tag, e.g. gwen-stark:v2")
    parser.add_argument("--golden", type=Path, default=REPO_ROOT / "data" / "golden_set.jsonl")
    parser.add_argument("--baseline", help="Current production tag, for regression comparison")
    parser.add_argument(
        "--record-promotion",
        action="store_true",
        help="After a PASS, insert audit_logs MODEL_PROMOTED (never writes invoices/outbox/Tally).",
    )
    args = parser.parse_args()

    ollama_base = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")

    if not args.golden.exists():
        sys.exit(
            f"Golden set not found at {args.golden}.\n"
            "Freeze ~50 hand-verified invoices spanning your real vendor mix "
            "(handwritten, printed, faded thermal, multi-page) before promoting anything."
        )

    samples = [
        json.loads(line)
        for line in args.golden.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    if not samples:
        sys.exit(f"Golden set at {args.golden} is empty.")

    print(f"Evaluating '{args.model}' against {len(samples)} golden samples...\n")

    result = evaluate(args.model, samples, ollama_base)
    failed: list[str] = []

    for metric, threshold in THRESHOLDS.items():
        score = result["scores"].get(metric, 0.0)
        ok = score >= threshold
        print(f"  {'PASS' if ok else 'FAIL'}  {metric:<14} {score:6.1%}  (min {threshold:.0%})")
        if not ok:
            failed.append(f"{metric} {score:.1%} < {threshold:.0%}")

    if args.baseline:
        print(f"\nRegression check against baseline '{args.baseline}'...")
        baseline = evaluate(args.baseline, samples, ollama_base)
        new_amount = result["amount_failures"] - baseline["amount_failures"]
        new_vendor = result["vendor_failures"] - baseline["vendor_failures"]
        if new_amount:
            print(f"  FAIL  {len(new_amount)} new numeric (totalAmount) regressions:")
            for sample_id in sorted(new_amount):
                print(f"          - {sample_id}")
            failed.append(f"{len(new_amount)} new amount regressions")
        else:
            print("  PASS  no new amount regressions")
        if new_vendor:
            print(f"  FAIL  {len(new_vendor)} new vendorName regressions:")
            for sample_id in sorted(new_vendor):
                print(f"          - {sample_id}")
            failed.append(f"{len(new_vendor)} new vendor regressions")
        else:
            print("  PASS  no new vendor regressions")

    if failed:
        print("\nREJECTED — do not promote this adapter.")
        for reason in failed:
            print(f"  - {reason}")
        sys.exit(1)

    print("\nPROMOTABLE.")
    if args.record_promotion:
        record_promotion(args.model, args.golden, result, args.baseline)
    else:
        print("Record an audit_logs row with action='MODEL_PROMOTED' (or re-run with --record-promotion),")
        print("then update the pinned tag in .env.")


if __name__ == "__main__":
    main()
