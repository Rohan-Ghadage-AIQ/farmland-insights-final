"""Tests for POST /api/v1/crop-type.

The feature extraction (Earth Engine / satellite I/O) is monkeypatched; the real
trained model still runs, so these tests cover the full request -> prediction ->
response contract without touching the network.
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.utils.payloads import SAMPLE_FARM_ANALYSIS_REQUEST

ARTIFACT_DIR = Path(__file__).resolve().parents[1] / "app" / "ml" / "artifacts" / "crop_type" / "v1"


def _synthetic_field_table() -> pd.DataFrame:
    metadata = json.loads((ARTIFACT_DIR / "metadata.json").read_text(encoding="utf-8"))
    return pd.DataFrame([{column: 0.0 for column in metadata["field_cols"]}])


def _payload(**overrides: object) -> dict:
    body = {"farm_geojson": SAMPLE_FARM_ANALYSIS_REQUEST["farm_geojson"]}
    body.update(overrides)
    return body


def test_crop_type_returns_prediction(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.endpoints import crop_type as endpoint

    monkeypatch.setattr(endpoint, "build_field_table", lambda farm, window: _synthetic_field_table())

    with TestClient(app) as client:
        response = client.post("/api/v1/crop-type", json=_payload(end_date="2027-01-15"))

    assert response.status_code == 200, response.text
    body = response.json()["crop_type"]
    assert body["predicted_crop"]
    assert body["model_version"] == "1"
    assert len(body["probabilities"]) == 10
    probabilities = [row["probability"] for row in body["probabilities"]]
    assert probabilities == sorted(probabilities, reverse=True)
    assert body["confidence"] == pytest.approx(probabilities[0])
    assert sum(probabilities) == pytest.approx(1.0, abs=1e-3)
    assert body["reasons"] == []
    assert body["season_window_start"] == "2026-09-01"
    assert body["season_window_end"] == "2027-04-30"
    assert len(body["field_key"]) == 16


def test_crop_type_uses_requested_season_window(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.endpoints import crop_type as endpoint
    from app.services.crop_type_features import CropTypeWindow

    captured: dict[str, date] = {}

    def fake_build(farm, window):
        captured["start"] = window.start
        captured["end"] = window.end
        return _synthetic_field_table()

    monkeypatch.setattr(endpoint, "build_field_table", fake_build)
    monkeypatch.setattr(
        endpoint,
        "resolve_season_window",
        lambda end_date: CropTypeWindow(start=date(2025, 9, 1), end=date(2026, 4, 30)),
    )

    with TestClient(app) as client:
        response = client.post("/api/v1/crop-type", json=_payload(end_date="2026-02-01"))

    assert response.status_code == 200, response.text
    assert captured == {"start": date(2025, 9, 1), "end": date(2026, 4, 30)}


def test_crop_type_returns_domain_error_when_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.endpoints import crop_type as endpoint

    monkeypatch.setattr(endpoint, "model_available", lambda: False)

    with TestClient(app) as client:
        response = client.post("/api/v1/crop-type", json=_payload())

    assert response.status_code == 400
    assert response.json()["detail"] == "Crop-type classification is not available."


def test_crop_type_rejects_missing_bearer_token(without_auth_override: None) -> None:
    with TestClient(app) as client:
        response = client.post("/api/v1/crop-type", json=_payload())

    assert response.status_code == 401
