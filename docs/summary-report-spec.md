# Summary and action report: what goes in it

A second, short report next to the detailed one. Two A4 pages. A farmer or farm manager should
be able to read only this and know the state of the field and what to do. It is built in the
browser from the same analysis result and forecast the detailed report uses (no backend change).

Written by two expert reviews (a remote sensing scientist and an agronomist). Their full advice
is kept below, after the decisions that settle where they overlap or where the code differs.

## Decisions (these win over the expert text below)

1. **Wording for clients:** never write the name of the other platform. Say "the reference
   platform". (The remote sensing text below says "Farmonaut": print "the reference platform".)
2. **Plain language:** no index names in sentences except NDVI/NDRE in brackets where the
   expert text shows them; no dB, orbit, z-score, percentile. Under 20 words per sentence.
3. **Rating words:** Good / Medium / Bad with the symbols from `RATING_SYMBOLS` (✓ ! ×).
   Radar soil moisture uses Dry / Adequate / Wet with the neutral symbols (○ ◐ ●).
4. **Status and "how much needs attention":** the short report counts only the three
   satellite areas (Structural, Chlorophyll, Water_Drought). The weather areas (Environmental,
   Agro_Meteo) are the same in every cell and would flag everything. Use the same share
   cut-offs as `summary.ts` (25% / 75%). If the app's own summary would say a worse status only
   because of the weather areas, add one sentence saying so. Do not change `summary.ts`.
5. **To-do list:** follow the agronomist rules. Use `priorityOf` unchanged on the merged set of
   cells. Routine advice (Maintain, Monitor, Routine, Standard, No change, ...) never becomes a
   to-do item; it feeds "How the field is doing" / "Nothing urgent". Spray only inside the
   forecast's spray windows. Irrigation is held when the forecast says hold. At most 7 items.
6. **Cut-offs the experts proposed that are not in the code** (cloud 20%, picture age 30 days,
   0.5 ha, terrain low spot -2 m, "below usual" needs z <= -1 AND difference <= -0.05, zone
   needs >= 5% of the field): put them as named constants in ONE file
   (`summary-report/config.ts`) with a comment saying they are proposals, so they are easy to
   change.
7. **Honesty:** the report always prints the satellite date, how old it is, what could not be
   checked and why, a confidence line, and the disclaimer. A missing part is a grey line "Not
   available: reason", never a blank or a zero.
8. **Detailed report stays exactly as it is.** The new button goes next to it.
9. **Where it lives:** `frontend/src/features/results/summary-report/`. Public entry:
   `buildSummaryReport(input: ReportInput): string` (a self-contained HTML page, print-ready A4,
   no external files), plus `summaryReportFilename(request, generatedAt)`.
10. **Data contract:** `summary-report/model.ts` is the contract between the content engine
    (`build.ts`: `buildSummaryModel(input) -> SummaryModel`) and the page renderer
    (`render.ts`: `renderSummaryHtml(model) -> string`). Only the lead changes `model.ts`.

---

# Part A: Farm expert (actions, layout, wording)

# Summary & action report: farm-action spec (agronomist)

## 0. Facts in the code that shape the design (read first)
- Every cell gets an advisory text for EVERY metric, including "Moderate" routine ones ("Maintain current irrigation", "Routine scout for pests"). The API returns text only, no Low/Moderate/High label (API_CONTRACT 4.5). So `priorityOf` rates "Monitor soil probes daily" High if 100% of cells have it. The report MUST filter routine texts out of the to-do list.
  - Best fix (ask backend): return the condition per metric. Fallback: a routine-text stoplist on the start of the text: Maintain, Monitor, Routine, Standard, No change, No action, No further, Continue, Review, "Check ... daily/weekly", Flourishing, High yield. Routine texts feed "How the field is doing", not the to-do list.
- Farm-level weather metrics (t2m, rh, soil_moist, soil_temp, precip, et_actual, spi, spei, swdi, cmi...) are identical in all cells, so their share is always 100% and priorityOf is always High. precip and et_actual are `scaleUnverified`. payout, crti, gdd and rwi are not farm actions.
- Forecast advice (forecast_service): hold_irrigation (>=10 mm in next 48 h), irrigation_window (up to 3 days with <1 mm rain, calmest wind), spray_window (wind <=15 km/h, rain chance <30% over next 6 h, <=35 C, 06:00-19:00, >=2 h), heat_warning (tmax >=38 C), cold_warning (tmin <=4 C). Rules are the same for every crop.
- No growth stage or sowing date exists in the app. Advice is crop-category based only.

## 1. Layout (A4, 2 pages max)
Header strip: farm name, crop (English + desi, category), area, analysis date, satellite image date, forecast date.
1. **Bottom line** (status chip + 1-2 sentences, section 3).
2. **Do this first** (to-do items ranked 1-3, boxed, large type).
3. **This week** (to-do items ranked 4-7: table of Action / Where / Why / By when / Priority).
4. **Watch** (heat/cold nights, rain days, cloud or data caveats; max 3 lines).
5. **Weather in the next 7 days** (one compact 7-day strip: tmax/tmin, rain mm, wind; plus "Good days to irrigate" and "Good spray hours", from the app's own forecast advice text).
6. **How the field is doing** (5 area scores as bars with the app's Good/Medium/Bad bands, plus the small field map with flagged cells shaded; one line each, weakest first).
7. **What we could not check** (missing data, cloud, no forecast, SAR-only indices unavailable).
8. **Next check** (section 5) and disclaimer (section 4).

## 2. To-do list rules (5-7 items, hard cap 7, minimum 0)
Pipeline:
1. Take `groupAdvisories().clusters` and `other` only (never `noData`). Drop routine texts, scaleUnverified, and payout/crti/gdd/rwi.
2. Classify each text by keyword into a category: IRRIGATE (irrigat, water, drip), STOP-WATER/DRAIN (stop ... irrigation, drain, waterlogging), SPRAY (spray, fungicide, blight), NUTRIENT (N, urea, topdress, foliar, fertiliz, sulfur, zinc), SCOUT (scout, check, ground-truth, identify, assess), OTHER.
3. Merge duplicates: one item per category. Cells = UNION of cellIds across the merged advisories. Share = union / totalCells. Priority = `priorityOf({cellCount: union, totalCells})` unchanged (>=50% High, >=20% Medium, else Low). Do not sum counts (the same cell would be double counted). Use the text of the widest-coverage advisory as the action; list up to 2 plain-language reasons.
4. Farm-level items (100% share): at most 2 in the list, ranked after satellite items of equal urgency. Where the forecast contradicts them (e.g. a "stop irrigation" text but the forecast is dry), show the forecast and put the farm-level text under Watch.
5. Each item: Action (one sentence, plain, quantities converted lb/ac to kg/ha, 1 lb/ac = 1.12 kg/ha, jargon expanded: VRA = "only on the weak zones", MAD, BER, AWC, ETc removed), Where, Why, By when, Priority.
   - Where: "about 1 in 3 of the field" + "mostly the north-east part" if >=60% of flagged cell centroids sit in one third or quadrant of the field's bounding box, else "scattered across the field", else "whole field" for farm-level.
   - Why: one phrase from the cluster, not the index name: Structural "crop cover is thin", Chlorophyll "leaves are pale", Water_Drought "signs of water stress", Environmental "air/soil conditions", Agro_Meteo "rain/weather balance".
6. Order: (a) by-when urgency (today, then 3 days, then this week, then 2 weeks); (b) priority; (c) share of field descending. Weather-driven items come first within a bucket.

By-when mapping:
- today: drainage/stop-water when hold_irrigation is active; irrigation when the first irrigation_window day is today and a heat day follows; a spray window open today.
- within 3 days: High irrigation (first irrigation_window date), spray within a spray_window, High scouting.
- this week: nutrient and Medium scouting. Low items and routine checks: next 2 weeks.

Conflicts:
- hold_irrigation active: change every IRRIGATE item to "Hold irrigation until after the rain (date); then check the soil by hand before irrigating". Move soil-applied nutrient to after the rain. Move drainage up.
- Irrigate AND stop-water items both present on >=30% of cells: replace both with "Check soil moisture by hand (dig 15 cm) in the flagged zones before watering". Satellite and weather readings disagree.
- SPRAY: only schedule in spray_windows (show date and hours). If there are none in the horizon: "No safe spray hours in the next N days. Do not spray; scout the zones and re-check the forecast." Never advise spraying outside a window. Foliar nutrient follows the same rule.
- Irrigation and spray on the same day: spray in the morning window, irrigate in the evening or on another day; with sprinklers do not irrigate for several hours after a spray.
- Heat day (tmax >=38 C): irrigate early morning or evening; no spraying (the 35 C limit already blocks it).
- Wind: spray window already caps at 15 km/h; irrigation_window already prefers calmest days.
- Cold night: stays under Watch, not an item (app message: "Protect young or sensitive plants").

## 3. Bottom line (1-2 sentences)
Status uses `summarizeFarm().status`: healthy and minor map to "Healthy" ("Mostly healthy, a few spots to check" for minor), mixed to "Mixed", attention to "Needs attention", nodata to "Not enough data".
- Sentence 1: reuse the app's `headline` (consistent with the app) with 0.25 and 0.75 cut-offs unchanged.
- Sentence 2: the single most urgent to-do with its date ("Start with X by Y"), or if healthy "Nothing urgent; keep walking the field and re-check on <date>."
- Weakness to flag: "attention" can be triggered by farm-level Environmental or Agro_Meteo scores alone, flagging 100% of cells equally. If every flagged cell is flagged only by those two clusters, add "This is driven by weather conditions, not by differences inside the field."
- Tone: plain words, <20 words per sentence, shares not index values, hedged ("looks", "may", "suggests"), never "is deficient". "Scout" = walk the flagged zones first. This is satellite advice, not a diagnosis.

## 4. Crop-aware lines (only what data supports) and disclaimer
- Header names the crop, desi name and category label.
- The advisory texts are already per category, so print them verbatim (cleaned for units and jargon).
- Stage tag: for texts containing sow, re-sow, late-season, pollen, grain fill, flower, blossom, seeding, prune append "only if your crop is at this stage". The app has no growth stage.
- Cold-night warning: show "protect" wording only for warm-season/tropical categories (cereals_c4_tropical, fruits_tropical, legumes_warm_season, oilseeds_warm, tubers_tropical, vegetables_warm). For the cool-season ones (wheat, mustard, etc.) show the fact without "protect". Flag: heat 38 C, cold 4 C and spray 35 C are one-size-fits-all in forecast_rules.json.
- Disclaimer: "This report uses satellite images and weather forecasts. It points to where to look; it does not diagnose. Walk the flagged zones first and confirm with your own eyes, soil checks or a local agronomist before spraying or applying fertiliser. Follow the label dose and local advice."

## 5. Next check
- Re-run in 7-10 days (about 2 Sentinel-2 passes at ~5-day revisit).
- Re-run 3-5 days after irrigation or heavy rain or a spray/fertiliser job to see the response; vegetation indices lag application by days.
- If the scene was cloudy or the optical date is more than 10 days old, say "re-run after the next clear pass" and name the date to try.
- Print "Next check: on or after <date>".

## 6. Edge cases
- No advisories or only routine ones: Bottom line "Healthy", "Do this first" shows "Nothing urgent", "This week" shows routine scouting.
- All good and no forecast: same, plus Weather section replaced by "Forecast not available, check a local forecast before irrigating or spraying", and no by-when dates from the forecast (use "within 3 days", "this week").
- No forecast: spray items say "only after checking the forecast"; do not infer windows.
- Partial data: list missing clusters in "What we could not check"; where a cluster has no data say "not rated" and exclude its advisories (use noData). Do not state a status when `nodata`.
- Fewer than 5 qualifying items: show what exists. Never pad to reach 5.
- Very few cells (e.g. <10): one cell is >=10%, so avoid "High" wording on shares from small grids; show cell counts too.
- Radar or history unavailable: list under "What we could not check".


---

# Part B: Remote sensing expert (satellite facts, map, honesty)

# Summary & action report: satellite-data spec (remote sensing)

Principles: weight every number by cell area (cells are clipped to the field; `areaHectares`). Use only cells with a value (`hasMetricValue`), never the cluster score 0.0 (it means "no data"). Say "of the mapped area". Good/Medium/Bad come from the per-index bands in `report-indices.ts`, NOT from the 0-1 cluster scores (see flags F1, F2).

## 1. Facts, in order of importance

Field-level wording (from `summary.ts`): bad share <25% "a few spots", 25-75% "parts", >=75% "most". Overall band = band of the area-weighted mean, lowered one step if bad share >=25%.

| # | Fact | Sentence template | Numbers | Bands (from code) |
|---|---|---|---|---|
| 1 | Crop vigour (NDVI; MSAVI2 only if mean NDVI <0.3, i.e. bare soil shows; SAVI never in Farmonaut mode) | "Crop vigour is {Good/Medium/Bad} (NDVI {avg}). {bad%} of the field is Bad{, mostly in {zone}}." | mean, % Good/Medium/Bad, worst zone mean | NDVI Bad <0.3, Medium 0.3-0.6, Good >=0.6 (SAVI/MSAVI2 0.25/0.5, EVI 0.2/0.5) |
| 1b | Versus usual (NDVI anomaly), attached to #1 | "Compared with this field's usual for these dates ({n} years), growth is {near/below/well below/above} usual ({+/-diff} NDVI); {x%} is below usual." | mean diff, mean z, % below | `anomalyBandOf`: z <= -2 well below, <= -1 below, within +/-1 near, >= 1 above |
| 2 | Water: soil (RSM) and crop water (NDMI) | "Soil moisture (radar, {date}) is {dry/adequate/wet} compared with this field's own last two years; {dry%} of the field is dry. Crop water content (NDMI) is {Good/Medium/Bad}." | mean RSM, % dry, % wet, NDMI mean | RSM Dry <0.3, Adequate 0.3-0.6, Wet >0.6 (neutral words, symbols o/half/full, never Good/Bad); NDMI Bad <0.2, Good >=0.4 |
| 3 | Chlorophyll (NDRE; CIre only as an unrated "relatively lower" area when mean NDVI >=0.6) | "Leaf chlorophyll (nitrogen sign) is {Good/Medium/Bad} (NDRE {avg}); lowest in {zone}." | mean, worst zone | NDRE Bad <0.2, Good >=0.4. CIre: no rating (`rated:false`) |
| 4 | Weather (from `/forecast`, same for the whole field) | "Rain: {x} mm in the last 5 days, {y} mm expected in the next 7. {Heat/cold warning text if any}." | past and next rain totals, warnings | No bands. Show `advice` of severity `warning`/`advice` verbatim; rule values are in `forecast_rules.json` (heat >=38 C, cold <=4 C) |
| 5 | Terrain (only if `terrain.per_cell_available`) | "Ground is {flat/sloping}; {x%} lies {>=2 m} below its surroundings (water may collect), in {zone}." | mean/max slope, lowest relative height | No app thresholds. Proposed: say "low spot" only if relative elevation <= -2 m (top of the app's "1 to 2 m is not reliable" note). Otherwise "no clear low spots" |

Order rationale: vigour is always available and the main signal; water drives the biggest decision; chlorophyll is secondary; weather is field-wide; terrain is context.

## 2. Where the problems are

One static map, reuse `fieldMapSvg` (`report-map.ts`, already has north arrow, outline, `NO_DATA_FILL #d5dfdf`).
- Layer: NDVI as 3 classes (not a 10-step ramp). Fallback chain: RSM (3 neutral classes) if no optical, then RGB picture only, then no map.
- Colours: palette class 8 = Good, class 4 = Medium, class 1 = Bad from `scaleColours(paletteMode)` (honours colour-blind mode). Print-safe: a symbol (check / ! / x from `RATING_SYMBOLS`) in Bad cells if <=200 cells; letters A, B, C on zones.
- Legend: three swatches with symbols and NDVI ranges, plus "Hidden by cloud / no data" in grey. Caption: pass date, "each square is {grid_size} m", north up.
- Zone table beside it, max 3 rows plus "scattered spots (x%)": Zone letter and name | size (ha, % of field) | what is low there (vigour / water dry / below usual / low chlorophyll as symbols).

Zone naming: cells are a north-up square grid. Find connected (touching) patches of Bad cells. Keep the 3 largest patches of >=5% of field area. Name by the sector of the patch's area-weighted centroid in a 3x3 split of the field's bounding box: north-west, north, north-east, west, centre, east, south-west, south, south-east. If a patch spans >=2/3 of the field width or height, call it a "northern strip" etc. For water/chlorophyll, say "same area as A" when >=50% of the area overlaps a vigour zone, otherwise give its own name.

## 3. Honesty notes (always shown, in a small "About this picture" box)

- Satellite pass date (`imagery.optical_date`, radar `radar.date`) and age = report date minus pass date. If `image_date` and `optical_date` are null: "average of up to 12 scenes in {period}", not a single day. State radar date separately if it is >5 days from the optical date.
- Cloud: clouds, shadow and cirrus are masked, so cloud share = 1 - (area with NDVI / field area). Report "{x}% hidden by cloud". (The satellite-dates cloud figure is for the whole scene, not the field.)
- Not available parts, each one line with plain reason (mapped from `radar.reasons`, `history.status/reasons`, `terrain.note`, missing `layers`, no forecast): never blank, never zeros. E.g. "Comparison with past years: not ready yet, the field's history is still being built" / "needs at least 3 earlier years" / "assumes the same crop".
- RSM caveats: relative to this field's last 24 months, not % water; dense crop (mean NDVI >0.6) hides the soil signal; one satellite track; flooded or very dense crops unreliable; shown when `radar.confidence` is `normal`, hedged ("indicative") when `low`, omitted when `unavailable`.
- Anomaly: needs >=3 earlier years, each with >=2 clear passes within +/-15 days; assumes the same crop; first run for a field may say "building".
- Terrain: 30 m surface model (trees and buildings included), only fields >=1 ha, not reliable below 1-2 m.
- Index method: if `index_mode` is `farmonaut`: "Computed to match Farmonaut (top-of-atmosphere; values read lower, SAVI is about 1.5 x NDVI)". Do not show SAVI then.
- Confidence line (rule, pick the lowest): Start High. Lower one step for each: cloud >20% of field; picture older than 30 days (proposed; not in code); composite instead of one pass; field <0.5 ha; any of the items >=75% bad with no cross-check. Low if cloud >50% or no optical date. Format: "Confidence: Medium. One clear picture from {date} ({n} days old); {x}% hidden by cloud." Add "Satellite sees leaf colour and soil wetness only; it cannot see pests, disease or nutrient shortage before the leaf changes."

## 4. Leave out; glossary

Leave out: raw metric tables, per-cell values, cell ids, cluster scores (0-1) and "Structural/Environmental/Agro_Meteo" names, RVI, DpRVI, DpSVI, CSI, RFDI, EVI, GNDVI, VCI/TCI/VHI, SWDI, CMI, AI, SPI/SPEI, CRTI, GDD, RWI, payout, LST, soil-temperature, precip/ET means (scale unverified), dB, orbit, polarisation, percentile, sigma/z (use words), the `noData` advisories (backend "critical" text for missing metrics), SAVI/MSAVI2 beside NDVI.

Glossary (8): Satellite picture date | Vigour (NDVI, greenness 0-1) | Chlorophyll (leaf green, nitrogen sign) | Radar soil moisture (relative wetness of top few cm vs this field's last 2 years) | Usual for the season (this field's own average on the same dates in earlier years) | Hidden / no data (cloud or shadow) | Low spot and slope | Good ! Bad symbols (check, !, x).

## 5. Edge cases

- Missing part: one grey line "Not available: reason"; the rest of the page stays.
- Item with <50% mapped area: show the value with "partly hidden" and no band; <20%: treat as not available.
- Tiny field (<1 ha, 1-3 cells, or <0.5 ha): no zone table or compass names; one field-level sentence; map is the outline in one or two colours; no terrain; note mixed edge pixels; confidence capped at Medium.
- Single cell: "The field is too small to show differences inside it."
- No-data cells: grey in map, excluded from every average and share.
- All good: "No weak areas found" and no zone table; still show min-max. If mean NDVI >=0.8, add "NDVI levels off in dense crops; leaf chlorophyll is the better check." Wet RSM everywhere is "wet", not "good".
- All bad (>=75%): no zone list ("all of the field"). Say "Crop cover looks low across the whole field; check whether that is expected (just sown, harvested, fallow)". Cross-check with anomaly: near usual means it is the season, not a problem. Lower confidence one step.
- Anomaly says below usual but vigour is Good: show both; do not merge.

## Flags (scientifically weak, from code)

F1. Cluster bands (0.4/0.7) are min-max scores against crop limits (NDVI 0.4-1 maps to 0-1), so NDVI 0.64 scores 0.4 "Bad" while the index page calls it Good. The `summary.ts` headline ("438 of 440 cells need attention") also counts weather clusters that are the same in every cell. Count satellite clusters only.
F2. Index bands (NDVI 0.3/0.6, NDRE 0.2/0.4) differ from the crop-specific advisory limits in `advisory_thresholds.json` (NDVI bad <0.4 cereals, <0.5 vegetables/orchards; NDRE <0.3). A cell can be "Medium" while the advisory says low vigour. Neither accounts for crop stage.
F3. SAVI/MSAVI2 limits are unvalidated; Farmonaut mode (L1C, no haze correction) reads lower and SAVI is 1.5 x NDVI, but the same bands apply.
F4. RSM 0.3/0.6 cuts are copied from the reference platform and unchecked (field check on >=3 fields still open). RSM is rank within the field's own history, so "dry" in the wet season may be normal.
F5. Anomaly z uses a spread from only 3 years (floor 0.02); +/-15 days window across a steep growth stage widens the spread. Use the NDVI difference as the main number; propose "below usual" only if z <= -1 and difference <= -0.05 (proposed).
F6. Terrain has no thresholds; 30 m cells on a 1-3 ha field give 1-4 pixels (test field 2.81 ha: -1.7 to +0.4 m, i.e. noise). Hence the 2 m gate.
F7. "Picture age", ">20% cloud" and the 0.5 ha cut-off are proposals, not in the code.
