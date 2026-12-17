"""
Radar soil moisture (RSM) from Sentinel-1 RTC on Planetary Computer.

RSM is a 0 to 1 scale: how wet the top soil is compared with the field's own driest (0) and wettest (1)
radar reading over the reference period. It is relative to the field, not a percentage.

How it is built (plan section 5.1):

1. Pick the Sentinel-1 pass (the one on ``radar_date``, else the latest on or before ``end_date``) and
   keep only passes of the same relative orbit: other tracks see the field at another incidence angle,
   which shifts the backscatter and would blur the dry/wet range.
2. Read the VV band of every pass of that orbit over the reference months, windowed to the farm, on the
   scene's own 10 m grid.
3. Per grid cell and pass: average the LINEAR power over the cell's clean pixels, then convert to dB
   (speckle is about 1.7 dB per pixel, so single pixels are too noisy; averaging in dB would also be
   biased). A pixel is clean when at least 75% of it lies inside the cell; a cell without a clean pixel
   falls back to all touching pixels weighted by their area share.
4. Per cell take the 5th (dry) and 95th (wet) percentile of the dB series, and scale the target pass
   between them, clamped to 0..1. A cell whose spread is under ``rsm_min_spread_db`` is left out.

Everything is soft-fail: missing radar data gives an empty result with ``confidence="unavailable"`` and a
reason, never an exception.
"""

from __future__ import annotations

import asyncio
import calendar
import hashlib
import math
import threading
import time
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from app.config import get_settings
from app.logging import get_logger
from app.models.responses import RadarInfo
from app.services import stac_service as stac

logger = get_logger(__name__)

# A pixel is clean when at least this share of its area lies inside the cell (same rule as the optical code).
CLEAN_SHARE_MIN = 0.75
# Sentinel-1 RTC marks missing data with this value.
NODATA = -32768.0
# Fewer passes than this and the dry/wet range means nothing; the value is withheld.
MIN_REFERENCE_PASSES = 8
# Fewer passes than this and the range is thin; the value is kept but flagged low confidence.
LOW_CONFIDENCE_PASSES = 20
# A cell needs at least this many readable passes of its own to get a percentile range.
MIN_CELL_PASSES = MIN_REFERENCE_PASSES
# Each remote read is about 0.4 s of network wait, so many run side by side.
READ_WORKERS = 8
# How far back to look for the latest pass when no radar date is given (the repeat cycle is 6 to 12 days).
LATEST_PASS_LOOKBACK_DAYS = 30
# Window margin around the farm, in degrees (about 40 m), so edge pixels are not cut off.
AOI_MARGIN_DEG = 0.0004
P_DRY = 5
P_WET = 95


# ---------------------------------------------------------------------------
# Pure maths (unit-tested on synthetic arrays)
# ---------------------------------------------------------------------------

def power_to_db(power: np.ndarray | float) -> np.ndarray | float:
    """Linear power to decibels."""
    return 10.0 * np.log10(power)


def clean_vv(raw: np.ndarray) -> np.ndarray:
    """Raw VV array to float power with nodata (-32768) and non-positive values as NaN."""
    arr = raw.astype(np.float64, copy=True)
    arr[(arr == NODATA) | ~(arr > 0)] = np.nan
    return arr


def percentile_bounds(db_series: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Dry (5th) and wet (95th) percentile per cell of a (passes x cells) dB matrix, ignoring NaN.

    Also returns how many passes each cell had. Cells with too few passes get NaN bounds.
    """
    counts = np.sum(np.isfinite(db_series), axis=0)
    p_dry = np.full(db_series.shape[1], np.nan)
    p_wet = np.full(db_series.shape[1], np.nan)
    enough = counts >= MIN_CELL_PASSES
    if enough.any():
        sub = db_series[:, enough]
        p_dry[enough] = np.nanpercentile(sub, P_DRY, axis=0)
        p_wet[enough] = np.nanpercentile(sub, P_WET, axis=0)
    return p_dry, p_wet, counts


def scale_rsm(db_target: float, p_dry: float, p_wet: float, min_spread_db: float) -> float | None:
    """
    Scale a dB value between the cell's dry and wet percentile, clamped to 0..1.

    None when a value is missing or the wet-dry spread is below ``min_spread_db`` (a nearly flat
    signal has no usable wet/dry range, so the scale would only amplify noise).
    """
    if not (math.isfinite(db_target) and math.isfinite(p_dry) and math.isfinite(p_wet)):
        return None
    spread = p_wet - p_dry
    if spread < min_spread_db:
        return None
    return float(min(1.0, max(0.0, (db_target - p_dry) / spread)))


@dataclass(frozen=True)
class _Shares:
    """Which pixels touch which cells and how much of each pixel is inside (for one raster grid)."""

    cells: np.ndarray  # sorted unique grid ids
    cell_index: np.ndarray  # per entry: index into ``cells``
    pixel: np.ndarray  # per entry: flat pixel index
    weight: np.ndarray  # per entry: share of the pixel inside the cell, 0-1


def cell_power(vv: np.ndarray, shares: _Shares) -> tuple[dict[int, float], set[int]]:
    """
    Mean LINEAR power per cell for one pass, and the set of cells that used the fallback.

    ``vv`` is the cleaned power array (NaN for missing). The mean is over the cell's clean pixels (share
    >= 75% and a valid value). A cell with none uses all valid touching pixels weighted by area share.
    Cells without any valid pixel are absent from the result.
    """
    n = len(shares.cells)
    if n == 0:
        return {}, set()
    values = vv.reshape(-1)[shares.pixel]
    valid = np.isfinite(values)
    safe = np.where(valid, values, 0.0)
    clean = valid & (shares.weight >= CLEAN_SHARE_MIN)

    clean_n = np.bincount(shares.cell_index, weights=clean.astype(float), minlength=n)
    clean_sum = np.bincount(shares.cell_index, weights=np.where(clean, safe, 0.0), minlength=n)
    all_w = np.bincount(shares.cell_index, weights=np.where(valid, shares.weight, 0.0), minlength=n)
    all_sum = np.bincount(shares.cell_index, weights=np.where(valid, shares.weight * safe, 0.0), minlength=n)

    result: dict[int, float] = {}
    fallback: set[int] = set()
    for i, gid in enumerate(shares.cells.tolist()):
        if clean_n[i] > 0:
            result[gid] = float(clean_sum[i] / clean_n[i])
        elif all_w[i] > 0:
            result[gid] = float(all_sum[i] / all_w[i])
            fallback.add(gid)
    return result, fallback


def _months_before(day: date, months: int) -> date:
    """The same day-of-month ``months`` calendar months earlier (clamped to the month length)."""
    total = day.year * 12 + (day.month - 1) - months
    year, month0 = divmod(total, 12)
    return date(year, month0 + 1, min(day.day, calendar.monthrange(year, month0 + 1)[1]))


# ---------------------------------------------------------------------------
# Reference cache (in process)
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class _Reference:
    """Per-cell dry/wet bounds for one farm and orbit, with the window they were built over."""

    p_dry: dict[int, float]
    p_wet: dict[int, float]
    passes: int
    window_start: date
    window_end: date
    stored_at: float = field(default_factory=time.time)


_cache: dict[tuple[str, int], _Reference] = {}
_cache_lock = threading.Lock()


def clear_reference_cache() -> None:
    """Forget every cached reference (used by tests and by anything that must force a fresh read)."""
    with _cache_lock:
        _cache.clear()


def geometry_key(grid_4326: gpd.GeoDataFrame) -> str:
    """A stable hash of the grid (ids and coordinates rounded to about 0.1 m), the cache key of a farm."""
    parts = sorted(
        f"{int(row.grid_id)}:{shapely.to_wkt(row.geometry, rounding_precision=6)}"
        for row in grid_4326.itertuples(index=False)
    )
    return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()


def _cache_get(key: tuple[str, int], pass_date: date, now: float) -> _Reference | None:
    """A cached reference that has not expired and still covers the target pass."""
    cache_days = get_settings().rsm_cache_days
    ttl = cache_days * 86400
    with _cache_lock:
        ref = _cache.get(key)
        if ref is None:
            return None
        if now - ref.stored_at > ttl:
            del _cache[key]
            return None
    # A newer pass may reuse the scale for up to ``rsm_cache_days`` past the window end (the scale is then
    # at most about that stale); a pass before the window start is not covered by the reference.
    if pass_date < ref.window_start or pass_date > ref.window_end + timedelta(days=cache_days):
        return None
    return ref


def _cache_put(key: tuple[str, int], ref: _Reference) -> None:
    with _cache_lock:
        _cache[key] = ref


# ---------------------------------------------------------------------------
# Network helpers (thin wrappers so tests can replace them)
# ---------------------------------------------------------------------------

def _search_items(bbox: list[float], start: date, end: date) -> list[Any]:
    return stac._stac_search(stac.SENTINEL1_RTC_COLLECTION, bbox, start, end, max_items=1000)


def _read_vv(item: Any, aoi: tuple[float, float, float, float]):
    """Read the VV window of one scene: (array, transform, crs). Empty array when the AOI misses it."""
    assets = item.assets
    key = "vv" if "vv" in assets else "VV"
    if key not in assets:
        return np.array([], dtype=np.float32), None, None
    return stac._read_band_clipped(assets[key].href, aoi)


def _orbit_of(item: Any) -> int | None:
    value = item.properties.get("sat:relative_orbit")
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _find_target(bbox: list[float], radar_date: date | None, end_date: date) -> Any | None:
    """The pass to report: the one on ``radar_date``, else the latest on or before ``end_date``."""
    if radar_date is not None:
        items = _search_items(bbox, radar_date, radar_date)
        items = [i for i in items if stac._item_date(i) == radar_date]
    else:
        items = _search_items(bbox, end_date - timedelta(days=LATEST_PASS_LOOKBACK_DAYS), end_date)
        items = [i for i in items if (d := stac._item_date(i)) is not None and d <= end_date]
    items = [i for i in items if _orbit_of(i) is not None]
    if not items:
        return None
    return max(items, key=lambda i: (str(getattr(i, "datetime", "")), i.id))


def _reference_items(bbox: list[float], target: Any, months: int) -> list[Any]:
    """One item per date of the target's orbit over the reference months, up to the target pass."""
    pass_date = stac._item_date(target)
    orbit = _orbit_of(target)
    start = _months_before(pass_date, months)
    by_date: dict[date, Any] = {}
    for item in sorted(_search_items(bbox, start, pass_date), key=lambda i: i.id):
        when = stac._item_date(item)
        if when is None or _orbit_of(item) != orbit or not (start <= when <= pass_date):
            continue
        by_date.setdefault(when, item)
    by_date[pass_date] = target  # the target is part of the reference, whichever item was found first
    return [by_date[d] for d in sorted(by_date)]


# ---------------------------------------------------------------------------
# Reading scenes
# ---------------------------------------------------------------------------

class _SceneReader:
    """Reads passes and reduces them to per-cell dB, sharing the pixel-share maths between equal grids."""

    def __init__(self, grid_4326: gpd.GeoDataFrame, aoi: tuple[float, float, float, float]) -> None:
        self._grid = grid_4326
        self._aoi = aoi
        self._shares: dict[tuple, _Shares] = {}
        self._lock = threading.Lock()

    def _shares_for(self, transform: Any, crs: Any, shape: tuple[int, int]) -> _Shares:
        key = (tuple(transform)[:6], str(crs), shape)
        with self._lock:
            found = self._shares.get(key)
            if found is None:
                cell_of, pixel_of, weight_of = stac._pixel_cell_weights(self._grid, transform, crs, shape)
                cells, index = np.unique(cell_of, return_inverse=True)
                found = _Shares(cells=cells, cell_index=index, pixel=pixel_of, weight=weight_of)
                self._shares[key] = found
            return found

    def read(self, item: Any) -> tuple[dict[int, float], set[int]] | None:
        """Per-cell mean linear power of one pass and the fallback cells, or None when unreadable."""
        try:
            raw, transform, crs = _read_vv(item, self._aoi)
        except Exception as exc:  # one bad scene must not sink the reference
            logger.warning("rsm_scene_read_failed", extra={"item": getattr(item, "id", None), "error": str(exc)})
            return None
        if raw.size == 0:
            return None
        power, fallback = cell_power(clean_vv(raw), self._shares_for(transform, crs, raw.shape))
        return (power, fallback) if power else None


def _read_scenes(reader: _SceneReader, items: list[Any]) -> list[tuple[Any, dict[int, float], set[int]]]:
    """Read many passes in parallel; unreadable ones are dropped."""
    with ThreadPoolExecutor(max_workers=min(READ_WORKERS, max(1, len(items)))) as pool:
        results = list(pool.map(reader.read, items))
    return [(item, *res) for item, res in zip(items, results) if res is not None]


def _db_matrix(scenes: list[tuple[Any, dict[int, float], set[int]]], cells: list[int]) -> np.ndarray:
    """(passes x cells) matrix of dB values, NaN where a pass has no value for a cell."""
    matrix = np.full((len(scenes), len(cells)), np.nan)
    for row, (_, power, _) in enumerate(scenes):
        for col, gid in enumerate(cells):
            if gid in power:
                matrix[row, col] = float(power_to_db(power[gid]))
    return matrix


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class RadarSoilMoistureResult:
    metrics_by_grid_id: dict[int, dict[str, float]]
    info: RadarInfo


def _unavailable(reason: str, *, pass_date: date | None = None, orbit: int | None = None,
                 passes: int = 0) -> RadarSoilMoistureResult:
    logger.warning("rsm_unavailable", extra={"reason": reason})
    return RadarSoilMoistureResult(
        metrics_by_grid_id={},
        info=RadarInfo(
            date=pass_date,
            orbit=orbit,
            reference_passes=passes,
            reference_months=get_settings().rsm_reference_months,
            confidence="unavailable",
            reasons=[reason],
        ),
    )


def _mean_ndvi(ndvi_by_grid: Mapping[int, float] | None) -> float | None:
    values = [float(v) for v in (ndvi_by_grid or {}).values() if v is not None and math.isfinite(float(v))]
    return float(np.mean(values)) if values else None


def _compute_sync(
    grid_geo_df: gpd.GeoDataFrame,
    radar_date: date | None,
    end_date: date,
    ndvi_by_grid: Mapping[int, float] | None,
) -> RadarSoilMoistureResult:
    settings = get_settings()
    months = settings.rsm_reference_months
    grid_4326 = stac._grid_to_4326(grid_geo_df)
    grid_ids = sorted(int(g) for g in grid_4326["grid_id"])
    west, south, east, north = stac._grid_bbox(grid_geo_df)
    bbox = [west, south, east, north]
    aoi = (west - AOI_MARGIN_DEG, south - AOI_MARGIN_DEG, east + AOI_MARGIN_DEG, north + AOI_MARGIN_DEG)

    target = _find_target(bbox, radar_date, end_date)
    if target is None:
        when = radar_date.isoformat() if radar_date else f"on or before {end_date.isoformat()}"
        return _unavailable(f"No Sentinel-1 radar pass found for the field ({when}).")
    pass_date = stac._item_date(target)
    orbit = _orbit_of(target)
    logger.info("rsm_target_pass", extra={
        "date": pass_date.isoformat(), "orbit": orbit,
        "orbit_state": target.properties.get("sat:orbit_state"),
    })

    reader = _SceneReader(grid_4326, aoi)
    key = (geometry_key(grid_4326), orbit)
    reference = _cache_get(key, pass_date, time.time())
    if reference is not None:
        logger.info("rsm_reference_cache_hit", extra={"orbit": orbit, "passes": reference.passes})
        # Only the target pass is read; the dry/wet bounds come from the cache.
        read_target = reader.read(target)
        if read_target is None:
            return _unavailable("The radar pass could not be read.", pass_date=pass_date, orbit=orbit,
                                passes=reference.passes)
        target_power, target_fallback = read_target
    else:
        items = _reference_items(bbox, target, months)
        scenes = _read_scenes(reader, items)
        passes = len(scenes)
        target_row = next((s for s in scenes if s[0] is target), None)
        if target_row is None:
            return _unavailable("The radar pass could not be read.", pass_date=pass_date, orbit=orbit,
                                passes=passes)
        if passes < MIN_REFERENCE_PASSES:
            return _unavailable(
                f"Only {passes} radar passes of orbit {orbit} could be read; at least "
                f"{MIN_REFERENCE_PASSES} are needed for a dry/wet range.",
                pass_date=pass_date, orbit=orbit, passes=passes,
            )
        cells = sorted({gid for _, power, _ in scenes for gid in power})
        p_dry, p_wet, _ = percentile_bounds(_db_matrix(scenes, cells))
        reference = _Reference(
            p_dry={g: float(v) for g, v in zip(cells, p_dry)},
            p_wet={g: float(v) for g, v in zip(cells, p_wet)},
            passes=passes,
            window_start=_months_before(pass_date, months),
            window_end=pass_date,
        )
        _cache_put(key, reference)
        _, target_power, target_fallback = target_row

    metrics: dict[int, dict[str, float]] = {}
    for gid in grid_ids:
        power = target_power.get(gid)
        if power is None or gid not in reference.p_dry:
            continue
        value = scale_rsm(float(power_to_db(power)), reference.p_dry[gid], reference.p_wet[gid],
                          settings.rsm_min_spread_db)
        if value is not None:
            metrics[gid] = {"rsm": round(value, 4)}

    if not metrics:
        return _unavailable(
            f"The wet/dry range of the field is under {settings.rsm_min_spread_db:g} dB or the pass has "
            "no readable cells, so no soil moisture value is given.",
            pass_date=pass_date, orbit=orbit, passes=reference.passes,
        )

    reasons: list[str] = []
    ndvi = _mean_ndvi(ndvi_by_grid)
    if ndvi is not None and ndvi > settings.rsm_canopy_ndvi_limit:
        reasons.append(
            f"Dense crop canopy (NDVI {ndvi:.2f}, above {settings.rsm_canopy_ndvi_limit:g}) hides the soil signal."
        )
    if reference.passes < LOW_CONFIDENCE_PASSES:
        reasons.append(
            f"Only {reference.passes} radar passes in the reference (fewer than {LOW_CONFIDENCE_PASSES}), "
            "so the dry/wet scale is thin."
        )
    fell_back = sorted(g for g in target_fallback if g in metrics)
    if fell_back:
        reasons.append(
            f"{len(fell_back)} of {len(metrics)} cells have no clean radar pixel; all touching pixels were "
            "used, weighted by their share inside the cell."
        )
    return RadarSoilMoistureResult(
        metrics_by_grid_id=metrics,
        info=RadarInfo(
            date=pass_date,
            orbit=orbit,
            reference_passes=reference.passes,
            reference_months=months,
            confidence="low" if reasons else "normal",
            reasons=reasons,
        ),
    )


async def fetch_radar_soil_moisture(
    *,
    grid_geo_df: gpd.GeoDataFrame,
    radar_date: date | None,
    end_date: date,
    ndvi_by_grid: Mapping[int, float] | None = None,
) -> RadarSoilMoistureResult:
    """
    RSM per grid cell for the Sentinel-1 pass on ``radar_date`` (else the latest on or before ``end_date``).

    Never raises for data problems: any failure gives empty metrics and ``confidence="unavailable"``.
    """
    try:
        return await asyncio.to_thread(_compute_sync, grid_geo_df, radar_date, end_date, ndvi_by_grid)
    except Exception as exc:
        logger.warning("rsm_failed", extra={"error": str(exc), "error_type": type(exc).__name__}, exc_info=True)
        return _unavailable(f"Radar soil moisture could not be computed ({type(exc).__name__}).")
