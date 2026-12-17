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

_lock = threading.Lock()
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


def predict_long(long_df, pix: dict | None = None, top_k: int = 3) -> dict[str, Any]:
    """Run the ensemble on a long signature table (+ optional pixel arrays)."""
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

    top_k = max(1, min(int(top_k), len(cls)))
    predictions = []
    for i, fid in enumerate(fw.index):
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


def _gee_cfg(project: str | None) -> dict:
    """Plain-dict config for the vendored gee_extract (avoids its config loader)."""
    return {
        "season_window": {"start": SEASON_START, "end": SEASON_END, "step_days": STEP_DAYS},
        "gee": {
            "project": project or os.environ.get("GEE_PROJECT") or os.environ.get("EE_PROJECT_ID")
                       or "job-portal-464909",
            "scale": 10, "chunk_size": 150, "workers": 4,
            "cloud_score_threshold": 0.60, "s1_orbit_pass": "DESCENDING",
        },
    }


def predict_geojson(geojson: dict, top_k: int = 3) -> dict[str, Any]:
    """Classify new field polygons via Google Earth Engine (the source project's
    `run.py predict` path). Needs EE credentials for the configured project."""
    import tempfile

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
    if "field_id" not in gdf.columns:
        gdf["field_id"] = [f"N{i:06d}" for i in range(len(gdf))]
    gdf["field_id"] = gdf["field_id"].astype(str)

    cfg = _gee_cfg(None)
    project = cfg["gee"]["project"]
    from croptype import gee_extract

    try:
        gee_extract.initialize(project)
        samples = polygon_samples(gdf, 10, "inner", 5.0)
        with tempfile.TemporaryDirectory(prefix="farmland-ml-") as td:
            td = Path(td)
            long_df = gee_extract.extract(samples, cfg, td / "signature_table.csv")
            pix = gee_extract.extract_pixels(samples, cfg, td / "pixels.npz")
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(
            503, "ML_GEE_UNAVAILABLE",
            "Earth Engine extraction failed (credentials/project?).",
            f"{type(exc).__name__}: {exc} | Authenticate earthengine-api for project "
            f"'{project}', or upload a signature-table CSV to /ml/predict-upload instead.",
        ) from exc
    return predict_long(long_df, pix, top_k=top_k)
