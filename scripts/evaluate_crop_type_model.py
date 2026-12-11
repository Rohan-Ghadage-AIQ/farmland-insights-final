"""Score the shipped crop-type model against the labelled training fields.

Two jobs:

1. Prove the *host app's* copy of the feature code (``app/ml/croptype``) reproduces the
   metrics recorded in the artifact metadata. A silent difference in ``to_wide`` /
   ``gap_fill`` would otherwise degrade every live request without any error.
2. Show which crops are actually usable, per class, so the response's "suggestion"
   is interpreted honestly (accuracy alone hides whether Cotton is ever right).

The script is offline: it reads the GEE feature table saved by the training project
(``signature_table_polygon.csv``) and the labels (``labels.gpkg``). No Earth Engine.

Usage:

    .venv\\Scripts\\python.exe scripts/evaluate_crop_type_model.py \\
        --labels "..\\..\\crop type\\data\\interim\\labels.gpkg" \\
        --signatures "..\\..\\crop type\\data\\features\\signature_table_polygon.csv"

    # or point at the sample polygons instead of the GPKG labels
    ... --labels "..\\..\\crop type\\data\\interim\\samples_polygon.gpkg"
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import pandas as pd
from sklearn.metrics import (
    accuracy_score,
    cohen_kappa_score,
    confusion_matrix,
    f1_score,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.ml.croptype import dataset  # noqa: E402
from app.services.crop_type_service import (  # noqa: E402
    MODEL_CLASS_TO_CATEGORY,
    load_bundle,
    predict_crop_type,
)


def _load_labels(path: Path) -> pd.DataFrame:
    """field_id, truth, split from a GPKG (needs geopandas) or a CSV.

    Uses the training project's own ``label`` column when present: that is the target
    the model was fitted on (rare crops already mapped to ``"Other"``). Falling back to
    the raw ``crop`` column would score 30 classes the model can never emit as errors.
    """
    if path.suffix.lower() == ".csv":
        frame = pd.read_csv(path)
    else:
        import geopandas as gpd

        frame = gpd.read_file(path)

    if "field_id" not in frame.columns:
        raise SystemExit(f"{path} is missing the field_id column")
    if "label" not in frame.columns and "crop" not in frame.columns:
        raise SystemExit(f"{path} needs a 'label' or 'crop' column")

    target = "label" if "label" in frame.columns else "crop"
    out = pd.DataFrame(
        {
            "field_id": frame["field_id"].astype(str),
            "truth": frame[target].astype(str),
        }
    )
    if "split" in frame.columns:
        out["split"] = frame["split"].astype(str)
    if "train_ok" in frame.columns:
        out["train_ok"] = frame["train_ok"].astype(bool)
    print(f"target column: {target}")
    return out


def _classify(
    table: pd.DataFrame, window_start: date, window_end: date
) -> tuple[pd.Series, pd.Series]:
    """Run the real service path, one field at a time.

    Returns the predicted crop and the confidence per field. Going through
    ``predict_crop_type`` (not the model directly) is the point: it exercises the
    shipped validation, ordering and notes code on real data.
    """
    predictions: list[str] = []
    confidences: list[float] = []
    for position in range(len(table)):
        row = table.iloc[[position]]
        info = predict_crop_type(
            row,
            season_window_start=window_start,
            season_window_end=window_end,
            field_key=str(row["field_id"].iloc[0]),
        )
        predictions.append(info.predicted_crop)
        confidences.append(info.confidence)
    return (
        pd.Series(predictions, index=table.index),
        pd.Series(confidences, index=table.index),
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--labels", type=Path, required=True)
    parser.add_argument("--signatures", type=Path, required=True)
    parser.add_argument("--window-start", default="2022-09-01")
    parser.add_argument("--window-end", default="2023-04-30")
    parser.add_argument(
        "--split",
        default="test",
        help="Which stored split to score ('test', 'train', or 'all'). Default: test.",
    )
    parser.add_argument(
        "--min-confidence",
        type=float,
        default=0.5,
        help="Also report accuracy above this confidence. Default: 0.5.",
    )
    parser.add_argument("--json-out", type=Path, default=None)
    args = parser.parse_args()

    window_start = date.fromisoformat(args.window_start)
    window_end = date.fromisoformat(args.window_end)

    metadata = load_bundle().metadata
    classes: list[str] = metadata["classes"]

    print(f"artifact version {metadata['version']}, {len(classes)} classes")
    print(f"reading {args.signatures} ...")
    long = pd.read_csv(args.signatures, dtype={"field_id": str})
    print(f"  {len(long):,} rows, {long['field_id'].nunique():,} fields")

    wide, _ = dataset.to_wide(dataset.gap_fill(long, max_missing_frac=1.0))
    wide["field_id"] = wide["field_id"].astype(str)

    labels = _load_labels(args.labels)
    print(f"labels: {len(labels):,} fields")

    frame = wide.merge(labels, on="field_id", how="inner")
    print(f"matched: {len(frame):,} fields with both features and a label")

    if "train_ok" in frame.columns:
        before = len(frame)
        frame = frame[frame["train_ok"]]
        print(f"train_ok filter: {len(frame):,} of {before:,}")

    if args.split != "all" and "split" in frame.columns:
        frame = frame[frame["split"].str.lower() == args.split.lower()]
        print(f"split={args.split}: {len(frame):,} fields")

    if frame.empty:
        raise SystemExit("No fields left to score; check --labels/--signatures/--split.")

    print("predicting ...")
    frame["predicted"], frame["confidence"] = _classify(frame, window_start, window_end)

    # Score only what the model can express: "Other" is a real class here, so no
    # filtering is needed, but a label outside the class list cannot be predicted.
    known = set(classes)
    outside = sorted(set(frame["truth"]) - known)
    if outside:
        print(f"note: labels outside the model's classes (scored as errors): {outside}")

    y_true = frame["truth"].to_numpy()
    y_pred = frame["predicted"].to_numpy()

    accuracy = accuracy_score(y_true, y_pred)
    macro_f1 = f1_score(y_true, y_pred, average="macro", labels=classes, zero_division=0)
    kappa = cohen_kappa_score(y_true, y_pred)
    labels_present = [c for c in classes if c in set(y_true) or c in set(y_pred)]

    print()
    print(f"fields scored          {len(frame):,}")
    print(f"accuracy               {accuracy:.4f}")
    print(f"macro F1               {macro_f1:.4f}")
    print(f"Cohen's kappa          {kappa:.4f}")
    print(f"recorded in metadata   accuracy {metadata['metrics']['accuracy']:.4f}, "
          f"macro_f1 {metadata['metrics']['macro_f1']:.4f}, "
          f"kappa {metadata['metrics']['kappa']:.4f}")

    print()
    print("per class (precision / recall / f1 / support)")
    report = f1_score(
        y_true, y_pred, average=None, labels=labels_present, zero_division=0
    )
    support = pd.Series(y_true).value_counts()
    matrix = confusion_matrix(y_true, y_pred, labels=labels_present)
    row_totals = matrix.sum(axis=1)
    column_totals = matrix.sum(axis=0)

    for index, (name, f1) in enumerate(zip(labels_present, report, strict=True)):
        true_positive = matrix[index, index]
        recall = true_positive / row_totals[index] if row_totals[index] else 0.0
        precision = true_positive / column_totals[index] if column_totals[index] else 0.0
        category = MODEL_CLASS_TO_CATEGORY.get(name)
        category_hint = category.value if category else "-"
        print(
            f"  {name:<10} {precision:6.3f} {recall:6.3f} {f1:6.3f}"
            f" {int(support.get(name, 0)):6d}   {category_hint}"
        )

    print()
    header = "true \\ predicted".ljust(12) + "".join(f"{name[:9]:>10}" for name in labels_present)
    print(header)
    for name, row in zip(labels_present, matrix, strict=True):
        print(name[:11].ljust(12) + "".join(f"{value:>10d}" for value in row))

    confident = frame[frame["confidence"] >= args.min_confidence]
    print()
    if len(confident):
        confident_accuracy = float(
            accuracy_score(confident["truth"], confident["predicted"])
        )
        print(
            f"confidence >= {args.min_confidence:.2f}: {len(confident):,} fields"
            f" ({len(confident) / len(frame):.1%} coverage), accuracy {confident_accuracy:.4f}"
        )
    else:
        confident_accuracy = None
        print(f"confidence >= {args.min_confidence:.2f}: no fields")

    summary = {
        "artifact_version": metadata["version"],
        "window": {"start": window_start.isoformat(), "end": window_end.isoformat()},
        "split": args.split,
        "n_fields": int(len(frame)),
        "accuracy": round(float(accuracy), 4),
        "macro_f1": round(float(macro_f1), 4),
        "kappa": round(float(kappa), 4),
        "confidence_threshold": args.min_confidence,
        "confident_coverage": round(len(confident) / len(frame), 4),
        "confident_accuracy": (
            round(confident_accuracy, 4) if confident_accuracy is not None else None
        ),
        "recorded": metadata["metrics"],
        "per_class": {
            name: {
                "precision": round(
                    float(matrix[i, i] / column_totals[i]) if column_totals[i] else 0.0, 4
                ),
                "recall": round(
                    float(matrix[i, i] / row_totals[i]) if row_totals[i] else 0.0, 4
                ),
                "f1": round(float(f1), 4),
                "support": int(support.get(name, 0)),
                "category": (
                    MODEL_CLASS_TO_CATEGORY[name].value if name in MODEL_CLASS_TO_CATEGORY else None
                ),
            }
            for i, (name, f1) in enumerate(zip(labels_present, report, strict=True))
        },
    }
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(summary, indent=2), encoding="utf-8")
        print(f"\nwrote {args.json_out}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

