# Farmer report (5 pages): spec

A second download next to the detailed **Summary and action report**. That report stays as it is. This one is built from the same `SummaryModel` and covers only: **the farm boundary and crops, field condition (crop health, soil moisture, water in the crop), what to do, and weather**. A4, exactly 5 pages, body text 12 pt or larger. Page 1: header ("My Field", no crop name in the title), the facts line, the 3 tiles, then the ML crop map — coloured delineated fields over terrain shading with the thick farm boundary, captions, the location line and the crop legend. Page 1 has **no comparison line** ("You chose … for checking" is never drawn), no top-action preview and no status sentence. Without an ML result, page 1 falls back to the farm-boundary card over the terrain, with the location line and no crop list. Pages 2-4 are drawn over the crop-type fields from the ML crop run when it finished (colours only underneath, the page's own colours on top, the thick farm boundary over everything); when there is no ML result they fall back to plain cell maps over the farm boundary. Satellite crop names appear only in the page 1 ML legend — never in the title, headings or any comparison line. There is no Remember box.

## Writing rules (all blocks)

- Sentences of **12 words or fewer**. Use plain words and active voice.
- Never use NDVI, NDRE, NDMI, SAVI, "radar", "cells", scores, decimals or percentages in the text. Rain mm and temperatures are whole numbers only.
- Use only three status words: **Good** (green), **Needs a look** (amber), **Check now** (red). Use words as well as colour, because it will often be printed in black and white.
- Follow `farmer-report-draft.md`: point to where to look, never name a disease, and never give a fertiliser dose.

### Rating to word mapping (`Rated.band`, `BottomLine.status`)

| Source band                                                                                                                       | Farmer word                                           | Colour |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------ |
| good, adequate                                                                                                                    | Good                                                  | green  |
| **expected** (young or ripening crop)                                                                                             | **Good for crop age**                                 | green  |
| medium                                                                                                                            | Needs a look                                          | amber  |
| bad, dry, wet                                                                                                                     | Check now                                             | red    |
| none / nodata                                                                                                                     | "No clear picture" (grey). Never call it good or bad. | grey   |
| Use the worst band from `bottomLine.status`. If the band is `expected`, show "Good for crop age", even when a sub-reading is bad. |

## Page 1: header, tiles and the ML crop map

### A. Header (one band, 4 lines max)

- `header.title` only (field name, e.g. "My Field"). No crop name in the title: never append `header.crop` to the title.
- Area: `areaHa` → "**38 acres (15.4 ha)**" (acres = ha × 2.47, rounded; ha to 1 decimal is the only decimal allowed).
- Crop age: from `stageText`, e.g. "Day 25 after sowing".
- Picture date: `satelliteDate`, shown as "Last clear photo: …". For a composite, use the `periodEnd` date and add "(latest clear picture)".
- Report date: `generatedAt`.

### B. How is your field (3 tiles)

- One large traffic-light pill per tile: crop health, water and weather, the mapped word from `bottomLine` and the weather/water tiles.

### C. What is growing where (ML crop map)

- Title: "What is growing where". Intro: "The satellite split your farm into N parts." (N = `ml.fields`; singular "1 part").
- Map (`cropBaseOverlaySvg`, in a `card ml-card` whose SVG is height-limited to 74 mm so the map and legend fit one page): the ML delineated fields in their crop colours at 0.35 opacity over the terrain shading (DEM picture, else RGB, at 0.55 opacity; no terrain layer, no image), the whole farm boundary as a thick dark outline over everything, and a north arrow. The projection fits the render `viewBounds` when valid (the farm bounds expanded), cropping an oversized terrain raster; the background rect may extend beyond the viewBox, where the SVG clips it.
- Captions after the map, each its own note line, in this order:
  1. "Thick dark line shows your whole farm."
  2. Only when terrain shading is present: "Ground shading shows high and low land. Low parts may collect water."
  3. Only when `model.locationText` is non-null: the location line itself, e.g. "Location: 22.4936 N, 72.0047 E", as its own note line.
- Legend: one row per crop in model order — swatch, satellite crop **name**, then "N parts · about X acres" (just "N parts" when acres are unknown). "Other" is last (existing order). When `ml.otherNote` is set, add: "Other means a rare crop the satellite cannot name clearly."
- **No comparison line anywhere**: the setup-crop line (`ml.compareLine`, "You chose … for checking. Satellite found … in most parts.") is never rendered, even when the model carries one. No crop name appears in the title or headings; satellite names appear only in this legend.
- No top-action preview, no status sentence, no "Your field today" maps and no "What to do this week" list on page 1 — the page is header, tiles and this block only, so nothing is clipped.
- **No-ML fallback**: without an ML section, page 1 shows the farm-boundary card over the terrain (same thick outline, captions and location line, no crop list and no crop names). When no map can be drawn at all, only the location line (if any) remains under the tiles.
- Download waits for ML: clicking "Download farmer report (PDF)" while an ML run is still in flight waits for that run first (the button shows "Waiting for crop identification…" during the wait, separately from the full-report button), then builds the report with the fresh result so the page 1 crop map and legend and the pages 2-4 basemap colours appear. If the run fails or is superseded, the report still downloads, with the fallback card and plain maps.
- All writing rules above apply: no index names, scores, decimals or percentages (the location line's coordinates are the one exception the model supplies).

## Page 2: Crop health

- Title: "Crop health". Question line from the map: "Where is my crop strong or weak?"
- Map: the grid cells in **3 colours only** (healthy / watch / weak, or thicker / some weak parts / thinner for a young crop), plus grey hatching for no data, drawn at 0.8 opacity **over the ML crop-type fields** (crop colours at 0.35 opacity underneath) with the thick farm boundary over everything and a north arrow. Without an ML result, draw the plain cell map over the farm boundary. Zone letters (max 3) mark the parts to walk first. The legend uses only the three words, with acres per colour and no thresholds. If the crop band is `expected`, the map note says "Young crop: thin cover is normal now." Under the map add exactly: "Dark line shows your farm boundary. Grey stripes mean the satellite could not see that part."
- Below the map, up to 3 plain insight lines (`model.pageInsights.health`, each 12 words or fewer). The old "compared with past years" reading is no longer its own page; its insight lives in these lines.
- When the health map could not be drawn, show exactly: "No clear crop picture this time (cloud, or field too small). Walk the field to check." plus any insight lines.

## Page 3: Soil moisture

- Title: "Soil moisture". Question line from the soil map.
- Same structure as page 2: the soil-wetness cells in 3 colours, drawn over the ML crop-type fields (or the plain farm boundary without ML), thick farm outline, north arrow, legend with acres per colour, the how-to-read note, and up to 3 insight lines (`model.pageInsights.soil`). Soil wetness is a state, not a grade: use neutral sand-to-blue colours, never traffic-light red/green, and keep the "only a guide, check by hand" note.
- When the soil map could not be drawn, show exactly: "Satellite could not check soil wetness clearly. Check by hand." plus any insight lines.

## Page 4: Water in crop

- Title: "Water in crop" (the water map's title). Question line from the water map: "Where does my field need water?"
- Same structure as page 2: the leaf-water cells in 3 colours, drawn over the ML crop-type fields (or the plain farm boundary without ML), thick farm outline, north arrow, legend with acres per colour, the how-to-read note, and up to 3 insight lines (`model.pageInsights.water`).
- When the water map could not be drawn, show exactly: "Satellite could not see leaf water clearly." plus any insight lines.

## Page 5 (last page): Weather next 7 days

### E. Weather next 7 days

- Grid of 7 columns from `weather.days`: day name and date, an icon (sun / cloud-rain), **High / Low °C** (whole numbers), and "Rain 3 mm" or "No rain". Leave out wind unless it is over 20 km/h; in that case show "Windy".
- Below the grid, **max 3 advice lines**, each 12 words or fewer:
  1. Rain total: from `nextRainMm` ("Little rain this week: about 5 mm").
  2. Irrigation days: from `irrigationLine`. Show day names only, and say "if soil is dry".
  3. Spray days: from `sprayLine`. Show day names only, max 3 days; drop clock times.
- Frost line: when a night of 4 °C or less is forecast, show the frost line (`model.weather.frost`, e.g. "Frost risk on Mon, Tue: a light evening irrigation protects the crop.") under the advice.
- If `available` is false, show `unavailableText`.

### F. Next check and foot (no Remember box)

- When the model gives a plain next-check line (`model.nextCheckText`, at most 12 words), show it under the weather section. Leave it out when it is null or empty.
- There is **no Remember box** on the last page (or anywhere): no Remember heading, lines or phone number.
- Foot line: "Colours come from satellite pictures. Grey striped squares were hidden by cloud."

## DROP from the detailed report

The forecast-from/analysis-period lines, cell count and grid size; the "Why" column; the "Watch" list; the area-score table and meters; findings and their index values; the map thresholds legend (NDVI 0.6 …); "What we could not check"; confidence/"How sure are we"; the glossary ("Words used"); the whole "How to read this report" guide (map, readings one by one, young crops, sowing date, edges, units); "What the satellite cannot tell you"; the walk-the-field checklist; the long disclaimer; the method note; wind and the rain bar in each day; spray clock hours; and the past-rain figure. Also dropped: the Remember box (heading, lines and phone number); the setup-crop comparison line ("You chose … for checking") — satellite crop names appear only in the page 1 legend; the top-action preview, the status sentence and the "Your field today" / "What to do this week" blocks on page 1 (page 1 is header, tiles and the ML crop map).

## Worked example: Punjab live run (11 Dec 2026)

**Page 1**

> **My Field** · 38 acres (15.4 ha) · Day 25 after sowing
> Last clear photo: 10 Dec 2026 (latest clear picture) · Report: 11 Dec 2026
>
> **How is your field** — 🟢 **Good for crop age**
> Your crop is young. Light colours on the map are normal now.
> Check that the crop has come up evenly.
>
> **What is growing where**
> The satellite split your farm into 44 parts.
> _[ML crop map: coloured delineated fields over terrain shading, thick farm boundary, north arrow]_
> Thick dark line shows your whole farm.
> Ground shading shows high and low land. Low parts may collect water.
> Location: 22.4936 N, 72.0047 E
>
> - ■ Wheat — 28 parts · about 98 acres
> - ■ Cotton — 10 parts · about 79 acres
> - ■ Other — 6 parts · about 54 acres
>
> Other means a rare crop the satellite cannot name clearly.

**Page 2** (crop health over the crop-type fields, or plain without ML)

> **Crop health** — Where is my crop strong or weak?
> _[map: 3 colours, zones A–C; caption "Young crop: light colours are normal now."]_

**Page 3** (soil moisture, same structure)

> **Soil moisture**
> _[map: 3 neutral colours over the crop-type fields]_

**Page 4** (water in crop, same structure)

> **Water in crop** — Where does my field need water?
> _[map: 3 colours over the crop-type fields]_

**Page 5** (the last page)

> **Weather next 7 days**
>
> | Fri 11              | Sat 12            | Sun 13            | Mon 14           | Tue 15             | Wed 16           | Thu 17           |
> | ------------------- | ----------------- | ----------------- | ---------------- | ------------------ | ---------------- | ---------------- |
> | ☂ 20°/14° Rain 3 mm | ☼ 19°/12° No rain | ☼ 19°/10° No rain | ☼ 18°/8° No rain | ☂ 18°/7° Rain 2 mm | ☼ 19°/6° No rain | ☼ 18°/6° No rain |
>
> - Little rain this week: about 5 mm in total.
> - Irrigate only if soil is dry: Sat, Wed or Thu.
> - Good days to spray, if needed: Sat, Sun, Mon.
> - Nights get cold, down to 6°. _(optional 4th line only when tmin is 4° or lower: frost warning)_
>
> _(next-check line when the model gives one; no Remember box)_
