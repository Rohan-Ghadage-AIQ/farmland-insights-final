"""Building the NDVI history: the per-pass maths and the idempotent build loop (scene reads are mocked)."""

from __future__ import annotations

from datetime import date, timedelta

import geopandas as gpd
import numpy as np
import pytest
from affine import Affine
from rasterio.crs import CRS
from shapely.geometry import box
from sqlalchemy import select

from app.db.models import FieldNdviHistory
from app.db.session import dispose_engines, session_scope
from app.exceptions import DomainError
from app.services import ndvi_history_service as service
from tests.helpers.history_helpers import configure_database, fake_item, no_database

RED = 0.10
NIR_VALUES = np.linspace(0.30, 0.60, 16)  # the 16 clean pixels
EXPECTED_NDVI = (NIR_VALUES - RED) / (NIR_VALUES + RED)


def _window(offset: float = 0.0):
    """A 6x6 window: a 4x4 block fully inside the field, a half-inside ring row above it."""
    shares = np.zeros((6, 6))
    shares[1:5, 1:5] = 1.0
    shares[0, 1:5] = 0.5
    nir = np.full((6, 6), 0.45)
    nir[1:5, 1:5] = NIR_VALUES.reshape(4, 4)
    red = np.full((6, 6), RED)
    to_dn = lambda reflectance: np.round(reflectance * 10000.0 - offset)  # noqa: E731
    return to_dn(red), to_dn(nir), np.full((6, 6), 4, dtype=np.uint8), shares


# --- per-pass maths ----------------------------------------------------------------------------------------


def test_ndvi_median_p10_p90_from_clean_pixels() -> None:
    red, nir, scl, shares = _window()
    stats, reason = service.pass_statistics(red, nir, scl, shares, offset=0.0)
    assert reason == ""
    assert stats is not None
    p10, median, p90 = np.percentile(EXPECTED_NDVI, [10, 50, 90])
    assert stats.ndvi_median == pytest.approx(median, abs=1e-3)
    assert stats.ndvi_p10 == pytest.approx(p10, abs=1e-3)
    assert stats.ndvi_p90 == pytest.approx(p90, abs=1e-3)
    assert stats.clean_pixels == 16
    assert stats.hidden_share == 0.0 and stats.aot is None


def test_l2a_offset_for_old_and_new_processing_baselines() -> None:
    assert service.dn_offset_for_baseline("03.00") == 0.0
    assert service.dn_offset_for_baseline("04.00") == -1000.0
    assert service.dn_offset_for_baseline("05.11") == -1000.0
    assert service.dn_offset_for_baseline("garbage") == 0.0

    # Baseline 05: DN = reflectance x 10 000 + 1000. Taking the offset off gives the same NDVI as baseline 03.
    old_red, old_nir, scl, shares = _window(offset=0.0)
    new_red, new_nir, _, _ = _window(offset=-1000.0)
    old, _ = service.pass_statistics(old_red, old_nir, scl, shares, service.dn_offset_for_baseline("03.01"))
    new, _ = service.pass_statistics(new_red, new_nir, scl, shares, service.dn_offset_for_baseline("05.11"))
    forgotten, _ = service.pass_statistics(new_red, new_nir, scl, shares, 0.0)
    assert new.ndvi_median == pytest.approx(old.ndvi_median, abs=1e-3)
    assert forgotten.ndvi_median < old.ndvi_median - 0.05  # the +1000 left in would flatten NDVI


@pytest.mark.parametrize("scl_class", [0, 1, 3, 8, 9, 10, 11])
def test_masked_scene_classes_are_removed(scl_class: int) -> None:
    red, nir, scl, shares = _window()
    scl[1, 1:3] = scl_class  # two clean pixels
    nir[1, 1:3] = 9000  # their (wrong, NDVI 0.8) values must not count
    stats, _ = service.pass_statistics(red, nir, scl, shares, 0.0)
    assert stats.clean_pixels == 14
    assert stats.hidden_share == pytest.approx(2 / 18, abs=1e-4)  # 2 of 16 + 4 x 0.5 share
    assert stats.ndvi_p90 <= EXPECTED_NDVI.max() + 1e-3


@pytest.mark.parametrize("scl_class", [2, 4, 5, 6, 7])
def test_other_scene_classes_are_kept(scl_class: int) -> None:
    red, nir, scl, shares = _window()
    scl[:] = scl_class
    stats, _ = service.pass_statistics(red, nir, scl, shares, 0.0)
    assert stats.clean_pixels == 16 and stats.hidden_share == 0.0


def test_pass_is_skipped_when_more_than_a_quarter_of_the_field_is_hidden() -> None:
    red, nir, scl, shares = _window()
    scl[1, 1:5] = 9
    scl[2, 1:3] = 9  # 6 of 18 -> one third
    stats, reason = service.pass_statistics(red, nir, scl, shares, 0.0)
    assert stats is None and "33%" in reason

    scl[2, 1:3] = 4  # 4 of 18 = 22%: kept
    stats, _ = service.pass_statistics(red, nir, scl, shares, 0.0)
    assert stats is not None and stats.hidden_share == pytest.approx(4 / 18, abs=1e-4)


def test_no_data_pixels_count_as_hidden() -> None:
    red, nir, scl, shares = _window()
    red[1:3, 1:5] = 0  # 8 of 18: DN 0 is "no data"
    stats, reason = service.pass_statistics(red, nir, scl, shares, 0.0)
    assert stats is None and "hidden" in reason


def test_fallback_uses_share_weighted_touching_pixels_when_none_is_clean() -> None:
    red, nir, scl, _ = _window()
    shares = np.zeros((6, 6))
    shares[1:3, 1:3] = 0.5  # every pixel only half inside
    nir[1:3, 1:3] = [[3000, 4000], [5000, 6000]]  # digital numbers: reflectance 0.3 ... 0.6
    stats, _ = service.pass_statistics(red, nir, scl, shares, 0.0)
    assert stats.clean_pixels == 0  # marks the fallback
    expected = (np.array([0.3, 0.4, 0.5, 0.6]) - RED) / (np.array([0.3, 0.4, 0.5, 0.6]) + RED)
    assert stats.ndvi_median == pytest.approx(np.median(expected), abs=1e-3)


def test_aot_is_the_mean_over_valid_pixels_in_physical_units() -> None:
    red, nir, scl, shares = _window()
    aot = np.full((6, 6), 250.0)
    stats, _ = service.pass_statistics(red, nir, scl, shares, 0.0, aot)
    assert stats.aot == 0.25


def test_field_outside_the_window_is_skipped() -> None:
    red, nir, scl, _ = _window()
    stats, reason = service.pass_statistics(red, nir, scl, np.zeros((6, 6)), 0.0)
    assert stats is None and "outside" in reason


def test_pixel_shares_are_exact_areas() -> None:
    transform = Affine(10, 0, 500000, 0, -10, 1935000)
    field = box(500005, 1934965, 500035, 1934995)  # 30 m square starting half way into pixel (0, 0)
    shares = service.pixel_shares(field, transform, (5, 5))
    assert shares.sum() * 100 == pytest.approx(900.0)
    assert shares[0, 0] == pytest.approx(0.25) and shares[0, 1] == pytest.approx(0.5)
    assert shares[1, 1] == pytest.approx(1.0) and shares[4, 4] == 0.0


def test_process_scene_reads_a_window_and_applies_the_baseline_offset(monkeypatch: pytest.MonkeyPatch) -> None:
    """The whole per-scene path with the raster reads replaced: the same crop gives the same NDVI on both baselines."""
    crs = CRS.from_epsg(32643)
    transform = Affine(10, 0, 500000, 0, -10, 1935000)
    field_utm = box(500020, 1934940, 500060, 1934980)  # 4x4 pixels, rows 2-5, cols 2-5
    field = gpd.GeoSeries([field_utm], crs=32643).to_crs(4326).iloc[0]
    reflectance_nir = np.full((8, 8), 0.5)
    reflectance_red = np.full((8, 8), 0.1)
    scl = np.full((8, 8), 4, dtype=np.uint8)

    def reader(offset_dn: float):
        def read(item, geometry, margin_m=service.READ_MARGIN_M):
            return service.SceneRead(
                red=np.round(reflectance_red * 10000 + offset_dn), nir=np.round(reflectance_nir * 10000 + offset_dn),
                scl=scl, aot=None, crs=crs, transform=transform,
            )
        return read

    results = {}
    for baseline, dn_offset in (("03.01", 0.0), ("05.11", 1000.0)):
        monkeypatch.setattr(service, "_read_scene", reader(dn_offset))
        item = fake_item("S2_X", date(2020, 1, 1), baseline=baseline)
        results[baseline], _ = service._process_scene(item, field, {}, {})
    assert results["03.01"].ndvi_median == pytest.approx(0.6667, abs=1e-4)
    assert results["05.11"].ndvi_median == results["03.01"].ndvi_median
    assert results["05.11"].clean_pixels == 16


# --- the build loop ----------------------------------------------------------------------------------------


@pytest.fixture
def uri(monkeypatch: pytest.MonkeyPatch, tmp_path) -> str:
    value = configure_database(monkeypatch, tmp_path)
    yield value
    dispose_engines()


FIELD = box(74.534, 17.488, 74.5345, 17.4885)


def _stats(median: float) -> service.PassStats:
    return service.PassStats(median, median - 0.05, median + 0.05, 12, 0.0, 0.1)


def _stored(uri: str) -> dict[date, FieldNdviHistory]:
    with session_scope(uri) as session:
        return {row.obs_date: row for row in session.scalars(select(FieldNdviHistory))}


def test_one_scene_per_day_prefers_the_lower_cloud_cover() -> None:
    day = date(2025, 5, 1)
    items = [fake_item("cloudy", day, cloud=60), fake_item("clear", day, cloud=3), fake_item("other", day + timedelta(days=5))]
    chosen = service._one_scene_per_day(items)
    assert [(d, item.id) for d, item in chosen] == [(day, "clear"), (day + timedelta(days=5), "other")]


def test_build_stores_clear_passes_skips_hidden_and_survives_failures(
    uri: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    today = date.today()
    day = lambda n: today - timedelta(days=n)  # noqa: E731
    items = [
        fake_item("good1", day(40), baseline="05.11"),
        fake_item("good2-clear", day(30), cloud=2),
        fake_item("good2-cloudy", day(30), cloud=70),  # same day: not read at all
        fake_item("hidden", day(20)),
        fake_item("broken", day(10)),
        fake_item("good3", day(5), baseline="03.01"),
    ]
    monkeypatch.setattr(service, "_search_scenes", lambda geometry, start, end: items)
    values = {"good1": 0.31, "good2-clear": 0.42, "good3": 0.53}
    read_ids: list[str] = []

    def process(item, geometry, geom_cache, share_cache):
        read_ids.append(item.id)
        if item.id == "hidden":
            return None, "40% of the field is hidden"
        if item.id == "broken":
            raise OSError("range read failed")
        return _stats(values[item.id]), ""

    monkeypatch.setattr(service, "_process_scene", process)
    summary = service.build_history("abc123", FIELD, 3)

    assert (summary.scenes_found, summary.stored, summary.skipped, summary.failed) == (5, 3, 1, 1)
    assert "good2-cloudy" not in read_ids
    rows = _stored(uri)
    assert sorted(rows) == [day(40), day(30), day(5)]
    assert rows[day(30)].scene_id == "good2-clear" and rows[day(30)].ndvi_median == 0.42
    assert rows[day(40)].processing_baseline == "05.11" and rows[day(5)].processing_baseline == "03.01"
    assert rows[day(30)].ndvi_p10 == 0.37 and rows[day(30)].ndvi_p90 == 0.47
    assert rows[day(30)].clean_pixels == 12 and rows[day(30)].hidden_share == 0.0 and rows[day(30)].aot == 0.1


def test_rerun_only_reads_what_is_missing(uri: str, monkeypatch: pytest.MonkeyPatch) -> None:
    today = date.today()
    items = [fake_item(f"s{n}", today - timedelta(days=n * 5)) for n in (1, 2, 3)]
    monkeypatch.setattr(service, "_search_scenes", lambda geometry, start, end: items)
    calls: list[str] = []

    def process(item, geometry, geom_cache, share_cache):
        calls.append(item.id)
        return _stats(0.4), ""

    monkeypatch.setattr(service, "_process_scene", process)
    first = service.build_history("abc123", FIELD, 3)
    assert (first.stored, first.already_stored) == (3, 0)

    calls.clear()
    second = service.build_history("abc123", FIELD, 3)
    assert calls == [] and (second.stored, second.already_stored) == (0, 3)

    items.append(fake_item("new", today - timedelta(days=1)))
    calls.clear()
    third = service.build_history("abc123", FIELD, 3)
    assert calls == ["new"] and third.stored == 1 and len(_stored(uri)) == 4


def test_build_since_starts_the_search_at_that_date(uri: str, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict = {}

    def search(geometry, start, end):
        seen.update(start=start, end=end)
        return []

    monkeypatch.setattr(service, "_search_scenes", search)
    since = date.today() - timedelta(days=4)
    service.build_history("abc123", FIELD, 3, since=since)
    assert seen["start"] == since and seen["end"] == date.today()
    seen.clear()
    service.build_history("abc123", FIELD, 3)
    assert (date.today() - seen["start"]).days == int(3 * 365.25) + 15  # plus the comparison window
    assert service.build_history("abc123", FIELD, 3, since=date.today() + timedelta(days=1)).scenes_found == 0


def test_build_fails_clearly_without_a_database(monkeypatch: pytest.MonkeyPatch) -> None:
    no_database(monkeypatch)
    with pytest.raises(DomainError):
        service.build_history("abc123", FIELD, 3)


def test_a_search_failure_is_raised_for_the_worker_to_record(uri: str, monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(geometry, start, end):
        raise ConnectionError("catalogue down")

    monkeypatch.setattr(service, "_search_scenes", boom)
    with pytest.raises(ConnectionError):
        service.build_history("abc123", FIELD, 3)
