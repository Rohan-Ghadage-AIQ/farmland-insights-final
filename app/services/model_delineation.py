"""Model-based field delineation (PyTorch boundary U-Net -> watershed fields).

Replaces the former SLIC/watershed delineation with the provided
``best_model.pth`` checkpoint (epoch 42, best_iou 0.804, 246 tensors):
a 5-level U-Net (base 16) with SE-gated bottlenecks and per-scale
1-channel heads. Only the full-resolution ``preds[5]`` head is used:
``prob = sigmoid(preds[5](feats[-1]))`` is a boundary-probability map
at input resolution; the ``queries.*`` heads are unused. Input is
3 channels: Sentinel-2 RGB (B4,B3,B2) reflectance, per-image zscore.

Input spec (found by the sweep below -- do not change casually): the
model needs imagery at ~3 m pixels, not native 10 m. Delineation
therefore bilinearly upscales the 10 m download by x10/3 (10 m -> 3 m
grid) and watersheds on that upscaled grid. Upscaling adds no detail;
it matches the trained scale/receptive field (consistent with training
on ~3 m PlanetScope-class 256 px chips). At native 10 m input the model
barely responds (median IoU <= 0.11); at ~3 m it delineates (0.49-0.54).

Pipeline: GEE median RGB composite over the peak short window (31-day
median ending 74 days before ``season_end``; for the default Rabi
season 2026-01-15..2026-02-15) -> bilinear upscale x10/3 ->
boundary probability (256 px tiles, 64 px overlap, averaged) ->
seeds are connected components of ``prob < threshold`` eroded 1 px ->
watershed on elevation=prob over the AOI mask -> small regions absorbed
into their longest-border neighbour -> vectorize, clip to AOI (UTM),
simplify 5 m, drop tiny fields -> back to EPSG:4326. Boundaries are
the model's own watershed regions as-is (``RECT_OUTPUT_MODE="none"``
default); fitted-rectangle output remains available via
``rect_output="area-vector"`` / ``"mrr"`` (see ``RECT_OUTPUT_MODE``).

Experiment sweep (recreated Dhandhuka AOI: farm centroids within 900 m
of (72.00469, 22.49336), union+buffer50+simplify30; 53 farms, 179 ha;
min_area 0.15 ha. Edge AUC = dilated farm-boundary pixels vs farm
interiors >=3 px from any boundary; n_edge=9767, n_interior=3376):

Native 10 m grid -- AUC grid (15 triples x {zscore, centered, pct98z}
x {peak, dry}; pct98z = clip[2,98]% then zscore), top configs:
    peak B8-B4-B3 pct98z 0.784 / zscore 0.783; B11-B4-B3 zscore 0.782;
    B5-B4-B3 zscore 0.777; control RGB B4-B3-B2 zscore 0.745 (centered
    0.605); dry best RGB zscore 0.683.
    Season-median control RGB zscore AUC 0.650 (replicates prior sweep:
    26% of edge vs 11% of interior pixels above 0.4).
    Polygonize top-3 at thr 0.3/0.4/0.5: median IoU <= 0.059 (<=13
    fields); thr 0.15-0.25: <= 0.113. High AUC, no closed contours.

~3 m grid (bilinear upscale, watershed on the upscaled grid):
    window/triple/norm/scale   AUC     medianIoU@thr   fields >=0.5
    peak RGB       zscore x3     0.893  0.472@0.30      90     24
    peak RGB       zscore x10/3  0.891  0.491@0.30      89     26
    peak RGB       zscore x4     0.893  0.512@0.30      103    27
    peak B5-B4-B3  zscore x3     0.872  0.466@0.30      82     24
    peak B8-B4-B3  zscore x3     0.854  0.394@0.30      75     18
    dry  RGB       zscore x3     0.852  0.497@0.30      95     26
    dry  RGB       zscore x10/3  0.812  0.472@0.30      95     23
    season RGB     zscore x3     0.826  0.389@0.30      84     18
    single-date*   zscore x3     0.884  0.419@0.30      80     18
    (*clearest peak acquisition, 2026-01-21, ~0% cloud)
    RGB wins at the correct scale (its native-grid deficit vs
    false-colour was a scale artifact). AUC plateaus at x>=3; a
    prob-zoom check (zooming the probability map, no model rerun)
    shows part of the x4 polygonize gain is watershed-grid
    discretization, not model scale -- x10/3 (~3 m) is the principled
    choice. Fine threshold sweep @x10/3 (2026 peak): median IoU
    0.556/0.542/0.491/0.491 at thr 0.20/0.25/0.30/0.35 (mean IoU
    0.47-0.54, flat over 0.20-0.35). Oracle boundary-probability map
    through the same polygonize scores median IoU 0.80 (scorer sanity).

Defaults baked below: RGB / peak window / zscore / upscale x10/3 /
threshold 0.3 (chosen mid-plateau at 0.3 rather than the single-AOI
argmax 0.2-0.25). WARNING: validated on one AOI against coarse
hand-drawn farm rectangles (the reference itself is imperfect; the
oracle only reaches 0.80, and delineation returns ~90 fields vs the
53 reference farms -- actual plots may subdivide the rectangles).
Treat delineation quality as provisional until confirmed on
independent AOIs or against the checkpoint's training spec.
"""
from __future__ import annotations

import logging
import os
import threading
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np

# A stale system PROJ_LIB (e.g. an old PostgreSQL/PostGIS install) makes pyproj
# silently produce wrong transforms here, collapsing delineation to one field.
# Fall back to the wheel-bundled PROJ database (see also app/main.py startup).
os.environ.pop("PROJ_LIB", None)

try:  # ml_crop_service does not import this module at top level (no cycle)
    from app.services.ml_crop_service import ML_DIR, MlCropError, _gee_cfg
except Exception:  # pragma: no cover - import fallback for direct module use
    ML_DIR = Path(__file__).resolve().parents[1] / "ml_data"

    class MlCropError(Exception):  # type: ignore[no-redef]
        def __init__(self, status_code, code, message, detail=None):
            super().__init__(message)
            self.status_code, self.code = status_code, code
            self.message, self.detail = message, detail


log = logging.getLogger(__name__)

BOUNDARY_MODEL_PATH = ML_DIR / "best_model.pth"
MAX_AOI_HA = 2000.0
TILE = 256
TILE_OVERLAP = 64
DEFAULT_SEASON_START = "2025-09-01"
DEFAULT_SEASON_END = "2026-04-30"
DEFAULT_NORM = "zscore"
DEFAULT_THRESHOLD = 0.3
# Winning input spec from the sweep in the module docstring: RGB bands,
# peak-window median composite, per-image zscore, and imagery resampled
# to ~3 m pixels (x10/3 bilinear upscale of the 10 m download) with
# watershed segmentation on the upscaled grid.
DEFAULT_BANDS = ("B4", "B3", "B2")
DEFAULT_UPSCALE_FACTOR = 10.0 / 3.0
# Peak delineation window: 31-day median ending this many days before
# season_end (2026-04-30 -> window 2026-01-15..2026-02-15).
PEAK_WINDOW_START_DAYS_BEFORE_END = 105
PEAK_WINDOW_END_DAYS_BEFORE_END = 74
# Rectangle output (production default): each delineated polygon is
# replaced, in UTM metres, by the rectangle with the same orientation
# and aspect ratio as its minimum-rotated rectangle, scaled about the
# polygon centroid so its area matches the polygon area
# (``"area-vector"``). ``"mrr"`` keeps the full (unscaled)
# minimum-rotated rectangle instead; ``"none"`` disables replacement.
# ``RECT_MIN_FILL`` gates replacement on fill = area / MRR area
# (0.0 = replace every polygon). Applied per polygon part, never to a
# MultiPolygon union as a whole. AOI-edge parcels clipped by the
# post-rectangle AOI re-clip may cease to be rectangles (documented
# exception); interior parcels are exact rectangles.
RECT_MIN_FILL = 0.0
RECT_OUTPUT_MODE = "none"
_RECT_OUTPUT_MODES = ("area-vector", "mrr", "none")
NORM_ALIASES = {
    "zscore": "zscore",
    "z-score": "zscore",
    "per-image zscore": "zscore",
    "centered": "centered",
    "centred": "centered",
    "(x-0.5)*2": "centered",
    "(x-0.5)x2": "centered",
    "x-0.5*2": "centered",
    "minus05x2": "centered",
    "scale2": "centered",
    "none": "none",
    "raw": "none",
}


def _canonical_norm(norm: str) -> str:
    key = str(norm or DEFAULT_NORM).strip().lower()
    if key not in NORM_ALIASES:
        raise MlCropError(422, "ML_BAD_INPUT", f"Unknown normalization {norm!r}.",
                          f"Use one of {sorted(set(NORM_ALIASES.values()))}.")
    return NORM_ALIASES[key]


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


def _upscale_bands(bands: np.ndarray, factor: float) -> np.ndarray:
    """Bilinearly upscale a (3,H,W) raster by ``factor`` (scipy zoom order=1).

    Matches the sweep exactly: channel-wise zoom of the raw reflectance
    before per-image normalization (no added detail; matches the
    model's trained ~3 m pixel scale from 10 m Sentinel-2 input).
    """
    arr = np.asarray(bands, dtype=np.float32)
    if arr.ndim != 3:
        raise MlCropError(422, "ML_BAD_INPUT", f"Bands must be (3,H,W); got {arr.shape}.")
    if not factor or float(factor) == 1.0:
        return arr.copy()
    if float(factor) <= 0:
        raise MlCropError(422, "ML_BAD_INPUT", "Upscale factor must be positive.")
    from scipy import ndimage

    return np.stack([ndimage.zoom(arr[c], float(factor), order=1)
                     for c in range(arr.shape[0])]).astype(np.float32, copy=False)


def _scale_transform(transform, factor: float):
    """Affine for a raster upscaled by ``factor`` (pixel size / factor)."""
    if not factor or float(factor) == 1.0:
        return transform
    try:
        from rasterio.transform import Affine

        return Affine(float(transform.a) / float(factor), float(transform.b) / float(factor),
                      float(transform.c), float(transform.d) / float(factor),
                      float(transform.e) / float(factor), float(transform.f))
    except Exception:
        return transform


# --------------------------------------------------------------------- model
try:
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
except Exception:  # torch is a declared dep; keep import-time boot safe
    torch = None  # type: ignore[assignment]
    nn = None  # type: ignore[assignment]
    F = None  # type: ignore[assignment]

if nn is not None:

    class DoubleConv(nn.Module):
        def __init__(self, in_c, out_c):
            super().__init__()
            self.net = nn.Sequential(
                nn.Conv2d(in_c, out_c, 3, padding=1, bias=False),
                nn.BatchNorm2d(out_c),
                nn.ReLU(inplace=True),
                nn.Conv2d(out_c, out_c, 3, padding=1, bias=False),
                nn.BatchNorm2d(out_c),
                nn.ReLU(inplace=True),
            )

        def forward(self, x):
            return self.net(x)

    class SEGate(nn.Module):
        """Squeeze-excite: GAP -> 1x1 c->c//8 -> ReLU -> 1x1 c//8->c -> sigmoid -> scale."""

        def __init__(self, c):
            super().__init__()
            self.net = nn.Sequential(
                nn.Conv2d(c, c // 8, 1),
                nn.ReLU(inplace=True),
                nn.Conv2d(c // 8, c, 1),
            )

        def forward(self, x):
            g = torch.sigmoid(self.net(F.adaptive_avg_pool2d(x, 1)))
            return x * g

    class DownBlock(nn.Module):
        def __init__(self, in_c, out_c):
            super().__init__()
            self.down = nn.Sequential(
                nn.Conv2d(in_c, in_c, 2, stride=2, bias=False),
                nn.BatchNorm2d(in_c),
                nn.ReLU(inplace=True),
            )
            self.conv = nn.ModuleList([DoubleConv(in_c, out_c), SEGate(out_c)])

        def forward(self, x):
            return self.conv[1](self.conv[0](self.down(x)))

    class UpBlock(nn.Module):
        def __init__(self, in_c, out_c, skip_c):
            super().__init__()
            self.up = nn.Sequential(
                nn.ConvTranspose2d(in_c, out_c, 2, stride=2, bias=False),
                nn.BatchNorm2d(out_c),
                nn.ReLU(inplace=True),
            )
            self.conv = nn.ModuleList([DoubleConv(out_c + skip_c, out_c), SEGate(out_c)])

        def forward(self, x, skip):
            x = self.up(x)
            x = torch.cat([x, skip], dim=1)
            return self.conv[1](self.conv[0](x))

    class SegUNet(nn.Module):
        """Reconstruction of best_model.pth; parameter names match the checkpoint."""

        def __init__(self):
            super().__init__()
            self.init = nn.Conv2d(3, 16, 1)
            ch = [16, 32, 64, 128, 256, 512]
            self.downs = nn.ModuleList([DownBlock(ch[i], ch[i + 1]) for i in range(5)])
            self.ups = nn.ModuleList([UpBlock(ch[5 - i], ch[4 - i], ch[4 - i]) for i in range(5)])
            self.preds = nn.ModuleList([nn.Conv2d(c, 1, 1) for c in [512, 256, 128, 64, 32, 16]])
            self.queries = nn.ModuleList([nn.Conv2d(c, 1, 1) for c in [512, 256, 128, 64, 32, 16]])

        def encode_decode(self, x):
            stem = self.init(x)
            pool = [stem]
            y = stem
            for d in self.downs:
                y = d(y)
                pool.append(y)
            feats = [y]
            for i, u in enumerate(self.ups):
                y = u(y, pool[-2 - i])
                feats.append(y)
            return feats

        def forward(self, x):
            feats = self.encode_decode(x)
            return self.preds[5](feats[-1])

else:  # pragma: no cover
    SegUNet = None  # type: ignore[assignment]


_model = None
_model_lock = threading.Lock()


def _load_model():
    """Lazy singleton load of best_model.pth (strict). Missing -> 503."""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is not None:
            return _model
        if torch is None or SegUNet is None:
            raise MlCropError(503, "ML_MODEL_UNAVAILABLE",
                              "The boundary model could not be loaded (torch unavailable).",
                              "Install deps (uv sync).")
        path = Path(os.environ.get("BOUNDARY_MODEL_PATH") or BOUNDARY_MODEL_PATH)
        if not path.exists():
            raise MlCropError(503, "ML_MODEL_UNAVAILABLE",
                              "The boundary model file is missing on this server.",
                              f"Expected {path}.")
        try:
            ckpt = torch.load(path, map_location="cpu", weights_only=True)
            state = ckpt["model_state_dict"] if isinstance(ckpt, dict) and "model_state_dict" in ckpt else ckpt
            model = SegUNet()
            model.load_state_dict(state, strict=True)
        except MlCropError:
            raise
        except Exception as exc:
            raise MlCropError(503, "ML_MODEL_UNAVAILABLE",
                              "The boundary model could not be loaded on this server.",
                              f"{type(exc).__name__}: {exc}") from exc
        model.eval()
        _model = model
        return _model


def _normalize_bands(bands_rgb: np.ndarray, norm: str) -> np.ndarray:
    arr = np.asarray(bands_rgb, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] != 3:
        raise MlCropError(422, "ML_BAD_INPUT", f"RGB bands must be (3,H,W); got {arr.shape}.")
    out = arr.copy()
    # Replace non-finite (masked/no-data) pixels with the per-channel median.
    for c in range(3):
        ch = out[c]
        finite = np.isfinite(ch)
        if not finite.any():
            raise MlCropError(422, "ML_BAD_INPUT", "RGB composite has no valid pixels in a channel.")
        if not finite.all():
            ch[~finite] = float(np.median(ch[finite]))
    out = np.clip(out, 0.0, 1.0)
    kind = _canonical_norm(norm)
    if kind == "zscore":
        for c in range(3):
            mean = float(out[c].mean())
            std = float(out[c].std())
            out[c] = (out[c] - mean) / (std if std > 1e-6 else 1.0)
    elif kind == "centered":
        out = (out - 0.5) * 2.0
    return out.astype(np.float32, copy=False)


def _pad_to_multiple(arr: np.ndarray, multiple: int = 32) -> np.ndarray:
    h, w = arr.shape[1], arr.shape[2]
    ph = (multiple - h % multiple) % multiple
    pw = (multiple - w % multiple) % multiple
    if not ph and not pw:
        return arr
    mode = "reflect" if h > 1 and w > 1 else "edge"
    pads = [(0, 0), (0, ph), (0, pw)]
    try:
        return np.pad(arr, pads, mode=mode)
    except Exception:
        return np.pad(arr, pads, mode="edge")


def _aligned_first_start(origin: int, tile: int = TILE) -> int:
    """Largest start <= 0 congruent to ``-origin`` modulo ``tile``.

    Tile starts in raster coordinates satisfy ``start == -origin (mod
    tile)`` for the first (global-grid-aligned) tile; the result lies in
    ``(-tile, 0]``. Shifting ``origin`` by a multiple of ``tile`` leaves
    this value unchanged, so the whole snapped tiling is unchanged.
    """
    r = (-int(origin)) % int(tile)
    return 0 if r == 0 else int(r - int(tile))


def _tile_starts(dim: int, tile: int = TILE, stride: int = TILE - TILE_OVERLAP,
                 origin: int | None = None, *, origin_col: int | None = None,
                 origin_offset: int | None = None) -> list[int]:
    """Tile starts covering ``[0, dim)`` with ``tile`` px tiles, ``stride`` apart.

    Default (``origin is None``): legacy behaviour -- starts at 0, stepping
    ``stride``, with the last tile clamped to ``dim - tile`` (or a single
    start at 0 when ``dim <= tile``).

    With ``origin`` (aliases ``origin_col``/``origin_offset``; the global
    pixel offset of the raster origin): starts are snapped to a global
    ``tile``-px grid. The first start is the largest value <= 0 congruent
    to ``-origin (mod tile)`` (see :func:`_aligned_first_start`), subsequent
    starts step by ``stride`` (192 = 256 - 64 overlap for the defaults),
    and the final tile is clamped to ``dim - tile`` exactly as in the
    legacy logic, so ``[0, dim)`` stays covered. Starts may therefore be
    negative; callers must left/top-pad (see :func:`boundary_probability`).
    ``origin`` shifted by any multiple of ``tile`` gives identical starts.
    """
    if origin is None:
        origin = origin_col if origin_col is not None else origin_offset
    if origin is None:
        if dim <= tile:
            return [0]
        starts = list(range(0, dim - tile + 1, stride))
        if starts[-1] != dim - tile:
            starts.append(dim - tile)
        return starts
    first = _aligned_first_start(int(origin), tile)
    left = -first
    if left == 0:
        return _tile_starts(dim, tile=tile, stride=stride)
    return [s - left for s in _tile_starts(dim + left, tile=tile, stride=stride)]


def _run_tile(model, tile: np.ndarray) -> np.ndarray:
    """One tile (3,256,256) -> probability (H,W) in 0..1 via sigmoid(logits)."""
    if torch is not None and hasattr(model, "parameters"):
        x = torch.from_numpy(np.ascontiguousarray(tile, dtype=np.float32)).unsqueeze(0)
        with torch.no_grad():
            out = model(x)
        prob = torch.sigmoid(out).detach().cpu().numpy()
    else:  # fake models in tests may return numpy directly
        out = model(tile)
        prob = np.asarray(out, dtype=np.float32)
        # Assume logits (like the real model) unless already probabilities.
        if prob.size and (prob.min() < 0.0 or prob.max() > 1.0):
            prob = 1.0 / (1.0 + np.exp(-prob))
    prob = np.asarray(prob, dtype=np.float32)
    while prob.ndim > 2:
        prob = prob[0]
    return np.clip(prob, 0.0, 1.0)


def _resolve_origin(origin_col, origin_row, col_offset, row_offset, origin_offset, origin):
    """Resolve ``boundary_probability`` origin aliases to (col, row) or (None, None)."""

    def _pair(value):
        if value is None:
            return None, None
        if isinstance(value, (tuple, list)):
            if len(value) != 2:
                raise MlCropError(422, "ML_BAD_INPUT",
                                  "origin_offset/origin must be a (col, row) pair or a scalar.")
            return value[0], value[1]
        return value, value

    oc, orr = _pair(origin_offset)
    if oc is None and orr is None:
        oc, orr = _pair(origin)
    if col_offset is not None:
        oc = col_offset
    elif origin_col is not None:
        oc = origin_col
    if row_offset is not None:
        orr = row_offset
    elif origin_row is not None:
        orr = origin_row
    if oc is None and orr is None:
        return None, None
    return int(oc) if oc is not None else 0, int(orr) if orr is not None else 0


def boundary_probability(bands_rgb: np.ndarray, norm: str = DEFAULT_NORM, *, model=None,
                         origin_col: int | None = None, origin_row: int | None = None,
                         col_offset: int | None = None, row_offset: int | None = None,
                         origin_offset=None, origin=None) -> np.ndarray:
    """Boundary probability (H,W) float 0..1 for a (3,H,W) reflectance raster.

    Pads H/W to a multiple of 32 (reflect), tiles 256 px with 64 px
    overlap (single padded tile when the raster is <=256), averages
    tile probabilities in overlaps, crops back to (H,W).

    Global-grid alignment (optional): ``origin_col``/``origin_row`` are
    the pixel offsets of the raster's left/top edge in a global grid
    (aliases: ``col_offset``/``row_offset``, or ``origin_offset`` /
    ``origin`` as a ``(col, row)`` pair or scalar for both axes). When
    either is given, the first tile start on that axis is snapped to
    the largest start <= 0 congruent to ``-origin (mod 256)`` (see
    :func:`_tile_starts`), stepping 192 px thereafter with the legacy
    clamped last tile. Negative first starts are handled by reflect
    left/top-padding the (multiple-of-32) raster before tiling and
    cropping the pad back out, so the output shape is always (H,W).
    Shifting an origin by a multiple of 256 therefore leaves every
    tile start (hence, for a deterministic model, the probability map)
    unchanged: the map depends on the AOI's position in the global
    grid rather than on where the AOI bounding box happens to start.
    When both origins are omitted the legacy tiling is used unchanged.

    Row sign: callers pass ``origin_row`` as the northward pixel offset
    of the top edge (``round(transform.f / abs(transform.e))``, e < 0
    for north-up rasters). Raster rows run southward, opposite to that
    northward axis, so internally the row origin is negated into
    southward coordinates before the ``-origin (mod 256)`` snap -- row
    starts are then congruent to ``+origin_row (mod 256)`` and tile top
    edges land on the same global (equator-anchored) grid lines for
    every AOI. Column starts are congruent to ``-origin_col`` as
    stated above. ``_tile_starts`` itself keeps the single generic
    ``-origin`` convention for both axes.
    """
    arr = np.asarray(bands_rgb, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] != 3:
        raise MlCropError(422, "ML_BAD_INPUT", f"RGB bands must be (3,H,W); got {arr.shape}.")
    h, w = int(arr.shape[1]), int(arr.shape[2])
    if h == 0 or w == 0:
        raise MlCropError(422, "ML_BAD_INPUT", "RGB raster is empty.")
    mdl = model if model is not None else _load_model()
    normed = _normalize_bands(arr, norm)
    padded = _pad_to_multiple(normed, 32)
    hp, wp = padded.shape[1], padded.shape[2]
    org_col, org_row = _resolve_origin(origin_col, origin_row, col_offset,
                                       row_offset, origin_offset, origin)
    top_pad = left_pad = 0
    work = padded
    if org_col is not None or org_row is not None:
        # Snap first starts to the global grid; reflect-pad left/top by
        # the (negative) first-start magnitude, tile the extended raster
        # with the legacy starts (which now begin at the aligned tile),
        # then crop pads (+ multiple-of-32 padding) back out below.
        # Row sign (see docstring): origin_row is northward, raster rows
        # run southward, so snap rows with the negated (southward) origin.
        org_row_south = -(org_row or 0)
        first_col = _aligned_first_start(org_col or 0)
        first_row = _aligned_first_start(org_row_south)
        left_pad, top_pad = -first_col, -first_row
        starts_col = _tile_starts(wp, origin=org_col or 0)
        starts_row = _tile_starts(hp, origin=org_row_south)
        if top_pad or left_pad:
            mode = "reflect" if hp > 1 and wp > 1 else "edge"
            try:
                work = np.pad(padded, [(0, 0), (top_pad, 0), (left_pad, 0)], mode=mode)
            except Exception:
                work = np.pad(padded, [(0, 0), (top_pad, 0), (left_pad, 0)], mode="edge")
        # Raster-coord starts -> extended-coord starts.
        col_starts = [s + left_pad for s in starts_col]
        row_starts = [s + top_pad for s in starts_row]
    else:
        col_starts = _tile_starts(wp)
        row_starts = _tile_starts(hp)
    he, we = work.shape[1], work.shape[2]
    acc = np.zeros((he, we), dtype=np.float32)
    cnt = np.zeros((he, we), dtype=np.float32)
    for y0 in row_starts:
        for x0 in col_starts:
            tile = work[:, y0:y0 + TILE, x0:x0 + TILE]
            th, tw = tile.shape[1], tile.shape[2]
            if th < TILE or tw < TILE:
                mode = "reflect" if th > 1 and tw > 1 else "edge"
                try:
                    tile = np.pad(tile, [(0, 0), (0, TILE - th), (0, TILE - tw)], mode=mode)
                except Exception:
                    tile = np.pad(tile, [(0, 0), (0, TILE - th), (0, TILE - tw)], mode="edge")
            prob = _run_tile(mdl, tile)[:th, :tw]
            if prob.shape != (th, tw):
                raise MlCropError(503, "ML_MODEL_UNAVAILABLE",
                                  "Boundary model returned an unexpected tile shape.")
            acc[y0:y0 + th, x0:x0 + tw] += prob
            cnt[y0:y0 + th, x0:x0 + tw] += 1.0
    out = acc / np.maximum(cnt, 1.0)
    out = out[top_pad:top_pad + h, left_pad:left_pad + w]
    return np.clip(out, 0.0, 1.0).astype(np.float32, copy=False)


# --------------------------------------------------------------- segmentation
def absorb_small_regions(labels: np.ndarray, min_area_px: int) -> np.ndarray:
    """Absorb regions < min_area_px into the longest-border neighbour (iterative)."""
    labels = np.asarray(labels)
    if labels.size == 0 or min_area_px <= 1:
        return labels.copy()
    out = labels.copy()
    for _ in range(int(out.max()) + 2 if out.size else 0):
        ids, counts = np.unique(out[out > 0], return_counts=True) if (out > 0).any() else (np.array([]), np.array([]))
        if ids.size == 0:
            break
        small = [int(i) for i, c in zip(ids, counts) if int(c) < int(min_area_px)]
        if not small:
            break
        small.sort(key=lambda i: int(counts[list(ids).index(i)]))
        progressed = False
        for lab in small:
            if not (out == lab).any():
                continue
            borders: dict[int, int] = {}
            # horizontal neighbour pairs
            a, b = out[:, :-1], out[:, 1:]
            m = (a == lab) & (b > 0) & (b != lab)
            for v in b[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            m = (b == lab) & (a > 0) & (a != lab)
            for v in a[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            # vertical neighbour pairs
            a, b = out[:-1, :], out[1:, :]
            m = (a == lab) & (b > 0) & (b != lab)
            for v in b[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            m = (b == lab) & (a > 0) & (a != lab)
            for v in a[m].tolist():
                borders[int(v)] = borders.get(int(v), 0) + 1
            if borders:
                best = sorted(borders.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
                out[out == lab] = best
                progressed = True
        if not progressed:
            break
    return out


def segment_probability(prob: np.ndarray, aoi_mask: np.ndarray, threshold: float = 0.5,
                        min_area_px: int = 10, seed_min_px: int = 20) -> np.ndarray:
    """Watershed segmentation of a boundary-probability map (pure, array in/out)."""
    try:
        from scipy import ndimage
        from skimage.segmentation import watershed
    except Exception as exc:
        raise MlCropError(503, "ML_MODEL_UNAVAILABLE",
                          "Delineation needs scipy/scikit-image on this server.",
                          f"{type(exc).__name__}: {exc}") from exc
    prob = np.asarray(prob, dtype=np.float32)
    mask = np.asarray(aoi_mask, dtype=bool)
    if prob.shape != mask.shape:
        raise MlCropError(422, "ML_BAD_INPUT", "Probability map and AOI mask shapes differ.")
    labels = np.zeros(prob.shape, dtype=np.int32)
    if not mask.any():
        return labels
    interior = (prob < float(threshold)) & mask
    eroded = ndimage.binary_erosion(interior, structure=np.ones((3, 3), dtype=bool), iterations=1)
    seeds_raw, n = ndimage.label(eroded)  # 4-connected
    if n == 0:
        return labels
    counts = np.bincount(seeds_raw.ravel(), minlength=n + 1)
    seeds = np.zeros_like(seeds_raw)
    nxt = 0
    # Mega-components (weak boundary lines leak interiors together) are split at
    # distance-transform peaks so the watershed gets one seed per field part.
    split_threshold_px = max(int(seed_min_px) * 25, 500)
    for old in range(1, n + 1):
        if counts[old] < int(seed_min_px):
            continue
        members = seeds_raw == old
        peaks = None
        if int(counts[old]) > split_threshold_px:
            try:
                from skimage.feature import peak_local_max

                dist = ndimage.distance_transform_edt(members)
                min_dist = max(8, int(round(float(min_area_px) ** 0.5)))
                coords = peak_local_max(dist, min_distance=min_dist,
                                        threshold_abs=3, labels=members)
                if len(coords) >= 2:
                    peaks = [(int(r), int(c)) for r, c in coords]
            except Exception:
                peaks = None
        if peaks:
            for r, c in peaks:
                nxt += 1
                seeds[r, c] = nxt
        else:
            nxt += 1
            seeds[members] = nxt
    if nxt == 0:
        return labels
    labels = watershed(prob, seeds, mask=mask).astype(np.int32, copy=False)
    if min_area_px and int(min_area_px) > 1:
        labels = absorb_small_regions(labels, int(min_area_px))
    return labels


def _pixel_area_m2(transform) -> float:
    try:
        return abs(float(transform.a) * float(transform.e) - float(transform.b) * float(transform.d))
    except Exception:
        return 100.0


def _min_area_px(transform, min_area_ha: float) -> int:
    px = _pixel_area_m2(transform)
    if px <= 0:
        return 1
    return max(1, int(np.ceil(float(min_area_ha) * 10000.0 / px)))


def labels_to_polygons(labels: np.ndarray, transform, aoi_geom=None) -> list:
    """Vectorize a label raster to shapely polygons (raster CRS), one per label."""
    from rasterio import features as rio_features
    from shapely.geometry import shape
    from shapely.ops import unary_union

    labels = np.asarray(labels)
    by_label: dict[int, list] = {}
    if labels.size and (labels > 0).any():
        for geom_dict, value in rio_features.shapes(labels, mask=labels > 0, transform=transform):
            by_label.setdefault(int(value), []).append(shape(geom_dict))
    polys = []
    for lab in sorted(by_label):
        geom = unary_union(by_label[lab]) if len(by_label[lab]) > 1 else by_label[lab][0]
        if geom is None or geom.is_empty:
            continue
        if aoi_geom is not None:
            geom = geom.intersection(aoi_geom)
        if geom.is_empty:
            continue
        if geom.geom_type == "MultiPolygon":
            polys.extend([g for g in geom.geoms if not g.is_empty])
        elif geom.geom_type == "Polygon":
            polys.append(geom)
        else:  # GeometryCollection etc.: keep polygonal parts
            for g in getattr(geom, "geoms", []):
                if g.geom_type == "Polygon" and not g.is_empty:
                    polys.append(g)
                elif g.geom_type == "MultiPolygon":
                    polys.extend([p for p in g.geoms if not p.is_empty])
    return polys


def _finalize_polygons_utm(polys_utm, aoi_geom_utm, min_area_ha: float, simplify_m: float = 5.0) -> list:
    """Clip to AOI (UTM), simplify 5 m preserve_topology, drop < min_area_ha."""
    out = []
    for geom in polys_utm:
        g = geom
        if aoi_geom_utm is not None:
            g = g.intersection(aoi_geom_utm)
        if g.is_empty:
            continue
        parts = [g] if g.geom_type == "Polygon" else (
            list(g.geoms) if g.geom_type == "MultiPolygon" else
            [p for p in getattr(g, "geoms", []) if p.geom_type in ("Polygon", "MultiPolygon")])
        for part in parts:
            sub = part.geoms if part.geom_type == "MultiPolygon" else [part]
            for p in sub:
                if p.is_empty:
                    continue
                s = p.simplify(float(simplify_m), preserve_topology=True) if simplify_m else p
                if s.is_empty:
                    continue
                cands = list(s.geoms) if s.geom_type == "MultiPolygon" else [s]
                for c in cands:
                    if c.geom_type == "Polygon" and float(c.area) >= float(min_area_ha) * 10000.0:
                        out.append(c)
    return out


def _canonical_rect_output(rect_output: str) -> str:
    mode = str(rect_output or RECT_OUTPUT_MODE).strip().lower()
    if mode not in _RECT_OUTPUT_MODES:
        raise MlCropError(422, "ML_BAD_INPUT", f"Unknown rect_output {rect_output!r}.",
                          f"Use one of {list(_RECT_OUTPUT_MODES)}.")
    return mode


def _iter_polygon_parts(geom):
    """Yield Polygon parts of a Polygon/MultiPolygon/GeometryCollection."""
    if geom is None or geom.is_empty:
        return
    if geom.geom_type == "Polygon":
        yield geom
    else:
        for part in getattr(geom, "geoms", []):
            yield from _iter_polygon_parts(part)


def _rectangularize_polygons(polys, *, mode: str = RECT_OUTPUT_MODE,
                             min_fill: float = RECT_MIN_FILL) -> list:
    """Replace each polygon part by a rectangle (see RECT_* constants).

    Per-part replacement: a disjoint label already arrives as separate
    polygons from :func:`labels_to_polygons`, and any MultiPolygon
    passed here is exploded part-by-part, so no union geometry is ever
    collapsed into a single rectangle. Polygons whose fill ratio
    (area / minimum-rotated-rectangle area) is below ``min_fill`` are
    kept unchanged.
    """
    from shapely.affinity import scale as shp_scale

    mode = _canonical_rect_output(mode)
    try:
        min_fill = float(min_fill)
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_INPUT", f"Invalid rect_min_fill: {exc}") from exc
    if not (0.0 <= min_fill <= 1.0):
        raise MlCropError(422, "ML_BAD_INPUT", "rect_min_fill must be between 0 and 1.")
    if mode == "none":
        return list(polys)
    out = []
    for geom in polys:
        for part in _iter_polygon_parts(geom):
            if part.is_empty or float(part.area) <= 0.0:
                continue
            mrr = part.minimum_rotated_rectangle
            if mrr.geom_type != "Polygon" or mrr.is_empty or float(mrr.area) <= 0.0:
                out.append(part)
                continue
            fill = float(part.area) / float(mrr.area)
            if fill < min_fill:
                out.append(part)
            elif mode == "mrr":
                out.append(mrr)
            else:  # "area-vector": same orientation/aspect, polygon's area
                s = float(np.sqrt(fill))
                out.append(shp_scale(mrr, xfact=s, yfact=s, origin=part.centroid))
    return out


def _apply_rect_output(polys, aoi_geom, min_area_ha: float, *, rect_output: str = RECT_OUTPUT_MODE,
                       rect_min_fill: float = RECT_MIN_FILL) -> list:
    """Rectangle-replace finalized polygons, then re-clip to the AOI.

    Rect replacement must run AFTER the clip+simplify finalize pass:
    rectangles derived from the already-clipped shape keep their
    orientation, and the second pass is clip-only (simplify 0) so it
    cannot distort a rectangle. Parcels touching the AOI boundary can
    still be clipped into non-rectangles by the re-clip; that is the
    documented exception to rectangular output.
    """
    if _canonical_rect_output(rect_output) == "none":
        return list(polys)
    rects = _rectangularize_polygons(polys, mode=rect_output, min_fill=rect_min_fill)
    return _finalize_polygons_utm(rects, aoi_geom, min_area_ha, simplify_m=0.0)


def polygons_from_boundary_core(prob: np.ndarray, transform, aoi_mask: np.ndarray,
                                threshold: float = 0.5, min_area_ha: float = 0.1,
                                aoi_geom=None, simplify_m: float = 5.0, *,
                                rect_output: str = RECT_OUTPUT_MODE,
                                rect_min_fill: float = RECT_MIN_FILL) -> list:
    """Pure prob->polygons core; returns polygons in the raster CRS (assumed metres).

    Rectangle replacement (``rect_output``/``rect_min_fill``) runs in
    the raster CRS, after clip+simplify finalize; assume metres.
    """
    labels = segment_probability(prob, aoi_mask, threshold=threshold,
                                 min_area_px=_min_area_px(transform, min_area_ha))
    polys = labels_to_polygons(labels, transform, aoi_geom=aoi_geom)
    polys = _finalize_polygons_utm(polys, aoi_geom, min_area_ha, simplify_m=simplify_m)
    return _apply_rect_output(polys, aoi_geom, min_area_ha,
                              rect_output=rect_output, rect_min_fill=rect_min_fill)


def _transform_geoms(geoms, src_crs, dst_crs) -> list:
    if src_crs is None or dst_crs is None or str(src_crs) == str(dst_crs):
        return list(geoms)
    from pyproj import Transformer
    from shapely.ops import transform as shp_transform

    tr = Transformer.from_crs(src_crs, dst_crs, always_xy=True)
    return [shp_transform(lambda x, y: tr.transform(x, y), g) for g in geoms]


def _utm_crs_for_lonlat(lon: float, lat: float) -> str:
    zone = int(np.floor((float(lon) + 180.0) / 6.0)) + 1
    zone = max(1, min(60, zone))
    return f"EPSG:{32600 + zone if lat >= 0 else 32700 + zone}"


def polygons_from_boundary(prob: np.ndarray, transform, crs_wgs84="EPSG:4326", aoi_geom_utm=None,
                           threshold: float = 0.5, min_area_ha: float = 0.1, *,
                           raster_crs=None, utm_crs=None,
                           rect_output: str = RECT_OUTPUT_MODE,
                           rect_min_fill: float = RECT_MIN_FILL) -> list:
    """Boundary prob + raster transform -> WGS84 polygons.

    ``aoi_geom_utm`` is the AOI in (metre) UTM coordinates; ``raster_crs``
    is the CRS of ``transform`` (defaults to ``crs_wgs84``); ``utm_crs``
    defaults to the UTM zone of the raster/AOI centroid.
    """
    from rasterio.features import rasterize

    src_crs = str(raster_crs) if raster_crs else str(crs_wgs84)
    prob = np.asarray(prob, dtype=np.float32)
    h, w = prob.shape
    if aoi_geom_utm is None:
        mask = np.ones((h, w), dtype=bool)
        aoi_src = None
    else:
        # Source CRS of aoi_geom_utm: explicit utm_crs, else the raster
        # CRS when it is projected, else the UTM zone of the raster
        # centre (lon/lat). Previously the geographic-raster/default
        # branch fell back to treating UTM coords as degrees, which
        # rasterized an empty mask.
        utm_for_centroid = utm_crs
        if utm_for_centroid is None:
            if src_crs.upper() in ("EPSG:4326", "WGS84", "CRS84"):
                cx, cy = transform * (w / 2.0, h / 2.0)
                utm_for_centroid = _utm_crs_for_lonlat(float(cx), float(cy))
            else:
                utm_for_centroid = src_crs
        aoi_src = _transform_geoms([aoi_geom_utm], utm_for_centroid, src_crs)[0]
        mask = rasterize([(aoi_src, 1)], out_shape=(h, w), transform=transform,
                         fill=0, dtype="uint8", all_touched=True).astype(bool)
    if src_crs.upper() in ("EPSG:4326", "WGS84", "CRS84"):
        # Metre pixel area from the degree pixel size at the raster's
        # latitude (same conversion as delineate_geojson_model); the
        # old flat 100 m^2 assumption is wrong on the upscaled ~3 m grid.
        lat0 = float(transform.f)
        px_area_m2 = (abs(float(transform.a)) * 111320.0 * float(np.cos(np.radians(lat0))))
        px_area_m2 *= abs(float(transform.e)) * 110540.0
        min_area_px = max(1, int(np.ceil(float(min_area_ha) * 10000.0 / max(px_area_m2, 1e-9))))
    else:
        min_area_px = _min_area_px(transform, min_area_ha)
    labels = segment_probability(prob, mask, threshold=threshold, min_area_px=min_area_px)
    polys_src = labels_to_polygons(labels, transform)
    if not polys_src:
        return []
    # UTM zone: explicit, else from a geographic centroid, else the raster CRS.
    utm = utm_crs
    if utm is None:
        if src_crs.upper() in ("EPSG:4326", "WGS84", "CRS84"):
            c = polys_src[0].centroid
            utm = _utm_crs_for_lonlat(float(c.x), float(c.y))
        else:
            utm = src_crs
    polys_utm = _transform_geoms(polys_src, src_crs, utm)
    polys_utm = _finalize_polygons_utm(polys_utm, aoi_geom_utm, min_area_ha, simplify_m=5.0)
    polys_utm = _apply_rect_output(polys_utm, aoi_geom_utm, min_area_ha,
                                   rect_output=rect_output, rect_min_fill=rect_min_fill)
    return _transform_geoms(polys_utm, utm, str(crs_wgs84))


# --------------------------------------------------------------------- AOI/GEE
def _parse_aoi(aoi_geojson: dict):
    """(geom4326, geom_utm, utm_crs, area_ha). Raises MlCropError 422 on bad input."""
    from shapely.geometry import MultiPolygon, Polygon, shape
    from shapely.ops import unary_union

    if not isinstance(aoi_geojson, dict):
        raise MlCropError(422, "ML_BAD_GEOJSON", "AOI must be a GeoJSON object.")
    data = aoi_geojson.get("geojson") if isinstance(aoi_geojson.get("geojson"), dict) else aoi_geojson
    gtype = data.get("type")
    geoms = []
    try:
        if gtype == "FeatureCollection":
            feats = data.get("features") or []
            if not feats:
                raise MlCropError(422, "ML_BAD_GEOJSON", "AOI GeoJSON has no features.")
            for f in feats:
                g = (f or {}).get("geometry")
                if g:
                    geoms.append(shape(g))
        elif gtype == "Feature":
            geoms.append(shape(data.get("geometry")))
        elif gtype in ("Polygon", "MultiPolygon"):
            geoms.append(shape(data))
        else:
            raise MlCropError(422, "ML_BAD_GEOJSON", f"Unsupported AOI GeoJSON type {gtype!r}.")
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_GEOJSON", f"Could not read AOI GeoJSON: {exc}") from exc
    geoms = [g for g in geoms if g is not None and not g.is_empty]
    if not geoms:
        raise MlCropError(422, "ML_BAD_GEOJSON", "AOI GeoJSON has no usable geometry.")
    geom4326 = unary_union(geoms).buffer(0)
    if geom4326.is_empty:
        raise MlCropError(422, "ML_BAD_GEOJSON", "AOI geometry is empty/invalid.")
    c = geom4326.centroid
    utm_crs = _utm_crs_for_lonlat(float(c.x), float(c.y))
    geom_utm = _transform_geoms([geom4326], "EPSG:4326", utm_crs)[0]
    return geom4326, geom_utm, utm_crs, float(geom_utm.area) / 10000.0


def _check_aoi_area(area_ha: float) -> None:
    if float(area_ha) > MAX_AOI_HA:
        raise MlCropError(422, "ML_AOI_TOO_LARGE",
                          f"AOI is {float(area_ha):.0f} ha; the limit is {MAX_AOI_HA:.0f} ha.",
                          "Draw a smaller AOI (<=2000 ha).")


def _gee_project_and_cfg(season_start: str, season_end: str) -> dict:
    try:
        return _gee_cfg(None, str(season_start), str(season_end))  # type: ignore[misc]
    except Exception:
        return {"gee": {"project": os.environ.get("GEE_PROJECT") or os.environ.get("EE_PROJECT_ID")
                        or "job-portal-464909", "cloud_score_threshold": 0.60}}


def download_rgb(aoi_geojson: dict, season_start: str, season_end: str):
    """Median Sentinel-2 composite (DEFAULT_BANDS = RGB B4,B3,B2) via GEE.

    Downloads the 10 m grid; delineation upscales it to ~3 m afterwards.
    Returns ((3,H,W) float32 reflectance 0..1, transform, crs).
    """
    import io as _io

    geom4326, _geom_utm, _utm, area_ha = _parse_aoi(aoi_geojson)
    _check_aoi_area(area_ha)
    try:
        _ensure = ML_DIR  # noqa: F841 (vendor path handled below)
        import sys as _sys
        p = str(ML_DIR)
        if p not in _sys.path:
            _sys.path.insert(0, p)
        from croptype import gee_extract  # vendored

        import ee  # type: ignore
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(503, "ML_GEE_UNAVAILABLE", "Earth Engine is unavailable on this server.",
                          f"{type(exc).__name__}: {exc}") from exc

    cfg = _gee_project_and_cfg(str(season_start), str(season_end))
    project = cfg.get("gee", {}).get("project")
    cs_threshold = float(cfg.get("gee", {}).get("cloud_score_threshold", 0.60))
    try:
        gee_extract.initialize(project)
        region = ee.Geometry(geom4326.__geo_interface__)
        col = gee_extract.s2_collection(region, str(season_start), str(season_end), cs_threshold)
        img = col.median().select(list(DEFAULT_BANDS)).clip(region)
        url = img.getDownloadURL({"scale": 10, "format": "GEO_TIFF"})
        try:
            import requests  # type: ignore
            resp = requests.get(url, timeout=300)
            resp.raise_for_status()
            content = resp.content
        except ImportError:
            import urllib.request
            with urllib.request.urlopen(url, timeout=300) as r:  # noqa: S310
                content = r.read()
        import rasterio
        with rasterio.open(_io.BytesIO(content)) as ds:
            if ds.count < 3:
                raise MlCropError(503, "ML_GEE_UNAVAILABLE", "GEE RGB download had <3 bands.")
            arr = ds.read([1, 2, 3]).astype(np.float32)
            transform, crs = ds.transform, ds.crs
            nodata = ds.nodata
        if nodata is not None:
            arr = np.where(arr == float(nodata), np.nan, arr).astype(np.float32)
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(503, "ML_GEE_UNAVAILABLE",
                          "Earth Engine RGB extraction failed (credentials/project?).",
                          f"{type(exc).__name__}: {exc} | Authenticate earthengine-api "
                          f"for project '{project}'.") from exc
    return arr, transform, crs


# ------------------------------------------------------------------ delineate
def delineate_geojson_model(aoi_geojson: dict, season_start: str = DEFAULT_SEASON_START,
                            season_end: str = DEFAULT_SEASON_END, target_field_ha: float = 1.0,
                            *, norm: str = DEFAULT_NORM, threshold: float = DEFAULT_THRESHOLD,
                            rect_output: str = RECT_OUTPUT_MODE,
                            rect_min_fill: float = RECT_MIN_FILL) -> dict[str, Any]:
    """Delineate fields inside an AOI GeoJSON -> FeatureCollection (EPSG:4326).

    Properties per feature: {field_id: D000001..., delineated: True}.
    ``target_field_ha`` only sets the minimum field size:
    min_area_ha = max(0.1, 0.15 * target_field_ha).

    ``season_start``/``season_end`` are the crop-identification season;
    the model composite uses the peak window derived from them by
    :func:`_delineation_window` (31-day median ending 74 days before
    season_end), bilinearly upscaled x10/3 to ~3 m pixels, with
    watershed segmentation on the upscaled grid (see module docstring).

    Output polygons are rectangles (area-matched, in UTM) per
    ``rect_output``/``rect_min_fill`` (defaults ``RECT_OUTPUT_MODE`` /
    ``RECT_MIN_FILL``), except parcels clipped by the AOI boundary
    during the post-rectangle re-clip, which may be non-rectangular.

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
    :func:`boundary_probability`), so tiles snap to a global 256 px
    grid and the probability map is AOI-bounding-box independent
    except at AOI edges.
    """
    from rasterio.features import rasterize
    from shapely.geometry import mapping

    try:
        target = float(target_field_ha)
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_INPUT", f"Invalid targetFieldHa: {exc}") from exc
    if not np.isfinite(target) or target <= 0:
        raise MlCropError(422, "ML_BAD_INPUT", "targetFieldHa must be a positive number.")
    thr = float(threshold)
    if not (0.0 < thr < 1.0):
        raise MlCropError(422, "ML_BAD_INPUT", "threshold must be between 0 and 1.")
    norm = _canonical_norm(norm)
    rect_output = _canonical_rect_output(rect_output)
    try:
        rect_min_fill = float(rect_min_fill)
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_INPUT", f"Invalid rect_min_fill: {exc}") from exc
    if not (0.0 <= rect_min_fill <= 1.0):
        raise MlCropError(422, "ML_BAD_INPUT", "rect_min_fill must be between 0 and 1.")
    min_area_ha = max(0.1, 0.15 * target)

    geom4326, geom_utm, utm_crs, area_ha = _parse_aoi(aoi_geojson)
    _check_aoi_area(area_ha)  # before any download

    delin_start, delin_end = _delineation_window(str(season_start), str(season_end))
    bands, transform, raster_crs = download_rgb(aoi_geojson, delin_start, delin_end)
    # ~3 m model scale: upscale the 10 m download and segment on that grid.
    bands = _upscale_bands(np.asarray(bands, dtype=np.float32), DEFAULT_UPSCALE_FACTOR)
    transform = _scale_transform(transform, DEFAULT_UPSCALE_FACTOR)
    raster_crs_str = str(raster_crs) if raster_crs is not None else utm_crs
    # Global-grid tile alignment: pixel offset of the upscaled raster
    # origin in a global pixel grid. transform.a/e are the upscaled
    # pixel sizes (e is negative for north-up rasters, hence abs()).
    _a, _e = float(transform.a), float(transform.e)
    col_origin = int(round(float(transform.c) / abs(_a))) if _a else 0
    row_origin = int(round(float(transform.f) / abs(_e))) if _e else 0
    prob = boundary_probability(np.asarray(bands, dtype=np.float32), norm=norm,
                                origin_col=col_origin, origin_row=row_origin)

    aoi_src = _transform_geoms([geom_utm], utm_crs, raster_crs_str)[0] if raster_crs_str != utm_crs else geom_utm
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
        min_area_px = _min_area_px(transform, min_area_ha)
    labels = segment_probability(prob, mask, threshold=thr, min_area_px=min_area_px)
    polys_src = labels_to_polygons(labels, transform)
    polys_utm = _transform_geoms(polys_src, raster_crs_str, utm_crs)
    polys_utm = _finalize_polygons_utm(polys_utm, geom_utm, min_area_ha, simplify_m=5.0)
    # Rectangle replacement AFTER finalize (clip+simplify+drop), then a
    # clip-only re-finalize: no simplify may run after rectification.
    polys_utm = _apply_rect_output(polys_utm, geom_utm, min_area_ha,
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
            raise MlCropError(422, "ML_NO_FIELDS_DELINEATED",
                              "No fields could be delineated inside the AOI.",
                              "Try a smaller/different AOI or a different season window.")
    coverage = float(sum(float(p.area) for p in polys_utm)) / max(float(geom_utm.area), 1e-9)
    log.info("delineated %d fields over %.1f ha AOI (coverage %.3f, min %.2f ha, "
             "peak window %s..%s, upscale x%.2f)",
             len(polys_utm), area_ha, coverage, min_area_ha,
             delin_start, delin_end, DEFAULT_UPSCALE_FACTOR)

    polys4326 = _transform_geoms(polys_utm, utm_crs, "EPSG:4326")
    feats = []
    for i, g in enumerate(polys4326, start=1):
        feats.append({
            "type": "Feature",
            "properties": {"field_id": f"D{i:06d}", "delineated": True},
            "geometry": mapping(g),
        })
    return {"type": "FeatureCollection", "features": feats}
