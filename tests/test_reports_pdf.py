"""Tests for POST /reports/render-pdf, html_pdf browser discovery, and
POST /ml/heatmaps.

No real browser and no GEE: ``html_pdf.render_html_to_pdf`` and
``index_heatmaps.heatmap_pngs`` are monkeypatched (via the module
objects, exactly as the endpoints call them).
"""
from __future__ import annotations

import base64

import pytest
from fastapi.testclient import TestClient

from app.api.endpoints import ml_crop as ml_crop_endpoint
from app.api.endpoints import reports as reports_endpoint
from app.main import app
from app.services import html_pdf
from app.services import index_heatmaps
from app.services import ml_crop_service as service

AUTH = {"Authorization": "Bearer valid-test-token"}

# 1x1 transparent PNG.
PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8"
    "AAAAASUVORK5CYII="
)
PNG_BYTES = base64.b64decode(PNG_B64)
PNG_DATA_URL = f"data:image/png;base64,{PNG_B64}"

HTML = "<html><head><title>Report</title></head><body><h1>Farms</h1></body></html>"


@pytest.fixture(autouse=True)
def _clear_heatmap_cache():
    ml_crop_endpoint._HEATMAP_CACHE.clear()
    yield
    ml_crop_endpoint._HEATMAP_CACHE.clear()


def _latest_season() -> tuple[str, str]:
    return service._latest_completed_rabi(service._today())


def _next_unfinished_season() -> tuple[str, str]:
    start, _end = _latest_season()
    next_start_year = int(start[:4]) + 1
    return f"{next_start_year:04d}-09-01", f"{next_start_year + 1:04d}-04-30"


def _fake_geojson(offset: float = 0.0) -> dict:
    lon = 72.0 + offset
    return {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"field_id": "F1"},
             "geometry": {"type": "Polygon", "coordinates": [[
                 [lon, 22.0], [lon + 0.01, 22.0], [lon + 0.01, 22.01],
                 [lon, 22.01], [lon, 22.0],
             ]]}},
        ],
    }


# ------------------------------------------------------- render-pdf endpoint

def test_render_pdf_success_and_filename_sanitized(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    def fake_render(html: str) -> bytes:
        seen.append(html)
        return b"%PDF-fake"

    monkeypatch.setattr(html_pdf, "render_html_to_pdf", fake_render)
    cases = [
        ("../../evil.html", "evil.pdf"),
        (r"..\..\evil.html", "evil.pdf"),
        ("my report", "my report.pdf"),
        ("already.pdf", "already.pdf"),
        ('bad"name\n.pdf', "badname.pdf"),
        ("", "farmland-report.pdf"),
        ("../..", "farmland-report.pdf"),
        (None, "farmland-report.pdf"),
    ]
    with TestClient(app) as client:
        for raw_name, expected in cases:
            body: dict = {"html": HTML}
            if raw_name is not None:
                body["filename"] = raw_name
            response = client.post(
                "/api/v1/reports/render-pdf", headers=AUTH, json=body)
            assert response.status_code == 200, (raw_name, response.text[:300])
            assert response.headers["content-type"].startswith("application/pdf")
            assert response.content == b"%PDF-fake"
            assert response.headers.get("content-disposition") == (
                f'attachment; filename="{expected}"')
    assert seen == [HTML] * len(cases)


def test_render_pdf_requires_auth(without_auth_override) -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/reports/render-pdf", json={"html": HTML})
    assert response.status_code in (401, 403)


def test_render_pdf_empty_html_422(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(_html: str) -> bytes:  # pragma: no cover - must not be called
        raise AssertionError("renderer must not run for invalid html")

    monkeypatch.setattr(html_pdf, "render_html_to_pdf", boom)
    bad_bodies = [
        {"html": ""},
        {"html": "   \n\t  "},
        {"html": 123},
        {"html": None},
        {"filename": "x.pdf"},
        {},
    ]
    with TestClient(app) as client:
        for body in bad_bodies:
            response = client.post(
                "/api/v1/reports/render-pdf", headers=AUTH, json=body)
            assert response.status_code == 422, (body, response.text[:300])
            assert response.json()["detail"]["code"] == "ML_BAD_INPUT"


def test_render_pdf_oversize_html_413(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reports_endpoint, "MAX_HTML_BYTES", 10)
    monkeypatch.setattr(
        html_pdf, "render_html_to_pdf",
        lambda _html: b"%PDF-fake")  # pragma: no cover - must not be called
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/reports/render-pdf", headers=AUTH,
            json={"html": "<html>0123456789</html>"})
    assert response.status_code == 413, response.text[:300]
    assert response.json()["detail"]["code"] == "ML_UPLOAD_TOO_LARGE"


def test_render_pdf_renderer_unavailable_503(monkeypatch: pytest.MonkeyPatch) -> None:
    failures = [
        html_pdf.PdfRenderUnavailableError(
            "PDF rendering unavailable on this server: no "
            "Chrome/Edge/Chromium browser was found."),
        html_pdf.HtmlPdfError("Headless browser failed to render PDF (exit 1): boom"),
    ]
    with TestClient(app) as client:
        for failure in failures:
            def fake(_html: str, _failure=failure) -> bytes:
                raise _failure

            monkeypatch.setattr(html_pdf, "render_html_to_pdf", fake)
            response = client.post(
                "/api/v1/reports/render-pdf", headers=AUTH, json={"html": HTML})
            assert response.status_code == 503, response.text[:300]
            detail = response.json()["detail"]
            assert detail["code"] == "PDF_RENDER_UNAVAILABLE"
            assert detail["message"]


def test_render_pdf_unexpected_error_500(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(_html: str) -> bytes:
        raise RuntimeError("boom")

    monkeypatch.setattr(html_pdf, "render_html_to_pdf", boom)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/reports/render-pdf", headers=AUTH, json={"html": HTML})
    assert response.status_code == 500, response.text[:300]
    assert response.json()["detail"]["code"] == "ML_FAILED"


# ------------------------------------------------------- browser discovery

def test_find_browser_returns_which_result(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FARMLAND_PDF_BROWSER", raising=False)
    monkeypatch.setattr(
        html_pdf.shutil, "which",
        lambda name, *args, **kwargs: "/fake/chrome" if name == "chrome" else None)
    assert html_pdf.find_browser() == "/fake/chrome"
    assert html_pdf.require_browser() == "/fake/chrome"


def test_find_browser_env_override_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FARMLAND_PDF_BROWSER", r"C:\fake\chrome.exe")
    monkeypatch.setattr(
        html_pdf.shutil, "which", lambda *args, **kwargs: None)
    assert html_pdf.find_browser() == r"C:\fake\chrome.exe"


def test_find_browser_none_and_render_raises_unavailable(
        monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FARMLAND_PDF_BROWSER", raising=False)
    monkeypatch.setattr(
        html_pdf.shutil, "which", lambda *args, **kwargs: None)
    monkeypatch.setattr(html_pdf, "_WINDOWS_BROWSER_PATHS", ())
    assert html_pdf.find_browser() is None
    with pytest.raises(html_pdf.PdfRenderUnavailableError) as excinfo:
        html_pdf.render_html_to_pdf(HTML)
    assert "no Chrome/Edge/Chromium" in str(excinfo.value)
    with pytest.raises(html_pdf.PdfRenderUnavailableError):
        html_pdf.require_browser()


def test_render_html_to_pdf_blank_html_raises_value_error() -> None:
    with pytest.raises(ValueError):
        html_pdf.render_html_to_pdf("   ")


# ------------------------------------------------------------- /ml/heatmaps

def test_heatmaps_pass_through_and_season_defaults(
        monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple] = []

    def fake_heatmaps(geojson, season_start, season_end):
        calls.append((geojson, season_start, season_end))
        return [
            # Real heatmap_pngs entries carry raw PNG bytes...
            {"index": "NDVI", "png": PNG_BYTES, "vmin": 0.1, "vmax": 0.9,
             "mean": 0.5, "extra": "drop-me"},
            # ...while string pngs (data URL / raw b64) pass through.
            {"index": "EVI", "png": PNG_DATA_URL, "vmin": None, "vmax": None,
             "mean": None},
            {"index": "NDMI", "png": PNG_B64, "vmin": 0, "vmax": 1, "mean": 0.25},
        ]

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", fake_heatmaps)
    geojson = _fake_geojson()
    latest_start, latest_end = _latest_season()
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/heatmaps", headers=AUTH, json={"geojson": geojson})
    assert response.status_code == 200, response.text[:500]
    body = response.json()
    assert body["seasonWindow"] == {"start": latest_start, "end": latest_end}
    assert calls == [(geojson, latest_start, latest_end)]
    assert body["heatmaps"] == [
        {"index": "NDVI", "png": PNG_DATA_URL, "vmin": 0.1, "vmax": 0.9,
         "mean": 0.5},
        {"index": "EVI", "png": PNG_DATA_URL, "vmin": None, "vmax": None,
         "mean": None},
        {"index": "NDMI", "png": PNG_B64, "vmin": 0.0, "vmax": 1.0,
         "mean": 0.25},
    ]


def test_heatmaps_explicit_season(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple] = []

    def fake_heatmaps(geojson, season_start, season_end):
        calls.append((geojson, season_start, season_end))
        return [{"index": "NDVI", "png": PNG_DATA_URL,
                 "vmin": 0.1, "vmax": 0.9, "mean": 0.5}]

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", fake_heatmaps)
    start, end = _latest_season()
    geojson = _fake_geojson(offset=0.1)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/heatmaps", headers=AUTH,
            json={"geojson": geojson, "seasonStart": start, "seasonEnd": end})
    assert response.status_code == 200, response.text[:500]
    assert response.json()["seasonWindow"] == {"start": start, "end": end}
    assert calls == [(geojson, start, end)]


def test_heatmaps_future_season_422_no_gee_call(
        monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_args):  # pragma: no cover - must not be called
        raise AssertionError("heatmap service must not be called for a future season")

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", boom)
    start, end = _next_unfinished_season()
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/heatmaps", headers=AUTH,
            json={"geojson": _fake_geojson(offset=0.2),
                  "seasonStart": start, "seasonEnd": end})
    assert response.status_code == 422, response.text[:300]
    assert response.json()["detail"]["code"] == "ML_BAD_SEASON_WINDOW"


def test_heatmaps_missing_geojson_422(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_args):  # pragma: no cover - must not be called
        raise AssertionError("heatmap service must not be called without a geojson")

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", boom)
    with TestClient(app) as client:
        for body in [{}, {"geojson": "nope"}, {"geojson": 123}, {"geojson": None}]:
            response = client.post(
                "/api/v1/ml/heatmaps", headers=AUTH, json=body)
            assert response.status_code == 422, (body, response.text[:300])
            assert response.json()["detail"]["code"] == "ML_BAD_INPUT"


def test_heatmaps_gee_failure_503(monkeypatch: pytest.MonkeyPatch) -> None:
    def gee_down(*_args):
        raise service.MlCropError(
            503, "ML_GEE_UNAVAILABLE",
            "Earth Engine heatmap extraction failed (credentials/project?).")

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", gee_down)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/heatmaps", headers=AUTH,
            json={"geojson": _fake_geojson(offset=0.3)})
    assert response.status_code == 503, response.text[:300]
    assert response.json()["detail"]["code"] == "ML_GEE_UNAVAILABLE"

    # Unexpected generation errors also surface as an authored 503.
    def boom(*_args):
        raise RuntimeError("gee exploded")

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", boom)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/heatmaps", headers=AUTH,
            json={"geojson": _fake_geojson(offset=0.4)})
    assert response.status_code == 503, response.text[:300]
    assert response.json()["detail"]["code"] == "ML_GEE_UNAVAILABLE"


def test_heatmaps_requires_auth(without_auth_override) -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/heatmaps", json={"geojson": _fake_geojson()})
    assert response.status_code in (401, 403)


# ---------------------------------------------- report-pdf refactor guard

def test_report_pdf_future_season_skips_heatmaps_fail_soft(
        monkeypatch: pytest.MonkeyPatch) -> None:
    """The /ml/report-pdf path keeps its fail-soft skip for future seasons:
    no heatmap call, and the base PDF still generates."""
    def boom(*_args):  # pragma: no cover - must not be called
        raise AssertionError("heatmap service must not run for an unfinished season")

    monkeypatch.setattr(index_heatmaps, "heatmap_pngs", boom)
    start, end = _next_unfinished_season()
    result = {
        "seasonWindow": {"start": start, "end": end, "periods": 24},
        "membersUsed": ["field"],
        "modelKind": "field",
        "clusters": [{
            "id": "A", "crop": "Gram", "color": "#7aa7d9", "farms": 1,
            "areaHa": 1.0, "agreementShare": 1.0, "meanConfidence": 0.9,
            "indices": {"NDVI_mean": 0.5, "NDVI_peak": 0.6},
        }],
        "predictions": [],
        "geojson": {"type": "FeatureCollection", "features": []},
    }
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ml/report-pdf", headers=AUTH,
            json={"result": result, "mapImage": PNG_DATA_URL,
                  "geojson": _fake_geojson(offset=0.5)})
    assert response.status_code == 200, response.text[:500]
    assert response.headers["content-type"].startswith("application/pdf")
    assert response.content[:4] == b"%PDF"
