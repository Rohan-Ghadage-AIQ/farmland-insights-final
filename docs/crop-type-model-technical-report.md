# Crop Type Classification Model — Technical Report

**Project:** `crop type` — Sentinel-1 + Sentinel-2 temporal-signature crop classification (Rabi season)
**Date:** 21 December 2026
**Audience:** Senior AI/ML engineering review
**Scope & method:** Read-only audit of the source project (code, config, data artifacts, outputs, notebook) plus its deployed copy in Farmland Insights (`app/ml_data/`). All counts below were **measured from the artifacts on disk** (pandas/geopandas/pyshp/joblib loads), not copied from README claims. Where a number could not be verified, this report says so explicitly. File references are relative to the project root unless stated.

---

## 0. Executive summary

| Question | Answer |
|---|---|
| Is the model working correctly? | **Yes, as designed and as measured.** The deployed Farmland copy is byte-identical to the source artifacts (metrics, model bundle, vendored code). The inference path was previously verified to reproduce held-out predictions exactly (60/60). |
| Headline performance | Ensemble **accuracy 0.630** (n=1,604 test fields), macro-F1 0.516, weighted-F1 0.622 (recomputed), Cohen's κ 0.561. At confidence ≥ 0.8 (40.3% of fields): **0.833**. |
| Training data | **5,188 labelled fields** after cleaning (from 5,910 raw), Rabi 2022-23 only: **3,584 train / 1,604 test** (shipped split, village-disjoint as realised). |
| Class imbalance | **Severe but handled in code; not solved in outcomes.** Head-to-tail train ratio **27.1×** (Wheat 867 → Brinjal 32); effective number of classes 7.6/10; "Other" residual bucket = 7.5% of data (37 crop types merged). Balanced sample weighting is used by every learned member. Brinjal is never correctly predicted by the ensemble (0/14 test recall); Soybean recall 0.185. |
| Biggest risks for review | (1) Model trained on Rabi **2022-23** but deployed on Rabi **2025-26** imagery — a 3-season transfer with **no later-season validation artifact**. (2) ~17% of labels strongly contradict their satellite signatures (label noise ceiling). (3) Uncalibrated probabilities (raw averaged max-prob ≠ calibrated confidence). (4) Unpinned dependencies + GEE living collections → reruns drift by ~±1pt. (5) Per-class metrics exist only for the ensemble (notebook) and comparison XGBs — none saved for CNN/pixel-XGB members. |
| Documentation state | README and technical notebook describe the current system faithfully. The committed 3-page project PDF describes a **superseded first generation** (15-day/square sampling) — do not quote its settings. |

**Bottom line for the reviewer:** this is a methodologically sound small-data remote-sensing classifier (honest village-disjoint test, no pixel leakage, balanced class weighting, field-equal pixel weighting) with a realistic ~63% ceiling that is dominated by label noise and minority-class scarcity — not by modelling errors. The two decisions that matter most now are (a) validating on a later season before trusting deployment numbers, and (b) deciding the fate of Brinjal/Soybean/Other (more data vs merge/drop).

---

## 1. System overview

### 1.1 Pipeline (training)

```
Raw shapefile (5,910 polygons, 9 seasons)
  └─ labels.py            season=Rabi 2022-23, train_ok, Mono-only,
                          exclude Home/Fallow/Other Crop/Vegetables,
                          rare crops (<30 train fields) -> "Other"
                          => 5,188 fields (3,584 train / 1,604 test)
  ├─ geometry.py          sampling geometries: polygon (10 m inner buffer)
  │                       and GPS-point (30x30 m square)
  ├─ gee_extract.py       Sentinel-2 SR + Cloud Score+ (median composites,
  │                       indices per image) and Sentinel-1 GRD DESCENDING
  │                       VV/VH (linear mean -> dB, VH_VV, RVI)
  │                       24 periods x 10 days, 2022-09-01..2023-04-30
  ├─ signature_table_<mode>.csv   long: 1 row per field x date (124,512 rows)
  ├─ pixels_polygon.npz           per-pixel raw bands (170,941 px, 5,152 fields)
  ├─ dataset.py           gap-fill, long->wide (528 cols) + 12 phenology = 540
  ├─ signatures.py        per-crop median signatures, JM separability,
  │                       nearest-signature baseline (comparison only)
  ├─ train.py             comparison models per sampling mode (signature/RF/XGB)
  └─ ensemble.py          FINAL ensemble: field XGB + TempCNN + pixel XGB,
                          equal-weight probability average -> outputs/final/
```

Entry point: `python run.py` (`run.py:5-10` -> `src/croptype/cli.py:152-166`); `python run.py predict <vector>` for inference (§9). All selection in `config.yaml` (see §3.3).

### 1.2 What the deployed system does with it (Farmland Insights)

The identical bundle + vendored `src/croptype` code lives in Farmland's `app/ml_data/`. At inference, per field: eroded-core sampling -> GEE signature extraction over the deployment season -> the same 3-member ensemble -> crop + confidence. Fields are grouped one-cluster-per-predicted-crop with per-crop indices; "Other" is a residual class (see §7.4) and always listed last. A *separate* U-Net (`best_model.pth`) handles boundary delineation and is **not** part of this ensemble.

---

## 2. Data inventory — where everything is saved, and in what form

Project total (excluding `.git`): **258 files, 554.30 MiB**. There is no `data/models`, `data/reports` or `outputs/predictions` folder. `data/` and `outputs/` are entirely gitignored (only code, config, notebook and the old PDF are tracked — 23 files).

| Stage | Folder (project-relative) | Files | Format | Size | Records (measured) |
|---|---|---|---|---|---|
| Raw source | `.` (zip) + `data/raw/` | 1 zip + shp/shx/dbf/prj | ZIP / ESRI shapefile | 1.36 + 39.44 MiB | **5,910 polygons**, 39 attributes, epsg:4326 |
| Cleaned labels | `data/interim/` | 3 | GeoPackage | 6.39 MiB | `labels.gpkg` **5,188 fields** + polygon/point sampling geoms (5,188 each) |
| Field features | `data/features/` | 2 CSV | Long CSV | 92.04 MiB | `signature_table_{polygon,point}.csv`: **124,512 rows each** (5,188 x 24 dates) x 28 cols |
| Pixel features | `data/features/` | 1 NPZ | NPZ (float32) | 95.81 MiB | `pixels_polygon.npz`: **170,941 pixels**, X=(170941, 24, 14), from 5,152 fields |
| Wide feature matrix | *(in memory only — never written)* | 0 | — | — | 5,188 x 540 cols built at train time (`dataset.py:62-79`) |
| GEE download cache | `data/features/_chunks_*` | 120 CSV + 47 NPZ | chunked CSV/NPZ | **247.39 MiB** | Duplicates of the assembled files (current-config sets verified identical); 2 stale 15-day sets (67,444 rows each) from an earlier configuration |
| Comparison models | `outputs/polygon/`, `outputs/point/` | 1 joblib each | joblib (XGBoost) | 13.18 / 13.04 MiB | 540-feature XGB, 10 classes |
| Final ensemble | `outputs/final/` | joblib + JSON + CSV | joblib | 39.86 MiB | Field XGB + TempCNN (444,810 params) + pixel XGB; `test_predictions.csv` 1,604 rows |
| Reports/QC | `outputs/` | JSON/TXT/PNG/CSV/log | mixed | ~1.1 MiB (+ models) | metrics, confusion PNGs, signatures/separability/importance per sampling, `label_review.csv` (884 rows) |

Extension census highlights: `.csv` 154 files / 244.6 MiB (mostly chunks), `.npz` 48 / 191.7 MiB, `.joblib` 3 / 66.1 MiB, `.gpkg` 3 / 6.4 MiB. **No parquet, no HTML reports, no `.pth/.pt` files anywhere** — the TempCNN exists only pickled inside the final joblib.

### 2.1 Raw data

`farm_boundaries_FINAL_Squares_27Oct_updated.zip` (root, 1.36 MiB) contains `.dbf/.shp/.shx/.prj`; the extracted copies in `data/raw/` are byte-identical. 5,910 polygons, 39 attributes (DBF-truncated names; Gujarati `Crop Nam_1` column is mojibake — no `.cpg` declares encoding; all English label fields read cleanly). Season distribution: Rabi 2022-23 **5,279**, Kharif 2026 376, Summer 2023 203, Kharif 2024 22, Rabi 2024-25 16, Summer 2025 7, Kharif 2025 4, Rabi 2023-24 2, Kharif 2023 1. Original `split`: train 4,099 / test 1,811 (all seasons).

### 2.2 Cleaned labels (`data/interim/labels.gpkg`, 5,188 rows)

Filter funnel (replicating `labels.py:41-49` reproduces the artifact field-for-field):

| Step | Remaining | Dropped |
|---|---:|---:|
| Raw shapefile | 5,910 | — |
| `season_year == "Rabi 2022-23"` | 5,279 | 631 |
| `train_ok == True` | 5,210 | 69 |
| `crop_type == "Mono"` | 5,210 | 0 (all Rabi-22-23 rows are Mono; the 13 intercrop rows are other seasons) |
| Exclude Home / Fallow Land / Other Crop / Vegetables | 5,188 | 22 |
| Valid geometry | 5,188 | 0 |
| Rare crops (<30 **train** fields) -> "Other" | 5,188 | 0 (grouping only) |

Result: **train 3,584 / test 1,604**, 46 original crops -> 10 model labels, 9 districts, 771 villages, all Rabi 2022-23, all Mono, all `train_ok`. Note: `train_ok`/QC flags are read from the shapefile, not computed here; upstream QC derivation is not in this repo. All 5,188 retained fields are `Status=Pending`, `Quality=Non-QC` in the raw file (columns dropped on load) — i.e. survey labels are unverified by any second pass in this data.

### 2.3 Feature artifacts

- **Signature tables** `data/features/signature_table_{polygon,point}.csv`: 124,512 rows x 28 cols = `field_id, sample_mode, t, date` + 22 features (NDVI, EVI, NDMI, NDRE, SAVI, GNDVI, VV, VH, VH_VV, RVI, B1, B2, B3, B4, B5, B6, B7, B8, B8A, B9, B11, B12) + `n_valid_s2, n_valid_s1`. **No label/split column** (joined at train time). Dates: 24 periods, 2022-09-06..2023-04-24 midpoints. Missingness: NDVI 8.5%, VV (Sentinel-1) 48.6%.
- **Pixels** `data/features/pixels_polygon.npz`: `X` (170,941 x 24 x 14) float32 raw bands only (B1..B12 subset + VV/VH; indices computed later), `field_id`, `bands`, `dates`. 5,152 of 5,188 fields have >=1 pixel (36 have none: Wheat 12, Gram 9, Onion 8, Sorghum 3, Other 2, Cotton 1, Soybean 1; 22 train + 14 test — hence pixel members score 1,590 test fields). Pixels/field: mean 33.2, median 18, max 535; the 64px/field cap is applied in memory at training, not in the stored file. NaN: optical 9.2%, radar 44.4%.
- **Chunk cache** `data/features/_chunks_*` (247.4 MiB, 45% of `data/features`): per-chunk CSV/NPZ from resumable GEE downloads. Current-config sets are verified identical to the assembled files; the two `63acd897` sets (28.2 + 28.1 MiB) are a **stale 15-day/13-period configuration** from the first pipeline iteration and are never read by the current config. Reclaimable, but they are what makes reruns resumable.
- **Wide matrix is never saved**: 5,188 x 540 built in memory (`dataset.py:62-79`); confirmed by `feature_cols` (540) inside both comparison joblibs and the final bundle.

### 2.4 Model & report artifacts

| Artifact | Path | Size | Contents |
|---|---|---|---|
| Final ensemble | `outputs/final/model.joblib` | 39.86 MiB | dict `{field_model, field_cols(540), cnn, pxgb, classes, pixel_bands, metrics}`; loads **only with `src/` on sys.path** (TempCNN pickled as `croptype.pixel_model.TempCNNClassifier`) |
| Field XGB (polygon / point) | `outputs/{polygon,point}/model.joblib` | 13.18 / 13.04 MiB | `{model, model_name, feature_cols(540), classes, tag, metrics}` |
| Metrics | `outputs/final/metrics.json`, `outputs/{polygon,point}/metrics.json` | ~2.4 KB | per-member accuracy/macro-F1/kappa + by-confidence tables (final only) |
| Test predictions | `outputs/final/test_predictions.csv` | 376 KB | 1,604 rows: field_id, 10 class probabilities, label, predicted, confidence |
| Per-class reports | `outputs/{polygon,point}/report.txt` + `confusion.png` | 1.2 KB / ~115 KB | precision/recall/F1/support for comparison XGBs; **no final-ensemble confusion artifact** (recomputable from test_predictions.csv) |
| Signatures/separability | `outputs/{polygon,point}/signatures*.csv/png`, `separability.csv`, `importance*.csv` | ~2 MiB per mode | per-crop median/IQR signatures (240 rows), JM distances (990 pairs), feature importances (540 + 34 aggregated) |
| Label QC | `outputs/label_review.csv` + `summary.txt` + `_run.log` | 231 KB | 884 flagged fields (17.0%) whose signatures contradict the surveyed crop |
| Notebook | `Crop_Type_Classification_Technical_Notebook.ipynb` | 0.84 MiB | 56 cells documenting/recomputing the Nov-5 run from the artifacts above; executed outputs match disk artifacts |

Git state: only code/config/notebook/old PDF tracked (23 files); all data, chunk caches, models and outputs are gitignored. Two project commits (2026-11-06, 2026-11-16). There is **no project venv** and no lockfile (see §10).

---

## 3. Training data construction

### 3.1 Sampling geometries (`geometry.py`)

- **Polygon (used by the final ensemble):** field polygon buffered inward by 10 m (whole shrunk polygon in `inner` mode; a largest-inscribed-square mode exists but is inactive). Median ~16.9 pixels/field; 663 tiny fields keep the raw polygon (`no_buffer_small_field`).
- **Point (comparison only):** 30x30 m square around the GPS survey point, clipped to the polygon when possible (median 8.4 px). Point-XGB scored 0.6278 vs polygon-XGB 0.6209 — comparable; polygon chosen for deployment because new fields have no GPS point.

### 3.2 Earth Engine extraction (`gee_extract.py`, project `job-portal-464909`)

- **Periods:** 24 x 10-day steps, 2022-09-01 -> 2023-04-30 nominal (last period ends 2023-04-29; sub-half-step stub dropped). September start deliberately includes preceding kharif/land-preparation signal.
- **Sentinel-2:** `COPERNICUS/S2_SR_HARMONIZED` inner-joined to Cloud Score+ (`cs_cdf >= 0.60`); reflectance/10000; 6 indices computed **per image before compositing** (NDVI, EVI, NDMI, NDRE, SAVI, GNDVI); per-period per-pixel **median**.
- **Sentinel-1:** `COPERNICUS/S1_GRD`, IW, VV+VH, `DESCENDING` orbit only; mask > -30 dB; dB->linear, period **mean in linear**, back to dB; derived `VH_VV = 10log10(VH/VV)`, `RVI = 4*VH/(VV+VH)`.
- **Field table:** `reduceRegions` median+count at 10 m over the sampled geometry -> long CSV (124,512 rows/mode) with `n_valid_s1/s2` counts.
- **Pixels:** `sampleRegions` on raw bands only (14), reshaped (pixels x 24 x 14) -> NPZ. Chunked (150 fields/request field-level; ~3,500 px/request pixel-level), 6 workers, 4 retries with backoff. Chunk cache key does **not** include sampling geometry/shapefile content (see §10).

### 3.3 Key configuration (`config.yaml`)

Season `Rabi 2022-23`, window above; `min_class_count: 30`, `other_policy: group`; exclusions Home/Fallow Land/Other Crop/Vegetables; `only_train_ok`, `only_mono`; polygon buffer 10 m (`mode: inner`); cloud threshold 0.60; S1 `DESCENDING`; XGBoost 800 trees/depth 6/lr 0.05/subsample 0.8/colsample 0.4; RF 500 trees/min_samples_leaf 2; `max_pixels_per_field: 64`; TempCNN epochs cap 40; `random_state: 42` everywhere; `spatial_cv: false`; `use_given_split: true`.

### 3.4 Features

- **Field level (540):** 22 features x 24 dates = 528 (12 S2 bands B1..B12-subset, 6 indices, VV/VH/VH_VV/RVI) + 12 phenology features from the NDVI/VH curves (`ph_ndvi_max/min/amp/t_peak/auc`, greenup/senescence rates & timings, season length, `ph_vh_mean/std`). Gap-fill: drop field if >50% NDVI missing (0 fields dropped in practice), else bidirectional linear interpolation over time. Trees see raw features (no scaling).
- **Pixel level (21 x 24 = 504 flattened):** 14 raw bands + 7 locally computed indices (NDVI, EVI, NDMI, NDRE, SAVI, GNDVI, VH_VV; no RVI), clipped to ±50, time-interpolated (observed values untouched). TempCNN additionally per-channel standardises (train pixels+time).

---

## 4. Models

Final ensemble (`ensemble.py`), all trained on the **train split only** (3,584 fields):

| Member | Input | Training rows | Key hyperparameters | Class weighting | Early stop |
|---|---|---|---|---|---|
| **Field XGBoost** | 540 wide features/field | 3,584 fields | 800 trees, depth 6, lr 0.05, subsample 0.8, colsample_bytree 0.4, `multi:softprob`, hist, seed 42 | **Balanced** sample weights (`compute_sample_weight("balanced")`) | No (fixed 800 trees) |
| **TempCNN** | 21ch x 24 per pixel | 82,241 pixels / 3,206 fields (<=64/field; 10% of train fields held out for validation) | 3x[Conv1d k5 -> BN -> ReLU -> Dropout .3] (64 ch) -> FC256 -> FC10; **444,810 params**; AdamW lr 1e-3, OneCycle (max 3e-3), wd 1e-4, batch 512, Gaussian noise σ0.03, <=40 epochs | **Field-equal x class-equal** pixel weights in weighted CE | **Yes** — val pixel accuracy, patience 6 (best epoch 8 @0.665, stopped 14) |
| **Pixel XGBoost** | flattened 21x24=504/px | same 82,241 capped pixels (validation fields also excluded) | 500 trees, depth 8, lr 0.08, subsample 0.7, colsample 0.3, max_bin 128 | **Same field×class-equal weights** | No (fixed 500 trees) |

- **Combination:** unweighted average of the three probability vectors (`combine()`, `ensemble.py:128-134`); fields without pixels average over available members only. Pixel members score **all** test pixels (cap is training-only) and vote by averaged per-pixel probabilities per field.
- **Calibration: none.** No Platt/isotonic/temperature fitting anywhere; "confidence" is the raw averaged max-probability. Treat confidence tiers as ranking scores, not probabilities.
- **Comparison models** (not in the ensemble): nearest-median-signature classifier (0.418-0.420), RandomForest balanced_subsample (0.578-0.587), per-mode XGBoost (0.621 polygon / 0.628 point). The shipped per-mode `model.joblib` is the best comparison model by test macro-F1 (XGB in both modes) — note this selection reads the test set, acceptable for a comparison table but not a held-out selection protocol.
- **Split hygiene:** pixels inherit their field's split (field-disjoint by construction); the CNN's 10% validation holdout is by field (random, not stratified). No duplicate geometries/centroids/`field_id`s across splits; nearest train centroid to a test field: median 1,356 m, 18 fields (1.1%) <100 m, none <30 m.

---

## 5. Evaluation results (held-out test, n=1,604 fields)

| Model | n | Accuracy | Macro-F1 | Weighted-F1 | Kappa |
|---|---:|---:|---:|---:|---:|
| **Final ensemble** | 1,604 | **0.6297** | 0.5156 | 0.622* | 0.5609 |
| Field XGBoost (= polygon XGB) | 1,604 | 0.6209 | 0.5206 | 0.6143 | 0.5506 |
| TempCNN | 1,590 | 0.6239 | 0.5238 | — (not saved) | 0.5608 |
| Pixel XGBoost | 1,590 | 0.6082 | 0.4749 | — (not saved) | 0.5326 |
| Point XGB (comparison) | 1,604 | 0.6278 | 0.5018 | 0.6188 | 0.5591 |
| RandomForest (point/polygon) | 1,604 | 0.5873 / 0.5779 | 0.4436 / 0.4455 | 0.5721 / 0.5644 | 0.5097 / 0.4990 |
| Signature prototype | 1,604 | 0.4202 / 0.4177 | 0.3441 / 0.3342 | 0.4334 / 0.4293 | 0.3365 / 0.3335 |

\*Ensemble weighted-F1 recomputed from `test_predictions.csv`. Pixel members: n=1,590 (14 test fields have no pixels).

**Accuracy by confidence threshold (ensemble):**

| Threshold | Fields kept | Accuracy |
|---|---:|---:|
| >= 0.4 | 87.3% | 0.683 |
| >= 0.5 | 76.7% | 0.709 |
| >= 0.6 | 64.5% | 0.751 |
| >= 0.7 | 53.2% | 0.786 |
| >= 0.8 | 40.3% | **0.833** |
| >= 0.85 | 31.5% | 0.860 |
| >= 0.9 | 21.8% | 0.862 |

**Per-class performance (final ensemble; support = test fields):**

| Class | Support | Precision | Recall | F1 |
|---|---:|---:|---:|---:|
| Wheat | 379 | 0.668 | 0.668 | 0.668 |
| Gram | 331 | 0.630 | 0.740 | 0.681 |
| Onion | 245 | 0.753 | 0.710 | 0.731 |
| Sorghum | 170 | 0.555 | 0.506 | 0.529 |
| Maize | 132 | 0.596 | 0.470 | 0.525 |
| Other | 128 | 0.545 | 0.430 | 0.480 |
| Cotton | 95 | 0.542 | 0.684 | 0.605 |
| Sugarcane | 83 | 0.580 | 0.783 | 0.667 |
| Soybean | 27 | 0.500 | 0.185 | 0.270 |
| Brinjal | 14 | 0.000 | 0.000 | 0.000 |

Largest confusions (ensemble): Wheat->Gram 52, Gram->Wheat 36, Sorghum->Gram 34, Wheat->Onion 29, Onion->Wheat 25. No per-class CNN/pixel-XGB reports were saved (aggregate only) — a gap to close (§11).

---

## 6. Split integrity

The shipped `split` column was generated upstream (no generating code in this repo). As realised in the cleaned data it is **village-disjoint**: 540 train villages vs 231 test villages, **0 overlap** (also 0 on district|village). That is stronger than the "field-level split" the config comment claims. However districts overlap almost completely (7 of 9 test districts in train; 26/27 talukas overlap), so the test measures *unseen villages in seen districts*, not unseen regions. A village-grouped CV (`StratifiedGroupKFold`, `train.py:81-99`) exists but is **disabled** (`spatial_cv: false`) and no CV artifact was saved. Fallback random split in code is field-level — and note the final ensemble ignores `use_given_split` entirely (hardcodes `split=="train"`), so toggling the flag would silently not affect the shipped ensemble.

---

## 7. Class imbalance — deep dive

### 7.1 Counts before grouping (46 original crops, train/test/total)

Kept as own classes (>=30 **train** fields): Wheat 867/379/1,246 · Gram 716/331/1,047 · Onion 529/245/774 · Sorghum 374/170/544 · Maize 335/132/467 · Cotton 229/95/324 · Sugarcane 190/83/273 · Soybean 50/27/77 · Brinjal 32/14/46.

Merged into "Other" (37 crop types, train/test/total): Groundnut 29/12/41 · Tomato 26/15/41 · Chilli 26/14/40 · Sunflower 28/8/36 · Turmeric 24/12/36 · Watermelon 16/9/25 · Sugarbeet 15/9/24 · Mango 8/8/16 · Lemon 12/1/13 · Banana 10/2/12 · Ginger 8/3/11 · Grape 6/5/11 · Papaya 7/3/10 · Pomegranate 5/3/8 · Tur 6/2/8 · Potato 3/4/7 · Cabbage 4/2/6 · Cauliflower 5/1/6 · Indian Bean 3/1/4 · Bajra (Fodder) 3/1/4 · Fenugreek 3/1/4 · Cucumber 2/1/3 · Bitter Gourd 1/2/3 · Sponge Gourd 2/0/2 · Nagli/Ragi 2/0/2 · Garlic 2/0/2 · Sorghum (Fodder) 2/0/2 · Okra 1/1/2 · Pumpkin 0/2/2 · Coriander 0/2/2 · Dragon Fruit 0/1/1 · Bajra 1/0/1 · Bottle Gourd 1/0/1 · Rose 1/0/1 · Maize (Fodder) 0/1/1 · Sesamum 0/1/1 · Tobacco 0/1/1.

Groundnut misses its own class by **one** training field (29 vs threshold 30).

### 7.2 Counts after grouping (the 10 model classes)

| Label | Train | Test | Total | Train % | Test % |
|---|---:|---:|---:|---:|---:|
| Wheat | 867 | 379 | 1,246 | 24.19 | 23.63 |
| Gram | 716 | 331 | 1,047 | 19.98 | 20.64 |
| Onion | 529 | 245 | 774 | 14.76 | 15.27 |
| Sorghum | 374 | 170 | 544 | 10.44 | 10.60 |
| Maize | 335 | 132 | 467 | 9.35 | 8.23 |
| Other | 262 | 128 | 390 | 7.31 | 7.98 |
| Cotton | 229 | 95 | 324 | 6.39 | 5.92 |
| Sugarcane | 190 | 83 | 273 | 5.30 | 5.17 |
| Soybean | 50 | 27 | 77 | 1.40 | 1.68 |
| Brinjal | 32 | 14 | 46 | 0.89 | 0.87 |
| **Total** | **3,584** | **1,604** | **5,188** | | |

### 7.3 Imbalance metrics

- Head-to-tail ratio (train): **867 / 32 = 27.1x** (Wheat/Brinjal); same overall (1,246/46).
- Top-2 classes (Wheat+Gram) = **44.2%** of train; top-4 = 69.4%.
- Shannon entropy of train distribution H = 2.029 nats -> **effective classes exp(H) = 7.61 of 10** (normalised entropy 0.881).
- "Other" share: **7.5%** overall (7.31% train, 7.98% test) — the 6th largest "class", larger than Cotton/Sugarcane/Soybean/Brinjal.
- Smallest test support: Brinjal 14 fields; Soybean 27. Every within-Other constituent crop has test n <= 15.

### 7.4 The "Other" class

- **Definition:** union of the 37 crop types in §7.1 (each <30 train fields). 7 of them have zero test fields (train-only).
- Ensemble performance on Other: P 0.545 / R 0.430 / F1 0.480 (55/128 correct). True-Other errors go mainly to Sorghum (12), Onion (11), Sugarcane (11), Gram (11), Wheat (10). Predicted-Other is dominated by true Brinjal (8/14) and Onion (10).
- Within Other (test): Tomato recalled as Other 53% (8/15), Chilli 50% (7/14), Watermelon 67% (6/9), Groundnut only 25% (3/12); Sugarbeet goes mostly to Sugarcane (7/9).
- Structurally, Other has **no single spectral signature** (37 crops), so its ceiling is limited by heterogeneity, not just sample size. It should be reported to users as "rare crop / cannot name more specifically" — which is how the deploying product now presents it (always listed last).

### 7.5 How imbalance is handled in training (code-verified)

| Member | Mechanism | Evidence |
|---|---|---|
| Field XGBoost | `compute_sample_weight("balanced")` | `ensemble.py:73`, `train.py:106` |
| TempCNN | Same field×class-equal pixel weights × weighted cross-entropy; plus <=64 px/field cap | `pixel_model.py:80-88,132-148`, `ensemble.py:88-95` |
| Pixel XGBoost | Same weights on capped pixels | `pixel_model.py:80-88`, `ensemble.py:102` |
| RandomForest (comparison) | `class_weight="balanced_subsample"` | `train.py:43` |
| Signature (comparison) | None (one prototype per class) | `signatures.py:108-114` |

Pixel weighting is two-level: 1/pixels-in-field (each field counts equally regardless of size), then per-class normalisation (each class sums equally) — the right construction for pixel models. **Not used anywhere:** SMOTE/oversampling, focal loss, `scale_pos_weight`, `WeightedRandomSampler`/balanced batching (CNN batches are plain random permutations), ensemble weight tuning (plain average), probability calibration.

### 7.6 Imbalance verdict

Handling is correct practice, outcomes are bounded by data: Brinjal (32 train fields) is **never** correctly predicted by the ensemble (0/14) despite balanced weighting — 32 possibly-noisy fields cannot create signal; Soybean recall is 0.185. The one-line summary of the imbalance tax: accuracy 0.630 vs weighted-F1 0.622 vs **macro-F1 0.516**. Excluding Brinjal's zero, ensemble macro-F1 would be ~0.573 (derived) — i.e. a single 14-field class costs ~6 points of macro-F1. Brinjal and Soybean point estimates (test support 14 and 27) have very wide uncertainty and should not be quoted as reliable.

---

## 8. Label quality

- **884 of 5,188 fields (17.0%)** are flagged in `outputs/label_review.csv` where the model's out-of-fold prediction strongly contradicts the surveyed crop (train 601 / test 283).
- On flagged **test** fields the ensemble is right only **0.7%** of the time (vs 76.3% on non-flagged); flagged fields account for **47.3%** of all test errors. Either ~15% of survey labels are wrong (mislabeled crop, wrong polygon, GPS/survey mismatch), or the model systematically fails on a recognisable sub-population — the flag is model disagreement (OOF), not verified relabelling, and no photo-review outcome is stored in the repo.
- All retained labels are `Status=Pending / Quality=Non-QC` upstream (unverified), and the QC derivation of `train_ok` is not in this repo.
- Notebook experiments (unverifiable from artifacts, §11): training on de-flagged labels scored *lower* (0.60-0.61), suggesting flagged fields are not purely noise or that removing them biases the distribution.

---

## 9. Deployment in Farmland Insights (is the integrated model "working right"?)

- **Byte-identity:** source `outputs/final/{metrics.json,summary.txt,test_predictions.csv,model.joblib}` are MD5-equal to the Farmland `app/ml_data/` copies; all 12 vendored `croptype/*.py` files are MD5-equal to `src/croptype/*.py`.
- **Loadability gotcha:** the final bundle pickles the TempCNN class by module path — it loads only with the vendored `src` (here `app/ml_data`) on `sys.path`. The integration handles this; a bare `joblib.load` elsewhere fails with `ModuleNotFoundError: croptype`. There are no standalone `.pth` weights.
- **Behavioural verification (integration):** held-out demo fields reproduce the source test predictions exactly (60/60 in earlier integration testing); live end-to-end runs on 2025-26 imagery produce sane per-crop distributions.
- **Two deployment deltas to be aware of (by design, but distributional):**
  1. **Season shift:** trained on Rabi 2022-23 signatures; deployed on Rabi 2025-26 (latest completed season rule). No later-season labelled validation exists — accuracy on 2025-26 is *assumed* similar, not measured. Sowing-date/weather drift will degrade this silently.
  2. **Sampling shift:** training used whole-polygon inner-buffer sampling; deployment classification of delineated fields uses eroded-core sampling (largest inscribed square of an eroded polygon) because source polygons are coarse. Sensible, but it is a train/inference geometry mismatch that has not been A/B-measured on labelled data.
- **Not part of this model:** boundary delineation uses a separate U-Net checkpoint (`best_model.pth`, peak+dry composites), evaluated separately (median IoU 0.689 on a 53-farm AOI). Do not conflate its metrics with classification accuracy above.
- Source-project `run.py predict` has never been run in this checkout (no `outputs/predictions/`); all production inference happens through the Farmland copy.

---

## 10. Reproducibility & engineering risks

1. **Seeds:** single master seed 42 (XGB/RF, splits, CV folds, CNN `torch.manual_seed`, pixel cap/sampling). No global numpy/python seeding; parallel tree reductions are not bit-pinned.
2. **Dependencies unpinned:** `requirements.txt` uses floors (`>=`) or nothing (`torch`, `numpy`, `earthengine-api` unpinned); no lockfile, no Python pin, no project venv. The actual run environment is recorded only in a notebook cell (py3.12.10, numpy 2.5.0, pandas 2.2.3, sklearn 1.9.0, xgboost 3.4.1, torch 2.13.0+cpu, ee 1.7.33). Documented run-to-run noise: a second full run scored 0.637 vs 0.630 with "identical" inputs.
3. **GEE drift:** living collections (`COPERNICUS/S2_SR_HARMONIZED`, `S1_GRD`) are unpinned (Cloud Score+ carries V1); fixed historical window limits new-data influx but archive reprocessing can still change values. No source-image snapshot/hash is stored, so fresh downloads cannot be verified bit-identical to the cached tables.
4. **Chunk-cache key flaw:** cache tag hashes season window + GEE settings + chunk ids, but **not** sampling geometry (buffer/mode/square), shapefile content, or label set. Changing those silently reuses stale chunks (the docstring claim only holds for included keys). The two stale 15-day chunk sets on disk are evidence this has already happened once.
5. **Dead code:** `features.py:24` `compute_indices()` is defined but never called (GEE-side and pixel-side duplicates are used) — three index implementations to keep in sync.
6. **Test selection:** comparison "best model" per mode is selected by test macro-F1 (`train.py:123-130`); the final ensemble itself is not test-selected, but comparison tables should be read as mildly optimistic.
7. **Artifact portability:** final joblib requires importable `croptype` + compatible sklearn/xgboost/torch versions; no version stamp inside the bundle.
8. **Tests:** 3 tests in `tests/test_pipeline.py` (synthetic end-to-end with fake GEE, period stub, interpolation guard). No assertions on label funnel counts, Other grouping, weighting correctness, GEE extraction, `gap_fill` drop rule, phenology values, split methods, or CLI predict. The synthetic e2e skips entirely if the shapefile is absent.

---

## 11. Documentation discrepancies (for the reviewer)

| Source | Status |
|---|---|
| `README.md` (source project) | Accurate for the current pipeline (counts, 63% headline, confidence tiers, Other grouping, 17% label-review flag). Minor omissions only (e.g. pixel training excludes the CNN-validation fields). |
| Technical notebook (56 cells, saved 2026-11-16, 11 days after the run it documents) | Faithful snapshot: every cross-checked printed output matches on-disk artifacts. Its §14 development-experiment numbers (concat sampling 0.631, averaged sampling 0.635, de-flagged training 0.60-0.61, merged look-alike classes 0.687, second-run 0.637, both-orbits identity) exist **only** in notebook markdown — no code path or artifact regenerates them. Treat as unverified history. |
| `Crop Type Classification - Project Report.pdf` (3 pp.) | **Stale — describes a superseded first generation:** 15-day composites/13 dates (298 features), square sampling (median 4.6 px), Soybean recall 11%, 34% radar missing, "unseen-village" numbers from a CV protocol not in current artifacts, and a next-steps list that the current code already implements. Do not quote it for current settings. |

---

## 12. Recommendations (priority order for the senior reviewer)

1. **Validate on a later season before trusting deployment accuracy.** Label a modest Rabi 2025-26 (or 2024-25) field set (even 300-500 fields across the same districts) and measure the deployed ensemble + core-sampling path end-to-end. This is the single largest unknown.
2. **Resolve Brinjal/Soybean/Other explicitly:** either collect targeted training data (Brinjal needs >>32 fields), merge Soybean into a defensible grouping, or drop Brinjal as a predicted class and fold it into Other. Groundnut (29 train) is the marginal case worth a decision. Quote macro-F1 with and without Brinjal until then.
3. **Calibrate confidence.** Fit temperature/isotonic calibration on a validation split and report ECE; current "confidence" is an uncalibrated average — threshold-based accuracy tiers are useful, probabilities are not literal.
4. **Save per-member diagnostics:** per-class reports + confusion CSVs for CNN and pixel-XGB (currently aggregate-only), ensemble confusion CSV, and the spatial-CV result (enable `spatial_cv` once and store it). Add a calibration curve artifact.
5. **Pin the environment:** lockfile (uv/pip-tools) + recorded versions inside the bundle; store a GEE snapshot manifest (collection ids + image counts/dates per period) with each training run.
6. **Fix the chunk-cache key** (include sampling geometry + shapefile hash + label-set hash) and delete the stale 63acd897 chunk sets (~56 MiB) once confirmed unneeded.
7. **Label-quality pass:** photo-review a sample of the 884 flagged fields (the shapefile carries `image_url`); even 100 reviewed fields would distinguish "labels wrong" from "model blind spot" and set a realistic accuracy ceiling.
8. **Remove dead code** (`features.py:compute_indices` duplicate) and add tests for: label funnel counts, Other grouping (train-only counting), sample weighting values, `gap_fill` drop rule, `combine` missing-member behaviour, cache-key invalidation.
9. **Add a venv + lockfile to the repo** and stamp artifact metadata (git commit, config hash, library versions) inside `model.joblib`.
10. **Refresh or retire the project PDF** so no stale 15-day/square numbers circulate; link the PDF/notebook to the exact run artifacts they describe.

---

## Appendix A — Artifact hashes (SHA-256, first 16)

| File | SHA256[:16] | Size |
|---|---|---|
| `outputs/final/model.joblib` | `16aea476f81fa7f8` | 41,793,040 B |
| `outputs/polygon/model.joblib` | `6f6428b0af22930b` | 13,819,666 B |
| `outputs/point/model.joblib` | `af2c97d81ecc7eff` | 13,678,098 B |
| `data/features/pixels_polygon.npz` | `117f9e1c9a417f2f` | 100,460,660 B |
| Root shapefile zip | `7073018ea4f32df8` | 1,421,777 B |

## Appendix B — Module map (`src/croptype/`)

`config.py` (config loading) · `labels.py` (cleaning/grouping) · `geometry.py` (sampling) · `gee_extract.py` (GEE S1/S2 extraction, chunking) · `dataset.py` (gap-fill, wide matrix, phenology) · `signatures.py` (prototypes, separability) · `train.py` (comparison models, spatial CV) · `pixel_model.py` (pixel features/weights, TempCNN) · `ensemble.py` (final training, combining, label review) · `cli.py` (prepare/train/predict orchestration) · `features.py` (feature constants; one dead helper).

## Appendix C — What could not be verified

Upstream split generation and QC (`train_ok`) derivation (no code in repo); true label correctness (no photo-review outcomes stored); PDF-era numbers and notebook §14 experiment claims (no artifacts); square-mode sampling performance (inactive mode); CLI `predict` on real new fields (never run here); bit-identical GEE re-download today (no snapshot hash); TempCNN epochs actually run from the artifact alone (cap stored, epoch count only in `_run.log`); calibration quality (no ECE/Brier computed anywhere); any accuracy on seasons/districts beyond the shipped test split.

*End of report. Prepared 2026-12-21 from a read-only audit of code, config, data artifacts and outputs; all counts measured on disk as described in each section.*
