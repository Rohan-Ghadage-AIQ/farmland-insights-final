"""Tests for multi-farm clustering (/ml/cluster-geojson, /ml/sample-farms).

No real model load and no Google Earth Engine: the bundle is faked (pattern
from test_ml_crop.py) and the GEE extraction helper is monkeypatched to
return a synthetic long signature table.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import ml_crop_service as service

AUTH = {"Authorization": "Bearer valid-test-token"}
PHENOLOGY = ["ph_ndvi_max", "ph_ndvi_min", "ph_ndvi_amp", "ph_t_peak", "ph_ndvi_auc",
             "ph_greenup_rate", "ph_senescence_rate", "ph_t_greenup", "ph_t_senescence",
             "ph_season_len", "ph_vh_mean", "ph_vh_std"]
FIELD_COLS = [f"{f}_t{t:02d}" for f in service.FEATURES for t in range(24)] + PHENOLOGY


class FakeFieldModel:
    """predict_proba stub: favours Wheat when mean NDVI is high, else Gram."""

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


def _feature(fid: str, lon: float, lat: float) -> dict:
    h = 0.001
    ring = [[lon - h, lat - h], [lon + h, lat - h], [lon + h, lat + h],
            [lon - h, lat + h], [lon - h, lat - h]]
    return {"type": "Feature", "properties": {"field_id": fid},
            "geometry": {"type": "Polygon", "coordinates": [ring]}}


def _six_farms() -> dict:
    feats = [_feature(f"F{i + 1}", 72.5 + i * 0.01, 22.9) for i in range(6)]
    return {"type": "FeatureCollection", "features": feats}


def _install_fake_gee(monkeypatch: pytest.MonkeyPatch, counter: list | None = None) -> None:
    def fake_gee(samples, cfg, include_pixels=True):
        if counter is not None:
            counter.append(1)
        levels = {}
        for fid in samples["field_id"].astype(str).tolist():
            num = int(str(fid).rstrip("F")[-1]) if str(fid)[1:].isdigit() else 6
            levels[str(fid)] = 0.8 if num <= 3 else 0.2
        return _long_for(levels), None

    monkeypatch.setattr(service, "_gee_extract", fake_gee)


# --------------------------------------------------------------------- unit
def test_cluster_signatures_labels_majority_crop_and_colors() -> None:
    classes = ["Wheat", "Gram", "Onion"]
    # Three well-separated signature groups, three farms each.
    sig = np.array([
        [0.0, 0.0, 0.0, 0.0], [0.1, 0.0, 0.0, 0.0], [0.0, 0.1, 0.0, 0.0],          # Wheat
        [10.0, 0.0, 0.0, 0.0], [10.1, 0.0, 0.0, 0.0], [10.0, 0.1, 0.0, 0.0],        # Gram
        [0.0, 10.0, 0.0, 0.0], [0.1, 10.0, 0.0, 0.0], [0.0, 10.1, 0.0, 0.0],        # Onion
    ])
    probs = np.full((9, 3), 0.05)
    probs[0:3, 0] = 0.9
    probs[3:6, 1] = 0.9
    probs[6:9, 2] = 0.9
    probs = probs / probs.sum(axis=1, keepdims=True)
    areas = np.array([1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 3.0, 3.0, 3.0])

    labels, infos = service._cluster_signatures(sig, probs, classes, areas=areas)

    assert len(infos) == 3
    # Within-group farms share a label; across groups labels differ.
    assert labels[0] == labels[1] == labels[2]
    assert labels[3] == labels[4] == labels[5]
    assert labels[6] == labels[7] == labels[8]
    assert len({int(labels[0]), int(labels[3]), int(labels[6])}) == 3
    # Sorted by farm count desc, labelled A,B,C with distinct palette colours.
    farms = [info["farms"] for info in infos]
    assert farms == sorted(farms, reverse=True)
    assert [info["id"] for info in infos] == ["A", "B", "C"]
    assert [info["color"] for info in infos] == service.CLUSTER_PALETTE[:3]
    assert len({info["color"] for info in infos}) == 3
    # Majority crop per cluster = the crop its farms were predicted as.
    expected_members = {"Wheat": {0, 1, 2}, "Gram": {3, 4, 5}, "Onion": {6, 7, 8}}
    assert {info["crop"] for info in infos} == set(classes)
    for info in infos:
        assert set(info["members"]) == expected_members[info["crop"]]
        assert info["agreementShare"] == pytest.approx(1.0)
        assert info["meanConfidence"] == pytest.approx(0.9 / 1.0, abs=0.01)
        assert int(labels[info["members"][0]]) == info["label_index"]
    by_crop = {info["crop"]: info for info in infos}
    assert by_crop["Wheat"]["areaHa"] == pytest.approx(3.0)
    assert by_crop["Gram"]["areaHa"] == pytest.approx(6.0)
    assert by_crop["Onion"]["areaHa"] == pytest.approx(9.0)


def test_cluster_signatures_single_farm() -> None:
    labels, infos = service._cluster_signatures(
        np.array([[1.0, 2.0]]), np.array([[0.2, 0.8]]), ["Wheat", "Gram"])
    assert labels.tolist() == [0]
    assert len(infos) == 1
    assert infos[0]["id"] == "A"
    assert infos[0]["crop"] == "Gram"
    assert infos[0]["farms"] == 1
    assert infos[0]["agreementShare"] == pytest.approx(1.0)
    assert infos[0]["meanConfidence"] == pytest.approx(0.8)


def test_cluster_signatures_covers_every_qualifying_crop() -> None:
    # 6 crops, 10 farms each (well above the qualifying threshold
    # max(3, ceil(0.01 * 60)) = 3). Signatures
    # form 3 close pairs far apart from each other, so silhouette prefers
    # k=3 (each pair merged, one crop of each pair unnamed by mean-probability
    # tie-break) and the coverage loop must split each merged cluster until
    # every qualifying crop names a cluster.
    classes = ["Wheat", "Gram", "Cotton", "Sorghum", "Onion", "Maize"]
    # Three close pairs (0/0.4, 10/10.4, 20/20.4) along the signature axis,
    # repeated across features so StandardScaler cannot amplify the small
    # within-pair separation into its own dominant dimension.
    positions = np.array([0.0, 0.4, 10.0, 10.4, 20.0, 20.4])
    centers = np.repeat(positions[:, None], 4, axis=1)
    rng = np.random.default_rng(42)
    per_crop = 10
    sig = np.vstack([
        center + rng.normal(0.0, 0.05, size=(per_crop, center.size))
        for center in centers
    ])
    probs = np.full((len(classes) * per_crop, len(classes)), 0.02)
    for crop_idx in range(len(classes)):
        probs[crop_idx * per_crop:(crop_idx + 1) * per_crop, crop_idx] = 0.9
    probs = probs / probs.sum(axis=1, keepdims=True)

    labels, infos = service._cluster_signatures(
        sig, probs, classes, areas=np.ones(len(sig)))

    # Every qualifying crop (10 farms each) appears as a cluster crop, and
    # there are at least as many clusters as qualifying crops.
    assert {info["crop"] for info in infos} >= set(classes)
    assert len(infos) >= len(classes)
    assert len(infos) <= 14
    assert len(service.CLUSTER_PALETTE) == 14
    assert len(set(service.CLUSTER_PALETTE)) == 14
    # Labels/infos stay consistent after any coverage splits.
    assert [info["color"] for info in infos] == service.CLUSTER_PALETTE[:len(infos)]
    assert sorted(m for info in infos for m in info["members"]) == list(range(len(sig)))
    for info in infos:
        assert int(labels[info["members"][0]]) == info["label_index"]


def test_cluster_signatures_rare_crop_with_3_of_100_farms_is_named() -> None:
    # At n=100 the qualifying threshold is max(3, ceil(0.01 * 100)) = 3, so a
    # crop predicted for only 3 farms (3%, and >= 3) now qualifies -- under the
    # old max(5, ceil(0.02 * n)) = 5 threshold it did not. Sorghum sits 0.4
    # from Wheat along every signature feature (a close pair far from Gram at
    # 10 and Cotton at 20), so silhouette prefers merging the pair under
    # Wheat; the coverage loop must split that cluster to name Sorghum.
    classes = ["Wheat", "Sorghum", "Gram", "Cotton"]
    counts = [47, 3, 25, 25]  # sums to 100; Sorghum is the rare crop
    positions = np.array([0.0, 0.4, 10.0, 20.0])
    centers = np.repeat(positions[:, None], 4, axis=1)
    rng = np.random.default_rng(42)
    sig = np.vstack([
        center + rng.normal(0.0, 0.05, size=(count, center.size))
        for center, count in zip(centers, counts)
    ])
    assert len(sig) == 100
    probs = np.full((len(sig), len(classes)), 0.02)
    start = 0
    for crop_idx, count in enumerate(counts):
        probs[start:start + count, crop_idx] = 0.9
        start += count
    probs = probs / probs.sum(axis=1, keepdims=True)

    labels, infos = service._cluster_signatures(
        sig, probs, classes, areas=np.ones(len(sig)))

    by_crop = {info["crop"]: info for info in infos}
    assert "Sorghum" in by_crop
    # The rare crop's named cluster holds exactly its 3 predicted farms
    # (rows 47..49), and every farm is in exactly one cluster.
    assert by_crop["Sorghum"]["farms"] == 3
    assert set(by_crop["Sorghum"]["members"]) == {47, 48, 49}
    assert {info["crop"] for info in infos} >= set(classes)
    assert sorted(m for info in infos for m in info["members"]) == list(range(len(sig)))
    for info in infos:
        assert int(labels[info["members"][0]]) == info["label_index"]


def test_cluster_signatures_merges_same_crop_subclusters() -> None:
    # Two far-apart signature groups, both majority/mean Wheat: they must
    # merge into ONE displayed cluster per crop (one color per crop).
    classes = ["Wheat", "Gram", "Cotton"]
    rng = np.random.default_rng(7)
    sig = np.vstack([
        np.repeat(0.0, 4) + rng.normal(0.0, 0.05, size=(15, 4)),
        np.repeat(10.0, 4) + rng.normal(0.0, 0.05, size=(15, 4)),
    ])
    # classes order is [Wheat, Gram, Cotton]; make Wheat the winner in both groups.
    probs = np.full((30, 3), 0.05)
    probs[:15, 0] = 0.9
    probs[15:, 0] = 0.6
    probs[15:, 1] = 0.3
    probs = probs / probs.sum(axis=1, keepdims=True)

    _labels, infos = service._cluster_signatures(
        sig, probs, classes, areas=np.ones(len(sig)))

    assert len(infos) == 1
    assert infos[0]["crop"] == "Wheat"
    assert infos[0]["farms"] == 30
    assert infos[0]["agreementShare"] == pytest.approx(1.0)


def test_cluster_signatures_absorbs_tiny_outlier_cluster() -> None:
    # 10 + 10 farms in two big signature groups (0 and 10) + 1 far outlier
    # (100). n=21 < 30, so the initial KMeans(k=3) isolates the outlier as a
    # 1-farm Onion cluster pre-absorption. Tiny threshold is
    # max(3, ceil(0.01 * 21)) = 3, so 1 < 3: the outlier cluster must be
    # absorbed into the nearest centroid (Gram at 10, not Wheat at 0),
    # leaving exactly 2 clusters with every farm assigned exactly once.
    classes = ["Wheat", "Gram", "Onion"]
    rng = np.random.default_rng(42)
    centers = [np.repeat(v, 4) for v in (0.0, 10.0, 100.0)]
    counts = [10, 10, 1]
    sig = np.vstack([
        center + rng.normal(0.0, 0.05, size=(count, center.size))
        for center, count in zip(centers, counts)
    ])
    probs = np.full((21, 3), 0.05)
    for crop_idx, count in enumerate(counts):
        start = sum(counts[:crop_idx])
        probs[start:start + count, crop_idx] = 0.9
    probs = probs / probs.sum(axis=1, keepdims=True)

    labels, infos = service._cluster_signatures(
        sig, probs, classes, areas=np.ones(len(sig)))

    assert len(infos) == 2
    by_crop = {info["crop"]: info for info in infos}
    assert set(by_crop) == {"Wheat", "Gram"}
    # Outlier farm (row 20) joined the nearest (Gram) cluster; that cluster
    # is now the largest, and its stats were recomputed over all 11 members.
    assert by_crop["Gram"]["farms"] == 11
    assert set(by_crop["Gram"]["members"]) == set(range(10, 21))
    assert by_crop["Gram"]["agreementShare"] == pytest.approx(10 / 11, abs=0.001)
    assert by_crop["Gram"]["meanConfidence"] == pytest.approx(0.9, abs=0.01)
    assert by_crop["Gram"]["areaHa"] == pytest.approx(11.0)
    assert by_crop["Wheat"]["farms"] == 10
    assert [info["farms"] for info in infos] == [11, 10]
    assert sorted(m for info in infos for m in info["members"]) == list(range(21))
    assert int(labels[20]) == by_crop["Gram"]["label_index"]
    for info in infos:
        assert int(labels[info["members"][0]]) == info["label_index"]


def test_cluster_signatures_tiny_absorption_recomputes_crop() -> None:
    # Same geometry as above, but the Gram farms are weak (Gram 0.34 barely
    # above Onion 0.33) and the outlier is strongly Onion (0.9). After
    # absorption the merged cluster is re-named by mean probability over
    # all members: Onion (10*0.33 + 0.9)/11 = 0.382 > Gram 3.4/11 = 0.309,
    # so the cluster that was Gram flips to Onion (name may change).
    classes = ["Wheat", "Gram", "Onion"]
    rng = np.random.default_rng(42)
    centers = [np.repeat(v, 4) for v in (0.0, 10.0, 100.0)]
    counts = [10, 10, 1]
    sig = np.vstack([
        center + rng.normal(0.0, 0.05, size=(count, center.size))
        for center, count in zip(centers, counts)
    ])
    probs = np.zeros((21, 3))
    probs[0:10] = [0.9, 0.05, 0.05]      # Wheat
    probs[10:20] = [0.33, 0.34, 0.33]    # weak Gram
    probs[20] = [0.05, 0.05, 0.9]        # strong Onion outlier
    probs = probs / probs.sum(axis=1, keepdims=True)

    labels, infos = service._cluster_signatures(
        sig, probs, classes, areas=np.ones(len(sig)))

    assert len(infos) == 2
    by_crop = {info["crop"]: info for info in infos}
    assert set(by_crop) == {"Wheat", "Onion"}
    assert by_crop["Onion"]["farms"] == 11
    assert set(by_crop["Onion"]["members"]) == set(range(10, 21))
    # Only the outlier farm is itself predicted Onion; meanConfidence is
    # over majority (Onion-predicted) members only, i.e. the outlier's 0.9.
    assert by_crop["Onion"]["agreementShare"] == pytest.approx(1 / 11, abs=0.001)
    assert by_crop["Onion"]["meanConfidence"] == pytest.approx(0.9, abs=0.01)
    assert sorted(m for info in infos for m in info["members"]) == list(range(21))


def test_per_cluster_indices_median_and_unavailable() -> None:
    # Direct helper check: median across member farms of per-farm mean/peak,
    # None for features with no columns at all.
    wide = pd.DataFrame(
        {
            "NDVI_t00": [0.0, 2.0, 100.0],
            "NDVI_t01": [2.0, 4.0, np.nan],
            "VV_t00": [-12.0, -10.0, -20.0],
        },
        index=["F1", "F2", "F3"],
    )
    out = service._per_cluster_indices(wide, ["F1", "F2", "F3"], [{"members": [0, 1]}])

    assert len(out) == 1
    indices = out[0]
    expected_keys = {
        f"{feat}_{stat}"
        for feat in ["NDVI", "EVI", "NDMI", "NDRE", "SAVI", "GNDVI",
                     "VV", "VH", "VH_VV", "RVI"]
        for stat in ("mean", "peak")
    }
    assert set(indices.keys()) == expected_keys
    assert len(indices) == 20
    # Farm means are 1.0 and 3.0 -> median 2.0; peaks 2.0 and 4.0 -> 3.0.
    assert indices["NDVI_mean"] == pytest.approx(2.0)
    assert indices["NDVI_peak"] == pytest.approx(3.0)
    assert indices["VV_mean"] == pytest.approx(-11.0)
    assert indices["VV_peak"] == pytest.approx(-11.0)
    assert indices["EVI_mean"] is None
    assert indices["EVI_peak"] is None
    assert all(v is None or np.isfinite(v) for v in indices.values())


# ----------------------------------------------------------------- endpoints
def test_cluster_geojson_endpoint(fake_bundle, monkeypatch: pytest.MonkeyPatch) -> None:
    _install_fake_gee(monkeypatch)
    payload = {
        "geojson": _six_farms(),
        "seasonStart": "2025-09-01",
        "seasonEnd": "2026-04-30",
        "includePixels": False,
        "topK": 3,
    }
    with TestClient(app) as client:
        response = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=payload)
    assert response.status_code == 200, response.text
    data = response.json()

    assert set(data.keys()) == {"seasonWindow", "membersUsed", "modelKind",
                                "clusters", "predictions", "geojson"}
    assert data["seasonWindow"] == {"start": "2025-09-01", "end": "2026-04-30", "periods": 24}
    assert data["membersUsed"] == ["field"]
    assert data["modelKind"] == "field"

    assert data["clusters"], "expected at least one cluster"
    for cluster in data["clusters"]:
        # "indices" is the additive per-cluster spectral summary (20 keys).
        assert set(cluster.keys()) == {"id", "crop", "color", "farms",
                                       "areaHa", "agreementShare", "meanConfidence",
                                       "indices"}
    assert sum(c["farms"] for c in data["clusters"]) == 6
    farm_counts = [c["farms"] for c in data["clusters"]]
    assert farm_counts == sorted(farm_counts, reverse=True)
    cluster_by_id = {c["id"]: c for c in data["clusters"]}

    assert len(data["predictions"]) == 6
    preds = {p["field_id"]: p for p in data["predictions"]}
    assert preds["F1"]["predicted"] == "Wheat"
    assert preds["F4"]["predicted"] == "Gram"
    for pred in data["predictions"]:
        assert set(pred.keys()) == {"field_id", "predicted", "confidence",
                                    "cluster", "clusterCrop", "color", "cropColor", "top"}
        assert pred["cluster"] in cluster_by_id
        assert pred["clusterCrop"] == cluster_by_id[pred["cluster"]]["crop"]
        assert pred["color"] == cluster_by_id[pred["cluster"]]["color"]
        # cropColor follows the farm's OWN predicted crop, not the cluster's.
        assert pred["cropColor"] == service.CROP_COLORS[pred["predicted"]]
        assert pred["top"][0]["crop"] == pred["predicted"]
        assert 0 < pred["confidence"] <= 1

    geojson = data["geojson"]
    assert geojson["type"] == "FeatureCollection"
    assert len(geojson["features"]) == 6
    for feat in geojson["features"]:
        props = feat["properties"]
        for key in ("field_id", "cluster", "clusterCrop", "crop", "color", "cropColor", "confidence"):
            assert key in props, f"missing enriched property {key}"
        assert props["cluster"] in cluster_by_id
        assert props["crop"] == props["clusterCrop"] or props["cluster"] in cluster_by_id
        assert props["cropColor"] == service.CROP_COLORS[props["crop"]]
    f1 = next(f for f in geojson["features"] if f["properties"]["field_id"] == "F1")
    assert f1["properties"]["crop"] == "Wheat"
    assert f1["properties"]["cropColor"] == "#f2d13c"
    assert f1["properties"]["clusterCrop"] == f1["properties"]["crop"] or f1["properties"]["cluster"]


def test_cluster_geojson_clusters_carry_indices(fake_bundle, monkeypatch: pytest.MonkeyPatch) -> None:
    # Per-cluster indices: 20 keys (<FEAT>_mean/<FEAT>_peak for the 10
    # FEATURES_ALL channels), median across member farms of per-farm
    # mean/peak over t00..t23. In the fake GEE table _long_for, F1-F3 have
    # NDVI level 0.8 (0.8 + 0.05*sin(t/3)) and F4-F6 level 0.2; all farms in
    # a group share the series, so the median equals that farm's summary.
    _install_fake_gee(monkeypatch)
    payload = {"geojson": _six_farms(), "seasonStart": "2025-09-01",
               "seasonEnd": "2026-04-30", "includePixels": False, "topK": 3}
    with TestClient(app) as client:
        response = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=payload)
    assert response.status_code == 200, response.text
    data = response.json()

    expected_keys = {
        f"{feat}_{stat}"
        for feat in ["NDVI", "EVI", "NDMI", "NDRE", "SAVI", "GNDVI",
                     "VV", "VH", "VH_VV", "RVI"]
        for stat in ("mean", "peak")
    }
    assert data["clusters"]
    assert sum(c["farms"] for c in data["clusters"]) == 6
    for cluster in data["clusters"]:
        assert set(cluster["indices"].keys()) == expected_keys
        assert len(cluster["indices"]) == 20
        assert all(v is None or np.isfinite(v) for v in cluster["indices"].values())
        assert cluster["indices"]["VV_mean"] == pytest.approx(-12.0)
        assert cluster["indices"]["VV_peak"] == pytest.approx(-12.0)
        assert cluster["indices"]["VH_mean"] == pytest.approx(-18.0)
        assert cluster["indices"]["VH_VV_mean"] == pytest.approx(0.5)
        assert cluster["indices"]["RVI_peak"] == pytest.approx(0.5)

    by_crop = {c["crop"]: c for c in data["clusters"]}
    assert set(by_crop) == {"Wheat", "Gram"}
    t = np.arange(24, dtype=float)
    ndvi_sin = np.sin(t / 3)
    wheat = by_crop["Wheat"]["indices"]
    assert wheat["NDVI_mean"] == pytest.approx(0.8 + 0.05 * ndvi_sin.mean(), abs=0.002)
    assert wheat["NDVI_peak"] == pytest.approx(0.8 + 0.05 * ndvi_sin.max(), abs=0.002)
    gram = by_crop["Gram"]["indices"]
    assert gram["NDVI_mean"] == pytest.approx(0.2 + 0.05 * ndvi_sin.mean(), abs=0.002)
    assert gram["NDVI_peak"] == pytest.approx(0.2 + 0.05 * ndvi_sin.max(), abs=0.002)
    # EVI in the fake table is level*0.8 + 0.02*sin(t/4) for every farm.
    evi_sin = np.sin(t / 4)
    assert wheat["EVI_mean"] == pytest.approx(0.64 + 0.02 * evi_sin.mean(), abs=0.002)
    assert gram["EVI_peak"] == pytest.approx(0.16 + 0.02 * evi_sin.max(), abs=0.002)


def test_crop_colors_mapping_stable_and_by_own_crop(fake_bundle, monkeypatch: pytest.MonkeyPatch) -> None:
    # The full deterministic mapping for the 10 trained classes + fallback.
    assert service.CROP_COLORS == {
        "Brinjal": "#9a7bd4", "Cotton": "#b8a888", "Gram": "#7ac74f",
        "Maize": "#d9534f", "Onion": "#e08a3c", "Other": "#8a968d",
        "Sorghum": "#7aa7d9", "Soybean": "#57b8a2", "Sugarcane": "#e58bb0",
        "Wheat": "#f2d13c",
    }
    assert service._crop_color("Wheat") == "#f2d13c"
    assert service._crop_color("NoSuchCrop") == service.CROP_COLOR_FALLBACK == "#8a968d"

    _install_fake_gee(monkeypatch)
    payload = {"geojson": _six_farms(), "seasonStart": "2025-09-01",
               "seasonEnd": "2026-04-30", "includePixels": False, "topK": 3}
    with TestClient(app) as client:
        first = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=payload).json()
    # Bypass the result cache so the second run recomputes from scratch:
    # cropColor must be identical across runs (unlike the cluster palette,
    # which depends on cluster ordering).
    service._cluster_cache.clear()
    with TestClient(app) as client:
        second = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=payload).json()

    def crop_color_by_field(data):
        return {p["field_id"]: (p["predicted"], p["cropColor"]) for p in data["predictions"]}

    assert crop_color_by_field(first) == crop_color_by_field(second)
    # F1..F3 are Wheat, F4..F6 Gram in the fake GEE/bundle.
    assert crop_color_by_field(first) == {
        **{f"F{i}": ("Wheat", "#f2d13c") for i in (1, 2, 3)},
        **{f"F{i}": ("Gram", "#7ac74f") for i in (4, 5, 6)},
    }
    # Features carry the same own-crop colour; cluster list colours are
    # unchanged (still the cluster palette, no cropColor key added).
    for feat in first["geojson"]["features"]:
        props = feat["properties"]
        assert props["cropColor"] == service.CROP_COLORS[props["crop"]]
    for cluster in first["clusters"]:
        assert set(cluster.keys()) == {"id", "crop", "color", "farms",
                                       "areaHa", "agreementShare", "meanConfidence",
                                       "indices"}
        assert cluster["color"] in service.CLUSTER_PALETTE


def test_cluster_geojson_bare_featurecollection(fake_bundle, monkeypatch: pytest.MonkeyPatch) -> None:
    _install_fake_gee(monkeypatch)
    with TestClient(app) as client:
        response = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=_six_farms())
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["seasonWindow"]["start"] == "2025-09-01"
    assert len(data["predictions"]) == 6
    assert len(data["geojson"]["features"]) == 6


def test_cluster_geojson_cache(fake_bundle, monkeypatch: pytest.MonkeyPatch) -> None:
    counter: list = []
    _install_fake_gee(monkeypatch, counter)
    payload = {"geojson": _six_farms()}
    with TestClient(app) as client:
        first = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=payload)
        second = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=payload)
    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert first.json() == second.json()
    assert len(counter) == 1, "second identical request should hit the result cache"


def test_cluster_geojson_bad_season_window(fake_bundle, monkeypatch: pytest.MonkeyPatch) -> None:
    _install_fake_gee(monkeypatch)
    payload = {"geojson": _six_farms(), "seasonStart": "2025-09-01", "seasonEnd": "2025-12-01"}
    with TestClient(app) as client:
        response = client.post("/api/v1/ml/cluster-geojson", headers=AUTH, json=payload)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "ML_BAD_SEASON_WINDOW"


def test_core_samples_erode_to_inner_core() -> None:
    import geopandas as gpd
    from shapely.geometry import Polygon

    def square(lon, lat, half_deg):
        return Polygon([
            (lon - half_deg, lat - half_deg), (lon + half_deg, lat - half_deg),
            (lon + half_deg, lat + half_deg), (lon - half_deg, lat + half_deg),
        ])

    gdf = gpd.GeoDataFrame(
        {"field_id": ["big", "tiny"]},
        geometry=[square(72.0, 22.49, 0.001), square(72.01, 22.49, 0.00005)],
        crs="EPSG:4326",
    )
    cores = service._core_samples(gdf)
    assert len(cores) == 2
    big, tiny = cores.iloc[0], cores.iloc[1]
    # Big farm (~220 m side): core is strictly inside, material fraction remains.
    assert not big.geometry.is_empty
    assert 0.05 < float(big.core_area_frac) < 1.0
    farm_big = gdf.geometry.iloc[0]
    assert farm_big.contains(big.geometry.centroid)
    assert float(big.approx_pixels) >= 1.0
    # Tiny farm (~11 m side): fallbacks keep a usable, non-empty geometry.
    assert not tiny.geometry.is_empty
    assert float(tiny.approx_pixels) >= 0.0


def test_sample_farms_endpoint() -> None:
    with TestClient(app) as client:
        response = client.get("/api/v1/ml/sample-farms", headers=AUTH)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["type"] == "FeatureCollection"
    assert len(data["features"]) == 451
