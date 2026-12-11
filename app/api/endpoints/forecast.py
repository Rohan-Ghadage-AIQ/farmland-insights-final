from __future__ import annotations

from fastapi import APIRouter, Depends

from app.auth import require_authenticated_user
from app.models.forecast import ForecastRequest, ForecastResponse
from app.services.forecast_service import build_forecast
from app.services.geometry_service import parse_geojson

router = APIRouter()


@router.post(
    "/forecast",
    response_model=ForecastResponse,
    dependencies=[Depends(require_authenticated_user)],
)
async def forecast(request: ForecastRequest) -> ForecastResponse:
    """7-day weather forecast and past 5 days for the farm, with irrigation and spray advice."""

    farm_geo_df = parse_geojson(request.farm_geojson)
    return await build_forecast(farm_geo_df=farm_geo_df)
