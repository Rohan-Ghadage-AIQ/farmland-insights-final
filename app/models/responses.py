from __future__ import annotations
import datetime as dt
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field
from app.models.requests import FarmGeometry, IndexMode
from app.utils.payloads import SAMPLE_FARM_ANALYSIS_RESPONSE


class CPIScores(BaseModel):
    model_config = ConfigDict(extra="forbid")

    Structural: float = Field(..., ge=0.0, le=1.0)
    Chlorophyll: float = Field(..., ge=0.0, le=1.0)
    Water_Drought: float = Field(..., ge=0.0, le=1.0)
    Environmental: float = Field(..., ge=0.0, le=1.0)
    Agro_Meteo: float = Field(..., ge=0.0, le=1.0)

    @classmethod
    def zeroed(cls) -> "CPIScores":
        return cls(
            Structural=0.0,
            Chlorophyll=0.0,
            Water_Drought=0.0,
            Environmental=0.0,
            Agro_Meteo=0.0,
        )


class GridAnalysisProperties(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grid_id: str | int
    '''
    We use Field(default_factory=dict) instead of = {} to avoid shared mutable defaults.

    If we used = {}, multiple instances could end up sharing the same dictionary object.
    With default_factory=dict, each new instance gets its own fresh empty dict.
    '''
    raw_metrics: dict[str, float] = Field(default_factory=dict)
    cpi_scores: CPIScores
    advisories: dict[str, str] = Field(default_factory=dict)


class GridAnalysisFeature(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["Feature"] = "Feature"
    geometry: FarmGeometry = Field(..., discriminator="type")
    properties: GridAnalysisProperties
    id: str | int | None = None


class ImageryInfo(BaseModel):
    """Which satellite passes the per-cell indices actually came from."""

    model_config = ConfigDict(extra="forbid")

    image_date: dt.date | None = Field(
        default=None, description="The pass the user chose, or null when every pass was combined."
    )
    optical_date: dt.date | None = Field(
        default=None,
        description="Day of the Sentinel-2 (optical) pass used, or null when none was available or "
        "every pass in the period was combined.",
    )
    radar_date: dt.date | None = Field(
        default=None,
        description="Day of the Sentinel-1 (radar) pass used, or null when none was available or "
        "every pass in the period was combined.",
    )


class ImageLayer(BaseModel):
    """A small picture of the farm and its surroundings, to draw on the map or embed in a report."""

    model_config = ConfigDict(extra="forbid")

    id: Literal["rgb", "rgb_enhanced", "dem"] = Field(
        ...,
        description="rgb: plain true colour. rgb_enhanced: the same with each band contrast-stretched "
        "(the reference platform's ETCI). dem: terrain height relative to the surroundings.",
    )
    date: dt.date | None = Field(default=None, description="Satellite pass shown; null for the DEM.")
    bounds: tuple[float, float, float, float] = Field(
        ..., description="[west, south, east, north] in longitude/latitude (EPSG:4326)."
    )
    width: int = Field(..., gt=0)
    height: int = Field(..., gt=0)
    png_base64: str = Field(..., description="The PNG file, base64 encoded (no data: prefix).")
    legend_min: float | None = Field(default=None, description="DEM only: value at the low end of the ramp.")
    legend_max: float | None = Field(default=None, description="DEM only: value at the high end of the ramp.")
    legend_unit: str | None = Field(default=None, description="DEM only: unit of the ramp, e.g. 'm'.")
    description: str | None = None


class RadarInfo(BaseModel):
    """What the radar soil moisture (RSM) values rest on."""

    model_config = ConfigDict(extra="forbid")

    date: dt.date | None = Field(default=None, description="Sentinel-1 pass the RSM comes from.")
    orbit: int | None = Field(default=None, description="Relative orbit (track) used for the whole reference.")
    reference_passes: int = Field(default=0, ge=0, description="Radar passes in the dry/wet reference.")
    reference_months: int = Field(default=0, ge=0)
    confidence: Literal["normal", "low", "unavailable"] = "unavailable"
    reasons: list[str] = Field(default_factory=list)


class HistoryInfo(BaseModel):
    """The state of the field's NDVI history, used for the NDVI anomaly."""

    model_config = ConfigDict(extra="forbid")

    status: Literal["ready", "building", "not_started", "unavailable"] = "unavailable"
    field_key: str | None = Field(default=None, description="Stable id of the field geometry.")
    years_used: int = Field(default=0, ge=0)
    observations: int = Field(default=0, ge=0)
    window_days: int = Field(default=0, ge=0)
    baseline_ndvi: float | None = Field(default=None, description="The field's usual NDVI for these dates.")
    baseline_sd: float | None = Field(default=None, description="Spread of that usual value across years.")
    assumption: str | None = Field(
        default=None, description="Caveat to show with the anomaly (e.g. the same crop is assumed)."
    )
    reasons: list[str] = Field(default_factory=list)


class TerrainInfo(BaseModel):
    """Whether per-cell terrain numbers are given, and why not when they are not."""

    model_config = ConfigDict(extra="forbid")

    field_area_ha: float
    min_field_area_ha: float
    per_cell_available: bool
    dem_resolution_m: float = 30.0
    source: str = "Copernicus DEM GLO-30 (surface model)"
    note: str | None = None


class FarmAnalysisResponse(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={"examples": [SAMPLE_FARM_ANALYSIS_RESPONSE]},
    )

    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[GridAnalysisFeature] = Field(..., min_length=1)
    imagery: ImageryInfo | None = None
    index_mode: IndexMode | None = Field(
        default=None,
        description=(
            "How the optical indices were computed: 'standard' or 'farmonaut' (the request's "
            "index_mode, with 'standard' when it was omitted)."
        ),
    )
    layers: list[ImageLayer] = Field(
        default_factory=list, description="Picture layers: RGB, enhanced RGB, DEM (when available)."
    )
    radar: RadarInfo | None = None
    history: HistoryInfo | None = None
    terrain: TerrainInfo | None = None
    growth_stage: str | None = Field(
        default=None,
        description="Approximate growth stage on end_date (establishment, vegetative, reproductive, "
        "maturity). Null when no sowing date was given or the crop has no stage model.",
    )
    days_after_sowing: int | None = Field(
        default=None, description="Days from the sowing date to end_date. Null without a sowing date."
    )
    stage_note: str | None = Field(
        default=None, description="One plain-words line saying whether advice is stage-specific."
    )


class SatellitePass(BaseModel):
    """One day on which a satellite photographed the farm."""

    model_config = ConfigDict(extra="forbid")

    date: dt.date
    optical: bool = Field(..., description="A Sentinel-2 (optical) image exists for this day.")
    cloud_cover: float | None = Field(
        default=None,
        ge=0.0,
        le=100.0,
        description="Percent of the farm under cloud or cloud shadow in the optical image "
        "(the whole satellite scene when the provider cannot measure the farm alone). "
        "Null when there is no optical image or it could not be measured.",
    )
    radar: bool = Field(
        ..., description="A Sentinel-1 (radar) image exists for this day. Radar sees through cloud."
    )
    clear_fraction: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description="Fraction (0-1) of the optical image that is clear (1 - cloud_cover / 100). "
        "Null when there is no optical image or cloud could not be measured.",
    )
    cloud_basis: Literal["field", "scene"] | None = Field(
        default=None,
        description="What cloud_cover measures: 'field' (the farm itself) or 'scene' (the whole "
        "satellite tile). Null when there is no optical image.",
    )
    optical_usable: bool | None = Field(
        default=None,
        description="The optical image is clear enough to use (at most 30% cloud). Null when "
        "there is no optical image or cloud is unknown.",
    )
    usable: bool = Field(
        default=False,
        description="This day has an image usable over the farm: a clear optical image or a radar image.",
    )
    sensors: list[Literal["Sentinel-2", "Sentinel-1"]] = Field(
        default_factory=list, description="Sensors that imaged the farm on this day."
    )


class SatelliteDatesResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dates: list[SatellitePass] = Field(default_factory=list, description="Newest first.")
