from __future__ import annotations

from fastapi import APIRouter, Depends

from app.auth import require_authenticated_user
from app.models.history import HistoryBuildResponse, HistoryRequest
from app.models.responses import HistoryInfo
from app.services import ndvi_history_service as history
from app.services.geometry_service import parse_geojson

router = APIRouter()


@router.post(
    "/history/status",
    response_model=HistoryInfo,
    dependencies=[Depends(require_authenticated_user)],
)
async def history_status(request: HistoryRequest) -> HistoryInfo:
    """State of the field's NDVI history (used for the NDVI anomaly)."""

    return await history.get_history_info(parse_geojson(request.farm_geojson))


@router.post(
    "/history/build",
    response_model=HistoryBuildResponse,
    dependencies=[Depends(require_authenticated_user)],
)
async def history_build(request: HistoryRequest) -> HistoryBuildResponse:
    """Queue the build of the field's NDVI history; a separate worker does the reading."""

    farm = parse_geojson(request.farm_geojson)
    if history.database_uri() is None:
        # Not a server fault: the deployment simply has no history database.
        return HistoryBuildResponse(
            field_key=history.field_key_for(farm), status="unavailable", message=history.NO_DATABASE_REASON
        )
    return await history.queue_build(farm, request.years)
