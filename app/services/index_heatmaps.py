"""Per-index raster heatmaps (PNGs) for the PDF report.

Builds one colour-mapped PNG per spectral/radar index over the union of the
input farm polygons from a Sentinel-2 / Sentinel-1 *seasonal median*
composite fetched from Google Earth Engine:

* S2 indices (NDVI, EVI, NDMI, NDRE, SAVI, GNDVI) come from
  ``gee_extract.s2_collection(...).median()`` (Cloud-Score+ masked, indices
  already added by the vendored extractor), downloaded as a GeoTIFF at
  10 m over the AOI region.
* S1 bands (VV, VH) come from ``gee_extract.s1_collection(...,
  "DESCENDING").mean()`` which the vendored extractor returns in *linear
  power*; ``VV``/``VH`` are converted to dB here, and ``VH_VV`` (dB
  difference) / ``RVI`` (``4*VH/(VV+VH)`` on linear power) are derived
  numpy-side.

Each index is normalised by its 2nd/98th percentiles *inside the AOI mask*,
mapped through a red->dark-green look-up table, drawn with the input farm
borders + AOI outline + an in-image colourbar, and returned with
min/max/mean stats (percentiles + mask mean). Results are cached in a
small module-level cache (<=4 entries, keyed by a hash of the canonical
GeoJSON + season window) so repeated report requests for the same AOI do
not re-download from GEE.

Area guard: an AOI union larger than ``MAX_HEATMAP_AOI_HA`` (20000 ha)
raises ``ML_AOI_TOO_LARGE`` (422) -- a heatmap ramp over a huge bounding
box is wasteful (multi-GB GeoTIFF downloads, very large PNGs), so the
caller is expected to shrink the AOI. This is deliberately looser than the
delineation limit (2000 ha) because heatmaps need no per-pixel model run.

Download caveat: for very large regions ``getDownloadURL`` may return a
dict of per-tile URLs (one per asset/chunk of a multi-file GeoTIFF zip)
instead of a single URL string. Only the first asset (sorted by key) is
downloaded in that case, so the raster may cover only part of the bbox --
see "Residual risks" in the task report. Single-raster ``.zip`` responses
containing one GeoTIFF are unwrapped in memory too.

All GEE/download failures raise ``MlCropError`` 503
``ML_GEE_UNAVAILABLE``; the report endpoint catches them and ships the
plain 2-page PDF instead (fail-soft).
"""
from __future__ import annotations

import copy
import hashlib
import io
import json
import logging
import os
import sys
import zipfile
from pathlib import Path
from typing import Any

import numpy as np

# A stale system PROJ_LIB makes rasterio/pyproj silently mis-transform;
# drop it before any lazy geospatial import (same guard as
# model_delineation.py / app.main).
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

    def _gee_cfg(project=None, season_start="2025-09-01", season_end="2026-04-30"):  # type: ignore[no-redef]
        return {
            "season_window": {"start": season_start, "end": season_end, "step_days": 10},
            "gee": {
                "project": project or os.environ.get("GEE_PROJECT")
                           or os.environ.get("EE_PROJECT_ID") or "job-portal-464909",
                "scale": 10, "chunk_size": 150, "workers": 4,
                "cloud_score_threshold": 0.60, "s1_orbit_pass": "DESCENDING",
            },
        }

log = logging.getLogger(__name__)

HEATMAP_INDICES = ["NDVI", "EVI", "NDMI", "NDRE", "SAVI", "GNDVI",
                   "VV", "VH", "VH_VV", "RVI"]
S2_INDICES = HEATMAP_INDICES[:6]
S1_BANDS = ["VV", "VH"]
MAX_HEATMAP_AOI_HA = 20000.0
_CACHE_MAX = 4
_HEATMAP_CACHE: dict[str, list[dict[str, Any]]] = {}

# Red -> orange -> yellow -> light green -> dark green ramp (stops at
# normalised 0 / 0.25 / 0.5 / 0.75 / 1).
_COLOR_STOPS = [
    (0.0, (165, 0, 38)),
    (0.25, (244, 109, 67)),
    (0.5, (254, 224, 139)),
    (0.75, (217, 239, 143)),
    (1.0, (26, 152, 80)),
]


# ---------------------------------------------------------------- pure helpers
def colormap_lut(n: int = 256) -> np.ndarray:
    """(n, 3) uint8 RGB look-up table interpolating ``_COLOR_STOPS``.

    Entry ``i`` corresponds to normalised value ``i / (n - 1)`` clipped by
    the caller; the first/last entries are exactly the end stops.
    """
    n = int(n)
    if n < 2:
        raise ValueError("colormap_lut needs n >= 2")
    xs = np.linspace(0.0, 1.0, n)
    stop_x = np.array([s[0] for s in _COLOR_STOPS], dtype=float)
    stop_rgb = np.array([s[1] for s in _COLOR_STOPS], dtype=float)
    lut = np.stack([np.interp(xs, stop_x, stop_rgb[:, c]) for c in range(3)], axis=1)
    return np.rint(np.clip(lut, 0.0, 255.0)).astype(np.uint8)


def normalize_index(values, mask) -> tuple[np.ndarray, float, float, float]:
    """Normalise ``values`` inside ``mask`` to 0..1 by 2nd/98th percentiles.

    Returns ``(normalised, vmin, vmax, mean)`` where ``normalised`` is a
    float32 array of the same shape (0 outside the mask and on
    non-finite pixels), ``vmin``/``vmax`` are the 2nd/98th percentiles of
    the finite in-mask values, and ``mean`` is their mean. When there are
    no finite in-mask values (or vmin == vmax) the normalised array is all
    zeros and the stats are the constant/zero value.
    """
    arr = np.asarray(values, dtype=np.float64)
    m = np.asarray(mask, dtype=bool)
    if arr.shape != m.shape:
        raise ValueError(f"values and mask shapes differ: {arr.shape} vs {m.shape}")
    out = np.zeros(arr.shape, dtype=np.float32)
    valid = m & np.isfinite(arr)
    if not valid.any():
        return out, 0.0, 0.0, 0.0
    vals = arr[valid]
    vmin, vmax = (float(v) for v in np.percentile(vals, [2, 98]))
    mean = float(vals.mean())
    if vmax > vmin:
        out[valid] = np.clip((vals - vmin) / (vmax - vmin), 0.0, 1.0).astype(np.float32)
    return out, vmin, vmax, mean


# --------------------------------------------------------------------- AOI
def _utm_crs_for_lonlat(lon: float, lat: float) -> str:
    zone = int(np.floor((float(lon) + 180.0) / 6.0)) + 1
    zone = max(1, min(60, zone))
    return f"EPSG:{32600 + zone if lat >= 0 else 32700 + zone}"


def _transform_geoms(geoms, src_crs, dst_crs) -> list:
    if src_crs is None or dst_crs is None or str(src_crs) == str(dst_crs):
        return list(geoms)
    from pyproj import Transformer
    from shapely.ops import transform as shp_transform

    tr = Transformer.from_crs(src_crs, dst_crs, always_xy=True)
    return [shp_transform(lambda x, y: tr.transform(x, y), g) for g in geoms]


def _transform_geom_to_crs(geom, crs):
    """Shapely geom in EPSG:4326 -> raster CRS (no-op for geographic CRS)."""
    if crs is None:
        return geom
    crs_str = str(crs)
    if crs_str.upper().replace(" ", "") in ("EPSG:4326", "OGC:CRS84", "CRS84", "WGS84"):
        return geom
    return _transform_geoms([geom], "EPSG:4326", crs_str)[0]


def _parse_aoi(geojson: dict) -> tuple[Any, list, float]:
    """(union geom in EPSG:4326, per-feature geoms, union area ha).

    Raises ``MlCropError`` 422 ``ML_BAD_GEOJSON`` on unusable input and
    422 ``ML_AOI_TOO_LARGE`` when the union exceeds 20000 ha.
    """
    from shapely.geometry import shape
    from shapely.ops import unary_union

    if not isinstance(geojson, dict):
        raise MlCropError(422, "ML_BAD_GEOJSON", "Heatmap AOI must be a GeoJSON object.")
    data = geojson.get("geojson") if isinstance(geojson.get("geojson"), dict) else geojson
    gtype = data.get("type")
    geoms = []
    try:
        if gtype == "FeatureCollection":
            feats = data.get("features") or []
            if not feats:
                raise MlCropError(422, "ML_BAD_GEOJSON", "Heatmap AOI GeoJSON has no features.")
            for f in feats:
                g = (f or {}).get("geometry") if isinstance(f, dict) else None
                if g:
                    geoms.append(shape(g))
        elif gtype == "Feature":
            geoms.append(shape(data.get("geometry")))
        elif gtype in ("Polygon", "MultiPolygon"):
            geoms.append(shape(data))
        else:
            raise MlCropError(422, "ML_BAD_GEOJSON",
                              f"Unsupported heatmap AOI GeoJSON type {gtype!r}.")
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(422, "ML_BAD_GEOJSON",
                          f"Could not read heatmap AOI GeoJSON: {exc}") from exc
    geoms = [g for g in geoms if g is not None and not g.is_empty]
    if not geoms:
        raise MlCropError(422, "ML_BAD_GEOJSON", "Heatmap AOI GeoJSON has no usable geometry.")
    geom4326 = unary_union(geoms).buffer(0)
    if geom4326.is_empty:
        raise MlCropError(422, "ML_BAD_GEOJSON", "Heatmap AOI geometry is empty/invalid.")
    c = geom4326.centroid
    utm_crs = _utm_crs_for_lonlat(float(c.x), float(c.y))
    geom_utm = _transform_geoms([geom4326], "EPSG:4326", utm_crs)[0]
    area_ha = float(geom_utm.area) / 10000.0
    if area_ha > MAX_HEATMAP_AOI_HA:
        raise MlCropError(
            422, "ML_AOI_TOO_LARGE",
            f"AOI is {area_ha:.0f} ha; the heatmap limit is {MAX_HEATMAP_AOI_HA:.0f} ha.",
            "Draw a smaller AOI (<=20000 ha); a heatmap over a huge bbox is wasteful.")
    return geom4326, geoms, area_ha


# ------------------------------------------------------------------ GEE I/O
def _fetch_bytes(url: str) -> bytes:
    try:
        import requests  # type: ignore
    except ImportError:
        import urllib.request
        with urllib.request.urlopen(url, timeout=300) as r:  # noqa: S310
            return r.read()
    resp = requests.get(url, timeout=300)
    resp.raise_for_status()
    return resp.content


def _read_geotiff_bands(content: bytes, expected: list[str]):
    """GeoTIFF (or zip-in-memory containing one) -> ({band: array}, transform, crs).

    Band names come from the raster descriptions when present (GEE writes
    the selected band names); otherwise bands are taken positionally in
    ``expected`` order (the order passed to ``select`` on the GEE side).
    A zip holding several GeoTIFFs contributes only its first file
    (sorted) -- see the module docstring's download caveat.
    """
    import rasterio

    tif_bytes = content
    if zipfile.is_zipfile(io.BytesIO(content)):
        with zipfile.ZipFile(io.BytesIO(content)) as zf:
            names = sorted(
                n for n in zf.namelist()
                if n.lower().endswith((".tif", ".tiff")) and not n.endswith("/"))
            if not names:
                raise ValueError("downloaded zip contained no GeoTIFF")
            tif_bytes = zf.read(names[0])

    with rasterio.open(io.BytesIO(tif_bytes)) as ds:
        arr = ds.read().astype(np.float32)
        descriptions = [(d or "").strip() for d in (ds.descriptions or [])]
        nodata = ds.nodata
        transform, crs, count = ds.transform, ds.crs, int(ds.count)

    if arr.ndim != 3 or arr.shape[0] != count:
        raise ValueError(f"unexpected raster shape {arr.shape}")
    bands: dict[str, np.ndarray] = {}
    if any(name in expected for name in descriptions):
        for i, name in enumerate(descriptions):
            if name in expected and name not in bands:
                bands[name] = arr[i]
        missing = [b for b in expected if b not in bands]
        if missing:
            raise ValueError(f"downloaded raster is missing bands {missing}")
    else:
        if count < len(expected):
            raise ValueError(f"downloaded raster has {count} bands, expected >= {len(expected)}")
        bands = {name: arr[i] for i, name in enumerate(expected)}

    if nodata is not None and np.isfinite(float(nodata)):
        bands = {k: np.where(v == float(nodata), np.nan, v).astype(np.float32)
                 for k, v in bands.items()}
    return bands, transform, crs


def _download_bands(img, region, expected: list[str]):
    """``img.getDownloadURL`` -> ({band: array}, transform, crs).

    Dict-URL responses (multi-file downloads for large bboxes) download
    only the first asset (sorted by key) -- documented limitation.
    """
    url = img.getDownloadURL({"scale": 10, "format": "GEO_TIFF", "region": region})
    if isinstance(url, dict):
        if not url:
            raise ValueError("GEE returned an empty download URL dict")
        first_key = sorted(url.keys(), key=str)[0]
        log.warning("GEE returned a multi-asset download (%d parts); "
                    "using only the first asset (%s)", len(url), first_key)
        url = url[first_key]
    if not isinstance(url, str) or not url:
        raise ValueError("GEE returned no download URL")
    return _read_geotiff_bands(_fetch_bytes(url), list(expected))


# ------------------------------------------------------------------ rendering
def _rasterize_mask(aoi_geom4326, transform, crs, shape) -> np.ndarray:
    from rasterio.features import rasterize

    geom_src = _transform_geom_to_crs(aoi_geom4326, crs)
    return rasterize([(geom_src, 1)], out_shape=shape, transform=transform,
                     fill=0, dtype="uint8").astype(bool)


def _exterior_rings(geom):
    if geom is None or geom.is_empty:
        return
    if geom.geom_type == "Polygon":
        yield geom.exterior
    else:
        for part in getattr(geom, "geoms", []) or []:
            yield from _exterior_rings(part)


def _draw_colorbar(draw, size, lut: np.ndarray, vmin: float, vmax: float) -> None:
    """Vertical gradient bar (14px) inside the right edge + min/max labels."""
    w, h = int(size[0]), int(size[1])
    if w < 20 or h < 20:
        return
    bar_w, margin = (22 if w >= 600 else 14), 8
    x0, x1 = w - margin - bar_w, w - margin
    bar_h = max(20, min(h - 2 * margin, int(round(h * 0.6))))
    y0 = (h - bar_h) // 2
    y1 = y0 + bar_h
    for y in range(y0, y1):
        t = 1.0 - (y - y0) / max(1, (y1 - y0 - 1))  # top = vmax
        rgb = lut[int(round(float(np.clip(t, 0.0, 1.0)) * 255.0))]
        draw.line([(x0, y), (x1 - 1, y)], fill=(int(rgb[0]), int(rgb[1]), int(rgb[2]), 255))
    draw.rectangle([x0, y0, x1 - 1, y1 - 1], outline=(0, 0, 0, 255))
    for text, ty_edge in ((f"{vmax:.3f}", y0), (f"{vmin:.3f}", y1)):
        try:
            bbox = draw.textbbox((0, 0), text)
            tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        except Exception:
            tw, th = 6 * len(text), 10
        tx = x0 - tw - 4
        if tx < 2:
            tx = 2
        ty = int(ty_edge if text == f"{vmax:.3f}" else ty_edge - th)
        ty = max(0, min(ty, h - th - 1))
        draw.rectangle([tx - 1, ty - 1, tx + tw, ty + th], fill=(255, 255, 255, 200))
        draw.text((tx, ty), text, fill=(0, 0, 0, 255))


def _render_heatmap(values, mask, transform, crs, feature_geoms, aoi_geom4326):
    """One index array -> (PNG bytes, vmin, vmax, mean)."""
    from PIL import Image, ImageDraw

    values = np.asarray(values, dtype=np.float32)
    normalized, vmin, vmax, mean = normalize_index(values, mask)
    lut = colormap_lut(256)
    idx = np.clip(np.rint(normalized * 255.0), 0, 255).astype(np.uint8)
    rgba = np.zeros((*values.shape, 4), dtype=np.uint8)
    rgba[..., :3] = lut[idx]
    valid = np.asarray(mask, dtype=bool) & np.isfinite(values)
    rgba[..., 3] = np.where(valid, 235, 0).astype(np.uint8)

    img = Image.fromarray(rgba, mode="RGBA")
    # Upscale small rasters for print legibility (borders/colorbar drawn after).
    render_scale = max(1.0, 900.0 / max(1, img.width)) if img.width < 900 else 1.0
    if render_scale > 1.0:
        img = img.resize((round(img.width * render_scale), round(img.height * render_scale)),
                         Image.BILINEAR)
    draw = ImageDraw.Draw(img, "RGBA")
    inv = ~transform

    def draw_geom(geom, outline, width):
        geom_src = _transform_geom_to_crs(geom, crs)
        for ring in _exterior_rings(geom_src):
            pts = [((inv * (float(x), float(y)))[0] * render_scale,
                    (inv * (float(x), float(y)))[1] * render_scale) for x, y in ring.coords]
            if len(pts) >= 2:
                try:
                    draw.line(pts, fill=outline, width=width, joint="curve")
                except TypeError:
                    draw.line(pts, fill=outline, width=width)

    feature_width = max(2, min(6, round(2 * render_scale)))
    aoi_width = max(3, min(8, round(3 * render_scale)))
    for fg in feature_geoms:
        draw_geom(fg, (30, 30, 30, 160), feature_width)
    draw_geom(aoi_geom4326, (0, 0, 0, 255), aoi_width)
    _draw_colorbar(draw, img.size, lut, vmin, vmax)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue(), float(vmin), float(vmax), float(mean)


# --------------------------------------------------------------------- main
def heatmap_pngs(geojson: dict, season_start: str, season_end: str) -> list[dict]:
    """Season-median raster heatmaps for the polygons in ``geojson``.

    Returns ``[{"index", "png", "vmin", "vmax", "mean"}, ...]`` in
    ``HEATMAP_INDICES`` order. Results are cached (sha256 of canonical
    geojson + season, max 4 entries, oldest evicted). GEE/download
    failures raise ``MlCropError`` 503 ``ML_GEE_UNAVAILABLE``; bad/empty
    GeoJSON and oversized AOIs raise 422 (``ML_BAD_GEOJSON`` /
    ``ML_AOI_TOO_LARGE``).
    """
    season_start, season_end = str(season_start), str(season_end)
    canonical = json.dumps(
        {"geojson": geojson, "season": [season_start, season_end]},
        sort_keys=True, default=str)
    cache_key = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    cached = _HEATMAP_CACHE.get(cache_key)
    if cached is not None:
        return copy.deepcopy(cached)

    aoi_geom, feature_geoms, _area_ha = _parse_aoi(geojson)

    project_for_msg = None
    try:
        p = str(ML_DIR)
        if p not in sys.path:
            sys.path.insert(0, p)
        from croptype import gee_extract  # vendored

        import ee  # type: ignore

        cfg = _gee_cfg(None, season_start, season_end)
        gee_cfg = cfg.get("gee", {}) if isinstance(cfg, dict) else {}
        project = gee_cfg.get("project")
        cs_threshold = float(gee_cfg.get("cloud_score_threshold", 0.6))

        gee_extract.initialize(project)
        region = ee.Geometry(aoi_geom.__geo_interface__)

        s2_img = (gee_extract.s2_collection(region, season_start, season_end, cs_threshold)
                  .median().select(S2_INDICES).clip(region))
        s2_bands, s2_transform, s2_crs = _download_bands(s2_img, region, S2_INDICES)

        # s1_collection returns LINEAR power (vendored to_linear); the
        # dB / ratio / RVI derivations are done numpy-side below.
        s1_img = (gee_extract.s1_collection(region, season_start, season_end, "DESCENDING")
                  .mean().select(S1_BANDS).clip(region))
        s1_bands, s1_transform, s1_crs = _download_bands(s1_img, region, S1_BANDS)
        project_for_msg = project
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(
            503, "ML_GEE_UNAVAILABLE",
            "Earth Engine heatmap extraction failed (credentials/project?).",
            f"{type(exc).__name__}: {exc} | Authenticate earthengine-api "
            f"for project '{project_for_msg}'.") from exc

    try:
        rendered: dict[str, dict[str, Any]] = {}

        s2_mask = _rasterize_mask(
            aoi_geom, s2_transform, s2_crs, s2_bands[S2_INDICES[0]].shape)
        if not s2_mask.any():
            raise MlCropError(503, "ML_GEE_UNAVAILABLE",
                              "Sentinel-2 heatmap raster has no pixels inside the AOI.")
        for name in S2_INDICES:
            png, vmin, vmax, mean = _render_heatmap(
                s2_bands[name], s2_mask, s2_transform, s2_crs, feature_geoms, aoi_geom)
            rendered[name] = {"index": name, "png": png,
                              "vmin": round(vmin, 3), "vmax": round(vmax, 3), "mean": mean}

        vv_lin = np.asarray(s1_bands["VV"], dtype=np.float64)
        vh_lin = np.asarray(s1_bands["VH"], dtype=np.float64)
        with np.errstate(divide="ignore", invalid="ignore"):
            vv_db = np.where(vv_lin > 0, 10.0 * np.log10(np.where(vv_lin > 0, vv_lin, 1.0)), np.nan)
            vh_db = np.where(vh_lin > 0, 10.0 * np.log10(np.where(vh_lin > 0, vh_lin, 1.0)), np.nan)
            vh_vv = vh_db - vv_db
            denom = vv_lin + vh_lin
            rvi = np.where(denom > 0, 4.0 * vh_lin / np.where(denom > 0, denom, 1.0), np.nan)
        s1_derived = {"VV": vv_db, "VH": vh_db, "VH_VV": vh_vv, "RVI": rvi}

        s1_mask = _rasterize_mask(aoi_geom, s1_transform, s1_crs, vv_lin.shape)
        if not s1_mask.any():
            raise MlCropError(503, "ML_GEE_UNAVAILABLE",
                              "Sentinel-1 heatmap raster has no pixels inside the AOI.")
        for name in ("VV", "VH", "VH_VV", "RVI"):
            png, vmin, vmax, mean = _render_heatmap(
                s1_derived[name], s1_mask, s1_transform, s1_crs, feature_geoms, aoi_geom)
            rendered[name] = {"index": name, "png": png,
                              "vmin": round(vmin, 3), "vmax": round(vmax, 3), "mean": mean}
    except MlCropError:
        raise
    except Exception as exc:
        raise MlCropError(503, "ML_GEE_UNAVAILABLE",
                          "Earth Engine heatmap rendering failed.",
                          f"{type(exc).__name__}: {exc}") from exc

    results = [rendered[name] for name in HEATMAP_INDICES]
    _HEATMAP_CACHE[cache_key] = copy.deepcopy(results)
    while len(_HEATMAP_CACHE) > _CACHE_MAX:
        _HEATMAP_CACHE.pop(next(iter(_HEATMAP_CACHE)))
    return results
