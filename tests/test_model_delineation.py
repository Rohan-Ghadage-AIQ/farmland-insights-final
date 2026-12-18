"""Tests for model-based delineation (app/services/model_delineation.py).

No real 31 MB checkpoint load and no GEE: boundary_probability uses a
fake nn.Module, polygonize tests use a synthetic probability map, and
the endpoint test fakes delineation + the crop bundle + GEE extraction
(patterns from test_ml_crop_clusters.py).
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
import torch
from fastapi.testclient import TestClient
from rasterio.transform import Affine

from app.main import app
from app.services import ml_crop_service as service
from app.services import model_delineation as md

AUTH = {"Authorization": "Bearer valid-test-token"}


def test_segment_probability_splits_mega_component() -> None:
    # Two dark interiors joined by a low-probability corridor form ONE connected
    # component at threshold 0.3; distance-peak splitting must still separate them.
    prob = np.full((120, 120), 0.9, dtype=np.float32)
    prob[10:70, 10:50] = 0.1
    prob[10:70, 70:110] = 0.1
    prob[35:45, 50:70] = 0.1  # corridor leak between interiors
    mask = np.ones(prob.shape, dtype=bool)
    labels = md.segment_probability(prob, mask, threshold=0.3, min_area_px=50)
    ids = np.unique(labels[labels > 0])
    assert len(ids) >= 2
    # Left and right interiors end up in different labels.
    assert labels[15, 15] != labels[15, 105]
PHENOLOGY = ["ph_ndvi_max", "ph_ndvi_min", "ph_ndvi_amp", "ph_t_peak", "ph_ndvi_auc",
             "ph_greenup_rate", "ph_senescence_rate", "ph_t_greenup", "ph_t_senescence",
             "ph_season_len", "ph_vh_mean", "ph_vh_std"]
FIELD_COLS = [f"{f}_t{t:02d}" for f in service.FEATURES for t in range(24)] + PHENOLOGY


class FakeFieldModel:
    def predict_proba(self, frame):
        ndvi = frame[[c for c in frame.columns if c.startswith("NDVI_t")]].to_numpy(dtype=float)
        out = np.full((len(frame), len(service.CLASSES_FALLBACK)), 0.05)
        wheat = service.CLASSES_FALLBACK.index("Wheat")
        gram = service.CLASSES_FALLBACK.index("Gram")
        high = np.nanmean(ndvi, axis=1) > 0.5
        out[high, wheat] = 0.9
        out[~high, gram] = 0.9
        return out / out.sum(axis=1, keepdims=True)


@pytest.fixture()
def fake_bundle(monkeypatch: pytest.MonkeyPatch):
    bundle = {
        "field_model": FakeFieldModel(),
        "field_cols": FIELD_COLS,
        "cnn": None, "pxgb": None,
        "classes": list(service.CLASSES_FALLBACK),
        "pixel_bands": list(service.PIXEL_BANDS),
        "metrics": {},
    }
    monkeypatch.setattr(service, "_bundle", bundle)
    monkeypatch.setattr(service, "_bundle_kind", "fake")
    monkeypatch.setattr(service, "load_bundle", lambda: bundle)
    return bundle


@pytest.fixture(autouse=True)
def _clear_cluster_cache():
    cache = getattr(service, "_cluster_cache", None)
    if cache is not None:
        cache.clear()
    yield
    if cache is not None:
        cache.clear()


def _long_for(field_levels: dict[str, float]) -> pd.DataFrame:
    rows = []
    for fid, level in field_levels.items():
        for t in range(24):
            row: dict = {"field_id": fid, "sample_mode": "polygon", "t": t}
            for feat in service.FEATURES:
                if feat == "NDVI":
                    row[feat] = round(level + 0.05 * np.sin(t / 3), 4)
                elif feat in ("EVI", "NDMI", "NDRE", "SAVI", "GNDVI"):
                    row[feat] = round(max(0.05, level * 0.8 + 0.02 * np.sin(t / 4)), 4)
                elif feat == "VV":
                    row[feat] = -12.0
                elif feat == "VH":
                    row[feat] = -18.0
                elif feat in ("VH_VV", "RVI"):
                    row[feat] = 0.5
                else:
                    row[feat] = 0.1
            rows.append(row)
    return pd.DataFrame(rows)


def _fake_gee(samples, cfg, include_pixels=True):
    levels = {}
    for fid in samples["field_id"].astype(str).tolist():
        digits = "".join(ch for ch in str(fid) if ch.isdigit())
        num = int(digits) if digits else 6
        levels[str(fid)] = 0.8 if num <= 3 else 0.2
    return _long_for(levels), None


class FakeBoundaryModel(torch.nn.Module):
    """Records input shapes; returns zero logits (-> 0.5 probability)."""

    def __init__(self):
        super().__init__()
        self.seen_shapes: list[tuple] = []

    def forward(self, x):
        self.seen_shapes.append(tuple(x.shape))
        return torch.zeros(x.shape[0], 1, x.shape[2], x.shape[3])


# ------------------------------------------------------------------ synthetic
def _synthetic_prob() -> tuple[np.ndarray, Affine, list[tuple[int, int, int, int]]]:
    prob = np.full((120, 170), 0.05, dtype=np.float32)
    rects = [(10, 50, 10, 70), (10, 50, 90, 150), (70, 110, 40, 120)]  # (y0,y1,x0,x1)
    for y0, y1, x0, x1 in rects:
        prob[y0:y0 + 3, x0:x1] = 0.95
        prob[y1 - 3:y1, x0:x1] = 0.95
        prob[y0:y1, x0:x0 + 3] = 0.95
        prob[y0:y1, x1 - 3:x1] = 0.95
    transform = Affine(10, 0, 500000, 0, -10, 2500000)
    return prob, transform, rects


def test_polygons_from_boundary_core_two_rectangles() -> None:
    prob, transform, rects = _synthetic_prob()
    mask = np.ones(prob.shape, dtype=bool)
    polys = md.polygons_from_boundary_core(prob, transform, mask, threshold=0.5, min_area_ha=0.1)
    assert len(polys) >= 2
    # Each known rectangle should have a matching polygon of roughly its area
    # (watershed assigns the bright border ring to the adjacent seed).
    for y0, y1, x0, x1 in rects[:2]:
        expected_area = (y1 - y0) * (x1 - x0) * 100.0
        match = [p for p in polys if abs(p.area - expected_area) / expected_area < 0.25]
        assert match, f"no polygon approx rect {(y0, y1, x0, x1)} (areas={[p.area for p in polys]})"


def test_polygons_from_boundary_wgs84_wrapper() -> None:
    from shapely.geometry import box

    prob, transform, _rects = _synthetic_prob()
    # Raster extent in UTM (EPSG:32643): x 500000..501700, y 2498800..2500000
    aoi_utm = box(500000, 2498800, 501700, 2500000)
    polys = md.polygons_from_boundary(prob, transform, "EPSG:4326", aoi_utm,
                                      threshold=0.5, min_area_ha=0.1,
                                      raster_crs="EPSG:32643", utm_crs="EPSG:32643")
    assert len(polys) >= 2
    for p in polys:  # lon/lat ranges around Gujarat
        assert 60 < p.bounds[0] < 80 and 10 < p.bounds[1] < 30


# ------------------------------------------------------------------ inference
def test_boundary_probability_fake_model_padding_and_tiling(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeBoundaryModel()
    monkeypatch.setattr(md, "_load_model", lambda: fake)
    bands = np.random.default_rng(0).random((3, 100, 70), dtype=np.float32) * 0.4

    prob = md.boundary_probability(bands, norm="zscore")

    assert prob.shape == (100, 70)
    assert prob.dtype == np.float32
    assert float(prob.min()) >= 0.0 and float(prob.max()) <= 1.0
    assert np.allclose(prob, 0.5)  # sigmoid(0 logits)
    # Every model call saw a 256x256 tile (multiple of 32).
    assert fake.seen_shapes
    for shape in fake.seen_shapes:
        assert shape[0] == 1 and shape[1] == 3
        assert shape[2] % 32 == 0 and shape[3] % 32 == 0
        assert shape[2] == md.TILE and shape[3] == md.TILE


def test_boundary_probability_overlap_tiling(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeBoundaryModel()
    monkeypatch.setattr(md, "_load_model", lambda: fake)
    bands = np.full((3, 300, 280), 0.25, dtype=np.float32)

    prob = md.boundary_probability(bands, norm="(x-0.5)*2")

    assert prob.shape == (300, 280)
    assert np.allclose(prob, 0.5)
    assert len(fake.seen_shapes) > 1  # tiled with overlap, not a single call


def test_boundary_probability_bad_shape() -> None:
    with pytest.raises(service.MlCropError):
        md.boundary_probability(np.zeros((2, 10, 10), dtype=np.float32), norm="zscore", model=FakeBoundaryModel())


class TopLeftFakeModel(torch.nn.Module):
    """Position-sensitive fake: every output pixel is sigmoid(tile top-left).

    Different tile starts therefore give different averaged probabilities,
    so identical output under a 256-multiple origin shift can only happen
    when the tiling itself is identical.
    """

    def forward(self, x):
        # Constant logits = the tile's top-left pixel (sigmoid applied by
        # _run_tile, as for the real model).
        value = float(x[0, 0, 0, 0].detach().cpu())
        return torch.full((x.shape[0], 1, x.shape[2], x.shape[3]), value)


def test_tile_starts_global_grid_alignment() -> None:
    legacy = md._tile_starts(700)
    assert md._tile_starts(700, origin=None) == legacy
    # Shifting the origin by multiples of TILE (256) does not move any start.
    assert md._tile_starts(700, origin=256) == legacy
    assert md._tile_starts(700, origin=512) == legacy
    assert md._tile_starts(700, origin=-256) == legacy
    # Non-multiple origin: first start is the largest <= 0 value congruent
    # to -origin (mod 256); snapped starts then step by 192, with the
    # legacy clamped last tile (dim - tile) covering the tail.
    starts = md._tile_starts(700, origin=10)
    assert starts[0] == -10
    assert starts[0] % 256 == (-10) % 256
    assert starts[1] - starts[0] == 192
    assert starts[-1] == 700 - 256
    assert starts[0] <= 0 < starts[-1] + 256
    # Starts still cover [0, dim) for a range of origins/dims.
    for dim in (70, 256, 300, 700):
        for origin in (0, 1, 17, 255, 256, 1000):
            s = md._tile_starts(dim, origin=origin)
            assert s[0] <= 0
            assert min(s) <= 0 and max(s) + 256 >= dim


def test_boundary_probability_origin_multiple_of_256_identical(monkeypatch: pytest.MonkeyPatch) -> None:
    bands = np.random.default_rng(0).random((3, 300, 280)).astype(np.float32) * 0.4

    p0 = md.boundary_probability(bands, norm="zscore", model=TopLeftFakeModel(),
                                 origin_col=0, origin_row=0)
    p_shifted = md.boundary_probability(bands, norm="zscore", model=TopLeftFakeModel(),
                                        origin_col=256, origin_row=512)
    assert p_shifted.shape == p0.shape == (300, 280)
    assert np.array_equal(p_shifted, p0)

    # Non-multiple origins still run and keep the raster shape/range; the
    # shifted tiling changes the (position-sensitive) probabilities.
    p_odd = md.boundary_probability(bands, norm="zscore", model=TopLeftFakeModel(),
                                    origin_col=17, origin_row=29)
    assert p_odd.shape == (300, 280)
    assert float(p_odd.min()) >= 0.0 and float(p_odd.max()) <= 1.0
    assert not np.allclose(p_odd, p0)

    # Only one axis aligned: the other defaults to origin 0.
    p_col_only = md.boundary_probability(bands, norm="zscore", model=TopLeftFakeModel(),
                                         origin_col=256)
    assert p_col_only.shape == (300, 280)


# ------------------------------------------------------------------- endpoint
def _fake_farms_fc() -> dict:
    feats = []
    for i in range(6):
        lon, lat, h = 72.5 + i * 0.01, 22.9, 0.001
        ring = [[lon - h, lat - h], [lon + h, lat - h], [lon + h, lat + h],
                [lon - h, lat + h], [lon - h, lat - h]]
        feats.append({
            "type": "Feature",
            "properties": {"field_id": f"D{i + 1:06d}", "delineated": True},
            "geometry": {"type": "Polygon", "coordinates": [ring]},
        })
    return {"type": "FeatureCollection", "features": feats}


def test_delineate_identify_endpoint(fake_bundle, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(md, "delineate_geojson_model", lambda *a, **k: _fake_farms_fc())
    monkeypatch.setattr(service, "_gee_extract", _fake_gee)
    aoi = {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [[[72.4, 22.8], [72.6, 22.8], [72.6, 23.0], [72.4, 23.0], [72.4, 22.8]]]},
    }]}
    payload = {"geojson": aoi, "seasonStart": "2025-09-01", "seasonEnd": "2026-04-30",
               "includePixels": False, "targetFieldHa": 1.0, "topK": 3}
    with TestClient(app) as client:
        response = client.post("/api/v1/ml/delineate-identify", headers=AUTH, json=payload)
    assert response.status_code == 200, response.text
    data = response.json()
    assert set(data.keys()) == {"seasonWindow", "membersUsed", "modelKind",
                                "clusters", "predictions", "geojson"}
    assert sum(c["farms"] for c in data["clusters"]) == 6
    assert len(data["geojson"]["features"]) == 6
    for feat in data["geojson"]["features"]:
        props = feat["properties"]
        assert props["field_id"].startswith("D")
        assert props["delineated"] is True
        assert props["cluster"] is not None
        # cropColor is by the farm's OWN predicted crop (see cluster tests).
        assert props["cropColor"] == service.CROP_COLORS[props["crop"]]


def test_delineate_uses_tuned_window_for_default_season(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = {}

    def fake_delineate(aoi, start, end, target_field_ha=1.0, **kw):
        seen.update(start=start, end=end, target=target_field_ha)
        return _fake_farms_fc()

    monkeypatch.setattr(md, "delineate_geojson_model", fake_delineate)
    monkeypatch.setattr(service, "cluster_geojson", lambda farms, **kw: {"farms_fc": farms, "kw": kw})
    aoi = {"type": "FeatureCollection", "features": []}
    out = service.delineate_and_cluster(aoi, target_field_ha=2.0)
    assert seen == {"start": md.DEFAULT_SEASON_START, "end": md.DEFAULT_SEASON_END, "target": 2.0}
    assert out["farms_fc"]["features"]
    assert out["kw"]["season_start"] == service.CLUSTER_SEASON_START


def _big_aoi() -> dict:
    # ~0.2 deg square at lat 22.5 -> ~22 km x 22 km, far over 2000 ha.
    ring = [[72.0, 22.4], [72.2, 22.4], [72.2, 22.6], [72.0, 22.6], [72.0, 22.4]]
    return {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }]}


def test_area_guard_rejects_before_download(monkeypatch: pytest.MonkeyPatch) -> None:
    called: list = []

    def forbidden_download(*a, **k):
        called.append(1)
        raise AssertionError("download_rgb must not be called for oversized AOIs")

    monkeypatch.setattr(md, "download_rgb", forbidden_download)
    with pytest.raises(service.MlCropError) as excinfo:
        md.delineate_geojson_model(_big_aoi(), "2025-09-01", "2026-04-30")
    assert excinfo.value.status_code == 422
    assert excinfo.value.code == "ML_AOI_TOO_LARGE"
    assert called == []


def test_area_guard_endpoint_422(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden_download(*a, **k):
        raise AssertionError("download_rgb must not be called for oversized AOIs")

    monkeypatch.setattr(md, "download_rgb", forbidden_download)
    with TestClient(app) as client:
        response = client.post("/api/v1/ml/delineate-identify", headers=AUTH,
                               json={"geojson": _big_aoi()})
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "ML_AOI_TOO_LARGE"


def _square_aoi(lon0: float, lat0: float, d_deg: float) -> dict:
    ring = [[lon0, lat0], [lon0 + d_deg, lat0], [lon0 + d_deg, lat0 + d_deg],
            [lon0, lat0 + d_deg], [lon0, lat0]]
    return {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }]}


def _install_high_prob_boundary(monkeypatch: pytest.MonkeyPatch) -> None:
    """Mock download + boundary model with prob everywhere 0.9 (no seeds)."""
    transform = Affine(8.983152841195215e-05, 0, 74.5330, 0, -8.983152841195215e-05, 17.4890)

    def fake_download(aoi, start, end):
        bands = np.full((3, 30, 30), 0.25, dtype=np.float32)
        return bands, transform, "EPSG:4326"

    def fake_boundary(bands, norm=None, model=None, **_kw):
        # 0.9 >= threshold everywhere => no interior seeds => no segments.
        return np.full(bands.shape[1:], 0.9, dtype=np.float32)

    monkeypatch.setattr(md, "download_rgb", fake_download)
    monkeypatch.setattr(md, "boundary_probability", fake_boundary)


def test_tiny_aoi_fallback_returns_aoi_as_single_field(monkeypatch: pytest.MonkeyPatch) -> None:
    # ~0.0004 deg square at lat ~17.5 -> ~44 m x 44 m ~= 0.19 ha (like the
    # reported id_2/id_3/id_4 uploads): below/near the 0.15 ha minimum
    # field size, so no segment survives finalize. The AOI itself must be
    # returned as the single field instead of ML_NO_FIELDS_DELINEATED.
    _install_high_prob_boundary(monkeypatch)
    aoi = _square_aoi(74.53335, 17.48778, 0.0004)
    _g, geom_utm, _utm, area_ha = md._parse_aoi(aoi)
    assert 0.05 <= area_ha < 5.0

    fc = md.delineate_geojson_model(aoi, "2025-09-01", "2026-04-30")

    assert fc["type"] == "FeatureCollection"
    assert len(fc["features"]) == 1
    feat = fc["features"][0]
    assert feat["properties"] == {"field_id": "D000001", "delineated": True}
    from shapely.geometry import shape

    poly4326 = shape(feat["geometry"])
    (poly_utm,) = md._transform_geoms([poly4326], "EPSG:4326", "EPSG:32643")
    assert poly_utm.area == pytest.approx(float(geom_utm.area), rel=0.02)


def test_large_aoi_with_no_fields_still_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    # ~10 ha AOI (>= 5 ha) with no delineable fields keeps the 422.
    _install_high_prob_boundary(monkeypatch)
    aoi = _square_aoi(74.53335, 17.48778, 0.003)
    _g, _geom_utm, _utm, area_ha = md._parse_aoi(aoi)
    assert area_ha >= 5.0
    with pytest.raises(service.MlCropError) as excinfo:
        md.delineate_geojson_model(aoi, "2025-09-01", "2026-04-30")
    assert excinfo.value.status_code == 422
    assert excinfo.value.code == "ML_NO_FIELDS_DELINEATED"


# --------------------------------------------------------------- chosen spec
# Pinned from the 2026-12 input-spec sweep (see model_delineation docstring):
# RGB + peak-window median + zscore + x10/3 upscale to ~3 m + thr 0.3 reaches
# median IoU 0.49 on the 53-farm Dhandhuka AOI (native 10 m input: <= 0.11).
def test_chosen_delineation_defaults_pinned() -> None:
    assert md.DEFAULT_BANDS == ("B4", "B3", "B2")
    assert md.DEFAULT_NORM == "zscore"
    assert md.DEFAULT_THRESHOLD == 0.3
    assert md.RECT_MIN_FILL == 0.0
    assert md.RECT_OUTPUT_MODE == "none"
    assert md.DEFAULT_UPSCALE_FACTOR == pytest.approx(10.0 / 3.0)
    assert md.PEAK_WINDOW_START_DAYS_BEFORE_END == 105
    assert md.PEAK_WINDOW_END_DAYS_BEFORE_END == 74


def test_delineation_window_peak_relative_to_season_end() -> None:
    # Default Rabi season -> the tuned Jan15-Feb15 peak window.
    assert md._delineation_window("2025-09-01", "2026-04-30") == ("2026-01-15", "2026-02-15")
    # A season that is already exactly the peak window falls back to itself.
    assert md._delineation_window("2026-01-15", "2026-02-15") == ("2026-01-15", "2026-02-15")
    # Shorter season ending 2026-03-31: clamped into the season.
    assert md._delineation_window("2025-10-01", "2026-03-31") == ("2025-12-16", "2026-01-16")
    assert md._delineation_window("2026-01-01", "2026-03-31") == ("2026-01-01", "2026-01-16")


def test_upscale_bands_and_transform() -> None:
    bands = np.random.default_rng(0).random((3, 4, 5), dtype=np.float32)
    up = md._upscale_bands(bands, 3.0)
    assert up.shape == (3, 12, 15)
    assert up.dtype == np.float32
    same = md._upscale_bands(bands, 1.0)
    assert np.array_equal(same, bands)
    tr = Affine(10, 0, 500000, 0, -10, 2500000)
    scaled = md._scale_transform(tr, 3.0)
    assert scaled.a == pytest.approx(10 / 3) and scaled.e == pytest.approx(-10 / 3)
    assert scaled.c == 500000 and scaled.f == 2500000


def test_delineate_uses_peak_window_and_upscaled_grid(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict = {}
    transform = Affine(8.983152841195215e-05, 0, 72.0, 0, -8.983152841195215e-05, 22.5)

    def fake_download(aoi, start, end):
        seen.update(download=(start, end))
        bands = np.full((3, 30, 30), 0.25, dtype=np.float32)
        return bands, transform, "EPSG:4326"

    def fake_boundary(bands, norm=None, model=None, **kw):
        seen.update(bands_shape=tuple(bands.shape), norm=norm,
                    origin_col=kw.get("origin_col"), origin_row=kw.get("origin_row"))
        return np.zeros(bands.shape[1:], dtype=np.float32)

    monkeypatch.setattr(md, "download_rgb", fake_download)
    monkeypatch.setattr(md, "boundary_probability", fake_boundary)
    ring = [[72.0005, 22.4970], [72.0020, 22.4970], [72.0020, 22.4990],
            [72.0005, 22.4990], [72.0005, 22.4970]]
    aoi = {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }]}
    fc = md.delineate_geojson_model(aoi, "2025-09-01", "2026-04-30")
    # Downloads the peak window (not the full identification season)...
    assert seen["download"] == ("2026-01-15", "2026-02-15")
    # ...upscaled x10/3 to the ~3 m model grid, with the default norm.
    assert seen["bands_shape"] == (3, 100, 100)
    assert seen["norm"] == md.DEFAULT_NORM
    # Global-grid origins derived from the UPSCALED transform (a/e divided
    # by the x10/3 upscale factor; c/f unchanged).
    assert seen["origin_col"] == round(72.0 / abs(transform.a / md.DEFAULT_UPSCALE_FACTOR))
    assert seen["origin_row"] == round(22.5 / abs(transform.e / md.DEFAULT_UPSCALE_FACTOR))
    assert fc["type"] == "FeatureCollection"
    assert len(fc["features"]) >= 1


# --------------------------------------------------------------- rectangles
def _rectangularity(poly: float) -> float:
    mrr = poly.minimum_rotated_rectangle
    return float(poly.area) / float(mrr.area) if float(mrr.area) > 0 else 0.0


def test_rectangularize_area_vector_same_area_exact_rectangle() -> None:
    from shapely.geometry import Polygon

    # L-shaped parcel: fill vs its bounding rectangle is well below 1.
    lshape = Polygon([(0, 0), (100, 0), (100, 40), (40, 40), (40, 100), (0, 100)])
    assert _rectangularity(lshape) < 0.9
    (rect,) = md._rectangularize_polygons([lshape], mode="area-vector")
    assert rect.area == pytest.approx(lshape.area)
    assert _rectangularity(rect) == pytest.approx(1.0)


def test_rectangularize_min_fill_gate_none_and_bad_mode() -> None:
    from shapely.geometry import Polygon

    lshape = Polygon([(0, 0), (100, 0), (100, 40), (40, 40), (40, 100), (0, 100)])
    (kept,) = md._rectangularize_polygons([lshape], min_fill=0.95)
    assert list(kept.exterior.coords) == list(lshape.exterior.coords)
    (none_kept,) = md._rectangularize_polygons([lshape], mode="none")
    assert list(none_kept.exterior.coords) == list(lshape.exterior.coords)
    with pytest.raises(service.MlCropError):
        md._rectangularize_polygons([lshape], mode="bogus")
    with pytest.raises(service.MlCropError):
        md._rectangularize_polygons([lshape], min_fill=1.5)


def test_delineate_geojson_model_outputs_rectangles(monkeypatch: pytest.MonkeyPatch) -> None:
    """End-to-end (mocked download + boundary model): interior output
    parcels are rectangles; only AOI-boundary-clipped parcels may differ."""
    from pyproj import Transformer
    from shapely.geometry import shape

    # 36x48 px at 10 m in UTM 43 -> upscaled 120x160 at 3 m in delineate.
    transform = Affine(10, 0, 500000, 0, -10, 2500000)

    def fake_download(aoi, start, end):
        bands = np.full((3, 36, 48), 0.25, dtype=np.float32)
        return bands, transform, "EPSG:32643"

    def fake_boundary(bands, norm=None, model=None, **_kw):
        assert bands.shape == (3, 120, 160)
        prob = np.full((120, 160), 0.9, dtype=np.float32)
        prob[15:55, 15:65] = 0.05    # field A
        prob[15:55, 95:145] = 0.05   # field B
        prob[75:115, 15:70] = 0.05   # field C block...
        prob[75:95, 15:40] = 0.9     # ...with a notch -> L-shaped interior
        prob[75:115, 95:145] = 0.05  # field D
        return prob

    monkeypatch.setattr(md, "download_rgb", fake_download)
    monkeypatch.setattr(md, "boundary_probability", fake_boundary)
    to4326 = Transformer.from_crs("EPSG:32643", "EPSG:4326", always_xy=True)
    corners_utm = [(500000, 2499640), (500480, 2499640), (500480, 2500000), (500000, 2500000)]
    ring = [list(to4326.transform(x, y)) for x, y in corners_utm]
    ring.append(list(ring[0]))
    aoi = {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }]}

    fc = md.delineate_geojson_model(
        aoi, "2025-09-01", "2026-04-30", rect_output="area-vector")
    assert len(fc["features"]) >= 1

    polys4326 = [shape(f["geometry"]) for f in fc["features"]]
    polys_utm = md._transform_geoms(polys4326, "EPSG:4326", "EPSG:32643")
    _g4326, geom_utm, _utm, _area_ha = md._parse_aoi(aoi)
    min_area_m2 = 0.15 * 10000.0  # delineate default: max(0.1, 0.15*1.0) ha
    interior = [p for p in polys_utm
                if float(p.area) >= min_area_m2 and geom_utm.boundary.distance(p) > 5.0]
    assert interior, "expected at least one interior (non-AOI-boundary) parcel"
    for p in interior:
        assert _rectangularity(p) >= 0.95, f"interior parcel not rectangular: {_rectangularity(p):.3f}"
