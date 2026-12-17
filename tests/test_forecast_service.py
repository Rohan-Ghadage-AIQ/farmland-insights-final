from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
from unittest.mock import AsyncMock

import geopandas as gpd
import httpx
import pytest
from pytest_httpx import HTTPXMock
from shapely.geometry import box

from app.config import get_settings
from app.exceptions import DomainError
from app.models.forecast import ForecastResponse, SprayWindow
from app.services import forecast_service, weather_service
from app.services.forecast_service import assemble_forecast, build_forecast, load_forecast_rules
from tests.helpers.forecast_helpers import (
    FIRST_FORECAST_DAY,
    NOW_AT_LOCAL_MIDNIGHT,
    make_payload,
)

D = FIRST_FORECAST_DAY  # today at the location
FARM = gpd.GeoDataFrame({"grid_id": [1]}, geometry=[box(74.50, 17.48, 74.52, 17.50)], crs="EPSG:4326")
RULES = load_forecast_rules("app/data/forecast_rules.json")


def day(offset: int) -> date:
    return D + timedelta(days=offset)


def run(payload: dict, *, now: datetime = NOW_AT_LOCAL_MIDNIGHT, rules: dict | None = None) -> ForecastResponse:
    return assemble_forecast(payload, latitude=17.49, longitude=74.51, rules=rules or RULES, now=now)


def advice(response: ForecastResponse, rule: str):
    return next((a for a in response.advice if a.rule == rule), None)


def spray_day(overrides: dict[int, dict], *, default: dict | None = None) -> list[SprayWindow]:
    """Spray windows on day +1 when every hour is bad (wind 30 km/h) except the hours given."""
    hourly = {(day(1), hour): values for hour, values in overrides.items()}
    base = {"wind_speed_10m": 30.0, **(default or {})}
    response = run(make_payload(hourly_default=base, hourly=hourly))
    return [w for w in response.spray_windows if w.date == day(1)]


def good(hours: range, **values: float | None) -> dict[int, dict]:
    return {hour: {"wind_speed_10m": 8.0, **values} for hour in hours}


def hours_of(windows: list[SprayWindow]) -> list[tuple[int, int]]:
    return [(w.start_hour, w.end_hour) for w in windows]


# --- Rules file ------------------------------------------------------------------------------------------------


class TestRulesFile:
    def test_starting_values(self) -> None:
        assert RULES["hold_irrigation_rain_mm"] == 10
        assert RULES["hold_irrigation_hours"] == 48
        assert RULES["irrigation_window_max_rain_mm"] == 1
        assert RULES["irrigation_window_max_days"] == 3
        assert RULES["spray_max_wind_kmh"] == 15
        assert RULES["spray_max_rain_probability_pct"] == 30
        assert RULES["spray_rain_lookahead_hours"] == 6
        assert RULES["spray_max_temp_c"] == 35
        assert (RULES["spray_start_hour"], RULES["spray_end_hour"]) == (6, 19)
        assert RULES["spray_min_window_hours"] == 2
        assert RULES["heat_warning_tmax_c"] == 38
        assert RULES["cold_warning_tmin_c"] == 4

    @pytest.mark.asyncio
    async def test_rules_file_comes_from_settings(self, tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
        custom = dict(RULES)
        custom["hold_irrigation_rain_mm"] = 3
        rules_file = tmp_path / "rules.json"
        rules_file.write_text(json.dumps(custom), encoding="utf-8")
        settings = get_settings().model_copy(update={"forecast_rules_file": str(rules_file)})
        monkeypatch.setattr(forecast_service, "get_settings", lambda: settings)
        monkeypatch.setattr(
            forecast_service,
            "_fetch_forecast_payload",
            AsyncMock(return_value=make_payload(hourly={(D, 5): {"precipitation": 3.0}})),
        )

        response = await build_forecast(farm_geo_df=FARM, now=NOW_AT_LOCAL_MIDNIGHT)

        assert response.rules["hold_irrigation_rain_mm"] == 3
        hold = advice(response, "hold_irrigation")
        assert hold is not None and hold.message.startswith("3 mm or more of rain")

    def test_missing_file_and_bad_values_are_domain_errors(self, tmp_path) -> None:
        with pytest.raises(DomainError, match="not found"):
            load_forecast_rules(str(tmp_path / "nope.json"))
        broken = tmp_path / "broken.json"
        broken.write_text("{not json", encoding="utf-8")
        with pytest.raises(DomainError, match="not valid JSON"):
            load_forecast_rules(str(broken))
        partial = tmp_path / "partial.json"
        partial.write_text(json.dumps({"hold_irrigation_rain_mm": "ten"}), encoding="utf-8")
        with pytest.raises(DomainError) as error:
            load_forecast_rules(str(partial))
        assert "hold_irrigation_rain_mm" in error.value.details["not_numeric"]
        assert "spray_max_wind_kmh" in error.value.details["missing"]

    def test_response_echoes_the_rules(self) -> None:
        assert run(make_payload()).rules == RULES


# --- Split and aggregation -------------------------------------------------------------------------------------


class TestSplitAndDays:
    def test_five_past_and_seven_forecast_days(self) -> None:
        response = run(make_payload())
        assert [d.date for d in response.past] == [day(-5 + i) for i in range(5)]
        assert [d.date for d in response.forecast] == [day(i) for i in range(7)]
        assert response.timezone == "Asia/Kolkata"
        assert response.generated_at == NOW_AT_LOCAL_MIDNIGHT
        assert (response.latitude, response.longitude) == (17.49, 74.51)

    def test_today_is_taken_in_the_location_timezone(self) -> None:
        # 20:00 UTC on 26 Nov is already 27 Nov 01:30 in India, so 26 Nov is a past day.
        late = datetime(2026, 11, 26, 20, 0, tzinfo=timezone.utc)
        response = run(make_payload(), now=late)
        assert response.forecast[0].date == day(1)
        assert response.past[-1].date == day(0)
        assert len(response.past) == 6

    def test_daily_values_and_summary(self) -> None:
        payload = make_payload(
            daily={
                D: {
                    "temperature_2m_max": 33.5,
                    "temperature_2m_min": 21.0,
                    "precipitation_sum": 4.2,
                    "precipitation_probability_max": 65,
                    "wind_speed_10m_max": 14.0,
                    "wind_gusts_10m_max": 29.0,
                    "et0_fao_evapotranspiration": 4.8,
                    "weather_code": 63,
                }
            }
        )
        today = run(payload).forecast[0]
        assert (today.temp_max_c, today.temp_min_c, today.rain_mm) == (33.5, 21.0, 4.2)
        assert today.rain_probability_max == 65
        assert (today.wind_max_kmh, today.wind_gust_max_kmh, today.et0_mm) == (14.0, 29.0, 4.8)
        assert today.weather_code == 63 and today.summary == "Rain"

    def test_past_days_have_no_rain_probability(self) -> None:
        past = run(make_payload()).past
        assert all(d.rain_probability_max is None for d in past)
        assert all(d.rain_mm is not None for d in past)

    def test_humidity_and_soil_moisture_are_daily_means_of_hourly_values(self) -> None:
        hourly = {(D, h): {"relative_humidity_2m": float(h), "soil_moisture_0_to_7cm": h / 100} for h in range(24)}
        today = run(make_payload(hourly=hourly)).forecast[0]
        assert today.humidity_mean_pct == pytest.approx(11.5)
        assert today.soil_moisture_m3m3 == pytest.approx(0.115)

    @pytest.mark.parametrize(
        ("code", "words"),
        [
            (0, "Clear sky"),
            (2, "Partly cloudy"),
            (3, "Overcast"),
            (45, "Fog"),
            (53, "Drizzle"),
            (61, "Light rain"),
            (81, "Showers"),
            (95, "Thunderstorm"),
            (1234, ""),
        ],
    )
    def test_weather_code_words(self, code: int, words: str) -> None:
        assert run(make_payload(daily={D: {"weather_code": code}})).forecast[0].summary == words

    def test_missing_values_stay_none(self) -> None:
        hourly = {(D, h): {"relative_humidity_2m": None, "soil_moisture_0_to_7cm": None} for h in range(24)}
        payload = make_payload(
            hourly=hourly,
            daily={D: {"temperature_2m_max": None, "precipitation_sum": None, "weather_code": None}},
            drop_daily=("wind_gusts_10m_max",),
        )
        response = run(payload)
        today = response.forecast[0]
        assert today.temp_max_c is None and today.rain_mm is None
        assert today.humidity_mean_pct is None and today.soil_moisture_m3m3 is None
        assert today.weather_code is None and today.summary == ""
        assert today.wind_gust_max_kmh is None
        assert response.forecast[1].humidity_mean_pct == 60.0

    def test_gaps_never_trigger_advice_or_crash(self) -> None:
        payload = make_payload(
            hourly_default={
                "precipitation": None,
                "temperature_2m": None,
                "wind_speed_10m": None,
                "precipitation_probability": None,
            },
            daily={
                day(i): {"temperature_2m_max": None, "temperature_2m_min": None, "precipitation_sum": None}
                for i in range(-5, 7)
            },
        )
        response = run(payload)
        assert [a.rule for a in response.advice] == ["spray_window"]
        assert response.spray_windows == []


# --- Hold irrigation -------------------------------------------------------------------------------------------


class TestHoldIrrigation:
    def test_exactly_ten_mm_holds(self) -> None:
        response = run(make_payload(hourly={(D, 10): {"precipitation": 6.0}, (day(1), 12): {"precipitation": 4.0}}))
        hold = advice(response, "hold_irrigation")
        assert hold is not None
        assert hold.severity == "advice"
        assert hold.message == "10 mm or more of rain is expected in the next 48 hours: hold irrigation."
        assert hold.dates == [D, day(1)]

    def test_just_under_ten_mm_does_not(self) -> None:
        response = run(make_payload(hourly={(D, 10): {"precipitation": 6.0}, (day(1), 12): {"precipitation": 3.9}}))
        assert advice(response, "hold_irrigation") is None

    def test_rain_after_48_hours_or_before_now_is_ignored(self) -> None:
        hourly = {(day(2), 0): {"precipitation": 20.0}, (day(-1), 12): {"precipitation": 20.0}}
        assert advice(run(make_payload(hourly=hourly)), "hold_irrigation") is None

    def test_last_hour_inside_the_window_counts(self) -> None:
        response = run(make_payload(hourly={(day(1), 23): {"precipitation": 10.0}}))
        assert advice(response, "hold_irrigation") is not None

    def test_window_starts_at_the_current_hour(self) -> None:
        # 13:00 local on 26 Nov: rain at 05:00 today has already fallen.
        now = datetime(2026, 11, 26, 7, 30, tzinfo=timezone.utc)
        response = run(make_payload(hourly={(D, 5): {"precipitation": 12.0}}), now=now)
        assert advice(response, "hold_irrigation") is None


# --- Irrigation window -----------------------------------------------------------------------------------------


class TestIrrigationWindow:
    def test_three_calmest_dry_days_in_date_order(self) -> None:
        rain = [0.0, 5.0, 0.99, 1.0, 0.0, 0.0, 2.0]
        wind = [12.0, 3.0, 5.0, 2.0, 8.0, 9.0, 1.0]
        payload = make_payload(
            daily={day(i): {"precipitation_sum": rain[i], "wind_speed_10m_max": wind[i]} for i in range(7)}
        )
        window = advice(run(payload), "irrigation_window")
        # Dry (under 1 mm): days 0, 2, 4, 5 (1.0 mm is not under the limit). Calmest three: 2 (5), 4 (8), 5 (9).
        assert window.dates == [day(2), day(4), day(5)]
        assert window.severity == "advice"
        assert "less than 1 mm of rain" in window.message

    def test_exactly_one_mm_is_not_dry(self) -> None:
        payload = make_payload(daily={day(i): {"precipitation_sum": 1.0} for i in range(7)})
        assert advice(run(payload), "irrigation_window") is None

    def test_fewer_than_three_dry_days(self) -> None:
        payload = make_payload(daily={day(i): {"precipitation_sum": 3.0} for i in range(1, 7)})
        assert advice(run(payload), "irrigation_window").dates == [D]

    def test_past_days_are_not_offered(self) -> None:
        payload = make_payload(daily={day(i): {"precipitation_sum": 5.0} for i in range(7)})
        assert advice(run(payload), "irrigation_window") is None


# --- Heat and cold ---------------------------------------------------------------------------------------------


class TestWarnings:
    def test_heat_boundary(self) -> None:
        response = run(
            make_payload(
                daily={
                    day(1): {"temperature_2m_max": 38.0},
                    day(2): {"temperature_2m_max": 37.9},
                    day(-2): {"temperature_2m_max": 44.0},
                }
            )
        )
        heat = advice(response, "heat_warning")
        assert heat.dates == [day(1)] and heat.severity == "warning"
        assert "38 C or more" in heat.message

    def test_cold_boundary(self) -> None:
        response = run(
            make_payload(
                daily={
                    day(3): {"temperature_2m_min": 4.0},
                    day(4): {"temperature_2m_min": 4.1},
                    day(-1): {"temperature_2m_min": -2.0},
                }
            )
        )
        cold = advice(response, "cold_warning")
        assert cold.dates == [day(3)] and cold.severity == "warning"
        assert "4 C or lower" in cold.message

    def test_no_warnings_in_normal_weather(self) -> None:
        response = run(make_payload())
        assert advice(response, "heat_warning") is None and advice(response, "cold_warning") is None


# --- Spray windows ---------------------------------------------------------------------------------------------


class TestSprayWindows:
    def test_calm_dry_days_give_one_window_per_day(self) -> None:
        response = run(make_payload())
        assert len(response.spray_windows) == 7
        assert all((w.start_hour, w.end_hour) == (6, 19) for w in response.spray_windows)
        spray = advice(response, "spray_window")
        assert spray.severity == "info" and spray.dates == [day(i) for i in range(7)]

    def test_hours_outside_6_to_19_are_excluded(self) -> None:
        assert hours_of(spray_day(good(range(0, 24)))) == [(6, 19)]

    def test_minimum_two_hours(self) -> None:
        assert spray_day(good(range(9, 10))) == []
        assert hours_of(spray_day(good(range(9, 11)))) == [(9, 11)]

    def test_separate_runs_make_separate_windows(self) -> None:
        overrides = {**good(range(7, 10)), **good(range(14, 17))}
        assert hours_of(spray_day(overrides)) == [(7, 10), (14, 17)]

    def test_wind_boundary_15_is_fine_and_above_is_not(self) -> None:
        assert hours_of(spray_day(good(range(8, 10), wind_speed_10m=15.0))) == [(8, 10)]
        assert spray_day(good(range(8, 10), wind_speed_10m=15.1)) == []

    def test_temperature_boundary_35_is_fine_and_above_is_not(self) -> None:
        assert len(spray_day(good(range(8, 10), temperature_2m=35.0))) == 1
        assert spray_day(good(range(8, 10), temperature_2m=35.1)) == []

    def test_rain_chance_must_be_under_30(self) -> None:
        assert spray_day(good(range(8, 10), precipitation_probability=30.0)) == []
        assert len(spray_day(good(range(8, 10), precipitation_probability=29.9))) == 1

    def test_rain_chance_looks_six_hours_ahead(self) -> None:
        base = {"precipitation_probability": 10.0}
        overrides = good(range(6, 19))
        overrides[10] = {"wind_speed_10m": 8.0, "precipitation_probability": 30.0}
        # Hours 5..10 see hour 10 in their next six hours, so the run only starts at 11.
        assert hours_of(spray_day(overrides, default=base)) == [(11, 19)]
        overrides[10] = {"wind_speed_10m": 8.0, "precipitation_probability": 29.0}
        assert hours_of(spray_day(overrides, default=base)) == [(6, 19)]

    def test_rain_chance_beyond_six_hours_does_not_matter(self) -> None:
        base = {"precipitation_probability": 10.0}
        overrides = good(range(6, 19))
        overrides[14] = {"wind_speed_10m": 8.0, "precipitation_probability": 80.0}
        # Hours 9..14 see hour 14 within their next six hours; hours 6..8 do not (8 + 5 = 13).
        assert hours_of(spray_day(overrides, default=base)) == [(6, 9), (15, 19)]

    def test_lookahead_reaches_into_the_next_day(self) -> None:
        hourly = {(day(1), h): {"wind_speed_10m": 8.0} for h in range(6, 19)}
        hourly[(day(1), 23)] = {"precipitation_probability": 90.0}
        response = run(make_payload(hourly_default={"wind_speed_10m": 30.0}, hourly=hourly))
        # 23:00 is outside the spray hours, so it only matters through the look-ahead: hours 18 see 18..23.
        assert hours_of([w for w in response.spray_windows if w.date == day(1)]) == [(6, 18)]

    def test_missing_data_means_not_good(self) -> None:
        assert spray_day(good(range(8, 10), wind_speed_10m=None)) == []
        assert spray_day(good(range(8, 10), temperature_2m=None)) == []
        # No rain chance at all for the hour and the hours after it: no advice. A single gap is covered by
        # its neighbours in the look-ahead.
        assert spray_day(good(range(8, 10)), default={"precipitation_probability": None}) == []

    def test_a_gap_splits_a_run(self) -> None:
        overrides = good(range(7, 14))
        overrides[10] = {"wind_speed_10m": None}
        assert hours_of(spray_day(overrides)) == [(7, 10), (11, 14)]

    def test_hours_already_gone_today_are_skipped(self) -> None:
        now = datetime(2026, 11, 26, 7, 30, tzinfo=timezone.utc)  # 13:00 local
        today = [w for w in run(make_payload(), now=now).spray_windows if w.date == D]
        assert hours_of(today) == [(13, 19)]

    def test_past_days_never_get_spray_windows(self) -> None:
        assert all(w.date >= D for w in run(make_payload()).spray_windows)

    def test_no_good_hours_says_so(self) -> None:
        response = run(make_payload(hourly_default={"wind_speed_10m": 30.0}))
        spray = advice(response, "spray_window")
        assert response.spray_windows == []
        assert spray.severity == "info" and spray.dates == []
        assert spray.message.startswith("No good spray hours in the next 7 days")

    def test_message_uses_the_rule_values(self) -> None:
        message = advice(run(make_payload()), "spray_window").message
        assert "15 km/h or less" in message and "under 30 percent" in message and "35 C or lower" in message
        assert "and 4 more" in message


# --- Message wording -------------------------------------------------------------------------------------------


def test_messages_do_not_name_any_reference_platform() -> None:
    payload = make_payload(
        hourly={(D, 10): {"precipitation": 12.0}},
        daily={day(1): {"temperature_2m_max": 40.0, "temperature_2m_min": 2.0}},
    )
    text = " ".join(a.message for a in run(payload).advice).lower()
    assert "farmonaut" not in text and "open-meteo" not in text


# --- HTTP ------------------------------------------------------------------------------------------------------


@pytest.fixture
def no_retry_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(weather_service.asyncio, "sleep", AsyncMock())


@pytest.mark.asyncio
class TestBuildForecastHttp:
    async def test_one_call_with_the_expected_query(self, httpx_mock: HTTPXMock) -> None:
        httpx_mock.add_response(json=make_payload())

        response = await build_forecast(farm_geo_df=FARM, now=NOW_AT_LOCAL_MIDNIGHT)

        requests = httpx_mock.get_requests()
        assert len(requests) == 1
        query = dict(requests[0].url.params)
        assert str(requests[0].url).startswith(get_settings().open_meteo_forecast_url)
        assert query["forecast_days"] == "7" and query["past_days"] == "5" and query["timezone"] == "auto"
        assert float(query["latitude"]) == pytest.approx(17.49)
        assert float(query["longitude"]) == pytest.approx(74.51)
        assert query["hourly"].split(",") == list(forecast_service.HOURLY_VARIABLES)
        assert query["daily"].split(",") == list(forecast_service.DAILY_VARIABLES)
        assert (len(response.past), len(response.forecast)) == (5, 7)
        assert (response.latitude, response.longitude) == pytest.approx((17.49, 74.51))

    async def test_server_error_becomes_domain_error(self, httpx_mock: HTTPXMock, no_retry_wait: None) -> None:
        httpx_mock.add_response(status_code=503, text="busy", is_reusable=True)
        with pytest.raises(DomainError) as error:
            await build_forecast(farm_geo_df=FARM, now=NOW_AT_LOCAL_MIDNIGHT)
        assert error.value.details["status_code"] == 503
        assert error.value.details["attempts"] == weather_service.DEFAULT_MAX_RETRIES + 1

    async def test_client_error_is_not_retried(self, httpx_mock: HTTPXMock) -> None:
        httpx_mock.add_response(status_code=400, json={"reason": "bad"})
        with pytest.raises(DomainError) as error:
            await build_forecast(farm_geo_df=FARM, now=NOW_AT_LOCAL_MIDNIGHT)
        assert error.value.details["status_code"] == 400

    async def test_network_failure_becomes_domain_error(self, httpx_mock: HTTPXMock, no_retry_wait: None) -> None:
        httpx_mock.add_exception(httpx.ConnectError("no route"), is_reusable=True)
        with pytest.raises(DomainError, match="request failed"):
            await build_forecast(farm_geo_df=FARM, now=NOW_AT_LOCAL_MIDNIGHT)

    async def test_answer_without_hourly_data_is_rejected(self, httpx_mock: HTTPXMock) -> None:
        payload = make_payload()
        del payload["hourly"]
        httpx_mock.add_response(json=payload)
        with pytest.raises(DomainError, match="missing hourly data"):
            await build_forecast(farm_geo_df=FARM, now=NOW_AT_LOCAL_MIDNIGHT)

    async def test_non_object_answer_is_rejected(self, httpx_mock: HTTPXMock) -> None:
        httpx_mock.add_response(json=[1, 2, 3])
        with pytest.raises(DomainError):
            await build_forecast(farm_geo_df=FARM, now=NOW_AT_LOCAL_MIDNIGHT)
