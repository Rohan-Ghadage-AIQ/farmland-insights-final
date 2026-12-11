"""
NDVI history of a field and the NDVI anomaly built from it.

How the anomaly works: the field's median NDVI on every clear Sentinel-2 pass is stored once in a
database (``field_ndvi_history``). For a report date, the values of the same dates (+-15 days) in
earlier years give the field's usual NDVI and its spread across years; the anomaly is today's cell NDVI
minus that usual value, and the z-score divides it by the spread.

Reading a few years of scenes takes minutes, far too long for a request. So the history is built in the
background by ``app/worker.py`` (``build_history`` below) and the request path (``get_anomaly``) only
reads the database. Everything here is soft-fail: no database, no history or a failed read gives an
explanatory ``HistoryInfo`` and no numbers, never an exception to the caller.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import statistics
import time
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any

import geopandas as gpd
import numpy as np
import shapely
from shapely.geometry import mapping, shape
from shapely.geometry.base import BaseGeometry
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.models import FieldHistoryJob, FieldNdviHistory, utcnow
from app.db.session import session_scope
from app.exceptions import DomainError
from app.logging import get_logger
from app.models.history import HistoryBuildResponse
from app.models.responses import HistoryInfo
from app.services import stac_service

logger = get_logger(__name__)

# --- Pixel rules (same as the accuracy notebook) ------------------------------------------------------------
SCL_MASKED_CLASSES = (0, 1, 3, 8, 9, 10, 11)  # no data, saturated, shadow, cloud x2, cirrus, snow
CLEAN_SHARE_MIN = 0.75  # a pixel is "clean" when at least 75% of its area is inside the field
MAX_HIDDEN_SHARE = 0.25  # skip a pass when more of the field than this is hidden
READ_MARGIN_M = 20.0  # metres read around the field so edge pixels are complete
SCENE_WORKERS = 3
MIN_SD = 0.02  # floor of the spread across years, so one calm year set cannot make every z huge

# --- When an explicit build request is worth queueing -------------------------------------------------------
STALE_AFTER_DAYS = 30  # the newest stored pass is older than this
DEPTH_SLACK_DAYS = 90  # the oldest stored pass may start this much later than the wanted history
RECENT_JOB_DAYS = 7  # a build that finished this recently is not repeated on request
STUCK_JOB_HOURS = 6  # a "building" job not touched for this long belonged to a crashed worker
TOP_UP_AFTER_DAYS = 1  # the worker looks for new passes when the newest stored one is older than this

ASSUMPTION = "Assumes the same crop was grown in earlier years."
NO_DATABASE_REASON = "No history database is configured (set DATABASE_URI)."


# ===============================================================================================================
# Field identity
# ===============================================================================================================


def field_geometry(farm_geo_df: gpd.GeoDataFrame) -> BaseGeometry:
    """The field outline (WGS84): the union of every feature or grid cell."""
    return farm_geo_df.to_crs(epsg=4326).geometry.union_all()


def canonical_geometry(geometry: BaseGeometry) -> BaseGeometry:
    """
    The geometry in one canonical form: grid cells unioned back together carry extra collinear points
    and float noise, so points within 0.1 m of a straight edge are dropped, coordinates are snapped to
    6 decimals and rings are put in a fixed start and direction.
    """
    simplified = shapely.simplify(geometry, 1e-6)
    return shapely.normalize(shapely.set_precision(simplified, 1e-6))


def field_key_for(farm_geo_df: gpd.GeoDataFrame) -> str:
    """Stable id (16 hex characters) of the field: the same outline gives the same key whatever the cell size."""
    wkt = shapely.to_wkt(canonical_geometry(field_geometry(farm_geo_df)), rounding_precision=6, trim=False)
    return hashlib.sha256(wkt.encode("utf-8")).hexdigest()[:16]


# ===============================================================================================================
# Database helpers
# ===============================================================================================================


def database_uri() -> str | None:
    return get_settings().database_uri or None


def _same_day_in_year(day: date, year: int) -> date:
    try:
        return day.replace(year=year)
    except ValueError:  # 29 February in a common year
        return day.replace(year=year, day=28)


def _active_job(session: Session, field_key: str) -> FieldHistoryJob | None:
    return session.scalars(
        select(FieldHistoryJob)
        .where(FieldHistoryJob.field_key == field_key, FieldHistoryJob.status.in_(("queued", "building")))
        .order_by(FieldHistoryJob.id.desc())
    ).first()


def _stored_dates(session: Session, field_key: str) -> set[date]:
    return set(session.scalars(select(FieldNdviHistory.obs_date).where(FieldNdviHistory.field_key == field_key)))


# ===============================================================================================================
# Anomaly: reading the database only
# ===============================================================================================================


@dataclass(frozen=True)
class Baseline:
    """The field's usual NDVI for a date, from earlier years."""

    mean: float
    sd: float
    years_used: int
    observations: int


@dataclass(frozen=True)
class AnomalyResult:
    metrics_by_grid_id: dict[int, dict[str, float]]
    info: HistoryInfo


def _yearly_values(
    session: Session, field_key: str, on_date: date, years_back: int, window_days: int, min_obs: int
) -> tuple[dict[int, list[float]], list[int]]:
    """
    The stored NDVI medians within +-window_days of the date, in each of the previous years.

    Returns the values of every year that has at least ``min_obs`` of them, and the years left out for
    having fewer (but at least one).
    """
    kept: dict[int, list[float]] = {}
    left_out: list[int] = []
    for back in range(1, years_back + 1):
        centre = _same_day_in_year(on_date, on_date.year - back)
        rows = session.scalars(
            select(FieldNdviHistory.ndvi_median).where(
                FieldNdviHistory.field_key == field_key,
                FieldNdviHistory.obs_date >= centre - timedelta(days=window_days),
                FieldNdviHistory.obs_date <= centre + timedelta(days=window_days),
            )
        ).all()
        if len(rows) >= min_obs:
            kept[centre.year] = [float(value) for value in rows]
        elif rows:
            left_out.append(centre.year)
    return kept, left_out


def baseline_from_years(values_by_year: Mapping[int, list[float]]) -> Baseline | None:
    """Mean of the per-year medians and their sample spread (floored); None without any year."""
    if not values_by_year:
        return None
    per_year = [float(statistics.median(values)) for values in values_by_year.values()]
    spread = statistics.stdev(per_year) if len(per_year) > 1 else 0.0
    return Baseline(
        mean=sum(per_year) / len(per_year),
        sd=max(spread, MIN_SD),
        years_used=len(per_year),
        observations=sum(len(values) for values in values_by_year.values()),
    )


def _history_state(
    uri: str, field_key: str, on_date: date
) -> tuple[HistoryInfo, Baseline | None]:
    """The history info for the field on a date, and the baseline when there is enough history for one."""
    settings = get_settings()
    info = HistoryInfo(field_key=field_key, window_days=settings.history_window_days)
    try:
        with session_scope(uri) as session:
            active = _active_job(session, field_key)
            stored = session.scalar(
                select(func.count()).select_from(FieldNdviHistory).where(FieldNdviHistory.field_key == field_key)
            ) or 0
            kept, left_out = _yearly_values(
                session,
                field_key,
                on_date,
                settings.history_years,
                settings.history_window_days,
                settings.history_min_obs_per_window,
            )
    except SQLAlchemyError as exc:
        logger.warning("history_database_failed", extra={"field_key": field_key, "error": str(exc)})
        return info.model_copy(update={"status": "unavailable", "reasons": ["The history database is not reachable."]}), None

    baseline = baseline_from_years(kept)
    enough = baseline is not None and baseline.years_used >= settings.history_min_years

    if baseline is not None:
        info = info.model_copy(
            update={"years_used": baseline.years_used, "observations": baseline.observations}
        )
    if enough:
        return (
            info.model_copy(
                update={
                    "status": "ready",
                    "baseline_ndvi": round(baseline.mean, 4),
                    "baseline_sd": round(baseline.sd, 4),
                    "assumption": ASSUMPTION,
                }
            ),
            baseline,
        )

    reasons: list[str] = []
    if active is not None:
        status = "building"
        reasons.append("The field's NDVI history is being built; the anomaly will appear when it is ready.")
    elif stored == 0:
        status = "not_started"
        reasons.append("No NDVI history has been built for this field yet.")
    else:
        status = "ready"
    if stored:
        years = baseline.years_used if baseline is not None else 0
        reasons.append(f"only {years} year{'s' if years != 1 else ''} of history")
        if left_out:
            reasons.append(
                f"years with fewer than {settings.history_min_obs_per_window} clear passes near this date "
                f"were left out: {', '.join(str(year) for year in sorted(left_out))}"
            )
    return info.model_copy(update={"status": status, "reasons": reasons, "assumption": ASSUMPTION if stored else None}), None


def _anomaly_sync(
    uri: str, field_key: str, ndvi_by_grid: Mapping[int, float], on_date: date
) -> AnomalyResult:
    info, baseline = _history_state(uri, field_key, on_date)
    metrics: dict[int, dict[str, float]] = {}
    if baseline is not None:
        for grid_id, ndvi in ndvi_by_grid.items():
            if ndvi is None or not math.isfinite(ndvi):
                continue
            difference = float(ndvi) - baseline.mean
            metrics[int(grid_id)] = {
                "ndvi_anomaly": round(difference, 4),
                "ndvi_anomaly_z": round(difference / baseline.sd, 4),
            }
    return AnomalyResult(metrics_by_grid_id=metrics, info=info)


async def get_anomaly(
    *, grid_geo_df: gpd.GeoDataFrame, ndvi_by_grid: Mapping[int, float], optical_date: date | None
) -> AnomalyResult:
    """
    Per-cell NDVI anomaly against the field's own history for the pass date. Reads the database only.

    With no database, no history or too few years there are no metrics, only an explanation in ``info``.
    """
    uri = database_uri()
    if uri is None:
        return AnomalyResult({}, HistoryInfo(status="unavailable", reasons=[NO_DATABASE_REASON]))
    field_key = field_key_for(grid_geo_df)
    on_date = optical_date or date.today()
    return await asyncio.to_thread(_anomaly_sync, uri, field_key, dict(ndvi_by_grid), on_date)


async def get_history_info(farm_geo_df: gpd.GeoDataFrame, on_date: date | None = None) -> HistoryInfo:
    """The state of the field's history (the status endpoint); the baseline is for ``on_date`` (today)."""
    uri = database_uri()
    if uri is None:
        return HistoryInfo(status="unavailable", reasons=[NO_DATABASE_REASON])
    field_key = field_key_for(farm_geo_df)
    info, _ = await asyncio.to_thread(_history_state, uri, field_key, on_date or date.today())
    return info


# ===============================================================================================================
# Queueing builds (API side) and the job table (worker side)
# ===============================================================================================================


def _queue_build_sync(uri: str, field_key: str, geometry: BaseGeometry, years: int) -> HistoryBuildResponse:
    today = date.today()
    now = datetime.now(timezone.utc)
    try:
        with session_scope(uri) as session:
            active = _active_job(session, field_key)
            if active is not None:
                return HistoryBuildResponse(
                    field_key=field_key,
                    status="building" if active.status == "building" else "queued",
                    message="A build for this field is already " + ("running." if active.status == "building" else "queued."),
                )

            first, last, count = session.execute(
                select(func.min(FieldNdviHistory.obs_date), func.max(FieldNdviHistory.obs_date), func.count())
                .where(FieldNdviHistory.field_key == field_key)
            ).one()
            last_done = session.scalars(
                select(FieldHistoryJob)
                .where(FieldHistoryJob.field_key == field_key, FieldHistoryJob.status == "done")
                .order_by(FieldHistoryJob.id.desc())
            ).first()
            built_recently = last_done is not None and _aware(last_done.updated_at) > now - timedelta(days=RECENT_JOB_DAYS)
            deep_enough = first is not None and first <= today - timedelta(days=years * 365 - DEPTH_SLACK_DAYS)
            fresh = last is not None and last >= today - timedelta(days=STALE_AFTER_DAYS)
            if count and ((deep_enough and fresh) or built_recently):
                return HistoryBuildResponse(
                    field_key=field_key,
                    status="ready",
                    message=f"History is available: {count} passes from {first} to {last}.",
                )

            session.add(
                FieldHistoryJob(
                    field_key=field_key,
                    geometry_geojson=json.dumps(mapping(geometry)),
                    years=years,
                    status="queued",
                    message="",
                )
            )
        return HistoryBuildResponse(
            field_key=field_key, status="queued", message=f"Queued: the worker will read {years} years of passes."
        )
    except SQLAlchemyError as exc:
        logger.warning("history_queue_failed", extra={"field_key": field_key, "error": str(exc)})
        raise DomainError("The history database is not reachable.", details={"field_key": field_key}) from exc


def _aware(moment: datetime) -> datetime:
    """SQLite hands datetimes back without a time zone; they were stored as UTC."""
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


async def queue_build(farm_geo_df: gpd.GeoDataFrame, years: int | None = None) -> HistoryBuildResponse:
    """Queue a build job unless one is already queued/running or the history is already there and current."""
    uri = database_uri()
    if uri is None:
        raise DomainError(NO_DATABASE_REASON)
    wanted = years or get_settings().history_years
    return await asyncio.to_thread(
        _queue_build_sync, uri, field_key_for(farm_geo_df), field_geometry(farm_geo_df), wanted
    )


@dataclass(frozen=True)
class JobTicket:
    id: int
    field_key: str
    geometry: BaseGeometry
    years: int


def requeue_stuck_jobs(uri: str) -> int:
    """Jobs left in "building" by a worker that died go back to the queue. Returns how many."""
    limit = utcnow() - timedelta(hours=STUCK_JOB_HOURS)
    with session_scope(uri) as session:
        stuck = session.scalars(
            select(FieldHistoryJob.id).where(FieldHistoryJob.status == "building", FieldHistoryJob.updated_at < limit)
        ).all()
        for job_id in stuck:
            session.execute(
                update(FieldHistoryJob)
                .where(FieldHistoryJob.id == job_id)
                .values(status="queued", message="Re-queued: the worker stopped while building.")
            )
    return len(stuck)


def claim_next_job(uri: str) -> JobTicket | None:
    """Take the oldest queued job and mark it "building" (the update only wins once, so workers never share a job)."""
    while True:
        with session_scope(uri) as session:
            job = session.scalars(
                select(FieldHistoryJob).where(FieldHistoryJob.status == "queued").order_by(FieldHistoryJob.id)
            ).first()
            if job is None:
                return None
            claimed = session.execute(
                update(FieldHistoryJob)
                .where(FieldHistoryJob.id == job.id, FieldHistoryJob.status == "queued")
                .values(status="building", message="")
            )
            if claimed.rowcount == 1:
                return JobTicket(job.id, job.field_key, shape(json.loads(job.geometry_geojson)), job.years)


def finish_job(uri: str, job_id: int, status: str, message: str = "") -> None:
    with session_scope(uri) as session:
        session.execute(
            update(FieldHistoryJob).where(FieldHistoryJob.id == job_id).values(status=status, message=message[:2000])
        )


@dataclass(frozen=True)
class TopUpTarget:
    field_key: str
    geometry: BaseGeometry
    years: int
    last_date: date


def fields_to_top_up(uri: str, today: date | None = None) -> list[TopUpTarget]:
    """Known fields (a finished build job with stored passes) whose newest pass is old enough that newer ones may exist."""
    today = today or date.today()
    targets: list[TopUpTarget] = []
    with session_scope(uri) as session:
        latest = (
            select(func.max(FieldHistoryJob.id))
            .where(FieldHistoryJob.status == "done")
            .group_by(FieldHistoryJob.field_key)
        )
        for job in session.scalars(select(FieldHistoryJob).where(FieldHistoryJob.id.in_(latest))):
            last = session.scalar(
                select(func.max(FieldNdviHistory.obs_date)).where(FieldNdviHistory.field_key == job.field_key)
            )
            if last is None or last >= today - timedelta(days=TOP_UP_AFTER_DAYS):
                continue  # nothing stored (no clear scene yet), or already current
            targets.append(TopUpTarget(job.field_key, shape(json.loads(job.geometry_geojson)), job.years, last))
    return targets


# ===============================================================================================================
# Building the history (worker side)
# ===============================================================================================================


@dataclass
class BuildSummary:
    scenes_found: int = 0
    already_stored: int = 0
    stored: int = 0
    skipped: int = 0
    failed: int = 0
    seconds: float = 0.0
    skip_reasons: dict[str, int] = field(default_factory=dict)


@dataclass(frozen=True)
class SceneRead:
    """The raw 10 m windows of one scene, all on the same grid."""

    red: np.ndarray  # digital numbers (B04)
    nir: np.ndarray  # digital numbers (B08)
    scl: np.ndarray
    aot: np.ndarray | None  # digital numbers (0.001 per unit); None when it could not be read
    crs: Any
    transform: Any  # affine of the window's top-left pixel


@dataclass(frozen=True)
class PassStats:
    ndvi_median: float
    ndvi_p10: float
    ndvi_p90: float
    clean_pixels: int  # 0 = share-weighted fallback
    hidden_share: float
    aot: float | None


def dn_offset_for_baseline(baseline: Any) -> float:
    """Processing baseline 04.00 and later store reflectance x 10 000 + 1000, so 1000 is taken off."""
    try:
        return -1000.0 if float(str(baseline)) >= 4.0 else 0.0
    except ValueError:
        return 0.0


def pixel_shares(geom_utm: BaseGeometry, transform: Any, shape_hw: tuple[int, int]) -> np.ndarray:
    """Exact share (0-1) of every pixel of a north-up window that lies inside the geometry."""
    height, width = shape_hw
    res_x, res_y = transform.a, -transform.e
    xs = transform.c + np.arange(width) * res_x
    ys = transform.f - (np.arange(height) + 1) * res_y
    grid_x, grid_y = np.meshgrid(xs, ys)
    boxes = shapely.box(grid_x, grid_y, grid_x + res_x, grid_y + res_y)
    return shapely.area(shapely.intersection(boxes, geom_utm)) / (res_x * res_y)


def _weighted_quantiles(values: np.ndarray, weights: np.ndarray, quantiles: list[float]) -> list[float]:
    order = np.argsort(values)
    v, w = values[order], weights[order]
    cumulative = (np.cumsum(w) - 0.5 * w) / np.sum(w)
    return [float(np.interp(q, cumulative, v)) for q in quantiles]


def pass_statistics(
    red_dn: np.ndarray,
    nir_dn: np.ndarray,
    scl: np.ndarray,
    shares: np.ndarray,
    offset: float,
    aot_dn: np.ndarray | None = None,
) -> tuple[PassStats | None, str]:
    """
    The field's NDVI numbers for one pass, or (None, reason) when the pass cannot be used.

    Pixels with no data, a masked scene class or no valid NDVI are "hidden". The pass is skipped when
    more than ``MAX_HIDDEN_SHARE`` of the field's area is hidden. The statistics use the clean pixels
    (at least 75% inside the field); when there are none, every touching pixel is used, weighted by its
    share, and ``clean_pixels`` is stored as 0 so that the value can be recognised as lower quality.
    """
    inside = shares > 1e-4  # ignore float slivers where the outline only grazes a pixel
    total = float(shares[inside].sum())
    if total <= 0:
        return None, "the field is outside the window"

    red = (red_dn.astype(np.float64) + offset) / 10000.0
    nir = (nir_dn.astype(np.float64) + offset) / 10000.0
    denominator = nir + red
    with np.errstate(divide="ignore", invalid="ignore"):
        ndvi = np.where(denominator > 0, (nir - red) / denominator, np.nan)

    removed = np.isin(scl, SCL_MASKED_CLASSES) | (red_dn == 0) | (nir_dn == 0) | ~np.isfinite(ndvi)
    hidden = float(shares[inside & removed].sum()) / total
    if hidden > MAX_HIDDEN_SHARE:
        return None, f"{hidden:.0%} of the field is hidden"

    valid = inside & ~removed
    clean = valid & (shares >= CLEAN_SHARE_MIN)
    if clean.any():
        p10, median, p90 = np.percentile(ndvi[clean], [10, 50, 90]).tolist()
        clean_pixels = int(clean.sum())
    elif valid.any():
        p10, median, p90 = _weighted_quantiles(ndvi[valid], shares[valid], [0.1, 0.5, 0.9])
        clean_pixels = 0
    else:
        return None, "no valid pixel"

    aot = None
    if aot_dn is not None:
        usable = valid & (aot_dn > 0)
        if usable.any():
            aot = round(float(aot_dn[usable].mean()) / 1000.0, 4)

    return (
        PassStats(
            ndvi_median=round(float(median), 4),
            ndvi_p10=round(float(p10), 4),
            ndvi_p90=round(float(p90), 4),
            clean_pixels=clean_pixels,
            hidden_share=round(hidden, 4),
            aot=aot,
        ),
        "",
    )


def _read_scene(item: Any, geom_4326: BaseGeometry, margin_m: float = READ_MARGIN_M) -> SceneRead | None:
    """
    Read B04, B08, SCL and AOT of one scene on one 10 m window around the field (plus a margin).

    The window is snapped to even 10 m pixels so the 20 m SCL grid lines up exactly, and the 20 m SCL
    is read with nearest neighbour (class codes are never blended). None when the field misses the scene.
    """
    rasterio = stac_service._lazy_import_rasterio()
    from rasterio.windows import Window, from_bounds, transform as window_transform  # type: ignore[import-untyped]
    from rasterio.enums import Resampling  # type: ignore[import-untyped]

    assets = item.assets
    with rasterio.Env(**stac_service._GDAL_OPTIONS), rasterio.open(assets["B04"].href) as src:
        geom = gpd.GeoSeries([geom_4326], crs=4326).to_crs(src.crs).iloc[0]
        minx, miny, maxx, maxy = geom.bounds
        res = src.transform.a
        col0 = math.floor((minx - margin_m - src.transform.c) / res)
        col1 = math.ceil((maxx + margin_m - src.transform.c) / res)
        row0 = math.floor((src.transform.f - (maxy + margin_m)) / res)
        row1 = math.ceil((src.transform.f - (miny - margin_m)) / res)
        col0, row0 = max(0, col0 - col0 % 2), max(0, row0 - row0 % 2)
        col1, row1 = min(src.width, col1 + col1 % 2), min(src.height, row1 + row1 % 2)
        if col1 - col0 < 1 or row1 - row0 < 1:
            return None
        window = Window(col0, row0, col1 - col0, row1 - row0)
        transform = window_transform(window, src.transform)
        red = src.read(1, window=window)
        crs = src.crs
    shape_hw = red.shape
    bounds = (
        transform.c,
        transform.f - shape_hw[0] * res,
        transform.c + shape_hw[1] * res,
        transform.f,
    )

    def on_grid(name: str) -> np.ndarray:
        with rasterio.Env(**stac_service._GDAL_OPTIONS), rasterio.open(assets[name].href) as src:
            win = from_bounds(*bounds, transform=src.transform)
            return src.read(1, window=win, out_shape=shape_hw, resampling=Resampling.nearest)

    with ThreadPoolExecutor(max_workers=3) as pool:
        nir_f, scl_f = pool.submit(on_grid, "B08"), pool.submit(on_grid, "SCL")
        aot_f = pool.submit(on_grid, "AOT") if "AOT" in assets else None
        nir, scl = nir_f.result(), scl_f.result()
        try:
            aot = aot_f.result() if aot_f is not None else None
        except Exception as exc:  # noqa: BLE001 - haze is optional
            logger.info("history_aot_unavailable", extra={"scene_id": getattr(item, "id", None), "error": str(exc)})
            aot = None
    return SceneRead(red=red, nir=nir, scl=scl, aot=aot, crs=crs, transform=transform)


def _search_scenes(geometry: BaseGeometry, start: date, end: date) -> list[Any]:
    bbox = list(geometry.bounds)
    last_error: Exception | None = None
    for _ in range(2):  # one retry: the catalogue sometimes drops a connection
        try:
            return stac_service._stac_search(stac_service.SENTINEL2_COLLECTION, bbox, start, end, max_items=5000)
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            time.sleep(1.0)
    assert last_error is not None
    raise last_error


def _one_scene_per_day(items: list[Any]) -> list[tuple[date, Any]]:
    """The scene with the lowest scene cloud cover on each day, oldest first."""
    best: dict[date, Any] = {}
    for item in items:
        when = stac_service._item_date(item)
        if when is None:
            continue
        current = best.get(when)
        if current is None or stac_service._cloud_cover(item) < stac_service._cloud_cover(current):
            best[when] = item
    return sorted(best.items(), key=lambda pair: pair[0])


def _process_scene(
    item: Any, geom_4326: BaseGeometry, geom_cache: dict[Any, BaseGeometry], share_cache: dict[Any, np.ndarray]
) -> tuple[PassStats | None, str]:
    read = _read_scene(item, geom_4326)
    if read is None:
        return None, "the field is outside the scene"
    key = (str(read.crs), tuple(read.transform)[:6], read.red.shape)
    shares = share_cache.get(key)
    if shares is None:
        geom_utm = geom_cache.get(str(read.crs))
        if geom_utm is None:
            geom_utm = gpd.GeoSeries([geom_4326], crs=4326).to_crs(read.crs).iloc[0]
            geom_cache[str(read.crs)] = geom_utm
        shares = pixel_shares(geom_utm, read.transform, read.red.shape)
        share_cache[key] = shares
    offset = dn_offset_for_baseline(item.properties.get("s2:processing_baseline", "0"))
    return pass_statistics(read.red, read.nir, read.scl, shares, offset, read.aot)


def build_history(
    field_key: str, geometry: BaseGeometry, years: int, *, since: date | None = None
) -> BuildSummary:
    """
    Read the field's Sentinel-2 passes of the last ``years`` years and store its NDVI for each clear one.

    Synchronous (the worker calls it). One scene per day (the lower scene cloud), dates already stored
    are skipped so a re-run only does what is missing, and a scene that fails to read is logged and
    skipped. ``since`` starts the search at that date (the worker's top-up uses the day after the last
    stored pass). Returns counts; raises DomainError without a database and the catalogue's own error
    when the search fails.
    """
    uri = database_uri()
    if uri is None:
        raise DomainError(NO_DATABASE_REASON)
    started = time.perf_counter()
    summary = BuildSummary()
    today = date.today()
    # The oldest year's comparison window reaches back past the exact N-year mark, so read that much more.
    start = since or (today - timedelta(days=int(years * 365.25) + get_settings().history_window_days))
    if start > today:
        return summary

    items = _search_scenes(geometry, start, today)
    daily = _one_scene_per_day(items)
    summary.scenes_found = len(daily)
    with session_scope(uri) as session:
        stored = _stored_dates(session, field_key)
    todo = [(day, item) for day, item in daily if day not in stored]
    summary.already_stored = len(daily) - len(todo)
    logger.info(
        "history_build_started",
        extra={"field_key": field_key, "scenes": len(daily), "to_read": len(todo), "since": start.isoformat()},
    )

    geom_cache: dict[Any, BaseGeometry] = {}
    share_cache: dict[Any, np.ndarray] = {}
    with ThreadPoolExecutor(max_workers=SCENE_WORKERS) as pool:
        futures = {pool.submit(_process_scene, item, geometry, geom_cache, share_cache): (day, item) for day, item in todo}
        for done, future in enumerate(as_completed(futures), start=1):
            day, item = futures[future]
            try:
                stats, reason = future.result()
            except Exception as exc:  # noqa: BLE001 - one scene must not sink the rest
                summary.failed += 1
                logger.warning(
                    "history_scene_failed", extra={"field_key": field_key, "scene_id": item.id, "error": str(exc)}
                )
                continue
            if stats is None:
                summary.skipped += 1
                summary.skip_reasons[reason] = summary.skip_reasons.get(reason, 0) + 1
            elif _store_observation(uri, field_key, day, item, stats):
                summary.stored += 1
            if done % 25 == 0:
                logger.info("history_build_progress", extra={"field_key": field_key, "done": done, "of": len(todo)})
    summary.seconds = round(time.perf_counter() - started, 1)
    logger.info("history_build_finished", extra={"field_key": field_key, **summary.__dict__})
    return summary


def _store_observation(uri: str, field_key: str, day: date, item: Any, stats: PassStats) -> bool:
    row = FieldNdviHistory(
        field_key=field_key,
        obs_date=day,
        scene_id=str(item.id)[:128],
        ndvi_median=stats.ndvi_median,
        ndvi_p10=stats.ndvi_p10,
        ndvi_p90=stats.ndvi_p90,
        clean_pixels=stats.clean_pixels,
        hidden_share=stats.hidden_share,
        aot=stats.aot,
        processing_baseline=str(item.properties.get("s2:processing_baseline", ""))[:16] or None,
    )
    try:
        with session_scope(uri) as session:
            session.add(row)
    except IntegrityError:  # another worker stored the same day first
        return False
    return True
