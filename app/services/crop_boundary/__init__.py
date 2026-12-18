"""Crop-boundary delineation package (Farmland Insights).

Boundary U-Net probability -> watershed fields -> DelAnyFlow-style
morphological cleaning + anchor-guided simplification -> WGS84 field
polygons. This package is the dedicated, standalone home of the code
formerly in ``app/services/model_delineation.py`` (kept as a thin shim).

See ``README.md`` in this directory for the standalone contract
(public API, env vars, dependency tiers, model-swap seams).
"""
from __future__ import annotations

import os

# A stale system PROJ_LIB (e.g. an old PostgreSQL/PostGIS install) makes
# pyproj silently produce wrong transforms here, collapsing delineation
# to one field. This MUST run before any submodule import (which may
# pull in shapely/pyproj); fall back to the wheel-bundled PROJ database
# (see also app/main.py startup).
os.environ.pop("PROJ_LIB", None)

from . import errors, model, inference, polygonize, imagery, delineate  # noqa: E402,F401
from .delineate import (  # noqa: E402,F401
    DEFAULT_SEASON_END,
    DEFAULT_SEASON_START,
    DEFAULT_THRESHOLD,
    DELINEATION_COMBINE,
    DRY_WINDOW_START_DAYS_BEFORE_END,
    PEAK_WINDOW_END_DAYS_BEFORE_END,
    PEAK_WINDOW_START_DAYS_BEFORE_END,
    delineate_geojson,
    delineate_geojson_model,
)
from .errors import ML_DIR, CropBoundaryError, MlCropError  # noqa: E402,F401
from .imagery import (  # noqa: E402,F401
    DEFAULT_BANDS,
    DEFAULT_UPSCALE_FACTOR,
    MAX_AOI_HA,
    download_rgb,
)
from .inference import (  # noqa: E402,F401
    DEFAULT_NORM,
    NORM_ALIASES,
    TILE,
    TILE_OVERLAP,
    boundary_probability,
)
from .model import BOUNDARY_MODEL_PATH, SegUNet, load_model  # noqa: E402,F401
from .polygonize import (  # noqa: E402,F401
    ANCHOR_SIMPLIFY_TOLERANCE_M,
    MORPH_MIN_REMAINING_FRACTION,
    RECT_MIN_FILL,
    RECT_OUTPUT_MODE,
    absorb_small_regions,
    anchor_guided_simplify,
    labels_to_polygons,
    morph_clean_labels,
    polygons_from_boundary,
    polygons_from_boundary_core,
    segment_probability,
)

__all__ = [
    # delineation entry points
    "delineate_geojson", "delineate_geojson_model",
    # inference / segmentation / polygonize
    "boundary_probability", "segment_probability",
    "polygons_from_boundary", "polygons_from_boundary_core",
    "labels_to_polygons", "absorb_small_regions", "morph_clean_labels",
    "anchor_guided_simplify",
    # imagery + model
    "download_rgb", "load_model", "SegUNet",
    # errors
    "CropBoundaryError", "MlCropError",
    # submodules (patch seams: crop_boundary.imagery.download_rgb, ...)
    "errors", "model", "inference", "polygonize", "imagery", "delineate",
    # key constants
    "BOUNDARY_MODEL_PATH", "ML_DIR", "MAX_AOI_HA", "TILE", "TILE_OVERLAP",
    "DEFAULT_SEASON_START", "DEFAULT_SEASON_END", "DEFAULT_THRESHOLD",
    "DEFAULT_NORM", "NORM_ALIASES", "DEFAULT_BANDS", "DEFAULT_UPSCALE_FACTOR",
    "PEAK_WINDOW_START_DAYS_BEFORE_END", "PEAK_WINDOW_END_DAYS_BEFORE_END",
    "DRY_WINDOW_START_DAYS_BEFORE_END", "DELINEATION_COMBINE",
    "RECT_MIN_FILL", "RECT_OUTPUT_MODE",
    "MORPH_MIN_REMAINING_FRACTION", "ANCHOR_SIMPLIFY_TOLERANCE_M",
]
