from __future__ import annotations

import logging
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


def _raise_http(exc: MlCropError) -> None:
    detail = exc.message + (f" {exc.detail}" if exc.detail else "")
    raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": detail})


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
        if isinstance(req, dict) and isinstance(req.get("geojson"), dict):
            geojson = req["geojson"]
            season_start = req.get("seasonStart") or ml_crop_service.CLUSTER_SEASON_START
            season_end = req.get("seasonEnd") or ml_crop_service.CLUSTER_SEASON_END
            include_pixels = bool(req.get("includePixels", False))
            raw_top = req.get("topK", 3)
            top_k = int(raw_top) if raw_top is not None else 3
        else:
            geojson = req
            season_start = ml_crop_service.CLUSTER_SEASON_START
            season_end = ml_crop_service.CLUSTER_SEASON_END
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


@router.post("/ml/delineate-identify", dependencies=AUTH)
def ml_delineate_identify(req: dict[str, Any]) -> dict[str, Any]:
    """Delineate fields in an AOI (boundary model), then identify + cluster them.

    Body: {"geojson": <AOI FeatureCollection>, "seasonStart", "seasonEnd",
    "includePixels", "targetFieldHa", "topK"} or a bare FeatureCollection
    (defaults: 2025-09-01..2026-04-30, field member only, target 1.0 ha, topK 3).
    Same response contract as /ml/cluster-geojson.
    """
    try:
        if isinstance(req, dict) and isinstance(req.get("geojson"), dict):
            geojson = req["geojson"]
            season_start = req.get("seasonStart") or ml_crop_service.CLUSTER_SEASON_START
            season_end = req.get("seasonEnd") or ml_crop_service.CLUSTER_SEASON_END
            include_pixels = bool(req.get("includePixels", False))
            raw_top = req.get("topK", 3)
            top_k = int(raw_top) if raw_top is not None else 3
            raw_target = req.get("targetFieldHa", 1.0)
            target_field_ha = float(raw_target) if raw_target is not None else 1.0
        else:
            geojson = req
            season_start = ml_crop_service.CLUSTER_SEASON_START
            season_end = ml_crop_service.CLUSTER_SEASON_END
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
    # supplied and includeHeatmaps is not False. Fail-soft: any heatmap
    # error (GEE unavailable, bad/oversized AOI, ...) just drops the
    # extra pages; the base report still generates.
    heatmaps: list[dict[str, Any]] = []
    geojson = req.get("geojson") if isinstance(req, dict) else None
    if isinstance(geojson, dict) and req.get("includeHeatmaps") is not False:
        season = result.get("seasonWindow") if isinstance(result.get("seasonWindow"), dict) else {}
        season_start = str(season.get("start") or "2025-09-01")
        season_end = str(season.get("end") or "2026-04-30")
        try:
            # Via the module object so tests can monkeypatch
            # index_heatmaps.heatmap_pngs.
            from app.services import index_heatmaps

            heatmaps = index_heatmaps.heatmap_pngs(geojson, season_start, season_end) or []
        except MlCropError as exc:
            log.warning("report-pdf heatmaps skipped (%s %s): %s", exc.code, exc.status_code, exc.message)
            heatmaps = []
        except Exception as exc:  # noqa: BLE001 - heatmaps must never fail the report
            log.warning("report-pdf heatmaps skipped (%s: %s)", type(exc).__name__, exc)
            heatmaps = []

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
