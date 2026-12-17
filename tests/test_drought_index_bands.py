"""SPI/SPEI bands must cover the whole scale and the text must match the band."""

from __future__ import annotations

import pytest

from app.services.analytics_service import _classify_value, _condition_to_action, _parse_range
from app.services.thresholds import load_advisory_thresholds

_ROWS = [
    (crop, row)
    for crop, rows in load_advisory_thresholds()["base_thresholds"].items()
    for row in rows
    if row[0] in ("spi", "spei")
]


def _classify(row, value):
    return _classify_value(value, row[4], row[5], row[6])


def test_rows_found() -> None:
    assert len(_ROWS) == 26


@pytest.mark.parametrize(("crop", "row"), _ROWS, ids=[f"{c}/{r[0]}" for c, r in _ROWS])
def test_every_band_parses(crop: str, row: list) -> None:
    for column in row[4:7]:
        assert _parse_range(str(column)) is not None, (crop, column)


@pytest.mark.parametrize(("crop", "row"), _ROWS, ids=[f"{c}/{r[0]}" for c, r in _ROWS])
def test_same_cutoffs_for_every_crop(crop: str, row: list) -> None:
    assert (row[4], row[5], row[6]) == ("<-1.0", "-1-0.5", ">0.5")


@pytest.mark.parametrize(("crop", "row"), _ROWS, ids=[f"{c}/{r[0]}" for c, r in _ROWS])
def test_values_land_in_the_right_band(crop: str, row: list) -> None:
    assert _classify(row, -1.8) == "Low"
    assert _classify(row, -0.5) == "Moderate"
    assert _classify(row, 0.2) == "Moderate"  # normal, not "above average"
    assert _classify(row, 0.4) == "Moderate"
    assert _classify(row, 0.8) == "High"


@pytest.mark.parametrize(("crop", "row"), _ROWS, ids=[f"{c}/{r[0]}" for c, r in _ROWS])
def test_text_matches_band(crop: str, row: list) -> None:
    class _Rule:
        low_action, moderate_action, high_action = row[7], row[8], row[9]

    low = _condition_to_action(_Rule, "Low")  # type: ignore[arg-type]
    normal = _condition_to_action(_Rule, "Moderate")  # type: ignore[arg-type]
    high = _condition_to_action(_Rule, "High")  # type: ignore[arg-type]
    assert "below normal" in low
    assert "close to normal" in normal and "ask your KVK" not in normal
    assert "ask your KVK" not in high
    if crop == "cereals_paddy_rice":
        assert "Standing water is normal" in high  # paddy keeps its own wet-side text
        return
    assert "above average" in high
    if row[0] == "spei":
        assert all(t.startswith("Water balance") for t in (low, normal, high))
    else:
        assert all(t.startswith("Rain so far") for t in (low, normal, high))


def test_normal_rain_text_never_sends_farmer_to_kvk() -> None:
    for crop, rows in load_advisory_thresholds()["base_thresholds"].items():
        for row in rows:
            if row[0] in ("spi", "spei", "precip"):
                assert "ask your KVK" not in row[8], (crop, row[0])


def test_unused_critical_text_is_never_returned() -> None:
    """The 4th text column is not reachable; if it ever becomes reachable, review its wording first."""

    class _Rule:
        low_action, moderate_action, high_action, critical_action = "L", "M", "H", "CRITICAL"

    for condition in ("Low", "Moderate", "High", "Unknown", "Critical"):
        assert _condition_to_action(_Rule, condition) != "CRITICAL"  # type: ignore[arg-type]
