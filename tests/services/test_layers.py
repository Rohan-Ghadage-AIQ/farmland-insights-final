from __future__ import annotations

import base64
import io
import types
from datetime import date, datetime, timezone

import geopandas as gpd
import numpy as np
import pytest
from PIL import Image
from pyproj import Transformer
from rasterio.transform import from_origin
from shapely.geometry import box

from app.services import layers
from app.services import stac_service as stac

UTM = "EPSG:32643"


def _grid():
    """The 0.14 ha test field's neighbourhood, in lon/lat."""
    return gpd.GeoDataFrame(
        {"grid_id": [1]}, geometry=[box(74.53397, 17.48799, 74.53422, 17.48871)], crs="EPSG:4326"
    )


def _scene(day: date, cloud: float = 10.0, scene_id: str = "S2B_x", bbox=(74.0, 17.0, 75.0, 18.0), baseline="05.13"):
    return types.SimpleNamespace(
        id=scene_id,
        datetime=datetime(day.year, day.month, day.day, 5, 31, tzinfo=timezone.utc),
        properties={"eo:cloud_cover": cloud, "s2:processing_baseline": baseline},
        bbox=list(bbox),
        assets={band: types.SimpleNamespace(href=f"https://x/{band}.tif") for band in ("B04", "B03", "B02")},
    )


def _decode(layer):
    return np.array(Image.open(io.BytesIO(base64.b64decode(layer.png_base64))))


# --- picture maths ------------------------------------------------------------------------------


def test_true_colour_is_a_fixed_stretch_of_reflectance_0_to_0_25_with_gamma_0_8():
    red = np.array([[0.0, 0.125, 0.25, 0.40]])
    green = np.array([[0.05, 0.125, 0.25, np.nan]])
    blue = np.array([[0.25, 0.125, 0.0, 0.1]])

    out = layers.true_colour(red, green, blue)

    assert out.dtype == np.uint8 and out.shape == (1, 4, 3)
    assert out[0, 0].tolist() == [0, round(255 * 0.2**0.8), 255]
    half = round(255 * 0.5**0.8)  # 146
    assert out[0, 1].tolist() == [half, half, half]
    assert out[0, 2].tolist() == [255, 255, 0]
    assert out[0, 3].tolist() == [255, 0, round(255 * 0.4**0.8)]  # above 0.25 clips, NaN is black


def test_enhanced_picture_stretches_each_band_between_its_own_percentiles_then_gamma_0_9():
    ramp = np.arange(101, dtype=np.float64).reshape(1, 101) / 1000.0  # reflectance 0 .. 0.1
    flat = np.full_like(ramp, 0.2)

    out = layers.enhanced_true_colour(ramp, ramp * 2, flat, low_percentile=2.0, high_percentile=98.0)

    # Band 1: p2 = 0.002, p98 = 0.098. Reflectance 0.050 is exactly halfway.
    assert out[0, 50, 0] == round(255 * 0.5**0.9)
    assert out[0, 0, 0] == 0 and out[0, 100, 0] == 255  # outside the percentiles clips
    assert out[0, 2, 0] == 0 and out[0, 98, 0] == 255  # at the percentiles
    # A band twice as bright and twice as spread gives the same stretched picture.
    assert np.array_equal(out[..., 0], out[..., 1])
    # A band with no spread falls back to the fixed 0..0.25 range: 0.2 -> 0.8 ** 0.9.
    assert out[0, 10, 2] == round(255 * 0.8**0.9)


def test_enhanced_picture_takes_its_percentiles_from_valid_pixels_only():
    band = np.array([[0.0, 0.0, 0.10, 0.20, 0.30]])
    valid = np.array([[False, False, True, True, True]])

    out = layers.enhanced_true_colour(
        band, band, band, low_percentile=0.0, high_percentile=100.0, valid=valid
    )

    assert out[0, 2, 0] == 0 and out[0, 4, 0] == 255  # stretched between 0.10 and 0.30, not 0.0
    assert out[0, 3, 0] == round(255 * 0.5**0.9)


def test_window_bounds_come_from_the_four_corners_of_the_pixel_window():
    # A 20 x 30 pixel window of 10 m pixels with its north-west corner at a known UTM point.
    west, north = 450_500.0, 1_934_000.0
    transform = from_origin(west, north, 10, 10)

    bounds = layers.window_bounds_4326(transform, (20, 30), UTM)

    to_lonlat = Transformer.from_crs(UTM, "EPSG:4326", always_xy=True)
    corners = [to_lonlat.transform(x, y) for x in (west, west + 300) for y in (north, north - 200)]
    lons, lats = [c[0] for c in corners], [c[1] for c in corners]
    assert bounds == pytest.approx((min(lons), min(lats), max(lons), max(lats)), abs=1e-9)
    west_lon, south_lat, east_lon, north_lat = bounds
    # Zone 43 is centred on 75 E (500 000 m): 450 500 m east is about 74.54 E, 1 934 000 m north about 17.5 N.
    assert 74.4 < west_lon < east_lon < 74.6 and 17.4 < south_lat < north_lat < 17.6
    assert (east_lon - west_lon) * 106_000 == pytest.approx(300, rel=0.02)  # 30 px x 10 m
    assert (north_lat - south_lat) * 110_600 == pytest.approx(200, rel=0.02)  # 20 px x 10 m


def test_picture_scale_brings_the_picture_to_about_500_px_wide():
    assert layers.picture_scale(33) * 33 == 495
    assert layers.picture_scale(25) == 20
    assert layers.picture_scale(900) == 1  # a large farm is not shrunk or enlarged
    assert layers.picture_scale(0) >= 1


def test_the_margin_grows_the_box_by_that_many_metres_on_every_side():
    west, south, east, north = layers._margin_bounds([74.5, 17.5, 74.6, 17.6], 150)
    assert (17.5 - south) * 111_320 == pytest.approx(150)
    assert (north - 17.6) * 111_320 == pytest.approx(150)
    assert (74.5 - west) * 111_320 * np.cos(np.radians(17.55)) == pytest.approx(150)
    assert west < 74.5 and east > 74.6


# --- choosing the scene ----------------------------------------------------------------------------


@pytest.fixture
def catalog(monkeypatch):
    """A fake catalogue: ``catalog.items`` is returned for every search, ``catalog.calls`` records them."""
    state = types.SimpleNamespace(items=[], calls=[])

    def search(collection, bbox, start, end, max_cloud_cover=None, max_items=500):
        state.calls.append((collection, start, end))
        return [item for item in state.items if start <= stac._item_date(item) <= end]

    monkeypatch.setattr(stac, "_stac_search", search)
    return state


BBOX = [74.5339, 17.4879, 74.5343, 17.4888]


def test_the_scene_of_the_requested_date_is_used(catalog):
    catalog.items = [_scene(date(2026, 11, 24), scene_id="wanted"), _scene(date(2026, 11, 29), scene_id="later")]

    item = layers.find_scene(BBOX, date(2026, 11, 24), today=date(2026, 12, 1))

    assert item.id == "wanted"
    assert catalog.calls == [(stac.SENTINEL2_COLLECTION, date(2026, 11, 24), date(2026, 11, 24))]


def test_without_a_scene_on_the_date_the_most_recent_one_of_the_last_30_days_is_used(catalog):
    catalog.items = [
        _scene(date(2026, 11, 10), scene_id="old"),
        _scene(date(2026, 11, 29), scene_id="newest"),
        _scene(date(2026, 10, 1), scene_id="too old"),
    ]

    item = layers.find_scene(BBOX, date(2026, 11, 24), today=date(2026, 12, 1))

    assert item.id == "newest"
    assert catalog.calls[-1] == (stac.SENTINEL2_COLLECTION, date(2026, 11, 1), date(2026, 12, 1))
    assert catalog.calls[0][1:] == (date(2026, 11, 24), date(2026, 11, 24))


def test_with_no_date_the_recent_search_is_used_and_nothing_found_gives_none(catalog):
    assert layers.find_scene(BBOX, None, today=date(2026, 12, 1)) is None
    assert len(catalog.calls) == 1  # no search for a specific date

    catalog.items = [_scene(date(2026, 11, 30), scene_id="recent")]
    assert layers.find_scene(BBOX, None, today=date(2026, 12, 1)).id == "recent"


def test_overlapping_tiles_of_one_day_prefer_the_one_covering_the_farm_then_the_clearest(catalog):
    catalog.items = [
        _scene(date(2026, 11, 24), cloud=1, scene_id="edge", bbox=(74.6, 17.0, 75.5, 18.0)),
        _scene(date(2026, 11, 24), cloud=40, scene_id="cloudy", bbox=(74.0, 17.0, 75.0, 18.0)),
        _scene(date(2026, 11, 24), cloud=5, scene_id="clear", bbox=(74.0, 17.0, 75.0, 18.0)),
    ]
    assert layers.find_scene(BBOX, date(2026, 11, 24)).id == "clear"


# --- building the layers (reads mocked) ----------------------------------------------------------------


def _mock_reads(monkeypatch, dn_by_band, transform, *, crs=UTM, seen=None):
    def read(href, bounds, target_shape=None, *, categorical=False):
        if seen is not None:
            seen.append((href, bounds))
        band = href.rsplit("/", 1)[-1].split(".")[0]
        return dn_by_band[band].astype(np.float32), transform, crs

    monkeypatch.setattr(stac, "_read_band_clipped", read)


def _dn(reflectance, shape=(4, 6), offset=1000):
    return np.full(shape, reflectance * 10000 + offset, dtype=np.float32)


def test_two_layers_come_back_with_the_scene_date_bounds_and_a_scaled_png(catalog, monkeypatch):
    catalog.items = [_scene(date(2026, 11, 24))]
    transform = from_origin(450_500.0, 1_934_000.0, 10, 10)
    # Left half bright, right half dark, so the enhanced picture has something to stretch.
    red = _dn(0.10)
    red[:, 3:] = _dn(0.20)[:, 3:]
    seen: list = []
    _mock_reads(monkeypatch, {"B04": red, "B03": _dn(0.10), "B02": _dn(0.05)}, transform, seen=seen)

    out = layers._fetch_rgb_layers_sync(grid_geo_df=_grid(), optical_date=date(2026, 11, 24), margin_m=150)

    assert [layer.id for layer in out] == ["rgb", "rgb_enhanced"]
    plain, enhanced = out
    assert plain.date == enhanced.date == date(2026, 11, 24)
    assert plain.bounds == enhanced.bounds == layers.window_bounds_4326(transform, (4, 6), UTM)
    scale = layers.picture_scale(6)
    assert (plain.width, plain.height) == (6 * scale, 4 * scale)
    # The offset (-1000 for baseline 05.13) is removed before the fixed stretch: 0.10 and 0.20 reflectance.
    picture = _decode(plain)
    assert picture.shape == (4 * scale, 6 * scale, 3)
    assert picture[0, 0].tolist() == [
        round(255 * (0.10 / 0.25) ** 0.8), round(255 * (0.10 / 0.25) ** 0.8), round(255 * (0.05 / 0.25) ** 0.8)
    ]
    assert picture[0, -1, 0] == round(255 * (0.20 / 0.25) ** 0.8)
    assert len(set(map(tuple, picture[0, ::scale].tolist()))) == 2  # nearest-neighbour: sharp pixel blocks
    # The enhanced picture stretches the red band to its own range (0.10 .. 0.20 -> 0 .. 255).
    stretched = _decode(enhanced)
    assert stretched[0, 0, 0] == 0 and stretched[0, -1, 0] == 255
    assert plain.description and enhanced.description
    # The three colour bands were read for the farm plus the margin (wider than the farm itself).
    assert {href for href, _ in seen} == {"https://x/B04.tif", "https://x/B03.tif", "https://x/B02.tif"}
    west, south, east, north = seen[0][1]
    assert west < 74.53397 and east > 74.53422 and south < 17.48799 and north > 17.48871


def test_clouds_are_not_masked_and_nodata_pixels_are_transparent(catalog, monkeypatch):
    catalog.items = [_scene(date(2026, 11, 24))]
    transform = from_origin(450_500.0, 1_934_000.0, 10, 10)
    red = _dn(0.10)
    red[0, 0] = _dn(0.60)[0, 0]  # a bright cloud pixel stays in the picture
    green, blue = _dn(0.10), _dn(0.10)
    for band in (red, green, blue):
        band[3, 5] = 0  # no data in any band

    _mock_reads(monkeypatch, {"B04": red, "B03": green, "B02": blue}, transform)
    plain, enhanced = layers._fetch_rgb_layers_sync(grid_geo_df=_grid(), optical_date=date(2026, 11, 24), margin_m=150)

    picture = _decode(plain)
    assert picture.shape[2] == 4
    assert picture[0, 0, 0] == 255  # cloud is clipped white, not removed
    assert picture[0, 0, 3] == 255 and picture[-1, -1, 3] == 0
    assert _decode(enhanced)[-1, -1, 3] == 0


def test_baseline_before_4_has_no_offset(catalog, monkeypatch):
    catalog.items = [_scene(date(2026, 11, 24), baseline="03.00")]
    transform = from_origin(450_500.0, 1_934_000.0, 10, 10)
    _mock_reads(monkeypatch, {band: _dn(0.25, offset=0) for band in ("B04", "B03", "B02")}, transform)

    plain, _ = layers._fetch_rgb_layers_sync(grid_geo_df=_grid(), optical_date=date(2026, 11, 24), margin_m=150)

    assert _decode(plain)[0, 0].tolist() == [255, 255, 255]


# --- soft failure --------------------------------------------------------------------------------------------


async def test_no_scene_gives_no_layers(catalog):
    assert await layers.fetch_rgb_layers(grid_geo_df=_grid(), optical_date=date(2026, 11, 24)) == []


async def test_a_catalogue_error_gives_no_layers_and_does_not_raise(monkeypatch):
    def broken(*args, **kwargs):
        raise OSError("catalogue unreachable")

    monkeypatch.setattr(stac, "_stac_search", broken)
    assert await layers.fetch_rgb_layers(grid_geo_df=_grid(), optical_date=None) == []


async def test_a_farm_outside_the_scene_gives_no_layers(catalog, monkeypatch):
    catalog.items = [_scene(date(2026, 11, 24))]
    monkeypatch.setattr(
        stac, "_read_band_clipped", lambda *a, **k: (np.array([], dtype=np.float32), from_origin(0, 0, 10, 10), UTM)
    )
    assert await layers.fetch_rgb_layers(grid_geo_df=_grid(), optical_date=date(2026, 11, 24)) == []


async def test_an_unreadable_band_gives_no_layers(catalog, monkeypatch):
    catalog.items = [_scene(date(2026, 11, 24))]

    def read(href, bounds, target_shape=None, *, categorical=False):
        if "B02" in href:
            raise OSError("band unreadable")
        return _dn(0.1), from_origin(450_500.0, 1_934_000.0, 10, 10), UTM

    monkeypatch.setattr(stac, "_read_band_clipped", read)
    assert await layers.fetch_rgb_layers(grid_geo_df=_grid(), optical_date=date(2026, 11, 24)) == []


async def test_bands_of_different_sizes_give_no_layers(catalog, monkeypatch):
    catalog.items = [_scene(date(2026, 11, 24))]
    transform = from_origin(450_500.0, 1_934_000.0, 10, 10)
    _mock_reads(monkeypatch, {"B04": _dn(0.1), "B03": _dn(0.1), "B02": _dn(0.1, shape=(3, 6))}, transform)
    assert await layers.fetch_rgb_layers(grid_geo_df=_grid(), optical_date=date(2026, 11, 24)) == []


async def test_the_margin_defaults_to_the_setting_and_can_be_overridden(monkeypatch):
    margins = []

    def build(*, grid_geo_df, optical_date, margin_m, today=None):
        margins.append(margin_m)
        return []

    monkeypatch.setattr(layers, "_fetch_rgb_layers_sync", build)
    await layers.fetch_rgb_layers(grid_geo_df=_grid(), optical_date=None)
    await layers.fetch_rgb_layers(grid_geo_df=_grid(), optical_date=None, margin_m=60)

    assert margins == [layers.get_settings().layer_margin_m, 60]
    assert layers.get_settings().layer_margin_m == 150
