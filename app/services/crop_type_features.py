"""Turn a farm polygon into the crop-type model's input table.

The model reads a Rabi-season time series of Sentinel-2 reflectances, Sentinel-1
backscatter and vegetation indices: 24 ten-day periods x 22 features, plus a
handful of NDVI phenology metrics. This module builds that "wide" field table
from a request farm polygon.

The only supported source today is Google Earth Engine (the model was trained
on Earth Engine features); the STAC adapter is a later phase and is rejected
with a clear error. Extracted tables are cached on disk keyed by the field
geometry and the season window so a repeated request never re-runs the
extraction.
"""

from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
import shapely

from app.config import get_settings
from app.exceptions import DomainError
from app.logging import get_logger
from app.ml.croptype import dataset
from app.ml.croptype import geometry as crop_geometry

logger = get_logger(__name__)


@dataclass(frozen=True)
class CropTypeWindow:
    """The Rabi season the model reads (1 September -> 30 April)."""

    start: date
    end: date
    step_days: int = 10

    @property
    def n_periods(self) -> int:
        """Number of whole ten-day periods in the window (24 for a full Rabi)."""
        return (self.end - self.start).days // self.step_days


def resolve_season_window(end_date: date | None = None) -> CropTypeWindow:
    """The Rabi window (1 Sep -> 30 Apr) that contains ``end_date`` (default today)."""
    if end_date is None:
        end_date = date.today()
    if end_date.month >= 9:
        start = date(end_date.year, 9, 1)
        end = date(end_date.year + 1, 4, 30)
    else:
        start = date(end_date.year - 1, 9, 1)
        end = date(end_date.year, 4, 30)
    return CropTypeWindow(start=start, end=end)


def cache_key(farm_geo_df: gpd.GeoDataFrame, window: CropTypeWindow) -> str:
    """A stable key for a field x season window, from the field's WKB + the window."""
    if len(farm_geo_df) > 1:
        geom = farm_geo_df.geometry.union_all()
    else:
        geom = farm_geo_df.geometry.iloc[0]

    digest = hashlib.sha256()
    digest.update(shapely.to_wkb(geom))
    digest.update(window.start.isoformat().encode("utf-8"))
    digest.update(window.end.isoformat().encode("utf-8"))
    digest.update(str(window.step_days).encode("utf-8"))
    return digest.hexdigest()[:32]


def _extract_long(samples: gpd.GeoDataFrame, cfg: dict[str, Any], out_csv: Path) -> pd.DataFrame:
    """Run the Earth Engine extraction into ``out_csv`` and return the long table."""
    from app.ml.croptype import gee_extract

    gee_extract.initialize(cfg["gee"]["project"])
    return gee_extract.extract(samples, cfg, out_csv, level="field")


def build_field_table(farm_geo_df: gpd.GeoDataFrame, window: CropTypeWindow) -> pd.DataFrame:
    """Build the model input table for a farm polygon over ``window``.

    Cached on disk (keyed by the field geometry and window); a cached table is
    returned without touching Earth Engine.
    """
    started = time.perf_counter()
    settings = get_settings()

    if settings.crop_type_source.lower() != "gee":
        raise DomainError(
            "Crop-type STAC extraction is not implemented yet.",
            details={"setting": "CROP_TYPE_SOURCE", "value": settings.crop_type_source},
        )

    project = settings.crop_type_gee_project or settings.ee_project_id
    if not project:
        raise DomainError(
            "Earth Engine project is not configured for crop-type extraction.",
            details={"settings": ["CROP_TYPE_GEE_PROJECT", "EE_PROJECT_ID"]},
        )

    key = cache_key(farm_geo_df, window)

    cache_dir = Path(settings.crop_type_cache_dir)
    if not cache_dir.is_absolute():
        cache_dir = Path(__file__).resolve().parents[2] / cache_dir
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_path = cache_dir / f"{key}.csv"

    if cache_path.exists():
        logger.info("crop_type_features_cache_hit", extra={"key": key})
        return pd.read_csv(cache_path)

    farm_geometry = farm_geo_df.geometry.union_all()
    fields = gpd.GeoDataFrame(
        {"field_id": ["F000001"]}, geometry=[farm_geometry], crs="EPSG:4326"
    )
    samples = crop_geometry.polygon_samples(
        fields, inner_buffer_m=10, mode="inner", min_square_half_m=5.0
    )

    cfg: dict[str, Any] = {
        "season_window": {
            "start": window.start.isoformat(),
            "end": window.end.isoformat(),
            "step_days": window.step_days,
        },
        "gee": {
            "project": project,
            "scale": 10,
            "chunk_size": 50,
            "workers": 1,
            "cloud_score_threshold": 0.60,
            "s1_orbit_pass": "DESCENDING",
        },
    }

    try:
        long = _extract_long(samples, cfg, cache_dir / f"{key}.long.csv")
    except DomainError:
        raise
    except Exception as exc:  # noqa: BLE001 - one clear error for any GEE failure
        logger.warning(
            "crop_type_features_extract_failed", extra={"error": str(exc)[:300]}
        )
        raise DomainError(
            "Could not build the crop-type time series from Earth Engine.",
            details={"error": str(exc)[:300]},
        ) from exc

    wide, _ = dataset.to_wide(dataset.gap_fill(long, max_missing_frac=1.0))
    wide.to_csv(cache_path, index=False)

    logger.info(
        "crop_type_features_built",
        extra={
            "duration_ms": round((time.perf_counter() - started) * 1000, 1),
            "n_rows": len(wide),
            "key": key,
        },
    )
    return wide
