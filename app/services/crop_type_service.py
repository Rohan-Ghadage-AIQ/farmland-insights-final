"""
Crop-type classification from the field-level XGBoost artifact.

The trained model lives under ``app/ml/artifacts/crop_type/<version>/`` alongside a
``metadata.json`` that describes the feature columns, class names and training season window the
model expects. This service loads the artifact once, validates it, and turns a single field's
feature row into a :class:`CropTypeInfo` with per-class probabilities.

The model classes map onto the advisory categories used elsewhere in the app (via
:data:`MODEL_CLASS_TO_CATEGORY`); the model's ``"Other"`` class deliberately has no category.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd

from app.config import get_settings
from app.exceptions import DomainError
from app.logging import get_logger
from app.models.requests import CropCategory
from app.models.responses import CropProbability, CropTypeInfo

logger = get_logger(__name__)

# Two levels up from app/services/ is the repository root.
REPO_ROOT = Path(__file__).resolve().parents[2]

METADATA_FILE = "metadata.json"
MODEL_FILE = "field_model.joblib"

MODEL_CLASS_TO_CATEGORY: dict[str, CropCategory] = {
    "Wheat": CropCategory.cereals_c3_temperate,
    "Gram": CropCategory.legumes_cool_season,
    "Maize": CropCategory.cereals_c4_tropical,
    "Sorghum": CropCategory.cereals_c4_tropical,
    "Sugarcane": CropCategory.cereals_c4_tropical,
    "Soybean": CropCategory.legumes_warm_season,
    "Onion": CropCategory.vegetables_cool,
    "Brinjal": CropCategory.vegetables_warm,
    "Cotton": CropCategory.fibre_cash_crops,
    # "Other" intentionally has no category.
}

_REQUIRED_METADATA_KEYS = {"version", "classes", "field_cols", "feature_cols_hash", "season_window"}


@dataclass(frozen=True)
class CropTypeBundle:
    metadata: dict[str, Any]
    model: Any


def _model_dir() -> Path:
    """The artifact directory, resolved against the repo root when configured relative."""
    configured = Path(get_settings().crop_type_model_dir)
    if not configured.is_absolute():
        configured = REPO_ROOT / configured
    return configured


def model_available() -> bool:
    """Whether a crop-type model is enabled and its artifacts are present. Never raises."""
    settings = get_settings()
    if not settings.crop_type_enabled:
        return False
    model_dir = _model_dir()
    return (model_dir / METADATA_FILE).is_file() and (model_dir / MODEL_FILE).is_file()


@lru_cache(maxsize=1)
def load_bundle() -> CropTypeBundle:
    """Load and validate the trained crop-type model, cached for the process lifetime."""
    settings = get_settings()
    if not settings.crop_type_enabled:
        raise DomainError(
            "Crop-type classification is disabled.",
            details={"setting": "CROP_TYPE_ENABLED"},
        )

    model_dir = _model_dir()
    metadata_path = model_dir / METADATA_FILE
    model_path = model_dir / MODEL_FILE
    missing = [
        name
        for name, path in ((METADATA_FILE, metadata_path), (MODEL_FILE, model_path))
        if not path.is_file()
    ]
    if missing:
        raise DomainError(
            "Crop-type model artifacts not found.",
            details={"dir": str(model_dir), "missing": missing},
        )

    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise DomainError(
            "Crop-type model metadata could not be read.",
            details={"dir": str(model_dir), "error": str(exc)},
        ) from exc

    missing_keys = sorted(_REQUIRED_METADATA_KEYS - set(metadata))
    if missing_keys:
        raise DomainError(
            "Crop-type model metadata is malformed.",
            details={"missing": missing_keys},
        )

    season_window = metadata.get("season_window")
    if not isinstance(season_window, dict) or "start" not in season_window or "end" not in season_window:
        raise DomainError(
            "Crop-type model metadata is malformed.",
            details={"missing": ["season_window.start", "season_window.end"]},
        )

    try:
        date.fromisoformat(season_window["start"])
        date.fromisoformat(season_window["end"])
    except (TypeError, ValueError) as exc:
        raise DomainError(
            "Crop-type model metadata has an invalid training season window.",
            details={
                "start": season_window.get("start"),
                "end": season_window.get("end"),
                "error": str(exc),
            },
        ) from exc

    classes = metadata["classes"]
    if not isinstance(classes, list) or len(classes) == 0:
        raise DomainError(
            "Crop-type model metadata is malformed.",
            details={"reason": "classes must be a non-empty list"},
        )

    field_cols = metadata["field_cols"]
    if not isinstance(field_cols, list):
        raise DomainError(
            "Crop-type model metadata is malformed.",
            details={"reason": "field_cols must be a list"},
        )

    import xgboost  # noqa: F401  # imported lazily so unpickling the model can resolve it

    try:
        model = joblib.load(model_path)
    except Exception as exc:
        raise DomainError(
            "Crop-type model artifact could not be loaded.",
            details={"dir": str(model_dir), "error": str(exc)},
        ) from exc

    n_features = getattr(model, "n_features_in_", None)
    if n_features is not None and n_features != len(field_cols):
        raise DomainError(
            "Crop-type model feature count does not match its metadata.",
            details={"model_features": n_features, "metadata_features": len(field_cols)},
        )

    logger.info(
        "crop_type_bundle_loaded",
        extra={
            "version": metadata["version"],
            "classes": classes,
            "features": len(field_cols),
        },
    )
    return CropTypeBundle(metadata=metadata, model=model)


def training_season_window() -> tuple[date, date]:
    """The Rabi season the model was trained on, from the artifact metadata."""
    bundle = load_bundle()
    window = bundle.metadata["season_window"]
    return date.fromisoformat(window["start"]), date.fromisoformat(window["end"])


def predict_crop_type(
    field_table: pd.DataFrame,
    *,
    season_window_start: date,
    season_window_end: date,
    field_key: str | None = None,
) -> CropTypeInfo:
    """Classify one field's crop type from its feature row."""
    bundle = load_bundle()
    metadata = bundle.metadata
    cols: list[str] = metadata["field_cols"]

    if len(field_table) != 1:
        raise DomainError("Crop-type prediction expects exactly one field.")

    missing = [c for c in cols if c not in field_table.columns]
    if missing:
        raise DomainError(
            "Crop-type feature table is missing columns.",
            details={"missing_count": len(missing), "examples": missing[:5]},
        )

    X = field_table[cols].to_numpy(dtype="float32")
    if not np.isfinite(X).all():
        bad_columns = ~np.isfinite(X).all(axis=0)
        first_bad_column = cols[int(np.argmax(bad_columns))]
        raise DomainError(
            "Crop-type feature table contains missing or infinite values.",
            details={"first_bad_column": first_bad_column},
        )

    proba = bundle.model.predict_proba(X)[0]
    classes: list[str] = metadata["classes"]
    if len(proba) != len(classes):
        raise DomainError(
            "Crop-type model output does not match its class metadata.",
            details={"output_classes": len(proba), "metadata_classes": len(classes)},
        )

    probabilities = sorted(
        (
            CropProbability(
                crop=classes[i],
                crop_category=MODEL_CLASS_TO_CATEGORY.get(classes[i]),
                probability=round(float(proba[i]), 4),
            )
            for i in range(len(classes))
        ),
        key=lambda p: p.probability,
        reverse=True,
    )
    predicted = probabilities[0]
    confidence = predicted.probability
    model_version = metadata["version"]

    notes: list[str] = []
    min_confidence = get_settings().crop_type_min_confidence
    if confidence < min_confidence:
        notes.append(f"Low confidence prediction (below {min_confidence:.2f}).")
    if predicted.crop == "Other":
        notes.append("The model could not confidently identify a specific crop (predicted 'Other').")

    train_start, train_end = training_season_window()
    if (season_window_start, season_window_end) != (train_start, train_end):
        notes.append(
            f"The model was trained on the Rabi season ({train_start.isoformat()} to "
            f"{train_end.isoformat()}); the requested window differs from the training season."
        )

    if season_window_end > date.today():
        notes.append(
            "The season is still in progress: periods without a satellite image are filled from "
            "the last observation, so the confidence is provisional."
        )

    logger.debug(
        "crop_type_predicted",
        extra={
            "field_key": field_key,
            "predicted_crop": predicted.crop,
            "confidence": confidence,
            "model_version": model_version,
        },
    )

    return CropTypeInfo(
        predicted_crop=predicted.crop,
        predicted_crop_category=predicted.crop_category,
        confidence=confidence,
        probabilities=probabilities,
        season_window_start=season_window_start,
        season_window_end=season_window_end,
        model_version=model_version,
        field_key=field_key,
        notes=notes,
        reasons=[],
    )
