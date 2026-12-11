from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.requests import FarmFeatureCollection


class HistoryRequest(BaseModel):
    """Ask about, or ask for the build of, a field's NDVI history."""

    model_config = ConfigDict(extra="forbid")

    farm_geojson: FarmFeatureCollection
    years: int | None = Field(
        default=None, ge=1, le=8, description="Years of history to build; the setting's default when omitted."
    )


class HistoryBuildResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field_key: str
    status: Literal["queued", "building", "ready", "unavailable"]
    message: str = ""
