# Adding Radar Soil Moisture and New Layers: Change Plan

**What we are adding to Farmland Insights, what has to change, and why**

| | |
| --- | --- |
| Document | New indices and RSM integration: change plan |
| Version | 1.1, built and tested |
| Date | 26 November 2026 |
| Prepared by | AIQ Space Ventures, Farmland Insights team |
| Input | "Indices to Add in the Farmland Insights" (one page, six additions) and the request to add the Sentinel-1 RSM index |
| Intended readers | Client and management (main text); developers (sections 7 and Appendix A) |
| Status | **Built and tested on 26 November 2026** (see section 11, "As built"). All 11 decisions were recorded on 26 November 2026 (section 10); the four follow-up questions were answered on expert advice and can be changed. |

---

## 1. Summary

> **Reading note.** Sections 1 to 10 are the plan as it was signed off, written before the work, so they are in the future tense. **Section 11 says what was actually built, what was tested, and what is still open.**

We will add **seven things** to the platform: the Sentinel-1 radar soil moisture index (RSM) and the six items in the attached list. Production runs on the free **Planetary Computer** data source, so everything below is planned for that source.

| # | Addition | What it tells the farmer |
| --- | --- | --- |
| 1 | **RSM** (radar soil moisture) | How wet the top soil is, even under cloud |
| 2 | **RGB true-colour picture** | What the field actually looks like |
| 3 | **7-day weather forecast with advice** | When to irrigate or spray |
| 4 | **MSAVI2** | Crop vigour in young crops with bare soil showing |
| 5 | **DEM** (elevation, low spots) | Where water collects or floods |
| 6 | **NDVI anomaly** | Whether the field is worse than its own usual |
| 7 | **CIre** (red-edge chlorophyll) | Nitrogen status in dense crops such as sugarcane |

**What we found while checking:**

- **RSM is feasible on the free source.** The tomato field has 28 Sentinel-1 passes in the last 12 months, all from one orbit track, and reading them takes about 13 seconds in a test. A working prototype follows the soil moisture of the weather model with a correlation of **0.74** (section 5.1).
- **Four of the seven change what the system can return.** Today the API returns one number per grid cell. RGB and DEM are **pictures**, the forecast is a **table for the whole farm**, and NDVI anomaly needs a **stored multi-year history**. These need new parts in the API, the map and the report, not only new formulas.
- **Small fields limit two of the items.** The DEM has 30 m pixels, so a 1,400 m² field covers about 1.6 pixels, and CIre uses 20 m bands that have no clean pixel on a field this narrow. We will show a clear note instead of an unreliable number.

**Order:** four phases, from quick wins to calibration (section 8). All eleven decisions are recorded (section 10). You also asked for four items from the reference report. Past 5-day weather graphs and a colour-blind view are small and scheduled. The ETCI map turned out to be an *enhanced true-colour picture*, so it is built together with the RGB picture. Soil organic carbon (SOC) is deferred until soil samples exist (section 5.8).

---

## 2. What we are adding, and what changes for each

| # | Addition | New data needed | Today in the platform | Size |
| --- | --- | --- | --- | --- |
| 1 | RSM | Sentinel-1 RTC, 24 months of passes | Built only for Earth Engine; missing on Planetary Computer; not scored | Medium |
| 2 | RGB picture | None (red, green, blue bands already read) | Bands read, no picture returned | Medium (shared with DEM) |
| 3 | 7-day forecast | Open-Meteo forecast (already used) | Forecast fetched only for dates inside the analysis period; no wind, no rain chance, no outlook | Medium |
| 4 | MSAVI2 | None (bands already read) | Not calculated | Small |
| 5 | DEM | Copernicus DEM 30 m (free) | Nothing | Medium |
| 6 | NDVI anomaly | 3+ years of Sentinel-2 history per field | Nothing stored; current VCI uses fixed limits, not history | Large |
| 7 | CIre | Sentinel-2 band B07 (not read today) | Not calculated | Small (code), large (calibration) |

The attached list gives priorities 1 to 3. In section 8 we group the work by what depends on what, so the order differs slightly from the priority numbers, with the reasons given there.

---

## 3. First four decisions

The full list of eleven decisions, with later answers, is in section 10.

| Question | Your answer | What it means |
| --- | --- | --- |
| Which data source runs in production? | **Planetary Computer only** | We build RSM and every new layer there. The Earth Engine code is left as it is and is not extended (confirm in section 10). |
| How do we define the "usual" for NDVI anomaly? | **The same field, same dates, past 3+ years** | The field's own history is the baseline. It needs a stored history and a background job. |
| How do pictures reach the report and map? | **Images inside the API response** | RGB and DEM come back as small PNG files with their map bounds. No file storage service is needed. |
| How much forecast do we build? | **Outlook plus irrigate / spray advice** | Seven days of weather, plus simple rules such as "rain expected, hold irrigation". |

---

## 4. How the system changes

![Data sources, new processing and what the user gets](images/new-indices/02-what-changes.png)

*Figure 1. Everything in blue is new. The Sentinel-2 indices, Landsat temperature and weather period means stay as they are.*

The response of the analysis gets three kinds of content instead of one:

1. **Per-cell numbers (as today):** new entries for MSAVI2, CIre, RSM, NDVI anomaly and elevation values.
2. **Picture layers (new):** RGB and DEM, each a small PNG with its map bounds.
3. **Farm-level block (new):** the 7-day forecast and its advice, for the farm as a whole, not per cell.

---

## 5. Item by item

### 5.1 RSM: radar soil moisture on Planetary Computer

**What it is:** a 0 to 1 scale for how wet the top few centimetres of soil are *compared with the field's own driest and wettest radar reading over the past year*. 0 is the driest, 1 the wettest. It is **relative to the field**, not a measurement in percent. Radar sees through cloud, so it works in the monsoon when optical images fail.

**Why it matters:** soil moisture is the main input for irrigation decisions, and in the monsoon the optical indices (NDMI, NDWI) are often missing.

**Where we start from:** the Earth Engine version already exists in `gee_service.py`. The Planetary Computer version does not: its radar code returns a median of vegetation indices and no RSM. The report text even says RSM is "only computed by the Earth Engine data source".

![RSM from Sentinel-1 on the free data source and Open-Meteo soil moisture for the same field](images/new-indices/01-rsm-prototype.png)

*Figure 2. Prototype on the tomato field. The blue dots are RSM from 28 Sentinel-1 passes. The grey line is the weather model's soil moisture. The two move together: dry from December to May, wet in the monsoon (June to September).*

**What the prototype showed:**

| Check | Result |
| --- | --- |
| Radar passes in 12 months | 28, from one orbit track (descending, orbit 136) |
| Time to read them | About 13 seconds for both polarisations (RSM needs only VV), 4 parallel reads |
| Wet / dry range of the field | VV from -13.4 dB (dry end) to -8.4 dB (wet end): 5.0 dB spread |
| Agreement with the weather model | Correlation 0.74 with Open-Meteo soil moisture (0 to 7 cm); 0.68 with rain in the previous 3 days |
| Seasonal pattern | Average RSM 0.73 in June to September, 0.28 in other months |
| 24 Nov 2026 | RSM 0.21 (dry) |

The correlations come from one field and one year, so they are an encouraging sign, not proof of accuracy. The plan includes checking more fields (section 9).

**What we will build:**

1. **Read 24 months of VV radar passes** (about 56 for this field) from `sentinel-1-rtc`, keeping only the **orbit track** of the chosen pass. Different tracks view the field at different angles, which changes the readings.
2. **Average the radar power over the clean pixels of each cell first**, then convert to decibels. Pixel-to-pixel noise (speckle) inside the field is about 1.7 dB, so single pixels are too noisy to scale directly. The Earth Engine version scales each pixel separately; this version averages first.
3. **Scale each cell** between its own 5th (dry) and 95th (wet) percentile of the 24 months, limited to 0 to 1.
4. **Leave the value empty** when the wet-dry spread is under 1 dB, as the Earth Engine version does.
5. **Report the radar date used** and how many passes the reference held, so the reader knows how solid the scale is.
6. **Flag low confidence** when the crop canopy is dense (a thick canopy hides the soil signal). The limit is proposed at NDVI above 0.6.
7. **Add RSM to scoring and advice** (it has neither today): a place in the Water and drought score and three bands, **dry** (below 0.3), **adequate** (0.3 to 0.6) and **wet** (above 0.6), each with a short action text. RSM is the only new index that changes a score (section 10).
8. **Cache the 24-month reference per field** (proposed 30 days) so repeated analyses do not re-read two years of passes.

> **Where we differ from the Earth Engine version, and why:**
> - Radar data: Planetary Computer provides terrain-corrected radar (RTC, linear power), Earth Engine provides uncorrected GRD in decibels. Because RSM scales each field against its own range on one orbit track, the difference largely cancels, but the two sources will not give identical numbers.
> - Averaging order: we average first, then scale. On 24 Nov this gives RSM 0.21; scaling every pixel first and averaging after gives 0.32 on the same data. Averaging first is steadier on small fields.
> - Reference length: 24 months instead of 12, so the 5th and 95th percentile rest on about 56 passes instead of 28. The prototype above used 12 months.

> **Where we differ from the reference platform:** its RSM method is not published. Its report rates RSM as Good at 0.6 or more, Medium from 0.3 to 0.6 and Bad below 0.3. We use the same cut-offs (0.3 and 0.6) but neutral wording, dry, adequate and wet, because a wetter soil is not always better: waterlogging harms crops too.

### 5.2 RGB true-colour picture

**What it is:** a normal photograph-style view of the field from the satellite, so the farmer sees what is actually there before reading any number.

**Why it matters:** it is the quickest check that a number makes sense. A low NDVI over a field that looks green points to a problem with the data, not the crop.

**What we will build:**

1. Make the picture from the red, green and blue bands of the **same pass the report uses**. They are already read, so no new download is needed.
2. Use the haze-removed L2A bands with a fixed brightness stretch (reflectance 0 to 0.25, as in the notebook), so every field and date looks consistent.
3. Cover the field **plus a margin around it** (proposed 150 m), so the surroundings are visible.
4. Leave clouds **visible**: the farmer should see them.
5. Return a PNG with its map bounds and date in the API response. The map shows it as a layer you can switch on; the report embeds it.
6. Add an **enhanced version** (the reference platform's "ETCI", Enhanced True Colour Image): the same picture with each band stretched between its 2nd and 98th percentile so differences on the land stand out (proposed settings). It is a second layer next to the plain one (section 5.8).

> **Where we differ from the reference platform:** it also shows an RGB picture, and next to it an enhanced one. Its image method is not published, so we cannot compare. We use haze-removed colours, so ours may look slightly cleaner on hazy days. Our enhancement is a defined, repeatable stretch; the reference platform describes its own as processed by "advanced systems" without giving the method.

### 5.3 7-day weather forecast with advice

**What it is:** the next seven days of rain, temperature, humidity, wind and water demand (ET), plus simple advice on when to irrigate and when to spray.

**Why it matters:** irrigation and spraying depend on the next days, not on the past period the analysis looks at.

**Where we start from:** the platform already calls the Open-Meteo forecast service, but only for dates inside the analysis period. It does not request wind or rain probability, and it does not give a 7-day outlook from today.

**What we will build:**

1. A new forecast call for the farm location, seven days ahead, independent of the analysis period. I checked the variables: temperature, humidity, rain, rain probability, wind, wind gusts, ET and a weather code are all available, and a 7-day answer is about 10 KB.
2. A **daily table** (highest and lowest temperature, rain, rain chance, wind, ET) and an **hourly view** used for spray timing.
3. **Rules** that turn the forecast into advice. The values below are the **agreed defaults**. They depend on the crop and the product used, so they live in a settings file and can be changed without a new release. By your decision they ship without a separate sign-off (section 9 notes the risk):

| Advice | Proposed rule |
| --- | --- |
| Hold irrigation | 10 mm or more of rain expected in the next 48 hours |
| Irrigation window | Days with under 1 mm of rain, ranked by lower wind |
| Good hours to spray | Wind 15 km/h or less, rain chance under 30% for the next 6 hours, temperature 35 °C or lower |
| Heat warning | Highest temperature 38 °C or more |
| Cold warning | Lowest temperature 4 °C or less |

4. Put the forecast in its **own endpoint** (decided) so it refreshes without re-running the 15 to 30 second satellite analysis. The report calls it when it is generated.

> **Where we differ from the reference platform:** its report has a 7-day forecast and a past 5-day weather graph. We add advice on top of the forecast. The past 5-day graphs are included too (section 5.8).

> **Licence note for production:** Open-Meteo's free service is described as for non-commercial use. Confirm the terms (or take a paid plan) before a commercial release.

### 5.4 MSAVI2

**What it is:** a vegetation index like SAVI that works out its own soil correction from how much ground the crop covers, instead of using a fixed value.

**Why it matters:** young or widely spaced crops, like the tomato field, show a lot of bare soil. MSAVI2 is built for that case.

**What we will build:**

1. Add the formula to the optical index calculation. All bands it needs are already read.
2. Add MSAVI2 to the Crop Health part of the report and to the map layers.
3. Start its Good / Medium / Bad limits from the SAVI limits and check them on field data.

On 24 Nov the tomato field gives a median MSAVI2 of 0.23, close to its SAVI of 0.26 (from the notebook).

> **Where we differ from the reference platform:** it does not offer MSAVI2. We add it next to the standard SAVI, which we keep. The reference platform's SAVI behaves like 1.5 times its NDVI (see the earlier comparison), so it has no soil correction at all. MSAVI2 gives young-crop fields a real one.

### 5.5 DEM: elevation and low spots

**What it is:** the height of the ground, from which we work out slope and which parts of a farm are lower than their surroundings, where water collects.

**Why it matters:** low spots flood and stay wet; slopes drain and dry out. It explains patchy fields.

**What we checked:** the free Copernicus 30 m elevation data covers the field (one tile on Planetary Computer). Two limits matter:

- **30 m pixels:** the tomato field covers about 1.6 of them. Elevation inside such a field is not measurable. The picture still shows the **surroundings** (the terrain around the field), which is useful.
- **It is a surface model (DSM):** trees and buildings are included, and absolute height is accurate to a few metres. Low spots shallower than about 1 to 2 metres cannot be found.

**What we will build:**

1. Read the elevation for the field plus about 1 km around it.
2. Per cell: elevation, slope (degrees) and **relative elevation**, which is the cell's height minus the average of the 300 m around it. Negative values are low spots.
3. A DEM picture layer (colour by relative height) using the same picture plumbing as RGB.
4. A **minimum field size of 1 ha** (decided) below which per-cell terrain numbers are not shown; the surroundings picture and a short note are shown instead.

Water-flow modelling (where water runs and pools) needs an extra library and is **not** part of this plan (decision in section 10).

> **Where we differ from the reference platform:** it shows a DEM map. We add the minimum size rule and the note, because a 30 m map on a small plot would give numbers that look exact but are not.

### 5.6 NDVI anomaly

**What it is:** how today's NDVI compares with what the **same field usually shows on the same dates** in earlier years. A negative number means the field is behind its usual.

**Why it matters:** an NDVI of 0.45 means nothing without the crop stage. The anomaly separates "this crop is behind" from "this is normal for now".

**What we will build:**

1. For the pass date, take the field's median NDVI in a window of 15 days either side, in each of the past 3 or more years. Take the average and spread across the years.
2. **Anomaly = today minus the average** (the plain difference) and a **z-score** (the difference divided by the spread across years).
3. Rate it: within 1 spread is "normal", below -1 "below usual", below -2 "well below usual", above +1 "above usual" (proposed).
4. Show **how many years** the comparison rests on, and mark it low confidence with fewer than 3 years or fewer than 2 clear passes in a year's window.

**What it needs, and why it is the largest item:**

- **History:** Sentinel-2 holds 744 images for this field since 2018, about 18 to 26 per three months. Reading 3 years takes roughly 280 images. At about 3 seconds each with 3 parallel readers that is around 5 minutes per field (an estimate; we will measure it). That is far too long for a request, so the history is built **once in the background** and then only topped up with new passes.
- **A store for it:** one row per field and pass (date, median, spread, clean pixels, hidden share, haze, image id). When this plan was written the platform had database settings but no code that used a database (one has been built since: section 11). By decision, the history lives in the **PostgreSQL** database those settings point to, and a **separate scheduled worker** builds and tops up the histories (section 10). That adds a database layer and a worker to the deployment.
- **Same crop assumption:** the anomaly compares with whatever was grown in earlier years. If the crop changed, the comparison is misleading. We have no crop history per field today, so the report will say that it assumes the same crop.
- **Processing changes between years:** the offset applied to Sentinel-2 values changed in January 2022 (our code already handles it), and haze differs between years, which adds some noise.

> **Where we differ from the reference platform:** its report shows an NDVI trend since the previous pass (for example since 14 November). We compare with the field's own multi-year usual, which also tells whether a drop is normal for the season. We keep a short trend as well (from the notebook).

### 5.7 CIre: red-edge chlorophyll index

**What it is:** CIre = B07 / B05 - 1, from the Sentinel-2 red-edge and near-infrared bands. It keeps responding to chlorophyll in dense crops, where NDVI stops changing.

**Why it matters:** sugarcane and other dense crops saturate NDVI. CIre still shows nitrogen differences.

**What we will build:**

1. Read band B07 (not read today), on the 20 m grid, and add the formula.
2. Add CIre to the Chlorophyll part of the report and map.
3. For fields too narrow for 20 m pixels (the tomato field has **none** that are clean), use the share-weighted fallback and mark it low confidence, as in the notebook.
4. **Show the value without a rating** until limits are calibrated by crop with field data. Inventing limits now would give advice nobody has checked.

The version used is B07 / B05 - 1, as in the Sentinel Hub index list (decision in section 10).

> **Where we differ from the reference platform:** it does not offer CIre. It shows NDRE, which we keep. We add CIre for dense crops only.

### 5.8 Items added from the reference platform's report

You asked for four more items that the reference platform's report has and the attached list does not. You did not have the answers to the follow-up questions, so these are set on remote-sensing advice, using what the reference report itself says, and can be changed.

| Item | What it is | Plan | Status |
| --- | --- | --- | --- |
| **Past 5-day weather graphs** | Graphs of the last five days next to the forecast. The reference report shows temperature (lowest and highest), cloud cover, humidity, air pressure and wind speed, and no rain | Use the weather service already in the platform (`past_days=5`). We show **rain, temperature (lowest and highest), humidity, wind speed, water demand (ET) and soil moisture**, and leave out air pressure and cloud cover. Rain and soil moisture are what an irrigation decision needs, and soil moisture sits beside the RSM | Planned, small, phase 1 with the forecast |
| **Colour-blind view** | The reference report has a two-colour (black and white) map marking where to check crop health or water stress; its rule is not stated | A switch to a colour-vision-safe palette on **every colour-scale map** (indices, RSM, DEM, anomaly; not the RGB pictures). Good / medium / bad areas also get symbols, so colour is never the only signal. Front-end only | Planned, small, phase 2 |
| **ETCI map** | **E**nhanced **T**rue **C**olour **I**mage. The reference report's RGB page explains it: the plain picture is the unaltered satellite image, the enhanced one is the same area processed so land features stand out. It is a picture, not an index | Built with the RGB picture as a second layer: each band stretched between its 2nd and 98th percentile (proposed settings) | Planned, small, phase 1 with RGB |
| **Soil organic carbon (SOC)** | A soil health map. In the reference report its two scales disagree (0 to 1 on one page, 0.05 to 0.25 % in the area table) and its trend reads "no change" over ten days. It looks like a scaled index, not a measured carbon value | A real SOC map needs soil samples measured in a laboratory to calibrate against. We have none. The free alternative, a global soil map (about 250 m pixels), would give a small field one regional value | **Deferred.** Revisit when soil samples exist (the field-visit work can collect them) |

We do not copy the reference platform's SOC: a scaled index shown as a carbon percentage would look like a measurement and is not. When soil samples exist, a Sentinel-2 bare-soil model calibrated on them is the sound route.

---

## 6. Where we differ from the reference platform and why

| Topic | Reference platform | Our plan | Why |
| --- | --- | --- | --- |
| RSM | Has an RSM page; method not published; rates 0.6+ Good, 0.3 to 0.6 Medium, under 0.3 Bad | Same idea and cut-offs, wording dry / adequate / wet; one orbit track, 24 months, average first then scale, low-confidence flag under dense canopy | Steadier on small fields; wetter is not always better; honest about canopy |
| RGB picture | Has one | Has one, haze-removed bands, margin around the field, clouds left visible | Consistent look; the farmer sees clouds |
| 7-day forecast | Forecast plus a past 5-day graph | Forecast plus irrigate / spray advice | The farmer needs a decision, not only a table |
| DEM | Elevation map | Elevation map plus surroundings; per-cell numbers only above a minimum field size | 30 m data cannot describe a small plot |
| MSAVI2 | Not offered | Added next to standard SAVI | Real soil correction for young crops |
| NDVI anomaly | Trend since the last pass | Compared with the field's own usual in past years | Separates "behind" from "normal for the season" |
| CIre | Not offered (has NDRE) | Added for dense crops, no rating until calibrated | NDVI saturates in dense crops |
| Past 5-day weather graphs | Has them | Included, next to the forecast | Shows what just happened beside what is coming |
| Colour-blind view | Black and white check map, rule not stated | Safe palette on every colour-scale map, plus symbols (phase 2) | Readable by everyone, with defined rules |
| ETCI | Enhanced true-colour picture | The same, with a defined percentile stretch (phase 1, with RGB) | Repeatable method |
| SOC | A map whose scales disagree and which shows no change in ten days | Deferred until soil samples exist | A scaled index must not be shown as carbon |

---

## 7. Changes by area (for the developers)

**Backend (`app/`)**

| Change | Where |
| --- | --- |
| Read 24 months of Sentinel-1 VV; compute RSM per cell; cache the reference | New `app/services/radar_soil_moisture.py`, called from `stac_service.py`; reuse the existing `sentinel-1-rtc` search |
| MSAVI2 and CIre formulas; read band B07; add them to `OPTICAL_INDEX_BANDS` | `app/services/stac_service.py` (`_compute_optical_indices_numpy`, `SENTINEL2_BAND_MAP`) |
| RGB and DEM picture layers (PNG + bounds) | New `app/services/layers.py` and `app/services/terrain_service.py` |
| 7-day forecast, past 5-day weather and advice rules | New `app/services/forecast_service.py`; new `POST /api/v1/forecast` in `app/api/endpoints/`; rule values in a settings file |
| NDVI history store, background build, anomaly calculation | New `app/services/ndvi_history_service.py`; PostgreSQL tables and a store module (using the existing database settings); a **separate scheduled worker** to build and top up histories; a build trigger endpoint |
| Response additions: `layers`, `radar`, `history`; new per-cell values | `app/models/responses.py` (the model forbids extra fields, so each new field must be declared) |
| Scoring and advice for RSM only (dry / adequate / wet bands) | `app/utils/analytics_constants.py` (`CLUSTER_PARAMS`), `app/data/advisory_thresholds.json` |
| New settings (limits, margins, 1 ha terrain minimum, 24-month RSM reference, cache time) | `app/config.py` |
| Update the "RSM only on Earth Engine" texts | `README.md`, `report.ts`, `report-indices.ts` |
| Earth Engine path frozen: new items exist only on Planetary Computer; add a clear "not available on this source" message if `SATELLITE_PROVIDER=gee` is used | `app/api/endpoints/analysis.py`, `README.md` |

**Frontend (`frontend/src/`)**

| Change | Where |
| --- | --- |
| Accept `layers`, `radar`, `history` and the forecast in responses | `api/schemas.ts`, `api/endpoints.ts`, regenerated `openapi.json` and `openapi.d.ts` |
| New metric entries (the test used to expect exactly 34 and now expects 41) | `domain/metrics.ts` and `metrics.test.ts` |
| New report pages: MSAVI2, CIre, NDVI anomaly, RGB, DEM, forecast with past 5-day graphs; RSM bands relabelled dry / adequate / wet | `features/results/report-indices.ts`, `report.ts`, `report-style.ts` |
| Picture layers on the map, with a switch; colour-blind palette switch | `features/map/` (layer model and layers panel) |
| Mock API and test fixtures | `scripts/mock-api.mjs`, `tests/fixtures/large-analysis.ts` |

**Tests and docs:** new unit tests for every formula and rule, a test for each response field, the RSM prototype turned into a repeatable check, and updates to `API_CONTRACT.md` and the README.

**Scoring:** every index added to a scoring cluster changes that cluster's score for existing fields, because the score is an equal-weight average. As decided, **only RSM joins a score** (Water and drought, so that score will shift for fields that have radar data). MSAVI2, CIre, the anomaly, DEM and the forecast stay **outside the scores** until their limits are checked.

---

## 8. Build order

> This was the planned order. In the end all the items except SOC were built in one round (section 11). Phase 4 (checking the CIre limits and the RSM bands on more fields) is still open because it needs field data.

![Four phases: quick wins, terrain, history, calibration](images/new-indices/03-roadmap.png)

*Figure 3. Four phases; SOC is deferred until soil samples exist. Dates are set after you sign off this plan.*

| Phase | Items | Why in this order |
| --- | --- | --- |
| 1 | RSM, MSAVI2, RGB and enhanced (ETCI) pictures with the picture-layer parts, 7-day forecast with past 5-day graphs | RSM is the request you made first. MSAVI2 is a few lines. RGB builds the picture-layer parts that DEM then reuses. The forecast is independent and gives farmers an immediate decision tool; the past 5-day graphs use the same weather service. |
| 2 | DEM, colour-blind view | DEM reuses the picture layers from phase 1. It is priority 1 in the list, but cannot be built before them. The colour-blind view is front-end only and fits with the other map work. |
| 3 | Database layer, worker, then NDVI anomaly | The largest piece: PostgreSQL tables, a separate scheduled worker, then the anomaly. |
| 4 | CIre limits and RSM bands checked on more fields | These need field data, which comes from the field-visit work in the earlier plan. |
| Not scheduled | SOC | Needs soil samples to calibrate against first (section 5.8). |

Sizes in section 2 are relative (small, medium, large). We have not estimated days or dates: the timeline is set after this plan is signed off.

---

## 9. Risks and limits

- **Small fields:** the DEM (30 m) and CIre (20 m) cannot describe a field a few pixels wide. We show a note, not a number.
- **RSM under a dense crop:** a thick canopy weakens the soil signal. RSM is flagged low confidence above the proposed NDVI limit, and by season (the tomato crop grew from September onward).
- **Radar gaps:** passes are normally 12 days apart, but this field has two gaps of 24 days (25 September to 19 October, and 19 October to 12 November). The nearest radar pass can then be well away from the optical image, and the report will state the radar date.
- **RSM accuracy:** one field and 12 months (the prototype) are not proof. We propose a check on at least three fields against the weather model's soil moisture (proposed target: correlation 0.6 or better) and, later, against ground probes.
- **Advice and bands ship without a separate sign-off.** By your decision the proposed defaults (RSM dry / adequate / wet, forecast rules, anomaly bands, MSAVI2 limits) are released as they are. Advice may need correcting once field data arrives. To keep that cheap, the values live in a settings file, the report words them as guidance, and we suggest reviewing them with an agronomist after phase 1 ships.
- **More to deploy:** the history needs a PostgreSQL database and a separate worker, which the platform does not run today.
- **History compute and storage:** about 5 minutes per field for 3 years (estimate). It must run in the background, and a first request for a new field returns "history not ready" for the anomaly.
- **Crop changes between years** weaken the anomaly. The report states the assumption.
- **Response size:** two PNG layers add to each response. We will measure them (expected tens of kilobytes each) and allow the layers to be switched off in the request if needed.
- **Free data services:** Planetary Computer and Open-Meteo apply fair-use limits and licence terms. Confirm them for a commercial service.
- **Scoring changes:** adding indices to a cluster shifts existing scores (section 7).

---

## 10. Decisions recorded

### Decisions recorded on 26 November 2026

| # | Question | Decision |
| --- | --- | --- |
| 1 | RSM rating bands | **Dry / adequate / wet** at 0.3 and 0.6 (neutral wording; the reference platform uses good / medium / bad at the same cut-offs) |
| 2 | RSM reference length | **24 months** (about 56 passes for the test field) |
| 3 | Which indices change the scores | **RSM only**; MSAVI2, CIre, anomaly, DEM and forecast stay outside the scores |
| 4 | CIre version | **B07 / B05 - 1** |
| 5 | Forecast advice values and place | The **proposed values** are approved as defaults; the forecast has its **own endpoint** |
| 6 | Terrain | **1 ha minimum** for per-cell numbers; **no water-flow modelling** |
| 7 | History store | **PostgreSQL** with a **separate scheduled worker** |
| 8 | Crop history | **Not known**; the anomaly states that it assumes the same crop |
| 9 | Extra items from the reference report | **All four wanted:** past 5-day weather graphs, colour-blind view, ETCI map and soil organic carbon (SOC). Section 5.8 sets out each: ETCI is built with RGB, SOC is deferred |
| 10 | Earth Engine code | **Frozen** as it is; new items on Planetary Computer only |
| 11 | Timeline and sign-off | Dates are **set after sign-off of this plan**; **developers use the proposed defaults** (no separate sign-off before release, see section 9) |

### The four follow-up questions, answered on remote-sensing advice

You did not have these answers, so they are set on the expert recommendation below, using what the reference report itself says. They can be changed.

| Question | Answer | Why |
| --- | --- | --- |
| What is ETCI? | **Enhanced True Colour Image**: a second, contrast-enhanced picture. Built with the RGB picture in phase 1 | The reference report's RGB page defines it as the processed satellite image "with enhanced land features". It has no colour scale, so it is a picture, not an index |
| SOC: source and method? | **Deferred.** No SOC map now; revisit when soil samples exist | A satellite SOC map needs laboratory soil samples to calibrate against, and bare soil to look at. The reference report's SOC shows two disagreeing scales and "no change" over ten days. A 250 m global soil map would give a small field one regional value |
| Past 5-day graphs: which variables? | **Rain, temperature (lowest, highest), humidity, wind speed, water demand (ET), soil moisture** | Rain and soil moisture drive irrigation decisions, and the reference report's graphs show neither rain nor soil moisture. Air pressure and cloud cover add little for a farmer |
| Colour-blind view: which maps? | **Every colour-scale map** (indices, RSM, DEM, anomaly), not the RGB pictures; plus symbols on good / medium / bad areas | The red-to-green scale is the problem for colour-vision differences, and it is used on all of them. A photo has no colour scale to fix |

---

## 11. As built: what was done, and where it differs from the plan

Everything in sections 2 to 5 was built on the Planetary Computer path, except SOC (deferred, as decided). The Earth Engine code was not touched. Testing: 369 backend tests and 1,804 frontend tests pass, and a live run on the test tomato field (id_1) returned every new part.

| Item | Result on the test field |
| --- | --- |
| RSM | Per-cell values 0.17 and 0.21 (dry). Joins the Water_Drought score only |
| MSAVI2 and CIre | Returned per cell (for example NDVI 0.42, MSAVI2 0.23, CIre 0.47 in cell 1) |
| RGB, enhanced RGB, DEM | Returned as pictures with map bounds; the DEM uses a fixed cividis colour scale |
| Terrain | Per-cell numbers only if the field is 1 ha or more; otherwise a note says why |
| Forecast | Own endpoint, `POST /api/v1/forecast`; rule values in `app/data/forecast_rules.json` |
| NDVI anomaly | History built by the worker (3 years, 16 observations in the window, baseline 0.33, spread 0.12); cell 1 is +0.085 above normal (z = +0.71) |
| Colour-blind view | One switch for every colour-scale map, with Good / Medium / Bad symbols |

Small differences from the plan, and why:

1. **CIre is read on its own native 20 m grid**, separately from the 10 m bands, so the red-edge bands are never stretched (the plan's rule "never bilinear" applied to this too).
2. **Some history values (for example how old a stored history may be before it is refreshed, and the lowest spread used for the anomaly) are fixed inside the history code**, not in the settings file. The years, minimum years, window and minimum observations are settings (`HISTORY_*`).
3. **The irrigation window is the three calmest dry days** of the forecast (the plan said "calm, dry days" without a count).
4. **Asking to build a history on a server with no database now answers "unavailable"** (a normal answer) instead of an error, so the screen can show the reason.
5. **The RSM reference limits are reused for 30 days** after the 24-month window ends, so a later date does not trigger a full re-read.
6. **On the picture layers**, the grid fades automatically when a picture is turned on, so the picture is not hidden behind opaque cells.

### Still open, and not yet tested

- **SOC** is deferred, as decided.
- **Field checks:** the RSM bands and the CIre limits still need checking on at least three fields (phase 4). Until then RSM is a relative measure and CIre has no rating.
- **PostgreSQL:** tested on 27 November 2026 against a real PostgreSQL 17 (a temporary local server): the history tables were created, the worker read and stored 140 passes in about 4 minutes, and the analysis then returned the same anomaly as with SQLite (cell 1: +0.085, z = +0.71). **Not tested:** `docker compose up` itself (Docker was not running on the test machine); only the compose file was checked for errors. The developers should run it once.
- **Earth Engine:** untouched by decision; the new parts are skipped and the answer says why.
- **Crop history:** the anomaly assumes the same crop was grown in earlier years, and says so.
- **Terrain per cell:** the test field `id_1` is 0.14 ha, under the 1 ha minimum, so it correctly gets only the picture and a note. Per-cell terrain was tested live on field `id_6` (2.81 ha, 16 cells): elevation 511.6 to 513.7 m, height relative to the surroundings -1.7 to +0.4 m, slope 0.5 to 2.7 degrees, and RSM with normal confidence. The surface model is only reliable to a few metres, so height differences under 1 to 2 m should not be acted on.
---

## Appendix A. Technical details (for the technical team)

**Data sources (all free)**

| Item | Source | Notes |
| --- | --- | --- |
| RSM | `sentinel-1-rtc` on Planetary Computer, band `vv`, 10 m, linear power, nodata -32768 | Filter by the relative orbit of the chosen pass; the field above has orbit 136, descending, platforms Sentinel-1A and 1D |
| MSAVI2, CIre | `sentinel-2-l2a`, bands B02, B03, B04, B05, B07, B08 | Remove the 1000 offset for baseline 04.00 and later (existing code) |
| DEM | `cop-dem-glo-30`, asset `data`, about 0.000278 degrees | Surface model; one tile covered the test field |
| Forecast | Open-Meteo forecast API, `forecast_days=7` | Hourly: temperature_2m, relative_humidity_2m, precipitation, precipitation_probability, wind_speed_10m, wind_gusts_10m, et0_fao_evapotranspiration, weather_code. Daily: temperature_2m_max/min, precipitation_sum, precipitation_probability_max, et0_fao_evapotranspiration, wind_speed_10m_max, weather_code |
| NDVI history | `sentinel-2-l2a`, bands B04, B08 and SCL | About 3 seconds per image for the three bands |

**Formulas**

- MSAVI2 = (2·NIR + 1 - √((2·NIR + 1)² - 8·(NIR - Red))) / 2, with NIR = B08 and Red = B04 on 0 to 1 reflectance.
- CIre = B07 / B05 - 1, on the 20 m grid.
- RSM = clamp((VV_dB - P5) / (P95 - P5), 0, 1) per cell, where VV_dB is 10·log10 of the cell's mean linear VV power and P5, P95 are taken over the 24-month reference on one orbit track. Empty when P95 - P5 is under 1 dB.
- NDVI anomaly: difference = NDVI_now - mean over years of the window median; z = difference / standard deviation across years.
- Relative elevation = cell elevation - mean elevation of the 300 m ring around the field.

**API additions** (all optional fields, so existing clients keep working; the final field names are in section 11 and the generated OpenAPI file)

```json
{
  "features": [{ "properties": { "raw_metrics": { "msavi2": 0.23, "cire": 0.41, "rsm": 0.21,
                 "ndvi_anomaly": -0.08, "elevation_m": 712.4, "slope_deg": 1.2, "relative_elevation_m": -0.6 } } }],
  "layers": [
    { "id": "rgb", "date": "2026-11-24", "bounds": [74.531, 17.486, 74.536, 17.490], "png_base64": "..." },
    { "id": "rgb_enhanced", "date": "2026-11-24", "bounds": [74.531, 17.486, 74.536, 17.490], "png_base64": "..." },
    { "id": "dem", "bounds": [74.525, 17.480, 74.542, 17.497], "png_base64": "..." }
  ],
  "radar": { "date": "2026-11-24", "orbit": 136, "reference_passes": 59, "reference_months": 24, "confidence": "normal" },
  "history": { "status": "ready", "years_used": 3 }
}
```

`POST /api/v1/forecast` returns `forecast` (the next 7 days), `past` (the last 5 days), `advice` (a list of dated messages with the rule that produced each), `spray_windows` and `rules` (the rule values used).

**Prototype evidence for section 5.1**

- Field `id_1`, 28 passes from 2025-12-04 to 2026-11-24, clean pixels (at least 75% inside): 9.
- Field VV (dB): P5 -13.40, P95 -8.36.
- Pixel-to-pixel spread inside the field on one date: median 1.66 dB.
- Rank correlation with Open-Meteo soil moisture (0 to 7 cm): 0.74; Pearson 0.72; with rain of the previous 3 days: 0.68.
- Mean RSM June to September: 0.73 (11 passes); other months: 0.28 (17 passes).
- The prototype script itself is not in the repository; the RSM tests that now exist (`tests/services/test_radar_soil_moisture.py`) cover the same method.

---

## Appendix B. Glossary additions

| Term | Meaning |
| --- | --- |
| RSM | Radar soil moisture: a 0 to 1 scale of soil wetness compared with the field's own year |
| Sentinel-1 | European radar satellites that see through cloud and at night |
| RTC | Radar data corrected for terrain, so slopes do not distort the readings |
| Orbit track | One fixed path of the radar satellite; readings from different tracks are not comparable |
| Speckle | Grainy noise typical of radar images |
| dB (decibel) | The scale radar readings are given on |
| DEM | Digital elevation model: ground height map |
| DSM | Surface model: includes trees and buildings |
| MSAVI2 | Vegetation index with a self-adjusting soil correction |
| CIre | Red-edge chlorophyll index |
| Anomaly | Difference from the usual value |
| z-score | The difference expressed in units of normal variation |
