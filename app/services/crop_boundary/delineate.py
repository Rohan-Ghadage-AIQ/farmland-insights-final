"""End-to-end AOI delineation: peak+dry window composites -> boundary
model -> combined probability -> watershed -> morphological cleaning
-> polygons (anchor-simplified).

Body moved verbatim from the former
``app/services/model_delineation.py:delineate_geojson_model`` (now
:func:`delineate_geojson`, with ``delineate_geojson_model`` kept as an
alias), adapted to call collaborators through their submodule
attributes (``imagery.download_rgb``, ``inference.boundary_probability``,
``polygonize.*``) so tests can patch
``crop_boundary.imagery.download_rgb`` /
``crop_boundary.inference.boundary_probability`` -- or inject
``download_fn`` / ``probability_fn`` directly. The injection seam is
per window: ``download_fn`` is called once per requested window with
that window's dates, and ``probability_fn`` once per downloaded
composite (peak first, then dry).

Input spec (found by experiment sweep -- do not change casually): the
model needs imagery at ~3 m pixels, not native 10 m. Delineation
therefore bilinearly upscales the 10 m download by x10/3 (10 m -> 3 m
grid) and watersheds on that upscaled grid. Pipeline: GEE median RGB
composites over two short windows -- the peak window (31-day median
ending 74 days before ``season_end``; for the default Rabi season
2026-01-15..2026-02-15, see :func:`_delineation_window`) and the dry
window (31-day median ending at ``season_end``,
``season_end``-30d..``season_end``; default season 2026-03-31..2026-04-30,
see :func:`_dry_window`) -> bilinear upscale x10/3 each -> boundary
probability per window (256 px tiles, 64 px overlap, averaged) ->
combined probability (``DELINEATION_COMBINE``) -> seeds are connected
components of ``prob < threshold`` eroded 1 px (mega-components split
at distance peaks) -> watershed on the combined map -> DelAnyFlow
morphological cleaning -> small regions absorbed into their
longest-border neighbour -> vectorize, clip to AOI (UTM), simplify
5 m, anchor-guided simplification (shared boundaries identical),
drop tiny fields -> back to EPSG:4326. Boundaries are the model's own
watershed regions as-is (``RECT_OUTPUT_MODE="none"`` default);
fitted-rectangle output remains available via ``rect_output``.

Window/combine sweep (offline, cached GEE RGB; do not re-tune casually)
------------------------------------------------------------------------
Protocol: recreated 53-farm Dhandhuka AOI (farms with centroid <=900 m
of (72.00469, 22.49336) in ``dhandhuka_farms.geojson``, union + 50 m
buffer + 30 m simplify; 179.4 ha). Peak composite 2026-01-15..2026-02-15
and dry composite 2026-03-31..2026-04-30 (the production windows for
the default season), each upscaled x10/3, boundary probabilities
computed once per window, then ``polygonize.polygons_from_boundary``
(production path, ``rect_output="none"``, anchor simplify on,
``min_area_ha=0.15``). Score per known farm: best IoU over predicted
polygons in UTM, predictions clipped to the AOI. Coverage = union of
clipped predictions / AOI area. Table: combine x threshold ->
median IoU / mean IoU / farms >=0.5 (of 53) / fields / coverage.

.. table::

   peak-only:      thr=0.25  0.498/0.550/26/116/0.994
                   thr=0.30  0.523/0.566/29/117/0.993
                   thr=0.35  0.569/0.570/30/126/0.993
                   thr=0.40  0.577/0.563/31/118/0.994
   dry-only:       thr=0.25  0.523/0.548/32/132/0.992
                   thr=0.30  0.523/0.541/30/144/0.991
                   thr=0.35  0.523/0.548/30/140/0.991
                   thr=0.40  0.541/0.555/32/133/0.992
   max(peak,dry):  thr=0.25  0.507/0.529/28/114/0.993
                   thr=0.30  0.515/0.548/29/126/0.992
                   thr=0.35  0.551/0.577/32/132/0.992
                   thr=0.40  0.608/0.585/33/137/0.992
   mean(peak,dry): thr=0.25  0.608/0.606/37/133/0.992
                   thr=0.30  0.631/0.613/39/137/0.993
                   thr=0.35  0.622/0.599/36/131/0.993
                   thr=0.40  0.689/0.606/35/135/0.992

Verdict: mean(peak,dry) dominates peak-only at every threshold on
median IoU (0.61-0.69 vs 0.50-0.58); no configuration reaches the
0.70 median-IoU bar -- mean@0.40 (0.689) is closest, so
``DELINEATION_COMBINE="mean"`` with ``DEFAULT_THRESHOLD=0.4`` is the
baked default. Caveats: the median of 53 farms is a single order
statistic and proved jumpy under a finer threshold probe (mean-
combine median 0.58-0.69 across thr 0.325-0.50 while mean IoU stayed
flat at 0.59-0.61; mean@0.30 has the best mean IoU 0.613 and most
farms >=0.5, 39/53). The 0.40 default follows the stated median
criterion; ``max``/``peak``/``dry`` remain selectable via ``combine=``
for A/B checks. Peak-only was the previous production default
(earlier seed-split baseline median 0.564 under its own protocol;
0.523 at thr 0.30 under the protocol above).
"""
from __future__ import annotations

import logging
from datetime import date, timedelta
from typing import Any

import numpy as np

from . import imagery, inference, polygonize
from .errors import CropBoundaryError
from .inference import DEFAULT_NORM
from .polygonize import RECT_MIN_FILL, RECT_OUTPUT_MODE

log = logging.getLogger(__name__)

DEFAULT_SEASON_START = "2025-09-01"
DEFAULT_SEASON_END = "2026-04-30"
# Seed threshold on the combined probability map. 0.3 was the tuned
# peak-only value; the peak+dry sweep in the module docstring puts
# mean-combine @0.40 closest to the median-IoU >= 0.70 bar (0.689).
DEFAULT_THRESHOLD = 0.4
# Peak delineation window: 31-day median ending this many days before
# season_end (2026-04-30 -> window 2026-01-15..2026-02-15).
PEAK_WINDOW_START_DAYS_BEFORE_END = 105
PEAK_WINDOW_END_DAYS_BEFORE_END = 74
# Dry delineation window: 31-day median ending AT season_end, i.e.
# starting this many days before it (2026-04-30 -> 2026-03-31..2026-04-30).
DRY_WINDOW_START_DAYS_BEFORE_END = 30
# How per-window boundary probabilities are combined before the single
# watershed segmentation: "mean" (default, sweep winner), "max", or the
# single-window modes "peak"/"dry" (aliases "peak-only"/"dry-only").
DELINEATION_COMBINE = "mean"
_COMBINE_ALIASES = {
    "peak": "peak", "peak-only": "peak", "peak_only": "peak", "single-peak": "peak",
    "dry": "dry", "dry-only": "dry", "dry_only": "dry", "single-dry": "dry",
    "max": "max", "maximum": "max",
    "mean": "mean", "average": "mean", "avg": "mean",
}


def _delineation_window(season_start: str, season_end: str) -> tuple[str, str]:
    """Peak-growth delineation window (start, end) ISO strings for a season.

    The boundary model was tuned on the 31-day median composite ending
    74 days before season end (2026-01-15..2026-02-15 for the default
    2025-09-01..2026-04-30 Rabi season). ``season_start``/``season_end``
    remain the crop-identification season; delineation only needs the
    peak window. Clamped into [season_start, season_end]; seasons
    shorter than the offset fall back to the full season window.
    """
    start = date.fromisoformat(str(season_start)[:10])
    end = date.fromisoformat(str(season_end)[:10])
    peak_start = max(end - timedelta(days=PEAK_WINDOW_START_DAYS_BEFORE_END), start)
    peak_end = end - timedelta(days=PEAK_WINDOW_END_DAYS_BEFORE_END)
    if peak_end <= peak_start:
        peak_end = end
    peak_end = min(peak_end, end)
    peak_start = min(peak_start, peak_end)
    return peak_start.isoformat(), peak_end.isoformat()


def _dry_window(season_start: str, season_end: str) -> tuple[str, str]:
    """Dry-season delineation window (start, end) ISO strings for a season.

    31-day median ending at ``season_end`` (``season_end``-30d..
    ``season_end``; 2026-03-31..2026-04-30 for the default
    2025-09-01..2026-04-30 Rabi season), clamped into
    [season_start, season_end]; seasons shorter than the window fall
    back to the full season window.
    """
    start = date.fromisoformat(str(season_start)[:10])
    end = date.fromisoformat(str(season_end)[:10])
    dry_start = max(end - timedelta(days=DRY_WINDOW_START_DAYS_BEFORE_END), start)
    dry_start = min(dry_start, end)
    return dry_start.isoformat(), end.isoformat()


def _canonical_combine(combine) -> str:
    """Canonical combine mode: "mean" | "max" | "peak" | "dry" (422 otherwise)."""
    key = str(combine or DELINEATION_COMBINE).strip().lower()
    if key not in _COMBINE_ALIASES:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"Unknown combine mode {combine!r}.",
                                "Use one of ['mean', 'max', 'peak', 'dry'].")
    return _COMBINE_ALIASES[key]


def _combine_probability_maps(peak_prob, dry_prob, mode: str) -> np.ndarray:
    """Combine per-window boundary probabilities into the segmentation map."""
    mode = _canonical_combine(mode)
    if mode == "peak":
        return np.asarray(peak_prob, dtype=np.float32)
    if mode == "dry":
        return np.asarray(dry_prob, dtype=np.float32)
    peak = np.asarray(peak_prob, dtype=np.float32)
    dry = np.asarray(dry_prob, dtype=np.float32)
    if peak.shape != dry.shape:
        raise CropBoundaryError(503, "ML_GEE_UNAVAILABLE",
                                "Peak and dry window rasters are misaligned "
                                f"({peak.shape} vs {dry.shape}); cannot combine.")
    if mode == "max":
        return np.maximum(peak, dry).astype(np.float32, copy=False)
    return ((peak + dry) / 2.0).astype(np.float32, copy=False)


def _window_probability(download, probability, aoi_geojson: dict,
                        window: tuple[str, str], norm: str):
    """Download one window composite, upscale x10/3, run the boundary model.

    Returns (prob, upscaled_transform, raster_crs). Global-grid origin
    offsets derive from the upscaled transform, exactly as the former
    single-window pipeline did (see :func:`delineate_geojson`).
    """
    bands, transform, raster_crs = download(aoi_geojson, window[0], window[1])
    # ~3 m model scale: upscale the 10 m download and segment on that grid.
    bands = imagery._upscale_bands(np.asarray(bands, dtype=np.float32),
                                   imagery.DEFAULT_UPSCALE_FACTOR)
    transform = imagery._scale_transform(transform, imagery.DEFAULT_UPSCALE_FACTOR)
    # Global-grid tile alignment: pixel offset of the upscaled raster
    # origin in a global pixel grid. transform.a/e are the upscaled
    # pixel sizes (e is negative for north-up rasters, hence abs()).
    _a, _e = float(transform.a), float(transform.e)
    col_origin = int(round(float(transform.c) / abs(_a))) if _a else 0
    row_origin = int(round(float(transform.f) / abs(_e))) if _e else 0
    prob = probability(np.asarray(bands, dtype=np.float32), norm=norm,
                       origin_col=col_origin, origin_row=row_origin)
    return np.asarray(prob, dtype=np.float32), transform, raster_crs


def delineate_geojson(aoi_geojson: dict, season_start: str = DEFAULT_SEASON_START,
                      season_end: str = DEFAULT_SEASON_END, target_field_ha: float = 1.0,
                      *, norm: str = DEFAULT_NORM, threshold: float = DEFAULT_THRESHOLD,
                      rect_output: str = RECT_OUTPUT_MODE,
                      rect_min_fill: float = RECT_MIN_FILL,
                      simplify_anchors: bool = True,
                      combine: str = DELINEATION_COMBINE,
                      download_fn=None, probability_fn=None) -> dict[str, Any]:
    """Delineate fields inside an AOI GeoJSON -> FeatureCollection (EPSG:4326).

    Properties per feature: {field_id: D000001..., delineated: True}.
    ``target_field_ha`` only sets the minimum field size:
    min_area_ha = max(0.1, 0.15 * target_field_ha).

    ``season_start``/``season_end`` are the crop-identification season;
    the model composites use the peak window derived from them by
    :func:`_delineation_window` (31-day median ending 74 days before
    season_end) and the dry window from :func:`_dry_window` (31-day
    median ending at season_end), each bilinearly upscaled x10/3 to
    ~3 m pixels. Boundary probabilities are computed once per window
    and combined per ``combine`` (see below) into the single map the
    watershed segments (see module docstring for the sweep).

    ``combine`` (default ``DELINEATION_COMBINE`` = "mean"): "mean" /
    "max" download BOTH windows and combine the two probability maps
    (elementwise mean / maximum) before segmentation; "peak" /
    "dry" (aliases "peak-only"/"dry-only") run a single window -- the
    former production behaviour.

    Output polygons follow ``rect_output``/``rect_min_fill`` (defaults
    ``RECT_OUTPUT_MODE`` / ``RECT_MIN_FILL``), except parcels clipped
    by the AOI boundary during the post-rectangle re-clip, which may
    be non-rectangular. With the default ``rect_output="none"``,
    anchor-guided simplification (``simplify_anchors``, default on)
    then simplifies shared boundaries identically for neighbours, so
    adjacent fields share exact boundary geometry (no gaps/overlaps);
    pass ``simplify_anchors=False`` to opt out.

    ``download_fn`` / ``probability_fn`` optionally replace
    ``imagery.download_rgb`` / ``inference.boundary_probability``
    (injection seam for tests / alternate imagery sources); ``None``
    resolves the submodule attribute at call time. Both are called
    per requested window: ``download_fn(aoi, start, end)`` with that
    window's dates (peak first, then dry), ``probability_fn`` once per
    downloaded composite.

    Tiny-AOI fallback: with the default ``target_field_ha=1.0`` the
    minimum field size is 0.15 ha, so a farm-scale AOI of e.g. 0.17 ha
    can lose every watershed segment to the min-area drop (segments are
    subdivided/eroded below 0.15 ha) and used to fail with
    ``ML_NO_FIELDS_DELINEATED`` (422) even though the AOI *is* the field.
    When no polygon survives finalize and the AOI is < 5 ha (but
    >= 0.05 ha), the AOI itself is therefore returned as the single
    delineated field, so crop identification downstream still runs.
    Larger AOIs with genuinely no delineated fields keep failing 422.

    Tile alignment: the boundary model is called with origin offsets
    derived from the upscaled raster transform (see
    :func:`crop_boundary.inference.boundary_probability`), so tiles
    snap to a global 256 px grid and the probability map is
    AOI-bounding-box independent except at AOI edges.
    """
    from rasterio.features import rasterize
    from shapely.geometry import mapping

    try:
        target = float(target_field_ha)
    except Exception as exc:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"Invalid targetFieldHa: {exc}") from exc
    if not np.isfinite(target) or target <= 0:
        raise CropBoundaryError(422, "ML_BAD_INPUT", "targetFieldHa must be a positive number.")
    thr = float(threshold)
    if not (0.0 < thr < 1.0):
        raise CropBoundaryError(422, "ML_BAD_INPUT", "threshold must be between 0 and 1.")
    norm = inference._canonical_norm(norm)
    combine = _canonical_combine(combine)
    rect_output = polygonize._canonical_rect_output(rect_output)
    try:
        rect_min_fill = float(rect_min_fill)
    except Exception as exc:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"Invalid rect_min_fill: {exc}") from exc
    if not (0.0 <= rect_min_fill <= 1.0):
        raise CropBoundaryError(422, "ML_BAD_INPUT", "rect_min_fill must be between 0 and 1.")
    min_area_ha = max(0.1, 0.15 * target)

    geom4326, geom_utm, utm_crs, area_ha = imagery._parse_aoi(aoi_geojson)
    imagery._check_aoi_area(area_ha)  # before any download

    peak_window = _delineation_window(str(season_start), str(season_end))
    dry_window = _dry_window(str(season_start), str(season_end))
    download = download_fn if download_fn is not None else imagery.download_rgb
    probability = probability_fn if probability_fn is not None else inference.boundary_probability
    # Per-window download + boundary probability (peak first). The
    # combined modes request both windows; single-window modes request
    # only theirs. Both GEE downloads share the AOI/scale grid, so the
    # probability maps align pixelwise (checked when combining).
    requested = {"peak": [("peak", peak_window)], "dry": [("dry", dry_window)]}.get(
        combine, [("peak", peak_window), ("dry", dry_window)])
    window_probs: dict[str, np.ndarray] = {}
    transform = raster_crs = None
    for label, window in requested:
        w_prob, w_transform, w_crs = _window_probability(
            download, probability, aoi_geojson, window, norm)
        if transform is None:
            transform, raster_crs = w_transform, w_crs
        window_probs[label] = w_prob
    prob = _combine_probability_maps(window_probs.get("peak"), window_probs.get("dry"), combine)
    raster_crs_str = str(raster_crs) if raster_crs is not None else utm_crs

    aoi_src = polygonize._transform_geoms([geom_utm], utm_crs, raster_crs_str)[0] \
        if raster_crs_str != utm_crs else geom_utm
    h, w = prob.shape
    mask = rasterize([(aoi_src, 1)], out_shape=(h, w), transform=transform,
                     fill=0, dtype="uint8", all_touched=True).astype(bool)

    # min_area_px in raster pixels at the ACTUAL (upscaled) pixel size.
    if raster_crs_str.upper() in ("EPSG:4326", "WGS84", "CRS84"):
        lat0 = float(geom4326.centroid.y)
        px_area_m2 = (abs(float(transform.a)) * 111320.0 * float(np.cos(np.radians(lat0))))
        px_area_m2 *= abs(float(transform.e)) * 110540.0
        min_area_px = max(1, int(np.ceil(min_area_ha * 10000.0 / max(px_area_m2, 1e-9))))
    else:
        min_area_px = polygonize._min_area_px(transform, min_area_ha)
    labels = polygonize.segment_probability(prob, mask, threshold=thr, min_area_px=min_area_px)
    polys_src = polygonize.labels_to_polygons(labels, transform)
    polys_utm = polygonize._transform_geoms(polys_src, raster_crs_str, utm_crs)
    polys_utm = polygonize._finalize_polygons_utm(polys_utm, geom_utm, min_area_ha, simplify_m=5.0)
    # Anchor-guided simplification (shared boundaries identical) runs
    # after finalize on the default (rect_output="none") path only.
    if simplify_anchors and rect_output == "none":
        polys_utm = polygonize.anchor_guided_simplify(
            polys_utm, tolerance_m=polygonize.ANCHOR_SIMPLIFY_TOLERANCE_M)
    # Rectangle replacement AFTER finalize (clip+simplify+drop), then a
    # clip-only re-finalize: no simplify may run after rectification.
    polys_utm = polygonize._apply_rect_output(polys_utm, geom_utm, min_area_ha,
                                              rect_output=rect_output, rect_min_fill=rect_min_fill)
    if not polys_utm:
        # Tiny farm-scale AOI fallback (see docstring): the uploaded AOI
        # is itself the field, so return it whole instead of 422-ing --
        # no watershed segment of a <5 ha AOI is guaranteed >= the
        # 0.15 ha (default) minimum field size after erosion/absorb/
        # simplify. Genuinely empty large AOIs still error below.
        if area_ha < 5.0 and area_ha >= 0.05 and geom_utm is not None and not geom_utm.is_empty:
            polys_utm = [geom_utm]
            log.info("tiny-AOI fallback: returning AOI (%.3f ha) as the single field", area_ha)
        else:
            raise CropBoundaryError(422, "ML_NO_FIELDS_DELINEATED",
                                    "No fields could be delineated inside the AOI.",
                                    "Try a smaller/different AOI or a different season window.")
    coverage = float(sum(float(p.area) for p in polys_utm)) / max(float(geom_utm.area), 1e-9)
    log.info("delineated %d fields over %.1f ha AOI (coverage %.3f, min %.2f ha, "
             "combine=%s, peak window %s..%s, dry window %s..%s, upscale x%.2f)",
             len(polys_utm), area_ha, coverage, min_area_ha, combine,
             peak_window[0], peak_window[1], dry_window[0], dry_window[1],
             imagery.DEFAULT_UPSCALE_FACTOR)

    polys4326 = polygonize._transform_geoms(polys_utm, utm_crs, "EPSG:4326")
    feats = []
    for i, g in enumerate(polys4326, start=1):
        feats.append({
            "type": "Feature",
            "properties": {"field_id": f"D{i:06d}", "delineated": True},
            "geometry": mapping(g),
        })
    return {"type": "FeatureCollection", "features": feats}


# Back-compat alias (former public name in app/services/model_delineation.py).
delineate_geojson_model = delineate_geojson

__all__ = [
    "DEFAULT_SEASON_START", "DEFAULT_SEASON_END", "DEFAULT_THRESHOLD",
    "PEAK_WINDOW_START_DAYS_BEFORE_END", "PEAK_WINDOW_END_DAYS_BEFORE_END",
    "DRY_WINDOW_START_DAYS_BEFORE_END", "DELINEATION_COMBINE",
    "delineate_geojson", "delineate_geojson_model", "_delineation_window",
    "_dry_window", "_canonical_combine", "_combine_probability_maps",
]
