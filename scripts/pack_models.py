#!/usr/bin/env python3
"""Pack BSB WebGPU models into a self-describing ZIP_STORED archive with pack.json.

Zero third-party dependencies (Python stdlib only).

Usage:
    python scripts/pack_models.py --variant full
    python scripts/pack_models.py --variant lite
    python scripts/pack_models.py --variant asr
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import zipfile

ROOT_DIR = Path(r"d:\Proj\agy\bsb")
MODELS_DIR = ROOT_DIR / "models"
DEFAULT_OUT_DIR = ROOT_DIR / "dist_packs"

SPONSOR_FILES = [
    ("sponsor_model", "sponsor/model.fp16.onnx", MODELS_DIR / "mmbert-small-v5-pruned" / "onnx" / "model.fp16.onnx"),
    ("sponsor_tokenizer", "sponsor/tokenizer.json", MODELS_DIR / "mmbert-small-v5-pruned" / "tokenizer.json"),
]

ASR_FILES = [
    ("asr_model", "asr/model.fp16.onnx", MODELS_DIR / "sensevoice-small" / "model.fp16.onnx"),
    ("asr_tokens", "asr/tokens.txt", MODELS_DIR / "sensevoice-small" / "tokens.txt"),
    ("asr_cmvn", "asr/cmvn.json", MODELS_DIR / "sensevoice-small" / "cmvn.json"),
]

VARIANTS = {
    "lite": ("BSB 轻量包 (mmBERT v5 FP16)", SPONSOR_FILES),
    "asr": ("BSB ASR 扩展包 (SenseVoiceSmall FP16)", ASR_FILES),
    "full": ("BSB 完全体 (mmBERT v5 + SenseVoiceSmall FP16)", SPONSOR_FILES + ASR_FILES),
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(4 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def build_pack(variant: str, out_dir: Path, version: str, skip_sha256: bool) -> Path:
    name, entries = VARIANTS[variant]
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"bsb-{variant}-{version}.zip"

    manifest_files = []
    for role, arc_path, src_path in entries:
        if not src_path.exists():
            raise FileNotFoundError(f"Missing model file: {src_path}")
        size = src_path.stat().st_size
        digest = "" if skip_sha256 else sha256_file(src_path)
        item = {
            "role": role,
            "path": arc_path,
            "size": size,
        }
        if digest:
            item["sha256"] = digest
        manifest_files.append(item)
        print(f"  + {role:<18} {arc_path:<28} {size / 1024 / 1024:6.2f} MiB")

    manifest = {
        "format": "bsb-model-pack",
        "schemaVersion": 1,
        "variant": variant,
        "name": name,
        "version": version,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "files": manifest_files,
    }

    with zipfile.ZipFile(out_path, mode="w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("pack.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
        for _, arc_path, src_path in entries:
            zf.write(src_path, arcname=arc_path)

    total_mib = out_path.stat().st_size / 1024 / 1024
    print(f"[OK] Created {out_path} ({total_mib:.2f} MiB)")
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Pack BSB WebGPU model archives (.zip)")
    parser.add_argument("--variant", choices=list(VARIANTS.keys()), default="full")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--version", default=datetime.now().strftime("%Y.%m.%d"))
    parser.add_argument("--skip-sha256", action="store_true", help="Skip sha256 hashing for faster local packing")
    args = parser.parse_args()
    build_pack(args.variant, args.out_dir, args.version, args.skip_sha256)


if __name__ == "__main__":
    main()
