from __future__ import annotations

import base64
import hashlib
import json
import logging
import threading
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response

from app.auth import require_authenticated_user
from app.services import ml_crop_service
from app.services.ml_crop_service import MlCropError

log = logging.getLogger(__name__)

router = APIRouter()

AUTH = [Depends(require_authenticated_user)]
ML_MAX_CSV_BYTES = 100 * 1024 * 1024
ML_MAX_NPZ_BYTES = 300 * 1024 * 1024

# Heatmap PNGs are a deterministic function of (geojson, season window):
# caching the last few lets a repeat "download report" click render
# instantly from the already-generated heatmaps instead of re-querying
# Earth Engine. Only completed-season heatmaps are cached/served (see
# ml_report_pdf), so a cached entry can never go stale against newer
# imagery — a finished season's median composite no longer changes.
_HEATMAP_CACHE: dict[str, Any] = {}
_HEATMAP_CACHE_LOCK = threading.Lock()
_MAX_HEATMAP_CACHE = 4


def _latest_season() -> tuple[str, str]:
    """Latest completed Rabi season (the imagery the ML runs over by default)."""
    return ml_crop_service._latest_completed_rabi(ml_crop_service._today())


def _raise_http(exc: MlCropError) -> None:
    detail = exc.message + (f" {exc.detail}" if exc.detail else "")
    raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": detail})


def _get_heatmaps(
    geojson: dict[str, Any],
    season_start: str,
    season_end: str,
    *,
    fail_soft: bool = True,
) -> list[dict[str, Any]]:
    """Per-index season-median heatmaps for ``geojson`` (completed seasons only).

    Shared by ``ml_report_pdf`` (fail-soft: any failure just drops the
    extra PDF pages) and ``POST /ml/heatmaps`` (``fail_soft=False``:
    generation failures propagate so the caller can surface them).

    Only a finished season is rendered -- partial/future imagery is
    never used -- and the last few completed-season results are cached
    (``_HEATMAP_CACHE``, keyed by sha256 of the canonical GeoJSON plus
    the season window) so repeat downloads do not re-query Earth Engine.
    GEE is reached via the ``index_heatmaps`` module object so tests can
    monkeypatch ``index_heatmaps.heatmap_pngs``.
    """
    season_start = str(season_start)
    season_end = str(season_end)
    from datetime import date as _date

    try:
        season_finished = _date.fromisoformat(season_end[:10]) <= ml_crop_service._today()
    except Exception:
        season_finished = False
    if not season_finished:
        if fail_soft:
            log.warning("report-pdf heatmaps skipped: season %s..%s not finished (latest imagery is a completed season)",
                        season_start, season_end)
            return []
        latest_start, latest_end = _latest_season()
        raise MlCropError(
            422, "ML_BAD_SEASON_WINDOW",
            f"Season {season_start}..{season_end} has not finished yet, so its "
            "satellite signatures are not available.",
            f"Use the latest completed Rabi season {latest_start}..{latest_end} "
            "(or any Sep..Apr season that has ended).")

    cache_key = ""
    try:
        digest = hashlib.sha256(
            json.dumps(geojson, sort_keys=True, ensure_ascii=False).encode("utf-8")
        ).hexdigest()
        cache_key = f"{season_start}|{season_end}|{digest}"
    except Exception:
        cache_key = ""
    if cache_key:
        with _HEATMAP_CACHE_LOCK:
            cached = _HEATMAP_CACHE.get(cache_key)
        if cached is not None:
            return cached

    try:
        # Via the module object so tests can monkeypatch
        # index_heatmaps.heatmap_pngs.
        from app.services import index_heatmaps

        heatmaps = index_heatmaps.heatmap_pngs(geojson, season_start, season_end) or []
    except MlCropError as exc:
        if fail_soft:
            log.warning("report-pdf heatmaps skipped (%s %s): %s", exc.code, exc.status_code, exc.message)
            return []
        raise
    except Exception as exc:  # noqa: BLE001 - heatmaps must never fail the report (fail-soft path)
        if fail_soft:
            log.warning("report-pdf heatmaps skipped (%s: %s)", type(exc).__name__, exc)
            return []
        raise MlCropError(
            503, "ML_GEE_UNAVAILABLE",
            "Earth Engine heatmap extraction failed (credentials/project?).",
            f"{type(exc).__name__}: {exc}") from exc
    if heatmaps and cache_key:
        with _HEATMAP_CACHE_LOCK:
            _HEATMAP_CACHE[cache_key] = heatmaps
            while len(_HEATMAP_CACHE) > _MAX_HEATMAP_CACHE:
                _HEATMAP_CACHE.pop(next(iter(_HEATMAP_CACHE)), None)
    return heatmaps


def _heatmap_png_value(png: Any) -> Any:
    """JSON-safe ``png`` value for one heatmap entry.

    ``index_heatmaps.heatmap_pngs`` returns raw PNG ``bytes``; bytes are
    sent as a ``data:image/png;base64,...`` URL (the frontend also
    accepts raw base64). String values (data URLs / raw base64 from
    other producers) pass through unchanged.
    """
    if isinstance(png, (bytes, bytearray, memoryview)):
        return "data:image/png;base64," + base64.b64encode(bytes(png)).decode("ascii")
    if isinstance(png, str) or png is None:
        return png
    return png


def _heatmap_response_entry(entry: Any) -> dict[str, Any] | None:
    """One heatmap entry reduced to the /ml/heatmaps contract keys."""
    if not isinstance(entry, dict):
        return None

    def _num(value: Any) -> Any:
        if value is None or isinstance(value, (str, bool)):
            return value
        try:
            return float(value)
        except (TypeError, ValueError):
            return value

    return {
        "index": entry.get("index"),
        "png": _heatmap_png_value(entry.get("png")),
        "vmin": _num(entry.get("vmin")),
        "vmax": _num(entry.get("vmax")),
        "mean": _num(entry.get("mean")),
    }


@router.get("/ml/meta", dependencies=AUTH)
def ml_meta() -> dict[str, Any]:
    """Model classes, features, Rabi season window, load status."""
    return ml_crop_service.meta()


@router.get("/ml/report", dependencies=AUTH)
def ml_report(limit: int = Query(25, ge=0, le=200)) -> dict[str, Any]:
    """Held-out test-set report data feeding the downloadable ML report pages."""
    try:
        return ml_crop_service.report_data(limit_predictions=limit)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable


@router.post("/ml/predict", dependencies=AUTH)
def ml_predict(req: dict[str, Any], top_k: int = Query(3, ge=1, le=10)) -> dict[str, Any]:
    """JSON prediction: {fields:[{field_id, series:{FEATURE:[24 values]}}]} (field member)."""
    try:
        return ml_crop_service.predict_json(req, top_k=top_k)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable


@router.post("/ml/predict-upload", dependencies=AUTH)
async def ml_predict_upload(
    file: UploadFile = File(...),
    pixels: UploadFile | None = File(default=None, description="Optional pixels .npz (X, field_id, bands)"),
    top_k: int = Form(3),
) -> dict[str, Any]:
    """CSV prediction (long signature table or wide FEATURE_tNN), optional pixel .npz."""
    csv_bytes = await file.read(ML_MAX_CSV_BYTES + 1)
    if len(csv_bytes) > ML_MAX_CSV_BYTES:
        _raise_http(MlCropError(413, "ML_UPLOAD_TOO_LARGE", "Signature CSV exceeds 100 MB."))
    npz_bytes = await pixels.read(ML_MAX_NPZ_BYTES + 1) if pixels is not None else None
    if npz_bytes is not None and len(npz_bytes) > ML_MAX_NPZ_BYTES:
        _raise_http(MlCropError(413, "ML_UPLOAD_TOO_LARGE", "Pixels .npz exceeds 300 MB."))
    try:
        return ml_crop_service.predict_csv(csv_bytes, npz_bytes or None, top_k=top_k)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable


@router.post("/ml/predict-demo", dependencies=AUTH)
def ml_predict_demo(top_k: int = Query(3, ge=1, le=10)) -> dict[str, Any]:
    """End-to-end prediction on bundled real held-out fields (with truth + accuracy)."""
    try:
        return ml_crop_service.demo_predict(top_k=top_k)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable


@router.post("/ml/predict-geojson", dependencies=AUTH)
def ml_predict_geojson(req: dict[str, Any], top_k: int = Query(3, ge=1, le=10)) -> dict[str, Any]:
    """Classify field polygons via Earth Engine. Body: a GeoJSON FeatureCollection
    or {"geojson": <FeatureCollection>}. Needs GEE credentials (GEE_PROJECT)."""
    geojson = req.get("geojson") if isinstance(req.get("geojson"), dict) else req
    try:
        return ml_crop_service.predict_geojson(geojson, top_k=top_k)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable


@router.post("/ml/cluster-geojson", dependencies=AUTH)
def ml_cluster_geojson(req: dict[str, Any]) -> dict[str, Any]:
    """Classify + cluster field polygons via Earth Engine for a season window.

    Body: {"geojson": <FeatureCollection>, "seasonStart", "seasonEnd",
    "includePixels", "topK"} or a bare FeatureCollection (defaults:
    2025-09-01..2026-04-30, field member only, topK 3).
    """
    try:
        # No season supplied -> latest completed Rabi imagery (never a
        # hardcoded window that goes stale, never a partial season).
        latest_start, latest_end = _latest_season()
        if isinstance(req, dict) and isinstance(req.get("geojson"), dict):
            geojson = req["geojson"]
            season_start = req.get("seasonStart") or latest_start
            season_end = req.get("seasonEnd") or latest_end
            include_pixels = bool(req.get("includePixels", False))
            raw_top = req.get("topK", 3)
            top_k = int(raw_top) if raw_top is not None else 3
        else:
            geojson = req
            season_start = latest_start
            season_end = latest_end
            include_pixels = False
            top_k = 3
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable
    except (TypeError, ValueError) as exc:
        _raise_http(MlCropError(422, "ML_BAD_INPUT", f"Invalid cluster request: {exc}"))
        raise AssertionError  # unreachable
    try:
        return ml_crop_service.cluster_geojson(
            geojson,
            season_start=str(season_start),
            season_end=str(season_end),
            include_pixels=include_pixels,
            top_k=top_k,
        )
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable
    except Exception:
        log.exception("ml cluster-geojson failed")
        _raise_http(MlCropError(
            500, "ML_FAILED",
            "Crop identification failed on the server. Please try again; "
            "if it keeps failing, the server logs have the details."))
        raise AssertionError  # unreachable


@router.post("/ml/delineate-identify", dependencies=AUTH)
def ml_delineate_identify(req: dict[str, Any]) -> dict[str, Any]:
    """Delineate fields in an AOI (boundary model), then identify + cluster them.

    Body: {"geojson": <AOI FeatureCollection>, "seasonStart", "seasonEnd",
    "includePixels", "targetFieldHa", "topK"} or a bare FeatureCollection
    (defaults: 2025-09-01..2026-04-30, field member only, target 1.0 ha, topK 3).
    Same response contract as /ml/cluster-geojson.
    """
    try:
        # No season supplied -> latest completed Rabi imagery (never a
        # hardcoded window that goes stale, never a partial season).
        latest_start, latest_end = _latest_season()
        if isinstance(req, dict) and isinstance(req.get("geojson"), dict):
            geojson = req["geojson"]
            season_start = req.get("seasonStart") or latest_start
            season_end = req.get("seasonEnd") or latest_end
            include_pixels = bool(req.get("includePixels", False))
            raw_top = req.get("topK", 3)
            top_k = int(raw_top) if raw_top is not None else 3
            raw_target = req.get("targetFieldHa", 1.0)
            target_field_ha = float(raw_target) if raw_target is not None else 1.0
        else:
            geojson = req
            season_start = latest_start
            season_end = latest_end
            include_pixels = False
            top_k = 3
            target_field_ha = 1.0
    except (TypeError, ValueError) as exc:
        _raise_http(MlCropError(422, "ML_BAD_INPUT", f"Invalid delineate request: {exc}"))
        raise AssertionError  # unreachable
    try:
        return ml_crop_service.delineate_and_cluster(
            geojson,
            season_start=str(season_start),
            season_end=str(season_end),
            include_pixels=include_pixels,
            target_field_ha=target_field_ha,
            top_k=top_k,
        )
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable
    except Exception:
        log.exception("ml delineate-identify failed")
        _raise_http(MlCropError(
            500, "ML_FAILED",
            "Crop identification failed on the server. Please try again; "
            "if it keeps failing, the server logs have the details."))
        raise AssertionError  # unreachable


@router.post("/ml/report-pdf", dependencies=AUTH)
def ml_report_pdf(req: dict[str, Any]) -> Response:
    """Render the PDF report for a cluster result.

    Body: {"result": <cluster-geojson/delineate-identify response>,
    "mapImage": <PNG data URL from the captured map image, or null>,
    "geojson": <uploaded farm polygons, optional>,
    "includeHeatmaps": <bool, optional>}.
    Base rendering is pure (no model load); when ``geojson`` is supplied
    and ``includeHeatmaps`` is not False, per-index raster heatmap pages
    (Sentinel-1/2 season median via GEE) are appended. Heatmap failures
    are fail-soft: the report still generates without the extra pages.
    An invalid/missing mapImage is skipped (noted in the PDF), not an error.
    """
    result = req.get("result") if isinstance(req, dict) else None
    if not isinstance(result, dict) or not isinstance(result.get("clusters"), list):
        _raise_http(MlCropError(
            422, "ML_BAD_INPUT",
            "Body must be {result: {...}, mapImage: ...} where result is a "
            "cluster response containing a clusters list."))
        raise AssertionError  # unreachable
    map_image = req.get("mapImage")
    if not isinstance(map_image, str):
        map_image = None

    # Optional per-index heatmaps. Default: include when a geojson was
    # supplied and includeHeatmaps is not False. Fail-soft (see
    # _get_heatmaps): any heatmap error (GEE unavailable, bad/oversized
    # AOI, ...) just drops the extra pages; the base report still
    # generates. Latest completed imagery only, cached across downloads.
    heatmaps: list[dict[str, Any]] = []
    geojson = req.get("geojson") if isinstance(req, dict) else None
    if isinstance(geojson, dict) and req.get("includeHeatmaps") is not False:
        season = result.get("seasonWindow") if isinstance(result.get("seasonWindow"), dict) else {}
        latest_start, latest_end = _latest_season()
        season_start = str(season.get("start") or latest_start)
        season_end = str(season.get("end") or latest_end)
        heatmaps = _get_heatmaps(geojson, season_start, season_end)

    # Lazy import: keep app boot independent of reportlab availability.
    from app.services.report_pdf import build_report_pdf

    try:
        pdf_bytes = build_report_pdf(result, map_image, heatmaps=heatmaps)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable
    except Exception as exc:
        _raise_http(MlCropError(500, "ML_REPORT_FAILED", f"Could not build report PDF: {exc}"))
        raise AssertionError  # unreachable
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="farmland-ml-report.pdf"'},
    )


@router.post("/ml/heatmaps", dependencies=AUTH)
def ml_heatmaps(req: dict[str, Any]) -> dict[str, Any]:
    """Per-index season-median heatmap PNGs for a GeoJSON AOI.

    Body: {"geojson": <FeatureCollection>,
    "seasonStart"?: "YYYY-MM-DD", "seasonEnd"?: "YYYY-MM-DD"}.
    Returns {"heatmaps": [{"index", "png", "vmin", "vmax", "mean"}],
    "seasonWindow": {"start", "end"}} where ``png`` is a PNG data URL
    (raw base64 strings pass through unchanged). With no season
    supplied the latest completed Rabi season is used; an explicitly
    supplied season is validated with ``_validate_season_periods``
    (future/incomplete windows -> 422 ML_BAD_SEASON_WINDOW). Unlike
    ``/ml/report-pdf`` this endpoint is not fail-soft: GEE generation
    failures surface as 503 ML_GEE_UNAVAILABLE so the frontend can
    fail soft locally.
    """
    geojson = req.get("geojson") if isinstance(req, dict) else None
    if not isinstance(geojson, dict):
        _raise_http(MlCropError(
            422, "ML_BAD_INPUT",
            "Body must be {geojson: <FeatureCollection object>, "
            "seasonStart?: 'YYYY-MM-DD', seasonEnd?: 'YYYY-MM-DD'}."))
        raise AssertionError  # unreachable

    latest_start, latest_end = _latest_season()
    supplied_start = req.get("seasonStart")
    supplied_end = req.get("seasonEnd")
    season_start = str(supplied_start) if supplied_start else latest_start
    season_end = str(supplied_end) if supplied_end else latest_end
    if supplied_start or supplied_end:
        # Explicit windows must be complete finished seasons (exactly
        # N_PERIODS steps, not reaching into the future).
        try:
            ml_crop_service._validate_season_periods(season_start, season_end)
        except MlCropError as exc:
            _raise_http(exc)
            raise AssertionError  # unreachable

    try:
        raw_heatmaps = _get_heatmaps(geojson, season_start, season_end, fail_soft=False)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable
    except Exception:
        log.exception("ml heatmaps failed")
        _raise_http(MlCropError(
            503, "ML_GEE_UNAVAILABLE",
            "Earth Engine heatmap extraction failed (credentials/project?). "
            "Please try again; if it keeps failing, the server logs have the details."))
        raise AssertionError  # unreachable

    heatmaps = [
        serialized
        for serialized in (_heatmap_response_entry(entry) for entry in (raw_heatmaps or []))
        if serialized is not None
    ]
    return {
        "heatmaps": heatmaps,
        "seasonWindow": {"start": season_start, "end": season_end},
    }


@router.get("/ml/sample-farms", dependencies=AUTH)
def ml_sample_farms() -> dict[str, Any]:
    """Bundled Dhandhuka sample farms (451 polygons) as a FeatureCollection."""
    try:
        return ml_crop_service.sample_farms_geojson()
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable


@router.post("/ml/predict-geojson-file", dependencies=AUTH)
async def ml_predict_geojson_file(
    file: UploadFile = File(...),
    top_k: int = Form(3),
) -> dict[str, Any]:
    import json as _json

    raw = await file.read(10 * 1024 * 1024 + 1)
    try:
        geojson = _json.loads(raw.decode("utf-8"))
    except Exception as exc:
        _raise_http(MlCropError(422, "ML_BAD_GEOJSON", f"Could not parse GeoJSON file: {exc}"))
        raise AssertionError  # unreachable
    try:
        return ml_crop_service.predict_geojson(geojson, top_k=top_k)
    except MlCropError as exc:
        _raise_http(exc)
        raise AssertionError  # unreachable
