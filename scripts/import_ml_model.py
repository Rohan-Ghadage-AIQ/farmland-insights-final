"""Import the trained crop-type model from the source project into Farmland Insights.

Source (default):  Desktop\\crop type   (override with --source)
Destination:       app/ml_data/  (vendored `croptype` inference code + artifacts + demo set)

Safe to re-run: overwrites the imported copies. Also builds a small real
demo set (seeded random held-out test fields: long signature CSV + pixel npz
+ labels) so the ML report can run a live end-to-end prediction offline.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = (
    Path.home()
    / "OneDrive - AIQ Space Ventures Private Limited"
    / "Desktop" / "crop type"
)


def copy(src: Path, dst: Path) -> None:
    if not src.exists():
        raise SystemExit(f"missing source file: {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    print(f"  {src.name} -> {dst.relative_to(ROOT)} ({dst.stat().st_size/1e6:.2f} MB)")


def build_demo(source: Path, dest_dir: Path, n_fields: int = 60) -> None:
    import numpy as np
    import pandas as pd

    test_pred = pd.read_csv(source / "outputs" / "final" / "test_predictions.csv")
    # Seeded random sample at natural class proportions (seed = source random_state),
    # so demo accuracy is representative of the headline test accuracy.
    idx = np.random.default_rng(42).choice(len(test_pred), n_fields, replace=False)
    demo_ids = sorted(test_pred["field_id"].astype(str).iloc[idx].tolist())
    labels = test_pred.set_index("field_id").loc[demo_ids, ["label"]].reset_index()

    long = pd.read_csv(source / "data" / "features" / "signature_table_polygon.csv")
    long = long[long["field_id"].astype(str).isin(demo_ids)].copy()
    long["field_id"] = long["field_id"].astype(str)
    long.to_csv(dest_dir / "demo_fields.csv", index=False)

    pix = np.load(source / "data" / "features" / "pixels_polygon.npz", allow_pickle=False)
    mask = np.isin(pix["field_id"].astype(str), demo_ids)
    np.savez_compressed(
        dest_dir / "demo_pixels.npz",
        X=pix["X"][mask], field_id=pix["field_id"][mask],
        bands=pix["bands"], dates=pix["dates"],
    )
    labels.to_csv(dest_dir / "demo_labels.csv", index=False)
    print(f"  demo: {len(demo_ids)} fields, {len(long)} long rows, "
          f"{int(mask.sum())} pixels -> app/ml_data/demo_*")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    args = ap.parse_args()
    src, ml = args.source, ROOT / "app" / "ml_data"
    print(f"importing ML model from {src}")

    # Vendored inference code. The final bundle's pickle references
    # croptype.pixel_model.TempCNNClassifier, so the package name/path is kept.
    pkg = ml / "croptype"
    for py in sorted((src / "src" / "croptype").glob("*.py")):
        copy(py, pkg / py.name)

    copy(src / "outputs" / "final" / "model.joblib", ml / "model.joblib")
    copy(src / "outputs" / "polygon" / "model.joblib", ml / "model_field_only.joblib")
    copy(src / "outputs" / "final" / "metrics.json", ml / "metrics.json")
    copy(src / "outputs" / "summary.txt", ml / "summary.txt")
    copy(src / "outputs" / "final" / "test_predictions.csv", ml / "test_predictions.csv")
    copy(src / "outputs" / "polygon" / "signatures.csv", ml / "signatures.csv")
    copy(src / "outputs" / "polygon" / "importance_by_feature.csv", ml / "importance.csv")
    copy(src / "config.yaml", ml / "source_config.yaml")

    build_demo(src, ml)
    print("done.")


if __name__ == "__main__":
    main()
