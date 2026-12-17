# Accuracy review and how to test it

*Four expert reviews (satellite pipeline, scoring and agronomy, radar/weather/terrain, validation planning), combined. The code was read, not run. Three of the biggest findings were re-checked against the code; the rest are as reported by the reviewers and marked where unverified.*

## The short version

The index formulas themselves are correct (NDVI, SAVI, MSAVI2, EVI, CIre, band offset). The accuracy problems are in what happens **around** them: how pixels are masked and averaged, how scores are built from the indices, how weather is summarised, and how advice is attached. Nothing has yet been tested against real fields, so today the platform's accuracy is **unmeasured**, not proven.

## A. Fix first (these change published numbers today)

| # | Problem in plain words | Where | Why it matters | Fix |
|---|---|---|---|---|
| 1 | **Every score treats "higher" as "better".** Heat above the crop's maximum, waterlogging, drought indices and the drought trigger all score a perfect 1.0. (Checked in code.) | `analytics_service.py:381-386` | Environment, Water and Weather areas can call a stressed field Good. | Give each parameter a direction, or score distance from the best range. |
| 2 | **The "Low" cut-off is used as the bottom of the scale.** For wheat NDVI (min 0.4, max 1.0), a healthy 0.60 to 0.75 reads Bad or Medium, and Good needs about 0.82. SAVI is scaled to 1.5 but rarely passes 0.9, so it can never reach Good. | thresholds JSON, `ndvi`, `savi` | Bad/Medium/Good bands are shifted, and Field health drifts low. | Scale between stage-aware "poor" and "excellent" anchors per crop. Needs local calibration. |
| 3 | **"VCI/TCI/VHI" only compare cells within today's field.** The worst cell always scores 0, even in a uniform healthy field. (Checked in code.) NDDI also uses a different water index than the standard one. | `analytics_service.py:215-247` | Every field can show a "drought" cell and get emergency irrigation advice. | Rename to "compared with the rest of this field", or build a real multi-year baseline. Fix NDDI inputs. |
| 4 | **Weather units do not match.** Rain and ET are averaged per hour but compared with seasonal totals, so SPI/SPEI sit at the clip (-2) almost always. Rain total in CRTI is multiplied by the number of cells. | `weather_service.py:285-420`, `analytics_service.py:198-262` | Drought and rainfall signals are unreliable. | Use the same totals on both sides, state units, use a per-period mean for CRTI. |
| 5 | **A "payout / file claim" trigger fires almost always** for any window shorter than a season. (Checked in code.) | `analytics_service.py:278-284` | Wrong and risky advice. | Remove it, or copy a real insurance scheme's trigger. |
| 6 | **No sowing date or growth stage is used.** One set of cut-offs applies all season, so a normal low NDVI at emergence triggers "apply nitrogen", and a normal cool winter triggers "delay sowing" on a growing wheat crop. | backend-wide | Wrong advice at the wrong time. | Use sowing date plus degree-days to set the stage; hide actions that do not fit the stage. |
| 7 | **Rice and paddy are missing from the crop list** (also cotton, tea, coffee, turmeric, ginger, jute). Flooded paddy looks "low NDVI, very wet", so advice would be wrong. | `requests.py:36-119` | The main kharif crop is mishandled. | Add a paddy category with a flooded phase. |
| 8 | **Advice that the data cannot support**: fungicide orders from humidity alone, nitrogen doses in lb/ac from NDRE alone, irrigation amounts with no soil or rain check, and a US soybean pest. Missing data can still produce confident advice (for example "apply sulfur"). | thresholds JSON; `analytics_service.py:975` | Farmers may act on a guess. | Change to "conditions favourable, go and check"; no doses; unknown data gives no advice; use kg/ha. |

## B. Fix next (satellite pipeline)

| # | Problem | Severity | Fix |
|---|---|---|---|
| 9 | The 20 m bands and the cloud mask can sit up to one 10 m pixel out of place against the 10 m bands. | High near cloud and field edges | Read all bands from one aligned window. |
| 10 | Cloud masking is thin: snow, no-data, saturated and dark pixels stay in, and nothing is added around cloud edges. | High | Use the longer class list already used in the history code; widen cloud edges by about 2 pixels. |
| 11 | A 50 m cell gets a value from one single surviving pixel, and the value is a plain mean. (Checked in code.) | High for small and edge cells | Require a minimum valid share and count; use median or trimmed mean; drop mostly-outside pixels. |
| 12 | The scene is chosen by cloud over the whole tile, not over the field; no fallback if the field is under cloud. | Medium-high | Rank by cloud over the field and fall back to the next scene. |
| 13 | The "period" value is a median of scene averages across up to 12 dates, so it mixes crop stages. | Medium | Use a per-pixel composite or label it clearly as a period value. |
| 14 | "Compared with usual" subtracts one field-wide baseline from every cell and uses only 2 clear passes per year; cloudy seasons bias it green. | Medium | Per-cell baseline, more years, show how many years and passes were used. |
| 15 | No range checks on reflectance or indices; a real index of exactly 0 is dropped as no-data. | Medium-low | Mask no-data on the raw band; clip to physical ranges. |
| 16 | Water, leaf and CIre-type indices from 20 m bands are stretched to look 10 m. | Low-medium | Compute at 20 m or say so. |

## C. Fix next (radar, weather, terrain)

| # | Problem | Fix |
|---|---|---|
| 17 | RVI is a ratio of noisy bands taken per pixel, mixing different satellite orbits and dates. | Average VV and VH first, then compute RVI; one orbit; show pass date. |
| 18 | Radar soil moisture is a relative scale built from 24 months of one cell's own history, so crop growth can look like wetness; one field, one year of testing (r = 0.74 as the plan states). | Flag it under dense crop; label "relative, not %"; test on more fields before using it for irrigation. |
| 19 | Weather ignores the satellite pass date; the archive uses UTC days (Indian days are cut at 05:30); the recent archive days may be missing, with no warning. | Use local time, match to the pass date, report how many hours were valid, add the 3 to 5 days of rain before the radar date. |
| 20 | Forecast advice shows no uncertainty (days 5 to 7 are weak in the tropics) and ignores soil and crop state. | Show lead-time confidence; use gusts and humidity for spraying; use ET0 minus rain for irrigation. |
| 21 | "Actual ET" silently switches between actual and reference ET0, with no crop factor. | Use ET0 only and label it; add a crop factor by stage. |
| 22 | Terrain uses a 30 m surface model (trees and buildings count as ground), yet shows heights to 1 cm, and "low spot" is not a drainage analysis. | Round heights, show uncertainty, or drop the waterlogging claim. |
| 23 | Smaller items: no upper heat cut-off in degree-days; fixed field capacity of 0.5 for all soils; seasonal thresholds applied to any window length. | Per-crop upper cut-off; use soil texture; normalise per day. |

## D. Crop and advice tidy-up (agronomist job)

- Sugarcane sits in a grain-crop category and gets grain-fill and mould advice. Beetroot and turnip get potato blight advice. Several crops are in the wrong season group.
- Orchards and widely spaced crops will often read as Bad because bare soil shows between the trees.
- Dryland millets and sorghum are held to the same NDVI targets as sugarcane and maize.
- NDRE and NDMI cut-offs are almost the same in all 12 categories, so they look copied, not calibrated.
- Seven radar indices count more than the three optical ones in the Structural area, and Structural and Chlorophyll double-count greenness.
- Typos and corrupted ranges in the thresholds file ("Dec-20" instead of "12-20").
- Not modelled: kharif/rabi/zaid seasons, mixed cropping, canal and drip schedules, black cotton soil, plots under 1 ha.

## E. How to check the platform's accuracy

Agree the pass or fail targets **before** looking at results. Targets marked [CAL] come from your own pilot, not from a book.

| Question | How | Size | Who | Cost |
|---|---|---|---|---|
| 1. Are the index values right? | Recompute the same indices for the same scene and polygon in Google Earth Engine or SNAP; compare mean difference, maximum difference, correlation. | 5 fields, 3 clear dates | One GIS engineer, 3 to 5 days | Low |
| 1b. Do they match the ground? | SPAD meter, handheld NDVI sensor and soil-moisture probes at 8 to 10 marked points per field, within a day of the pass. | 10+ fields, 3+ dates | Agronomist and analyst | Medium |
| 2. Is Bad/Medium/Good right? | Walk 12 to 20 points per field, picked from the map across all three classes, scored 1 to 5 by staff who cannot see the labels; take geotagged photos; two scorers on 10% of points. Report accuracy, kappa, rank correlation, and especially Bad called Good. | 25 to 40 fields, 300+ points, 3 crops, 2 stages | 2 to 3 field staff and an analyst | Medium |
| 3. Is the advice right? | Two or three agronomists write their own advice first, then rate the platform text: correct, partly, wrong or unsafe. Follow up with 15 to 20 farmers after 7 to 14 days. | 30 to 50 advice items | External agronomists | Medium |
| 4. Is it reliable? | Repeat runs; cloudy and no-data windows (must say "not enough clear data"); tiny fields; tile edges; saved "golden" fields that fail the tests if values move. | 10 fields, 5 runs; 8 to 10 golden fields | Developer | Low |

**Hard rules:** unsafe advice must be zero; no confident score on bad data; a written reason for any gap to the reference.

**Timeline:** 2 weeks (targets, sheet, index cross-check, repeat and cloud tests, golden fields, 5-field pilot) → 2 months (full scouting, sensors, agronomist review, first scoreboard, fix and re-test) → one season (all stages and crops, farmer follow-up, compare with yield, publish a per-crop accuracy statement).

### Scoreboard (fill per run)

| # | Check | Metric | Agreed target | Result | Sample | Pass/Fail | Owner |
|---|---|---|---|---|---|---|---|
| 1a | Index maths vs reference | Mean and max difference, correlation | [CAL] | | | | |
| 1b | Index vs handheld sensor | Rank correlation, error | [CAL] | | | | |
| 1c | Soil moisture vs probe | Rank correlation, error | [CAL] | | | | |
| 2a | Class vs scouting | Accuracy, kappa | [CAL] | | | | |
| 2b | Field health vs ground score | Rank correlation | [CAL] | | | | |
| 2c | Bad called Good | Rate | [CAL], low | | | | |
| 2d | Scorer agreement | Kappa | [CAL] | | | | |
| 2e | Compared with usual | Matches records | [CAL] | | | | |
| 2f | Vs final yield | Correlation | [CAL] | | | | |
| 3a | Advice correct or partly | % | [CAL] | | | | |
| 3b | Unsafe advice | Count | 0 | | | | |
| 3c | Agronomist agreement | Kappa | [CAL] | | | | |
| 4a | Repeat-run consistency | Max difference | 0 | | | | |
| 4b | Confident output on bad data | Count | 0 | | | | |
| 4c | Golden-field tests | Passing | 100% | | | | |

## F. What was not verified

Nothing was run on real data. Not confirmed: the exact size of the 20 m shift, how the app treats the reference-method mismatch, the unit used for rain in the thresholds file, the archive lag and forecast grid size, and the frontend's Field health weighting beyond the area-scores code.
