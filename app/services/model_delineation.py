"""Deprecated shim -- the boundary engine now lives in ``app.services.crop_boundary``.

This module is a thin re-export of the new package so existing imports
(``from app.services import model_delineation as md``; ``md.<name>``)
keep working. New code should import ``app.services.crop_boundary``
(and patch ``crop_boundary.imagery.download_rgb`` /
``crop_boundary.inference.boundary_probability`` /
``crop_boundary.model.load_model`` in tests -- patching attributes on
this shim does not propagate into the package internals).
"""
from __future__ import annotations

import logging
import os
from typing import Any

# Same PROJ_LIB guard as the package __init__ (runs before its imports).
os.environ.pop("PROJ_LIB", None)

from app.services import crop_boundary as _crop_boundary  # noqa: E402
from app.services.crop_boundary import *  # noqa: E402,F401,F403
from app.services.crop_boundary import __all__ as _crop_boundary_all  # noqa: E402
from app.services.crop_boundary.delineate import _delineation_window  # noqa: E402,F401
from app.services.crop_boundary.imagery import (  # noqa: E402,F401
    _check_aoi_area,
    _gee_project_and_cfg,
    _parse_aoi,
    _scale_transform,
    _upscale_bands,
)
from app.services.crop_boundary.inference import (  # noqa: E402,F401
    _aligned_first_start,
    _canonical_norm,
    _normalize_bands,
    _pad_to_multiple,
    _resolve_origin,
    _run_tile,
    _tile_starts,
)
from app.services.crop_boundary.model import _load_model  # noqa: E402,F401
from app.services.crop_boundary.polygonize import (  # noqa: E402,F401
    _apply_rect_output,
    _canonical_rect_output,
    _finalize_polygons_utm,
    _iter_polygon_parts,
    _make_seeds,
    _min_area_px,
    _pixel_area_m2,
    _rectangularize_polygons,
    _transform_geoms,
    _utm_crs_for_lonlat,
)

log = logging.getLogger(__name__)

_REEXPORT_SUBMODULES = (
    _crop_boundary.delineate,
    _crop_boundary.errors,
    _crop_boundary.imagery,
    _crop_boundary.inference,
    _crop_boundary.model,
    _crop_boundary.polygonize,
)

__all__ = list(_crop_boundary_all) + [
    "_load_model", "_tile_starts", "_aligned_first_start", "_parse_aoi",
    "_transform_geoms", "_rectangularize_polygons", "_delineation_window",
    "_upscale_bands", "_scale_transform", "_normalize_bands",
    "_finalize_polygons_utm", "_min_area_px", "_pixel_area_m2",
    "_canonical_norm", "_pad_to_multiple", "_resolve_origin", "_run_tile",
    "_make_seeds", "_canonical_rect_output", "_iter_polygon_parts",
    "_apply_rect_output", "_check_aoi_area", "_gee_project_and_cfg",
    "_utm_crs_for_lonlat", "log",
]


def __getattr__(name: str) -> Any:
    """Fall back to the crop_boundary package/submodules for any other name."""
    if name in _crop_boundary.__dict__:
        return _crop_boundary.__dict__[name]
    for submodule in _REEXPORT_SUBMODULES:
        if name in submodule.__dict__:
            return submodule.__dict__[name]
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(_crop_boundary_all))
