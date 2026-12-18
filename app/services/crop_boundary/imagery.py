"""AOI handling, GEE RGB download, and raster rescaling helpers.

Moved verbatim from the former ``app/services/model_delineation.py``
(AOI/GEE section). Tier note: everything except :func:`download_rgb`
(and the vendored ``croptype.gee_extract`` / ``ee`` imports inside it)
is pure ``numpy``/``shapely``/``pyproj``; see the package README for the
core-vs-imagery dependency tiers.
"""
from __future__ import annotations

import os

import numpy as np

from .errors import ML_DIR, CropBoundaryError
from .polygonize import _transform_geoms, _utm_crs_for_lonlat

try:  # ml_crop_service does not import this package at top level (no cycle)
    from app.services.ml_crop_service import _gee_cfg
except Exception:  # pragma: no cover - fallback project handling below
    _gee_cfg = None  # type: ignore[assignment]

MAX_AOI_HA = 2000.0
# Winning input spec from the sweep (see package README): RGB bands,
# peak-window median composite, per-image zscore, and imagery resampled
# to ~3 m pixels (x10/3 bilinear upscale of the 10 m download) with
# watershed segmentation on the upscaled grid.
DEFAULT_BANDS = ("B4", "B3", "B2")
DEFAULT_UPSCALE_FACTOR = 10.0 / 3.0


def _upscale_bands(bands: np.ndarray, factor: float) -> np.ndarray:
    """Bilinearly upscale a (3,H,W) raster by ``factor`` (scipy zoom order=1).

    Matches the sweep exactly: channel-wise zoom of the raw reflectance
    before per-image normalization (no added detail; matches the
    model's trained ~3 m pixel scale from 10 m Sentinel-2 input).
    """
    arr = np.asarray(bands, dtype=np.float32)
    if arr.ndim != 3:
        raise CropBoundaryError(422, "ML_BAD_INPUT", f"Bands must be (3,H,W); got {arr.shape}.")
    if not factor or float(factor) == 1.0:
        return arr.copy()
    if float(factor) <= 0:
        raise CropBoundaryError(422, "ML_BAD_INPUT", "Upscale factor must be positive.")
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


# --------------------------------------------------------------------- AOI/GEE
def _parse_aoi(aoi_geojson: dict):
    """(geom4326, geom_utm, utm_crs, area_ha). Raises CropBoundaryError 422 on bad input."""
    from shapely.geometry import shape
    from shapely.ops import unary_union

    if not isinstance(aoi_geojson, dict):
        raise CropBoundaryError(422, "ML_BAD_GEOJSON", "AOI must be a GeoJSON object.")
    data = aoi_geojson.get("geojson") if isinstance(aoi_geojson.get("geojson"), dict) else aoi_geojson
    gtype = data.get("type")
    geoms = []
    try:
        if gtype == "FeatureCollection":
            feats = data.get("features") or []
            if not feats:
                raise CropBoundaryError(422, "ML_BAD_GEOJSON", "AOI GeoJSON has no features.")
            for f in feats:
                g = (f or {}).get("geometry")
                if g:
                    geoms.append(shape(g))
        elif gtype == "Feature":
            geoms.append(shape(data.get("geometry")))
        elif gtype in ("Polygon", "MultiPolygon"):
            geoms.append(shape(data))
        else:
            raise CropBoundaryError(422, "ML_BAD_GEOJSON", f"Unsupported AOI GeoJSON type {gtype!r}.")
    except CropBoundaryError:
        raise
    except Exception as exc:
        raise CropBoundaryError(422, "ML_BAD_GEOJSON", f"Could not read AOI GeoJSON: {exc}") from exc
    geoms = [g for g in geoms if g is not None and not g.is_empty]
    if not geoms:
        raise CropBoundaryError(422, "ML_BAD_GEOJSON", "AOI GeoJSON has no usable geometry.")
    geom4326 = unary_union(geoms).buffer(0)
    if geom4326.is_empty:
        raise CropBoundaryError(422, "ML_BAD_GEOJSON", "AOI geometry is empty/invalid.")
    c = geom4326.centroid
    utm_crs = _utm_crs_for_lonlat(float(c.x), float(c.y))
    geom_utm = _transform_geoms([geom4326], "EPSG:4326", utm_crs)[0]
    return geom4326, geom_utm, utm_crs, float(geom_utm.area) / 10000.0


def _check_aoi_area(area_ha: float) -> None:
    if float(area_ha) > MAX_AOI_HA:
        raise CropBoundaryError(422, "ML_AOI_TOO_LARGE",
                                f"AOI is {float(area_ha):.0f} ha; the limit is {MAX_AOI_HA:.0f} ha.",
                                "Draw a smaller AOI (<=2000 ha).")


def _gee_project_and_cfg(season_start: str, season_end: str) -> dict:
    try:
        if _gee_cfg is None:
            raise RuntimeError("ml_crop_service._gee_cfg unavailable")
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
    except CropBoundaryError:
        raise
    except Exception as exc:
        raise CropBoundaryError(503, "ML_GEE_UNAVAILABLE", "Earth Engine is unavailable on this server.",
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
                raise CropBoundaryError(503, "ML_GEE_UNAVAILABLE", "GEE RGB download had <3 bands.")
            arr = ds.read([1, 2, 3]).astype(np.float32)
            transform, crs = ds.transform, ds.crs
            nodata = ds.nodata
        if nodata is not None:
            arr = np.where(arr == float(nodata), np.nan, arr).astype(np.float32)
    except CropBoundaryError:
        raise
    except Exception as exc:
        raise CropBoundaryError(503, "ML_GEE_UNAVAILABLE",
                                "Earth Engine RGB extraction failed (credentials/project?).",
                                f"{type(exc).__name__}: {exc} | Authenticate earthengine-api "
                                f"for project '{project}'.") from exc
    return arr, transform, crs


__all__ = [
    "MAX_AOI_HA", "DEFAULT_BANDS", "DEFAULT_UPSCALE_FACTOR", "ML_DIR",
    "download_rgb", "_parse_aoi", "_check_aoi_area", "_gee_project_and_cfg",
    "_upscale_bands", "_scale_transform",
]
