"""Shared pieces for the NDVI history tests: a SQLite database, seeded rows and a small test field."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from types import SimpleNamespace

import geopandas as gpd
import pytest
from shapely.geometry import Polygon

from app import worker
from app.config import get_settings
from app.db.models import FieldNdviHistory
from app.db.session import session_scope
from app.services import ndvi_history_service as service

FIELD_COORDS = [(74.5340, 17.4880), (74.5345, 17.4880), (74.5345, 17.4885), (74.5340, 17.4885), (74.5340, 17.4880)]


def field_frame(coords=FIELD_COORDS) -> gpd.GeoDataFrame:
    """A one-feature GeoDataFrame like the grid the analysis passes (EPSG:4326, grid_id + geometry)."""
    return gpd.GeoDataFrame({"grid_id": [1]}, geometry=[Polygon(coords)], crs="EPSG:4326")


def configure_database(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, **overrides) -> str:
    """Point the history code at a fresh SQLite file; extra keyword arguments override settings."""
    uri = f"sqlite:///{(tmp_path / 'history.db').as_posix()}"
    settings = get_settings().model_copy(update={"database_uri": uri, **overrides})
    monkeypatch.setattr(service, "get_settings", lambda: settings)
    monkeypatch.setattr(worker, "get_settings", lambda: settings)
    return uri


def no_database(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings().model_copy(update={"database_uri": None})
    monkeypatch.setattr(service, "get_settings", lambda: settings)
    monkeypatch.setattr(worker, "get_settings", lambda: settings)


def seed(uri: str, field_key: str, rows: list[tuple[date, float]]) -> None:
    with session_scope(uri) as session:
        for day, ndvi in rows:
            session.add(
                FieldNdviHistory(
                    field_key=field_key, obs_date=day, scene_id=f"scene-{day}", ndvi_median=ndvi, clean_pixels=10
                )
            )


def fake_item(scene_id: str, day: date, cloud: float = 5.0, baseline: str = "05.11") -> SimpleNamespace:
    return SimpleNamespace(
        id=scene_id,
        datetime=None,
        properties={
            "datetime": f"{day.isoformat()}T05:30:00Z",
            "eo:cloud_cover": cloud,
            "s2:processing_baseline": baseline,
        },
        assets={},
    )
