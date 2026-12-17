"""Crop growth stage from a sowing date (shared contract between scoring and the API).

Stages, in order: "establishment", "vegetative", "reproductive", "maturity".
Returns None when the sowing date is unknown or the crop has no stage model, which means
"do not apply stage-specific rules" (callers must treat None as unknown, never as a stage).

IMPORTANT: the boundaries below are APPROXIMATE, broad defaults per crop category, in days after
sowing (DAS). They are not calibrated to a variety, season, sowing method or region, and real
crops can be weeks earlier or later. Use them only to soften or sharpen advice, never as a diagnosis.

Each tuple holds the first day (DAS) of the vegetative, reproductive and maturity stages. Days
before the first value (including sowing day, DAS 0) are "establishment". Maturity has no end.
Perennial and orchard categories (fruits_*) have no annual cycle and return None.
"""

from __future__ import annotations

from datetime import date

STAGES: tuple[str, ...] = ("establishment", "vegetative", "reproductive", "maturity")

# category -> (vegetative starts, reproductive starts, maturity starts), in days after sowing.
_STAGE_STARTS: dict[str, tuple[int, int, int]] = {
    "cereals_c3_temperate": (25, 70, 110),
    "cereals_c4_tropical": (20, 55, 90),
    "cereals_paddy_rice": (25, 65, 100),  # counted from sowing; transplanted fields run similar
    "legumes_cool_season": (20, 55, 95),
    "legumes_warm_season": (20, 45, 75),
    "oilseeds_cool": (20, 50, 90),
    "oilseeds_warm": (20, 55, 95),
    "vegetables_cool": (15, 45, 75),
    "vegetables_warm": (20, 50, 85),
    "tubers_temperate": (20, 50, 90),
    "tubers_tropical": (30, 90, 180),
}


def growth_stage(crop_category: str | None, sowing_date: date | None, as_of: date) -> str | None:
    """Return the growth stage on ``as_of`` for a crop sown on ``sowing_date`` (None if unknown)."""
    if crop_category is None or sowing_date is None:
        return None
    starts = _STAGE_STARTS.get(crop_category)
    if starts is None:
        return None
    das = (as_of - sowing_date).days
    if das < 0:
        return None
    stage_index = sum(1 for start in starts if das >= start)
    return STAGES[stage_index]
