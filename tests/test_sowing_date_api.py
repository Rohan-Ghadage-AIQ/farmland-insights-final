from datetime import date, timedelta

import pytest
from pydantic import ValidationError

from app.api.endpoints.analysis import _accepts_stage, _stage_note, _with_usability
from app.models.requests import SUPPORTED_CROPS, CropCategory, FarmAnalysisRequest
from app.models.responses import FarmAnalysisResponse, SatellitePass
from app.utils.payloads import SAMPLE_FARM_ANALYSIS_REQUEST


def build(**extra) -> FarmAnalysisRequest:
    body = {**SAMPLE_FARM_ANALYSIS_REQUEST, "start_date": "2026-01-10", "end_date": "2026-02-10"}
    body.pop("image_date", None)
    body.update(extra)
    return FarmAnalysisRequest(**body)


def test_sowing_date_optional_and_parsed() -> None:
    assert build().sowing_date is None
    assert build(sowing_date="2026-01-20").sowing_date == date(2026, 1, 20)


def test_sowing_on_end_date_and_after_start_allowed() -> None:
    build(sowing_date="2026-02-10")
    build(sowing_date="2026-01-15")


def test_sowing_after_end_rejected() -> None:
    with pytest.raises(ValidationError, match="cannot be later than the end date"):
        build(sowing_date="2026-02-11")


def test_sowing_too_old_rejected() -> None:
    end = date(2026, 2, 10)
    build(sowing_date=(end - timedelta(days=400)).isoformat())
    with pytest.raises(ValidationError, match="more than 400 days"):
        build(sowing_date=(end - timedelta(days=401)).isoformat())


def test_rice_and_new_crops_resolve() -> None:
    assert CropCategory("cereals_paddy_rice").value == "cereals_paddy_rice"
    expected = {
        "Rice": "cereals_paddy_rice", "dhan": "cereals_paddy_rice", "Paddy": "cereals_paddy_rice",
        "Cotton": "oilseeds_warm", "Tea": "fruits_tropical", "Coffee": "fruits_tropical",
        "Turmeric": "tubers_tropical", "Ginger": "tubers_tropical", "Jute": "oilseeds_warm",
    }
    for name, category in expected.items():
        assert build(crop_category=name).crop_category.value == category
    assert len({c[0] for c in SUPPORTED_CROPS}) == len(SUPPORTED_CROPS)


def test_response_defaults_for_old_clients() -> None:
    fields = FarmAnalysisResponse.model_fields
    assert fields["growth_stage"].default is None and fields["stage_note"].default is None
    assert fields["days_after_sowing"].default is None


def test_stage_notes() -> None:
    assert "No sowing date given" in _stage_note(None, None, None)
    assert _stage_note(date(2026, 1, 1), 45, "vegetative") == "Day 45 after sowing: vegetative stage"


def test_accepts_stage_detection() -> None:
    assert _accepts_stage(lambda *, stage=None: None)
    assert not _accepts_stage(lambda a: None)


def test_satellite_usability() -> None:
    row = {"date": date(2026, 1, 5), "optical": True, "cloud_cover": 12.5, "radar": True}
    out = SatellitePass(**_with_usability(row))
    assert out.usable and out.optical_usable and out.clear_fraction == 0.875
    assert out.sensors == ["Sentinel-2", "Sentinel-1"]
    cloudy = SatellitePass(**_with_usability({**row, "cloud_cover": 80.0, "radar": False}))
    assert cloudy.optical_usable is False and not cloudy.usable
    radar_only = SatellitePass(**_with_usability({**row, "optical": False, "cloud_cover": None}))
    assert radar_only.usable and radar_only.optical_usable is None and radar_only.cloud_basis is None
