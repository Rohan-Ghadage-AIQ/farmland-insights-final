"""Our trained crop-type model (Sentinel-1 + Sentinel-2 temporal ensemble).

Imported from the standalone ``crop type`` project (see scripts/import_ml_model.py):
a 3-member ensemble averaged per field --
  * field XGBoost on each field's median 24-date time series + phenology,
  * TempCNN (1-D CNN over time) on every pixel's series, pixels vote per field,
  * pixel XGBoost on every pixel's series, pixels vote per field.

Trained on Rabi 2022-23 labelled fields (season window fixed:
2022-09-01 .. 2023-04-30, 10-day steps = 24 periods, 10 crop classes).
Test accuracy 0.630 overall; 0.833 at confidence >= 0.8 (see /ml/report).

Artifacts live in ``app/ml_data/`` (inside the app package, so the Docker
image copy of ``app/`` includes them). The bundle pickle references
``croptype.pixel_model.TempCNNClassifier``, so ``app/ml_data`` (vendored copy
of the source ``src`` tree) is put on sys.path before joblib.load. Loading is
lazy + cached and never happens at import time: if ML deps (torch/xgboost/...)
are missing the rest of the API still boots, /ml/* returns 503, and -- in
``auto`` mode -- we fall back to the field-only XGBoost bundle (no torch
needed, 0.621 accuracy).

Env: ML_MODEL_PATH (explicit bundle), ML_MODEL_MODE=auto|ensemble|field,
     GEE_PROJECT / EE_PROJECT_ID (Earth Engine project for the GeoJSON route).
"""
from __future__ import annotations

import copy
import hashlib
import io
import json
import os
import sys
import threading
from pathlib import Path
from typing import Any

ML_DIR = Path(__file__).resolve().parents[1] / "ml_data"
ENSEMBLE_PATH = ML_DIR / "model.joblib"
FIELD_PATH = ML_DIR / "model_field_only.joblib"

FEATURES = [
    "NDVI", "EVI", "NDMI", "NDRE", "SAVI", "GNDVI",          # indices
    "VV", "VH", "VH_VV", "RVI",                              # Sentinel-1
    "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B8A", "B9", "B11", "B12",
]
PIXEL_BANDS = ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B8A", "B9", "B11", "B12", "VV", "VH"]
SEASON_START = "2022-09-01"
SEASON_END = "2023-04-30"
N_PERIODS = 24
STEP_DAYS = 10
CLASSES_FALLBACK = ["Brinjal", "Cotton", "Gram", "Maize", "Onion",
                    "Other", "Sorghum", "Soybean", "Sugarcane", "Wheat"]
MAX_FIELDS = 5000

# Multi-farm clustering (/ml/cluster-geojson): deterministic palette, cycled.
CLUSTER_PALETTE = ["#7aa7d9", "#7ac74f", "#f2d13c", "#e58bb0", "#9b7bd4",
                   "#e08a3c", "#57b8a2", "#d9534f", "#5b8dd9", "#8a968d",
                   "#4c9f70", "#b5651d", "#00bcd4", "#c2185b"]
# Deterministic colour by the farm's OWN predicted crop (stable across
# runs/AOIs), for the 10 trained classes. Unknown crops fall back to
# CROP_COLOR_FALLBACK. This is separate from the cluster palette above:
# features/predictions keep their cluster ``color`` for compatibility and
# additionally carry this per-crop ``cropColor``.
CROP_COLORS: dict[str, str] = {
    "Brinjal": "#9a7bd4",
    "Cotton": "#b8a888",
    "Gram": "#7ac74f",
    "Maize": "#d9534f",
    "Onion": "#e08a3c",
    "Other": "#8a968d",
    "Sorghum": "#7aa7d9",
    "Soybean": "#57b8a2",
    "Sugarcane": "#e58bb0",
    "Wheat": "#f2d13c",
}
CROP_COLOR_FALLBACK = "#8a968d"

# "Other" is a TRAINING-TIME catch-all class, not a crop: in the source
# labelling pipeline (ml_data/croptype/labels.py + source_config.yaml,
# min_class_count=30, other_policy="group") every crop type with fewer
# than 30 labelled TRAINING fields was merged into the single "Other"
# class, so the nine named classes above are the only crop types with
# enough training data to learn individually. Non-crop/ambiguous labels
# (Home, Fallow Land, Other Crop, Vegetables) were excluded from training
# entirely. A farm predicted "Other" therefore means "a rare crop type
# (or an unfamiliar signature) the model cannot distinguish further" --
# never a specific identifiable crop. Because it is a residual bucket,
# "Other" is always listed LAST in crops/clusters/legends regardless of
# how many farms it contains (see _other_last_key).
OTHER_CROP = "Other"


def _other_last_key(crop: Any, farms: Any):
    """Sort key putting "Other" last, then farms descending, then name."""
    return (str(crop) == OTHER_CROP, -int(farms), str(crop))


def _crop_color(crop: Any) -> str:
    """Stable colour for a predicted crop name (fallback for unknown/None-ish names)."""
    return CROP_COLORS.get(str(crop), CROP_COLOR_FALLBACK)


CLUSTER_INDICES = ["NDVI", "EVI", "NDMI", "NDRE", "SAVI", "GNDVI", "VV", "VH", "VH_VV", "RVI"]
# Same 10 channels summarised per cluster in clusters[].indices (see
# _per_cluster_indices): per farm mean/peak over t00..t23, median over farms.
FEATURES_ALL = list(CLUSTER_INDICES)
CLUSTER_SEASON_START = "2025-09-01"
CLUSTER_SEASON_END = "2026-04-30"

_lock = threading.Lock()
_cache_lock = threading.Lock()
_cluster_cache: dict[str, dict[str, Any]] = {}
_MAX_CLUSTER_CACHE = 16
_bundle: dict[str, Any] | None = None
_bundle_kind: str | None = None
_bundle_error: str | None = None


class MlCropError(Exception):
    """Expected ML failures, mapped to HTTP status by the endpoint layer."""

    def __init__(self, status_code: int, code: str, message: str, detail: str | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.detail = detail


# --------------------------------------------------------------------- loading
def _ensure_vendor_path() -> None:
    p = str(ML_DIR)
    if p not in sys.path:
        sys.path.insert(0, p)


def _normalize(bundle: dict) -> dict:
    """Field-only bundles use different keys; unify them."""
    if "field_model" in bundle:
        return bundle
    return {
        "field_model": bundle["model"],
        "field_cols": list(bundle["feature_cols"]),
        "cnn": None, "pxgb": None,
        "classes": bundle["classes"],
        "pixel_bands": PIXEL_BANDS,
        "metrics": bundle.get("metrics"),
    }


def load_bundle() -> dict:
    """Load (once) and return the normalized model bundle."""
    global _bundle, _bundle_kind, _bundle_error
    if _bundle is not None:
        return _bundle
    with _lock:
        if _bundle is not None:
            return _bundle
        import joblib

        _ensure_vendor_path()
        mode = os.environ.get("ML_MODEL_MODE", "auto").lower()
        explicit = os.environ.get("ML_MODEL_PATH")
        candidates: list[tuple[str, Path]] = []
        if explicit:
            candidates = [("custom", Path(explicit))]
        elif mode == "field":
            candidates = [("field", FIELD_PATH)]
        elif mode == "ensemble":
            candidates = [("ensemble", ENSEMBLE_PATH)]
        else:  # auto: ensemble first, field-only fallback (e.g. no torch)
            candidates = [("ensemble", ENSEMBLE_PATH), ("field", FIELD_PATH)]

        errors = []
        for kind, path in candidates:
            if not path.exists():
                errors.append(f"{kind}: not found at {path}")
                continue
            try:
                bundle = _normalize(joblib.load(path))
                _bundle, _bundle_kind, _bundle_error = bundle, kind, "; ".join(errors) or None
                return bundle
            except Exception as exc:  # torch missing, pickle mismatch, ...
                errors.append(f"{kind}: {type(exc).__name__}: {exc}")
        _bundle_error = " | ".join(errors)
        raise MlCropError(
            503, "ML_MODEL_UNAVAILABLE",
            "The crop ML model could not be loaded on this server.",
            _bundle_error + " | Install deps (uv sync) or run scripts/import_ml_model.py "
            "to (re)import the model artifacts.",
        )


def warm_up() -> None:
    """Best-effort startup preload; failures surface via /ml endpoints, not boot."""
    try:
        load_bundle()
    except Exception:
        pass


def status() -> dict[str, Any]:
    return {
        "available": ENSEMBLE_PATH.exists() or FIELD_PATH.exists() or bool(os.environ.get("ML_MODEL_PATH")),
        "loaded": _bundle is not None,
        "mode": os.environ.get("ML_MODEL_MODE", "auto").lower(),
        "loadedKind": _bundle_kind,
        "loadError": _bundle_error,
        "ensembleFileMb": round(ENSEMBLE_PATH.stat().st_size / 1e6, 1) if ENSEMBLE_PATH.exists() else None,
        "fieldOnlyFileMb": round(FIELD_PATH.stat().st_size / 1e6, 1) if FIELD_PATH.exists() else None,
    }


def classes() -> list[str]:
    if _bundle is not None:
        return [str(c) for c in _bundle["classes"]]
    pred = ML_DIR / "test_predictions.csv"
    if pred.exists():
        header = pred.open(encoding="utf-8").readline().strip().split(",")
        cols = [c for c in header if c not in ("field_id", "label", "predicted", "confidence")]
        if len(cols) == len(CLASSES_FALLBACK):
            return cols
    return list(CLASSES_FALLBACK)


def meta() -> dict[str, Any]:
    metrics = {}
    mp = ML_DIR / "metrics.json"
    if mp.exists():
        metrics = json.loads(mp.read_text(encoding="utf-8"))
    return {
        "name": "Crop-type ensemble (Sentinel-1 + Sentinel-2 temporal signatures)",
        "season": "Rabi 2022-23",
        "seasonWindow": {"start": SEASON_START, "end": SEASON_END, "stepDays": STEP_DAYS, "periods": N_PERIODS},
        "classes": classes(),
        "features": FEATURES,
        "pixelBands": PIXEL_BANDS,
        "nFieldFeatures": 540,
        "members": [
            {"key": "field", "label": "Field XGBoost (median time series + phenology)"},
            {"key": "cnn", "label": "TempCNN (1-D CNN over each pixel's 24-date curve)"},
            {"key": "pxgb", "label": "Pixel XGBoost (pixel curves vote per field)"},
        ],
        "training": {
            "fields": 5188, "classes": 10,
            "note": "Labels are survey labels (unverified QC); ~17% contradict the satellite "
                    "signature, which caps achievable accuracy near 85-90%. See report.",
        },
        "metrics": metrics,
        "status": status(),
        "inputs": {
            "longCsv": "field_id,t (0-23) or date, + the 22 FEATURES per period (field medians)",
            "pixelsNpz": "optional X[pixel,24,14] float32 + field_id[] + bands[] (enables cnn+pxgb members)",
            "json": "POST /ml/predict {fields:[{field_id, series:{FEATURE:[24 values]}}]}",
            "geojson": "POST /ml/predict-geojson (needs Google Earth Engine credentials)",
        },
        "limitations": [
            "Trained only for the Rabi season window 2022-09-01..2023-04-30; other seasons/years need retraining or a shifted window.",
            "Geography/seasons outside the training survey area may degrade; trust the confidence column (>=0.8 ~ 83% correct).",
        ],
    }


# --------------------------------------------------------------------- report
def report_data(limit_predictions: int = 25) -> dict[str, Any]:
    """Aggregates over the held-out test set (test_predictions.csv in ml_data)."""
    import numpy as np
    import pandas as pd

    out: dict[str, Any] = {"meta": meta()}
    pred_path = ML_DIR / "test_predictions.csv"
    if pred_path.exists():
        df = pd.read_csv(pred_path)
        cls = [c for c in df.columns if c not in ("field_id", "label", "predicted", "confidence")]
        y, p, conf = df["label"].astype(str), df["predicted"].astype(str), df["confidence"].astype(float)
        per_class = []
        for c in cls:
            tp = int(((y == c) & (p == c)).sum()); fp = int(((y != c) & (p == c)).sum()); fn = int(((y == c) & (p != c)).sum())
            prec = tp / (tp + fp) if tp + fp else 0.0
            rec = tp / (tp + fn) if tp + fn else 0.0
            f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
            per_class.append({"crop": c, "precision": round(prec, 3), "recall": round(rec, 3),
                              "f1": round(f1, 3), "support": int((y == c).sum())})
        matrix = np.zeros((len(cls), len(cls)), dtype=int)
        idx = {c: i for i, c in enumerate(cls)}
        for t, q in zip(y, p):
            if t in idx and q in idx:
                matrix[idx[t], idx[q]] += 1
        row_totals = matrix.sum(axis=1, keepdims=True)
        by_conf = {}
        for q in (0.5, 0.6, 0.7, 0.8, 0.85):
            m = conf >= q
            by_conf[str(q)] = {
                "shareOfFields": round(float(m.mean()), 3),
                "accuracy": round(float((y[m] == p[m]).mean()), 4) if m.any() else None,
            }
        out["testSet"] = {
            "nFields": int(len(df)),
            "accuracy": round(float((y == p).mean()), 4),
            "classes": cls,
            "perClass": per_class,
            "confusionMatrix": matrix.tolist(),
            "confusionRowLabels": cls, "confusionColLabels": cls,
            "confusionRowPct": [[round(100 * float(v), 1) for v in row] for row in (matrix / np.maximum(row_totals, 1))],
            "byConfidence": by_conf,
            "samplePredictions": df.head(limit_predictions).to_dict("records") if limit_predictions else [],
            "predictedCounts": {str(k): int(v) for k, v in p.value_counts().sort_index().items()},
            "trueCounts": {str(k): int(v) for k, v in y.value_counts().sort_index().items()},
        }

    sig_path = ML_DIR / "signatures.csv"
    if sig_path.exists():
        sig = pd.read_csv(sig_path)
        series = {}
        dates = []
        for label, grp in sig.groupby("label"):
            g = grp.sort_values("t")
            series[str(label)] = [round(float(v), 3) for v in g["NDVI"]]
            if not dates:
                dates = [str(d) for d in g["date"]]
        out["signatures"] = {"dates": dates, "ndviByCrop": series}

    imp_path = ML_DIR / "importance.csv"
    if imp_path.exists():
        imp = pd.read_csv(imp_path)
        col = [c for c in imp.columns if c and not str(c).startswith("Unnamed")][-1]
        out["importance"] = [
            {"feature": str(row.iloc[0]), "importance": round(float(row[col]), 4)}
            for _i, row in imp.iterrows() if str(row.iloc[0]).strip()
        ]
    return out


# ------------------------------------------------------------------ prediction
def _to_long(df):
    """Normalize an uploaded frame to the long signature-table contract."""
    import pandas as pd

    df = df.copy()
    # Wide upload: field_id + FEATURE_tNN columns, no t column.
    if "t" not in df.columns and "date" not in df.columns and "field_id" in df.columns:
        wide_cols = [c for c in df.columns if "_t" in str(c)]
        if wide_cols:
            return _wide_to_long(df)
    if "field_id" not in df.columns:
        raise MlCropError(422, "ML_BAD_INPUT", "Input needs a field_id column.",
                          "Long CSV: field_id,t,date?,+ features. Wide CSV: field_id + FEATURE_t00..t23 columns.")
    if "t" not in df.columns:
        if "date" not in df.columns:
            raise MlCropError(422, "ML_BAD_INPUT", "Input needs a t column (0-23) or a date column.",
                              f"Season window {SEASON_START}..{SEASON_END} in {STEP_DAYS}-day steps.")
        dates = pd.to_datetime(df["date"], errors="coerce")
        if dates.isna().any():
            raise MlCropError(422, "ML_BAD_INPUT", "Unparseable date values in input.")
        start = pd.Timestamp(SEASON_START)
        df["t"] = ((dates - start).dt.days // STEP_DAYS).astype(int)
        bad = df[(df["t"] < 0) | (df["t"] >= N_PERIODS)]
        if len(bad):
            raise MlCropError(422, "ML_BAD_INPUT",
                              f"{len(bad)} rows fall outside the trained season window.",
                              f"Dates must be within {SEASON_START}..{SEASON_END} (t derived in {STEP_DAYS}-day steps).")
    if "sample_mode" not in df.columns:
        df["sample_mode"] = "polygon"
    for feat in FEATURES:  # missing bands become NaN columns (XGBoost handles them)
        if feat not in df.columns:
            df[feat] = float("nan")
    return df


def _wide_to_long(df):
    import pandas as pd

    id_cols = [c for c in df.columns if c not in ("sample_mode",) and "_t" not in str(c)]
    if "sample_mode" not in df.columns:
        df = df.copy(); df["sample_mode"] = "polygon"; id_cols.append("sample_mode")
    melted = df.melt(id_vars=id_cols, var_name="_col", value_name="value")
    parts = melted["_col"].str.rsplit("_t", n=1, expand=True)
    melted["feat"], melted["t"] = parts[0], parts[1].astype(int)
    if melted["t"].max() >= N_PERIODS or melted["feat"].isin(FEATURES).sum() == 0:
        raise MlCropError(422, "ML_BAD_INPUT", "Wide columns must look like NDVI_t00..NDVI_t23.",
                          f"Got e.g. {sorted(melted['_col'].unique())[:4]}")
    long_df = melted.pivot_table(index=id_cols + ["t"], columns="feat", values="value").reset_index()
    for feat in FEATURES:
        if feat not in long_df.columns:
            long_df[feat] = float("nan")
    return long_df


def _norm_pix(pix: dict | None, want_bands: list[str]) -> dict | None:
    if not pix or not len(pix.get("X", [])):
        return None
    import numpy as np

    X = np.asarray(pix["X"], dtype=np.float32)
    if X.ndim != 3 or X.shape[1] != N_PERIODS:
        raise MlCropError(422, "ML_BAD_PIXELS", f"Pixel array must be (n_pixels, {N_PERIODS}, n_bands); got {X.shape}.")
    bands_raw = pix.get("bands")
    bands = [str(b) for b in bands_raw] if bands_raw is not None and len(bands_raw) else list(want_bands)
    if bands != list(want_bands):  # reorder to the bundle's band order, by name
        missing = [b for b in want_bands if b not in bands]
        if missing:
            raise MlCropError(422, "ML_BAD_PIXELS", f"Pixel bands missing {missing}.", f"Expected {want_bands}.")
        X = X[:, :, [bands.index(b) for b in want_bands]]
    fid = np.asarray(pix["field_id"]).astype(str)
    if len(fid) != len(X):
        raise MlCropError(422, "ML_BAD_PIXELS", "Pixel field_id length does not match X rows.")
    return {"X": X, "field_id": fid}


def _predict_long_internal(long_df, pix: dict | None = None):
    """Ensemble core shared by predict_long and the clustering flow.

    Returns (field_ids, wide, ensemble_probs, members_used, classes) where
    ``wide`` is the gap-filled model-ready frame indexed by field_id (rows
    aligned with ``field_ids`` / prob rows) and ``ensemble_probs`` is an
    (n_fields, n_classes) ndarray.
    """
    import numpy as np
    import pandas as pd

    _ensure_vendor_path()
    from croptype.dataset import gap_fill, to_wide
    from croptype.pixel_model import field_vote, pixel_features

    bundle = load_bundle()
    cls = [str(c) for c in bundle["classes"]]
    long_df = _to_long(long_df)
    long_df["field_id"] = long_df["field_id"].astype(str)
    n_fields = long_df["field_id"].nunique()
    if n_fields == 0:
        raise MlCropError(422, "ML_BAD_INPUT", "No fields in input.")
    if n_fields > MAX_FIELDS:
        raise MlCropError(422, "ML_TOO_MANY_FIELDS", f"Limit is {MAX_FIELDS} fields per request; got {n_fields}.")
    t_max = int(pd.to_numeric(long_df["t"], errors="coerce").max())
    if t_max >= N_PERIODS:
        raise MlCropError(422, "ML_BAD_INPUT", f"t goes up to {t_max}; the model was trained on t00..t{N_PERIODS-1:02d}.")
    if t_max < N_PERIODS - 1:
        raise MlCropError(422, "ML_BAD_INPUT",
                          f"Input only covers t00..t{t_max:02d}; the model needs all {N_PERIODS} periods "
                          f"({SEASON_START}..{SEASON_END}, {STEP_DAYS}-day steps).",
                          "Supply 24 aligned periods per field (NaN/gaps are interpolated).")

    pix = _norm_pix(pix, [str(b) for b in bundle.get("pixel_bands") or PIXEL_BANDS])
    filled = gap_fill(long_df, max_missing_frac=1.0)
    if filled.empty:
        raise MlCropError(422, "ML_BAD_INPUT", "All fields were dropped during gap-filling (no NDVI data).")
    wide, _cols = to_wide(filled)
    fw = wide.set_index("field_id")
    members = ["field"]
    frame = fw.reindex(columns=bundle["field_cols"])
    member_frames = [pd.DataFrame(bundle["field_model"].predict_proba(frame), index=fw.index)]
    if pix and bundle.get("cnn") is not None:
        F, _names = pixel_features(pix["X"], [str(b) for b in bundle["pixel_bands"]])
        for model in (bundle["cnn"], bundle["pxgb"]):
            mp = model.predict_proba(F) if model is bundle["cnn"] else model.predict_proba(F.reshape(len(F), -1))
            fids, voted = field_vote(mp, pix["field_id"])
            member_frames.append(pd.DataFrame(voted, index=fids))
            members.append("cnn" if model is bundle["cnn"] else "pxgb")
    stack = [m.reindex(fw.index).to_numpy(dtype=float) for m in member_frames]
    s = np.nansum(stack, axis=0)
    n_vote = np.sum([~np.isnan(a[:, 0]) for a in stack], axis=0)[:, None]
    ens = s / np.maximum(n_vote, 1)
    field_ids = [str(fid) for fid in fw.index]
    return field_ids, fw, ens, members, cls


def predict_long(long_df, pix: dict | None = None, top_k: int = 3) -> dict[str, Any]:
    """Run the ensemble on a long signature table (+ optional pixel arrays)."""
    import numpy as np

    field_ids, _wide, ens, members, cls = _predict_long_internal(long_df, pix)

    top_k = max(1, min(int(top_k), len(cls)))
    predictions = []
    for i, fid in enumerate(field_ids):
        order = np.argsort(-ens[i])
        predictions.append({
            "field_id": str(fid),
            "predicted": cls[int(order[0])],
            "confidence": round(float(ens[i, order[0]]), 3),
            "top": [{"crop": cls[int(j)], "prob": round(float(ens[i, j]), 4)} for j in order[:top_k]],
        })
    counts: dict[str, int] = {}
    for p in predictions:
        counts[p["predicted"]] = counts.get(p["predicted"], 0) + 1
    confs = np.array([p["confidence"] for p in predictions])
    return {
        "modelKind": _bundle_kind,
        "membersUsed": members,
        "seasonWindow": {"start": SEASON_START, "end": SEASON_END, "periods": N_PERIODS},
        "summary": {
            "nFields": len(predictions),
            "countsByCrop": dict(sorted(counts.items())),
            "meanConfidence": round(float(confs.mean()), 3) if len(confs) else None,
            "shareConfGe0.8": round(float((confs >= 0.8).mean()), 3) if len(confs) else None,
        },
        "predictions": predictions,
    }


def predict_csv(csv_bytes: bytes, npz_bytes: bytes | None = None, top_k: int = 3) -> dict[str, Any]:
    import numpy as np
    import pandas as pd

    try:
        long_df = pd.read_csv(io.BytesIO(csv_bytes))
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_CSV", f"Could not parse CSV: {exc}") from exc
    pix = None
    if npz_bytes:
        try:
            with np.load(io.BytesIO(npz_bytes), allow_pickle=False) as z:
                pix = {"X": z["X"], "field_id": z["field_id"],
                       "bands": [str(b) for b in z["bands"]] if "bands" in z else None}
        except Exception as exc:
            raise MlCropError(422, "ML_BAD_PIXELS", f"Could not parse pixels .npz: {exc}") from exc
    return predict_long(long_df, pix, top_k=top_k)


def predict_json(payload: dict, top_k: int = 3) -> dict[str, Any]:
    """{fields:[{field_id, series:{FEATURE:[24 values]}}]} -> long table -> predict."""
    import pandas as pd

    fields = payload.get("fields") if isinstance(payload, dict) else None
    if not fields:
        raise MlCropError(422, "ML_BAD_INPUT", "JSON body must be {fields:[{field_id, series:{...}}]}.")
    rows = []
    for f in fields:
        fid, series = str(f.get("field_id", "")), f.get("series") or {}
        if not fid or not isinstance(series, dict):
            raise MlCropError(422, "ML_BAD_INPUT", "Each field needs field_id and a series object.")
        for feat, vals in series.items():
            if len(vals) != N_PERIODS:
                raise MlCropError(422, "ML_BAD_INPUT",
                                  f"Field {fid}: series {feat} has {len(vals)} values; need {N_PERIODS}.")
            rows += [{"field_id": fid, "sample_mode": "polygon", "t": t, feat: float(v)}
                     for t, v in enumerate(vals)]
    long_df = pd.DataFrame(rows)
    long_df = long_df.groupby(["field_id", "sample_mode", "t"], as_index=False).first()
    return predict_long(long_df, None, top_k=top_k)


def demo_predict(top_k: int = 3) -> dict[str, Any]:
    """Live end-to-end run on bundled real held-out fields (+ their pixel arrays)."""
    import numpy as np
    import pandas as pd

    long_df = pd.read_csv(ML_DIR / "demo_fields.csv")
    with np.load(ML_DIR / "demo_pixels.npz", allow_pickle=False) as z:
        pix = {"X": z["X"], "field_id": z["field_id"], "bands": [str(b) for b in z["bands"]]}
    result = predict_long(long_df, pix, top_k=top_k)
    labels = pd.read_csv(ML_DIR / "demo_labels.csv").set_index("field_id")["label"].astype(str)
    correct = 0
    for p in result["predictions"]:
        truth = str(labels.get(p["field_id"], ""))
        p["truth"] = truth
        p["correct"] = bool(truth and p["predicted"] == truth)
        correct += int(p["correct"])
    result["demo"] = {
        "source": "Seeded random sample (seed 42, natural class proportions) of held-out test fields "
                  "from the training survey — these fields are in the model's test split, not its training split",
        "nFields": len(result["predictions"]),
        "accuracy": round(correct / max(1, len(result["predictions"])), 3),
    }
    return result


def _gee_cfg(project: str | None = None, season_start: str = SEASON_START,
             season_end: str = SEASON_END) -> dict:
    """Plain-dict config for the vendored gee_extract (avoids its config loader)."""
    return {
        "season_window": {"start": season_start, "end": season_end, "step_days": STEP_DAYS},
        "gee": {
            "project": project or os.environ.get("GEE_PROJECT") or os.environ.get("EE_PROJECT_ID")
                       or "job-portal-464909",
            "scale": 10, "chunk_size": 150, "workers": 4,
            "cloud_score_threshold": 0.60, "s1_orbit_pass": "DESCENDING",
        },
    }


def _is_missing_id(value: Any) -> bool:
    if value is None:
        return True
    try:
        import pandas as pd

        if pd.isna(value):
            return True
    except Exception:
        pass
    return str(value).strip() == ""


def _assign_field_ids(gdf) -> list[str]:
    """Set gdf['field_id'] per row: field_id prop, else __gm_id, else N000000.

    Ids are de-duplicated (suffix ``_<row>``) so the long table / predictions
    cannot silently merge two polygons that share an id.
    """
    ids: list[str] = []
    seen: set[str] = set()
    for i in range(len(gdf)):
        fid = None
        for col in ("field_id", "__gm_id"):
            if col in gdf.columns:
                value = gdf[col].iloc[i]
                if not _is_missing_id(value):
                    fid = str(value)
                    break
        if fid is None:
            fid = f"N{i:06d}"
        if fid in seen:
            fid = f"{fid}_{i}"
        seen.add(fid)
        ids.append(fid)
    gdf["field_id"] = ids
    return ids


def _today():
    """Server-local today as a ``datetime.date`` (injectable seam for tests)."""
    from datetime import date as _date

    return _date.today()


def _latest_completed_rabi(today) -> tuple[str, str]:
    """Most recent Sep..Apr Rabi season fully elapsed by ``today`` (a date)."""
    from datetime import date as _date

    # Season containing (Sep..Apr) or most recently started before ``today``.
    start_year = today.year if today.month >= 9 else today.year - 1
    if today >= _date(start_year + 1, 4, 30):
        return (f"{start_year:04d}-09-01", f"{start_year + 1:04d}-04-30")
    return (f"{start_year - 1:04d}-09-01", f"{start_year:04d}-04-30")


def _validate_season_periods(season_start: str, season_end: str, today=None) -> list:
    """Require the (start, end) window to yield exactly N_PERIODS periods.

    Also rejects windows reaching into the future: the signatures need
    complete Sentinel-1/2 phenology, so a season that has not ended yet
    (e.g. 2026-09-01..2027-04-30 requested in December 2026) can only
    fail downstream in Earth Engine with an opaque error. ``today`` is
    injectable for tests; it defaults to the server's local date.
    """
    from datetime import date as _date

    if hasattr(today, "year"):
        today_date = today
    elif isinstance(today, str) and today:
        today_date = _date.fromisoformat(today[:10])
    else:
        today_date = _today()
    try:
        start_d = _date.fromisoformat(str(season_start)[:10])
        end_d = _date.fromisoformat(str(season_end)[:10])
    except Exception:
        start_d = end_d = None
    if end_d is not None and end_d > today_date:
        latest_start, latest_end = _latest_completed_rabi(today_date)
        raise MlCropError(
            422, "ML_BAD_SEASON_WINDOW",
            f"Season {season_start}..{season_end} has not finished yet, so its "
            "satellite signatures are not available.",
            f"Use the latest completed Rabi season {latest_start}..{latest_end} "
            "(or any Sep..Apr season that has ended).")
    if start_d is not None and end_d is not None and start_d > end_d:
        raise MlCropError(422, "ML_BAD_SEASON_WINDOW",
                          f"Season window {season_start}..{season_end} ends before it starts.")
    _ensure_vendor_path()
    from croptype.gee_extract import periods

    try:
        per = periods(str(season_start), str(season_end), STEP_DAYS)
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_SEASON_WINDOW",
                          f"Could not parse season window {season_start}..{season_end}: {exc}") from exc
    if len(per) != N_PERIODS:
        raise MlCropError(422, "ML_BAD_SEASON_WINDOW",
                          f"Season window {season_start}..{season_end} yields {len(per)} periods; "
                          f"the model needs exactly {N_PERIODS} ({STEP_DAYS}-day steps).",
                          f"Expected a window of about {N_PERIODS * STEP_DAYS} days yielding {N_PERIODS} periods.")
    return per


def _gee_extract(samples, cfg: dict, include_pixels: bool = True):
    """GEE extraction shared by predict_geojson and cluster_geojson.

    Initializes Earth Engine for cfg's project, extracts the field-level
    long signature table for ``samples`` (sampling geometries from
    croptype.geometry.polygon_samples) and, when ``include_pixels``, the
    pixel arrays. Returns (long_df, pix_or_None).
    """
    import tempfile

    _ensure_vendor_path()
    from croptype import gee_extract

    project = cfg["gee"]["project"]
    try:
        gee_extract.initialize(project)
        with tempfile.TemporaryDirectory(prefix="farmland-ml-") as td:
            td = Path(td)
            long_df = gee_extract.extract(samples, cfg, td / "signature_table.csv")
            pix = gee_extract.extract_pixels(samples, cfg, td / "pixels.npz") if include_pixels else None
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(
            503, "ML_GEE_UNAVAILABLE",
            "Earth Engine extraction failed (credentials/project?).",
            f"{type(exc).__name__}: {exc} | Authenticate earthengine-api for project "
            f"'{project}', or upload a signature-table CSV to /ml/predict-upload instead.",
        ) from exc
    return long_df, pix


# Alias: descriptive name for the same GEE extraction step.
_extract_gee_signatures = _gee_extract


def predict_geojson(geojson: dict, top_k: int = 3, season_start: str = SEASON_START,
                    season_end: str = SEASON_END) -> dict[str, Any]:
    """Classify new field polygons via Google Earth Engine (the source project's
    `run.py predict` path). Needs EE credentials for the configured project."""
    try:
        import geopandas as gpd
    except Exception as exc:
        raise MlCropError(503, "ML_GEE_UNAVAILABLE", "GeoJSON prediction needs geopandas.", str(exc)) from exc
    _ensure_vendor_path()
    from croptype.geometry import polygon_samples

    try:
        gdf = gpd.GeoDataFrame.from_features(geojson.get("features") or [], crs="EPSG:4326")
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_GEOJSON", f"Could not read GeoJSON: {exc}") from exc
    if gdf.empty:
        raise MlCropError(422, "ML_BAD_GEOJSON", "GeoJSON has no features.")
    _assign_field_ids(gdf)

    cfg = _gee_cfg(None, season_start, season_end)
    project = cfg["gee"]["project"]

    try:
        samples = polygon_samples(gdf, 10, "inner", 5.0)
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(
            503, "ML_GEE_UNAVAILABLE",
            "Earth Engine extraction failed (credentials/project?).",
            f"{type(exc).__name__}: {exc} | Authenticate earthengine-api for project "
            f"'{project}', or upload a signature-table CSV to /ml/predict-upload instead.",
        ) from exc
    long_df, pix = _gee_extract(samples, cfg, include_pixels=True)
    return predict_long(long_df, pix, top_k=top_k)


# ------------------------------------------------------------------ clustering
def _cluster_label(index: int) -> str:
    """0 -> A, 25 -> Z, 26 -> AA, ..."""
    label = ""
    n = index + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        label = chr(ord("A") + rem) + label
    return label


def _farm_index_summaries(wide, field_ids) -> dict[str, dict[str, float | None]]:
    """Per-farm mean/peak spectral summaries from the wide signature frame.

    For each feature in FEATURES_ALL, per farm take the mean and the peak
    (max) over its available ``<FEAT>_t00..t23`` columns (finite values
    only). Returns ``{field_id: {<FEAT>_mean/<FEAT>_peak: float | None}}``
    with the same 20 keys used by per-cluster/per-crop ``indices``; values
    are unrounded (medians are rounded by ``_median_index_summary``) and
    None when unavailable (feature columns missing, or no finite values).

    ``wide`` rows are aligned positionally with ``field_ids`` (the
    _predict_long_internal contract: wide is indexed by field_id in that
    same order); when lengths differ, rows are aligned by field_id (frame
    index or a field_id column) when possible.
    """
    import numpy as np

    fids = [str(f) for f in field_ids]
    n_farms = len(fids)

    # Align wide rows to field_ids: positional when lengths match, else
    # by field_id (frame index or a field_id column) when possible.
    frame = wide
    if frame is not None and len(frame) != n_farms:
        aligned = None
        try:
            idx_str = [str(v) for v in frame.index]
            if set(fids).issubset(set(idx_str)):
                tmp = frame.copy()
                tmp.index = idx_str
                aligned = tmp.reindex(fids)
        except Exception:
            aligned = None
        if aligned is None:
            try:
                if "field_id" in frame.columns:
                    aligned = frame.set_index(
                        frame["field_id"].astype(str)).reindex(fids)
            except Exception:
                aligned = None
        if aligned is not None:
            frame = aligned

    # Per-farm summaries: feat -> (mean array, peak array), NaN if unavailable.
    per_farm: dict[str, tuple[Any, Any]] = {}
    for feat in FEATURES_ALL:
        mean_arr = np.full(n_farms, np.nan, dtype=float)
        peak_arr = np.full(n_farms, np.nan, dtype=float)
        if frame is not None and n_farms:
            cols = [f"{feat}_t{t:02d}" for t in range(N_PERIODS)
                    if f"{feat}_t{t:02d}" in frame.columns]
            if cols:
                try:
                    mat = frame.reindex(columns=cols).to_numpy(dtype=float)
                except Exception:
                    mat = None
                if mat is not None and mat.ndim == 2 and mat.shape[1]:
                    if mat.shape[0] != n_farms:
                        # Positional best effort: pad/truncate to n_farms rows.
                        fitted = np.full((n_farms, mat.shape[1]), np.nan)
                        take = min(n_farms, mat.shape[0])
                        fitted[:take] = mat[:take]
                        mat = fitted
                    finite = np.isfinite(mat)
                    counts = finite.sum(axis=1)
                    clean = np.where(finite, mat, 0.0)
                    mean_arr = np.where(
                        counts > 0,
                        clean.sum(axis=1) / np.maximum(counts, 1),
                        np.nan,
                    )
                    peak_arr = np.where(
                        counts > 0,
                        np.where(finite, mat, -np.inf).max(axis=1),
                        np.nan,
                    )
        per_farm[feat] = (mean_arr, peak_arr)

    summaries: dict[str, dict[str, float | None]] = {}
    for pos, fid in enumerate(fids):
        summary: dict[str, float | None] = {}
        for feat in FEATURES_ALL:
            mean_arr, peak_arr = per_farm[feat]
            for stat_name, arr in (("mean", mean_arr), ("peak", peak_arr)):
                value = float(arr[pos]) if len(arr) > pos else float("nan")
                summary[f"{feat}_{stat_name}"] = value if np.isfinite(value) else None
        summaries[fid] = summary
    return summaries


def _median_index_summary(farm_summaries) -> dict[str, Any]:
    """Median across farms of per-farm mean/peak summaries (20 keys).

    ``farm_summaries`` is an iterable of dicts as returned by
    ``_farm_index_summaries``. Returns ``<FEAT>_mean`` / ``<FEAT>_peak``
    rounded to 3 decimals, or None when no farm has a finite value.
    """
    import numpy as np

    def _round3(value: float) -> float | None:
        if not np.isfinite(value):
            return None
        rounded = round(float(value), 3)
        return 0.0 if rounded == 0 else rounded

    summaries = list(farm_summaries or [])
    summary: dict[str, Any] = {}
    for feat in FEATURES_ALL:
        for stat_name in ("mean", "peak"):
            key = f"{feat}_{stat_name}"
            values = [float(s[key]) for s in summaries
                      if s.get(key) is not None and np.isfinite(s[key])]
            median = float(np.median(values)) if values else float("nan")
            summary[key] = _round3(median)
    return summary


def _per_cluster_indices(wide, field_ids, infos) -> list[dict[str, Any]]:
    """Median per-cluster spectral indices from the wide signature frame.

    For each final cluster take the median (across member farms) of the
    per-farm mean/peak summaries from ``_farm_index_summaries``. Returns
    one dict per info (aligned with ``infos``) with 20 keys
    ``<FEAT>_mean`` / ``<FEAT>_peak``, rounded to 3 decimals, or None when
    unavailable (feature columns missing, or no finite values).

    Member indices in ``infos`` are positions into ``field_ids``.
    """
    fids = [str(f) for f in field_ids]
    n_farms = len(fids)
    farm_summaries = _farm_index_summaries(wide, fids)

    out: list[dict[str, Any]] = []
    for info in infos:
        members = [int(m) for m in info.get("members", []) if 0 <= int(m) < n_farms]
        out.append(_median_index_summary(
            farm_summaries[fids[m]] for m in members if fids[m] in farm_summaries))
    return out


def sample_farms_geojson() -> dict[str, Any]:
    """Bundled sample farms (Dhandhuka, 451 polygons) for /ml/sample-farms."""
    path = ML_DIR / "dhandhuka_farms.geojson"
    if not path.exists():
        raise MlCropError(404, "ML_SAMPLE_FARMS_NOT_FOUND",
                          "Bundled sample farms file is not available on this server.",
                          f"Expected {path}.")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise MlCropError(503, "ML_SAMPLE_FARMS_UNAVAILABLE",
                          f"Could not read bundled sample farms: {exc}") from exc


def _cluster_cache_key(geojson: dict, season_start: str, season_end: str,
                       include_pixels: bool, top_k: int) -> str:
    canonical = json.dumps(geojson, sort_keys=True, separators=(",", ":"), default=str)
    raw = "\x00".join([canonical, str(season_start), str(season_end),
                      "1" if include_pixels else "0", str(int(top_k))])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _cluster_signatures(signatures, probs, classes, areas=None):
    """Group farms into ONE cluster per predicted crop.

    A cluster is defined by the ensemble's own prediction (argmax of
    ``probs``): every farm predicted as Wheat belongs to the Wheat cluster,
    every Maize farm to the Maize cluster, and so on -- including crops
    predicted for only one or two farms. The number of clusters therefore
    always equals the number of distinct identified crops, and every
    cluster is homogeneous by construction (``agreementShare`` is 1.0:
    all members are predicted as the cluster's crop). Clusters are ordered
    by farms descending, then crop name -- except "Other" (the residual
    rare-crop bucket, see ``OTHER_CROP``), which is always last -- and
    labelled A, B, C... in that order; ``color`` cycles the deterministic
    ``CLUSTER_PALETTE``.

    The previous signature-KMeans grouping (silhouette-chosen k plus
    absorption of tiny clusters into their nearest neighbour) is removed:
    it merged distinct crops into shared clusters -- e.g. 5 identified
    crops reported as only 2 clusters, one just 45% in agreement with the
    crop it was named after -- which misstates the identification.
    ``signatures`` is retained in the signature for call-site
    compatibility and shape validation only; grouping keys off ``probs``.

    Returns (labels, cluster_infos): ``labels`` is an int ndarray of
    cluster indices (0 = largest cluster) aligned with the input rows, and
    each info dict has id/crop/color/farms/areaHa/agreementShare/
    meanConfidence plus ``members`` (input row indices) and
    ``label_index``.
    """
    import numpy as np

    sig = np.asarray(signatures, dtype=float)
    pr = np.asarray(probs, dtype=float)
    cls = [str(c) for c in classes]
    if sig.ndim != 2 or pr.ndim != 2 or sig.shape[0] != pr.shape[0]:
        raise MlCropError(422, "ML_BAD_INPUT",
                          "Signature and probability matrices must be 2-D with matching rows.")
    n_farms = int(sig.shape[0])
    if n_farms == 0:
        raise MlCropError(422, "ML_BAD_INPUT", "No farms to cluster.")
    if sig.shape[1] == 0:
        raise MlCropError(422, "ML_BAD_INPUT", "No signature features available for clustering.")
    if pr.shape[1] != len(cls):
        raise MlCropError(422, "ML_BAD_INPUT", "Probability columns do not match the class list.")
    area_arr = (np.zeros(n_farms, dtype=float) if areas is None
                else np.asarray(areas, dtype=float).reshape(-1))
    if len(area_arr) != n_farms:
        area_arr = np.resize(area_arr, n_farms)

    predicted_idx = np.argmax(pr, axis=1)
    max_prob = pr[np.arange(n_farms), predicted_idx]

    # One group per distinct predicted crop; even a single-farm crop keeps
    # its own cluster (never absorbed into another crop's cluster).
    groups: dict[int, list[int]] = {}
    for row_idx, crop_idx in enumerate(predicted_idx.tolist()):
        groups.setdefault(int(crop_idx), []).append(int(row_idx))
    # Farms descending, crop name tie-break -- except "Other" (the
    # residual rare-crop bucket) always last, however many farms it holds.
    ordered = sorted(groups.items(),
                     key=lambda kv: _other_last_key(cls[kv[0]], len(kv[1])))

    labels = np.zeros(n_farms, dtype=int)
    infos: list[dict[str, Any]] = []
    for new_idx, (crop_idx, member_list) in enumerate(ordered):
        members = np.array(sorted(member_list), dtype=int)
        labels[members] = int(new_idx)
        infos.append({
            "id": _cluster_label(new_idx),
            "crop": cls[crop_idx],
            "color": CLUSTER_PALETTE[new_idx % len(CLUSTER_PALETTE)],
            "farms": int(len(members)),
            "areaHa": round(float(area_arr[members].sum()), 2),
            "agreementShare": 1.0,
            "meanConfidence": round(float(max_prob[members].mean()), 4),
            "members": [int(m) for m in members],
            "label_index": int(new_idx),
        })
    return labels, infos


def _core_samples(gdf):
    """Sampling geometries from each farm's inner core only.

    Source farm polygons are often coarse (hand-drawn rectangles whose straight
    edges cut across real field boundaries), so a whole-polygon median mixes in
    neighbouring strips/roads. Here each farm is eroded by an adaptive buffer
    (18% of its equivalent square side, clamped 15–40 m) and the largest inscribed
    square of the eroded polygon is used — the purest available core. Tiny/thin
    farms fall back to a 10 m inner buffer, then to the raw polygon.
    """
    import geopandas as gpd
    import numpy as np

    _ensure_vendor_path()
    from croptype.geometry import largest_inner_square

    utm = gdf.estimate_utm_crs()
    local = gdf.to_crs(utm)
    geoms, methods = [], []
    for geom in local.geometry:
        if geom is None or geom.is_empty:
            geoms.append(geom)
            methods.append("empty")
            continue
        side_m = float(max(geom.area, 0.0) ** 0.5)
        buffer_m = min(40.0, max(15.0, 0.18 * side_m))
        core = geom.buffer(-buffer_m)
        method = f"erosion_{buffer_m:.0f}m"
        if core.is_empty or core.area < 100.0:
            core = geom.buffer(-10)
            method = "erosion_10m_fallback"
        if core.is_empty or core.area < 100.0:
            core = geom
            method = "raw_fallback"
        if not core.is_empty and core.area >= 100.0:
            try:
                sq, _half = largest_inner_square(core, 5.0)
            except Exception:
                sq = None
            if sq is not None and not sq.is_empty and sq.area >= 100.0:
                core = sq
                method += "+core_square"
        geoms.append(core.buffer(0) if not core.is_empty else core)
        methods.append(method)
    out = gpd.GeoDataFrame(
        {"field_id": gdf["field_id"].tolist()},
        geometry=geoms, crs=utm,
    )
    out["sample_mode"] = "polygon"
    out["geom_method"] = methods
    out["core_area_frac"] = (
        out.geometry.area.to_numpy(dtype=float)
        / np.maximum(local.geometry.area.to_numpy(dtype=float), 1e-9)
    ).round(3)
    out["approx_pixels"] = (out.geometry.area / 100.0).round(1)
    return out.to_crs(4326)


def cluster_geojson(geojson: dict, season_start: str = CLUSTER_SEASON_START,
                    season_end: str = CLUSTER_SEASON_END, include_pixels: bool = False,
                    top_k: int = 3) -> dict[str, Any]:
    """Classify a FeatureCollection via GEE for a shifted season window and
    cluster the farms by their temporal signatures (see module contract)."""
    import numpy as np

    season_start = str(season_start)
    season_end = str(season_end)
    top_k = int(top_k)

    if not isinstance(geojson, dict):
        raise MlCropError(422, "ML_BAD_GEOJSON", "GeoJSON must be a FeatureCollection object.")
    gtype = geojson.get("type")
    if gtype is not None and gtype != "FeatureCollection":
        raise MlCropError(422, "ML_BAD_GEOJSON", f"Expected a FeatureCollection, got {gtype!r}.")
    features = geojson.get("features") or []
    if not isinstance(features, list) or len(features) == 0:
        raise MlCropError(422, "ML_BAD_GEOJSON", "GeoJSON has no features.")

    cache_key = _cluster_cache_key(geojson, season_start, season_end, bool(include_pixels), top_k)
    with _cache_lock:
        cached = _cluster_cache.get(cache_key)
    if cached is not None:
        return copy.deepcopy(cached)

    _validate_season_periods(season_start, season_end)

    try:
        import geopandas as gpd
    except Exception as exc:
        raise MlCropError(503, "ML_GEE_UNAVAILABLE", "GeoJSON prediction needs geopandas.", str(exc)) from exc
    _ensure_vendor_path()
    from croptype.geometry import polygon_samples

    try:
        gdf = gpd.GeoDataFrame.from_features(features, crs="EPSG:4326")
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_GEOJSON", f"Could not read GeoJSON: {exc}") from exc
    if gdf.empty:
        raise MlCropError(422, "ML_BAD_GEOJSON", "GeoJSON has no features.")
    field_ids_in = _assign_field_ids(gdf)

    # Area per farm (hectares) in the local UTM zone.
    try:
        utm = gdf.estimate_utm_crs()
        areas_ha = (gdf.to_crs(utm).geometry.area.to_numpy(dtype=float) / 10000.0)
    except Exception:
        areas_ha = np.zeros(len(gdf), dtype=float)
    area_by_id = {fid: float(a) for fid, a in zip(field_ids_in, areas_ha)}

    try:
        # Core-only sampling: source polygons are coarse approximations, so
        # signatures come from each farm's eroded inner core, not its edges.
        samples = _core_samples(gdf)
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_GEOJSON", f"Could not build sampling geometries: {exc}") from exc

    cfg = _gee_cfg(None, season_start, season_end)
    long_df, pix = _gee_extract(samples, cfg, include_pixels=bool(include_pixels))

    field_ids, wide, probs, members, cls = _predict_long_internal(long_df, pix)
    probs = np.asarray(probs, dtype=float)
    top_k_clamped = max(1, min(top_k, len(cls)))

    sig_cols = [f"{f}_t{t:02d}" for f in CLUSTER_INDICES for t in range(N_PERIODS)]
    sig_cols = [c for c in sig_cols if c in wide.columns]
    phen_cols = [c for c in wide.columns if str(c).startswith("ph_")]
    sig_cols = sig_cols + phen_cols
    if not sig_cols:
        raise MlCropError(422, "ML_BAD_INPUT", "No signature features available for clustering.")
    signatures = wide.reindex(columns=sig_cols).to_numpy(dtype=float)
    areas_aligned = np.array([area_by_id.get(fid, 0.0) for fid in field_ids], dtype=float)

    _labels, infos = _cluster_signatures(signatures, probs, cls, areas=areas_aligned)
    cluster_indices = _per_cluster_indices(wide, field_ids, infos)
    info_by_member: dict[int, dict[str, Any]] = {}
    for info in infos:
        for m in info["members"]:
            info_by_member[int(m)] = info

    predictions_by_id: dict[str, dict[str, Any]] = {}
    for i, fid in enumerate(field_ids):
        info = info_by_member.get(i)
        order = np.argsort(-probs[i])
        predicted = cls[int(order[0])]
        entry = {
            "field_id": str(fid),
            "predicted": predicted,
            "confidence": round(float(probs[i, order[0]]), 3),
            "cluster": info["id"] if info else None,
            "clusterCrop": info["crop"] if info else None,
            "color": info["color"] if info else None,
            "cropColor": _crop_color(predicted),
            "top": [{"crop": cls[int(j)], "prob": round(float(probs[i, j]), 4)} for j in order[:top_k_clamped]],
        }
        predictions_by_id[str(fid)] = entry

    # Predictions in original feature order; geojson features enriched in place-order.
    predictions = [predictions_by_id[fid] for fid in field_ids_in if fid in predictions_by_id]
    enriched_features = []
    for idx, feat in enumerate(features):
        new_feat = copy.deepcopy(feat) if isinstance(feat, dict) else {"type": "Feature", "geometry": None}
        props = dict(new_feat.get("properties") or {})
        fid = field_ids_in[idx]
        pred = predictions_by_id.get(fid)
        props["field_id"] = fid
        if pred is not None:
            props["cluster"] = pred["cluster"]
            props["clusterCrop"] = pred["clusterCrop"]
            props["crop"] = pred["predicted"]
            props["color"] = pred["color"]
            props["cropColor"] = pred["cropColor"]
            props["confidence"] = pred["confidence"]
        else:
            props["cluster"] = None
            props["clusterCrop"] = None
            props["crop"] = None
            props["color"] = None
            props["cropColor"] = None
            props["confidence"] = None
        new_feat["properties"] = props
        enriched_features.append(new_feat)

    clusters = [{
        "id": info["id"],
        "crop": info["crop"],
        "color": info["color"],
        "farms": info["farms"],
        "areaHa": info["areaHa"],
        "agreementShare": info["agreementShare"],
        "meanConfidence": info["meanConfidence"],
        "indices": indices,
    } for info, indices in zip(infos, cluster_indices)]

    # Per-crop aggregation by each farm's OWN predicted crop (argmax of the
    # ensemble probs, as in predictions_by_id). Farms dropped by gap-fill
    # have no prediction and are excluded (same as predictions). Indices
    # reuse the per-farm summaries behind clusters[].indices: median across
    # the crop's farms of per-farm mean/peak (same 20 keys).
    farm_summaries = _farm_index_summaries(wide, field_ids)
    crop_members: dict[str, list[int]] = {}
    for i, fid in enumerate(field_ids):
        pred_entry = predictions_by_id.get(str(fid))
        if pred_entry is None:
            continue
        crop_members.setdefault(str(pred_entry["predicted"]), []).append(i)
    crops: list[dict[str, Any]] = []
    for crop, member_idx in crop_members.items():
        cluster_counts: dict[str, int] = {}
        for m in member_idx:
            info = info_by_member.get(int(m))
            if info is not None:
                cid = str(info["id"])
                cluster_counts[cid] = cluster_counts.get(cid, 0) + 1
        crops.append({
            "crop": crop,
            "cropColor": _crop_color(crop),
            "farms": int(len(member_idx)),
            "areaHa": round(float(sum(
                area_by_id.get(str(field_ids[m]), 0.0) for m in member_idx)), 2),
            "indices": _median_index_summary(
                farm_summaries[str(field_ids[m])] for m in member_idx
                if str(field_ids[m]) in farm_summaries),
            "clusters": [
                {"id": cid, "farms": int(count)}
                for cid, count in sorted(
                    cluster_counts.items(), key=lambda kv: (-kv[1], kv[0]))
            ],
        })
    # Farms descending, name tie-break -- with "Other" always last.
    crops.sort(key=lambda c: _other_last_key(c["crop"], c["farms"]))

    result = {
        "seasonWindow": {"start": season_start, "end": season_end, "periods": N_PERIODS},
        "membersUsed": list(members),
        "modelKind": "ensemble" if len(members) > 1 else "field",
        "clusters": clusters,
        "crops": crops,
        "predictions": predictions,
        "geojson": {"type": "FeatureCollection", "features": enriched_features},
    }

    with _cache_lock:
        _cluster_cache[cache_key] = copy.deepcopy(result)
        while len(_cluster_cache) > _MAX_CLUSTER_CACHE:
            _cluster_cache.pop(next(iter(_cluster_cache)), None)
    return result


def delineate_and_cluster(geojson: dict, season_start: str = CLUSTER_SEASON_START,
                          season_end: str = CLUSTER_SEASON_END, include_pixels: bool = False,
                          target_field_ha: float = 1.0, top_k: int = 3) -> dict[str, Any]:
    """Delineate fields in an AOI with the boundary model, then cluster them.

    Same return contract as :func:`cluster_geojson`. The identification
    (clustering) season is ``season_start``/``season_end``; when those are
    the cluster defaults, delineation uses the experimentally tuned
    ``crop_boundary.DEFAULT_SEASON_*`` composite window instead
    (a short window cannot serve as the 24-period clustering season).
    """
    from app.services import crop_boundary

    season_start, season_end = str(season_start), str(season_end)
    # Fail fast on an unfinished/future season BEFORE delineation: the
    # boundary composites derive their windows from this same season,
    # so an incomplete season would otherwise surface as an opaque
    # Earth Engine failure instead of the actionable 422 above.
    _validate_season_periods(season_start, season_end)
    delin_start, delin_end = season_start, season_end
    if (season_start, season_end) == (CLUSTER_SEASON_START, CLUSTER_SEASON_END):
        delin_start = crop_boundary.DEFAULT_SEASON_START
        delin_end = crop_boundary.DEFAULT_SEASON_END
    farms_fc = crop_boundary.delineate_geojson(
        geojson, delin_start, delin_end, target_field_ha=float(target_field_ha))
    return cluster_geojson(farms_fc, season_start=season_start, season_end=season_end,
                           include_pixels=bool(include_pixels), top_k=top_k)
