# Farmland Insights

Grid-level crop intelligence for a farm boundary: satellite indices (Sentinel-1, Sentinel-2,
Landsat) + weather -> CPI scores and advisories. FastAPI backend, React frontend.

## Layout

| Path | What it is |
|---|---|
| `app/` | FastAPI backend (`/api/v1/analyze`, auth, satellite + weather services) |
| `app/ml/` | Crop-type model artifact and vendored feature helpers (see `docs/crop-type-integration-plan.md`) |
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

### Crop type

`POST /api/v1/crop-type` names the crop growing on one field. It reads the field's Sentinel-1/2
time series over the Rabi window (1 September to 30 April) that contains `end_date` (default:
today), and returns:

| Field | Meaning |
|---|---|
| `predicted_crop` | one of Brinjal, Cotton, Gram, Maize, Onion, Other, Sorghum, Soybean, Sugarcane, Wheat |
| `predicted_crop_category` | the advisory category of that crop, or `null` for "Other" |
| `confidence` | probability of the predicted crop |
| `probabilities` | all ten classes, highest first |
| `season_window_start` / `season_window_end` | the window actually read |
| `notes` | e.g. low confidence, outside the training season |

```json
{
  "farm_geojson": {"type": "FeatureCollection", "features": ["... one polygon ..."]},
  "end_date": "2026-02-01"
}
```

The model is a field-level XGBoost trained on the Rabi 2022-23 season in Maharashtra (10 classes,
540 features built from 24 ten-day periods; ~62% accuracy against unverified labels). It
**suggests** a category — it does not fill in `crop_category` on `/analyze`. Artifacts live in
`app/ml/artifacts/crop_type/v1/` and are rebuilt with `scripts/build_crop_type_artifact.py`.
Extraction uses Earth Engine today (`CROP_TYPE_SOURCE=gee`, needs `EE_PROJECT_ID` or
`CROP_TYPE_GEE_PROJECT`); the STAC adapter is still to come. Extracted tables are cached under
`CROP_TYPE_CACHE_DIR`, so repeats of the same field and season are free. The design and the
remaining phases are in `docs/crop-type-integration-plan.md`.

In the app, `/analyze` accepts `"include_crop_type": true`; the prediction then joins the response
as `crop_type` (or `crop_type_reason` when it could not be computed), and appears both as a card in
the results and as a section in the downloaded report. The first request for a new field reads a
whole season of imagery and can take minutes; later requests for the same field and season hit the
cache. The accuracy of the model was checked against the training project's 1,604 held-out labelled
fields and reproduces the recorded metrics exactly (`docs/crop-type-validation.json`).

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

  "Other downloads" has "Download map data (GeoJSON)", "Download table (CSV)" and "Download map
  picture (PNG)".

## Tests

```bash
scripts/run_tests.sh            # backend (needs bash, e.g. Git Bash)
pnpm --dir frontend test        # frontend
```

## Configuration

Copy `.env.example` to `.env` (backend) and `frontend/.env.example` to `frontend/.env` (frontend).
