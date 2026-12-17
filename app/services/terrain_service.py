"""
Terrain from the Copernicus 30 m DEM (Planetary Computer collection ``cop-dem-glo-30``).

Two things come out of it:

* a picture of the field and its surroundings (height relative to the ring around the field), which
  is always given when the DEM can be read, and
* per-cell ``elevation_m``, ``slope_deg`` and ``relative_elevation_m``, but only for fields of at
  least ``terrain_min_field_ha``. A 30 m pixel cannot describe a smaller field: the numbers would look
  exact and not be, so for those fields only the surroundings picture and a note are returned.

The DEM is a surface model (DSM): trees and buildings are included and absolute height is good to a
few metres, so differences under about 1 to 2 m are not reliable. Like the other data services this
one never raises for data problems: it returns empty metrics, no layer and a note saying why.
"""

from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass
from typing import Any

import geopandas as gpd
import numpy as np

from app.config import get_settings
from app.logging import get_logger
from app.models.responses import ImageLayer, TerrainInfo
from app.services.stac_service import (
    _catalog,
    _grid_to_4326,
    _pixel_cell_weights,
    _read_band_clipped,
)
from app.utils.png import rgb_to_png_base64

logger = get_logger(__name__)

DEM_COLLECTION = "cop-dem-glo-30"
DEM_ASSET = "data"
METRES_PER_DEGREE_LAT = 111_132.0
METRES_PER_DEGREE_LON_EQUATOR = 111_320.0
# Heights outside this range are no-data codes (such as -32767), not terrain.
DEM_MIN_VALID_M = -500.0
DEM_MAX_VALID_M = 9_000.0
# The picture is scaled (nearest neighbour) to about this width so single pixels stay visible.
PICTURE_TARGET_WIDTH_PX = 500
# Colour limits are symmetric around 0, at least this wide so a flat area is not exaggerated.
MIN_LEGEND_LIMIT_M = 2.0
_NICE_LIMITS_M = (2.0, 3.0, 5.0, 10.0, 15.0, 20.0, 30.0, 50.0, 75.0, 100.0, 150.0, 200.0, 300.0, 500.0)
SURFACE_MODEL_NOTE = (
    "Heights come from a surface model (trees and buildings included, good to a few metres), "
    "so height differences under about 1 to 2 m are not reliable."
)


@dataclass(frozen=True)
class TerrainResult:
    metrics_by_grid_id: dict[int, dict[str, float]]
    layers: list[ImageLayer]
    info: TerrainInfo


@dataclass(frozen=True)
class _Dem:
    """Heights in metres (NaN = no data) on a regular lon/lat grid."""

    heights: np.ndarray
    transform: Any  # affine.Affine, north-up, pixel size in degrees

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        rows, cols = self.heights.shape
        tf = self.transform
        return (tf.c, tf.f + rows * tf.e, tf.c + cols * tf.a, tf.f)

    @property
    def pixel_size_m(self) -> tuple[float, float]:
        """Pixel width and height in metres at the latitude of the window centre."""
        west, south, east, north = self.bounds
        return _pixel_size_m(self.transform, (south + north) / 2.0)


def _pixel_size_m(transform: Any, latitude: float) -> tuple[float, float]:
    dx = abs(transform.a) * METRES_PER_DEGREE_LON_EQUATOR * math.cos(math.radians(latitude))
    dy = abs(transform.e) * METRES_PER_DEGREE_LAT
    return dx, dy


# ---------------------------------------------------------------------------
# Reading the DEM
# ---------------------------------------------------------------------------


def _search_dem_hrefs(bounds: tuple[float, float, float, float]) -> list[str]:
    """Signed links to every DEM tile that touches the window (one, or several near a tile edge)."""
    search = _catalog().search(collections=[DEM_COLLECTION], bbox=list(bounds))
    hrefs: list[str] = []
    for item in search.items():
        asset = item.assets.get(DEM_ASSET)
        if asset is not None:
            hrefs.append(asset.href)
    return hrefs


def _read_tile(href: str, bounds: tuple[float, float, float, float]) -> tuple[np.ndarray, Any] | None:
    """One tile's part of the window, snapped to the DEM grid. None when the tile has nothing there."""
    array, transform, _crs = _read_band_clipped(href, bounds)
    if array.size == 0 or array.ndim != 2:
        return None
    return array, transform


def _mosaic(tiles: list[tuple[np.ndarray, Any]]) -> _Dem:
    """
    Merge window pieces read from neighbouring tiles into one array.

    All Copernicus tiles share one pixel grid, so every piece lands on whole-pixel offsets. A
    piece's no-data never overwrites a height another piece has already provided.
    """
    first = tiles[0][1]
    px, py = first.a, first.e  # py is negative (north-up)
    west = min(tf.c for _, tf in tiles)
    north = max(tf.f for _, tf in tiles)
    east = max(tf.c + arr.shape[1] * px for arr, tf in tiles)
    south = min(tf.f + arr.shape[0] * py for arr, tf in tiles)
    width = int(round((east - west) / px))
    height = int(round((south - north) / py))
    out = np.full((height, width), np.nan, dtype=np.float32)
    for arr, tf in tiles:
        col0 = int(round((tf.c - west) / px))
        row0 = int(round((tf.f - north) / py))
        view = out[row0 : row0 + arr.shape[0], col0 : col0 + arr.shape[1]]
        piece = arr[: view.shape[0], : view.shape[1]]
        view[:] = np.where(np.isfinite(piece), piece, view)
    from affine import Affine  # type: ignore[import-untyped]

    return _Dem(heights=out, transform=Affine(px, 0.0, west, 0.0, py, north))


def _clean_heights(heights: np.ndarray) -> np.ndarray:
    heights = heights.astype(np.float32, copy=True)
    heights[(heights < DEM_MIN_VALID_M) | (heights > DEM_MAX_VALID_M)] = np.nan
    return heights


def _read_dem(bounds: tuple[float, float, float, float]) -> _Dem | None:
    """Read the window from all tiles that touch it. None when nothing usable was read."""
    hrefs = _search_dem_hrefs(bounds)
    tiles = []
    for href in hrefs:
        piece = _read_tile(href, bounds)
        if piece is not None:
            tiles.append(piece)
    if not tiles:
        return None
    dem = _mosaic(tiles)
    heights = _clean_heights(dem.heights)
    if not np.isfinite(heights).any():
        return None
    return _Dem(heights=heights, transform=dem.transform)


def _window_bounds(grid_4326: gpd.GeoDataFrame, context_m: float) -> tuple[float, float, float, float]:
    """The farm bounding box plus ``context_m`` on every side, in lon/lat degrees."""
    west, south, east, north = grid_4326.total_bounds
    lat = (south + north) / 2.0
    dlat = context_m / METRES_PER_DEGREE_LAT
    dlon = context_m / (METRES_PER_DEGREE_LON_EQUATOR * max(math.cos(math.radians(lat)), 0.01))
    return (west - dlon, south - dlat, east + dlon, north + dlat)


# ---------------------------------------------------------------------------
# Terrain maths
# ---------------------------------------------------------------------------


def horn_slope_deg(heights: np.ndarray, dx_m: float, dy_m: float) -> np.ndarray:
    """
    Slope in degrees by Horn's method (3 x 3 weighted differences), using the real pixel size in metres.
    The edge pixels use their own value as the missing neighbour. A pixel with a missing (NaN)
    neighbour has no slope.
    """
    z = np.pad(heights.astype(np.float64), 1, mode="edge")
    z1, z2, z3 = z[:-2, :-2], z[:-2, 1:-1], z[:-2, 2:]
    z4, z6 = z[1:-1, :-2], z[1:-1, 2:]
    z7, z8, z9 = z[2:, :-2], z[2:, 1:-1], z[2:, 2:]
    dzdx = ((z3 + 2 * z6 + z9) - (z1 + 2 * z4 + z7)) / (8.0 * dx_m)
    dzdy = ((z7 + 2 * z8 + z9) - (z1 + 2 * z2 + z3)) / (8.0 * dy_m)
    return np.degrees(np.arctan(np.hypot(dzdx, dzdy)))


def _bilinear(values: np.ndarray, transform: Any, lon: float, lat: float) -> float:
    """Value at a point between pixel centres; missing neighbours are left out and weights renormalised."""
    fx = (lon - transform.c) / transform.a - 0.5
    fy = (lat - transform.f) / transform.e - 0.5
    rows, cols = values.shape
    fx = min(max(fx, 0.0), cols - 1.0)
    fy = min(max(fy, 0.0), rows - 1.0)
    x0, y0 = int(math.floor(fx)), int(math.floor(fy))
    x1, y1 = min(x0 + 1, cols - 1), min(y0 + 1, rows - 1)
    tx, ty = fx - x0, fy - y0
    total = weight = 0.0
    for (yy, xx, w) in (
        (y0, x0, (1 - tx) * (1 - ty)),
        (y0, x1, tx * (1 - ty)),
        (y1, x0, (1 - tx) * ty),
        (y1, x1, tx * ty),
    ):
        value = values[yy, xx]
        if w > 0 and np.isfinite(value):
            total += w * float(value)
            weight += w
    return total / weight if weight > 0 else float("nan")


def _per_cell_values(grid_4326: gpd.GeoDataFrame, dem: _Dem, *layers: np.ndarray) -> list[dict[int, float]]:
    """
    One value per cell for each array in ``layers`` (all on the DEM grid).

    A cell as large as a pixel or larger gets the area-weighted mean of the pixels it covers. A cell
    smaller than a pixel would just copy one pixel, so it samples by bilinear interpolation at its centroid.
    """
    shape = dem.heights.shape
    cell_of, pixel_of, weight_of = _pixel_cell_weights(grid_4326, dem.transform, grid_4326.crs, shape)
    results: list[dict[int, float]] = [{} for _ in layers]
    covered = {}
    for gid in np.unique(cell_of).tolist() if cell_of.size else []:
        covered[gid] = cell_of == gid
    for row in grid_4326.itertuples(index=False):
        gid = int(row.grid_id)
        mask = covered.get(gid)
        pixel_area = float(weight_of[mask].sum()) if mask is not None else 0.0
        centroid = row.geometry.centroid
        for out, values in zip(results, layers):
            if mask is not None and pixel_area >= 1.0:
                v = values.reshape(-1)[pixel_of[mask]].astype(np.float64)
                w = weight_of[mask]
                ok = np.isfinite(v)
                value = float((v[ok] * w[ok]).sum() / w[ok].sum()) if ok.any() else float("nan")
            else:
                value = _bilinear(values, dem.transform, centroid.x, centroid.y)
            if math.isfinite(value):
                out[gid] = value
    return results


def _ring_mean(dem: _Dem, field_utm: Any, utm_crs: Any, ring_m: float) -> float:
    """
    Mean height of the ring from the field boundary out to ``ring_m``, the field itself left out
    (what 'surroundings' means). Falls back to all of the window outside the field if the ring has no data.
    """
    from rasterio.features import geometry_mask  # type: ignore[import-untyped]

    def to_degrees(geometry: Any) -> Any:
        return gpd.GeoSeries([geometry], crs=utm_crs).to_crs(4326).iloc[0]

    shape = dem.heights.shape
    field_mask = ~geometry_mask([to_degrees(field_utm)], out_shape=shape, transform=dem.transform)
    ring = field_utm.buffer(ring_m).difference(field_utm)
    ring_mask = ~geometry_mask([to_degrees(ring)], out_shape=shape, transform=dem.transform)
    valid = np.isfinite(dem.heights)
    for mask in (ring_mask & ~field_mask & valid, ~field_mask & valid):
        if mask.any():
            return float(dem.heights[mask].mean())
    return float(np.nanmean(dem.heights))


# ---------------------------------------------------------------------------
# The picture
# ---------------------------------------------------------------------------


def _legend_limit(relative: np.ndarray) -> float:
    """A symmetric limit that holds nearly all of the values, rounded up to a round number, at least 2 m."""
    finite = np.abs(relative[np.isfinite(relative)])
    if finite.size == 0:
        return MIN_LEGEND_LIMIT_M
    wanted = max(float(np.percentile(finite, 98)), MIN_LEGEND_LIMIT_M)
    for limit in _NICE_LIMITS_M:
        if limit >= wanted:
            return limit
    return float(math.ceil(wanted / 100.0) * 100.0)


def _hillshade(heights: np.ndarray, dx_m: float, dy_m: float) -> np.ndarray:
    """Illumination (0..1) with the light from the north-west at 45 degrees; flat ground gives cos(45 degrees)."""
    z = np.pad(heights.astype(np.float64), 1, mode="edge")
    dzdx = ((z[:-2, 2:] + 2 * z[1:-1, 2:] + z[2:, 2:]) - (z[:-2, :-2] + 2 * z[1:-1, :-2] + z[2:, :-2])) / (8.0 * dx_m)
    dzdy = ((z[2:, :-2] + 2 * z[2:, 1:-1] + z[2:, 2:]) - (z[:-2, :-2] + 2 * z[:-2, 1:-1] + z[:-2, 2:])) / (8.0 * dy_m)
    slope = np.arctan(np.hypot(dzdx, dzdy))
    aspect = np.arctan2(dzdy, -dzdx)
    azimuth, altitude = math.radians(315.0), math.radians(45.0)
    zenith = math.pi / 2 - altitude
    shade = np.cos(zenith) * np.cos(slope) + np.sin(zenith) * np.sin(slope) * np.cos((math.pi / 2 - azimuth) - aspect)
    return np.nan_to_num(shade, nan=math.cos(zenith))


def _dem_layer(dem: _Dem, ring_mean: float) -> ImageLayer:
    """The surroundings picture: height relative to the ring mean, cividis, with a mild hillshade."""
    from matplotlib import colormaps

    relative = dem.heights - ring_mean
    limit = _legend_limit(relative)
    dx_m, dy_m = dem.pixel_size_m
    scaled = np.clip((relative + limit) / (2 * limit), 0.0, 1.0)
    rgba = colormaps["cividis"](np.nan_to_num(scaled, nan=0.5), bytes=False)
    # Mild: a flat pixel keeps its colour, a pixel facing the light is up to ~15% brighter, the other way darker.
    flat = math.cos(math.radians(45.0))
    factor = np.clip(1.0 + 0.5 * (_hillshade(dem.heights, dx_m, dy_m) - flat), 0.85, 1.15)
    rgba[..., :3] = np.clip(rgba[..., :3] * factor[..., None], 0.0, 1.0)
    rgba[..., 3] = np.where(np.isfinite(relative), 1.0, 0.0)
    picture = (rgba * 255.0 + 0.5).astype(np.uint8)

    scale = max(1, int(round(PICTURE_TARGET_WIDTH_PX / picture.shape[1])))
    png, width, height = rgb_to_png_base64(picture, scale=scale)
    west, south, east, north = dem.bounds
    return ImageLayer(
        id="dem",
        date=None,
        bounds=(float(west), float(south), float(east), float(north)),
        width=width,
        height=height,
        png_base64=png,
        legend_min=-limit,
        legend_max=limit,
        legend_unit="m",
        description=(
            f"Ground height compared with the average of the surroundings (the ring up to "
            f"{get_settings().terrain_ring_m} m around the field). Dark blue is lower than the "
            f"surroundings, yellow is higher. {SURFACE_MODEL_NOTE}"
        ),
    )


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------


def _field_area_ha(grid_4326: gpd.GeoDataFrame) -> tuple[float, Any, Any]:
    """Field area in hectares (cells merged, measured in UTM), with the merged shape and its UTM CRS."""
    utm_crs = grid_4326.estimate_utm_crs()
    field_utm = grid_4326.to_crs(utm_crs).geometry.union_all()
    return float(field_utm.area) / 10_000.0, field_utm, utm_crs


def _fetch_terrain_sync(grid_geo_df: gpd.GeoDataFrame) -> TerrainResult:
    settings = get_settings()
    grid_4326 = _grid_to_4326(grid_geo_df)
    area_ha, field_utm, utm_crs = _field_area_ha(grid_4326)
    min_ha = float(settings.terrain_min_field_ha)
    big_enough = area_ha >= min_ha

    def info(*, available: bool, resolution: float = 30.0, note: str | None = None) -> TerrainInfo:
        return TerrainInfo(
            field_area_ha=round(area_ha, 4),
            min_field_area_ha=min_ha,
            per_cell_available=available,
            dem_resolution_m=resolution,
            note=note,
        )

    bounds = _window_bounds(grid_4326, max(settings.terrain_context_m, settings.terrain_ring_m))
    try:
        dem = _read_dem(bounds)
    except Exception as exc:  # network, GDAL or STAC problems must not fail the analysis
        logger.warning("terrain_dem_read_failed", extra={"error": str(exc)})
        dem = None
    if dem is None:
        return TerrainResult(
            {}, [], info(available=False, note="The elevation data could not be read for this location right now, so there are no terrain results.")
        )

    dx_m, dy_m = dem.pixel_size_m
    resolution = round(math.sqrt(dx_m * dy_m), 1)
    ring_mean = _ring_mean(dem, field_utm, utm_crs, float(settings.terrain_ring_m))
    layer = _dem_layer(dem, ring_mean)

    if not big_enough:
        pixels = area_ha * 10_000.0 / (dx_m * dy_m)
        note = (
            f"This field covers about {pixels:.1f} elevation pixels (each about {resolution:.0f} m); "
            f"terrain numbers need a field of at least {min_ha:g} ha, so none are given. "
            f"The picture shows the surroundings. {SURFACE_MODEL_NOTE}"
        )
        return TerrainResult({}, [layer], info(available=False, resolution=resolution, note=note))

    slope = horn_slope_deg(dem.heights, dx_m, dy_m)
    elevation, slope_cells = _per_cell_values(grid_4326, dem, dem.heights, slope)
    metrics: dict[int, dict[str, float]] = {}
    for gid, height in elevation.items():
        values = {
            "elevation_m": round(height, 2),
            "relative_elevation_m": round(height - ring_mean, 2),
        }
        if gid in slope_cells:
            values["slope_deg"] = round(slope_cells[gid], 2)
        metrics[gid] = values
    return TerrainResult(metrics, [layer], info(available=True, resolution=resolution, note=SURFACE_MODEL_NOTE))


async def fetch_terrain(*, grid_geo_df: gpd.GeoDataFrame) -> TerrainResult:
    """Terrain numbers and the surroundings picture for the farm; never raises for data problems."""
    try:
        return await asyncio.to_thread(_fetch_terrain_sync, grid_geo_df)
    except Exception as exc:
        logger.warning("terrain_failed", extra={"error": str(exc)})
        settings = get_settings()
        return TerrainResult(
            {},
            [],
            TerrainInfo(
                field_area_ha=0.0,
                min_field_area_ha=float(settings.terrain_min_field_ha),
                per_cell_available=False,
                note="Terrain results are not available right now.",
            ),
        )
