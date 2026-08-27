"""
scripts/cleanup_uploads.py

Offline media sweeper. Never imported by Fastify.

Default is dry-run. Paths referenced by invoices, model_training_dataset, or
visual_exemplars are never deleted — that is the File 08 / File 13 carve-out.

    python scripts/cleanup_uploads.py
    python scripts/cleanup_uploads.py --apply
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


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


def referenced_paths() -> set[Path]:
    import psycopg2

    url = os.getenv("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is not set. Copy .env.example to .env first.")
    found: set[str] = set()
    with psycopg2.connect(url) as conn, conn.cursor() as cur:
        cur.execute("SELECT image_path FROM invoices WHERE image_path IS NOT NULL")
        found.update(row[0] for row in cur.fetchall() if row[0])
        cur.execute("SELECT image_path FROM model_training_dataset WHERE image_path IS NOT NULL")
        found.update(row[0] for row in cur.fetchall() if row[0])
        cur.execute(
            "SELECT crop_image_path FROM visual_exemplars WHERE crop_image_path IS NOT NULL"
        )
        found.update(row[0] for row in cur.fetchall() if row[0])

    resolved: set[Path] = set()
    for raw in found:
        candidates = [Path(raw), REPO_ROOT / raw, REPO_ROOT / "packages" / "backend" / raw]
        for candidate in candidates:
            if candidate.is_file():
                resolved.add(candidate.resolve())
    return resolved


def main() -> None:
    load_repo_env()
    parser = argparse.ArgumentParser(description="Sweep unreferenced uploads. Dry-run by default.")
    parser.add_argument("--apply", action="store_true", help="Actually delete unreferenced files.")
    args = parser.parse_args()

    protected = referenced_paths()
    roots = [
        REPO_ROOT / "uploads" / "documents",
        REPO_ROOT / "uploads" / "exemplars",
    ]
    candidates: list[Path] = []
    for root in roots:
        if not root.is_dir():
            continue
        for path in root.rglob("*"):
            if path.is_file() and path.resolve() not in protected:
                candidates.append(path)

    print(f"Protected referenced files: {len(protected)}")
    print(f"Unreferenced candidates:    {len(candidates)}")
    for path in candidates:
        print(f"  {path}")

    if not args.apply:
        print("Dry-run. Pass --apply to delete unreferenced files only.")
        return

    deleted = 0
    for path in candidates:
        if path.resolve() in protected:
            continue
        path.unlink()
        deleted += 1
    print(f"Deleted {deleted} unreferenced file(s). Training/exemplar/invoice originals kept.")


if __name__ == "__main__":
    main()
