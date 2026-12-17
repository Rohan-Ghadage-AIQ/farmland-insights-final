"""Advice texts must be check-style: no US units, no doses, no disease orders from weather alone."""

from __future__ import annotations

import re
from collections.abc import Iterator

from app.services.thresholds import load_advisory_thresholds

PADDY = "cereals_paddy_rice"
BAD_SUBSTRINGS = ("lb/ac", " lb ", "inch", "file claim", "mandatory fungicide", "immediate spray", "scn")
IRRIGATION_MM = re.compile(r"\d+\s*mm", re.IGNORECASE)
PADDY_WATER_ORDERS = re.compile(r"stop (all )?(irrigation|water)|pump out|waterlog", re.IGNORECASE)
LEGUME_PREFIX = "legumes_"
NITROGEN = re.compile(r"nitrogen|urea|top-?dress|\bN\b|fertili[sz]", re.IGNORECASE)


def _texts() -> Iterator[tuple[str, str]]:
    """Yield (location, text) for every advice text in the file."""
    payload = load_advisory_thresholds()
    for crop, rows in payload["base_thresholds"].items():
        for row in rows:
            for slot, text in enumerate(row[7:11]):
                yield f"{crop}/{row[0]}/{slot}", text
    for section in ("sar_thresholds", "derived_thresholds"):
        for key, value in payload[section].items():
            groups = value.items() if isinstance(value, dict) else [(None, value)]
            for sub, row in groups:
                for slot, text in enumerate(row[6:10]):
                    yield f"{section}/{key}/{sub}/{slot}", text


def _ranges() -> Iterator[tuple[str, str]]:
    payload = load_advisory_thresholds()
    for crop, rows in payload["base_thresholds"].items():
        for row in rows:
            for column in row[3:7]:
                yield f"{crop}/{row[0]}", column
    for section in ("sar_thresholds", "derived_thresholds"):
        for key, value in payload[section].items():
            groups = value.values() if isinstance(value, dict) else [value]
            for row in groups:
                for column in row[2:6]:
                    yield f"{section}/{key}", column


def test_texts_are_found() -> None:
    assert sum(1 for _ in _texts()) > 600


def test_no_unsupported_directive_substrings() -> None:
    for where, text in _texts():
        padded = f" {text.lower()} "
        for bad in BAD_SUBSTRINGS:
            assert bad not in padded, (where, text)


def test_no_irrigation_volume_in_mm() -> None:
    for where, text in _texts():
        assert not IRRIGATION_MM.search(text), (where, text)


def test_no_percent_or_mad_irrigation_orders() -> None:
    for where, text in _texts():
        assert not re.search(r"\d+\s*%|\bMAD\b", text), (where, text)


def test_no_spreadsheet_date_corruption_or_stray_quotes_in_ranges() -> None:
    for where, column in _ranges():
        assert not isinstance(column, str) or ("Dec-" not in column and "'" not in column), (where, column)


def test_no_known_typos() -> None:
    for where, text in _texts():
        assert "Folair" not in text and "refillroot" not in text, (where, text)


def test_paddy_has_no_stop_irrigation_or_waterlogging_directive() -> None:
    payload = load_advisory_thresholds()
    for row in payload["base_thresholds"][PADDY]:
        for text in row[7:11]:
            assert not PADDY_WATER_ORDERS.search(text), (row[0], text)


def test_legume_texts_never_suggest_nitrogen() -> None:
    payload = load_advisory_thresholds()
    for crop, rows in payload["base_thresholds"].items():
        if not crop.startswith(LEGUME_PREFIX):
            continue
        for row in rows:
            for text in row[7:11]:
                assert not NITROGEN.search(text), (crop, row[0], text)


# ---- Wording rules from docs/india-advisory-proposal.md (sections 1b and 2) ----------------------------
KCC_NUMBER = "1800-180-1551"
NAMED_DISEASES = re.compile(r"\brust\b|\bblast\b|sheath blight|bacterial leaf blight|armyworm", re.IGNORECASE)
PESTICIDE_PRODUCTS = re.compile(
    r"imidacloprid|mancozeb|chlorpyrifos|carbendazim|cypermethrin|monocrotophos|glyphosate|"
    r"tricyclazole|propiconazole|hexaconazole|azoxystrobin|thiamethoxam|profenofos|acephate|"
    r"metalaxyl|copper oxychloride|neem oil|fungicide|insecticide|pesticide",
    re.IGNORECASE,
)
SPRAY_ORDERS = re.compile(r"spray now|immediately spray|immediate spray|spray only if|spray at once", re.IGNORECASE)
POTATO = "tubers_temperate"


def _crop_texts() -> Iterator[tuple[str, str, str]]:
    """Yield (crop or section, parameter, text) for every advice text."""
    payload = load_advisory_thresholds()
    for crop, rows in payload["base_thresholds"].items():
        for row in rows:
            for text in row[7:11]:
                yield crop, row[0], text
    for section in ("sar_thresholds", "derived_thresholds"):
        for key, value in payload[section].items():
            groups = value.values() if isinstance(value, dict) else [value]
            for row in groups:
                for text in row[6:10]:
                    yield section, key, text


def test_no_named_disease_or_armyworm_in_any_text() -> None:
    for where, parameter, text in _crop_texts():
        assert not NAMED_DISEASES.search(text), (where, parameter, text)
        if re.search(r"blight", text, re.IGNORECASE):
            # Only potato late blight is verified (INDO-BLIGHTCAST).
            assert where == POTATO and "late blight in potato" in text and "early blight" not in text.lower(), (
                where,
                parameter,
                text,
            )


def test_kisan_call_centre_number_only_in_the_verified_form() -> None:
    seen = 0
    for where, parameter, text in _crop_texts():
        for match in re.finditer(r"1800[-\s]?\d+[-\s]?\d+", text):
            assert match.group(0) == KCC_NUMBER, (where, parameter, text)
            seen += 1
    assert seen > 0


def test_no_spray_orders_or_product_names() -> None:
    for where, parameter, text in _crop_texts():
        assert not SPRAY_ORDERS.search(text), (where, parameter, text)
        assert not PESTICIDE_PRODUCTS.search(text), (where, parameter, text)


def test_legume_texts_have_no_nitrogen_or_fertiliser_words() -> None:
    for crop, parameter, text in _crop_texts():
        if crop.startswith(LEGUME_PREFIX):
            lowered = text.lower()
            assert "nitrogen" not in lowered and "fertilizer" not in lowered and "fertiliser" not in lowered, (
                crop,
                parameter,
                text,
            )


def test_radar_texts_say_relative_or_cannot() -> None:
    payload = load_advisory_thresholds()["sar_thresholds"]
    for key in ("rsm", "rvi", "dprvi", "dpsvi", "rfdi", "csi"):
        for text in payload[key][6:10]:
            assert "relative" in text.lower() or "cannot" in text.lower(), (key, text)
    for text in payload["rsm"][6:10]:
        assert "relative" in text.lower() and "by hand" in text.lower(), text


def test_reference_et_is_not_called_crop_water_use() -> None:
    for crop, parameter, text in _crop_texts():
        if parameter == "et_actual":
            assert "reference ET" in text and "Crop water use" not in text, (crop, text)
