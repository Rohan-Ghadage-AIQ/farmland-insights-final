# Farmland Insights

Grid-level crop intelligence for a farm boundary: satellite indices (Sentinel-1, Sentinel-2,
Landsat) + weather -> CPI scores and advisories, plus ML field delineation and per-field crop
identification with per-crop spectral indices. FastAPI backend, React frontend, PDF reports.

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
- **ML crop identification + field delineation** (`/api/v1/ml/*`): our trained Sentinel-1 +
  Sentinel-2 temporal-signature ensemble (field XGBoost + TempCNN + pixel XGBoost). Ten classes:
  Brinjal, Cotton, Gram, Maize, Onion, **Other**, Sorghum, Soybean, Sugarcane, Wheat. "Other" is a
  training-time residual bucket — every crop type with fewer than 30 labelled training fields was
  merged into it — so a farm predicted "Other" is a rare crop the model cannot name more
  specifically (always listed last). Held-out test (1,604 fields): ensemble accuracy **63.0%**
  (macro-F1 0.516, kappa 0.561); at confidence >= 0.8 (40.3% of fields) accuracy is **83.3%**.
  Artifacts live in `app/ml_data/` (refresh from the source project with
  `scripts/import_ml_model.py`); the service lazy-loads and falls back to the field-only bundle
  when torch is unavailable, so the API boots without ML deps.
  - **Workspace flow (automatic):** draw or upload a farm polygon in the main workspace and run
    **Analyze**. As soon as the analysis completes, ML runs by itself inside that polygon:
    boundary delineation splits it into individual fields, each field's crop is identified from
    core-only Sentinel-1 + Sentinel-2 season signatures, fields are grouped into **one cluster
    per predicted crop**, and per-crop + per-cluster season indices are computed (NDVI, EVI, NDMI,
    NDRE, SAVI, GNDVI, VV, VH, VH_VV, RVI x mean/peak; median across farms). The card's button is
    then only a re-run/retry. Report downloads wait for an in-flight ML run, so the normal flow is
    just: **Analyze -> Download report (PDF)**.
  - **Clustering semantics:** a cluster is every farm predicted as that crop (argmax of the
    ensemble) — e.g. all Wheat-predicted farms form the Wheat cluster. Clusters are therefore
    homogeneous by construction (agreement 100%), the number of clusters always equals the number
    of distinct crops identified (including 1-farm crops, which are never absorbed into another
    crop), and "Other" always sorts last. Colours are deterministic per crop (`cropColor`, stable
    across runs/AOIs), separate from the legacy cluster palette in `color`.
  - **Season rule — latest completed Rabi imagery only:** crop identification needs the full
    24-period Sep-Apr season, so unfinished/future seasons are never used (rejected with a hint
    naming the latest completed season). In the workspace the season follows your Analyze period
    mapped to its Rabi season and capped at the latest completed one; the standalone ML pages use
    the latest completed season by default.
  - **Endpoints:** `GET /ml/meta`, `GET /ml/report` (held-out metrics), `POST /ml/predict` (JSON
    series), `POST /ml/predict-upload` (signature CSV + optional pixel `.npz`),
    `POST /ml/predict-demo` (bundled held-out fields), `POST /ml/predict-geojson` (single field
    polygons via Earth Engine; needs EE credentials/`GEE_PROJECT`),
    `POST /ml/cluster-geojson` (many farm polygons: identify + one cluster per crop + per-crop
    indices), `POST /ml/delineate-identify` (one big AOI polygon: delineate inner fields, then
    identify + cluster), `POST /ml/heatmaps` (per-index season heatmap PNGs for an AOI/season,
    cached), `POST /ml/report-pdf` (standalone ML PDF report from a processed result; optional
    heatmap pages), `GET /ml/sample-farms` (451 bundled Dhandhuka farms).
  - **Field delineation engine** (`app/services/crop_boundary/`, a self-contained shareable
    package): the `best_model.pth` U-Net boundary detector (input: Sentinel-2 RGB peak+dry window
    composites, mean-combined probabilities, threshold 0.4, upscaled x10/3 to ~3 m, zscore norm)
    -> watershed with seed-splitting -> morphological cleaning -> anchor-guided simplification
    (shared boundaries identical). Measured on the 53-farm Dhandhuka test AOI: **median IoU 0.689**
    (target bar 0.70). AOIs up to 2,000 ha; tiny AOIs (<5 ha) with no surviving segment fall back
    to the AOI itself as the single field. The DelAny-v2 model scored higher in evaluation
    (median IoU 0.736) but is AGPL-3.0 and is **not** integrated pending licence clearance (see
    the package README).
  - **UI pages:** top-bar **Crop clusters ↗** (`/ml-clusters`, farm-polygon mode: load the 451
    Dhandhuka farms or upload farm polygons, run identification, tick crops in the legend to
    highlight their farms) and **Delineate fields ↗** (`/ml-delineate`, one outer AOI polygon:
    delineate inner fields and colour them by crop). Both download the standalone ML PDF report
    and coloured GeoJSON; the ML PDF's instant button renders from the already-processed result
    (no re-identification), and the "with heatmaps" variant appends one heatmap page per index.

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
- **Downloads (PDF only):** every report button downloads a **PDF**, rendered server-side from
  the report HTML by headless Chrome/Edge (`POST /api/v1/reports/render-pdf`; set
  `FARMLAND_PDF_BROWSER` if the browser is not auto-detected). No HTML report downloads remain.
  - **"Download full report (PDF)"** — the complete report (**many pages**). When ML identification
    has run (it runs automatically after Analyze), the first pages after the cover are the ML
    pages: delineated-fields map coloured by crop with legend, clusters table, per-crop indices
    table, then one heatmap page per index; the usual field summary, scores, index pages,
    pictures, actions and cell table follow. Clicking download while ML is still running waits
    for it to finish.
  - **"Download summary (2 pages) (PDF)"** — the short version: how the field is doing and what
    to do first, with its own small map, the week's weather and (when ML ran) an ML crops line.
  - **"Download farmer report (PDF)"** — 2 pages of plain words for the farmer (field condition,
    what to do, weather); a **3rd ML crop page** ("What is growing where": crop map + list with
    acres, Other last) is included when ML identification ran. See
    `docs/farmer-report-2page-spec.md`.
  - **"Download ML crop report (PDF)"** — one page: the crop type the ML model identifies for
    this field (with confidence), plus the field's crop/period/grid from the analysis.
  - The ML card also has **"Download ML report (PDF)"**: the standalone ML PDF (map + clusters +
    indices) rendered instantly from the processed result. For many farms at once use the
    crop-cluster map (`/ml-clusters`, top-bar **Crop clusters ↗**).

  "Other downloads" has "Download map data (GeoJSON)", "Download table (CSV)" and "Download map
  picture (PNG)".

## Tests

```bash
scripts/run_tests.sh            # backend (needs bash, e.g. Git Bash)
pnpm --dir frontend test        # frontend
pnpm --dir frontend run typecheck
pnpm --dir frontend run build
```

Backend tests cover the analyze/forecast/history APIs, ML clustering + per-crop aggregation,
the crop-boundary package, PDF/heatmap endpoints (rendering is monkeypatched in tests; the
live path needs a Chrome/Edge binary on the server machine). Frontend tests cover the report
builders (ML-first page order, heatmap pages), PDF-only downloads, the ML card (automatic run
after Analyze, mid-run download wait, remount-safe result) and the farmer report.

## Configuration

Copy `.env.example` to `.env` (backend) and `frontend/.env.example` to `frontend/.env` (frontend).
