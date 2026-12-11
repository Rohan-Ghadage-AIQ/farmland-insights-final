# Crop-type classification: integration plan

Status: **backend v1 implemented** (`POST /api/v1/crop-type`); STAC parity and UI remain.
Date: 2026-12-10

## Backend v1 implementation status (updated 2026-12-10)

Decisions taken (defaults from section 10): in-process inference, field-level XGBoost only,
prediction *suggests* the crop category (no auto-fill), Cotton added as `fibre_cash_crops`,
artifacts on disk under `app/ml/artifacts/`.

Done in this pass:

- [x] Slim artifact `app/ml/artifacts/crop_type/v1/` (4.5 MB field XGBoost + metadata.json,
      540 feature columns, 10 classes, Rabi 2022-23). Rebuild with `scripts/build_crop_type_artifact.py`.
- [x] Vendored feature helpers in `app/ml/croptype/` (features, dataset, geometry, GEE extraction).
- [x] `CropCategory.fibre_cash_crops` + `("Cotton","Kapas")` + `advisory_thresholds.json` entry.
- [x] Crop-type settings in `app/config.py` and `.env.example`.
- [x] Request/response models (`CropTypeRequest`, `CropTypeInfo`, `CropTypeResponse`).
- [x] `POST /api/v1/crop-type` endpoint, registered in `app/main.py`.
- [x] `app/services/crop_type_service.py` (bundle loading + prediction) and
      `app/services/crop_type_features.py` (polygon -> feature table, GEE vertical slice, cache).
- [x] Tests: service contract, feature adapter (offline), endpoint (mocked extraction).
- [ ] STAC extraction adapter + feature-parity report (Phase 2b).
- [x] `include_crop_type` on `/analyze` (Phase 4).
- [x] Frontend card + report section (Phase 5).
- [ ] Feedback loop / retraining labels (Phase 7).

Known limits: the served model was trained on Rabi 2022-23 GEE features in Maharashtra; the GEE
extraction path is the vertical slice, not the production STAC path; predictions outside that
season/region carry a domain-shift note. Accuracy is ~62% (field model) / ~63% (ensemble) against
unverified labels; the response exposes the full probability list so callers can threshold.

Verified live (2026-12-10): a real Earth Engine extraction over the training season (2022-09-01 to
2023-04-30) for a ~300 m field near 74.0E/19.0N took 283 s, produced a 1 x 542 table (all 540 model
features), and predicted `Other` at 0.493 with the low-confidence and "Other" notes — expected for an
arbitrary non-field patch, and proof that the vertical slice runs end to end. `ee.Initialize` alone
took ~5 minutes on this network, so plan for slow first requests and rely on the disk cache after
that.

## Validation on the labelled fields (2026-12-11)

`scripts/evaluate_crop_type_model.py` scores the shipped artifact on the 1,604 held-out fields of
the training project (`data/interim/labels.gpkg`, `data/features/signature_table_polygon.csv`),
using the host app's own `to_wide`/`gap_fill` and the real `predict_crop_type` path. No Earth Engine.

Result: **accuracy 0.6209, macro F1 0.5206, kappa 0.5506 — identical to the recorded metadata to
four decimals.** The vendored feature code and the trimmed (field-model-only) artifact are therefore
faithful; nothing drifted in the port. Full numbers: `docs/crop-type-validation.json`.

What the per-class table says:

| Observation | Consequence |
|---|---|
| Confidence is informative: 84.2% of fields score >= 0.50 and those are 67.5% accurate vs 58.8% overall | Keep the low-confidence note; a confidence gate is meaningful, not cosmetic |
| Cotton: F1 0.635, recall 0.695 on 95 fields | Cotton is worth surfacing; `fibre_cash_crops` is not a placeholder |
| Gram <-> Wheat confusion (58 Wheat predicted Gram, 38 Gram predicted Wheat) plus Wheat <-> Onion | Expected: similar Rabi phenology. Report alternatives, never a bare label |
| Brinjal recall 0.071 (n=14) and Soybean recall 0.185 (n=27) | Low-support classes; treat as unreliable and say so in the UI copy |
| "Other" recall 0.414 on 128 fields | The model does abstain, but not often enough to hide behind |

Reproduce with:

```
.venv\Scripts\python.exe scripts\evaluate_crop_type_model.py ^
  --labels "..\..\crop type\data\interim\labels.gpkg" ^
  --signatures "..\..\crop type\data\features\signature_table_polygon.csv" ^
  --split test --json-out docs\crop-type-validation.json
```

Two projects are being joined:

| Project | Role | Path |
|---|---|---|
| Farmland Insights | The product: FastAPI backend + React frontend that analyses a farm polygon (indices, CPI scores, advisories, weather, radar moisture, terrain, history) | `farmland-insights-main 1/farmland-insights-main` |
| Crop-type ML | The trained model: `croptype` Python package + `outputs/final/model.joblib`, classifies a field into 10 crops from its Sentinel-1/2 time series | `Desktop/crop type` |

Goal: when a user submits a field, tell them **which crop is likely growing there**, with a confidence and the full probability list, and optionally use that to pre-fill the `crop_category` the analysis already needs.

---

## 1. What each side brings

### Farmland Insights (host)

- `POST /api/v1/analyze` (`app/api/endpoints/analysis.py`) takes a `FarmFeatureCollection`, a period, a `crop_category`, grid size and index mode. It returns per-cell metrics, CPI scores and advisories.
- Extras are computed in parallel and **fail softly**: `collect_analysis_extras()` + `_soft()` produce `radar`, `layers`, `terrain`, `history` and are attached to `FarmAnalysisResponse` (`app/models/responses.py`). A crop-type part can follow exactly this pattern.
- Satellite source is pluggable: `SATELLITE_PROVIDER=stac|gee` (`app/config.py`). The **STAC path (Planetary Computer) is the production path**; the Earth Engine path is frozen.
- `app/services/stac_service.py` already knows how to search Planetary Computer (`_stac_search`), read Sentinel-2 / Sentinel-1 bands clipped to a geometry (`_read_bands`, `_read_band_clipped`) and compute indices.
- `app/services/geometry_service.py` has `parse_geojson`, `create_grid`, `estimate_utm_crs`; `app/services/ndvi_history_service.py` has `field_key_for` (stable id of a field geometry) - useful for caching.
- `CropCategory` enum + `SUPPORTED_CROPS` list live in `app/models/requests.py`. `app/main.py` **validates at startup** that every `CropCategory` has an entry in `app/data/advisory_thresholds.json` and refuses to boot otherwise.
- Frontend is React + Vite + TypeScript (`frontend/src/api/*` generated from `frontend/openapi.json`; workspace panels in `frontend/src/app/workspace/`).

### Crop-type ML (model)

- Trained on Rabi 2022-23 survey fields (5,188 fields, 10 classes: Brinjal, Cotton, Gram, Maize, Onion, Other, Sorghum, Soybean, Sugarcane, Wheat).
- Input: 24 ten-day periods from 2022-09-01 to 2023-04-30, sampled at 10 m, inner-buffered polygon (10 m).
- 22 features per date (`src/croptype/features.py`): NDVI, EVI, NDMI, NDRE, SAVI, GNDVI, VV, VH, VH_VV, RVI, B1-B9, B8A, B11, B12. Wide table adds 12 phenology metrics (`dataset.phenology`) -> 540 field columns.
- Pixel members use `PIXEL_FEATURES` (12 S2 bands + VV/VH), 7 indices recomputed locally (`pixel_model.pixel_features`), 21 features x 24 dates.
- Final bundle `outputs/final/model.joblib` = `{field_model, field_cols, cnn, pxgb, classes, pixel_bands, metrics}`. `ensemble.predict_ensemble(bundle, field_wide, pix)` returns one row per field: per-class probabilities + `pred_crop` + `confidence`.
- Current accuracy: **63% overall, ~86% at confidence >= 0.85** (3.15% of test fields at 0.86). Every model variant tried lands 61-63%: the unverified labels are the bottleneck, not the algorithm.
- Existing CLI: `python run.py predict new_fields.shp` (file in / files out, GEE-based extraction).

---

## 2. What "connecting" actually means: two separate seams

The integration is really **two problems**, and they should be solved and tested separately:

### Seam A - data / feature parity (the hard one)

The model does not consume raw imagery; it consumes a **specific feature table**. It was built from Earth Engine composites:

- Sentinel-2 L2A, cloud-masked with **Cloud Score+ >= 0.60**, per-pixel **median** over each 10-day period, 10 m;
- Sentinel-1 GRD IW, **DESCENDING**, averaged in linear power then converted to dB;
- 24 periods, gap-filled by linear interpolation over time;
- field value = median over the pixels inside the inner-buffered polygon.

The host app's production path is STAC/Planetary Computer:

- Sentinel-2 L2A, cloud-masked with **s2cloudless**;
- Sentinel-1 **RTC** (terrain-corrected gamma0) rather than GRD;
- indices computed with the app's own conventions (and a `farmonaut` mode that uses L1C - must never be used here).

Same satellites, different processing. A model that expects GEE-style values fed STAC-style values can silently degrade. **This seam needs a parity harness and, if parity is poor, a retrain on STAC-derived features.**

### Seam B - inference plumbing (the easy one)

Getting a polygon from a FastAPI request into a DataFrame, loading the bundle, calling the model, and returning a typed response. This is straightforward and follows patterns the app already has.

---

## 3. Where the model runs: options

| Option | How | Pros | Cons |
|---|---|---|---|
| **A. Vendored in-process** (recommended v1) | Copy the needed `croptype` modules into `app/ml/croptype/`, artifacts into `app/ml/artifacts/`, new `app/services/crop_type_service.py` | One deployable, reuses app config/logging/auth/soft-fail, easiest to test | Adds ML deps to the API image; CPU-bound work shares the API process |
| B. Microservice | Wrap `run.py predict` logic in its own small FastAPI service; backend calls it over HTTP | Isolates torch/xgboost, independent scaling, GPU option | Extra container, network hop, second config, still needs the same extraction adapter |
| C. Worker / offline batch | The history worker precomputes crop type per field and stores it in the DB; `/analyze` only reads it | No request latency, results cached per field/season | Delayed availability, needs a job queue + schema, less useful for a demo |

**Recommendation:** start with **A**, serving only the **field-level XGBoost member** (no PyTorch). It is ~62% alone vs 63% for the ensemble - almost all the value with a fraction of the weight. Revisit B only if the CNN member must run in production.

```
POST /api/v1/crop-type
  FarmFeatureCollection ──► parse_geojson (geometry_service)
                                │
                                ▼
                crop_type_features.build_field_table()
                (STAC S2+S1, 24x10-day medians, same features)
                                │
                                ▼
                crop_type_service.predict()
                (loads model.joblib once at startup)
                                │
                                ▼
  CropTypeResponse { predicted_crop, crop_category, confidence,
                     probabilities, season_window, model_version, notes }
```

---

## 4. Contracts

### 4.1 Model contract

`predict_ensemble` needs:

- `field_wide`: one row per field with **exactly** `bundle["field_cols"]` columns, in that order (the bundle stores the order; validate at startup).
- `pix`: `{X: (pixels, dates, bands), field_id, bands}` - only needed for the CNN/pxgb members. For v1 (field model only) it is not needed.

The adapter must therefore produce:
1. long table `field_id, t (0..23), date, <22 FEATURES>`;
2. `gap_fill(long, max_missing_frac=1.0)` -> `to_wide(...)` (this already appends the 12 phenology columns);
3. reindex to `bundle["field_cols"]` and assert no unexpected NaNs (phenology metrics are NaN only if a whole curve is missing).

### 4.2 API contract (Pydantic sketches)

```python
# app/models/requests.py
class CropTypeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    farm_geojson: FarmFeatureCollection
    start_date: date | None = None      # defaults to the Rabi window of end_date
    end_date: date | None = None
    season: Literal["auto", "rabi"] = "auto"

# app/models/responses.py
class CropProbability(BaseModel):
    crop: str                          # model class name, e.g. "Onion"
    crop_category: CropCategory | None # mapped category, None for "Other"
    probability: float = Field(..., ge=0, le=1)

class CropTypeInfo(BaseModel):
    predicted_crop: str
    predicted_crop_category: CropCategory | None
    confidence: float = Field(..., ge=0, le=1)
    probabilities: list[CropProbability]        # sorted, descending
    season_window_start: date
    season_window_end: date
    model_version: str
    field_key: str | None = None                # cache / feedback key
    notes: list[str] = Field(default_factory=list)   # e.g. domain-shift warnings
    reasons: list[str] = Field(default_factory=list) # why unavailable, if it failed

class CropTypeResponse(BaseModel):
    crop_type: CropTypeInfo
```

Then, optionally, in a later phase:

```python
# FarmAnalysisRequest gains:
include_crop_type: bool = False
# FarmAnalysisResponse gains:
crop_type: CropTypeInfo | None = None
```

and it joins `AnalysisExtras` / `collect_analysis_extras()` as another soft part.

### 4.3 Class vocabulary mapping (model -> host)

| Model class | `CropCategory` | Note |
|---|---|---|
| Wheat | `cereals_c3_temperate` | |
| Gram | `legumes_cool_season` | Gram = chickpea (Chana) |
| Maize | `cereals_c4_tropical` | |
| Sorghum | `cereals_c4_tropical` | |
| Sugarcane | `cereals_c4_tropical` | Sugarcane is listed under this category today |
| Soybean | `legumes_warm_season` | |
| Onion | `vegetables_cool` | |
| Brinjal | `vegetables_warm` | `Eggplant (Brinjal)` exists |
| **Cotton** | **missing** | No fibre/cash-crop category exists. Must add e.g. `fibre_cash_crops` to `CropCategory`, add `("Cotton", "Kapas", ...)` to `SUPPORTED_CROPS`, **and add it to `app/data/advisory_thresholds.json`** or the app will not start (startup check in `app/main.py`) |
| Other | `None` | Never pre-fill the category from "Other" |

### 4.4 Season window rules

The model expects exactly 24 ten-day periods. It was trained on the Rabi window 2022-09-01 -> 2023-04-30.

- Rabi preset for year Y: **1 Sep Y -> 30 Apr Y+1** (24 periods).
- Default when the request gives none: the Rabi window containing `end_date` (or today).
- The response always echoes the window actually used.
- If the caller asks for a window that cannot be snapped to 24 periods, return a 400-style `DomainError` with a clear message - do **not** silently pad; the gap-filler would edge-fill missing months with the nearest value and produce nonsense.
- Add a `notes` entry whenever the window is not the training season or the region is far from the training area: *"The crop model was trained on Rabi 2022-23 fields in Maharashtra; treat confidence as relative outside that setting."*

---

## 5. Feature-parity plan (Seam A)

This is what decides whether the integration is real or cosmetic.

### 5.1 Build the adapter

New module `app/services/crop_type_features.py`:

- Use `parse_geojson` -> GeoDataFrame (EPSG:4326), `estimate_utm_crs` for area/length work.
- Inner-buffer the polygon by 10 m (same sampling as training: `polygon_mode: inner`).
- One STAC search for the whole 24-period window per collection (`sentinel-2-l2a`, `sentinel-1-rtc`) via the existing `_stac_search`.
- Bin items into 10-day periods, read bands clipped to the field bbox (`_read_bands` / `_read_band_clipped`), mask clouds, take the per-pixel median per period, then the field median.
- Compute the 22 features with the **same formulas as the training pipeline** - reuse `croptype.features` / `croptype.dataset` code rather than re-implementing them.
- Fill gaps with `croptype.dataset.gap_fill(..., max_missing_frac=1.0)` and pivot with `to_wide`.

Cache the resulting long table on disk keyed by `field_key_for(geometry)` + window + model version (the history service already shows the pattern), so repeated requests for the same field are cheap.

### 5.2 Measure parity before trusting predictions

New script `scripts/validate_crop_type_parity.py`:

1. Take N labelled fields from the crop-type project's shapefile.
2. Extract their features twice: GEE (the existing `croptype.gee_extract`) and the new STAC adapter.
3. Per feature and date, report Pearson r and MAE.
4. Accept if S2 indices reach r >= 0.95 and MAE is small; S1 is expected to need calibration.
5. Write `outputs/parity_report.csv` + a short summary.

### 5.3 If parity fails

- **S1 offset**: fit an affine correction (STAC -> GEE scale) per band on overlapping samples and apply it in the adapter, documented in code. Prefer ratio-style features (VH_VV, RVI) which are offset-insensitive.
- **Cloud mask difference**: try matching the effective clear-pixel fraction; if S2 medians still differ materially, the honest fix is to **retrain on STAC features** - the crop project already has labels and training code; only `gee_extract` would be swapped for the STAC adapter. This is the long-term correct path and should be budgeted for.

---

## 6. Phased implementation steps

### Phase 0 - Decisions (0.5 day) - **DONE**

- [x] In-process inference (option A), field-model only for v1.
- [x] Artifacts versioned on disk under `app/ml/artifacts/crop_type/v1/` (4.5 MB, small enough to commit).
- [x] `crop_category` is suggested only, never auto-filled.
- [x] Cotton added as `CropCategory.fibre_cash_crops`, with its own `advisory_thresholds.json` rows (provisional: copied from `cereals_c4_tropical`).
- Acceptance: this document reviewed and the open decisions in section 10 answered.

### Phase 1 - Vendor inference code + artifacts (1 day) - **DONE, with a slimmer scope**

- [x] Vendored only what inference needs into `app/ml/croptype/`: `features.py`, `dataset.py`, `geometry.py`, `gee_extract.py`. `ensemble.py` and `pixel_model.py` were left out: the bundle's CNN needs PyTorch, which the API must not depend on.
- [x] Artifact at `app/ml/artifacts/crop_type/v1/field_model.joblib` (4.5 MB, only the XGBoost member of the 42 MB bundle) + `metadata.json`, built by `scripts/build_crop_type_artifact.py`.
- [x] `app/services/crop_type_service.py` instead of `load_crop_type_bundle()` in `app.state`: `load_bundle()` is `lru_cache`d, so it still loads once; `predict_crop_type(table, *, season_window_start, season_window_end, field_key)` reindexes to `field_cols` and maps classes to `CropCategory`; `model_available()` soft-fails when artifacts are missing.
- [x] Added `xgboost`, `joblib`, `scikit-learn`.
- [x] Tests cover the contract: 10 probabilities summing to 1, class/category mapping, missing column, wrong row count.

### Phase 2a - Extraction adapter via GEE (vertical slice) - **DONE**

- [x] `crop_type_features.build_field_table()` calls `croptype.gee_extract.extract()` for the request polygon, with a disk cache keyed by geometry + window.
- [x] Endpoint returns a real prediction for a real polygon (verified live: 283 s, 1 x 542 table).
- [x] Acceptance: predictions on 1,604 held-out labelled fields reproduce the recorded metrics exactly (accuracy 0.6209, macro F1 0.5206, kappa 0.5506). See "Validation on the labelled fields" above.

### Phase 2b - STAC extraction adapter (2-4 days, highest risk)

- [ ] Implement `build_field_table_stac()` per section 5.1.
- [ ] Disk cache keyed by field + window + version.
- [ ] `scripts/validate_crop_type_parity.py` and its report.
- [ ] Decide: calibrate S1 or retrain on STAC features (5.3).
- Acceptance: parity thresholds met (or a documented retrain decision), and predictions on 20 held-out fields agree with the GEE-path predictions for >= 80% of fields.

### Phase 3 - Standalone endpoint (1-2 days) - **DONE, except the soft-fail item**

- [x] `app/api/endpoints/crop_type.py` with `POST /api/v1/crop-type`, same auth dependency as the other routes (`require_authenticated_user`).
- [x] `CropTypeRequest` / `CropTypeResponse`; router registered in `app/main.py`; OpenAPI example wired.
- [ ] Soft-fail: **deliberately not done** for this route. A standalone endpoint has nothing else in the response to fail softly around, so extraction/inference problems raise `DomainError` (HTTP 400 with a `detail` and `details`) instead of a 200 with reasons. The soft-fail shape belongs to the `/analyze` extras in Phase 4.
- [x] Tests: endpoint with a monkeypatched feature builder (no network), requested-window echo, unavailable-model 400, auth required.
- [x] `openapi.json` picks up the new route and example automatically.

### Phase 4 - Wire into `/analyze` (1 day) - **DONE**

- [x] `include_crop_type: bool = False` on `FarmAnalysisRequest`; `crop_type: CropTypeInfo | None` plus `crop_type_reason: str | None` on `FarmAnalysisResponse`.
- [x] Collected in `collect_analysis_extras()` alongside the other parts; the blocking extraction runs in `asyncio.to_thread`, and any failure is soft (the analysis still returns, with `crop_type_reason`).
- [x] Works on either satellite provider, because the crop extraction always uses Earth Engine.
- [x] Default off, so existing latency is unchanged. Tests cover off-by-default, on-request, GEE provider, and failure.

### Phase 5 - Frontend + reports (1-2 days) - **DONE (prototype)**

- [x] Regenerated `frontend/openapi.json` and the generated types (`frontend/src/api/generated/openapi.d.ts`).
- [x] The API client validates `crop_type` / `crop_type_reason` (`src/api/schemas.ts`); without them the parser would strip the fields.
- [x] `buildAnalysisRequest` always sends `include_crop_type: true`; the analyze timeout is 600 s to allow a cold season extraction.
- [x] The "Crop type" card in the results/inspector panel shows the predicted crop, confidence and the next most likely crop; it renders nothing when there is no prediction.
- [x] The HTML report has a "Crop type" page: predicted crop, advisory category, season window, confidence, the next three candidates and the model notes; when the prediction is missing it shows the reason instead of dropping the page.
- [x] Frontend tests cover the schema, the request flag, the card, and the report section (full suite 2501 passing).
- [ ] "Use this crop category" button that sets the Setup panel's `crop_category` (deferred: the category stays a suggestion for now).
- Acceptance: UI renders a prediction and the report contains it — met. The category-setting button is not part of the prototype.

### Phase 6 - Deployment + config (0.5 day)

- [ ] `.env.example` + `Settings`: `CROP_TYPE_ENABLED` (default false), `CROP_TYPE_MODEL_DIR`, `CROP_TYPE_MIN_CONFIDENCE` (default e.g. 0.5), `CROP_TYPE_CACHE_DIR`, `CROP_TYPE_SEASON_PRESET`.
- [ ] Docker: copy `app/ml/artifacts` into the image (check `.dockerignore` does not exclude it) or mount it via compose; document both.
- [ ] Logging: one structured log per prediction (`field_key`, predicted, confidence, duration_ms, model_version) via the existing `get_logger`.
- Acceptance: `docker compose up api` serves the endpoint; artifacts absent -> the part reports unavailable, the rest still works.

### Phase 7 - Feedback loop (later, 1-2 days)

- [ ] New SQLAlchemy table `crop_type_feedback` (`field_key`, `model_version`, `predicted`, `confidence`, `user_category`, `geometry_hash`, `created_at`) in `app/db/models.py`.
- [ ] Record predictions and the user's final category choice.
- [ ] A small export script turns confirmed rows into retraining labels for the crop-type project.
- Acceptance: rows are stored and exportable; retraining cadence documented.

---

## 7. Testing strategy

| Level | What | Where |
|---|---|---|
| Unit | vocabulary mapping, probability -> response, season-window resolution, model loader validation | `tests/services/test_crop_type_service.py` |
| Unit | feature table construction from a small synthetic long table (no network) | `tests/services/test_crop_type_features.py` |
| API | endpoint with monkeypatched builder, auth required, bad window -> domain error | `tests/test_crop_type_endpoint.py` |
| Contract | `bundle["field_cols"] == adapter output columns` (same check at startup) | in the loader |
| Integration (marked `integration`, opt-in) | real STAC/GEE extraction; parity report | `scripts/validate_crop_type_parity.py` |
| Regression | 20 recorded fields (long-table CSV fixtures) -> expected classes from the offline pipeline | fixtures under `tests/helpers/` |

Rules: no network in default tests; fixtures are small CSVs, never the full shapefile.

---

## 8. Deployment and artifacts

- Bundle size: `model.joblib` of the field model is small (tens of MB at most); the CNN bundle is bigger. Check before committing.
- Prefer: artifacts in a mounted volume or object storage for production, copied into the image for demos. A `metadata.json` beside each bundle is mandatory.
- Model version is part of the cache key and of every logged prediction, so results stay reproducible.

---

## 9. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| GEE vs STAC feature mismatch | Predictions would be garbage while looking plausible | Parity harness (5.2); affine S1 calibration; retrain on STAC features if needed |
| Year / season domain shift | Model trained on Rabi 2022-23 only | Echo the window, warn in `notes`, treat confidence as relative outside the training season |
| Label noise (17% contradictory) | Ceiling ~85%, worse for rare classes | Show probabilities, not just the top class; never auto-decide; feed corrections back |
| Latency (24 periods x S2+S1) | Slow `/analyze` | Default flag off; disk cache per field; async worker later |
| Heavy CNN dependency (torch) | Big image | v1 field model only; CNN via microservice later if needed |
| Vocabulary gap (Cotton) | Wrong/None category | Add `fibre_cash_crops` + `SUPPORTED_CROPS` + `advisory_thresholds.json` entry |
| `farmonaut` index mode | L1C reflectance would break features | Force L2A standard mode inside the crop-type adapter |
| Polygon vs grid confusion | Crop model classifies per field, not per 50 m cell | Adapter always works on the field polygon at 10 m, independent of `grid_size` |
| Artifacts missing/old | Silent wrong results | Fail-fast validation in the loader; `CROP_TYPE_ENABLED` config; log model version |

---

## 10. Open decisions (answer before Phase 1)

1. In-process vs microservice for inference? (recommended: in-process, field model only)
2. Include the CNN member in v1? (recommended: no)
3. Should the crop prediction auto-fill `crop_category` or only suggest it? (recommended: suggest)
4. Add `fibre_cash_crops` to `CropCategory` now, and who owns the `advisory_thresholds.json` entries?
5. Where do model artifacts live in deployment (git, volume, object storage)?
6. Which region/season is the production target? If not Maharashtra Rabi, the retrain question becomes mandatory, not optional.
7. Is the crop-type package allowed to be vendored (copied) into the host repo, or should it be installed as a versioned internal package?

---

## 11. Rough effort

| Phase | Effort |
|---|---|
| 0 Decisions | 0.5 day |
| 1 Vendoring + loader | 1 day |
| 2a GEE vertical slice | 1-2 days |
| 2b STAC adapter + parity | 2-4 days (+ retrain effort if needed) |
| 3 Endpoint | 1-2 days |
| 4 `/analyze` integration | 1 day |
| 5 Frontend + reports | 1-2 days |
| 6 Deployment | 0.5 day |
| 7 Feedback loop | 1-2 days (later) |

Total for a production-quality v1 (Phases 0-6): **7-13 working days**, with the STAC parity work the main uncertainty. A demo-quality vertical slice (Phases 0-1-2a-3, GEE extraction) is achievable in **3-4 days**.
