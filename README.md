# Farmland Insights

Grid-level crop intelligence for a farm boundary: satellite indices (Sentinel-1, Sentinel-2,
Landsat) + weather -> CPI scores and advisories. FastAPI backend, React frontend.

## Layout

| Path | What it is |
|---|---|
| `app/` | FastAPI backend (`/api/v1/analyze`, auth, satellite + weather services) |
| `tests/` | Backend tests (pytest) |
| `frontend/` | React + Vite + TypeScript UI (has its own README) |
| `scripts/` | Launchers and dev tools (see below) |
| `notebooks/` | A Jupyter notebook (and an HTML copy) that walks through the index accuracy pipeline step by step, with its outputs in `notebooks/outputs/` |
| `docs/` | Written documents: `requirements.md` (the formulas, thresholds and rules the analysis follows), `FRONTEND_BUILD_PROMPT.md` (the spec the UI was built to), the two change plans below, and `images/` (pictures used by those plans) |
| `docs/index-accuracy-improvement-plan.md` (and `.docx`) | Plan for making our NDVI, SAVI and related indices match the reference platform, and where we still differ |
| `docs/new-indices-and-rsm-integration-plan.md` (and `.docx`) | Plan of how radar soil moisture, picture layers, terrain and the NDVI anomaly were added (kept as a record) |
| `legacy/` | The original standalone pipeline (`farmland_insights.py`) and its docs, kept for reference |

## Satellite data source

Set `SATELLITE_PROVIDER` in `.env`:

- `gee` (default): Google Earth Engine, needs service-account credentials.
- `stac`: Microsoft Planetary Computer, free and no credentials. Implemented in
  `app/services/stac_service.py`. **This is the production path.**

The Earth Engine path is frozen: it still works as before, but the newer parts below (radar soil
moisture, picture layers, terrain, NDVI anomaly) are only produced with `stac`. With `gee` they are
skipped and the response says why.

## What the analysis returns

On top of the grid scores, `POST /api/v1/analyze` now also gives:

| Part | What it is | Where it lives |
|---|---|---|
| Indices | NDVI, SAVI, NDRE, **MSAVI2**, **CIre** (red-edge chlorophyll, no rating) plus the existing set | `app/services/stac_service.py` |
| `index_mode` | `standard` (L2A) or `farmonaut` (match the reference platform: L1C, SAVI on raw numbers) | request field |
| Radar soil moisture (**RSM**) | Sentinel-1 RTC, 24 months, one orbit, per cell; dry < 0.3, adequate 0.3 to 0.6, wet > 0.6. The only new index that joins a score (Water_Drought) | `app/services/radar_soil_moisture.py`, `radar` in the response |
| Picture layers | `rgb`, `rgb_enhanced` (ETCI contrast stretch) and `dem` as base64 PNG + bounds | `app/services/layers.py`, `layers` in the response |
| Terrain | 30 m surface model (Copernicus GLO-30), per-cell slope and relative height only for fields of 1 ha or more, no flow modelling | `app/services/terrain_service.py`, `terrain` in the response |
| NDVI anomaly | Cell NDVI against the same field in the same dates (+/- 15 days) of at least 3 earlier years; assumes the same crop | `app/services/ndvi_history_service.py`, `history` in the response |

Each new part fails softly: if one cannot be made, the rest of the answer is still returned and
the reason is given in that part (`reasons`).

Other endpoints:

- `POST /api/v1/forecast`: 7-day forecast, the past 5 days, and irrigate / spray advice. The rule
  values are in `app/data/forecast_rules.json`.
- `POST /api/v1/history/status` and `POST /api/v1/history/build`: state of a field's NDVI history and
  the request to build it. Building is done by the worker, not by the request.
- **ML crop-type ensemble** (`/api/v1/ml/*`): our trained Sentinel-1 + Sentinel-2 temporal-signature
  model (field XGBoost + TempCNN + pixel XGBoost, 10 Rabi classes, 63.0% held-out accuracy; 83.3% at
  confidence ≥ 0.8). `GET /ml/meta`, `GET /ml/report` (held-out metrics), `POST /ml/predict` (JSON
  series), `POST /ml/predict-upload` (signature CSV + optional pixel `.npz`), `POST /ml/predict-demo`
  (bundled held-out fields), `POST /ml/predict-geojson` (single field polygons via Earth Engine;
  needs EE credentials/`GEE_PROJECT`) and `POST /ml/cluster-geojson` (many farms at once: hybrid —
  ensemble prediction per farm plus signature clustering, where the signature is indices incl.
  Sentinel-1 + phenology clustered with PCA+KMeans). `GET /ml/sample-farms` serves the 451 bundled
  Dhandhuka farms. Clustering is automatic (cap 12) with a coverage guarantee: every crop with at
  least `max(5, 2% of farms)` predicted farms gets at least one named cluster, named by mean model
  probability. Signature sub-clusters that the model names with the same crop are then **merged
  into one cluster per crop** for display (backend merge step), so there is exactly one cluster per
  crop in the result; colours are reassigned after the merge by size order. **Agreement %** in the
  legend is the share of farms in that cluster whose **own** model prediction equals the cluster
  crop name — e.g. Gram (168 farms, 56% agree) means 94 farms were individually predicted Gram
  and 74 were predicted as other crops. The cluster flow uses **core-only signatures**: source
  polygons are coarse (median 5 vertices), so each farm is eroded adaptively (18% of its equivalent
  side, clamped to 15–40m) and the largest inscribed square core is sampled, so neighbour strips
  don't contaminate crop calls; single-farm `/ml/predict-geojson` is unchanged (10m inner buffer).
  Latest full 451-farm result (Sep 2025–Apr 2026, field member, core-only, merged): A Gram 168
  farms / 337.41ha / 56% agree / meanConf 0.603 `#7aa7d9`; B Cotton 84 / 220.6ha / 64% / 0.707
  `#7ac74f`; C Sorghum 73 / 148.23ha / 47% / 0.461 `#f2d13c`; D Wheat 48 / 103.03ha / 58% / 0.477
  `#e58bb0`; E Onion 34 / 49.5ha / 41% / 0.420 `#9b7bd4`; F Other 27 / 67.94ha / 48% / 0.474 `#e08a3c`;
  G Maize 17 / 30.42ha / 59% / 0.464 `#57b8a2`. Artifacts live in `app/ml_data/`; refresh them from the source project
  with `scripts/import_ml_model.py`. The service lazy-loads and falls back to the field-only bundle
  when torch is unavailable, so the API boots without ML deps. In the UI, **Download ML crop report**
  (Results panel) downloads separate ML pages that include the current field/crop/period from the
  existing report on page 1. The model itself is unchanged (weights/architecture/training untouched;
  crop-type project untouched, already pushed as CropType@1360501; artifacts copied to
  `app/ml_data`; only the inference season window shifted).
  - **Crop-cluster map (`/ml-clusters`, new tab):** open via the top-bar **Crop clusters ↗** link
    (also Results → **Open crop-cluster map ↗**). The page is a left control panel + map on the
    right: the left panel holds all controls (**Load Dhandhuka farms**, **Upload farms GeoJSON**,
    **Farms to check** incl. the First-50 quick preview, **Run identification**, and the downloads),
    and the map fills the right side. Run: `start-app.bat` → sign in (any email, dev) →
    **Crop clusters ↗** → **Load Dhandhuka farms (451)** → **Run identification** (~2 min full;
    First-50 quick preview is faster; the server caches repeats). Uploaded/loaded farm polygons
    have highlighted borders (2.2px base, 3.2px when selected). The legend is
    one checkbox per crop plus a **Select all** checkbox on top: ticking a crop highlights only
    its farms (others dim), and **Select all** shows every crop again. A farm popup shows
    its cluster crop vs this-farm crop.
  - **Field delineation (`/ml-delineate`, new tab):** a separate page in locked AOI mode,
    distinct from `/ml-clusters` (locked farm-polygons mode, unchanged pushed behaviour).
    Backend `POST /api/v1/ml/delineate-identify` uses the `best_model.pth` U-Net boundary
    detector (input: Sentinel-2 RGB peak-window composite upscaled x10/3 to ~3m, zscore
    norm; boundary prob threshold 0.3; watershed polygonize). Model weights/architecture
    are unchanged and the crop-type project is untouched. **Seed-splitting fix:** mega-components
    (interiors leaking through weak boundary gaps) are split at distance-transform peaks —
    this rescued the 47ha part-final AOI from 1 field to 12 fields. Quality on the 181ha
    test AOI vs 53 known farms: median IoU 0.564 with seed-splitting (0.617 gated-rectangle
    variant, 0.183 original SLIC). Latest part-final live result (47.4ha AOI, seed-split
    build): 12 delineated fields — Cluster A Sorghum 5 fields / 19.47ha / 80% agree /
    meanConf 0.506 · B Other 4 / 19.32ha / 50% / 0.320 · C Onion 3 / 8.45ha / 67% / 0.396
    (**agreement %** = share of fields in the cluster whose own model prediction equals
    the cluster crop name). Rectangular parcel output is being finalized; see code defaults
    (the part-final run itself measured median rectangularity 0.76; a previous gated run on
    the test AOI measured median rect 1.000, 83.6% >=0.95). Run: restart `start-app.bat` →
    sign in → top bar **Delineate fields ↗** (new tab) → **Upload AOI polygon GeoJSON** →
    **Run “Delineate + identify crops”** (several minutes; area limit 2,000 ha).

## NDVI history (database and worker)

The NDVI anomaly needs a store of past NDVI values per field. It uses SQLAlchemy:
PostgreSQL in production, SQLite for local work and tests. Set `DATABASE_URI`
(for example `postgresql+psycopg://farmland:farmland@db:5432/farmland`, or `sqlite:///history.db`
locally); without it the anomaly is simply reported as unavailable.

```bash
docker compose up db worker                       # PostgreSQL + the history worker
.venv\Scripts\python.exe -m app.worker --once     # one pass, no Docker (local)
```

The `HISTORY_*` and `RSM_*` settings (years, minimum years, window, cache days, and so on) are
listed in `.env.example`. A map-colour option for colour-blind users (and Good / Medium / Bad
symbols) is in the Map options panel of the UI (Accessibility > Colour-blind view) and applies to
every colour-scale map.

## Run it (Windows)

| Script | Purpose |
|---|---|
| `start-app.bat` (repo root) | Starts the backend and the UI, waits until both are ready and opens the browser. Real satellite and weather data, fake sign-in. |
| `scripts/run-satellite-check.bat` | Prompts for an area and dates, prints scenes found and all indices. No UI. |
| `scripts/run-dev.bat` | Real backend (needs PropelAuth settings in `.env`) + UI. |
| `scripts/run-demo.bat` | UI against a mock API with synthetic numbers. |

`scripts/dev_server.py` is local development only and must never be deployed.

## Using the app

- **Period:** separate Start date and End date fields (type or use the calendar), plus quick buttons
  from "Last 7 days" up to "Last 12 months". A period can be up to 366 days (a year); the end date
  cannot be more than 16 days ahead. For long periods the satellite values are the median of up to
  12 scenes spread across the period (about one per 6 days, fewer for short periods), and a full year
  takes roughly 15 to 30 seconds.
- **Map options** (top-right of the map, under the zoom buttons): *Base map* (show or hide it,
  switch between Streets, Satellite and Hybrid), *Data on the field* (grid cells with an opacity
  slider, the satellite pictures True colour, Enhanced true colour and Terrain (DEM) once the
  analysis has made them, and the farm boundary) and *Accessibility* (Colour-blind view).
- **Go to coordinates** (at the top of the Map options panel): type a latitude and longitude, for
  example `23.6025, 72.4025`, `23.6025N 72.4025E` or `23°36'9"N 72°24'9"E`.
- **Saved locations** (top of the Setup panel): save the field, crop, dates, grid size and results
  under a name and reopen them in one click. They are kept in your browser on this device.
- **Last session:** the app remembers your current field and settings and restores them when you
  reopen it.
- **Downloads:** the Results panel has two reports, each a self-contained web page (open it
  offline, email it, print it).
  - "Download summary (2 pages)" is the short version: how the field is doing and what to do
    first, with its own small map and the week's weather. Read this one first.
  - "Download full report" has everything: the field summary, scores, a page for each index, the
    satellite pictures, anomaly, terrain and weather when they exist, recommended actions, a table
    of every parameter (average, lowest and highest cell) and the values of every cell. Many pages.
  - "Download ML crop report" is the separate one-page ML report: the crop type the ML model
    identifies for this field (with confidence), plus the field's crop/period/grid from the
    analysis above. Nothing else. For many farms at once, use the separate crop-cluster map
    (`/ml-clusters`, top-bar **Crop clusters ↗**) instead — see the ML bullet above.

  "Other downloads" has "Download map data (GeoJSON)", "Download table (CSV)" and "Download map
  picture (PNG)".

## Tests

```bash
scripts/run_tests.sh            # backend (needs bash, e.g. Git Bash)
pnpm --dir frontend test        # frontend
```

## Configuration

Copy `.env.example` to `.env` (backend) and `frontend/.env.example` to `frontend/.env` (frontend).
