"""Tests for the server-side PDF report endpoint (POST /ml/report-pdf).

No model load and no GEE: the endpoint purely renders the supplied cluster
result dict plus the captured map PNG. ``load_bundle`` is monkeypatched to
raise so any accidental model load fails the test.
"""
from __future__ import annotations

import base64

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import index_heatmaps
from app.services import ml_crop_service as service
from app.services.index_heatmaps import colormap_lut, normalize_index
from app.services.report_pdf import build_report_pdf

AUTH = {"Authorization": "Bearer valid-test-token"}

# 1x1 transparent PNG.
PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8"
    "AAAAASUVORK5CYII="
)
PNG_DATA_URL = f"data:image/png;base64,{PNG_B64}"

_INDEX_KEYS = [
    "NDVI_mean", "NDVI_peak", "EVI_mean", "EVI_peak",
    "NDMI_mean", "NDMI_peak", "NDRE_mean", "NDRE_peak",
    "SAVI_mean", "SAVI_peak", "GNDVI_mean", "GNDVI_peak",
    "VV_mean", "VV_peak", "VH_mean", "VH_peak",
    "VH_VV_mean", "VH_VV_peak", "RVI_mean", "RVI_peak",
]


@pytest.fixture(autouse=True)
def _no_model_load(monkeypatch: pytest.MonkeyPatch):
    def _boom():
        raise AssertionError("report-pdf must not load the ML model bundle")

    monkeypatch.setattr(service, "load_bundle", _boom)
    yield


def _indices(**overrides) -> dict:
    base = {key: 0.5 for key in _INDEX_KEYS}
    base.update(
        {
            "NDVI_mean": 0.512,
            "NDVI_peak": 0.734,
            "VV_mean": -12.0,
            "VV_peak": -11.25,
            "VH_mean": -18.5,
            "VH_VV_mean": 0.5,
            "RVI_peak": None,  # nulls must render as an em dash, not crash
        }
    )
    base.update(overrides)
    return base


def _result() -> dict:
    return {
        "seasonWindow": {"start": "2025-09-01", "end": "2026-04-30", "periods": 24},
        "membersUsed": ["field"],
        "modelKind": "field",
        "clusters": [
            {
                "id": "A", "crop": "Gram", "color": "#7aa7d9", "farms": 3,
                "areaHa": 12.5, "agreementShare": 1.0, "meanConfidence": 0.9,
                "indices": _indices(),
            },
            {
                "id": "B", "crop": "Wheat", "color": "#7ac74f", "farms": 3,
                "areaHa": 7.25, "agreementShare": 0.6667, "meanConfidence": 0.82,
                "indices": _indices(NDVI_mean=0.213, NDVI_peak=0.31, NDMI_mean=None),
            },
        ],
        "predictions": [
            {"field_id": "F1", "predicted": "Gram", "confidence": 0.9,
             "cluster": "A", "clusterCrop": "Gram", "color": "#7aa7d9",
             "cropColor": "#7ac74f", "top": [{"crop": "Gram", "prob": 0.9}]},
            {"field_id": "F2", "predicted": "Gram", "confidence": 0.88,
             "cluster": "A", "clusterCrop": "Gram", "color": "#7aa7d9",
             "cropColor": "#7ac74f", "top": [{"crop": "Gram", "prob": 0.88}]},
            {"field_id": "F3", "predicted": "Wheat", "confidence": 0.81,
             "cluster": "B", "clusterCrop": "Wheat", "color": "#7ac74f",
             "cropColor": "#f2d13c", "top": [{"crop": "Wheat", "prob": 0.81}]},
            {"field_id": "F4", "predicted": "Wheat", "confidence": 0.7,
             "cluster": "B", "clusterCrop": "Wheat", "color": "#7ac74f",
             "cropColor": "#f2d13c", "top": [{"crop": "Wheat", "prob": 0.7}]},
        ],
        "geojson": {"type": "FeatureCollection", "features": []},
    }


def _assert_pdf(response) -> bytes:
    assert response.status_code == 200, response.text[:500]
    assert response.headers["content-type"].startswith("application/pdf")
    assert 'filename="farmland-ml-report.pdf"' in response.headers.get(
        "content-disposition", "")
    content = response.content
    assert content[:4] == b"%PDF", content[:20]
    assert len(content) > 2000, len(content)
    return content


def test_report_pdf_with_map_image() -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf", headers=AUTH,
            json={"result": _result(), "mapImage": PNG_DATA_URL},
        )
    _assert_pdf(response)


def test_report_pdf_raw_base64_map_image() -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf", headers=AUTH,
            json={"result": _result(), "mapImage": PNG_B64},
        )
    _assert_pdf(response)


def test_report_pdf_invalid_map_image_still_generates() -> None:
    # A markup/XSS payload is not valid base64 PNG: the image is skipped
    # (with a note in the PDF) and the report still renders.
    payloads = [
        "<script>alert(1)</script>",
        "data:image/png;base64,not*valid*base64!!!",
        "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    ]
    with TestClient(app) as client:
        for bad in payloads:
            response = client.post(
                "/api/v1/ml/report-pdf", headers=AUTH,
                json={"result": _result(), "mapImage": bad},
            )
            _assert_pdf(response)


def test_report_pdf_missing_map_image_still_generates() -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf", headers=AUTH,
            json={"result": _result(), "mapImage": None},
        )
    _assert_pdf(response)


def test_report_pdf_missing_clusters_422() -> None:
    bad_bodies = [
        {"result": {"seasonWindow": {"start": "2025-09-01"}}, "mapImage": None},
        {"result": None, "mapImage": None},
        {"result": "not-a-dict", "mapImage": PNG_DATA_URL},
        {"result": {"clusters": "not-a-list"}, "mapImage": None},
        {"mapImage": PNG_DATA_URL},
    ]
    with TestClient(app) as client:
        for body in bad_bodies:
            response = client.post("/api/v1/ml/report-pdf", headers=AUTH, json=body)
            assert response.status_code == 422, (body, response.text[:300])
            assert response.json()["detail"]["code"] == "ML_BAD_INPUT"


def test_report_pdf_requires_auth(without_auth_override) -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf",
            json={"result": _result(), "mapImage": PNG_DATA_URL},
        )
    assert response.status_code in (401, 403)


def test_build_report_pdf_direct_and_extra_index_key() -> None:
    result = _result()
    # Extra index keys beyond the canonical 20 are included, not dropped.
    result["clusters"][0]["indices"]["EXTRA_mean"] = 1.234
    result["clusters"][1]["indices"]["EXTRA_mean"] = None
    pdf = build_report_pdf(result, PNG_DATA_URL, generated_at="18 December 2026")
    assert pdf[:4] == b"%PDF"
    assert len(pdf) > 2000
    # No predictions -> legend falls back to clusters; still renders.
    result["predictions"] = []
    pdf = build_report_pdf(result, None)
    assert pdf[:4] == b"%PDF"
    assert len(pdf) > 2000


# ------------------------------------------------------- index heatmaps (pure)
def test_colormap_lut_stops_and_interpolation() -> None:
    lut = colormap_lut()
    assert lut.shape == (256, 3)
    assert lut.dtype == np.uint8
    assert tuple(lut[0]) == (165, 0, 38)
    assert tuple(lut[-1]) == (26, 152, 80)
    # n=5 lands exactly on the five stops, in increasing stop order.
    stops = colormap_lut(5)
    assert [tuple(row) for row in stops] == [
        (165, 0, 38), (244, 109, 67), (254, 224, 139), (217, 239, 143), (26, 152, 80),
    ]
    # Each segment channel stays between its stop endpoints (interp).
    seg = colormap_lut(256)[64:128].astype(int)  # 0.25..0.5 segment
    start, end = np.array((244, 109, 67)), np.array((254, 224, 139))
    assert np.all(seg >= np.minimum(start, end)) and np.all(seg <= np.maximum(start, end))


def test_normalize_index_percentile_clip_and_mask_stats() -> None:
    values = np.array([[0.0, 50.0, 100.0], [200.0, 25.0, np.nan]])
    mask = np.array([[True, True, True], [True, True, True]])
    normalized, vmin, vmax, mean = normalize_index(values, mask)
    in_mask = np.array([0.0, 50.0, 100.0, 200.0, 25.0])  # NaN excluded
    assert vmin == pytest.approx(float(np.percentile(in_mask, 2)))
    assert vmax == pytest.approx(float(np.percentile(in_mask, 98)))
    assert mean == pytest.approx(float(in_mask.mean()))
    assert normalized[1, 0] == pytest.approx(1.0)  # 200 above the 98th pct -> clipped
    assert normalized[0, 0] == pytest.approx(0.0)  # 0 below the 2nd pct -> clipped
    assert normalized[1, 2] == 0.0  # non-finite inside mask -> 0
    # Outside-mask pixels are 0 and excluded from the stats.
    mask2 = mask.copy()
    mask2[1, 0] = False  # drop the 200 outlier
    normalized2, vmin2, vmax2, mean2 = normalize_index(values, mask2)
    assert normalized2[1, 0] == 0.0
    assert mean2 == pytest.approx(float(np.mean([0.0, 50.0, 100.0, 25.0])))
    assert vmax2 == pytest.approx(float(np.percentile([0.0, 50.0, 100.0, 25.0], 98)))
    # Constant in-mask values: vmin == vmax == mean, normalised stays 0.
    norm3, vmin3, vmax3, mean3 = normalize_index(
        np.full((2, 2), 7.5), np.ones((2, 2), dtype=bool))
    assert (vmin3, vmax3, mean3) == (7.5, 7.5, 7.5)
    assert np.all(norm3 == 0.0)


def _fake_geojson() -> dict:
    return {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"field_id": "F1"},
             "geometry": {"type": "Polygon", "coordinates": [[
                 [72.0, 22.0], [72.01, 22.0], [72.01, 22.01], [72.0, 22.01], [72.0, 22.0],
             ]]}},
        ],
    }


def _fake_heatmaps() -> list[dict]:
    return [{"index": "NDVI", "png": base64.b64decode(PNG_B64),
             "vmin": 0.1, "vmax": 0.9, "mean": 0.5}]


def test_report_pdf_with_geojson_calls_heatmap_service(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple] = []

    def fake_heatmaps(geojson, season_start, season_end):
        calls.append((geojson, season_start, season_end))
        return _fake_heatmaps()

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", fake_heatmaps)
    result = _result()
    result["seasonWindow"] = {"start": "2025-10-01", "end": "2026-03-31", "periods": 18}
    geojson = _fake_geojson()
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf", headers=AUTH,
            json={"result": result, "mapImage": PNG_DATA_URL, "geojson": geojson},
        )
    _assert_pdf(response)
    # Called once with the uploaded geojson and the season from result.
    assert calls == [(geojson, "2025-10-01", "2026-03-31")]


def test_report_pdf_heatmap_failure_is_fail_soft(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_args):
        raise service.MlCropError(503, "ML_GEE_UNAVAILABLE", "GEE unavailable")

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", boom)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf", headers=AUTH,
            json={"result": _result(), "mapImage": PNG_DATA_URL, "geojson": _fake_geojson()},
        )
    _assert_pdf(response)


def test_report_pdf_include_heatmaps_false_skips_service(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_args):  # pragma: no cover - must not be called
        raise AssertionError("heatmap service must not be called when includeHeatmaps=False")

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", boom)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf", headers=AUTH,
            json={"result": _result(), "mapImage": PNG_DATA_URL,
                  "geojson": _fake_geojson(), "includeHeatmaps": False},
        )
    _assert_pdf(response)


def test_build_report_pdf_with_heatmaps_direct() -> None:
    base = build_report_pdf(_result(), PNG_DATA_URL, generated_at="18 December 2026")
    with_hm = build_report_pdf(
        _result(), PNG_DATA_URL, generated_at="18 December 2026",
        heatmaps=_fake_heatmaps())
    assert with_hm[:4] == b"%PDF"
    assert len(with_hm) > len(base)
    # None/empty heatmaps keep the 2-page output size stable.
    assert len(build_report_pdf(_result(), PNG_DATA_URL, generated_at="18 December 2026")) == len(base)
    assert len(build_report_pdf(_result(), PNG_DATA_URL, generated_at="18 December 2026",
                                heatmaps=[])) == len(base)
