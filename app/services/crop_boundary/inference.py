"""Boundary-probability inference: normalization, tiling, tile averaging.

Moved verbatim from the former ``app/services/model_delineation.py``
(``BOUNDARY_MODEL_PATH``/loading now live in :mod:`.model`). The function
signature of :func:`boundary_probability` (including the global-grid
``origin_*`` parameters) is preserved.
"""
from __future__ import annotations

import numpy as np

from . import model as _model_module
from .errors import CropBoundaryError

try:
    import torch
except Exception:  # pragma: no cover - handled in model.py / _run_tile
    torch = None  # type: ignore[assignment]

TILE = 256
TILE_OVERLAP = 64
DEFAULT_NORM = "zscore"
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
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"Unknown normalization {norm!r}.",
                                f"Use one of {sorted(set(NORM_ALIASES.values()))}.")
    return NORM_ALIASES[key]


def _normalize_bands(bands_rgb: np.ndarray, norm: str) -> np.ndarray:
    arr = np.asarray(bands_rgb, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] != 3:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"RGB bands must be (3,H,W); got {arr.shape}.")
    out = arr.copy()
    # Replace non-finite (masked/no-data) pixels with the per-channel median.
    for c in range(3):
        ch = out[c]
        finite = np.isfinite(ch)
        if not finite.any():
            raise CropBoundaryError(422, "ML_BAD_INPUT", "RGB composite has no valid pixels in a channel.")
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
                raise CropBoundaryError(422, "ML_BAD_INPUT",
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

    The model is resolved via ``model.load_model()`` (module attribute,
    so tests may patch ``crop_boundary.model.load_model``) unless an
    explicit ``model`` is passed. Cross-tile unification (DelAnyFlow
    post-processing): this function averages overlapping tile
    probabilities into ONE mosaic and the single downstream watershed
    partitions that mosaic, so tile seams are unified by construction
    (see package README) -- no separate seam-stitching pass is needed.
    """
    arr = np.asarray(bands_rgb, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[0] != 3:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"RGB bands must be (3,H,W); got {arr.shape}.")
    h, w = int(arr.shape[1]), int(arr.shape[2])
    if h == 0 or w == 0:
        raise CropBoundaryError(422, "ML_BAD_INPUT", "RGB raster is empty.")
    mdl = model if model is not None else _model_module.load_model()
    normed = _normalize_bands(arr, norm)
    padded = _pad_to_multiple(normed, 32)
    hp, wp = padded.shape[1], padded.shape[2]
    org_col, org_row = _resolve_origin(origin_col, origin_row, col_offset,
                                       row_offset, origin_offset, origin)
    top_pad = left_pad = 0
    work = padded
    if org_col is not None or org_row is not None:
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
                raise CropBoundaryError(503, "ML_MODEL_UNAVAILABLE",
                                        "Boundary model returned an unexpected tile shape.")
            acc[y0:y0 + th, x0:x0 + tw] += prob
            cnt[y0:y0 + th, x0:x0 + tw] += 1.0
    out = acc / np.maximum(cnt, 1.0)
    out = out[top_pad:top_pad + h, left_pad:left_pad + w]
    return np.clip(out, 0.0, 1.0).astype(np.float32, copy=False)


__all__ = [
    "TILE", "TILE_OVERLAP", "DEFAULT_NORM", "NORM_ALIASES",
    "boundary_probability", "_canonical_norm", "_normalize_bands",
    "_pad_to_multiple", "_aligned_first_start", "_tile_starts",
    "_run_tile", "_resolve_origin",
]
