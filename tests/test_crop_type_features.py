from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path

import geopandas as gpd
import pandas as pd
import pytest
from shapely.geometry import box

from app.config import get_settings
from app.exceptions import DomainError
from app.ml.croptype import dataset
from app.ml.croptype.features import FEATURES
from app.services import crop_type_features
from app.services.crop_type_features import (
    CropTypeWindow,
    build_field_table,
    cache_key,
    resolve_season_window,
)

ARTIFACT_DIR = (
    Path(__file__).resolve().parents[1] / "app" / "ml" / "artifacts" / "crop_type" / "v1"
)


def _square(minx: float, miny: float, maxx: float, maxy: float) -> gpd.GeoDataFrame:
    return gpd.GeoDataFrame(geometry=[box(minx, miny, maxx, maxy)], crs="EPSG:4326")


def _synthetic_long() -> pd.DataFrame:
    """A finite long signature table (one field x 24 periods x every feature)."""
    rows: list[dict] = []
    start = date(2022, 9, 1)
    for t in range(24):
        row: dict = {
            "field_id": "F000001",
            "sample_mode": "polygon",
            "t": t,
            "date": (start + timedelta(days=t * 10)).isoformat(),
        }
        for feature in FEATURES:
            row[feature] = 0.5 + 0.001 * t
        rows.append(row)
    return pd.DataFrame(rows)


class TestResolveSeasonWindow:
    def test_resolve_season_window_cases(self) -> None:
        cases = [
            (date(2027, 1, 15), date(2026, 9, 1), date(2027, 4, 30)),
            (date(2026, 8, 1), date(2025, 9, 1), date(2026, 4, 30)),
            (date(2026, 10, 1), date(2026, 9, 1), date(2027, 4, 30)),
        ]
        for end_date, expected_start, expected_end in cases:
            window = resolve_season_window(end_date)
            assert window.start == expected_start
            assert window.end == expected_end
            assert window.n_periods == 24


class TestCacheKey:
    def test_cache_key_stable_and_window_sensitive(self) -> None:
        poly = _square(74.0, 19.0, 74.1, 19.1)
        window_a = resolve_season_window(date(2027, 1, 15))  # 2026-09-01 -> 2027-04-30
        window_b = resolve_season_window(date(2026, 8, 1))  # 2025-09-01 -> 2026-04-30

        assert cache_key(poly, window_a) == cache_key(poly, window_a)
        assert cache_key(poly, window_a) != cache_key(poly, window_b)

        other = _square(74.2, 19.2, 74.3, 19.3)
        assert cache_key(poly, window_a) != cache_key(other, window_a)


class TestBuildFieldTable:
    def test_build_field_table_from_monkeypatched_extract(
        self, tmp_path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        settings = get_settings().model_copy(
            update={
                "crop_type_source": "gee",
                "ee_project_id": "test-project",
                "crop_type_cache_dir": str(tmp_path),
            }
        )
        monkeypatch.setattr(crop_type_features, "get_settings", lambda: settings)

        long = _synthetic_long()

        def fake_extract(samples, cfg, out_csv):
            long.to_csv(out_csv, index=False)
            return long

        monkeypatch.setattr(crop_type_features, "_extract_long", fake_extract)

        poly = _square(74.0, 19.0, 74.05, 19.05)
        window = CropTypeWindow(start=date(2022, 9, 1), end=date(2023, 4, 30))

        wide = build_field_table(poly, window)

        assert len(wide) == 1
        assert "field_id" in wide.columns
        assert "NDVI_t00" in wide.columns
        assert "ph_ndvi_max" in wide.columns
        assert wide.iloc[0]["field_id"] == "F000001"

        key = cache_key(poly, window)
        assert (tmp_path / f"{key}.csv").exists()

        # Second call: cache hit, so the extraction must not run again.
        def boom(*_args, **_kwargs):
            raise AssertionError("_extract_long should not be called on a cache hit")

        monkeypatch.setattr(crop_type_features, "_extract_long", boom)

        cached = build_field_table(poly, window)
        pd.testing.assert_frame_equal(cached, wide)

    def test_stac_source_raises(self, monkeypatch: pytest.MonkeyPatch) -> None:
        settings = get_settings().model_copy(update={"crop_type_source": "stac"})
        monkeypatch.setattr(crop_type_features, "get_settings", lambda: settings)

        poly = _square(74.0, 19.0, 74.1, 19.1)
        window = CropTypeWindow(start=date(2022, 9, 1), end=date(2023, 4, 30))

        with pytest.raises(DomainError, match="STAC"):
            build_field_table(poly, window)


class TestModelFeatureParity:
    def test_wide_table_covers_every_trained_feature(self) -> None:
        """The extraction pipeline must produce every column the trained model expects.

        The training project and this service share the vendored ``to_wide``, so this
        guards against a silent rename that would only surface as a 400 on a real request.
        """
        metadata = json.loads((ARTIFACT_DIR / "metadata.json").read_text(encoding="utf-8"))
        wide, _ = dataset.to_wide(dataset.gap_fill(_synthetic_long(), max_missing_frac=1.0))

        missing = [column for column in metadata["field_cols"] if column not in wide.columns]
        assert missing == []
        assert len(metadata["field_cols"]) == 540
