"""
scripts/train_agent_adapter.py

Offline QLoRA training for Gwen's distilled sub-agents (File 08 / W8).

This is build-time tooling only. It never runs inside Fastify, never serves a
request, and never mutates invoices, outbox_events, or Tally. Its only database
access on `export` is a READ of `model_training_dataset`.

Usage:
    python scripts/train_agent_adapter.py export --agent ferb
    python scripts/train_agent_adapter.py train  --agent ferb

Then convert the PEFT directory to GGUF and register with Ollama (File 08.md).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
MIN_TRAINING_SAMPLES_DEFAULT = 200
VALIDATION_FRACTION = 0.10
SPLIT_SEED = "gwen-v1"


def load_repo_env() -> None:
    """Load repo-root .env without committing a fallback credential."""
    env_path = REPO_ROOT / ".env"
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def require_database_url() -> str:
    url = os.getenv("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is not set. Copy .env.example to .env first.")
    return url


@dataclass(frozen=True)
class AgentProfile:
    """Base model and task framing for one distilled specialist."""

    base_model: str
    vision: bool
    instruction: str


AGENTS: dict[str, AgentProfile] = {
    "gwen": AgentProfile(
        base_model="Qwen/Qwen2.5-1.5B-Instruct",
        vision=False,
        instruction="Route this task to exactly one specialist and return the routing JSON.",
    ),
    "ferb": AgentProfile(
        base_model="Qwen/Qwen2.5-1.5B-Instruct",
        vision=False,
        instruction="Rewrite the text in the requested Hindi (Devanagari) or Hinglish (Latin) register.",
    ),
    "ben": AgentProfile(
        base_model="Qwen/Qwen2.5-3B-Instruct",
        vision=False,
        instruction="Match the extracted party name to a canonical ledger name. Never compute amounts.",
    ),
    # Vision agent: a text-only base physically cannot read an image.
    "stark": AgentProfile(
        base_model="Qwen/Qwen2.5-VL-3B-Instruct",
        vision=True,
        instruction=(
            "Extract accounting and vendor data into the @gwen/shared JSON schema "
            "with per-field confidence. Never calculate totals or GST."
        ),
    ),
}


def _split_bucket(invoice_id: str) -> str:
    """Deterministic per-invoice split so one document never spans train and val."""
    digest = hashlib.sha256(f"{SPLIT_SEED}:{invoice_id}".encode()).hexdigest()
    return "val" if (int(digest[:8], 16) % 100) < int(VALIDATION_FRACTION * 100) else "train"


def resolve_media_path(image_path: str | None) -> Path | None:
    if not image_path:
        return None
    candidates = [
        Path(image_path),
        REPO_ROOT / image_path,
        REPO_ROOT / "packages" / "backend" / image_path,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    return None


def golden_invoice_ids(data_dir: Path) -> set[str]:
    """Golden set is frozen eval data and must never leak into training JSONL."""
    golden = data_dir / "golden_set.jsonl"
    if not golden.is_file():
        return set()
    ids: set[str] = set()
    for line in golden.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for key in ("invoice_id", "id"):
            value = row.get(key)
            if isinstance(value, str) and value:
                ids.add(value)
    return ids


def export_training_data(agent: str, out_dir: Path) -> tuple[int, int]:
    """Pull verified human-corrected pairs from Postgres into JSONL files."""
    import psycopg2

    profile = AGENTS[agent]
    min_samples = int(os.getenv("MIN_TRAINING_SAMPLES", str(MIN_TRAINING_SAMPLES_DEFAULT)))
    out_dir.mkdir(parents=True, exist_ok=True)
    excluded_ids = golden_invoice_ids(out_dir)

    with psycopg2.connect(require_database_url()) as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT invoice_id, image_path, model_raw_output, human_corrected_output
            FROM model_training_dataset
            WHERE is_verified_for_training = TRUE
            ORDER BY created_at ASC;
            """
        )
        rows = cur.fetchall()
        cur.execute(
            "SELECT count(*) FROM model_training_dataset "
            "WHERE is_verified_for_training = FALSE;"
        )
        unverified = int(cur.fetchone()[0])

    verified = len(rows)
    print(f"Verified rows:   {verified}")
    print(f"Unverified rows: {unverified} (held back — not training data)")
    if excluded_ids:
        print(f"Golden-set ids:  {len(excluded_ids)} (excluded from export if present)")

    if verified < min_samples:
        sys.exit(
            f"Refusing to export: {verified} VERIFIED samples, "
            f"minimum is {min_samples}. "
            f"{unverified} row(s) await admin verification in the PWA review queue."
        )

    buckets: dict[str, list[dict]] = {"train": [], "val": []}
    combined: list[dict] = []
    missing_images = 0
    skipped_golden = 0

    for invoice_id, image_path, raw_output, corrected_output in rows:
        invoice_key = str(invoice_id)
        if invoice_key in excluded_ids:
            skipped_golden += 1
            continue

        resolved = resolve_media_path(image_path) if profile.vision else None
        if profile.vision and resolved is None:
            missing_images += 1
            continue

        entry = {
            "invoice_id": invoice_key,
            "instruction": profile.instruction,
            "input": json.dumps(raw_output, ensure_ascii=False),
            "output": json.dumps(corrected_output, ensure_ascii=False),
        }
        if profile.vision and resolved is not None:
            entry["image_path"] = str(resolved)

        buckets[_split_bucket(invoice_key)].append(entry)
        combined.append(entry)

    if skipped_golden:
        print(f"Skipped {skipped_golden} verified row(s) that belong to the golden set.")
    if missing_images:
        print(f"WARNING: skipped {missing_images} rows whose source image is gone from disk.")

    if len(combined) < min_samples:
        sys.exit(
            f"Refusing to export: {len(combined)} usable verified samples after "
            f"image/golden filters, minimum is {min_samples}."
        )

    for split, entries in buckets.items():
        target = out_dir / f"{agent}_{split}.jsonl"
        with target.open("w", encoding="utf-8") as handle:
            for entry in entries:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")

    combined_path = out_dir / "training_data.jsonl"
    with combined_path.open("w", encoding="utf-8") as handle:
        for entry in combined:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")

    print(
        f"Exported {len(buckets['train'])} train / {len(buckets['val'])} val samples "
        f"for '{agent}' -> {combined_path}"
    )
    return len(buckets["train"]), len(buckets["val"])


def _lora_config(task_type: str = "CAUSAL_LM"):
    from peft import LoraConfig

    return LoraConfig(
        r=16,
        lora_alpha=32,
        lora_dropout=0.05,
        bias="none",
        task_type=task_type,
        target_modules=[
            "q_proj",
            "k_proj",
            "v_proj",
            "o_proj",
            "gate_proj",
            "up_proj",
            "down_proj",
        ],
    )


def _quant_config():
    import torch
    from transformers import BitsAndBytesConfig

    return BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16,
        bnb_4bit_use_double_quant=True,
    )


def _write_adapter_meta(out_dir: Path, agent: str, profile: AgentProfile) -> None:
    meta = {
        "agent": agent,
        "base_model": profile.base_model,
        "vision": profile.vision,
        "saved_at": datetime.now(timezone.utc).isoformat(),
        "note": "Convert this PEFT directory to GGUF before ollama create. Do not promote without eval_adapter.py.",
    }
    (out_dir / "adapter_meta.json").write_text(
        json.dumps(meta, indent=2) + "\n", encoding="utf-8"
    )


def train_text_adapter(
    agent: str,
    profile: AgentProfile,
    data_dir: Path,
    out_dir: Path,
    epochs: int,
    max_seq_len: int,
) -> None:
    from datasets import load_dataset
    from peft import get_peft_model, prepare_model_for_kbit_training
    from transformers import (
        AutoModelForCausalLM,
        AutoTokenizer,
        DataCollatorForLanguageModeling,
        Trainer,
        TrainingArguments,
    )

    train_file = data_dir / f"{agent}_train.jsonl"
    val_file = data_dir / f"{agent}_val.jsonl"
    if not train_file.exists():
        sys.exit(f"Missing {train_file}. Run the 'export' subcommand first.")

    tokenizer = AutoTokenizer.from_pretrained(profile.base_model, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    def to_prompt(example: dict) -> dict:
        messages = [
            {"role": "system", "content": example["instruction"]},
            {"role": "user", "content": example["input"]},
            {"role": "assistant", "content": example["output"]},
        ]
        text = tokenizer.apply_chat_template(messages, tokenize=False)
        return tokenizer(text, truncation=True, max_length=max_seq_len)

    dataset = load_dataset(
        "json",
        data_files={"train": str(train_file), "validation": str(val_file)},
    )
    tokenized = dataset.map(to_prompt, remove_columns=dataset["train"].column_names)

    model = AutoModelForCausalLM.from_pretrained(
        profile.base_model,
        quantization_config=_quant_config(),
        device_map="auto",
        trust_remote_code=True,
    )
    model = prepare_model_for_kbit_training(model)
    model = get_peft_model(model, _lora_config())
    model.print_trainable_parameters()

    trainer = Trainer(
        model=model,
        args=TrainingArguments(
            output_dir=str(out_dir),
            num_train_epochs=epochs,
            per_device_train_batch_size=1,
            gradient_accumulation_steps=8,
            learning_rate=2e-4,
            lr_scheduler_type="cosine",
            warmup_ratio=0.03,
            bf16=True,
            gradient_checkpointing=True,
            logging_steps=10,
            eval_strategy="epoch",
            save_strategy="epoch",
            report_to="none",
        ),
        train_dataset=tokenized["train"],
        eval_dataset=tokenized["validation"],
        data_collator=DataCollatorForLanguageModeling(tokenizer, mlm=False),
    )
    trainer.train()
    out_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(out_dir))
    tokenizer.save_pretrained(str(out_dir))
    _write_adapter_meta(out_dir, agent, profile)


def train_vision_adapter(
    agent: str,
    profile: AgentProfile,
    data_dir: Path,
    out_dir: Path,
    epochs: int,
    max_seq_len: int,
) -> None:
    """4-bit QLoRA on Qwen2.5-VL. A text-only base cannot be used here."""
    import torch
    from peft import get_peft_model, prepare_model_for_kbit_training
    from PIL import Image
    from torch.utils.data import Dataset
    from transformers import AutoProcessor, Trainer, TrainingArguments

    try:
        from transformers import Qwen2_5_VLForConditionalGeneration as VlModel
    except ImportError:
        try:
            from transformers import AutoModelForVision2Seq as VlModel
        except ImportError as err:
            sys.exit(
                "This transformers build cannot load Qwen2.5-VL. "
                "Upgrade transformers in the training venv (see scripts/requirements-training.txt). "
                f"Original error: {err}"
            )

    train_file = data_dir / f"{agent}_train.jsonl"
    val_file = data_dir / f"{agent}_val.jsonl"
    if not train_file.exists():
        sys.exit(f"Missing {train_file}. Run the 'export' subcommand first.")

    processor = AutoProcessor.from_pretrained(profile.base_model, trust_remote_code=True)

    class StarkJsonlDataset(Dataset):
        def __init__(self, path: Path) -> None:
            self.rows = [
                json.loads(line)
                for line in path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]

        def __len__(self) -> int:
            return len(self.rows)

        def __getitem__(self, index: int) -> dict:
            row = self.rows[index]
            image = Image.open(row["image_path"]).convert("RGB")
            user_text = row.get("input") or "Extract all invoice fields from this document."
            messages = [
                {"role": "system", "content": row["instruction"]},
                {
                    "role": "user",
                    "content": [
                        {"type": "image"},
                        {"type": "text", "text": user_text},
                    ],
                },
                {"role": "assistant", "content": row["output"]},
            ]
            prompt = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
            encoded = processor(
                text=[prompt],
                images=[image],
                return_tensors="pt",
                truncation=True,
                max_length=max_seq_len,
            )
            item = {key: value.squeeze(0) for key, value in encoded.items()}
            item["labels"] = item["input_ids"].clone()
            return item

    def collate(features: list[dict]) -> dict:
        keys = features[0].keys()
        batch: dict[str, torch.Tensor] = {}
        for key in keys:
            tensors = [feature[key] for feature in features]
            if key in {"input_ids", "labels", "attention_mask"}:
                batch[key] = torch.nn.utils.rnn.pad_sequence(
                    tensors,
                    batch_first=True,
                    padding_value=processor.tokenizer.pad_token_id or 0,
                )
            else:
                batch[key] = torch.stack(tensors)
        if processor.tokenizer.pad_token_id is not None:
            batch["labels"] = batch["labels"].masked_fill(
                batch["labels"] == processor.tokenizer.pad_token_id, -100
            )
        return batch

    model = VlModel.from_pretrained(
        profile.base_model,
        quantization_config=_quant_config(),
        device_map="auto",
        trust_remote_code=True,
    )
    model = prepare_model_for_kbit_training(model)
    model = get_peft_model(model, _lora_config())
    model.print_trainable_parameters()

    trainer = Trainer(
        model=model,
        args=TrainingArguments(
            output_dir=str(out_dir),
            num_train_epochs=epochs,
            per_device_train_batch_size=1,
            gradient_accumulation_steps=8,
            learning_rate=2e-4,
            lr_scheduler_type="cosine",
            warmup_ratio=0.03,
            bf16=True,
            gradient_checkpointing=True,
            logging_steps=10,
            eval_strategy="epoch",
            save_strategy="epoch",
            report_to="none",
            remove_unused_columns=False,
        ),
        train_dataset=StarkJsonlDataset(train_file),
        eval_dataset=StarkJsonlDataset(val_file) if val_file.exists() else None,
        data_collator=collate,
    )
    trainer.train()
    out_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(out_dir))
    processor.save_pretrained(str(out_dir))
    _write_adapter_meta(out_dir, agent, profile)


def train_adapter(agent: str, data_dir: Path, out_dir: Path, epochs: int, max_seq_len: int) -> None:
    profile = AGENTS[agent]
    if profile.vision:
        train_vision_adapter(agent, profile, data_dir, out_dir, epochs, max_seq_len)
    else:
        train_text_adapter(agent, profile, data_dir, out_dir, epochs, max_seq_len)

    gguf = out_dir.with_suffix(".gguf") if out_dir.suffix == "" else Path(str(out_dir) + ".gguf")
    print(f"\nAdapter saved to {out_dir}")
    print("Next: convert to GGUF against the SAME base, then ollama create, then eval_adapter.py.")
    print(
        "python ../llama.cpp/convert_lora_to_gguf.py "
        f"--base {profile.base_model} --outfile {gguf} {out_dir}"
    )
    print("An adapter that has not passed the eval gate must not be promoted.")


def main() -> None:
    load_repo_env()
    parser = argparse.ArgumentParser(description="Gwen offline agent distillation.")
    sub = parser.add_subparsers(dest="command", required=True)

    exporter = sub.add_parser("export", help="Export verified human-corrected pairs to JSONL.")
    exporter.add_argument("--agent", required=True, choices=sorted(AGENTS))
    exporter.add_argument("--out", default=REPO_ROOT / "data", type=Path)

    trainer_cmd = sub.add_parser("train", help="Train a 4-bit QLoRA adapter.")
    trainer_cmd.add_argument("--agent", required=True, choices=sorted(AGENTS))
    trainer_cmd.add_argument("--data", default=REPO_ROOT / "data", type=Path)
    trainer_cmd.add_argument("--out", type=Path)
    trainer_cmd.add_argument("--epochs", type=int, default=3)
    trainer_cmd.add_argument("--max-seq-len", type=int, default=2048)

    args = parser.parse_args()

    if args.command == "export":
        export_training_data(args.agent, args.out)
        return

    out_dir = args.out or (REPO_ROOT / "adapters" / f"{args.agent}_lora")
    train_adapter(args.agent, args.data, out_dir, args.epochs, args.max_seq_len)


if __name__ == "__main__":
    main()
