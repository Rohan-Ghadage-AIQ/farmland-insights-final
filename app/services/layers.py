"""
True-colour pictures of the farm and its surroundings (RGB and enhanced RGB), for the map and report.

A farmer should see what is on the ground before reading any number, so these pictures show the
**same Sentinel-2 L2A pass the report uses**, the farm plus a margin around it, with clouds left in.

Public API
----------
fetch_rgb_layers   - two ImageLayer objects, ids "rgb" and "rgb_enhanced" (empty list when there is
                     no picture to show; it never raises for missing or unreadable data)

Pictures are read on the satellite's own 10 m grid (the window is snapped to whole pixels) and the
map bounds are computed from the exact pixel-window corners, so the picture lines up with the map.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from math import cos, radians
from typing import Any

import geopandas as gpd
import numpy as np

from app.config import get_settings
from app.logging import get_logger
from app.models.responses import ImageLayer
from app.services import stac_service as stac
from app.utils.png import rgb_to_png_base64

logger = get_logger(__name__)

# Colour -> Sentinel-2 L2A asset (all 10 m).
RGB_BANDS: dict[str, str] = {"red": "B04", "green": "B03", "blue": "B02"}
# How far back to look for the most recent scene when the requested date has none.
FALLBACK_DAYS = 30
# Fixed stretch of the plain picture (same as the notebook's true_colour): reflectance 0..0.25, gamma 0.8.
FIXED_STRETCH_MAX = 0.25
FIXED_GAMMA = 0.8
ENHANCED_GAMMA = 0.9
# The pictures are scaled up by whole pixels to about this width; 10 m pixels stay sharp squares.
TARGET_PICTURE_WIDTH_PX = 500
METRES_PER_DEGREE = 111_320.0


# ---------------------------------------------------------------------------
# Picture maths (pure functions)
# ---------------------------------------------------------------------------


def true_colour(red: np.ndarray, green: np.ndarray, blue: np.ndarray) -> np.ndarray:
    """
    The plain picture: reflectance 0..0.25 mapped to 0..255 with gamma 0.8, the same for every field
    and date so pictures can be compared. Returns an (rows, cols, 3) uint8 array. NaN is black.
    """
    rgb = np.nan_to_num(np.dstack([red, green, blue]).astype(np.float64))
    stretched = np.clip(rgb / FIXED_STRETCH_MAX, 0.0, 1.0) ** FIXED_GAMMA
    return np.round(stretched * 255.0).astype(np.uint8)


def enhanced_true_colour(
    red: np.ndarray,
    green: np.ndarray,
    blue: np.ndarray,
    *,
    low_percentile: float,
    high_percentile: float,
    valid: np.ndarray | None = None,
) -> np.ndarray:
    """
    Enhanced True Colour Image (ETCI): the picture's own contrast stretch, so differences on the land
    stand out.

    Each band is stretched on its own between its ``low_percentile`` and ``high_percentile`` (taken
    over the valid pixels of this picture, default 2 and 98) to 0..1, then gamma 0.9 and 0..255.
    The stretch depends on the picture, so colours are not comparable between dates; the plain
    picture is for that. A band with no spread (all one value) uses the fixed 0..0.25 range instead.
    """
    bands = [np.nan_to_num(np.asarray(band, dtype=np.float64)) for band in (red, green, blue)]
    sample = np.ones(bands[0].shape, dtype=bool) if valid is None else np.asarray(valid, dtype=bool)
    out = np.empty(bands[0].shape + (3,), dtype=np.float64)
    for index, band in enumerate(bands):
        values = band[sample]
        low, high = (
            np.percentile(values, [low_percentile, high_percentile]) if values.size else (0.0, 0.0)
        )
        if not high > low:
            low, high = 0.0, FIXED_STRETCH_MAX
        out[..., index] = np.clip((band - low) / (high - low), 0.0, 1.0) ** ENHANCED_GAMMA
    return np.round(out * 255.0).astype(np.uint8)


def window_bounds_4326(transform: Any, shape: tuple[int, int], crs: Any) -> tuple[float, float, float, float]:
    """
    [west, south, east, north] in lon/lat of a pixel window.

    The four corners of the window (not just two) are transformed and the extremes taken, because a
    north-up rectangle in a projected grid is slightly rotated in lon/lat and the picture must cover
    exactly the same ground as its pixels.
    """
    from rasterio.warp import transform as warp_transform  # type: ignore[import-untyped]

    height, width = shape
    west, north = transform.c, transform.f
    east, south = west + transform.a * width, north + transform.e * height
    xs, ys = warp_transform(crs, "EPSG:4326", [west, east, east, west], [north, north, south, south])
    return (float(min(xs)), float(min(ys)), float(max(xs)), float(max(ys)))


def picture_scale(width_px: int) -> int:
    """Whole-number enlargement that brings a picture ``width_px`` wide to about 500 px."""
    return max(1, round(TARGET_PICTURE_WIDTH_PX / max(1, width_px)))


def _margin_bounds(bbox: Sequence[float], margin_m: int) -> tuple[float, float, float, float]:
    """The farm's lon/lat box grown by ``margin_m`` metres on every side."""
    west, south, east, north = bbox
    d_lat = margin_m / METRES_PER_DEGREE
    d_lon = margin_m / (METRES_PER_DEGREE * max(0.05, cos(radians((south + north) / 2))))
    return (west - d_lon, south - d_lat, east + d_lon, north + d_lat)


def _dn_offset(item: Any) -> float:
    """Baseline 04.00 and later store reflectance x 10 000 + 1000: remove the 1000."""
    try:
        return -1000.0 if float(str(item.properties.get("s2:processing_baseline", "0"))) >= 4.0 else 0.0
    except ValueError:
        return 0.0


# ---------------------------------------------------------------------------
# Scene choice and reading (blocking: run in a thread)
# ---------------------------------------------------------------------------


def _covers(item: Any, bbox: Sequence[float]) -> bool:
    footprint = getattr(item, "bbox", None)
    if not footprint:
        return True
    return footprint[0] <= bbox[0] and footprint[1] <= bbox[1] and footprint[2] >= bbox[2] and footprint[3] >= bbox[3]


def _best_of(items: Sequence[Any], bbox: Sequence[float]) -> Any:
    """Among scenes of one day (tiles overlap): one that covers the farm, then the clearest."""
    return min(items, key=lambda item: (not _covers(item, bbox), stac._cloud_cover(item)))


def find_scene(bbox: Sequence[float], optical_date: date | None, today: date | None = None) -> Any | None:
    """
    The Sentinel-2 L2A scene to show: the one of ``optical_date``, else the most recent within
    ``FALLBACK_DAYS`` days before today, else None.
    """
    if optical_date is not None:
        items = stac._stac_search(stac.SENTINEL2_COLLECTION, list(bbox), optical_date, optical_date)
        if items:
            return _best_of(items, bbox)
        logger.info("layers_no_scene_on_date", extra={"date": optical_date.isoformat()})
    end = today or date.today()
    items = stac._stac_search(stac.SENTINEL2_COLLECTION, list(bbox), end - timedelta(days=FALLBACK_DAYS), end)
    dated = [(when, item) for item in items if (when := stac._item_date(item)) is not None]
    if not dated:
        return None
    latest = max(when for when, _ in dated)
    return _best_of([item for when, item in dated if when == latest], bbox)


def _read_rgb(item: Any, aoi_bounds: tuple[float, float, float, float]):
    """
    Read B04, B03 and B02 of one scene for the box, as DN. The window is snapped to the 10 m grid.
    Returns ``(arrays by colour, transform, crs)``; raises ValueError when the box misses the scene.
    """
    with ThreadPoolExecutor(max_workers=len(RGB_BANDS)) as pool:
        futures = {
            colour: pool.submit(stac._read_band_clipped, item.assets[band].href, aoi_bounds)
            for colour, band in RGB_BANDS.items()
        }
        results = {colour: future.result() for colour, future in futures.items()}
    arrays = {colour: result[0] for colour, result in results.items()}
    _, transform, crs = results["red"]
    shapes = {array.shape for array in arrays.values()}
    if len(shapes) != 1 or arrays["red"].size == 0:
        raise ValueError("the farm is outside the scene or the colour bands differ in size")
    return arrays, transform, crs


def _fetch_rgb_layers_sync(
    *, grid_geo_df: gpd.GeoDataFrame, optical_date: date | None, margin_m: int, today: date | None = None
) -> list[ImageLayer]:
    bbox = stac._grid_bbox(grid_geo_df)
    item = find_scene(bbox, optical_date, today)
    if item is None:
        logger.info("layers_no_scene", extra={"optical_date": str(optical_date)})
        return []
    scene_date = stac._item_date(item)

    dn, transform, crs = _read_rgb(item, _margin_bounds(bbox, margin_m))
    offset = _dn_offset(item)
    red, green, blue = ((dn[colour] + offset) / 10000.0 for colour in RGB_BANDS)
    # Pixels outside the scene's data (DN 0 in every band) are left transparent, not painted black.
    nodata = (dn["red"] == 0) & (dn["green"] == 0) & (dn["blue"] == 0)

    settings = get_settings()
    pictures = {
        "rgb": true_colour(red, green, blue),
        "rgb_enhanced": enhanced_true_colour(
            red, green, blue,
            low_percentile=settings.etci_low_percentile,
            high_percentile=settings.etci_high_percentile,
            valid=~nodata,
        ),
    }
    descriptions = {
        "rgb": (
            f"Satellite photo of the farm and about {margin_m} m around it from {scene_date}, in natural "
            "colours; clouds are not removed."
        ),
        "rgb_enhanced": (
            f"The same {scene_date} photo with the contrast of each colour stretched, so differences on "
            "the land stand out (colours differ from the plain photo)."
        ),
    }
    bounds = window_bounds_4326(transform, red.shape, crs)
    scale = picture_scale(red.shape[1])
    layers = []
    for layer_id, picture in pictures.items():
        if nodata.any():
            picture = np.dstack([picture, np.where(nodata, 0, 255).astype(np.uint8)])
        png, width, height = rgb_to_png_base64(picture, scale=scale)
        layers.append(
            ImageLayer(
                id=layer_id,
                date=scene_date,
                bounds=bounds,
                width=width,
                height=height,
                png_base64=png,
                description=descriptions[layer_id],
            )
        )
    logger.info(
        "layers_rgb_built",
        extra={"scene_id": getattr(item, "id", None), "date": str(scene_date), "pixels": list(red.shape), "scale": scale},
    )
    return layers


async def fetch_rgb_layers(
    *, grid_geo_df: gpd.GeoDataFrame, optical_date: date | None, margin_m: int | None = None
) -> list[ImageLayer]:
    """
    The plain and the enhanced true-colour picture of the farm plus a margin (ids "rgb" and
    "rgb_enhanced"), from the Sentinel-2 L2A pass of ``optical_date`` on Planetary Computer. With no
    date, or no scene that day, the most recent scene of the last 30 days is used; with none, [].

    * rgb: fixed stretch (reflectance 0..0.25 to 0..255, gamma 0.8), the same for every field and date.
    * rgb_enhanced (ETCI): each colour stretched between the picture's own low and high percentiles
      (settings.etci_low_percentile / etci_high_percentile, default 2 and 98), then gamma 0.9.
    Clouds are not masked: the farmer should see them. Soft: any data problem is logged and gives [].
    """
    margin = get_settings().layer_margin_m if margin_m is None else margin_m
    try:
        return await asyncio.to_thread(
            _fetch_rgb_layers_sync, grid_geo_df=grid_geo_df, optical_date=optical_date, margin_m=margin
        )
    except Exception as exc:  # noqa: BLE001 - a picture is optional, the analysis is not
        logger.warning("layers_rgb_unavailable", extra={"error": str(exc), "type": type(exc).__name__})
        return []
