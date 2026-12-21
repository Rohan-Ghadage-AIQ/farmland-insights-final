# Farmer report (2-3 pages): spec

A second download next to the detailed **Summary and action report**. That report stays as it is. This one is built from the same `SummaryModel` and covers only: **field condition, actions, weather**, plus an optional ML crop page (below) when the ML crop run finished. A4, at most 3 pages (2 when the ML page is absent), body text 12 pt or larger.

## Writing rules (all blocks)
- Sentences of **12 words or fewer**. Use plain words and active voice.
- Never use NDVI, NDRE, NDMI, SAVI, "radar", "cells", scores, decimals or percentages in the text. Rain mm and temperatures are whole numbers only.
- Use only three status words: **Good** (green), **Needs a look** (amber), **Check now** (red). Use words as well as colour, because it will often be printed in black and white.
- Follow `farmer-report-draft.md`: point to where to look, never name a disease, and never give a fertiliser dose.

### Rating to word mapping (`Rated.band`, `BottomLine.status`)
| Source band | Farmer word | Colour |
|---|---|---|
| good, adequate | Good | green |
| **expected** (young or ripening crop) | **Good for crop age** | green |
| medium | Needs a look | amber |
| bad, dry, wet | Check now | red |
| none / nodata | "No clear picture" (grey). Never call it good or bad. | grey |
Use the worst band from `bottomLine.status`. If the band is `expected`, show "Good for crop age", even when a sub-reading is bad.

## Page 1

### A. Header (one band, 4 lines max)
- `header.title` (field name). Crop: `header.crop` (use the common name, e.g. "Wheat", not `cropCategory`).
- Area: `areaHa` → "**38 acres (15.4 ha)**" (acres = ha × 2.47, rounded; ha to 1 decimal is the only decimal allowed).
- Crop age: from `stageText`, e.g. "Day 25 after sowing".
- Picture date: `satelliteDate`. For a composite, use the `periodEnd` date and add "(latest clear picture)".
- Report date: `generatedAt`.

### B. How is your field (40 words max)
- One large traffic-light pill: the mapped word from `bottomLine`.
- 1–2 sentences rewritten from `bottomLine.sentences[0..1]`, keeping to the rules above.
- Small map, about 70 mm wide, from `map.cells`, with **3 colours only**: good/medium/bad, plus grey hatching for no data. North arrow. Zone letters from `map.zones` (max 3). The legend uses only the three words, with no thresholds. If the crop band is `expected`, add the caption "Young crop: light colours are normal now."

### C. What to do (max 3 actions)
- Source: `doFirst`, then `thisWeek`, sorted by priority then `when`. Cut the list at 3.
- One line per action: **What** (`action`, shortened to 8 words or fewer, no "why") · **Where** (`where` or a zone letter) · **By when** (`whenLabel` as a day plus date, e.g. "Today", "By Sat 12 Dec").
- Show a priority marker (red ● High / amber ● Medium). Do not show the words "priority" or "why".
- If there are no actions, show `nothingUrgentText` in one line.

## Optional ML page: What is growing where (after Page 1, before weather)

- Drawn **only when the ML crop run finished** (`model.ml` is not null: the satellite split the field into small fields and named a crop for each). When it is absent the report stays at 2 pages and the weather page ("Page 2" below) follows Page 1 directly.
- Title: "What is growing where".
- Intro: one sentence, 12 words or fewer, with the small-field count, e.g. "The satellite split your field into 44 small fields." Use "1 small field" for a single field.
- Map: the small fields coloured by crop, each crop in its own colour and **Other last**, full width, with a north arrow. When there are no field shapes to draw, leave the map out; the list below still shows.
- List, in the same order as the map (Other last), one row per crop: colour swatch, crop name, then on the right the field count and area, e.g. "28 small fields · about 98 acres". Areas are whole numbers; leave the area out when it is not known.
- When Other is in the list, add exactly this note: "Other means a rare crop the satellite cannot name clearly."
- All writing rules above apply: no index names, scores, decimals or percentages.

## Page 2 (last page when the ML page is absent, page 3 with it)

### D. Weather next 7 days
- Grid of 7 columns from `weather.days`: day name and date, an icon (sun / cloud-rain), **High / Low °C** (whole numbers), and "Rain 3 mm" or "No rain". Leave out wind unless it is over 20 km/h; in that case show "Windy".
- Below the grid, **max 3 advice lines**, each 12 words or fewer:
  1. Rain total: from `nextRainMm` ("Little rain this week: about 5 mm").
  2. Irrigation days: from `irrigationLine`. Show day names only, and say "if soil is dry".
  3. Spray days: from `sprayLine`. Show day names only, max 3 days; drop clock times.
- If `available` is false, show `unavailableText`.

### E. Remember (boxed, 3 lines, fixed text)
1. The satellite shows where to look. Your eyes decide.
2. It cannot name a disease or pest.
3. Doubt? Call your KVK or Kisan Call Centre **1800-180-1551** (free).

## DROP from the detailed report
The forecast-from/analysis-period lines, cell count and grid size; the "Why" column; the "Watch" list; the area-score table and meters; findings and their index values; the map thresholds legend (NDVI 0.6 …); "What we could not check"; next check; confidence/"How sure are we"; the glossary ("Words used"); the whole "How to read this report" guide (map, readings one by one, young crops, sowing date, edges, units); "What the satellite cannot tell you"; the walk-the-field checklist; the long disclaimer; the method note; wind and the rain bar in each day; spray clock hours; and the past-rain figure.

## Worked example: Punjab live run (11 Dec 2026)

**Page 1**

> **My Field: Wheat** · 38 acres (15.4 ha) · Day 25 after sowing
> Picture: 10 Dec 2026 (latest clear picture) · Report: 11 Dec 2026
>
> **How is your field** — 🟢 **Good for crop age**
> Your wheat is young. Light colours on the map are normal now.
> Check that the crop has come up evenly.
> *[map: 3 colours, zones A–C; caption "Young crop: light colours are normal now."]*
>
> **What to do**
> 1. ● Medium · Walk the field, check even crop · Whole field · **Today**
> 2. ● High · Feel soil by hand, 15 cm deep · Whole field · **By Sat 12 Dec**

**Page 2** (the last page; page 3 when the ML page above is present — this run had no ML page)

> **Weather next 7 days**
> | Fri 11 | Sat 12 | Sun 13 | Mon 14 | Tue 15 | Wed 16 | Thu 17 |
> |---|---|---|---|---|---|---|
> | ☂ 20°/14° Rain 3 mm | ☼ 19°/12° No rain | ☼ 19°/10° No rain | ☼ 18°/8° No rain | ☂ 18°/7° Rain 2 mm | ☼ 19°/6° No rain | ☼ 18°/6° No rain |
>
> - Little rain this week: about 5 mm in total.
> - Irrigate only if soil is dry: Sat, Wed or Thu.
> - Good days to spray, if needed: Sat, Sun, Mon.
> - Nights get cold, down to 6°. *(optional 4th line only when tmin is 4° or lower: frost warning)*
>
> **Remember**
> 1. The satellite shows where to look. Your eyes decide.
> 2. It cannot name a disease or pest.
> 3. Doubt? Call your KVK or Kisan Call Centre 1800-180-1551 (free).

Note: Action 2 lists the higher priority (High) second because it is due later. Sort order is priority first, so the renderer would put it first. Either order is fine, but implement **priority, then date**. The example keeps the order of the live run for comparison.
