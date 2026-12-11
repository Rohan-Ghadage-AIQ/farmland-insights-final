from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any

# Local midnight of the first forecast day in India (UTC+5:30), so a whole day of hours is "still to come".
FIRST_FORECAST_DAY = date(2026, 11, 26)
NOW_AT_LOCAL_MIDNIGHT = datetime(2026, 11, 25, 18, 30, tzinfo=timezone.utc)
UTC_OFFSET_SECONDS = 19800

PAST_DAYS = 5
FORECAST_DAYS = 7

DEFAULT_HOURLY: dict[str, float | None] = {
    "temperature_2m": 28.0,
    "relative_humidity_2m": 60.0,
    "precipitation": 0.0,
    "precipitation_probability": 10.0,
    "wind_speed_10m": 8.0,
    "wind_gusts_10m": 15.0,
    "et0_fao_evapotranspiration": 0.2,
    "soil_moisture_0_to_7cm": 0.25,
    "weather_code": 1,
}

DEFAULT_DAILY: dict[str, float | None] = {
    "temperature_2m_max": 32.0,
    "temperature_2m_min": 20.0,
    "precipitation_sum": 0.0,
    "precipitation_probability_max": 10.0,
    "et0_fao_evapotranspiration": 5.0,
    "wind_speed_10m_max": 10.0,
    "wind_gusts_10m_max": 20.0,
    "weather_code": 2,
}


def make_payload(
    *,
    hourly_default: dict[str, float | None] | None = None,
    hourly: dict[tuple[date, int], dict[str, float | None]] | None = None,
    daily: dict[date, dict[str, float | None]] | None = None,
    drop_daily: tuple[str, ...] = (),
) -> dict[str, Any]:
    """
    An Open-Meteo shaped answer: 12 daily rows (5 past + 7 forecast) and 288 hourly rows, local times.

    `hourly_default` changes the value every hour starts with, `hourly` overrides single hours keyed by
    (date, hour) and `daily` overrides single days. None values stay None, like a gap in the real answer.
    """

    start = FIRST_FORECAST_DAY - timedelta(days=PAST_DAYS)
    days = [start + timedelta(days=i) for i in range(PAST_DAYS + FORECAST_DAYS)]
    base_hour = {**DEFAULT_HOURLY, **(hourly_default or {})}

    hourly_block: dict[str, list[Any]] = {"time": []}
    for name in base_hour:
        hourly_block[name] = []
    for day in days:
        for hour in range(24):
            hourly_block["time"].append(f"{day.isoformat()}T{hour:02d}:00")
            values = {**base_hour, **((hourly or {}).get((day, hour), {}))}
            for name in base_hour:
                hourly_block[name].append(values[name])

    daily_block: dict[str, list[Any]] = {"time": [d.isoformat() for d in days]}
    for name in DEFAULT_DAILY:
        if name in drop_daily:
            continue
        daily_block[name] = [{**DEFAULT_DAILY, **((daily or {}).get(day, {}))}[name] for day in days]

    return {
        "latitude": 17.5,
        "longitude": 74.5,
        "timezone": "Asia/Kolkata",
        "utc_offset_seconds": UTC_OFFSET_SECONDS,
        "hourly": hourly_block,
        "daily": daily_block,
    }
