from __future__ import annotations

import re

CLUSTER_PARAMS: dict[str, tuple[str, ...]] = {
    "Structural": ("ndvi", "evi", "savi", "rvi", "dprvi", "dpsvi", "csi"),
    "Chlorophyll": ("gndvi", "ndre"),
    # vci/tci/vhi are NOT here on purpose: they are relative-in-field ranks (see RELATIVE_IN_FIELD_PARAMS).
    "Water_Drought": ("ndmi", "swdi", "cmi", "ai_dm", "nddi", "spi", "spei", "rfdi", "rsm"),
    "Environmental": ("t2m", "lst", "rh", "soil_moist", "soil_temp"),
    # "payout" was removed: it fired for any window shorter than a season (not a farm action).
    "Agro_Meteo": ("crti", "gdd", "rwi", "precip", "et_actual"),
}

PARAM_TO_CLUSTER: dict[str, str] = {
    parameter: cluster_name
    for cluster_name, parameters in CLUSTER_PARAMS.items()
    for parameter in parameters
}

# Derived values that are only a rank WITHIN today's field (min/max across the cells). They are still
# returned under their old keys (the frontend shows them) but never feed CPI or advice.
RELATIVE_IN_FIELD_PARAMS: tuple[str, ...] = ("vci", "tci", "vhi")

# Metrics that must no longer be produced or scored.
RETIRED_PARAMS: tuple[str, ...] = ("payout",)

PADDY_CROP_CATEGORY = "cereals_paddy_rice"

T_BASE_BY_CROP_PREFIX: dict[str, float] = {
    "cereals_c3": 5.0,
    "cereals_c4": 10.0,
    "cereals_paddy": 10.0,  # rice, base about 10 C (judgement; confirm with an agronomist)
    "legumes": 5.0,
    "tubers": 7.0,
    "oilseeds": 5.0,
    "fruits": 10.0,
    "vegetables": 5.0,
}

RANGE_PATTERN = re.compile(r"^\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*-\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*$")


# ---- CPI scoring direction -------------------------------------------------------------------
HIGHER_IS_BETTER = "higher_is_better"
LOWER_IS_BETTER = "lower_is_better"
TWO_SIDED = "two_sided"
DEFAULT_DIRECTION = HIGHER_IS_BETTER

# Code table used when the thresholds JSON ("parameter_directions") has no entry for a parameter.
PARAM_DIRECTION: dict[str, str] = {
    "ndvi": HIGHER_IS_BETTER, "evi": HIGHER_IS_BETTER, "savi": HIGHER_IS_BETTER,
    "gndvi": HIGHER_IS_BETTER, "ndre": HIGHER_IS_BETTER, "ndmi": HIGHER_IS_BETTER,
    "rvi": HIGHER_IS_BETTER, "dprvi": HIGHER_IS_BETTER, "dpsvi": HIGHER_IS_BETTER, "csi": HIGHER_IS_BETTER,
    "cmi": HIGHER_IS_BETTER, "ai_dm": HIGHER_IS_BETTER, "spi": HIGHER_IS_BETTER, "spei": HIGHER_IS_BETTER,
    "swdi": LOWER_IS_BETTER, "nddi": LOWER_IS_BETTER, "rfdi": LOWER_IS_BETTER, "payout": LOWER_IS_BETTER,
    "t2m": TWO_SIDED, "lst": TWO_SIDED, "rh": TWO_SIDED, "soil_moist": TWO_SIDED, "soil_temp": TWO_SIDED,
    "rsm": TWO_SIDED, "crti": TWO_SIDED, "gdd": TWO_SIDED, "rwi": TWO_SIDED, "precip": TWO_SIDED,
    "et_actual": TWO_SIDED,
}

# Score at each anchor of the piecewise-linear scale (see analytics_service module docstring).
SCORE_AT_POOR_FLOOR = 0.0
SCORE_AT_LOW_CUTOFF = 0.40
SCORE_AT_OPTIMAL_EDGE = 0.70
SCORE_AT_EXCELLENT = 1.0

# ---- Stage rules (single place) --------------------------------------------------------------
NEEDS_SOWING_DATE_TEXT = "Needs a sowing date for stage-specific advice"
NO_DATA_TEXT = "No data, no advice"
PADDY_WATER_NEUTRAL_TEXT = "Standing water is normal in paddy; check water depth"
PADDY_ESTABLISHMENT_NEUTRAL_TEXT = (
    "Low greenness is normal during paddy establishment (flooded field); no action, recheck once the canopy closes"
)

# Keyword patterns (matched against the advice text of a threshold row).
SOWING_ACTION_PATTERN = r"\b(sow|sowing|re-?sow|re-?sowing|reseed|re-?seeding|seeding|plant|planting)\b"
NITROGEN_ACTION_PATTERN = r"(nitrogen|urea|top-?dress|fertiliz)"  # case-insensitive
NITROGEN_LETTER_PATTERN = r"\bN\b"  # the symbol N, matched case-sensitively ("Apply 15 lb/ac N")
NITROGEN_DOSE_PATTERN = r"([0-9]|top-?dress|\bapply\b|urea)"  # N text that is an actual dose or order
PADDY_WATER_EXCESS_PATTERN = (
    r"(stop (all )?(irrigation|water)|hold irrigation|reduce irrigation|pump out|drain|waterlog|saturation)"
)

# Which stages allow which kind of action once the stage is known.
SOWING_ALLOWED_STAGES: frozenset[str] = frozenset({"establishment"})
NITROGEN_BLOCKED_STAGES: frozenset[str] = frozenset({"establishment", "maturity"})
# Greenness parameters whose Low value is normal while paddy is establishing.
PADDY_GREENNESS_PARAMS: frozenset[str] = frozenset(
    {"ndvi", "evi", "savi", "gndvi", "ndre", "rvi", "dprvi", "dpsvi", "csi"}
)
