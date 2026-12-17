from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone as dt_timezone
from functools import lru_cache
import json
from pathlib import Path
from statistics import fmean
from typing import Any

import geopandas as gpd
import httpx

from app.config import get_settings
from app.exceptions import DomainError
from app.models.forecast import ForecastAdvice, ForecastResponse, SprayWindow, WeatherDay
from app.services.weather_service import (
    DEFAULT_MAX_RETRIES,
    DEFAULT_TIMEOUT_SECONDS,
    _request_open_meteo,
    _sequence_value_as_float,
)

# The repository root, used to resolve a relative FORECAST_RULES_FILE the same way wherever the app starts.
PROJECT_ROOT = Path(__file__).resolve().parents[2]

HOURLY_VARIABLES: tuple[str, ...] = (
    "temperature_2m",
    "relative_humidity_2m",
    "precipitation",
    "precipitation_probability",
    "wind_speed_10m",
    "wind_gusts_10m",
    "et0_fao_evapotranspiration",
    "soil_moisture_0_to_7cm",
    "weather_code",
)

DAILY_VARIABLES: tuple[str, ...] = (
    "temperature_2m_max",
    "temperature_2m_min",
    "precipitation_sum",
    "precipitation_probability_max",
    "et0_fao_evapotranspiration",
    "wind_speed_10m_max",
    "wind_gusts_10m_max",
    "weather_code",
)

# Every number the advice depends on. They all live in the rules file, none in this module.
RULE_KEYS: tuple[str, ...] = (
    "hold_irrigation_rain_mm",
    "hold_irrigation_hours",
    "irrigation_window_max_rain_mm",
    "irrigation_window_max_days",
    "spray_max_wind_kmh",
    "spray_max_rain_probability_pct",
    "spray_rain_lookahead_hours",
    "spray_max_temp_c",
    "spray_start_hour",
    "spray_end_hour",
    "spray_min_window_hours",
    "heat_warning_tmax_c",
    "cold_warning_tmin_c",
)

# WMO weather interpretation codes (as used by Open-Meteo) in plain words.
WEATHER_CODE_SUMMARIES: dict[int, str] = {
    0: "Clear sky",
    1: "Mostly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Fog",
    51: "Light drizzle",
    53: "Drizzle",
    55: "Heavy drizzle",
    56: "Freezing drizzle",
    57: "Freezing drizzle",
    61: "Light rain",
    63: "Rain",
    65: "Heavy rain",
    66: "Freezing rain",
    67: "Freezing rain",
    71: "Light snow",
    73: "Snow",
    75: "Heavy snow",
    77: "Snow grains",
    80: "Light showers",
    81: "Showers",
    82: "Heavy showers",
    85: "Snow showers",
    86: "Heavy snow showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Thunderstorm with hail",
}


@dataclass(frozen=True)
class _Hour:
    """One hour of the hourly block, in the location's local time."""

    day: date
    hour: int
    temp_c: float | None
    rain_mm: float | None
    rain_probability: float | None
    wind_kmh: float | None


async def build_forecast(
    *,
    farm_geo_df: gpd.GeoDataFrame,
    now: datetime | None = None,
) -> ForecastResponse:
    """
    Build the daily forecast, the past days and the irrigation and spray advice for a farm.

    The location is the centroid of the unioned farm geometry. Open-Meteo is called once for
    forecast and past days together. Days before today (in the location's own timezone) go to
    `past`, today and later to `forecast`. `now` is only for tests; it defaults to the current time.

    Raises:
        DomainError: If the weather service fails, answers badly, or the rules file is unusable.
            This endpoint is the only consumer, so the error is shown to the user.
    """

    settings = get_settings()
    rules = load_forecast_rules(settings.forecast_rules_file)

    centroid = farm_geo_df.geometry.union_all().centroid
    latitude = float(centroid.y)
    longitude = float(centroid.x)

    payload = await _fetch_forecast_payload(
        latitude=latitude,
        longitude=longitude,
        forecast_days=settings.forecast_days,
        past_days=settings.forecast_past_days,
    )
    return assemble_forecast(
        payload,
        latitude=latitude,
        longitude=longitude,
        rules=rules,
        now=now or datetime.now(dt_timezone.utc),
    )


def load_forecast_rules(rules_file: str) -> dict[str, float]:
    """The rule values from the data file. A relative path is resolved against the repository root."""

    path = Path(rules_file)
    if not path.is_absolute():
        path = PROJECT_ROOT / path
    return dict(_read_rules(str(path)))


@lru_cache(maxsize=8)
def _read_rules(path: str) -> Mapping[str, float]:
    """Read and validate the rules file once per path; values change by editing the file and restarting."""

    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise DomainError("Forecast rules file not found.", details={"path": path}) from exc
    except (OSError, json.JSONDecodeError) as exc:
        raise DomainError("Forecast rules file is not valid JSON.", details={"path": path, "error": str(exc)}) from exc

    if not isinstance(raw, dict):
        raise DomainError("Forecast rules file must hold a JSON object.", details={"path": path})
    missing = [key for key in RULE_KEYS if key not in raw]
    bad = [key for key in RULE_KEYS if key in raw and (isinstance(raw[key], bool) or not isinstance(raw[key], (int, float)))]
    if missing or bad:
        raise DomainError(
            "Forecast rules file is missing values or has non-numeric ones.",
            details={"path": path, "missing": missing, "not_numeric": bad},
        )
    return {key: float(raw[key]) for key in RULE_KEYS}


async def _fetch_forecast_payload(
    *,
    latitude: float,
    longitude: float,
    forecast_days: int,
    past_days: int,
) -> dict[str, Any]:
    """One Open-Meteo forecast call (with the shared retry logic) for hourly and daily values."""

    settings = get_settings()
    params = {
        "latitude": latitude,
        "longitude": longitude,
        "hourly": ",".join(HOURLY_VARIABLES),
        "daily": ",".join(DAILY_VARIABLES),
        "forecast_days": forecast_days,
        "past_days": past_days,
        "timezone": "auto",
    }
    # IPv4 only when asked, like the satellite requests: some networks advertise IPv6 they cannot route.
    transport = httpx.AsyncHTTPTransport(local_address="0.0.0.0") if settings.stac_prefer_ipv4 else None
    async with httpx.AsyncClient(transport=transport) as client:
        payload = await _request_open_meteo(
            client=client,
            url=settings.open_meteo_forecast_url,
            params=params,
            timeout_seconds=DEFAULT_TIMEOUT_SECONDS,
            max_retries=DEFAULT_MAX_RETRIES,
        )
    for block in ("hourly", "daily"):
        section = payload.get(block)
        if not isinstance(section, Mapping) or not isinstance(section.get("time"), Sequence):
            raise DomainError(
                f"Open-Meteo response is missing {block} data.",
                details={"available_keys": sorted(payload.keys())},
            )
    return payload


def assemble_forecast(
    payload: Mapping[str, Any],
    *,
    latitude: float,
    longitude: float,
    rules: Mapping[str, float],
    now: datetime,
) -> ForecastResponse:
    """Turn an Open-Meteo payload into the response: day rows, past/forecast split and advice."""

    offset_seconds = int(_number(payload.get("utc_offset_seconds")) or 0)
    local_now = now.astimezone(dt_timezone.utc).replace(tzinfo=None) + timedelta(seconds=offset_seconds)
    today = local_now.date()

    hours = _read_hours(payload["hourly"])
    days = _read_days(payload["daily"], payload["hourly"], hours)

    past = [day.model_copy(update={"rain_probability_max": None}) for day in days if day.date < today]
    forecast = [day for day in days if day.date >= today]

    spray_windows = _spray_windows(hours, rules, today=today, current_hour=local_now.hour)
    advice = _advice(
        forecast=forecast,
        hours=hours,
        spray_windows=spray_windows,
        rules=rules,
        today=today,
        current_hour=local_now.hour,
    )
    return ForecastResponse(
        latitude=latitude,
        longitude=longitude,
        timezone=str(payload.get("timezone") or "UTC"),
        generated_at=now.astimezone(dt_timezone.utc),
        forecast=forecast,
        past=past,
        advice=advice,
        spray_windows=spray_windows,
        rules=dict(rules),
    )


# --- Reading the payload ---------------------------------------------------------------------------------------


def _number(value: Any) -> float | None:
    return _sequence_value_as_float([value], 0)


def _series(block: Mapping[str, Any], name: str, index: int) -> float | None:
    return _sequence_value_as_float(block.get(name), index)


def _read_hours(hourly: Mapping[str, Any]) -> list[_Hour]:
    hours: list[_Hour] = []
    for index, stamp in enumerate(hourly["time"]):
        try:
            moment = datetime.fromisoformat(str(stamp))
        except ValueError:
            continue
        hours.append(
            _Hour(
                day=moment.date(),
                hour=moment.hour,
                temp_c=_series(hourly, "temperature_2m", index),
                rain_mm=_series(hourly, "precipitation", index),
                rain_probability=_series(hourly, "precipitation_probability", index),
                wind_kmh=_series(hourly, "wind_speed_10m", index),
            )
        )
    return hours


def _daily_means(hourly: Mapping[str, Any], name: str) -> dict[date, float]:
    """Mean of the available hourly values of one variable for each day."""

    grouped: dict[date, list[float]] = {}
    for index, stamp in enumerate(hourly["time"]):
        try:
            day = datetime.fromisoformat(str(stamp)).date()
        except ValueError:
            continue
        value = _series(hourly, name, index)
        if value is not None:
            grouped.setdefault(day, []).append(value)
    return {day: float(fmean(values)) for day, values in grouped.items()}


def _read_days(daily: Mapping[str, Any], hourly: Mapping[str, Any], hours: Sequence[_Hour]) -> list[WeatherDay]:
    humidity = _daily_means(hourly, "relative_humidity_2m")
    soil = _daily_means(hourly, "soil_moisture_0_to_7cm")
    days: list[WeatherDay] = []
    for index, stamp in enumerate(daily["time"]):
        try:
            day = date.fromisoformat(str(stamp)[:10])
        except ValueError:
            continue
        code = _series(daily, "weather_code", index)
        weather_code = int(code) if code is not None else None
        days.append(
            WeatherDay(
                date=day,
                temp_min_c=_series(daily, "temperature_2m_min", index),
                temp_max_c=_series(daily, "temperature_2m_max", index),
                rain_mm=_series(daily, "precipitation_sum", index),
                rain_probability_max=_series(daily, "precipitation_probability_max", index),
                humidity_mean_pct=humidity.get(day),
                wind_max_kmh=_series(daily, "wind_speed_10m_max", index),
                wind_gust_max_kmh=_series(daily, "wind_gusts_10m_max", index),
                et0_mm=_series(daily, "et0_fao_evapotranspiration", index),
                soil_moisture_m3m3=soil.get(day),
                weather_code=weather_code,
                summary=WEATHER_CODE_SUMMARIES.get(weather_code, "") if weather_code is not None else "",
            )
        )
    return days


# --- Rules -----------------------------------------------------------------------------------------------------


def _spray_windows(
    hours: Sequence[_Hour],
    rules: Mapping[str, float],
    *,
    today: date,
    current_hour: int,
) -> list[SprayWindow]:
    """
    Runs of at least `spray_min_window_hours` consecutive good hours, one list entry per run.

    An hour is good when it lies in the spray hours, wind and temperature are within their limits and the
    rain chance is under the limit for that hour and the following ones (`spray_rain_lookahead_hours` in
    all). Missing wind, temperature or rain chance means the hour is not good: no data, no advice.
    Hours already gone today are skipped.
    """

    lookahead = max(1, int(rules["spray_rain_lookahead_hours"]))
    start_hour = int(rules["spray_start_hour"])
    end_hour = int(rules["spray_end_hour"])
    min_hours = max(1, int(rules["spray_min_window_hours"]))

    def is_good(position: int) -> bool:
        hour = hours[position]
        if hour.day < today or (hour.day == today and hour.hour < current_hour):
            return False
        if not start_hour <= hour.hour < end_hour:
            return False
        if hour.temp_c is None or hour.temp_c > rules["spray_max_temp_c"]:
            return False
        if hour.wind_kmh is None or hour.wind_kmh > rules["spray_max_wind_kmh"]:
            return False
        chances = [
            ahead.rain_probability
            for ahead in hours[position : position + lookahead]
            if ahead.rain_probability is not None
        ]
        return bool(chances) and max(chances) < rules["spray_max_rain_probability_pct"]

    windows: list[SprayWindow] = []
    run: list[_Hour] = []

    def close_run() -> None:
        if len(run) >= min_hours:
            windows.append(SprayWindow(date=run[0].day, start_hour=run[0].hour, end_hour=run[-1].hour + 1))
        run.clear()

    for position, hour in enumerate(hours):
        continues = bool(run) and run[-1].day == hour.day and run[-1].hour + 1 == hour.hour
        if not is_good(position):
            close_run()
            continue
        if run and not continues:
            close_run()
        run.append(hour)
    close_run()
    return windows


def _advice(
    *,
    forecast: Sequence[WeatherDay],
    hours: Sequence[_Hour],
    spray_windows: Sequence[SprayWindow],
    rules: Mapping[str, float],
    today: date,
    current_hour: int,
) -> list[ForecastAdvice]:
    advice: list[ForecastAdvice] = []

    hold = _hold_irrigation(hours, rules, today=today, current_hour=current_hour)
    if hold is not None:
        advice.append(hold)

    window = _irrigation_window(forecast, rules)
    if window is not None:
        advice.append(window)

    advice.append(_spray_advice(spray_windows, rules, forecast_days=len(forecast)))

    hot_days = [d.date for d in forecast if d.temp_max_c is not None and d.temp_max_c >= rules["heat_warning_tmax_c"]]
    if hot_days:
        advice.append(
            ForecastAdvice(
                rule="heat_warning",
                severity="warning",
                message=(
                    f"Very hot weather ({_fmt(rules['heat_warning_tmax_c'])} C or more) is expected on "
                    f"{_join_dates(hot_days)}. Irrigate in the cooler hours and watch the crop for heat stress."
                ),
                dates=hot_days,
            )
        )

    cold_days = [d.date for d in forecast if d.temp_min_c is not None and d.temp_min_c <= rules["cold_warning_tmin_c"]]
    if cold_days:
        advice.append(
            ForecastAdvice(
                rule="cold_warning",
                severity="warning",
                message=(
                    f"Cold nights ({_fmt(rules['cold_warning_tmin_c'])} C or lower) are expected on "
                    f"{_join_dates(cold_days)}. Protect young or sensitive plants."
                ),
                dates=cold_days,
            )
        )
    return advice


def _hold_irrigation(
    hours: Sequence[_Hour],
    rules: Mapping[str, float],
    *,
    today: date,
    current_hour: int,
) -> ForecastAdvice | None:
    """Rain total over the next `hold_irrigation_hours` hours (from the current hour) against the limit."""

    window = [h for h in hours if (h.day, h.hour) >= (today, current_hour)][: int(rules["hold_irrigation_hours"])]
    amounts = [h.rain_mm for h in window if h.rain_mm is not None]
    if not amounts:
        return None
    total = sum(amounts)
    if total < rules["hold_irrigation_rain_mm"]:
        return None
    rainy_days = sorted({h.day for h in window if h.rain_mm})
    return ForecastAdvice(
        rule="hold_irrigation",
        severity="advice",
        message=(
            f"{_fmt(rules['hold_irrigation_rain_mm'])} mm or more of rain is expected in the next "
            f"{_fmt(rules['hold_irrigation_hours'])} hours: hold irrigation."
        ),
        dates=rainy_days,
    )


def _irrigation_window(forecast: Sequence[WeatherDay], rules: Mapping[str, float]) -> ForecastAdvice | None:
    """The best dry days to irrigate: rain under the limit, calmest wind first, shown in date order."""

    limit = rules["irrigation_window_max_rain_mm"]
    dry = [d for d in forecast if d.rain_mm is not None and d.rain_mm < limit]
    if not dry:
        return None
    dry.sort(key=lambda d: (d.wind_max_kmh is None, d.wind_max_kmh or 0.0, d.date))
    best = sorted(d.date for d in dry[: int(rules["irrigation_window_max_days"])])
    return ForecastAdvice(
        rule="irrigation_window",
        severity="advice",
        message=(
            f"Good days to irrigate (less than {_fmt(limit)} mm of rain, light wind): {_join_dates(best)}."
        ),
        dates=best,
    )


def _spray_advice(
    windows: Sequence[SprayWindow],
    rules: Mapping[str, float],
    *,
    forecast_days: int,
) -> ForecastAdvice:
    conditions = (
        f"wind {_fmt(rules['spray_max_wind_kmh'])} km/h or less, rain chance under "
        f"{_fmt(rules['spray_max_rain_probability_pct'])} percent, temperature {_fmt(rules['spray_max_temp_c'])} C or lower"
    )
    if not windows:
        return ForecastAdvice(
            rule="spray_window",
            severity="info",
            message=f"No good spray hours in the next {forecast_days} days ({conditions}).",
        )
    shown = "; ".join(f"{_short_date(w.date)} {w.start_hour}:00 to {w.end_hour}:00" for w in windows[:3])
    more = f" and {len(windows) - 3} more" if len(windows) > 3 else ""
    dates = sorted({w.date for w in windows})
    return ForecastAdvice(
        rule="spray_window",
        severity="info",
        message=f"Good spray hours ({conditions}): {shown}{more}.",
        dates=dates,
    )


# --- Text helpers ----------------------------------------------------------------------------------------------


def _fmt(value: float) -> str:
    return f"{value:g}"


def _short_date(day: date) -> str:
    return f"{day.strftime('%a')} {day.day} {day.strftime('%b')}"


def _join_dates(days: Sequence[date]) -> str:
    return ", ".join(_short_date(day) for day in days)
