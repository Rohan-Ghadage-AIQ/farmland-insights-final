# crop_boundary — crop field boundary delineation

Standalone package (extracted from the former flat module
`app/services/model_delineation.py`, which is now a thin deprecated shim)
that turns an AOI + season into field polygons: GEE Sentinel-2 RGB
composite → boundary U-Net probability → watershed fields →
DelAnyFlow-style morphological cleaning → anchor-guided simplification.
Inside Farmland Insights it is driven by
`ml_crop_service.delineate_and_cluster`; it can also be used on its own.

## Public API

```python
from app.services import crop_boundary

# Full pipeline: AOI GeoJSON -> FeatureCollection of fields (EPSG:4326),
# properties {field_id: "D000001", ..., delineated: True}
fc = crop_boundary.delineate_geojson(aoi_geojson, "2025-09-01", "2026-04-30")
fc = crop_boundary.delineate_geojson_model(...)  # alias, same function

# Pure-array pieces (no GEE / no checkpoint needed):
prob   = crop_boundary.boundary_probability(bands_rgb)          # (3,H,W) -> (H,W) 0..1
labels = crop_boundary.segment_probability(prob, aoi_mask,
                                           threshold=0.3, min_area_px=166)
polys  = crop_boundary.polygons_from_boundary(prob, transform,
                                              aoi_geom_utm=aoi_utm)  # -> WGS84
polys  = crop_boundary.polygons_from_boundary_core(prob, transform, mask)
polys  = crop_boundary.labels_to_polygons(labels, transform)
labels = crop_boundary.absorb_small_regions(labels, min_area_px)
labels = crop_boundary.morph_clean_labels(labels, min_area_px)
polys  = crop_boundary.anchor_guided_simplify(polys_utm, tolerance_m=5.0)

bands, transform, crs = crop_boundary.download_rgb(aoi, season_start, season_end)  # GEE
model = crop_boundary.load_model()   # lazy singleton SegUNet
```

Key entry-point parameters: `threshold` (default 0.3), `norm`
(`zscore`/`centered`/`none`), `rect_output` (`"none"` default —
model's own polygons; `"area-vector"`/`"mrr"` rectangle replacement),
`rect_min_fill`, `simplify_anchors` (default `True`, opt-out on the
`"none"` path), and the injection seams `download_fn=` /
`probability_fn=` on `delineate_geojson`. Errors raise
`CropBoundaryError` (alias of `ml_crop_service.MlCropError` when
importable): a `status_code`/`code`/`message`/`detail` exception
mapped to HTTP by the endpoint layer (422 bad input / AOI too large /
no fields; 503 model or GEE unavailable).

Submodule layout (patch seams in tests):
`crop_boundary.model` (SegUNet + `load_model`),
`crop_boundary.inference` (`boundary_probability`),
`crop_boundary.polygonize` (segmentation, cleaning, simplification),
`crop_boundary.imagery` (`download_rgb`, AOI parsing),
`crop_boundary.delineate` (`delineate_geojson`), `crop_boundary.errors`.
Patch `crop_boundary.imagery.download_rgb` /
`crop_boundary.inference.boundary_probability` /
`crop_boundary.model.load_model` — the delineation path resolves
collaborators through those module attributes at call time.

## Environment variables

| Var | Meaning |
|---|---|
| `ML_BOUNDARY_MODEL_PATH` | Boundary checkpoint path (highest precedence for `load_model`). |
| `BOUNDARY_MODEL_PATH` | Legacy alias, honoured when `ML_BOUNDARY_MODEL_PATH` is unset. |
| `GEE_PROJECT` (or `EE_PROJECT_ID`) | Earth Engine project for `download_rgb` (fallback: `job-portal-464909`, as before). |

Default checkpoint: `ML_DIR / "best_model.pth"` where `ML_DIR` is
`app/ml_data` (resolved importably from `ml_crop_service`, else
`parents[2]/ml_data` from this package).

## Dependencies by tier

- **Core** (everything except the download): `numpy`, `torch`
  (model definition/load; fakes may bypass it), `scipy` +
  `scikit-image` (segmentation), `shapely`, `pyproj`, `rasterio`
  (polygonize/transforms).
- **Imagery tier** (`imagery.download_rgb` only): additionally the
  vendored `croptype.gee_extract` under `app/ml_data`, `earthengine-api`
  (`ee`), and `requests` (or stdlib urllib fallback). Importing the
  package never requires these beyond the lazy function-level imports.

## Input spec (do not change casually)

The boundary model was tuned on ~3 m imagery, not native 10 m
Sentinel-2: delineation bilinearly **upscales the 10 m download x10/3**
and watersheds on that grid (at native 10 m the model barely responds).
Chosen defaults from the single-AOI sweep (Dhandhuka reference, see
git history of the former module): RGB bands `B4,B3,B2`, peak-window
31-day median ending 74 days before `season_end`
(`2026-01-15..2026-02-15` for the default Rabi season), per-image
`zscore`, threshold 0.3, minimum field `max(0.1, 0.15*target_field_ha)` ha.
Quality is provisional (validated on one AOI; treat accordingly).
Tiny-AOI fallback: an AOI < 5 ha (≥ 0.05 ha) with no surviving segment
is returned whole as the single field; larger empty AOIs still 422.

## DelAnyFlow post-processing integration

Reference: *"Delineate Anything Flow"* (DelAnyFlow), instance
post-processing. What was integrated, and where:

- **Per-instance morphological cleaning** (`polygonize.morph_clean_labels`,
  on by default in `segment_probability`): in descending area order,
  3×3 erosion (1 iteration — kernel size is not stated in the paper;
  3×3/1 is our choice) cleaves 1 px bridges, keep the largest connected
  component, then 3×3 dilation constrained to the instance's own (or
  unlabelled) pixels restores the margin without crossing into
  neighbours. Paper rule "discard regions with < 0.8 remaining area"
  is adapted: discarded regions and non-restored pixels are *absorbed
  into their longest-border neighbour* instead of discarded, because
  our watershed is a partition and discarding would punch coverage
  holes (documented deviation).
- **Cross-tile unification**: no code needed. `boundary_probability`
  averages overlapping tile probabilities into a single mosaic and one
  watershed partitions that mosaic, so seams are unified by
  construction (equivalent to the paper's cross-tile instance merging).
- **Anchor-guided simplification** (`polygonize.anchor_guided_simplify`,
  §2.5/Fig. 6/Supp. S4): rings are densified (~2 m), a vertex-frequency
  map is built on a 1 m grid over all rings, vertices with a
  strictly-lower-frequency neighbour are permanent anchors, and only
  inter-anchor chains are RDP-simplified (anchors exact). The paper's
  `epsilon_scale=2` over an auto tolerance is not given as a formula;
  we use the explicit `tolerance_m=5.0` m (the existing finalize
  tolerance). Shared boundaries have identical anchor-chain input in
  both neighbours, hence identical simplified output — no gaps/overlaps
  between adjacent fields. Invalid simplifications fall back to the
  original polygon. Applied after UTM finalize when
  `rect_output="none"`; opt out with `simplify_anchors=False`.

## Model-swap seams

- Swap the network: replace `SegUNet` in `model.py` keeping the
  contract `(1,3,H,W)` tensor → `(1,1,H,W)` logits (only the
  full-resolution head is used; `queries.*` heads are unused).
- Swap the checkpoint: `ML_BOUNDARY_MODEL_PATH` (same state-dict layout).
- Swap imagery: pass `download_fn=` to `delineate_geojson`, or patch
  `crop_boundary.imagery.download_rgb`.
- Swap inference: `probability_fn=` / patch
  `crop_boundary.inference.boundary_probability` / pass `model=` to
  `boundary_probability` (any callable returning logits or numpy works).

## PROJ_LIB note

`crop_boundary/__init__.py` pops the `PROJ_LIB` environment variable
before importing any submodule (pyproj would otherwise pick up a stale
system/PostGIS PROJ database and silently produce wrong transforms,
collapsing delineation to one field). The shim module does the same.
