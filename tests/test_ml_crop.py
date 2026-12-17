"""Tests for the ML crop-type ensemble endpoints. No real model load, no network."""
from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import ml_crop_service as service
from app.services.ml_crop_service import MlCropError

AUTH = {"Authorization": "Bearer valid-test-token"}
PHENOLOGY = ["ph_ndvi_max", "ph_ndvi_min", "ph_ndvi_amp", "ph_t_peak", "ph_ndvi_auc",
             "ph_greenup_rate", "ph_senescence_rate", "ph_t_greenup", "ph_t_senescence",
             "ph_season_len", "ph_vh_mean", "ph_vh_std"]
FIELD_COLS = [f"{f}_t{t:02d}" for f in service.FEATURES for t in range(24)] + PHENOLOGY


class FakeFieldModel:
    """predict_proba stub: favours Wheat when mean NDVI is high, else Gram."""

    def predict_proba(self, frame):
        ndvi = frame[[c for c in frame.columns if c.startswith("NDVI_t")]].to_numpy(dtype=float)
        out = np.full((len(frame), len(service.CLASSES_FALLBACK)), 0.05)
        wheat = service.CLASSES_FALLBACK.index("Wheat")
        gram = service.CLASSES_FALLBACK.index("Gram")
        high = np.nanmean(ndvi, axis=1) > 0.5
        out[high, wheat] = 0.9
        out[~high, gram] = 0.9
        return out / out.sum(axis=1, keepdims=True)


@pytest.fixture()
def fake_bundle(monkeypatch: pytest.MonkeyPatch):
    bundle = {
        "field_model": FakeFieldModel(),
        "field_cols": FIELD_COLS,
        "cnn": None, "pxgb": None,
        "classes": list(service.CLASSES_FALLBACK),
        "pixel_bands": list(service.PIXEL_BANDS),
        "metrics": {},
    }
    monkeypatch.setattr(service, "_bundle", bundle)
    monkeypatch.setattr(service, "_bundle_kind", "fake")
    # Deterministic regardless of any startup warm-up thread.
    monkeypatch.setattr(service, "load_bundle", lambda: bundle)
    return bundle


def _series(ndvi_level: float) -> dict:
    curve = [round(ndvi_level + 0.2 * np.sin(t / 3), 3) for t in range(24)]
    series = {f: [0.1] * 24 for f in service.FEATURES}
    series["NDVI"] = curve
    series["VV"] = [-12.0] * 24
    series["VH"] = [-18.0] * 24
    return series


def test_ml_meta(fake_bundle) -> None:
    with TestClient(app) as client:
        response = client.get("/api/v1/ml/meta", headers=AUTH)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["classes"] == service.CLASSES_FALLBACK
    assert data["seasonWindow"]["periods"] == 24
    assert data["status"]["loadedKind"] == "fake"


def test_ml_predict_json_mocked(fake_bundle) -> None:
    payload = {"fields": [
        {"field_id": "F1", "series": _series(0.8)},
        {"field_id": "F2", "series": _series(0.2)},
    ]}
    with TestClient(app) as client:
        response = client.post("/api/v1/ml/predict", headers=AUTH, json=payload)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["membersUsed"] == ["field"]
    preds = {p["field_id"]: p for p in data["predictions"]}
    assert preds["F1"]["predicted"] == "Wheat"
    assert preds["F2"]["predicted"] == "Gram"
    assert preds["F1"]["top"][0]["crop"] == "Wheat"
    assert 0 < preds["F1"]["confidence"] <= 1


def test_ml_predict_json_bad_series_length(fake_bundle) -> None:
    bad = _series(0.5)
    bad["NDVI"] = bad["NDVI"][:10]
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/predict", headers=AUTH,
            json={"fields": [{"field_id": "F1", "series": bad}]},
        )
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "ML_BAD_INPUT"


def test_ml_predict_upload_csv_mocked(fake_bundle) -> None:
    rows = []
    for fid, level in (("F1", 0.8), ("F2", 0.2)):
        s = _series(level)
        for t in range(24):
            rows.append({"field_id": fid, "sample_mode": "polygon", "t": t,
                         **{f: s[f][t] for f in service.FEATURES}})
    csv_bytes = pd.DataFrame(rows).to_csv(index=False).encode()
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/predict-upload", headers=AUTH,
            files={"file": ("sig.csv", csv_bytes, "text/csv")},
        )
    assert response.status_code == 200, response.text
    preds = {p["field_id"]: p for p in response.json()["predictions"]}
    assert preds["F1"]["predicted"] == "Wheat"
    assert preds["F2"]["predicted"] == "Gram"


def test_ml_model_missing_returns_503(monkeypatch: pytest.MonkeyPatch) -> None:
    def _boom():
        raise MlCropError(503, "ML_MODEL_UNAVAILABLE", "model could not be loaded", "stub")

    monkeypatch.setattr(service, "load_bundle", _boom)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/predict", headers=AUTH,
            json={"fields": [{"field_id": "F1", "series": _series(0.5)}]},
        )
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "ML_MODEL_UNAVAILABLE"


def test_ml_report_data_aggregates() -> None:
    rep = service.report_data(limit_predictions=0)
    t = rep["testSet"]
    assert t["nFields"] == 1604
    assert t["accuracy"] == pytest.approx(0.6297, abs=0.001)
    assert len(t["perClass"]) == 10
    assert sum(sum(row) for row in t["confusionMatrix"]) == 1604
    assert t["byConfidence"]["0.8"]["accuracy"] == pytest.approx(0.8331, abs=0.001)
    assert len(rep["signatures"]["ndviByCrop"]) == 10


def test_norm_pix_reorders_numpy_bands() -> None:
    # EE/npz pixel bands arrive as a numpy array (truthiness-check regression).
    X = np.arange(2 * 24 * 14, dtype=np.float32).reshape(2, 24, 14)
    rev = list(reversed(service.PIXEL_BANDS))
    pix = service._norm_pix(
        {"X": X, "field_id": np.array(["F1", "F1"]), "bands": np.array(rev)},
        service.PIXEL_BANDS,
    )
    assert pix is not None and pix["X"].shape == (2, 24, 14)
    assert pix["X"][0, 0, 0] == X[0, 0, -1]  # first band after reorder = original last (VH)
