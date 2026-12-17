from __future__ import annotations

import os
import socket
import sys
import types
import warnings
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import from_origin
from shapely.geometry import box
import geopandas as gpd

from app.services import stac_service as stac


def test_optical_indices_match_gee_formulas():
    nir = np.array([[0.5]], dtype=np.float32)
    red = np.array([[0.1]], dtype=np.float32)
    green = np.array([[0.2]], dtype=np.float32)
    blue = np.array([[0.05]], dtype=np.float32)
    red_edge = np.array([[0.3]], dtype=np.float32)
    swir = np.array([[0.25]], dtype=np.float32)
    swir22 = np.array([[0.15]], dtype=np.float32)

    out = stac._compute_optical_indices_numpy(nir, red, green, blue, red_edge, swir, swir22)

    assert out["ndvi"][0, 0] == pytest.approx((0.5 - 0.1) / (0.5 + 0.1), rel=1e-4)
    assert out["evi"][0, 0] == pytest.approx(2.5 * 0.4 / (0.5 + 0.6 - 0.375 + 1), rel=1e-4)
    assert out["savi"][0, 0] == pytest.approx(1.5 * 0.4 / (0.6 + 0.5), rel=1e-4)
    assert out["gndvi"][0, 0] == pytest.approx(0.3 / 0.7, rel=1e-4)
    assert out["ndre"][0, 0] == pytest.approx(0.2 / 0.8, rel=1e-4)
    assert out["ndmi"][0, 0] == pytest.approx(0.25 / 0.75, rel=1e-4)
    assert out["ndwi"][0, 0] == pytest.approx((0.2 - 0.5) / (0.2 + 0.5), rel=1e-4)
    assert out["ndwi_farmonaut"][0, 0] == pytest.approx((0.5 - 0.15) / (0.5 + 0.15), rel=1e-4)


def test_sar_indices_match_gee_formulas():
    vv = np.array([[0.2]], dtype=np.float32)
    vh = np.array([[0.05]], dtype=np.float32)

    out = stac._compute_sar_indices_numpy(vv, vh)

    assert out["rvi"][0, 0] == pytest.approx(4 * 0.05 / 0.25, rel=1e-4)
    assert out["dprvi"][0, 0] == pytest.approx(1 - 0.2 / 0.25, rel=1e-4)
    assert out["dpsvi"][0, 0] == pytest.approx((0.2 - 0.05) * 0.05, rel=1e-4)
    assert out["rfdi"][0, 0] == pytest.approx(0.15 / 0.25, rel=1e-4)
    assert out["csi"][0, 0] == pytest.approx(0.05 / 0.2, rel=1e-4)


def test_lst_converts_scaled_kelvin_to_celsius_and_masks_implausible():
    # 0.00341802 * DN + 149 = 300 K  ->  26.85 C
    dn = np.array([[(300.0 - 149.0) / 0.00341802, 65535.0]], dtype=np.float32)
    zeros = np.zeros_like(dn)

    lst = stac._compute_landsat_lst_numpy(dn, zeros, zeros)["lst"]

    assert lst[0, 0] == pytest.approx(26.85, abs=0.05)
    assert np.isnan(lst[0, 1])  # 373 K is above the plausible-Earth cap


def test_rasterize_and_zonal_means_follow_grid_cells():
    grid = gpd.GeoDataFrame(
        {"grid_id": [1, 2]},
        geometry=[box(0, 0, 2, 2), box(2, 0, 4, 2)],
        crs="EPSG:3857",
    ).to_crs(4326)
    # 4x2 pixels over (0..4, 0..2) metres in EPSG:3857, 1 m pixels.
    transform = from_origin(0, 2, 1, 1)
    raster = stac._rasterize_grid(grid, transform, "EPSG:3857", (2, 4))

    assert set(np.unique(raster)) == {1, 2}

    band = np.array([[1, 1, 5, 5], [3, 3, 7, 7]], dtype=np.float32)
    metrics = stac._zonal_means({"ndvi": band}, raster, [1, 2])

    assert metrics[1]["ndvi"] == pytest.approx(2.0)
    assert metrics[2]["ndvi"] == pytest.approx(6.0)


def test_merge_grid_metrics_combines_sources_per_cell():
    merged = stac._merge_grid_metrics({1: {"ndvi": 0.5}}, {1: {"lst": 20.0}, 2: {"rvi": 1.0}})
    assert merged == {1: {"ndvi": 0.5, "lst": 20.0}, 2: {"rvi": 1.0}}


# --- network and reading speed -------------------------------------------------------------------


class _Settings:
    def __init__(self, prefer_ipv4: bool) -> None:
        self.stac_prefer_ipv4 = prefer_ipv4


@pytest.fixture
def clean_network_state(monkeypatch):
    """Resets the once-per-process network setup and restores urllib3 afterwards."""
    from urllib3.util import connection

    original = connection.allowed_gai_family
    monkeypatch.setattr(stac, "_network_configured", False)
    yield connection
    connection.allowed_gai_family = original


def test_ipv4_is_preferred_by_default_so_a_dead_ipv6_route_cannot_stall_every_request(
    monkeypatch, clean_network_state
):
    monkeypatch.setattr(stac, "get_settings", lambda: _Settings(prefer_ipv4=True))
    stac._configure_network()
    assert clean_network_state.allowed_gai_family() == socket.AF_INET


def test_ipv4_preference_can_be_switched_off(monkeypatch, clean_network_state):
    before = clean_network_state.allowed_gai_family
    monkeypatch.setattr(stac, "get_settings", lambda: _Settings(prefer_ipv4=False))
    stac._configure_network()
    assert clean_network_state.allowed_gai_family is before


def test_network_setup_runs_only_once(monkeypatch, clean_network_state):
    calls = []
    monkeypatch.setattr(stac, "get_settings", lambda: calls.append(1) or _Settings(True))
    stac._configure_network()
    stac._configure_network()
    assert len(calls) == 1


def test_the_catalogue_is_opened_once_and_reused(monkeypatch):
    opened = []

    class FakeClient:
        @staticmethod
        def open(url, modifier=None):
            opened.append((url, modifier))
            return object()

    monkeypatch.setattr(stac, "_configure_network", lambda: None)
    monkeypatch.setattr(stac, "_lazy_import_pystac_client", lambda: FakeClient)
    fake_pc = types.SimpleNamespace(sign_inplace=lambda item: item)
    monkeypatch.setitem(sys.modules, "planetary_computer", fake_pc)
    stac._catalog.cache_clear()
    try:
        first = stac._catalog()
        second = stac._catalog()
    finally:
        stac._catalog.cache_clear()
    assert first is second
    assert len(opened) == 1
    assert opened[0] == (stac.STAC_API_URL, fake_pc.sign_inplace)


def _fake_reader(shapes, calls):
    def read(href, bounds, target_shape=None):
        calls.append((href, target_shape))
        shape = target_shape or shapes[href]
        return np.full(shape, float(len(calls)), dtype=np.float32), "transform", "crs"

    return read


def test_read_bands_reads_native_bands_together_and_resamples_the_coarser_ones(monkeypatch):
    calls: list = []
    shapes = {"b08": (10, 10), "b04": (10, 10), "b05": (5, 5)}
    monkeypatch.setattr(stac, "_read_band_clipped", _fake_reader(shapes, calls))

    arrays, transform, crs, shape = stac._read_bands(
        {"nir": "b08", "red": "b04", "rededge": "b05"},
        (0, 0, 1, 1),
        native=["nir", "red"],
        resampled=["rededge"],
    )

    assert shape == (10, 10)
    assert (transform, crs) == ("transform", "crs")
    assert set(arrays) == {"nir", "red", "rededge"}
    assert all(array.shape == (10, 10) for array in arrays.values())
    # The coarse band is the only one asked to resample onto the reference grid.
    assert ("b05", (10, 10)) in calls
    assert ("b08", None) in calls and ("b04", None) in calls


def test_read_bands_resamples_a_native_band_that_turns_out_to_be_a_different_size(monkeypatch):
    calls: list = []
    shapes = {"vv": (8, 8), "vh": (4, 4)}
    monkeypatch.setattr(stac, "_read_band_clipped", _fake_reader(shapes, calls))

    arrays, _, _, shape = stac._read_bands(
        {"vv": "vv", "vh": "vh"}, (0, 0, 1, 1), native=["vv", "vh"]
    )

    assert shape == (8, 8)
    assert arrays["vh"].shape == (8, 8)
    assert ("vh", (8, 8)) in calls


def test_read_bands_returns_nothing_when_the_area_misses_the_scene(monkeypatch):
    def read(href, bounds, target_shape=None):
        return np.array([], dtype=np.float32), "transform", "crs"

    monkeypatch.setattr(stac, "_read_band_clipped", read)
    assert stac._read_bands({"a": "a", "b": "b"}, (0, 0, 1, 1), native=["a", "b"]) is None


# --- choosing and combining scenes -------------------------------------------------------------


def _scene(day: date, cloud: float = 10.0, scene_id: str | None = None):
    return types.SimpleNamespace(
        id=scene_id or day.isoformat(),
        datetime=datetime(day.year, day.month, day.day, 5, 30, tzinfo=timezone.utc),
        properties={"eo:cloud_cover": cloud},
    )


START = date(2026, 1, 1)


def _every(days: int, count: int, cloud: float = 10.0):
    return [_scene(START + timedelta(days=days * i), cloud) for i in range(count)]


@pytest.mark.parametrize(
    ("period_days", "expected"),
    [(1, 3), (7, 3), (14, 3), (30, 5), (60, 10), (72, 12), (90, 12), (365, 12), (366, 12)],
)
def test_scene_budget_grows_with_the_period_between_three_and_twelve(period_days, expected):
    end = START + timedelta(days=period_days - 1)
    assert stac.scene_budget(START, end) == expected


def test_all_scenes_are_kept_when_there_are_few():
    scenes = _every(10, 4)
    chosen = stac.select_scenes(scenes, START, START + timedelta(days=364), 12, key=stac._cloud_cover)
    assert [item.id for item in chosen] == [item.id for item in scenes]


def test_scenes_come_back_in_time_order_whatever_order_they_were_given():
    scenes = _every(10, 4)
    shuffled = [scenes[2], scenes[0], scenes[3], scenes[1]]
    chosen = stac.select_scenes(shuffled, START, START + timedelta(days=364), 12, key=stac._cloud_cover)
    assert [item.id for item in chosen] == [item.id for item in scenes]


def test_a_long_period_is_covered_end_to_end_and_not_just_its_busiest_spell():
    # 60 scenes in January alone, then one per month for the rest of the year.
    january = [_scene(START + timedelta(days=i % 28), 5.0, f"jan-{i}") for i in range(60)]
    rest = [_scene(date(2026, month, 15), 20.0, f"m{month}") for month in range(2, 13)]
    end = date(2026, 12, 31)

    chosen = stac.select_scenes(january + rest, START, end, 12, key=stac._cloud_cover)

    # Twelve scenes, one from each month, even though January had far more to offer.
    assert len(chosen) == 12
    assert {item.datetime.month for item in chosen} == set(range(1, 13))


def test_the_clearest_scene_of_each_time_slice_is_chosen():
    # Two slices of 10 days; each has a cloudy and a clear scene.
    cloudy_a, clear_a = _scene(date(2026, 1, 2), 80, "cloudy-a"), _scene(date(2026, 1, 5), 5, "clear-a")
    cloudy_b, clear_b = _scene(date(2026, 1, 12), 70, "cloudy-b"), _scene(date(2026, 1, 15), 9, "clear-b")
    chosen = stac.select_scenes(
        [cloudy_a, clear_a, cloudy_b, clear_b], date(2026, 1, 1), date(2026, 1, 20), 2, key=stac._cloud_cover
    )
    assert [item.id for item in chosen] == ["clear-a", "clear-b"]


def test_a_scene_with_no_date_is_ignored_and_nothing_to_choose_gives_nothing():
    undated = types.SimpleNamespace(id="x", datetime=None, properties={})
    assert stac.select_scenes([undated], START, START + timedelta(days=10), 3, key=stac._cloud_cover) == []
    assert stac.select_scenes([], START, START + timedelta(days=10), 3, key=stac._cloud_cover) == []
    assert stac.select_scenes(_every(2, 3), START, START + timedelta(days=10), 0, key=stac._cloud_cover) == []


def test_a_scene_date_can_come_from_its_properties():
    scene = types.SimpleNamespace(id="p", datetime=None, properties={"datetime": "2026-03-04T10:00:00Z"})
    assert stac._item_date(scene) == date(2026, 3, 4)


def test_median_combine_takes_the_middle_value_per_cell_and_band():
    combined = stac.median_combine(
        [
            {1: {"ndvi": 0.2, "lst": 30.0}, 2: {"ndvi": 0.5}},
            {1: {"ndvi": 0.8, "lst": 34.0}, 2: {"ndvi": 0.7}},
            {1: {"ndvi": 0.4}, 2: {"ndvi": 0.6}},
        ]
    )
    assert combined[1]["ndvi"] == pytest.approx(0.4)
    assert combined[1]["lst"] == pytest.approx(32.0)  # only two scenes had it: mean of two
    assert combined[2]["ndvi"] == pytest.approx(0.6)


def test_median_combine_resists_one_outlier_scene():
    combined = stac.median_combine([{1: {"ndvi": 0.5}}, {1: {"ndvi": 0.52}}, {1: {"ndvi": -0.9}}])
    assert combined[1]["ndvi"] == pytest.approx(0.5)


def test_median_combine_of_one_scene_is_that_scene_and_of_none_is_empty():
    assert stac.median_combine([{1: {"ndvi": 0.5}}]) == {1: {"ndvi": 0.5}}
    assert stac.median_combine([]) == {}
    assert stac.median_combine([{}, {}]) == {}


def test_map_scenes_skips_a_scene_that_fails_and_keeps_the_rest():
    scenes = _every(1, 3)

    def per_scene(item):
        if item.id == scenes[1].id:
            raise RuntimeError("bad file")
        return {1: {"ndvi": 0.5}}

    assert stac._map_scenes(per_scene, scenes) == [{1: {"ndvi": 0.5}}, {1: {"ndvi": 0.5}}]


def test_map_scenes_raises_when_every_scene_fails_so_the_source_is_reported_failed():
    def per_scene(item):
        raise RuntimeError(f"cannot read {item.id}")

    with pytest.raises(RuntimeError, match="cannot read"):
        stac._map_scenes(per_scene, _every(1, 3))


def test_map_scenes_with_no_scenes_does_nothing():
    assert stac._map_scenes(lambda item: {}, []) == []


def test_map_scenes_keeps_results_in_scene_order():
    scenes = _every(1, 5)
    results = stac._map_scenes(lambda item: {int(item.id[-2:]): {"x": 1.0}}, scenes)
    assert [list(r)[0] for r in results] == [1, 2, 3, 4, 5]


def test_cloud_and_shadow_pixels_are_dropped_from_a_scene(monkeypatch):
    grid = gpd.GeoDataFrame(
        {"grid_id": [1, 2]},
        geometry=[box(0, 0, 2, 2), box(2, 0, 4, 2)],
        crs="EPSG:3857",
    ).to_crs(4326)
    transform = from_origin(0, 2, 1, 1)
    bright = np.full((2, 4), 4000.0, dtype=np.float32)  # reflectance 0.4 everywhere
    dark = np.full((2, 4), 1000.0, dtype=np.float32)
    arrays = {
        "nir": bright, "red": dark, "green": dark, "blue": dark,
        "rededge1": dark, "swir16": dark, "swir22": dark,
    }
    monkeypatch.setattr(stac, "_read_bands", lambda *a, **k: (arrays, transform, "EPSG:3857", (2, 4)))
    # Cell 2 (right half) is high-probability cloud (SCL 9); cell 1 is vegetation (SCL 4).
    scl = np.array([[4, 4, 9, 9], [4, 4, 9, 9]], dtype=np.float32)
    reads = []

    def read_scl(href, bounds, shape=None, *, categorical=False):
        reads.append((href, shape, categorical))
        return scl, transform, "EPSG:3857"

    monkeypatch.setattr(stac, "_read_band_clipped", read_scl)
    asset = types.SimpleNamespace
    names = ("B08", "B04", "B03", "B02", "B05", "B11", "B12", "SCL")
    item = types.SimpleNamespace(
        assets={name: asset(href=f"T43QDV_{name}_10m.tif") for name in names},
        properties={"s2:processing_baseline": "03.00"},
    )

    metrics = stac._optical_scene_metrics(item, (0, 0, 1, 1), grid, [1, 2])

    assert reads == [("T43QDV_SCL_10m.tif", (2, 4), True)]  # class codes are never blended
    assert set(metrics) == {1}
    assert metrics[1]["ndvi"] == pytest.approx((0.4 - 0.1) / (0.4 + 0.1), abs=1e-4)


def test_a_proj_database_from_another_install_is_ignored(monkeypatch, tmp_path):
    inside = str(Path(sys.prefix) / "Lib" / "site-packages" / "rasterio" / "proj_data")
    monkeypatch.setenv("PROJ_LIB", str(tmp_path / "postgis" / "proj"))
    monkeypatch.setenv("PROJ_DATA", inside)

    stac._use_bundled_proj_data()

    assert "PROJ_LIB" not in os.environ
    assert os.environ["PROJ_DATA"] == inside


def _labelled_item(**overrides):
    """A Sentinel-2 item whose assets carry ESA's real labels, with some replaced by ``overrides``."""
    real = {
        "B02": ("blue", 0.49), "B03": ("green", 0.56), "B04": ("red", 0.665),
        "B05": ("rededge", 0.704), "B07": ("rededge", 0.783), "B08": ("nir", 0.842),
        "B11": ("swir16", 1.61), "B12": ("swir22", 2.19),
    }
    assets = {}
    for band, (common, wavelength) in real.items():
        name, common, wavelength, file_band = overrides.get(band, (band, common, wavelength, band))
        assets[band] = types.SimpleNamespace(
            href=f"https://x/T43QDV_20261114T053059_{file_band}_10m.tif?sig=1",
            extra_fields={"eo:bands": [{"name": name, "common_name": common, "center_wavelength": wavelength}]},
        )
    return types.SimpleNamespace(assets=assets)


def test_every_colour_reads_its_own_sentinel_band():
    assert stac.SENTINEL2_BAND_MAP == {
        "blue": "B02", "green": "B03", "red": "B04",
        "rededge1": "B05", "rededge3": "B07", "nir": "B08", "swir16": "B11", "swir22": "B12",
    }
    stac.check_sentinel2_band_labels(_labelled_item())  # real metadata passes


@pytest.mark.parametrize(
    "override, message",
    [
        ({"B04": ("B04", "green", 0.56, "B04")}, "B04 should be red but is labelled green"),
        ({"B03": ("B03", "green", 0.665, "B03")}, "B03 should be at 0.56"),
        ({"B02": ("B03", "blue", 0.49, "B02")}, "B02 asset is labelled B03"),
        ({"B08": ("B08", "nir", 0.842, "B04")}, "B08 asset points at"),
        ({"B07": ("B07", "rededge", 0.705, "B07")}, "B07 should be at 0.783"),
        ({"B07": ("B05", "rededge", 0.783, "B07")}, "B07 asset is labelled B05"),
        ({"B07": ("B07", "rededge", 0.783, "B05")}, "B07 asset points at"),
    ],
)
def test_a_swapped_band_is_refused(override, message):
    with pytest.raises(stac.BandMappingError, match=message):
        stac.check_sentinel2_band_labels(_labelled_item(**override))


def test_removing_an_external_proj_database_twice_is_harmless(monkeypatch, tmp_path):
    # Optical and radar reads run in parallel and both clear the variable; the second must not fail.
    monkeypatch.setenv("PROJ_LIB", str(tmp_path / "postgis" / "proj"))
    real_get = os.environ.get
    monkeypatch.setattr(os.environ, "get", lambda name, default=None: str(tmp_path) if name == "PROJ_LIB" else real_get(name, default))
    os.environ.pop("PROJ_LIB")

    stac._use_bundled_proj_data()  # sees the variable, but another thread already removed it

    assert "PROJ_LIB" not in os.environ


# ---------------------------------------------------------------------------
# Farmonaut index mode
# ---------------------------------------------------------------------------


def test_farmonaut_savi_is_one_and_a_half_times_ndvi():
    nir = np.array([[0.24]], dtype=np.float32)
    red = np.array([[0.10]], dtype=np.float32)
    one = np.array([[0.1]], dtype=np.float32)

    standard = stac._compute_optical_indices_numpy(nir, red, one, one, one, one, one)
    farmonaut = stac._compute_optical_indices_numpy(
        nir, red, one, one, one, one, one, savi_l=stac.SAVI_L_FARMONAUT
    )

    ndvi = (0.24 - 0.10) / (0.24 + 0.10)
    assert standard["savi"][0, 0] == pytest.approx(1.5 * 0.14 / (0.34 + 0.5), rel=1e-4)  # 0.25 < NDVI
    # L = 0.5 on 0-10 000 values is negligible: SAVI = 1.5 x NDVI, as in the Farmonaut reports.
    assert farmonaut["savi"][0, 0] == pytest.approx(1.5 * ndvi, rel=1e-3)
    assert farmonaut["ndvi"][0, 0] == pytest.approx(standard["ndvi"][0, 0])


def _metric_grid(*cells):
    return gpd.GeoDataFrame(
        {"grid_id": list(range(1, len(cells) + 1))}, geometry=list(cells), crs="EPSG:3857"
    ).to_crs(4326)


def test_area_weighted_means_count_partial_pixels_by_their_share():
    transform = from_origin(0, 2, 1, 1)  # 2 rows x 4 columns of 1 m pixels
    values = np.array([[1.0, 3.0, 9.0, 9.0], [1.0, 3.0, 9.0, 9.0]], dtype=np.float32)
    # Cell 1 covers column 0 fully and 40% of column 1; column 1 is not in it by pixel centre.
    grid = _metric_grid(box(0, 0, 1.4, 2))

    weighted = stac._zonal_means_area_weighted({"ndvi": values}, grid, transform, "EPSG:3857", (2, 4), [1])
    by_centre = stac._zonal_means(
        {"ndvi": values}, stac._rasterize_grid(grid, transform, "EPSG:3857", (2, 4)), [1]
    )

    assert weighted[1]["ndvi"] == pytest.approx((1.0 * 1.0 + 3.0 * 0.4) / 1.4, rel=1e-4)
    assert by_centre[1]["ndvi"] == pytest.approx(1.0)


def test_area_weighted_means_skip_cloud_and_nodata_pixels():
    transform = from_origin(0, 2, 1, 1)
    values = np.array([[0.4, np.nan, 0.0, 0.2], [0.4, 0.4, 0.2, 0.2]], dtype=np.float32)
    grid = _metric_grid(box(0, 0, 2, 2), box(2, 0, 4, 2))

    metrics = stac._zonal_means_area_weighted(
        {"ndvi": values}, grid, transform, "EPSG:3857", (2, 4), [1, 2]
    )

    assert metrics == {1: {"ndvi": pytest.approx(0.4)}, 2: {"ndvi": pytest.approx(0.2)}}


def test_farmonaut_scene_reads_l1c_bands_and_masks_clouds_with_l2a(monkeypatch):
    grid = _metric_grid(box(0, 0, 2, 2), box(2, 0, 4, 2))
    transform = from_origin(0, 2, 1, 1)
    # L1C digital numbers with the +1000 offset: NIR 0.24, red 0.10, everything else 0.10.
    bright = np.full((2, 4), 3400.0, dtype=np.float32)
    dark = np.full((2, 4), 2000.0, dtype=np.float32)
    arrays = {
        "nir": bright, "red": dark, "green": dark, "blue": dark,
        "rededge1": dark, "swir16": dark, "swir22": dark,
    }
    read_hrefs = {}

    def read_bands(hrefs, bounds, **kwargs):
        read_hrefs.update(hrefs)
        return arrays, transform, "EPSG:3857", (2, 4)

    monkeypatch.setattr(stac, "_read_bands", read_bands)
    l1c = tuple((name, f"https://l1c/{band}.jp2") for name, band in sorted(stac.L1C_BANDS.items()))
    looked_up = []

    def l1c_hrefs(scene_id, tile):
        looked_up.append((scene_id, tile))
        return l1c, -1000.0

    monkeypatch.setattr(stac, "_l1c_band_hrefs", l1c_hrefs)
    scl = np.array([[4, 4, 9, 9], [4, 4, 9, 9]], dtype=np.float32)  # cell 2 is cloud
    scl_reads = []

    def read_scl(href, bounds, shape=None, *, categorical=False):
        scl_reads.append(href)
        return scl, transform, "EPSG:3857"

    monkeypatch.setattr(stac, "_read_band_clipped", read_scl)
    names = ("B08", "B04", "B03", "B02", "B05", "B11", "B12", "SCL")
    item = types.SimpleNamespace(
        id="S2B_MSIL2A_20261124T053149_R105_T43QDV_20261124T073301",
        assets={name: types.SimpleNamespace(href=f"T43QDV_{name}_10m.tif") for name in names},
        properties={"s2:processing_baseline": "05.13", "s2:mgrs_tile": "43QDV"},
    )

    metrics = stac._optical_scene_metrics(item, (0, 0, 1, 1), grid, [1, 2], stac.INDEX_MODE_FARMONAUT)

    assert looked_up == [("S2B_MSIL2A_20261124T053149_R105_T43QDV_20261124T073301", "43QDV")]
    assert read_hrefs == dict(l1c)
    assert scl_reads == ["T43QDV_SCL_10m.tif"]  # clouds still come from the L2A classification
    assert set(metrics) == {1}
    ndvi = (0.24 - 0.10) / (0.24 + 0.10)
    assert metrics[1]["ndvi"] == pytest.approx(ndvi, abs=1e-4)
    assert metrics[1]["savi"] == pytest.approx(1.5 * ndvi, abs=1e-3)


def test_l1c_product_is_the_newest_copy_of_the_same_pass(monkeypatch):
    stac._l1c_band_hrefs.cache_clear()
    base = "tiles/43/Q/DV/"
    old = "S2B_MSIL1C_20261124T053149_N0511_R105_T43QDV_20261124T060000.SAFE"
    new = "S2B_MSIL1C_20261124T053149_N0513_R105_T43QDV_20261124T071832.SAFE"
    granule = f"{base}{new}/GRANULE/L1C_T43QDV_A050753_20261124T054012/"
    calls = []

    def gcs_list(prefix, *, delimiter=None):
        calls.append(prefix)
        if delimiter:
            return {"prefixes": [f"{base}{old}/", f"{base}{new}/"], "items": []}
        names = [f"{granule}IMG_DATA/T43QDV_20261124T053149_{b}.jp2" for b in stac.L1C_BANDS.values()]
        names.append(f"{granule}QI_DATA/MSK_DETFOO_B04.jp2")
        return {"prefixes": [], "items": [{"name": n} for n in names]}

    monkeypatch.setattr(stac, "_gcs_list", gcs_list)

    hrefs, offset = stac._l1c_band_hrefs(
        "S2B_MSIL2A_20261124T053149_R105_T43QDV_20261124T073301", "43QDV"
    )
    stac._l1c_band_hrefs.cache_clear()

    assert calls[0] == f"{base}S2B_MSIL1C_20261124T053149_"
    assert offset == -1000.0  # baseline 05.13 stores reflectance x 10 000 + 1000
    assert dict(hrefs)["red"] == f"{stac.GCS_OBJECT_URL}{granule}IMG_DATA/T43QDV_20261124T053149_B04.jp2"
    assert set(dict(hrefs)) == set(stac.L1C_BANDS)


def test_missing_l1c_product_is_reported(monkeypatch):
    stac._l1c_band_hrefs.cache_clear()
    monkeypatch.setattr(stac, "_gcs_list", lambda prefix, *, delimiter=None: {"prefixes": [], "items": []})

    with pytest.raises(stac.L1CNotFoundError):
        stac._l1c_band_hrefs("S2B_MSIL2A_20261124T053149_R105_T43QDV_x", "43QDV")
    stac._l1c_band_hrefs.cache_clear()


# ---------------------------------------------------------------------------
# MSAVI2 and CIre
# ---------------------------------------------------------------------------


def _reflectance(value: float):
    return np.array([[value]], dtype=np.float32)


def test_msavi2_follows_its_formula_and_stays_below_ndvi_for_typical_crops():
    nir = np.array([[0.40, 0.24, 0.30, 0.55]], dtype=np.float32)
    red = np.array([[0.10, 0.10, 0.25, 0.05]], dtype=np.float32)
    one = np.full_like(nir, 0.1)

    out = stac._compute_optical_indices_numpy(nir, red, one, one, one, one, one)

    expected = (2 * nir + 1 - np.sqrt((2 * nir + 1) ** 2 - 8 * (nir - red))) / 2
    assert out["msavi2"] == pytest.approx(expected, rel=1e-5)
    assert out["msavi2"][0, 0] == pytest.approx(0.44174, abs=1e-4)  # worked by hand: (1.8 - 0.9165) / 2
    assert out["msavi2"][0, 1] == pytest.approx(0.2227, abs=1e-4)  # the tomato field's order of magnitude
    # Sparse and moderate cover: MSAVI2 reads below NDVI.
    assert np.all(out["msavi2"] < out["ndvi"])
    assert out["msavi2"].dtype == np.float32


def test_msavi2_is_nan_when_the_square_root_would_be_imaginary():
    # NIR 1, red -5 is not a reflectance, but a corrupt pixel must give NaN and no error or warning.
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        out = stac._compute_optical_indices_numpy(
            _reflectance(1.0), _reflectance(-5.0), *(_reflectance(0.1) for _ in range(5))
        )
    assert np.isnan(out["msavi2"][0, 0])
    assert np.isfinite(out["ndvi"][0, 0])


def test_cire_is_b07_over_b05_minus_one_and_only_present_with_b07():
    nir, red, one = _reflectance(0.4), _reflectance(0.1), _reflectance(0.1)
    b05, b07 = _reflectance(0.2), _reflectance(0.35)

    without = stac._compute_optical_indices_numpy(nir, red, one, one, b05, one, one)
    with_b07 = stac._compute_optical_indices_numpy(nir, red, one, one, b05, one, one, red_edge3=b07)

    assert "cire" not in without
    assert with_b07["cire"][0, 0] == pytest.approx(0.35 / 0.2 - 1.0, rel=1e-5)
    # NDRE still uses B05 only, as before.
    assert with_b07["ndre"][0, 0] == pytest.approx(without["ndre"][0, 0])
    assert "cire" in stac.OPTICAL_INDEX_BANDS and "msavi2" in stac.OPTICAL_INDEX_BANDS


def test_cire_is_nan_where_b05_is_not_positive():
    b05 = np.array([[0.0, -0.1, 0.2]], dtype=np.float32)
    b07 = np.array([[0.3, 0.3, 0.3]], dtype=np.float32)
    out = stac._cire(b07, b05)
    assert np.isnan(out[0, 0]) and np.isnan(out[0, 1])
    assert out[0, 2] == pytest.approx(0.5)


def _scene_with_b07(**properties):
    names = ("B08", "B04", "B03", "B02", "B05", "B07", "B11", "B12", "SCL")
    return types.SimpleNamespace(
        id="S2B_MSIL2A_20261124T053149_R105_T43QDV_20261124T073301",
        assets={
            name: types.SimpleNamespace(
                href=f"https://x/T43QDV_20261124T053149_{name}_20m.tif",
                extra_fields={},
            )
            for name in names
        },
        properties={"s2:processing_baseline": "05.13", **properties},
    )


def _two_grid_reads(monkeypatch, *, fail_cire=False, scl_20m=None):
    """
    Mock the reads: the 10 m main read (2 x 4 pixels of 1 m) and the 20 m red-edge read (1 x 2 pixels
    of 2 m). Reflectance: NIR 0.24, red 0.10, B05 0.20, B07 0.35 (DN include the +1000 offset).
    """
    main_tf = from_origin(0, 2, 1, 1)
    coarse_tf = from_origin(0, 2, 2, 2)

    def full(shape, reflectance):
        return np.full(shape, reflectance * 10000.0 + 1000.0, dtype=np.float32)

    main = {
        "nir": full((2, 4), 0.24), "red": full((2, 4), 0.10), "green": full((2, 4), 0.10),
        "blue": full((2, 4), 0.10), "rededge1": full((2, 4), 0.20),
        "swir16": full((2, 4), 0.10), "swir22": full((2, 4), 0.10),
    }
    coarse = {"rededge1": full((1, 2), 0.20), "rededge3": full((1, 2), 0.35)}
    calls = []

    def read_bands(hrefs, bounds, *, native, resampled=()):
        calls.append(list(native))
        if "nir" in native:
            return main, main_tf, "EPSG:3857", (2, 4)
        if fail_cire:
            raise OSError("B07 is unreadable")
        return coarse, coarse_tf, "EPSG:3857", (1, 2)

    def read_scl(href, bounds, shape=None, *, categorical=False):
        if shape == (1, 2):
            clear = np.array([[4, 4]], dtype=np.float32)
            return (clear if scl_20m is None else scl_20m), coarse_tf, "EPSG:3857"
        return np.full((2, 4), 4, dtype=np.float32), main_tf, "EPSG:3857"

    monkeypatch.setattr(stac, "_read_bands", read_bands)
    monkeypatch.setattr(stac, "_read_band_clipped", read_scl)
    return calls


def test_a_scene_returns_msavi2_and_cire_per_cell(monkeypatch):
    grid = _metric_grid(box(0, 0, 2, 2), box(2, 0, 4, 2))
    calls = _two_grid_reads(monkeypatch)

    metrics = stac._optical_scene_metrics(_scene_with_b07(), (0, 0, 1, 1), grid, [1, 2])

    assert calls == [["nir", "red", "green", "blue"], ["rededge1", "rededge3"]]  # CIre on its own grid
    for cell in (1, 2):
        assert metrics[cell]["ndvi"] == pytest.approx((0.24 - 0.10) / (0.24 + 0.10), abs=1e-4)
        assert metrics[cell]["msavi2"] == pytest.approx(0.2227, abs=1e-4)
        assert metrics[cell]["cire"] == pytest.approx(0.35 / 0.20 - 1.0, abs=1e-4)


def test_cire_drops_cloudy_20m_pixels(monkeypatch):
    grid = _metric_grid(box(0, 0, 2, 2), box(2, 0, 4, 2))
    _two_grid_reads(monkeypatch, scl_20m=np.array([[4, 9]], dtype=np.float32))

    metrics = stac._optical_scene_metrics(_scene_with_b07(), (0, 0, 1, 1), grid, [1, 2])

    assert metrics[1]["cire"] == pytest.approx(0.75, abs=1e-4)
    assert "cire" not in metrics[2]
    assert "ndvi" in metrics[2]  # the 10 m class map says clear: only CIre's own grid is cloudy there


def test_a_narrow_cell_without_a_20m_pixel_centre_uses_the_share_weighted_cire(monkeypatch):
    # The cell lies inside the first 20 m pixel but contains none of the 20 m pixel centres.
    grid = _metric_grid(box(0.2, 0.2, 0.6, 1.8))
    _two_grid_reads(monkeypatch)

    metrics = stac._optical_scene_metrics(_scene_with_b07(), (0, 0, 1, 1), grid, [1])

    assert metrics[1]["cire"] == pytest.approx(0.75, abs=1e-4)


def test_cire_is_skipped_when_b07_cannot_be_read_but_the_scene_keeps_its_other_indices(monkeypatch):
    grid = _metric_grid(box(0, 0, 2, 2), box(2, 0, 4, 2))
    _two_grid_reads(monkeypatch, fail_cire=True)

    metrics = stac._optical_scene_metrics(_scene_with_b07(), (0, 0, 1, 1), grid, [1, 2])

    assert set(metrics) == {1, 2}
    assert "cire" not in metrics[1] and "msavi2" in metrics[1] and "ndvi" in metrics[1]


def test_cire_is_skipped_when_the_scene_has_no_b07_or_its_label_is_wrong(monkeypatch):
    grid = _metric_grid(box(0, 0, 2, 2), box(2, 0, 4, 2))
    calls = _two_grid_reads(monkeypatch)
    no_b07 = _scene_with_b07()
    del no_b07.assets["B07"]
    mislabelled = _scene_with_b07()
    mislabelled.assets["B07"].extra_fields = {
        "eo:bands": [{"name": "B07", "common_name": "rededge", "center_wavelength": 0.5}]
    }

    for item in (no_b07, mislabelled):
        metrics = stac._optical_scene_metrics(item, (0, 0, 1, 1), grid, [1, 2])
        assert "cire" not in metrics[1] and "msavi2" in metrics[1]
    assert calls == [["nir", "red", "green", "blue"]] * 2  # B07 was never read


def test_farmonaut_mode_reads_b07_from_the_l1c_image_and_weights_cire_by_area(monkeypatch):
    grid = _metric_grid(box(0, 0, 4, 2))
    _two_grid_reads(monkeypatch)
    l1c = tuple((name, f"https://l1c/{band}.jp2") for name, band in sorted(stac.L1C_BANDS.items()))
    monkeypatch.setattr(stac, "_l1c_band_hrefs", lambda scene_id, tile: (l1c, -1000.0))

    metrics = stac._optical_scene_metrics(
        _scene_with_b07(**{"s2:mgrs_tile": "43QDV"}), (0, 0, 1, 1), grid, [1], stac.INDEX_MODE_FARMONAUT
    )

    assert stac.L1C_BANDS["rededge3"] == "B07"
    assert metrics[1]["cire"] == pytest.approx(0.75, abs=1e-4)
    assert metrics[1]["msavi2"] == pytest.approx(0.2227, abs=1e-4)


def test_an_l1c_product_without_b07_still_gives_the_other_bands(monkeypatch):
    stac._l1c_band_hrefs.cache_clear()
    base = "tiles/43/Q/DV/"
    product = "S2B_MSIL1C_20261124T053149_N0513_R105_T43QDV_20261124T071832.SAFE"
    granule = f"{base}{product}/GRANULE/L1C_T43QDV_A050753_20261124T054012/"

    def gcs_list(prefix, *, delimiter=None):
        if delimiter:
            return {"prefixes": [f"{base}{product}/"], "items": []}
        names = [
            f"{granule}IMG_DATA/T43QDV_20261124T053149_{b}.jp2"
            for b in stac.L1C_BANDS.values() if b != "B07"
        ]
        return {"prefixes": [], "items": [{"name": n} for n in names]}

    monkeypatch.setattr(stac, "_gcs_list", gcs_list)
    hrefs, _ = stac._l1c_band_hrefs("S2B_MSIL2A_20261124T053149_R105_T43QDV_x", "43QDV")
    stac._l1c_band_hrefs.cache_clear()

    assert "rededge3" not in dict(hrefs)
    assert set(dict(hrefs)) == set(stac.L1C_BANDS) - {"rededge3"}


def test_cells_smaller_than_a_pixel_still_get_values():
    # 10 m pixels, 2 m cells: only the cell holding a pixel centre gets a value by centre.
    transform = from_origin(0, 10, 10, 10)
    values = np.array([[0.6]], dtype=np.float32)
    grid = _metric_grid(box(0, 0, 2, 2), box(4, 4, 6, 6), box(8, 8, 10, 10))

    by_centre = stac._zonal_means(
        {"ndvi": values}, stac._rasterize_grid(grid, transform, "EPSG:3857", (1, 1)), [1, 2, 3]
    )
    filled = stac._zonal_means_filled({"ndvi": values}, grid, transform, "EPSG:3857", (1, 1), [1, 2, 3])

    assert set(by_centre) == {2}
    assert {gid: m["ndvi"] for gid, m in filled.items()} == {
        1: pytest.approx(0.6),
        2: pytest.approx(0.6),
        3: pytest.approx(0.6),
    }
