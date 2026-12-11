"""
The /analyze wiring of the new data parts (RSM, picture layers, terrain, NDVI anomaly).

The service modules are replaced by fakes, so these tests check only what the endpoint does with their
results: merging per-cell numbers before scoring, passing the right inputs, returning layers and notes,
surviving a failing part, and skipping everything on the frozen Earth Engine provider.
"""

from __future__ import annotations

import copy
import sys
import types
from dataclasses import dataclass
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from app.api.endpoints import analysis
from app.dataclasses import SarFetchResult
from app.main import app
from app.models.responses import HistoryInfo, ImageLayer, RadarInfo, TerrainInfo
from app.services.imagery import SatelliteAcquisitions
from app.utils.payloads import SAMPLE_FARM_ANALYSIS_REQUEST

AUTH = {"Authorization": "Bearer valid-test-token"}
ACQUISITIONS = SatelliteAcquisitions(
    optical={date(2026, 4, 3): 2.0}, radar=frozenset({date(2026, 4, 6)})
)
LAYER = ImageLayer(
    id="rgb", date=date(2026, 4, 3), bounds=(77.0, 28.0, 77.1, 28.1), width=2, height=2, png_base64="AAAA"
)


@dataclass(frozen=True)
class _Result:
    metrics_by_grid_id: dict
    info: object = None
    layers: list | None = None


def _payload(**changes: object) -> dict:
    payload = copy.deepcopy(SAMPLE_FARM_ANALYSIS_REQUEST)
    payload.update(changes)
    return payload


def _install_fakes(monkeypatch: pytest.MonkeyPatch, *, rsm=None, rgb=None, terrain=None, anomaly=None) -> dict:
    """Put fake service modules in place and return the mocks so tests can inspect the calls."""

    mocks = {
        "rsm": rsm
        or AsyncMock(
            return_value=_Result(
                {1: {"rsm": 0.21}}, RadarInfo(date=date(2026, 4, 6), orbit=136, reference_passes=56,
                                              reference_months=24, confidence="normal")
            )
        ),
        "rgb": rgb or AsyncMock(return_value=[LAYER]),
        "terrain": terrain
        or AsyncMock(
            return_value=_Result(
                {},
                TerrainInfo(field_area_ha=0.14, min_field_area_ha=1.0, per_cell_available=False, note="small"),
                [LAYER.model_copy(update={"id": "dem", "date": None})],
            )
        ),
        "anomaly": anomaly
        or AsyncMock(
            return_value=_Result(
                {1: {"ndvi_anomaly": -0.08, "ndvi_anomaly_z": -1.2}},
                HistoryInfo(status="ready", years_used=3, observations=14, window_days=15),
            )
        ),
    }
    for module_name, function_name, key in (
        ("app.services.radar_soil_moisture", "fetch_radar_soil_moisture", "rsm"),
        ("app.services.layers", "fetch_rgb_layers", "rgb"),
        ("app.services.terrain_service", "fetch_terrain", "terrain"),
        ("app.services.ndvi_history_service", "get_anomaly", "anomaly"),
    ):
        module = types.ModuleType(module_name)
        setattr(module, function_name, mocks[key])
        monkeypatch.setitem(sys.modules, module_name, module)
    return mocks


def _stub_the_rest(monkeypatch: pytest.MonkeyPatch, provider: str) -> AsyncMock:
    monkeypatch.setattr(analysis, "get_settings", lambda: SimpleNamespace(satellite_provider=provider))
    monkeypatch.setattr(analysis, "list_satellite_acquisitions", AsyncMock(return_value=ACQUISITIONS))
    satellite = AsyncMock(
        return_value=(
            {1: {"ndvi": 0.5, "msavi2": 0.3}},
            SarFetchResult(metrics_by_grid_id={}, effective_start_date=None, rolled_back_days=0),
        )
    )
    monkeypatch.setattr(analysis, "fetch_satellite_metrics", satellite)
    monkeypatch.setattr(analysis, "fetch_weather_telemetry", AsyncMock(return_value=({"t2m": 24.0}, {})))
    monkeypatch.setattr(analysis, "fetch_weather_climatology", AsyncMock(return_value=None))
    return satellite


def _analyze(**changes: object):
    with TestClient(app) as client:
        return client.post("/api/v1/analyze", headers=AUTH, json=_payload(image_date="2026-04-03", **changes))


def test_new_data_parts_are_merged_and_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_the_rest(monkeypatch, "stac")
    mocks = _install_fakes(monkeypatch)

    response = _analyze()

    assert response.status_code == 200, response.text
    body = response.json()
    raw = body["features"][0]["properties"]["raw_metrics"]
    assert raw["rsm"] == pytest.approx(0.21)
    assert raw["ndvi_anomaly"] == pytest.approx(-0.08)
    assert raw["ndvi_anomaly_z"] == pytest.approx(-1.2)
    assert raw["msavi2"] == pytest.approx(0.3)  # from the satellite fetch, passed through untouched
    assert [layer["id"] for layer in body["layers"]] == ["rgb", "dem"]
    assert body["radar"]["confidence"] == "normal" and body["radar"]["orbit"] == 136
    assert body["history"]["status"] == "ready"
    assert body["terrain"]["per_cell_available"] is False

    # The parts got the right inputs: the chosen passes, the period end and the cells' NDVI.
    rsm_kwargs = mocks["rsm"].await_args.kwargs
    assert rsm_kwargs["radar_date"] == date(2026, 4, 6)
    assert rsm_kwargs["end_date"] == date(2026, 4, 18)
    assert rsm_kwargs["ndvi_by_grid"] == {1: 0.5}
    assert mocks["rgb"].await_args.kwargs["optical_date"] == date(2026, 4, 3)
    assert mocks["anomaly"].await_args.kwargs["optical_date"] == date(2026, 4, 3)
    assert mocks["anomaly"].await_args.kwargs["ndvi_by_grid"] == {1: 0.5}


def test_a_failing_part_does_not_sink_the_analysis(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_the_rest(monkeypatch, "stac")
    _install_fakes(
        monkeypatch,
        rsm=AsyncMock(side_effect=RuntimeError("radar down")),
        rgb=AsyncMock(side_effect=RuntimeError("no image")),
    )

    response = _analyze()

    assert response.status_code == 200, response.text
    body = response.json()
    raw = body["features"][0]["properties"]["raw_metrics"]
    assert "rsm" not in raw
    assert raw["ndvi_anomaly"] == pytest.approx(-0.08)  # the other parts still arrive
    assert [layer["id"] for layer in body["layers"]] == ["dem"]
    assert body["radar"]["confidence"] == "unavailable"


def test_earth_engine_provider_skips_every_new_part(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_the_rest(monkeypatch, "gee")
    mocks = _install_fakes(monkeypatch)

    response = _analyze()

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["layers"] == []
    assert body["history"] is None and body["terrain"] is None
    assert body["radar"]["confidence"] == "unavailable"
    assert "Planetary Computer" in body["radar"]["reasons"][0]
    assert "rsm" not in body["features"][0]["properties"]["raw_metrics"]
    for mock in mocks.values():
        mock.assert_not_awaited()


def _fake_field_table():
    """One row of the 540 columns the trained model expects."""

    import pandas as pd

    from app.services.crop_type_service import load_bundle

    columns = load_bundle().metadata["field_cols"]
    return pd.DataFrame([{column: 0.0 for column in columns}])


def test_crop_type_is_off_unless_requested(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_the_rest(monkeypatch, "stac")
    _install_fakes(monkeypatch)

    from app.services import crop_type_features

    calls: list[int] = []

    def spy(*_args, **_kwargs):
        calls.append(1)
        return _fake_field_table()

    monkeypatch.setattr(crop_type_features, "build_field_table", spy)

    response = _analyze()

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["crop_type"] is None
    assert body["crop_type_reason"] is None
    assert calls == []  # no extraction without the flag


def test_crop_type_is_added_when_requested(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_the_rest(monkeypatch, "stac")
    _install_fakes(monkeypatch)

    from app.services import crop_type_features

    seen: dict[str, object] = {}

    def fake_build(farm, window):
        seen["window"] = (window.start, window.end)
        return _fake_field_table()

    monkeypatch.setattr(crop_type_features, "build_field_table", fake_build)

    response = _analyze(include_crop_type=True)

    assert response.status_code == 200, response.text
    body = response.json()
    crop = body["crop_type"]
    assert crop is not None, body.get("crop_type_reason")
    assert crop["predicted_crop"]
    assert 0.0 <= crop["confidence"] <= 1.0
    assert len(crop["probabilities"]) == 10
    assert crop["model_version"] == "1"
    assert body["crop_type_reason"] is None
    # The analysis ends 2026-04-18, so the Rabi window is the one that contains it.
    assert seen["window"] == (date(2025, 9, 1), date(2026, 4, 30))
    assert crop["season_window_start"] == "2025-09-01"
    assert crop["season_window_end"] == "2026-04-30"


def test_crop_type_works_on_the_earth_engine_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    """Crop type is independent of the analysis provider: it always extracts via Earth Engine."""

    _stub_the_rest(monkeypatch, "gee")
    _install_fakes(monkeypatch)

    from app.services import crop_type_features

    monkeypatch.setattr(crop_type_features, "build_field_table", lambda farm, window: _fake_field_table())

    response = _analyze(include_crop_type=True)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["layers"] == []  # the other new parts stay off on GEE
    assert body["crop_type"] is not None


def test_a_failing_crop_type_does_not_sink_the_analysis(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_the_rest(monkeypatch, "stac")
    _install_fakes(monkeypatch)

    from app.services import crop_type_features

    def boom(*_args, **_kwargs):
        raise RuntimeError("earth engine down")

    monkeypatch.setattr(crop_type_features, "build_field_table", boom)

    response = _analyze(include_crop_type=True)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["crop_type"] is None
    assert "earth engine down" in body["crop_type_reason"]
    assert body["history"]["status"] == "ready"  # the rest still arrives
