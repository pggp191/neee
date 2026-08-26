"""
scripts/train_agent_adapter.py

Offline QLoRA training for Gwen's distilled sub-agents.

This is build-time tooling only. It never runs inside Fastify, never serves a
request, and never mutates invoices, outbox_events, or Tally. Its only database
access is a read of `model_training_dataset`, which contains exclusively
human-corrected pairs captured in the PWA before approval.

Usage:
    python scripts/train_agent_adapter.py export --agent ferb
    python scripts/train_agent_adapter.py train  --agent ferb

Then convert to GGUF and register with Ollama (see File 08.md).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path

import psycopg2

# No default. A fallback URL commits a real-looking credential to git, and an unset or
# typo'd DATABASE_URL would silently export training rows from whatever database happens
# to be listening on 5432 - which is how an adapter gets trained on the wrong corpus.
#
# Checked at point of use, not at import: `train` reads JSONL off disk and needs no
# database, so failing here would break a subcommand that has nothing to do with it.
DATABASE_URL = os.getenv("DATABASE_URL")


def require_database_url() -> str:
    if not DATABASE_URL:
        raise SystemExit("DATABASE_URL is not set. Copy .env.example to .env first.")
    return DATABASE_URL
MIN_TRAINING_SAMPLES = int(os.getenv("MIN_TRAINING_SAMPLES", "200"))
VALIDATION_FRACTION = 0.10
SPLIT_SEED = "gwen-v1"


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
        instruction="Extract accounting and vendor data into the @gwen/shared JSON schema with per-field confidence.",
    ),
}


def _split_bucket(invoice_id: str) -> str:
    """Deterministic per-invoice split so one document never spans train and val."""
    digest = hashlib.sha256(f"{SPLIT_SEED}:{invoice_id}".encode()).hexdigest()
    return "val" if (int(digest[:8], 16) % 100) < int(VALIDATION_FRACTION * 100) else "train"


def export_training_data(agent: str, out_dir: Path) -> tuple[int, int]:
    """Pull human-corrected pairs from Postgres into train/val JSONL files."""
    profile = AGENTS[agent]

    with psycopg2.connect(require_database_url()) as conn, conn.cursor() as cur:
        # is_verified_for_training is the gate, not merely "a human touched it".
        # A clerk who mistypes a total produces a corrected-looking row that
        # teaches the model that mistake, and the golden-set eval only catches it
        # after a full training run. Verification requires a second admin who is
        # not the editor (File 13 section 4).
        cur.execute(
            """
            SELECT invoice_id, image_path, model_raw_output, human_corrected_output
            FROM model_training_dataset
            WHERE is_verified_for_training = TRUE
            ORDER BY created_at ASC;
            """
        )
        rows = cur.fetchall()

        # Reported separately so a stalled review queue is distinguishable from
        # a genuine shortage of corrections.
        cur.execute(
            "SELECT count(*) FROM model_training_dataset "
            "WHERE is_verified_for_training = FALSE;"
        )
        unverified = cur.fetchone()[0]

    if len(rows) < MIN_TRAINING_SAMPLES:
        sys.exit(
            f"Refusing to export: {len(rows)} VERIFIED samples, "
            f"minimum is {MIN_TRAINING_SAMPLES}. "
            f"{unverified} row(s) await admin verification in the PWA review queue."
        )

    buckets: dict[str, list[dict]] = {"train": [], "val": []}
    missing_images = 0

    for invoice_id, image_path, raw_output, corrected_output in rows:
        if profile.vision:
            # A vision adapter needs the original pixels, not just the JSON pair.
            if not image_path or not Path(image_path).exists():
                missing_images += 1
                continue

        entry = {
            "instruction": profile.instruction,
            "input": json.dumps(raw_output, ensure_ascii=False),
            "output": json.dumps(corrected_output, ensure_ascii=False),
        }
        if profile.vision:
            entry["image_path"] = image_path

        buckets[_split_bucket(str(invoice_id))].append(entry)

    out_dir.mkdir(parents=True, exist_ok=True)
    for split, entries in buckets.items():
        target = out_dir / f"{agent}_{split}.jsonl"
        with target.open("w", encoding="utf-8") as handle:
            for entry in entries:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")

    if missing_images:
        print(f"WARNING: skipped {missing_images} rows whose source image is gone from disk.")

    print(f"Exported {len(buckets['train'])} train / {len(buckets['val'])} val samples for '{agent}'.")
    return len(buckets["train"]), len(buckets["val"])


def train_adapter(agent: str, data_dir: Path, out_dir: Path, epochs: int, max_seq_len: int) -> None:
    """Fine-tune a 4-bit QLoRA adapter on the exported pairs."""
    import torch
    from datasets import load_dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import (
        AutoModelForCausalLM,
        AutoTokenizer,
        BitsAndBytesConfig,
        DataCollatorForLanguageModeling,
        Trainer,
        TrainingArguments,
    )

    profile = AGENTS[agent]
    if profile.vision:
        sys.exit(
            "Vision adapters need the multimodal processor path (Qwen2.5-VL). "
            "Distil the text agents first, then run the VL pipeline separately."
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

    # 4-bit quantisation keeps a 3B fine-tune inside a 12GB card.
    quant_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16,
        bnb_4bit_use_double_quant=True,
    )

    model = AutoModelForCausalLM.from_pretrained(
        profile.base_model,
        quantization_config=quant_config,
        device_map="auto",
        trust_remote_code=True,
    )
    model = prepare_model_for_kbit_training(model)
    model = get_peft_model(
        model,
        LoraConfig(
            r=16,
            lora_alpha=32,
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        ),
    )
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

    print(f"\nAdapter saved to {out_dir}")
    print("Next: convert to GGUF, build the Modelfile, then run scripts/eval_adapter.py.")
    print("An adapter that has not passed the eval gate must not be promoted.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Gwen offline agent distillation.")
    sub = parser.add_subparsers(dest="command", required=True)

    exporter = sub.add_parser("export", help="Export human-corrected pairs to JSONL.")
    exporter.add_argument("--agent", required=True, choices=sorted(AGENTS))
    exporter.add_argument("--out", default="./data", type=Path)

    trainer_cmd = sub.add_parser("train", help="Train a QLoRA adapter.")
    trainer_cmd.add_argument("--agent", required=True, choices=sorted(AGENTS))
    trainer_cmd.add_argument("--data", default="./data", type=Path)
    trainer_cmd.add_argument("--out", type=Path)
    trainer_cmd.add_argument("--epochs", type=int, default=3)
    trainer_cmd.add_argument("--max-seq-len", type=int, default=2048)

    args = parser.parse_args()

    if args.command == "export":
        export_training_data(args.agent, args.out)
    else:
        out_dir = args.out or Path(f"./adapters/{args.agent}_v1_lora")
        train_adapter(args.agent, args.data, out_dir, args.epochs, args.max_seq_len)


if __name__ == "__main__":
    main()
