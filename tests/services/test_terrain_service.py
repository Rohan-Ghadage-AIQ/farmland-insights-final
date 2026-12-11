from __future__ import annotations

import asyncio
import base64
import io
import math

import geopandas as gpd
import numpy as np
import pytest
from affine import Affine
from PIL import Image
from shapely.geometry import box

from app.services import terrain_service as terrain
from app.services.geometry_service import create_grid

PIXEL_DEG = 1.0 / 3600.0  # the Copernicus 30 m grid
CENTRE_LON, CENTRE_LAT = 74.534, 17.4883
UTM = "EPSG:32643"


def _grid(width_m: float, height_m: float) -> gpd.GeoDataFrame:
    """A farm of the given size centred on the test location, cut into 50 m cells."""
    centre = gpd.GeoSeries([box(0, 0, 1, 1)], crs=4326)  # placeholder to project the centre
    x, y = gpd.GeoSeries(gpd.points_from_xy([CENTRE_LON], [CENTRE_LAT]), crs=4326).to_crs(UTM).iloc[0].coords[0]
    del centre
    farm = gpd.GeoDataFrame(
        geometry=[box(x - width_m / 2, y - height_m / 2, x + width_m / 2, y + height_m / 2)], crs=UTM
    ).to_crs(4326)
    return create_grid(farm, cell_size=50)


def _dem_for(grid: gpd.GeoDataFrame, height_of, *, context_m: float = 1000.0) -> terrain._Dem:
    """A DEM on the real 1 arc-second grid covering the farm plus context; height_of(east_m, north_m)."""
    west, south, east, north = terrain._window_bounds(grid, context_m)
    west = math.floor(west / PIXEL_DEG) * PIXEL_DEG
    north = math.ceil(north / PIXEL_DEG) * PIXEL_DEG
    cols = int(math.ceil((east - west) / PIXEL_DEG))
    rows = int(math.ceil((north - south) / PIXEL_DEG))
    tf = Affine(PIXEL_DEG, 0, west, 0, -PIXEL_DEG, north)
    lon = west + (np.arange(cols) + 0.5) * PIXEL_DEG
    lat = north - (np.arange(rows) + 0.5) * PIXEL_DEG
    east_m = (lon - CENTRE_LON) * 111320.0 * math.cos(math.radians(CENTRE_LAT))
    north_m = (lat - CENTRE_LAT) * 111132.0
    ee, nn = np.meshgrid(east_m, north_m)
    return terrain._Dem(heights=height_of(ee, nn).astype(np.float32), transform=tf)


def _run(grid: gpd.GeoDataFrame, dem: terrain._Dem | None, monkeypatch: pytest.MonkeyPatch) -> terrain.TerrainResult:
    monkeypatch.setattr(terrain, "_read_dem", lambda bounds: dem)
    return asyncio.run(terrain.fetch_terrain(grid_geo_df=grid))


def test_tilted_plane_gives_slope_and_elevation(monkeypatch):
    grid = _grid(130, 100)  # about 1.3 ha
    dem = _dem_for(grid, lambda e, n: 700.0 + 0.05 * n)  # rises 5 m per 100 m northwards

    result = _run(grid, dem, monkeypatch)

    assert result.info.per_cell_available is True
    assert set(result.metrics_by_grid_id) == set(grid["grid_id"])
    expected_slope = math.degrees(math.atan(0.05))
    assert expected_slope == pytest.approx(2.862, abs=0.001)
    for gid, values in result.metrics_by_grid_id.items():
        assert values["slope_deg"] == pytest.approx(expected_slope, abs=0.05)
        centroid = grid.loc[grid["grid_id"] == gid, "geometry"].iloc[0].centroid
        expected_elevation = 700.0 + 0.05 * (centroid.y - CENTRE_LAT) * 111132.0
        assert values["elevation_m"] == pytest.approx(expected_elevation, abs=0.15)
        # On a plane the ring averages to the height at the field centre, so a cell is high or low
        # only by its own offset from the centre.
        assert values["relative_elevation_m"] == pytest.approx(expected_elevation - 700.0, abs=0.3)


def test_bowl_gives_negative_relative_elevation_at_the_low_cell(monkeypatch):
    grid = _grid(130, 100)
    dem = _dem_for(grid, lambda e, n: 700.0 + 0.00005 * (e**2 + n**2))  # lowest at the field centre

    result = _run(grid, dem, monkeypatch)

    relative = {gid: v["relative_elevation_m"] for gid, v in result.metrics_by_grid_id.items()}
    centres = {
        int(r.grid_id): (r.geometry.centroid.x - CENTRE_LON) ** 2 + (r.geometry.centroid.y - CENTRE_LAT) ** 2
        for r in grid.itertuples(index=False)
    }
    lowest = min(centres, key=centres.get)
    highest = max(centres, key=centres.get)
    assert relative[lowest] < -1.0
    assert relative[lowest] < relative[highest]
    assert result.metrics_by_grid_id[lowest]["elevation_m"] < result.metrics_by_grid_id[highest]["elevation_m"]


def test_small_field_withholds_numbers_but_keeps_the_picture(monkeypatch):
    grid = _grid(40, 35)  # 0.14 ha, like the tomato test field
    dem = _dem_for(grid, lambda e, n: 710.0 + 0.02 * n)

    result = _run(grid, dem, monkeypatch)

    assert result.metrics_by_grid_id == {}
    assert result.info.per_cell_available is False
    assert result.info.field_area_ha == pytest.approx(0.14, abs=0.02)
    assert result.info.min_field_area_ha == 1.0
    assert "elevation pixels" in result.info.note and "surroundings" in result.info.note
    assert [layer.id for layer in result.layers] == ["dem"]


def test_area_rule_boundary(monkeypatch):
    just_under = _grid(99, 100)  # 0.99 ha
    just_over = _grid(101, 100)  # 1.01 ha
    flat = lambda e, n: np.full_like(e, 700.0)  # noqa: E731
    assert _run(just_under, _dem_for(just_under, flat), monkeypatch).info.per_cell_available is False
    assert _run(just_over, _dem_for(just_over, flat), monkeypatch).info.per_cell_available is True


def test_picture_layer_is_exact_and_readable(monkeypatch):
    grid = _grid(130, 100)
    dem = _dem_for(grid, lambda e, n: 700.0 + 0.00005 * (e**2 + n**2))

    layer = _run(grid, dem, monkeypatch).layers[0]

    rows, cols = dem.heights.shape
    tf = dem.transform
    assert layer.id == "dem" and layer.date is None
    assert layer.bounds == pytest.approx((tf.c, tf.f - rows * PIXEL_DEG, tf.c + cols * PIXEL_DEG, tf.f), abs=1e-12)
    assert 400 <= layer.width <= 700
    assert layer.width / layer.height == pytest.approx(cols / rows, rel=1e-6)
    assert layer.legend_unit == "m"
    assert layer.legend_min == -layer.legend_max and layer.legend_max >= 2.0
    image = Image.open(io.BytesIO(base64.b64decode(layer.png_base64)))
    assert image.size == (layer.width, layer.height)
    assert layer.description and "surface model" in layer.description


def test_flat_area_legend_is_not_exaggerated(monkeypatch):
    grid = _grid(130, 100)
    dem = _dem_for(grid, lambda e, n: 700.0 + 0.0001 * n)  # 0.1 m of relief over the window

    layer = _run(grid, dem, monkeypatch).layers[0]

    assert (layer.legend_min, layer.legend_max) == (-2.0, 2.0)


def test_legend_limit_rounds_up_to_a_round_number():
    assert terrain._legend_limit(np.array([0.1, -0.3])) == 2.0
    assert terrain._legend_limit(np.array([-6.1, 4.0, 1.0])) == 10.0
    assert terrain._legend_limit(np.full((3, 3), np.nan)) == 2.0


def test_horn_slope_on_a_plane_and_with_nan():
    heights = np.fromfunction(lambda r, c: 10.0 + 0.1 * c * 30.0, (5, 5))  # 10 % grade east-west, 30 m pixels
    slope = terrain.horn_slope_deg(heights, 30.0, 30.0)
    assert slope[:, 1:-1] == pytest.approx(math.degrees(math.atan(0.1)), abs=1e-6)  # edges see half the plane
    heights[2, 2] = np.nan
    assert np.isnan(terrain.horn_slope_deg(heights, 30.0, 30.0)[2, 1])  # a missing neighbour


def test_bilinear_between_pixel_centres():
    tf = Affine(PIXEL_DEG, 0, 74.0, 0, -PIXEL_DEG, 18.0)
    values = np.array([[0.0, 10.0], [20.0, 30.0]])
    lon = 74.0 + PIXEL_DEG  # the corner shared by the four pixels
    lat = 18.0 - PIXEL_DEG
    assert terrain._bilinear(values, tf, lon, lat) == pytest.approx(15.0)
    values[0, 0] = np.nan
    assert terrain._bilinear(values, tf, lon, lat) == pytest.approx(20.0)  # (10 + 20 + 30) / 3


def test_mosaic_joins_two_tiles(monkeypatch):
    """A window straddling the 75 E tile edge is read from two tiles and joined without a seam."""
    full = np.arange(12 * 20, dtype=np.float32).reshape(12, 20) + 500.0
    west = 74.9
    window_west = west
    north = 17.9
    left = (full[:, :10], Affine(PIXEL_DEG, 0, window_west, 0, -PIXEL_DEG, north))
    right = (full[:, 10:], Affine(PIXEL_DEG, 0, window_west + 10 * PIXEL_DEG, 0, -PIXEL_DEG, north))
    reads = {"https://tile/a.tif": left, "https://tile/b.tif": right}
    monkeypatch.setattr(terrain, "_search_dem_hrefs", lambda bounds: list(reads))
    monkeypatch.setattr(terrain, "_read_tile", lambda href, bounds: reads[href])

    dem = terrain._read_dem((74.9, 17.8, 75.1, 17.9))

    assert dem is not None
    assert np.array_equal(dem.heights, full)
    assert dem.bounds == pytest.approx((west, north - 12 * PIXEL_DEG, west + 20 * PIXEL_DEG, north))


def test_mosaic_keeps_heights_when_a_piece_has_no_data():
    a = (np.full((4, 6), 700.0, dtype=np.float32), Affine(PIXEL_DEG, 0, 74.0, 0, -PIXEL_DEG, 17.0))
    b_values = np.full((4, 6), np.nan, dtype=np.float32)
    b_values[:, 3:] = 800.0
    b = (b_values, Affine(PIXEL_DEG, 0, 74.0 + 3 * PIXEL_DEG, 0, -PIXEL_DEG, 17.0))
    dem = terrain._mosaic([a, b])
    assert dem.heights.shape == (4, 9)
    assert (dem.heights[:, :6] == 700.0).all() and (dem.heights[:, 6:] == 800.0).all()


def test_read_dem_ignores_nodata_codes_and_returns_none_when_empty(monkeypatch):
    tf = Affine(PIXEL_DEG, 0, 74.0, 0, -PIXEL_DEG, 17.0)
    monkeypatch.setattr(terrain, "_search_dem_hrefs", lambda bounds: ["x"])
    monkeypatch.setattr(terrain, "_read_tile", lambda href, bounds: (np.array([[700.0, -32767.0]], dtype=np.float32), tf))
    dem = terrain._read_dem((74.0, 17.0, 74.1, 17.1))
    assert dem.heights[0, 0] == 700.0 and np.isnan(dem.heights[0, 1])

    monkeypatch.setattr(terrain, "_read_tile", lambda href, bounds: None)
    assert terrain._read_dem((74.0, 17.0, 74.1, 17.1)) is None
    monkeypatch.setattr(terrain, "_search_dem_hrefs", lambda bounds: [])
    assert terrain._read_dem((74.0, 17.0, 74.1, 17.1)) is None


@pytest.mark.parametrize("failure", ["none", "raises"])
def test_soft_fail_when_the_dem_cannot_be_read(monkeypatch, failure):
    grid = _grid(130, 100)

    def read(bounds):
        if failure == "raises":
            raise OSError("network down")
        return None

    monkeypatch.setattr(terrain, "_read_dem", read)
    result = asyncio.run(terrain.fetch_terrain(grid_geo_df=grid))

    assert result.metrics_by_grid_id == {} and result.layers == []
    assert result.info.per_cell_available is False
    assert result.info.note and "could not be read" in result.info.note
    assert result.info.field_area_ha == pytest.approx(1.3, abs=0.05)
