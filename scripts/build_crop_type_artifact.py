"""Build the slim crop-type artifact served by the Farmland Insights API.

The training bundle (``outputs/final/model.joblib`` in the crop-type project) contains
the field XGBoost, the TempCNN and the pixel XGBoost. The API only needs the field
model, so this script extracts it (plus the class list and feature columns) and writes:

    app/ml/artifacts/crop_type/<version>/field_model.joblib
    app/ml/artifacts/crop_type/<version>/metadata.json

Run it with an environment that can unpickle the training bundle (needs torch, xgboost,
scikit-learn, pandas - i.e. the crop-type training environment):

    python scripts/build_crop_type_artifact.py \
        --bundle "C:/.../crop type/outputs/final/model.joblib" \
        --metrics "C:/.../crop type/outputs/final/metrics.json" \
        --croptype-src "C:/.../crop type/src" \
        --out app/ml/artifacts/crop_type/v1 \
        --version 1
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import joblib


def _hash_columns(columns: list[str]) -> str:
    return hashlib.sha256("\n".join(columns).encode("utf-8")).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, help="crop-type outputs/final/model.joblib")
    parser.add_argument("--metrics", required=True, help="crop-type outputs/final/metrics.json")
    parser.add_argument(
        "--croptype-src",
        default=None,
        help="crop-type src/ directory (needed to unpickle TempCNN before it is dropped)",
    )
    parser.add_argument("--out", required=True, help="artifact directory, e.g. app/ml/artifacts/crop_type/v1")
    parser.add_argument("--version", default="1")
    parser.add_argument("--season-start", default="2022-09-01")
    parser.add_argument("--season-end", default="2023-04-30")
    parser.add_argument("--step-days", type=int, default=10)
    parser.add_argument("--trained-on", default="Rabi 2022-23, Maharashtra, India")
    args = parser.parse_args()

    if args.croptype_src:
        sys.path.insert(0, str(Path(args.croptype_src).resolve()))

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    bundle = joblib.load(args.bundle)
    required = {"field_model", "field_cols", "classes"}
    missing = required - set(bundle)
    if missing:
        raise SystemExit(f"bundle is missing keys: {sorted(missing)}")

    field_cols = [str(c) for c in bundle["field_cols"]]
    classes = [str(c) for c in bundle["classes"]]
    if not field_cols or not classes:
        raise SystemExit("bundle has empty field_cols or classes")

    metrics = json.loads(Path(args.metrics).read_text(encoding="utf-8"))
    field_metrics = metrics.get("field", metrics)

    metadata = {
        "version": str(args.version),
        "model_kind": "xgboost-field",
        "trained_on": args.trained_on,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "season_window": {
            "start": args.season_start,
            "end": args.season_end,
            "step_days": int(args.step_days),
            "n_periods": None,  # filled below
        },
        "classes": classes,
        "field_cols": field_cols,
        "feature_cols_hash": _hash_columns(field_cols),
        "metrics": {
            key: field_metrics.get(key)
            for key in ("n_fields", "accuracy", "macro_f1", "kappa")
            if key in field_metrics
        },
        "source_bundle": str(Path(args.bundle).resolve()),
    }

    from datetime import date  # local import keeps the top clean

    start = date.fromisoformat(args.season_start)
    end = date.fromisoformat(args.season_end)
    metadata["season_window"]["n_periods"] = (end - start).days // int(args.step_days)

    joblib.dump(bundle["field_model"], out_dir / "field_model.joblib", compress=3)
    (out_dir / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")

    size_mb = (out_dir / "field_model.joblib").stat().st_size / 1e6
    print(f"wrote {out_dir / 'field_model.joblib'} ({size_mb:.2f} MB)")
    print(f"wrote {out_dir / 'metadata.json'} ({len(field_cols)} features, {len(classes)} classes)")


if __name__ == "__main__":
    main()
