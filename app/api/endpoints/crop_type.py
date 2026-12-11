"""Crop-type classification endpoint.

Classifies one farm polygon into a crop (Wheat, Gram, Onion, ...) from its Sentinel-1/2
time series over the Rabi season. The heavy lifting lives in:

    app/services/crop_type_features.py  polygon -> 24 x 10-day feature table
    app/services/crop_type_service.py   feature table -> probabilities + confidence

The extraction step is blocking (network + raster work), so this handler is a plain
``def``: FastAPI runs it in its thread pool instead of blocking the event loop.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends

from app.auth import require_authenticated_user
from app.exceptions import DomainError
from app.logging import get_logger
from app.models.requests import CropTypeRequest
from app.models.responses import CropTypeResponse
from app.services.crop_type_features import build_field_table, resolve_season_window
from app.services.crop_type_service import model_available, predict_crop_type
from app.services.geometry_service import parse_geojson
from app.services.ndvi_history_service import field_key_for
from app.utils.payloads import SAMPLE_CROP_TYPE_REQUEST

router = APIRouter()
logger = get_logger(__name__)


@router.post("/crop-type", response_model=CropTypeResponse)
def classify_crop_type(
    request: CropTypeRequest = Body(
        ...,
        openapi_examples={
            "rabi_season": {
                "summary": "Classify the crop on one field",
                "value": SAMPLE_CROP_TYPE_REQUEST,
            }
        },
    ),
    _user: Any = Depends(require_authenticated_user),
) -> CropTypeResponse:
    """Classify the crop on a field boundary.

    Returns the predicted crop, its advisory category, the probability of every class and
    a confidence. Predictions are based on the Rabi season window that contains
    ``end_date`` (default: today).
    """

    if not model_available():
        raise DomainError(
            "Crop-type classification is not available.",
            details={
                "setting": "CROP_TYPE_ENABLED / CROP_TYPE_MODEL_DIR",
                "hint": "Enable it and point CROP_TYPE_MODEL_DIR at the artifact directory.",
            },
        )

    farm = parse_geojson(request.farm_geojson)
    field_key = field_key_for(farm)
    window = resolve_season_window(request.end_date)
    logger.info(
        "crop_type_request",
        extra={
            "field_key": field_key,
            "season_start": window.start.isoformat(),
            "season_end": window.end.isoformat(),
        },
    )

    table = build_field_table(farm, window)
    info = predict_crop_type(
        table,
        season_window_start=window.start,
        season_window_end=window.end,
        field_key=field_key,
    )
    return CropTypeResponse(crop_type=info)
