from __future__ import annotations
import datetime as dt
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field
from app.models.requests import CropCategory, FarmGeometry, IndexMode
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


class CropProbability(BaseModel):
    """One crop class and the model's probability for it."""

    model_config = ConfigDict(extra="forbid")

    crop: str = Field(..., description="Model class name, for example 'Onion'.")
    crop_category: CropCategory | None = Field(
        default=None,
        description="Mapped advisory category; null for the model's 'Other' class.",
    )
    probability: float = Field(..., ge=0.0, le=1.0)


class CropTypeInfo(BaseModel):
    """The crop-type model's answer for one field."""

    model_config = ConfigDict(extra="forbid")

    predicted_crop: str = Field(..., description="Most likely crop class, for example 'Wheat'.")
    predicted_crop_category: CropCategory | None = Field(
        default=None, description="Advisory category of the predicted crop; null for 'Other'."
    )
    confidence: float = Field(..., ge=0.0, le=1.0, description="Probability of the predicted crop.")
    probabilities: list[CropProbability] = Field(
        default_factory=list, description="All classes, highest probability first."
    )
    season_window_start: dt.date = Field(..., description="First day of the season the model read.")
    season_window_end: dt.date = Field(..., description="Last day of the season the model read.")
    model_version: str
    field_key: str | None = Field(default=None, description="Stable id of the field geometry.")
    notes: list[str] = Field(default_factory=list)
    reasons: list[str] = Field(default_factory=list)


class CropTypeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    crop_type: CropTypeInfo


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
    crop_type: CropTypeInfo | None = None
    crop_type_reason: str | None = None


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


class SatelliteDatesResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dates: list[SatellitePass] = Field(default_factory=list, description="Newest first.")
