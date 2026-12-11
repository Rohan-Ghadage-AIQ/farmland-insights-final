"""
Offline tests for the crop-type classification service.

These run against the real trained artifact under ``app/ml/artifacts/crop_type/v1`` and never touch
the network. A feature table of a single row of zeros is enough: the model only needs finite values
to produce a probability distribution over its ten classes.
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pandas as pd
import pytest

from app.exceptions import DomainError
from app.models.requests import CropCategory
from app.services.crop_type_service import (
    MODEL_CLASS_TO_CATEGORY,
    load_bundle,
    model_available,
    predict_crop_type,
    training_season_window,
)

THRESHOLDS_FILE = Path(__file__).resolve().parents[1] / "app" / "data" / "advisory_thresholds.json"


def _field_table(*, drop: str | None = None, rows: int = 1) -> pd.DataFrame:
    """A small synthetic feature table of finite values (0.0) for every field column."""
    bundle = load_bundle()
    cols = bundle.metadata["field_cols"]
    table = pd.DataFrame({col: [0.0] * rows for col in cols})
    if drop is not None:
        table = table.drop(columns=[drop])
    return table


def test_model_available() -> None:
    assert model_available() is True


def test_predict_contract() -> None:
    bundle = load_bundle()
    start, end = training_season_window()
    info = predict_crop_type(
        _field_table(),
        season_window_start=start,
        season_window_end=end,
    )

    assert len(info.probabilities) == len(bundle.metadata["classes"]) == 10

    probabilities = [p.probability for p in info.probabilities]
    assert probabilities == sorted(probabilities, reverse=True)
    assert sum(probabilities) == pytest.approx(1.0, abs=0.01)

    assert info.predicted_crop == info.probabilities[0].crop
    assert info.confidence == info.probabilities[0].probability
    assert info.predicted_crop_category == MODEL_CLASS_TO_CATEGORY.get(info.predicted_crop)

    for p in info.probabilities:
        assert p.crop_category == MODEL_CLASS_TO_CATEGORY.get(p.crop)

    assert info.reasons == []


def test_an_unfinished_season_is_flagged() -> None:
    """A window that runs past today is partly extrapolated, and the notes say so."""

    start, _end = training_season_window()
    future_end = date(date.today().year + 1, 4, 30)
    info = predict_crop_type(
        _field_table(),
        season_window_start=start,
        season_window_end=future_end,
    )

    assert any("still in progress" in note for note in info.notes)
    classes = load_bundle().metadata["classes"]
    for crop in classes:
        assert crop in MODEL_CLASS_TO_CATEGORY or crop == "Other"

    for category in MODEL_CLASS_TO_CATEGORY.values():
        assert isinstance(category, CropCategory)

    assert MODEL_CLASS_TO_CATEGORY["Cotton"] == CropCategory.fibre_cash_crops


def test_thresholds_cover_categories() -> None:
    payload = json.loads(THRESHOLDS_FILE.read_text(encoding="utf-8"))
    assert set(payload["base_thresholds"]) == {c.value for c in CropCategory}


def test_missing_column_raises() -> None:
    bundle = load_bundle()
    dropped = bundle.metadata["field_cols"][0]
    with pytest.raises(DomainError):
        predict_crop_type(
            _field_table(drop=dropped),
            season_window_start=date(2022, 9, 1),
            season_window_end=date(2023, 4, 30),
        )


def test_multiple_rows_raises() -> None:
    with pytest.raises(DomainError):
        predict_crop_type(
            _field_table(rows=2),
            season_window_start=date(2022, 9, 1),
            season_window_end=date(2023, 4, 30),
        )
