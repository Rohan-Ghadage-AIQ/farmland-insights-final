"""Regression tests for the scoring and advice accuracy fixes (docs/accuracy-review.md, section A).

Test inventory:
    TestScoreDirection         per-parameter direction (higher / lower / two-sided) in the CPI
    TestScoreAnchors           re-anchored scale: healthy values score Good, SAVI can reach Good
    TestRelativeInFieldIndices vci/tci/vhi are display-only ranks, nddi uses the NIR-SWIR index
    TestWeatherUnits           rain/ET units match the climatology; SPI/SPEI are not pinned at the clip
    TestPayoutRetired          payout is gone from advice, CPI and derived values
    TestStageRules             stage-aware suppression of sowing and nitrogen advice
    TestUnknownGivesNoAdvice   missing data returns a neutral text
    TestPaddy                  rice category and flooded-field logic
"""

from __future__ import annotations

from datetime import date

import pytest

from app.services import analytics_service as svc
from app.services import growth_stage as growth_stage_module
from app.services import weather_service
from app.services.thresholds import load_advisory_thresholds
from app.utils.analytics_constants import (
    CLUSTER_PARAMS,
    NEEDS_SOWING_DATE_TEXT,
    NO_DATA_TEXT,
    PARAM_TO_CLUSTER,
    RELATIVE_IN_FIELD_PARAMS,
)

PADDY = "cereals_paddy_rice"
WHEAT = "cereals_c3_temperate"


def _index(crop: str = WHEAT):
    return svc.build_threshold_index(load_advisory_thresholds(), crop)


def _score(parameter: str, value: float, crop: str = WHEAT) -> float:
    payload = load_advisory_thresholds()
    result = svc.score_parameter(parameter, value, _index(crop)[parameter], payload.get("parameter_directions"))
    assert result is not None
    return result


class TestScoreDirection:
    def test_heat_above_the_crop_maximum_no_longer_scores_perfect(self) -> None:
        assert _score("t2m", 21.0) == pytest.approx(1.0)  # inside the optimal 18-24 range
        assert _score("t2m", 40.0) == 0.0  # far above the maximum: used to score 1.0
        assert _score("t2m", 10.0) == 0.0  # and far below

    def test_lower_is_better_parameters_are_inverted(self) -> None:
        assert _score("swdi", 0.1) > _score("swdi", 0.9)
        assert _score("swdi", 0.1) >= 0.7  # a small soil water deficit is good
        assert _score("swdi", 1.0) == 0.0

    def test_waterlogging_scores_low_for_upland_crops(self) -> None:
        assert _score("soil_moist", 0.45) == pytest.approx(1.0)
        assert _score("soil_moist", 0.6) == 0.0  # soil moisture used to score 1.0 when saturated

    def test_directions_come_from_the_json_then_the_code_table_then_a_safe_default(self) -> None:
        assert svc.get_parameter_direction("ndvi", {"ndvi": "lower_is_better"}) == "lower_is_better"
        assert svc.get_parameter_direction("ndvi", {}) == "higher_is_better"
        assert svc.get_parameter_direction("swdi") == "lower_is_better"
        assert svc.get_parameter_direction("t2m") == "two_sided"
        assert svc.get_parameter_direction("some_new_parameter") == "higher_is_better"
        assert svc.get_parameter_direction("ndvi", {"ndvi": "nonsense"}) == "higher_is_better"

    def test_every_scored_parameter_has_a_direction_in_the_json(self) -> None:
        directions = load_advisory_thresholds()["parameter_directions"]
        missing = [p for p in PARAM_TO_CLUSTER if p not in directions]
        assert missing == []

    def test_cpi_uses_directions(self) -> None:
        index = _index()
        hot = svc.calculate_grid_cpi_scores({"t2m": 40.0}, index)
        mild = svc.calculate_grid_cpi_scores({"t2m": 21.0}, index)
        assert hot["Environmental"] < mild["Environmental"]


class TestScoreAnchors:
    def test_healthy_wheat_ndvi_is_no_longer_bad(self) -> None:
        assert _score("ndvi", 0.65) >= 0.70
        assert _score("ndvi", 0.60) >= 0.70  # the optimal lower bound
        assert _score("ndvi", 0.40) == pytest.approx(0.40)  # the low cut-off
        assert _score("ndvi", 0.15) == 0.0  # clearly poor

    def test_score_is_monotonic_for_higher_is_better(self) -> None:
        values = [i / 100 for i in range(0, 101, 5)]
        scores = [_score("ndvi", v) for v in values]
        assert scores == sorted(scores)

    @pytest.mark.parametrize("crop", sorted(load_advisory_thresholds()["base_thresholds"]))
    def test_savi_can_reach_good_with_realistic_values(self, crop: str) -> None:
        if "savi" not in _index(crop):
            pytest.skip("no savi rule")
        for value in (0.6, 0.75, 0.9):
            assert _score("savi", value, crop) >= 0.70

    def test_missing_anchors_keep_the_old_scale_and_are_listed(self) -> None:
        from tests.helpers import threshold_rule

        rule = threshold_rule("ndvi", 0.4, 1.0)  # optimal_range is "" so there is no anchor
        assert svc.scoring_anchors(rule, "higher_is_better") is None
        assert svc.score_parameter("ndvi", 0.7, rule) == pytest.approx(0.5)  # (0.7 - 0.4) / 0.6, old behaviour

        payload = {
            "base_thresholds": {"crop_x": [["ndvi", 0.4, 1.0, "", "<0.4", "0.4-0.8", ">0.8", "a", "b", "c", "d"]]},
            "sar_thresholds": {},
            "derived_thresholds": {},
        }
        assert svc.uncalibrated_parameters(payload) == ["crop_x/ndvi"]

    def test_uncalibrated_parameters_helper_on_the_real_file(self) -> None:
        listed = svc.uncalibrated_parameters()
        assert isinstance(listed, list)
        assert all("/" in item for item in listed)
        for crop in load_advisory_thresholds()["base_thresholds"]:
            for key_parameter in ("ndvi", "savi", "evi", "ndmi", "swdi"):
                assert f"{crop}/{key_parameter}" not in listed

    def test_module_docstring_warns_about_calibration(self) -> None:
        assert "NOT been calibrated" in (svc.__doc__ or "")


class TestRelativeInFieldIndices:
    def test_a_uniform_field_never_produces_a_drought_cell(self) -> None:
        metrics = {i: {"ndvi": 0.7, "lst": 30.0} for i in range(5)}
        derived = svc.calculate_derived_indices(
            metrics, crop_category=WHEAT, threshold_index={}
        )
        for row in derived.values():
            assert row["vci"] == 50.0 and row["tci"] == 50.0 and row["vhi"] == 50.0

    def test_noise_level_spread_is_treated_as_uniform(self) -> None:
        metrics = {1: {"ndvi": 0.700, "lst": 30.00}, 2: {"ndvi": 0.705, "lst": 30.1}}
        derived = svc.calculate_derived_indices(metrics, crop_category=WHEAT, threshold_index={})
        assert derived[1]["vci"] == 50.0 and derived[2]["vci"] == 50.0

    def test_relative_indices_never_reach_cpi_or_advice(self) -> None:
        for name in RELATIVE_IN_FIELD_PARAMS:
            assert name not in PARAM_TO_CLUSTER
            assert all(name not in params for params in CLUSTER_PARAMS.values())
        index = _index()
        advisories = svc.evaluate_parameter_advisories({"vci": 0.0, "tci": 0.0, "vhi": 0.0}, index)
        assert not set(RELATIVE_IN_FIELD_PARAMS) & set(advisories)
        scores = svc.calculate_grid_cpi_scores({"vci": 0.0, "tci": 0.0, "vhi": 0.0}, index)
        assert set(scores.values()) == {0.0}

    def test_values_are_still_returned_for_map_display(self) -> None:
        metrics = {1: {"ndvi": 0.5, "lst": 30.0}, 2: {"ndvi": 0.8, "lst": 36.0}}
        derived = svc.calculate_derived_indices(metrics, crop_category=WHEAT, threshold_index={})
        assert derived[1]["vci"] == 0.0 and derived[2]["vci"] == 100.0
        assert derived[1]["tci"] == 100.0 and derived[2]["tci"] == 0.0

    def test_nddi_uses_ndmi_not_the_green_nir_ndwi(self) -> None:
        derived = svc.calculate_derived_indices(
            {1: {"ndvi": 0.7, "ndmi": 0.3, "ndwi": -0.6}}, crop_category=WHEAT, threshold_index={}
        )
        assert derived[1]["nddi"] == pytest.approx(0.4)

    def test_nddi_without_ndmi_uses_the_farmonaut_nir_swir_index_or_is_omitted(self) -> None:
        only_green = svc.calculate_derived_indices(
            {1: {"ndvi": 0.7, "ndwi": 0.3}}, crop_category=WHEAT, threshold_index={}
        )
        assert "nddi" not in only_green[1]
        swir22 = svc.calculate_derived_indices(
            {1: {"ndvi": 0.7, "ndwi_farmonaut": 0.3}}, crop_category=WHEAT, threshold_index={}
        )
        assert swir22[1]["nddi"] == pytest.approx(0.4)

    @pytest.mark.parametrize(("ndvi", "ndmi"), [(0.2, -0.2), (0.05, 0.02), (-0.3, 0.1), (0.0, 0.0)])
    def test_nddi_denominator_guard(self, ndvi: float, ndmi: float) -> None:
        derived = svc.calculate_derived_indices(
            {1: {"ndvi": ndvi, "ndmi": ndmi}}, crop_category=WHEAT, threshold_index={}
        )
        assert "nddi" not in derived[1]


class TestWeatherUnits:
    def _hourly(self, days: int, rain_mm_per_hour: float, et_mm_per_hour: float = 0.2) -> dict:
        hours = days * 24
        return {
            "hourly": {
                "temperature_2m": [25.0] * hours,
                "relative_humidity_2m": [60.0] * hours,
                "precipitation": [rain_mm_per_hour] * hours,
                "soil_moisture_0_to_1cm": [0.3] * hours,
                "soil_temperature_0cm": [24.0] * hours,
                "evapotranspiration": [et_mm_per_hour] * hours,
            }
        }

    def test_precip_is_a_window_total_and_et_is_per_day(self) -> None:
        means = weather_service.calculate_weather_means(self._hourly(days=2, rain_mm_per_hour=0.5))
        assert means["precip"] == pytest.approx(0.5 * 48)
        assert means["et_actual"] == pytest.approx(0.2 * 24)
        assert means["t2m"] == pytest.approx(25.0)

    def test_spi_and_spei_are_not_pinned_at_the_clip_for_normal_rain(self) -> None:
        days = 30
        # Normal 30-day rain: 100 mm. The old hourly mean (0.14 mm) against a 100 mm mean gave z = -2.5, clipped to -2.
        payload = self._hourly(days=days, rain_mm_per_hour=100.0 / (days * 24), et_mm_per_hour=4.0 / 24)
        means = weather_service.calculate_weather_means(payload)
        climatology = {
            "precip": {"mean": 100.0, "sd": 40.0},
            "water_balance": {"mean": -20.0, "sd": 45.0},
            "t2m": {"mean": 25.0, "sd": 2.0},
        }
        derived = svc.calculate_derived_indices(
            {1: dict(means)},
            crop_category=WHEAT,
            threshold_index={},
            hourly_weather=payload,
            weather_climatology=climatology,
            analysis_days=days,
        )
        assert derived[1]["spi"] == pytest.approx(0.0, abs=1e-6)
        # water balance 100 - 4 mm/day * 30 = -20 -> exactly the normal
        assert derived[1]["spei"] == pytest.approx(0.0, abs=1e-6)
        assert abs(derived[1]["spi"]) < 2.0 and abs(derived[1]["spei"]) < 2.0

    def test_wet_and_dry_windows_move_the_z_scores_both_ways(self) -> None:
        def spi_for(total_mm: float) -> float:
            derived = svc.calculate_derived_indices(
                {1: {"precip": total_mm, "et_actual": 4.0}},
                crop_category=WHEAT,
                threshold_index={},
                weather_climatology={"precip": {"mean": 100.0, "sd": 40.0}},
                analysis_days=30,
            )
            return derived[1]["spi"]

        assert spi_for(60.0) == pytest.approx(-1.0)
        assert spi_for(140.0) == pytest.approx(1.0)

    def test_crti_does_not_scale_with_the_number_of_grids(self) -> None:
        def crti(grid_count: int) -> float:
            metrics = {i: {"precip": 80.0} for i in range(grid_count)}
            derived = svc.calculate_derived_indices(metrics, crop_category=WHEAT, threshold_index={})
            return derived[0]["crti"]

        assert crti(1) == crti(10) == crti(200) == pytest.approx(80.0)

    def test_cmi_compares_window_totals(self) -> None:
        derived = svc.calculate_derived_indices(
            {1: {"precip": 90.0, "et_actual": 3.0}}, crop_category=WHEAT, threshold_index={}, analysis_days=30
        )
        assert derived[1]["cmi"] == pytest.approx(0.0)  # 90 mm rain, 3 mm/day x 30 days = 90 mm ET

    def test_aggregation_report_counts_valid_hours(self) -> None:
        payload = self._hourly(days=1, rain_mm_per_hour=0.1)
        payload["hourly"]["precipitation"][3] = None
        payload["hourly"]["precipitation"][4] = None
        summary = weather_service.summarize_weather_aggregation(payload, expected_hours=24)
        assert summary["precip"]["valid_hours"] == 22
        assert summary["precip"]["expected_hours"] == 24
        assert "mm per window" in summary["precip"]["unit"]
        assert summary["t2m"]["valid_hours"] == 24

    @pytest.mark.asyncio
    async def test_hourly_requests_use_local_day_boundaries(self, monkeypatch: pytest.MonkeyPatch) -> None:
        seen: list[dict] = []

        async def fake_request(*, client, url, params, timeout_seconds, max_retries):
            seen.append(dict(params))
            return {"hourly": {"temperature_2m": [20.0]}, "daily": {"time": ["2020-01-01"]}}

        monkeypatch.setattr(weather_service, "_request_open_meteo", fake_request)
        await weather_service.fetch_archive_weather(21.0, 79.0, date(2026, 1, 1), date(2026, 1, 2))
        await weather_service.fetch_forecast_weather(21.0, 79.0, date(2026, 1, 1), date(2026, 1, 2))
        await weather_service.fetch_archive_daily_weather(21.0, 79.0, date(2020, 1, 1), date(2020, 1, 2))
        assert [params["timezone"] for params in seen] == ["auto", "auto", "auto"]


class TestPayoutRetired:
    def test_payout_is_not_computed(self) -> None:
        derived = svc.calculate_derived_indices(
            {1: {"precip": 0.0, "t2m": 50.0}},
            crop_category=WHEAT,
            threshold_index=_index(),
            analysis_days=5,
        )
        assert "payout" not in derived[1]

    def test_payout_is_not_in_clusters_json_or_advice(self) -> None:
        assert "payout" not in PARAM_TO_CLUSTER
        assert "payout" not in load_advisory_thresholds()["derived_thresholds"]
        advisories = svc.evaluate_parameter_advisories({"payout": 1.0}, _index())
        assert "payout" not in advisories
        assert all(
            "claim" not in advisory.recommended_action.lower() for advisory in advisories.values()
        )


@pytest.fixture
def no_stage(monkeypatch: pytest.MonkeyPatch) -> None:
    """The real growth_stage() raises NotImplementedError until the other engineer ships it."""

    def _raise(*args, **kwargs):
        raise NotImplementedError

    monkeypatch.setattr(growth_stage_module, "growth_stage", _raise)


class TestStageRules:
    def _actions(self, metrics: dict, stage: str | None, crop: str = WHEAT) -> dict[str, str]:
        return svc.evaluate_advisory_actions_only(metrics, _index(crop), stage=stage)

    def test_growth_stage_wrapper_treats_not_implemented_as_none(self, no_stage: None) -> None:
        assert svc.resolve_growth_stage(WHEAT, date(2026, 1, 1), date(2026, 2, 1)) is None

    def test_growth_stage_wrapper_passes_a_known_stage_through(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(growth_stage_module, "growth_stage", lambda crop, sown, as_of: "vegetative")
        assert svc.resolve_growth_stage(WHEAT, date(2026, 1, 1), date(2026, 2, 1)) == "vegetative"
        monkeypatch.setattr(growth_stage_module, "growth_stage", lambda crop, sown, as_of: "bogus")
        assert svc.resolve_growth_stage(WHEAT, date(2026, 1, 1), date(2026, 2, 1)) is None

    def test_sowing_advice_only_in_establishment(self) -> None:
        cold = {"t2m": 10.0}  # wheat t2m Low -> "Delay sowing by 5 days"
        assert "sowing" in self._actions(cold, "establishment")["t2m"].lower()
        for stage in ("vegetative", "reproductive", "maturity"):
            assert self._actions(cold, stage)["t2m"] == f"No sowing action: crop is at the {stage} stage"

    def test_no_sowing_advice_without_a_stage(self) -> None:
        assert self._actions({"t2m": 10.0}, None)["t2m"] == NEEDS_SOWING_DATE_TEXT

    def test_nitrogen_advice_is_dropped_in_establishment_and_maturity(self) -> None:
        # Wording change (docs/india-advisory-proposal.md): low NDVI no longer mentions fertilizer, so the
        # nitrogen stage rule is now exercised with low NDRE, which keeps "before adding fertilizer".
        low_ndre = {"ndre": 0.1}
        assert "fertilizer" in self._actions(low_ndre, "vegetative")["ndre"]
        assert "fertilizer" in self._actions(low_ndre, "reproductive")["ndre"]
        assert self._actions(low_ndre, "establishment")["ndre"] == "No nitrogen action at the establishment stage"
        assert self._actions(low_ndre, "maturity")["ndre"] == "No nitrogen action at the maturity stage"

    def test_nitrogen_dose_advice_needs_a_stage(self) -> None:
        # The shipped texts hold no doses any more, so test the rule on an explicit dose order.
        for action in ("Apply urea to low zones", "Top-dress low zones"):
            assert (
                svc.apply_stage_rules(parameter="ndvi", condition="Low", action=action, crop_category=WHEAT, stage=None)
                == NEEDS_SOWING_DATE_TEXT
            )

    def test_non_sowing_non_nitrogen_advice_is_untouched_without_a_stage(self) -> None:
        # ndvi Moderate text is "Routine scout for pests"
        assert self._actions({"ndvi": 0.6}, None)["ndvi"] == "Routine scout for pests"
        assert self._actions({"swdi": 0.9}, None)["swdi"] == _index()["swdi"].high_action

    def test_stage_is_keyword_only_and_optional(self) -> None:
        with pytest.raises(TypeError):
            svc.evaluate_parameter_advisories({"ndvi": 0.5}, _index(), "vegetative")  # type: ignore[misc]
        assert svc.evaluate_parameter_advisories({"ndvi": 0.5}, _index())["ndvi"].condition == "Moderate"

    def test_stage_threads_through_the_full_analysis(self) -> None:
        payload = load_advisory_thresholds()
        result = svc.analyze_grid_metrics(
            {1: {"ndre": 0.1}}, crop_category=WHEAT, threshold_payload=payload, stage="maturity"
        )  # low NDRE (not NDVI) carries the fertilizer wording since the advice wording change
        assert result[1].advisories["ndre"].recommended_action == "No nitrogen action at the maturity stage"
        result = svc.analyze_grid_metrics({1: {"t2m": 10.0}}, crop_category=WHEAT, threshold_payload=payload)
        assert result[1].advisories["t2m"].recommended_action == NEEDS_SOWING_DATE_TEXT


class TestUnknownGivesNoAdvice:
    def test_unknown_condition_is_neutral(self) -> None:
        rule = _index()["ndvi"]
        assert svc._condition_to_action(rule, "Unknown") == NO_DATA_TEXT
        assert NO_DATA_TEXT not in (rule.low_action, rule.moderate_action, rule.high_action, rule.critical_action)

    def test_missing_values_never_return_a_critical_action(self) -> None:
        for crop in load_advisory_thresholds()["base_thresholds"]:
            index = _index(crop)
            for stage in (None, "vegetative"):
                advisories = svc.evaluate_parameter_advisories({}, index, stage=stage)
                assert advisories
                for parameter, advisory in advisories.items():
                    assert advisory.condition == "Unknown"
                    assert advisory.value is None
                    assert advisory.recommended_action == NO_DATA_TEXT, (crop, parameter)


class TestPaddy:
    def test_paddy_category_is_in_the_thresholds_and_has_the_standard_parameters(self) -> None:
        payload = load_advisory_thresholds()
        assert PADDY in payload["base_thresholds"]
        index = _index(PADDY)
        for parameter in ("ndvi", "savi", "ndmi", "soil_moist", "t2m", "swdi", "rsm", "gdd"):
            assert parameter in index

    def test_paddy_gdd_base_is_10(self) -> None:
        assert svc.get_gdd_t_base(PADDY) == 10.0

    def test_paddy_matches_the_request_enum_when_it_exists(self) -> None:
        from app.models.requests import CropCategory

        assert load_advisory_thresholds()["base_thresholds"].keys() == {member.value for member in CropCategory}

    @pytest.mark.parametrize("stage", [None, "establishment", "vegetative", "reproductive"])
    def test_no_stop_irrigation_or_drain_alarms_from_wet_values(self, stage: str | None) -> None:
        index = _index(PADDY)
        wet = {"ndmi": 0.95, "soil_moist": 0.95, "rsm": 0.95, "precip": 2000.0, "spi": 2.0, "spei": 2.0}
        for parameter, action in svc.evaluate_advisory_actions_only(wet, index, stage=stage).items():
            lowered = action.lower()
            assert "stop" not in lowered or "n-app" in lowered or "nitrogen" in lowered, (parameter, action)
            assert "pump" not in lowered and "drain" not in lowered and "waterlog" not in lowered, (parameter, action)
            assert "reduce irrigation" not in lowered and "hold irrigation" not in lowered, (parameter, action)

    def test_paddy_water_excess_uses_the_neutral_note(self) -> None:
        actions = svc.evaluate_advisory_actions_only({"rsm": 0.95}, _index(PADDY), stage="vegetative")
        assert actions["rsm"] == "Standing water is normal in paddy; check water depth"

    def test_upland_crops_still_get_waterlogging_advice(self) -> None:
        actions = svc.evaluate_advisory_actions_only({"rsm": 0.95}, _index(WHEAT), stage="vegetative")
        assert "hold irrigation" in actions["rsm"]

    def test_low_ndvi_at_establishment_is_not_a_resow_alarm(self) -> None:
        index = _index(PADDY)
        actions = svc.evaluate_advisory_actions_only(
            {"ndvi": 0.1, "evi": 0.1, "savi": 0.05, "ndre": 0.1, "gndvi": 0.1}, index, stage="establishment"
        )
        for parameter in ("ndvi", "evi", "savi", "ndre", "gndvi"):
            action = actions[parameter]
            lowered = action.lower()
            assert "sow" not in lowered and "seed" not in lowered and "re-sow" not in lowered, (parameter, action)
            assert " n " not in f" {lowered} " and "nitrogen" not in lowered, (parameter, action)
            assert "normal" in lowered

    def test_low_ndvi_for_paddy_without_a_stage_is_never_a_resow_or_dose_order(self) -> None:
        actions = svc.evaluate_advisory_actions_only({"ndvi": 0.1, "evi": 0.1}, _index(PADDY), stage=None)
        assert all("sow" not in a.lower() and "lb/ac" not in a for a in actions.values())

    def test_flooded_paddy_is_not_penalised_for_saturation_in_cpi(self) -> None:
        paddy = svc.calculate_grid_cpi_scores({"soil_moist": 0.8}, _index(PADDY))
        wheat = svc.calculate_grid_cpi_scores({"soil_moist": 0.8}, _index(WHEAT))
        assert paddy["Environmental"] > wheat["Environmental"]
        assert paddy["Environmental"] >= 0.7
