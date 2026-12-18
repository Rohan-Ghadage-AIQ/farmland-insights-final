from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile

from app.auth import require_authenticated_user
from app.services import ml_crop_service
from app.services.ml_crop_service import MlCropError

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
