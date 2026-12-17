from datetime import date, timedelta

import pytest

from app.models.requests import CropCategory
from app.services.growth_stage import STAGES, _STAGE_STARTS, growth_stage

SOWN = date(2026, 6, 1)


def at(category: str, das: int) -> str | None:
    return growth_stage(category, SOWN, as_of=SOWN + timedelta(days=das))


@pytest.mark.parametrize("category", sorted(_STAGE_STARTS))
def test_boundaries_for_every_category(category: str) -> None:
    veg, rep, mat = _STAGE_STARTS[category]
    assert 0 < veg < rep < mat
    assert at(category, 0) == "establishment"
    assert at(category, veg - 1) == "establishment"
    assert at(category, veg) == "vegetative"
    assert at(category, rep - 1) == "vegetative"
    assert at(category, rep) == "reproductive"
    assert at(category, mat - 1) == "reproductive"
    assert at(category, mat) == "maturity"
    assert at(category, 1000) == "maturity"


def test_every_category_is_modelled_or_perennial() -> None:
    for category in CropCategory:
        if category.value.startswith("fruits_"):
            assert at(category.value, 100) is None
        else:
            assert category.value in _STAGE_STARTS


def test_none_cases() -> None:
    assert growth_stage("cereals_c3_temperate", None, as_of=SOWN) is None
    assert growth_stage("cereals_c3_temperate", SOWN, as_of=SOWN - timedelta(days=1)) is None
    assert growth_stage("not_a_category", SOWN, as_of=SOWN) is None
    assert growth_stage(None, SOWN, as_of=SOWN) is None


def test_all_stages_reachable() -> None:
    assert {at("cereals_paddy_rice", d) for d in range(0, 200)} == set(STAGES)
