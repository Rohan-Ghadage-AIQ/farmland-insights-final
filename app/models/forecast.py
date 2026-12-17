from __future__ import annotations

import datetime as dt
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.requests import FarmFeatureCollection


class ForecastRequest(BaseModel):
    """The farm to forecast for. The forecast uses the farm centroid, so one point serves every cell."""

    model_config = ConfigDict(extra="forbid")

    farm_geojson: FarmFeatureCollection


class WeatherDay(BaseModel):
    """One day of weather, either forecast or observed (the past days)."""

    model_config = ConfigDict(extra="forbid")

    date: dt.date
    temp_min_c: float | None = None
    temp_max_c: float | None = None
    rain_mm: float | None = Field(default=None, description="Rain for the day.")
    rain_probability_max: float | None = Field(
        default=None, description="Highest chance of rain in the day, percent. Forecast days only."
    )
    humidity_mean_pct: float | None = None
    wind_max_kmh: float | None = None
    wind_gust_max_kmh: float | None = None
    et0_mm: float | None = Field(default=None, description="Reference evapotranspiration (water demand).")
    soil_moisture_m3m3: float | None = Field(default=None, description="Soil moisture 0 to 7 cm, daily mean.")
    weather_code: int | None = Field(default=None, description="WMO weather code from Open-Meteo.")
    summary: str = Field(default="", description="Plain words, e.g. 'Partly cloudy'.")


class SprayWindow(BaseModel):
    """A run of hours on one day that meets the spray rules. Hours are local time, end exclusive."""

    model_config = ConfigDict(extra="forbid")

    date: dt.date
    start_hour: int = Field(..., ge=0, le=23)
    end_hour: int = Field(..., ge=1, le=24)


class ForecastAdvice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rule: Literal["hold_irrigation", "irrigation_window", "spray_window", "heat_warning", "cold_warning"]
    severity: Literal["info", "advice", "warning"]
    message: str
    dates: list[dt.date] = Field(default_factory=list)


class ForecastResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    latitude: float
    longitude: float
    timezone: str
    generated_at: dt.datetime
    forecast: list[WeatherDay] = Field(default_factory=list, description="Next days, oldest first.")
    past: list[WeatherDay] = Field(default_factory=list, description="Last days observed, oldest first.")
    advice: list[ForecastAdvice] = Field(default_factory=list)
    spray_windows: list[SprayWindow] = Field(default_factory=list)
    rules: dict[str, float] = Field(
        default_factory=dict, description="The rule values the advice was produced with."
    )
