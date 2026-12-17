from __future__ import annotations

import copy
from unittest.mock import AsyncMock

import geopandas as gpd
import pytest
from fastapi.testclient import TestClient

from app.api.endpoints import forecast as forecast_endpoint
from app.exceptions import DomainError
from app.main import app
from app.models.forecast import ForecastResponse
from app.services import forecast_service
from app.utils.payloads import SAMPLE_FARM_ANALYSIS_REQUEST
from tests.helpers.forecast_helpers import NOW_AT_LOCAL_MIDNIGHT, make_payload

AUTH = {"Authorization": "Bearer valid-test-token"}
BODY = {"farm_geojson": copy.deepcopy(SAMPLE_FARM_ANALYSIS_REQUEST["farm_geojson"])}


def test_forecast_returns_the_response_built_from_the_farm(monkeypatch: pytest.MonkeyPatch) -> None:
    # Only the Open-Meteo call and the clock are replaced; parsing, rules and the response model all run.
    monkeypatch.setattr(forecast_service, "_fetch_forecast_payload", AsyncMock(return_value=make_payload()))
    real_assemble = forecast_service.assemble_forecast
    monkeypatch.setattr(
        forecast_service,
        "assemble_forecast",
        lambda payload, **kwargs: real_assemble(payload, **{**kwargs, "now": NOW_AT_LOCAL_MIDNIGHT}),
    )

    with TestClient(app) as client:
        response = client.post("/api/v1/forecast", headers=AUTH, json=BODY)

    assert response.status_code == 200
    data = response.json()
    assert len(data["forecast"]) == 7 and len(data["past"]) == 5
    assert data["forecast"][0]["date"] == "2026-11-26"
    assert data["timezone"] == "Asia/Kolkata"
    assert data["rules"]["hold_irrigation_rain_mm"] == 10
    assert {a["rule"] for a in data["advice"]} >= {"irrigation_window", "spray_window"}
    assert data["spray_windows"][0] == {"date": "2026-11-26", "start_hour": 6, "end_hour": 19}
    # Centroid of the sample box (77.10 to 77.11 E, 28.60 to 28.61 N).
    assert data["latitude"] == pytest.approx(28.605)
    assert data["longitude"] == pytest.approx(77.105)


def test_forecast_passes_the_parsed_farm_to_the_service(monkeypatch: pytest.MonkeyPatch) -> None:
    stub = AsyncMock(
        return_value=ForecastResponse(latitude=1.0, longitude=2.0, timezone="UTC", generated_at=NOW_AT_LOCAL_MIDNIGHT)
    )
    monkeypatch.setattr(forecast_endpoint, "build_forecast", stub)

    with TestClient(app) as client:
        response = client.post("/api/v1/forecast", headers=AUTH, json=BODY)

    assert response.status_code == 200
    farm = stub.await_args.kwargs["farm_geo_df"]
    assert isinstance(farm, gpd.GeoDataFrame) and len(farm) == 1


def test_forecast_failure_is_shown_to_the_user(monkeypatch: pytest.MonkeyPatch) -> None:
    failing = AsyncMock(side_effect=DomainError("Open-Meteo request failed.", details={"attempts": 5}))
    monkeypatch.setattr(forecast_endpoint, "build_forecast", failing)

    with TestClient(app) as client:
        response = client.post("/api/v1/forecast", headers=AUTH, json=BODY)

    assert response.status_code == 400
    assert response.json()["detail"] == "Open-Meteo request failed."
    assert response.json()["details"] == {"attempts": 5}


def test_forecast_requires_sign_in(without_auth_override: None) -> None:
    with TestClient(app) as client:
        response = client.post("/api/v1/forecast", json=BODY)
    assert response.status_code == 401


def test_forecast_rejects_a_body_without_a_farm() -> None:
    with TestClient(app) as client:
        response = client.post("/api/v1/forecast", headers=AUTH, json={})
    assert response.status_code == 422


def test_forecast_rejects_extra_fields() -> None:
    with TestClient(app) as client:
        response = client.post("/api/v1/forecast", headers=AUTH, json={**BODY, "days": 3})
    assert response.status_code == 422
