"""Tests for the Sentinel-1 radar soil moisture (RSM): maths on synthetic arrays, mocked STAC scenes."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import geopandas as gpd
import numpy as np
import pytest
from rasterio.crs import CRS
from rasterio.transform import from_origin
from shapely.geometry import box

from app.services import radar_soil_moisture as rsm

UTM = CRS.from_epsg(32643)
X0, Y0 = 600000.0, 1933000.0
# 12 x 7 pixels of 10 m, aligned with two 50 m cells that sit side by side with a one-pixel border.
TRANSFORM = from_origin(X0 - 10, Y0 + 60, 10, 10)
SHAPE = (7, 12)
CELL1 = (slice(1, 6), slice(1, 6))
CELL2 = (slice(1, 6), slice(6, 11))


def _grid(boxes: list[tuple[float, float, float, float]] | None = None) -> gpd.GeoDataFrame:
    boxes = boxes or [(X0, Y0, X0 + 50, Y0 + 50), (X0 + 50, Y0, X0 + 100, Y0 + 50)]
    return gpd.GeoDataFrame(
        {"grid_id": list(range(1, len(boxes) + 1)), "geometry": [box(*b) for b in boxes]}, crs=UTM
    ).to_crs(epsg=4326)


def _db(value: float) -> float:
    return 10 ** (value / 10)


def _scene(day: date, orbit: int, db1: float, db2: float | None = None) -> SimpleNamespace:
    """A fake Sentinel-1 item whose VV window holds a flat dB value in each cell and nodata around."""
    raw = np.full(SHAPE, rsm.NODATA, dtype=np.float32)
    raw[CELL1] = _db(db1)
    raw[CELL2] = _db(db1 if db2 is None else db2)
    return SimpleNamespace(
        id=f"S1_{orbit}_{day.isoformat()}",
        datetime=datetime(day.year, day.month, day.day, 0, 30, tzinfo=timezone.utc),
        properties={"sat:relative_orbit": orbit, "sat:orbit_state": "descending"},
        assets={"vv": SimpleNamespace(href="mock://vv")},
        raw=raw,
    )


@pytest.fixture(autouse=True)
def _fresh_cache():
    rsm.clear_reference_cache()
    yield
    rsm.clear_reference_cache()


class FakeStac:
    """Replaces the search and read wrappers; counts reads so cache behaviour can be asserted."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, items: list[SimpleNamespace]) -> None:
        self.items = items
        self.reads: list[str] = []
        self.searches = 0
        self.broken: set[str] = set()
        monkeypatch.setattr(rsm, "_search_items", self._search)
        monkeypatch.setattr(rsm, "_read_vv", self._read)

    def _search(self, bbox, start, end):
        self.searches += 1
        return [i for i in self.items if start <= i.datetime.date() <= end]

    def _read(self, item, aoi):
        self.reads.append(item.id)
        if item.id in self.broken:
            raise OSError("boom")
        return item.raw.copy(), TRANSFORM, UTM


def _series(n: int, orbit: int = 136, last: date = date(2026, 11, 24), step: int = 12,
            db_values: np.ndarray | None = None) -> list[SimpleNamespace]:
    """n passes ending on ``last``, oldest first, with dB values rising from -14 to -8."""
    values = np.linspace(-14, -8, n) if db_values is None else db_values
    days = [last - timedelta(days=step * (n - 1 - k)) for k in range(n)]
    return [_scene(d, orbit, float(v)) for d, v in zip(days, values)]


async def _run(grid=None, radar_date=date(2026, 11, 24), end_date=date(2026, 11, 25), ndvi=None):
    return await rsm.fetch_radar_soil_moisture(
        grid_geo_df=grid if grid is not None else _grid(),
        radar_date=radar_date,
        end_date=end_date,
        ndvi_by_grid=ndvi,
    )


# ---------------------------------------------------------------------------
# Maths
# ---------------------------------------------------------------------------

def test_power_to_db():
    assert rsm.power_to_db(0.1) == pytest.approx(-10.0)
    assert rsm.power_to_db(1.0) == pytest.approx(0.0)
    assert rsm.power_to_db(np.array([0.01, 0.001]))[1] == pytest.approx(-30.0)


def test_clean_vv_masks_nodata_and_non_positive():
    out = rsm.clean_vv(np.array([[rsm.NODATA, 0.0, -0.5, 0.2]], dtype=np.float32))
    assert np.isnan(out[0, :3]).all()
    assert out[0, 3] == pytest.approx(0.2)


def test_scale_rsm_scales_and_clamps():
    assert rsm.scale_rsm(-11.0, -14.0, -8.0, 1.0) == pytest.approx(0.5)
    assert rsm.scale_rsm(-14.0, -14.0, -8.0, 1.0) == 0.0
    assert rsm.scale_rsm(-20.0, -14.0, -8.0, 1.0) == 0.0  # drier than ever seen: clamped
    assert rsm.scale_rsm(-3.0, -14.0, -8.0, 1.0) == 1.0  # wetter than ever seen: clamped


def test_scale_rsm_leaves_out_flat_signal_and_missing_values():
    assert rsm.scale_rsm(-10.0, -10.5, -9.6, 1.0) is None  # spread 0.9 dB < 1
    assert rsm.scale_rsm(-10.0, -11.0, -10.0, 1.0) is not None  # exactly 1 dB is enough
    assert rsm.scale_rsm(float("nan"), -14.0, -8.0, 1.0) is None
    assert rsm.scale_rsm(-10.0, float("nan"), -8.0, 1.0) is None


def test_percentile_bounds_per_cell_ignoring_nan():
    series = np.column_stack([np.arange(1.0, 101.0), np.full(100, np.nan)])
    series[:, 1][:5] = [1, 2, 3, 4, 5]  # only 5 passes: below the per-cell minimum
    dry, wet, counts = rsm.percentile_bounds(series)
    assert dry[0] == pytest.approx(np.percentile(np.arange(1.0, 101.0), 5))
    assert wet[0] == pytest.approx(np.percentile(np.arange(1.0, 101.0), 95))
    assert np.isnan(dry[1]) and np.isnan(wet[1])
    assert counts.tolist() == [100, 5]


def test_months_before_clamps_month_end():
    assert rsm._months_before(date(2026, 11, 24), 24) == date(2024, 11, 24)
    assert rsm._months_before(date(2026, 3, 31), 1) == date(2026, 2, 28)
    assert rsm._months_before(date(2026, 1, 15), 2) == date(2025, 11, 15)


def _shares_for(grid: gpd.GeoDataFrame, transform=TRANSFORM, shape=SHAPE) -> rsm._Shares:
    from app.services import stac_service as stac

    cell_of, pixel_of, weight_of = stac._pixel_cell_weights(grid, transform, UTM, shape)
    cells, index = np.unique(cell_of, return_inverse=True)
    return rsm._Shares(cells=cells, cell_index=index, pixel=pixel_of, weight=weight_of)


def test_cell_power_averages_linear_power_before_db():
    """Mean of linear power is not the mean of dB: 1.0 and 0.01 average to 0.505 (-2.97 dB), not -10 dB."""
    vv = np.full(SHAPE, np.nan)
    inner = vv[CELL1]
    inner[:] = 1.0
    inner[::2] = 0.01
    vv[CELL1] = inner
    power, fallback = rsm.cell_power(vv, _shares_for(_grid()))
    assert fallback == set()
    expected = float(np.mean(inner))
    assert power[1] == pytest.approx(expected)
    assert rsm.power_to_db(power[1]) > np.mean(rsm.power_to_db(inner)) + 3


def test_cell_power_uses_only_clean_pixels_when_edges_are_mixed():
    # A cell that starts half way into a pixel: the boundary pixels are under 75% inside.
    grid = _grid([(X0 + 5, Y0 + 5, X0 + 55, Y0 + 55)])
    vv = np.full(SHAPE, 1.0)
    shares = _shares_for(grid)
    # Partially covered pixels carry a wildly different value that must not leak into the clean mean.
    full = shares.weight >= rsm.CLEAN_SHARE_MIN
    vv.reshape(-1)[shares.pixel[~full]] = 100.0
    power, fallback = rsm.cell_power(vv, shares)
    assert fallback == set()
    assert power[1] == pytest.approx(1.0)


def test_cell_power_falls_back_to_share_weighted_when_no_clean_pixel():
    # A 6 m cell inside one 10 m pixel and a 10 m cell straddling four pixels: no pixel is 75% inside.
    grid = _grid([(X0 + 12, Y0 + 12, X0 + 18, Y0 + 18), (X0 + 25, Y0 + 25, X0 + 35, Y0 + 35)])
    vv = np.full(SHAPE, 2.0)
    power, fallback = rsm.cell_power(vv, _shares_for(grid))
    assert fallback == {1, 2}  # 36% of one pixel, and 25% of four pixels: neither has a clean pixel
    assert power[1] == pytest.approx(2.0)
    assert power[2] == pytest.approx(2.0)


def test_cell_power_fallback_is_weighted_by_share():
    grid = _grid([(X0 + 25, Y0 + 25, X0 + 35, Y0 + 35)])  # straddles four pixels, a quarter in each
    shares = _shares_for(grid)
    assert (shares.weight < rsm.CLEAN_SHARE_MIN).all()
    vv = np.full(SHAPE, 1.0)
    vv.reshape(-1)[shares.pixel[0]] = 5.0  # one of the four pixels differs
    power, fallback = rsm.cell_power(vv, shares)
    assert fallback == {1}
    values = np.ones(len(shares.pixel))
    values[0] = 5.0
    assert power[1] == pytest.approx(float(np.sum(shares.weight * values) / np.sum(shares.weight)))
    assert power[1] > 1.0  # the pixel that differs pulls the mean up, in proportion to its share


def test_cell_power_ignores_nan_pixels_and_omits_empty_cells():
    vv = np.full(SHAPE, np.nan)
    power, _ = rsm.cell_power(vv, _shares_for(_grid()))
    assert power == {}


# ---------------------------------------------------------------------------
# Scene search, orbit filter, reference
# ---------------------------------------------------------------------------

async def test_rsm_end_to_end_values_orbit_and_reference(monkeypatch):
    items = _series(30)
    fake = FakeStac(monkeypatch, items)
    # Cell 2 is flatter than cell 1 in the series but the target is its middle value.
    result = await _run()
    assert result.info.orbit == 136
    assert result.info.date == date(2026, 11, 24)
    assert result.info.reference_passes == 30 - sum(
        1 for i in items if i.datetime.date() < rsm._months_before(date(2026, 11, 24), 24)
    )
    assert result.info.reference_months == 24
    assert result.info.confidence == "normal"
    assert result.info.reasons == []
    # Target is the wettest pass (-8 dB); P95 of a rising series is below it, so the value clamps to 1.
    assert result.metrics_by_grid_id == {1: {"rsm": 1.0}, 2: {"rsm": 1.0}}
    assert len(fake.reads) == result.info.reference_passes


async def test_rsm_value_matches_percentile_scaling(monkeypatch):
    values = np.linspace(-14, -8, 29).tolist() + [-11.0]  # target in the middle of the range
    items = _series(30, db_values=np.array(values))
    FakeStac(monkeypatch, items)
    result = await _run()
    p5, p95 = np.percentile(values, [5, 95])
    expected = (-11.0 - p5) / (p95 - p5)
    assert result.metrics_by_grid_id[1]["rsm"] == pytest.approx(expected, abs=1e-3)
    assert 0.3 < expected < 0.7


async def test_rsm_uses_only_the_target_orbit(monkeypatch):
    own = _series(30, orbit=136)
    other = [_scene(i.datetime.date() + timedelta(days=3), 64, -30.0) for i in own]  # wildly different
    fake = FakeStac(monkeypatch, own + other)
    result = await _run()
    assert result.info.orbit == 136
    assert all(read.startswith("S1_136_") for read in fake.reads)
    assert result.metrics_by_grid_id[1]["rsm"] == 1.0  # the -30 dB scenes did not widen the range


async def test_rsm_latest_pass_when_no_radar_date(monkeypatch):
    items = _series(30)  # last pass 2026-11-24
    FakeStac(monkeypatch, items)
    result = await _run(radar_date=None, end_date=date(2026, 11, 30))
    assert result.info.date == date(2026, 11, 24)
    # A pass after end_date is not used.
    result = await _run(radar_date=None, end_date=date(2026, 11, 23))
    assert result.info.date == date(2026, 11, 12)


async def test_rsm_reference_excludes_passes_after_the_target(monkeypatch):
    items = _series(30)
    items.append(_scene(date(2026, 12, 6), 136, -30.0))
    fake = FakeStac(monkeypatch, items)
    result = await _run()
    assert "S1_136_2026-12-06" not in fake.reads
    assert result.metrics_by_grid_id[1]["rsm"] == 1.0


async def test_rsm_target_is_in_the_reference_window_only_for_24_months(monkeypatch):
    items = _series(60)  # about 24 months at 12 days; older passes must not be read
    fake = FakeStac(monkeypatch, items)
    result = await _run()
    start = rsm._months_before(date(2026, 11, 24), 24)
    assert all(date.fromisoformat(r.split("_")[-1]) >= start for r in fake.reads)
    assert result.info.reference_passes == len(fake.reads)


async def test_two_items_on_one_day_count_once(monkeypatch):
    items = _series(30)
    dup = _scene(items[10].datetime.date(), 136, -9.0)
    dup.id = "S1_136_dup"
    fake = FakeStac(monkeypatch, items + [dup])
    result = await _run()
    assert result.info.reference_passes == len(fake.reads)
    assert len(set(r.split("_")[-1] for r in fake.reads)) == len(fake.reads)


# ---------------------------------------------------------------------------
# Confidence and withheld values
# ---------------------------------------------------------------------------

async def test_dense_canopy_is_low_confidence(monkeypatch):
    FakeStac(monkeypatch, _series(30))
    result = await _run(ndvi={1: 0.7, 2: 0.8})
    assert result.info.confidence == "low"
    assert any("canopy" in r.lower() for r in result.info.reasons)
    assert result.metrics_by_grid_id  # the value is still given


async def test_canopy_at_or_below_limit_is_normal(monkeypatch):
    FakeStac(monkeypatch, _series(30))
    assert (await _run(ndvi={1: 0.6, 2: 0.6})).info.confidence == "normal"
    assert (await _run(ndvi=None)).info.confidence == "normal"


async def test_fewer_than_20_passes_is_low_confidence(monkeypatch):
    FakeStac(monkeypatch, _series(12))
    result = await _run()
    assert result.info.reference_passes == 12
    assert result.info.confidence == "low"
    assert any("12" in r for r in result.info.reasons)
    assert result.metrics_by_grid_id


async def test_fewer_than_8_passes_is_unavailable(monkeypatch):
    FakeStac(monkeypatch, _series(7))
    result = await _run()
    assert result.info.confidence == "unavailable"
    assert result.metrics_by_grid_id == {}
    assert result.info.reference_passes == 7
    assert result.info.date == date(2026, 11, 24)


async def test_share_weighted_fallback_is_low_confidence(monkeypatch):
    items = _series(30)
    FakeStac(monkeypatch, items)
    grid = _grid([(X0 + 25, Y0 + 25, X0 + 35, Y0 + 35)])  # no clean pixel
    result = await _run(grid=grid)
    assert result.info.confidence == "low"
    assert any("no clean radar pixel" in r for r in result.info.reasons)
    assert 1 in result.metrics_by_grid_id


async def test_flat_signal_leaves_cells_out(monkeypatch):
    # Cell 1 varies by 6 dB, cell 2 by 0.4 dB: only cell 1 gets a value.
    items = [
        _scene(date(2026, 11, 24) - timedelta(days=12 * (29 - k)), 136, float(a), float(b))
        for k, (a, b) in enumerate(zip(np.linspace(-14, -8, 30), np.linspace(-10.2, -9.8, 30)))
    ]
    FakeStac(monkeypatch, items)
    result = await _run()
    assert set(result.metrics_by_grid_id) == {1}


async def test_all_cells_flat_is_unavailable(monkeypatch):
    FakeStac(monkeypatch, _series(30, db_values=np.linspace(-10.2, -9.8, 30)))
    result = await _run()
    assert result.info.confidence == "unavailable"
    assert result.metrics_by_grid_id == {}
    assert any("dB" in r for r in result.info.reasons)


# ---------------------------------------------------------------------------
# Soft-fail
# ---------------------------------------------------------------------------

async def test_no_radar_scene_is_unavailable(monkeypatch):
    FakeStac(monkeypatch, [])
    result = await _run()
    assert result.metrics_by_grid_id == {}
    assert result.info.confidence == "unavailable"
    assert result.info.date is None
    assert result.info.reasons


async def test_no_pass_on_the_requested_day_is_unavailable(monkeypatch):
    FakeStac(monkeypatch, _series(30))
    result = await _run(radar_date=date(2026, 11, 20))
    assert result.info.confidence == "unavailable"


async def test_search_error_is_soft(monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("STAC down")

    monkeypatch.setattr(rsm, "_search_items", boom)
    result = await _run()
    assert result.info.confidence == "unavailable"
    assert result.metrics_by_grid_id == {}
    assert result.info.reference_months == 24


async def test_unreadable_target_is_unavailable_and_unreadable_reference_scenes_are_skipped(monkeypatch):
    items = _series(30)
    fake = FakeStac(monkeypatch, items)
    fake.broken = {items[3].id, items[4].id}
    result = await _run()
    assert result.info.confidence == "normal"
    assert result.info.reference_passes == len(fake.reads) - 2

    rsm.clear_reference_cache()
    fake.broken = {items[-1].id}
    result = await _run()
    assert result.info.confidence == "unavailable"
    assert result.metrics_by_grid_id == {}


async def test_scene_that_misses_the_field_is_skipped(monkeypatch):
    items = _series(30)
    fake = FakeStac(monkeypatch, items)
    original = fake._read

    def read(item, aoi):
        if item.id == items[5].id:
            return np.array([], dtype=np.float32), TRANSFORM, UTM
        return original(item, aoi)

    monkeypatch.setattr(rsm, "_read_vv", read)
    result = await _run()
    assert result.info.reference_passes == len(fake.reads)  # the empty one was not read through fake._read
    assert result.info.confidence == "normal"


# ---------------------------------------------------------------------------
# Cache
# ---------------------------------------------------------------------------

async def test_cache_hit_reads_only_the_target(monkeypatch):
    fake = FakeStac(monkeypatch, _series(30))
    first = await _run()
    cold_reads = len(fake.reads)
    assert cold_reads > 10

    fake.reads.clear()
    second = await _run()
    assert fake.reads == [_series(30)[-1].id]
    assert second.metrics_by_grid_id == first.metrics_by_grid_id
    assert second.info == first.info


async def test_cache_miss_after_clear(monkeypatch):
    fake = FakeStac(monkeypatch, _series(30))
    await _run()
    rsm.clear_reference_cache()
    fake.reads.clear()
    await _run()
    assert len(fake.reads) > 10


async def test_cache_is_per_orbit_and_per_farm(monkeypatch):
    items = _series(30, orbit=136) + _series(30, orbit=64, last=date(2026, 11, 22))
    fake = FakeStac(monkeypatch, items)
    await _run()  # orbit 136
    fake.reads.clear()
    await _run(radar_date=date(2026, 11, 22))  # orbit 64: not served by orbit 136's entry
    assert len(fake.reads) > 10

    fake.reads.clear()
    await _run(grid=_grid([(X0, Y0, X0 + 50, Y0 + 50)]))  # another farm geometry
    assert len(fake.reads) > 10


async def _cached_then_target(monkeypatch, target: date, *, last: date = date(2026, 12, 31)):
    """Build the cache at the 2026-11-24 pass, then analyse ``target``; returns the reads of the 2nd run."""
    items = _series(60, last=last)
    items.append(_scene(date(2026, 11, 24), 136, -11.0))
    items.append(_scene(target, 136, -11.0)) if target != date(2026, 11, 24) else None
    fake = FakeStac(monkeypatch, items)
    await _run(radar_date=date(2026, 11, 24))
    fake.reads.clear()
    await _run(radar_date=target, end_date=target + timedelta(days=1))
    return fake.reads


@pytest.mark.parametrize(
    ("offset_days", "hit"),
    [(1, True), (30, True), (31, False)],
)
async def test_cache_window_rule_for_newer_and_older_targets(monkeypatch, offset_days, hit):
    """Reuse the bounds from the window start to window end + rsm_cache_days (30); else recompute."""
    target = date(2026, 11, 24) + timedelta(days=offset_days)
    reads = await _cached_then_target(monkeypatch, target)
    if hit:
        assert reads == [f"S1_136_{target.isoformat()}"]
    else:
        assert len(reads) > 10


async def test_target_before_window_start_misses(monkeypatch):
    start = rsm._months_before(date(2026, 11, 24), 24)
    items = _series(100, last=date(2026, 11, 24)) + [_scene(start - timedelta(days=1), 136, -11.0)]
    fake = FakeStac(monkeypatch, items)
    await _run()
    fake.reads.clear()
    await _run(radar_date=start - timedelta(days=1), end_date=start)
    assert len(fake.reads) > 10


async def test_cached_bounds_do_not_hide_a_new_target_value(monkeypatch):
    """The target value always comes from the scene read now; only P5/P95 come from the cache."""
    items = _series(30)
    fake = FakeStac(monkeypatch, items)
    first = await _run()
    assert first.metrics_by_grid_id[1]["rsm"] == 1.0
    # The same pass is later re-processed with a drier value: the result must follow the scene.
    items[-1].raw[:] = np.where(items[-1].raw == rsm.NODATA, rsm.NODATA, _db(-14.0))
    fake.reads.clear()
    second = await _run()
    assert second.metrics_by_grid_id[1]["rsm"] == 0.0


async def test_cache_expires_after_ttl(monkeypatch):
    fake = FakeStac(monkeypatch, _series(30))
    await _run()
    later = rsm.time.time() + 31 * 86400
    monkeypatch.setattr(rsm.time, "time", lambda: later)
    fake.reads.clear()
    await _run()
    assert len(fake.reads) > 10


def test_geometry_key_is_stable_and_sensitive():
    a, b = _grid(), _grid()
    assert rsm.geometry_key(a) == rsm.geometry_key(b)
    assert rsm.geometry_key(a) != rsm.geometry_key(_grid([(X0, Y0, X0 + 50, Y0 + 50)]))
    shifted = _grid([(X0 + 0.01, Y0, X0 + 50, Y0 + 50), (X0 + 50, Y0, X0 + 100, Y0 + 50)])
    assert rsm.geometry_key(a) == rsm.geometry_key(shifted)  # a 1 cm shift is below the rounding
