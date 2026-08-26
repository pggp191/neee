"""
scripts/eval_adapter.py

Deterministic promotion gate for distilled Gwen agents.

A fine-tune that improves vendor names while degrading amounts is a net loss.
No adapter reaches production until it clears every threshold here.

Comparison is exact and done in Python. An LLM is never used as a judge —
that would reintroduce the hallucination this whole architecture exists to prevent.

Usage:
    python scripts/eval_adapter.py --model gwen-stark:v2 --golden ./data/golden_set.jsonl
    python scripts/eval_adapter.py --model gwen-stark:v2 --baseline qwen2.5vl:7b

Exit code 0 = promotable. Non-zero = rejected.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

import requests

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434")
REQUEST_TIMEOUT_S = 180

# Field-level pass marks. Money is the expensive failure, so it is strictest.
THRESHOLDS: dict[str, float] = {
    "schema_valid": 1.00,
    "totalAmount": 0.98,
    "invoiceDate": 0.95,
    "vendorName": 0.90,
}

REQUIRED_FIELDS = ("vendorName", "invoiceDate", "totalAmount")


def unwrap(field: object) -> object:
    """Fields arrive as {value, confidence}; comparison only cares about value."""
    if isinstance(field, dict) and "value" in field:
        return field["value"]
    return field


def values_match(field_name: str, expected: object, actual: object) -> bool:
    expected, actual = unwrap(expected), unwrap(actual)

    if field_name == "totalAmount":
        try:
            # Compare as exact decimals; float arithmetic would create phantom mismatches.
            return Decimal(str(expected)).quantize(Decimal("0.01")) == Decimal(str(actual)).quantize(
                Decimal("0.01")
            )
        except (InvalidOperation, TypeError, ValueError):
            return False

    if isinstance(expected, str) and isinstance(actual, str):
        return expected.strip().casefold() == actual.strip().casefold()

    return expected == actual


def query_model(model: str, sample: dict) -> dict | None:
    """Run one golden-set sample through Ollama. Returns parsed JSON or None."""
    payload: dict[str, object] = {
        "model": model,
        "prompt": sample.get("prompt", "Extract all invoice fields from this document."),
        "stream": False,
        "format": "json",
        "options": {"temperature": 0.1},
    }
    if image_b64 := sample.get("image_base64"):
        payload["images"] = [image_b64]

    try:
        response = requests.post(
            f"{OLLAMA_BASE_URL}/api/generate", json=payload, timeout=REQUEST_TIMEOUT_S
        )
        response.raise_for_status()
        return json.loads(response.json()["response"])
    except (requests.RequestException, json.JSONDecodeError, KeyError):
        return None


def evaluate(model: str, samples: list[dict]) -> dict:
    """Score one model against the golden set."""
    total = len(samples)
    schema_valid = 0
    field_hits = dict.fromkeys(REQUIRED_FIELDS, 0)
    amount_failures: list[str] = []

    for index, sample in enumerate(samples):
        expected = sample["expected"]
        actual = query_model(model, sample)

        if actual is None or not all(key in actual for key in REQUIRED_FIELDS):
            amount_failures.append(sample.get("id", f"sample_{index}"))
            continue

        schema_valid += 1
        for field in REQUIRED_FIELDS:
            if values_match(field, expected.get(field), actual.get(field)):
                field_hits[field] += 1
            elif field == "totalAmount":
                amount_failures.append(sample.get("id", f"sample_{index}"))

    scores = {"schema_valid": schema_valid / total}
    scores.update({field: hits / total for field, hits in field_hits.items()})
    return {"scores": scores, "amount_failures": set(amount_failures)}


def main() -> None:
    parser = argparse.ArgumentParser(description="Gwen adapter promotion gate.")
    parser.add_argument("--model", required=True, help="Candidate Ollama tag, e.g. gwen-stark:v2")
    parser.add_argument("--golden", type=Path, default=Path("./data/golden_set.jsonl"))
    parser.add_argument("--baseline", help="Current production tag, for regression comparison")
    args = parser.parse_args()

    if not args.golden.exists():
        sys.exit(
            f"Golden set not found at {args.golden}.\n"
            "Freeze ~50 hand-verified invoices spanning your real vendor mix "
            "(handwritten, printed, faded thermal, multi-page) before promoting anything."
        )

    samples = [json.loads(line) for line in args.golden.read_text(encoding="utf-8").splitlines() if line.strip()]
    print(f"Evaluating '{args.model}' against {len(samples)} golden samples...\n")

    result = evaluate(args.model, samples)
    failed: list[str] = []

    for metric, threshold in THRESHOLDS.items():
        score = result["scores"].get(metric, 0.0)
        ok = score >= threshold
        print(f"  {'PASS' if ok else 'FAIL'}  {metric:<14} {score:6.1%}  (min {threshold:.0%})")
        if not ok:
            failed.append(f"{metric} {score:.1%} < {threshold:.0%}")

    if args.baseline:
        print(f"\nRegression check against baseline '{args.baseline}'...")
        baseline = evaluate(args.baseline, samples)
        new_errors = result["amount_failures"] - baseline["amount_failures"]
        if new_errors:
            print(f"  FAIL  {len(new_errors)} invoices where the candidate broke a correct amount:")
            for sample_id in sorted(new_errors):
                print(f"          - {sample_id}")
            failed.append(f"{len(new_errors)} new amount regressions")
        else:
            print("  PASS  no new amount regressions")

    if failed:
        print("\nREJECTED — do not promote this adapter.")
        for reason in failed:
            print(f"  - {reason}")
        sys.exit(1)

    print("\nPROMOTABLE.")
    print("Record an audit_logs row with action='MODEL_PROMOTED' (model tag, adapter path,")
    print("dataset row count, and these metrics), then update the pinned tag in .env.")


if __name__ == "__main__":
    main()
