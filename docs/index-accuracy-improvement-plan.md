# Improving the Accuracy of Our Crop Health Indices

**What we are changing, why, and where we differ from the reference platform**

| | |
| --- | --- |
| Document | Index accuracy improvement plan |
| Version | 1.1, status updated 27 November 2026 |
| Date | 26 November 2026 |
| Prepared by | AIQ Space Ventures, Farmland Insights team |
| Intended readers | Client and management (main text); technical team (Appendix A) |
| Status | **Partly done.** Built: the compatibility option (section 5, "Already done"). The methods of phases 1 to 3 are worked out and shown step by step in `notebooks/index_accuracy_pipeline.ipynb` (steps 0 to 12), but they are **not yet in the production code**. The decisions listed in section 9 are still open unless this document says otherwise. The later work (RSM and the new layers) is in `new-indices-and-rsm-integration-plan.md`. |

---

## 1. Summary

Our crop health numbers (NDVI, SAVI and related indices) are calculated correctly. They differed from the reference platform we were compared with because the two platforms measure in different ways, not because either has broken data. This plan does two things:

1. It explains, in plain words, **why** the numbers differ.
2. It sets out the **improvements we are making** so that our numbers describe the crop as accurately as possible, and says where and why these choices differ from the reference platform.

**The key decisions:**

- **Keep using Sentinel-2 L2A images**, which have the haze of the atmosphere removed. The reference platform appears to use L1C images, which still contain the haze. L2A gives truer and more consistent crop readings.
- **Measure only the parts of the image that truly belong to the field.** On small fields, the pixels along the edge mix in the road or the neighbouring field.
- **Remove clouds, shadows and haze more carefully**, and skip a satellite pass when too much of the field is hidden.
- **Judge the crop over several passes**, against its own history, its neighbours and crop-specific limits, not from one picture.
- **Prove the accuracy with field visits and yield data.**

The work is split into three phases: *measure correctly*, *add context*, and *prove it*.

---

## 2. What the indices tell us

Satellites measure how much light the crop reflects in different colours, including colours our eyes cannot see. Healthy leaves absorb red light and reflect a lot of near-infrared light. Each index turns these readings into one number.

| Index | What it shows | In simple words |
| --- | --- | --- |
| NDVI | Greenness and vigour | How green and actively growing the crop is |
| SAVI | Greenness, corrected for bare soil | Like NDVI, but less fooled by soil showing between plants |
| MSAVI2 (new) | Same as SAVI, self-adjusting | Works out the soil correction by itself instead of using a fixed guess |
| EVI | Vigour in thick crops | Keeps telling healthy and stressed areas apart when the crop is dense |
| NDRE | Leaf chlorophyll | A sign of nitrogen status |
| NDMI | Water in the leaves | Shows crop water stress |
| NDWI | Standing water | Shows waterlogging or ponding |

Values run from -1 to 1. Bare soil is usually around 0.1 to 0.2, and a dense, healthy crop is above about 0.6.

---

## 3. Why our numbers differed from the reference platform

We compared both platforms on the same field (a tomato plot of about 1,400 m² near 17.488 N, 74.534 E) and the same satellite pass (24 November 2026).

![Our values and the reference platform's values for the same field and day, and the share of the field in each NDVI range](images/index-accuracy/04-why-values-differ.png)

*Figure 1. Left: field values. Right: share of the field in each NDVI range. The reference platform's map (grey) closely matches what we get when we rebuild it from the hazy L1C image (orange), not our haze-removed L2A image (blue).*

Our NDVI was **0.40** against the reference platform's **0.31**. Our SAVI was **0.24** against its **0.45**. Three things explain the gap:

1. **Different satellite product.** The reference platform's numbers match the L1C image, which still contains haze. Haze adds extra red light, which makes the crop look less green (section 4).
2. **A different SAVI calculation.** The reference platform's SAVI comes out at about 1.5 × its NDVI on both dates we checked. That only happens if the soil correction is applied to the raw stored numbers (0 to 10,000) instead of to the measured reflectance (0 to 1). There, the soil correction has almost no effect. Our SAVI follows the standard published formula.
3. **Different pixels counted.** The field is only about 20 m wide. Most satellite pixels on it are partly outside the field, and how those edge pixels are treated moves the result by up to 0.09 (section 5, item 1.1).

> **Important.** The reference platform does not publish its method. What we describe here is worked out from its reports and from the raw satellite data, which reproduce its maps and charts closely. Its SAVI area chart was reproduced exactly. It has not been confirmed by the reference platform itself.

---

## 4. Decision 1: use the haze-removed images (Sentinel-2 L2A)

Sentinel-2 images come in two main versions:

- **L1C** is like a photograph taken through a dirty window. The satellite looks through about 100 km of air: dust, haze, smoke and moisture. These add a glow that makes crops look less green than they are.
- **L2A** is the same photograph with the window cleaned. The European Space Agency removes the effect of the air, leaving the true colour of the ground and the crop.

![L1C seen through the haze versus L2A with haze removed, and the NDVI each gives for the same field and day](images/index-accuracy/01-l1c-vs-l2a.png)

*Figure 2. The same field on the same day reads NDVI 0.26 through the haze (L1C) and 0.40 with the haze removed (L2A).*

**Why L2A is the right choice:**

- **It shows the crop, not the weather.** On a dusty day, L1C makes a crop look stressed when nothing has happened to it.
- **Different days can be compared.** Haze changes every day, so with L1C a change might be the air, not the crop.
- **Published crop limits assume it.** Research thresholds, such as "healthy above about 0.6", are based on haze-removed data.
- **It includes a cloud map.** L2A comes with a pixel-by-pixel map of cloud and shadow that we use to remove bad pixels.

> **Where we differ from the reference platform:** it appears to use L1C (haze included). We use L2A (haze removed).
> **Why:** our readings reflect the crop itself and stay comparable from one pass to the next. Expect our NDVI to read higher than the reference platform's: in our comparison by 0.14 (24 November) and 0.18 (14 November). The gap grows with the amount of haze.

---

## 5. What we are implementing

The improved process adds checks before and after the indices are calculated:

![The improved processing steps, coloured by phase](images/index-accuracy/03-improved-process.png)

*Figure 3. Grey is already in place; blue, green and orange steps are added in phases 1, 2 and 3.*

![Three phases: measure correctly, add context, prove it](images/index-accuracy/05-roadmap.png)

*Figure 4. The three phases. Dates are not yet set (see section 9).*

Values marked *proposed* below are starting points. They will be tuned in testing and confirmed before release.

### Phase 1: Measure correctly

#### 1.1 Use only clean pixels inside the field

**What:** count only satellite pixels that lie mostly inside the field (proposed: at least 75% inside). Report how many such clean pixels there were. If there are too few (proposed: fewer than 10), mark the result "low confidence".

**Why:** each Sentinel-2 pixel is a 10 m × 10 m square. On a narrow field, most squares are only partly on the field, and the rest of the square is road, bund or the neighbour's crop. These mixed squares pull the number toward whatever is next door.

![The tomato field drawn on the satellite's 10 m pixel grid, with each pixel's share inside the field](images/index-accuracy/02-mixed-pixels.png)

*Figure 5. Of the 25 pixels touching this field, only 9 are at least 75% inside it. Depending on which pixels are counted, the field's NDVI on 24 November ranges from 0.35 to 0.44.*

> **Where we differ from the reference platform:** it counts every pixel that touches the field, weighting each by how much of it lies inside. Edge pixels therefore still contribute.
> **Why:** leaving edge pixels out stops neighbouring land from changing the field's reading. On small fields this matters more than any other single step.

#### 1.2 Check that the field boundary sits on the right spot

**What:** overlay each field boundary on the actual satellite image once, and correct it if it is shifted.

**Why:** boundaries drawn on online maps can be a few metres away from where the satellite sees the field, and satellite positions can themselves be off by up to about 10 m. On a field 20 m wide, a 10 m shift means half of what we measure belongs to the neighbour.

> **Where we differ from the reference platform:** its boundary checks are not published, so we cannot compare. We will do this check for every field.

#### 1.3 Remove clouds, shadows and haze more carefully

**What:**

- Remove more types of bad pixel from the satellite's cloud map. Remove: no data, faulty pixels, cloud, cloud shadow, thin cirrus, snow. Mark as doubtful: "dark area" and "unclassified".
- Add a second, more sensitive cloud detector, and also remove a safety margin around every cloud (proposed: 50 m).
- Check the haze level the satellite records for that pass, and flag hazy passes.
- If too much of the field is hidden (proposed: more than 25%), skip that pass and use the next clear one.

**Why:** a cloud or its shadow over part of a field makes healthy crop look dead. The standard cloud map misses thin cloud, haze and cloud edges.

> **Note on dark soils:** the black cotton soils common in Maharashtra can be wrongly marked as "dark area". That is why those pixels are flagged rather than removed.
> **Where we differ from the reference platform:** it flags cloudy passes but does not publish how, so we cannot compare the details.

#### 1.4 Use matching bands for chlorophyll (NDRE) and leaf water (NDMI)

**What:** calculate NDRE and NDMI from bands of the same sharpness (all at 20 m).

**Why:** today NDRE combines a sharp 10 m band with a blurrier 20 m band. That is like combining a sharp photo with a blurry one, and on a small field the blur brings in readings from outside it.

> **Where we differ from the reference platform:** which bands it uses for NDRE is not published. On the date compared, its NDRE (0.21) was close to ours (0.18).

#### 1.5 Add MSAVI2 next to the standard SAVI

**What:** keep SAVI with its standard formula, and add MSAVI2, which works out its soil correction from how much ground the crop covers.

**Why:** standard SAVI uses a fixed correction that suits medium crop cover. Young or widely spaced crops (like the tomato field) have more soil showing, and MSAVI2 handles that without guesswork.

> **Where we differ from the reference platform:** its SAVI behaves like 1.5 × NDVI. In practice it is a scaled NDVI with no soil correction, which is why its SAVI is higher than its NDVI. We keep the standard SAVI, which stays below NDVI for normal crops, and add MSAVI2.
> **Why:** the purpose of SAVI is to correct for soil. Copying a scaled NDVI would remove that benefit.

#### 1.6 Report the middle value, the range and a confidence flag

**What:** for each field and cell, report the middle (median) value, the low-to-high range (10th to 90th percentile), the number of clean pixels, and a confidence flag.

**Why:** an average can be pulled off by one bad pixel. The middle value is steadier, the range shows whether the field is even or patchy, and the flag tells the reader how much to trust the number.

> **Where we differ from the reference platform:** its headline number sits about 0.04 above the average of its own chart, and the rule behind it is not published. We will state exactly how our number is calculated.

#### 1.7 Use a 10 m grid that lines up with the satellite pixels

**What:** for field maps, use grid cells that match the satellite's own 10 m pixels.

**Why:** a 50 m grid turned the tomato field into just 2 cells, which hides any patchy areas. Cells that line up with the pixels avoid splitting pixels between cells.

### Phase 2: Add context

#### 2.1 Judge the trend over several passes

**What:** keep a history for each field, smooth it to remove one-off jumps, and report the direction, for example "falling for two weeks".

**Why:** one picture can mislead through a missed cloud, a little haze or the viewing angle. A doctor looks at your history, not one reading.

#### 2.2 Compare with neighbouring fields

**What:** compare each field with nearby fields of the same crop on the same date.

**Why:** if every field nearby dropped at the same time, the cause is likely the weather or the image, not this farmer's crop.

#### 2.3 Correct for the satellite's viewing angle

**What:** use a harmonised product (Harmonized Landsat and Sentinel-2, HLS) that corrects for viewing angle and adds Landsat passes. That gives a usable image every 2 to 3 days instead of every 5.

**Why:** the satellite sees a field from slightly different angles on different passes, which moves NDVI by roughly 0.02 to 0.04 even when the crop has not changed.

> **Limitation:** HLS pixels are 30 m, coarser than Sentinel-2's 10 m. For small fields we would use it only for the trend, not for the field map.

#### 2.4 Use crop- and growth-stage-based limits

**What:** set "good / medium / poor" limits per crop and by days since sowing. Sowing dates are already in the field data.

**Why:** NDVI 0.4 is good for a three-week-old tomato crop but a warning sign for three-month-old sugarcane. One scale for every crop gives wrong advice.

> **Where we differ from the reference platform:** it uses fixed limits, applied to its lower, haze-included values. Using its limits with our haze-removed values would rate fields differently. On 24 November it rated 79% of this field "poor", while the same limits on our values rate all of it "medium".

### Phase 3: Prove it

#### 3.1 Field visits and yield data

**What:** visit a set of fields per crop (proposed: 30 to 50) and record:

- crop condition and photos;
- if possible, a handheld NDVI meter reading and a leaf chlorophyll (SPAD) reading;
- the yield at harvest.

Compare these with the satellite readings and adjust the limits.

**Why:** this is the only way to show the numbers are accurate, and to state how accurate, for example "NDVI within ±0.05 of ground measurements".

#### 3.2 Sharper imagery for very small plots (if approved)

**What:** for plots under about half a hectare, consider commercial 3 m imagery (for example PlanetScope).

**Why:** at 10 m, a very small plot contains only a handful of clean pixels. Sharper imagery gives many more. It is a paid service, so it needs approval (section 9).

### Already done: a compatibility option for side-by-side comparisons

The platform now offers an index method option, **Standard** (default) or a **compatibility option** that reproduces the reference platform's way of calculating:

- the haze-included L1C image;
- SAVI on the raw stored numbers;
- every touching pixel, weighted by its share inside the field.

It changes only the satellite crop indices. Radar, temperature and weather results are the same in both.

On the 24 November pass, the compatibility option gives NDVI 0.26 and SAVI 0.39 to 0.40. These match the averages of the reference platform's own charts (about 0.26 and 0.40). Its purpose is to explain differences to clients who use both platforms; it is not meant for crop advice.

---

## 6. Summary: where we differ from the reference platform and why

| Topic | Reference platform | Our approach | Why we chose it |
| --- | --- | --- | --- |
| Satellite image | L1C, haze included (worked out from its reports) | L2A, haze removed | Reflects the crop, not the weather; days can be compared |
| SAVI | About 1.5 × NDVI (soil correction has almost no effect) | Standard SAVI, plus MSAVI2 | Keeps the soil correction that SAVI exists for |
| EVI | Its EVI page repeats its NDVI page exactly | Calculated with the EVI formula | Gives the separate dense-crop reading EVI is meant for |
| Pixels counted | Every touching pixel, weighted by its share inside | Only pixels at least 75% inside (proposed) | Stops neighbouring land changing the field's reading |
| Headline value | Rule not published | Median of clean pixels, with range and pixel count | Steady, transparent, repeatable |
| Cloud handling | Flags cloudy passes; details not published | Cloud map, second detector, safety margin, haze check | Cloudy pixels must not look like failing crop |
| Good / medium / poor limits | Fixed, applied to haze-included values | By crop and growth stage, checked against field visits | Advice that fits the crop and the stage |
| Comparison with the reference platform | Not applicable | Optional compatibility option | Lets clients reconcile the two sets of numbers |

---

## 7. What the client will see in the reports

- **Index values that describe the crop, not the weather.** Expect our NDVI to be higher than the reference platform's (by 0.14 to 0.18 in our comparison), and our SAVI lower.
- **A confidence flag and a pixel count** for each field, with a clear note when a field is too small for reliable readings.
- **A low-to-high range** next to each value, showing whether the field is even or patchy.
- **The date of the satellite pass used**, and a note if a pass was skipped because of cloud.
- From phase 2: **trends and comparisons** ("falling for two weeks", "below nearby fields").
- When the compatibility option is used, the report states it on the cover and under each index.

---

## 8. Limits and honest notes

- **Small fields are hard for any 10 m satellite.** A field of 0.14 ha contains only about 9 clean pixels. We will flag such results instead of hiding the uncertainty.
- **The reference platform's method is inferred, not confirmed.** It is worked out from its reports and the raw satellite data.
- **Satellite indices are indicators, not measurements of yield or disease.** They show where to look. Field checks confirm what is happening.
- **Accuracy figures will come from phase 3.** Until the field-visit data is collected, we can say the method is sound, but not yet how close it is in numbers.

---

## 9. Open questions (decisions needed)

These points were not assumed. They need a decision before or during phase 1.

1. **Proposed values.** Approve, as starting points to be tuned: 75% "inside" rule, minimum 10 clean pixels, 50 m cloud margin, skip a pass when more than 25% of the field is hidden, flag haze above 0.3.
2. **Fields below the minimum.** Show the result with a "low confidence" flag, or withhold it?
3. **The compatibility option's name in the app.** Its label currently names the reference platform. Should it be renamed (for example "Reference-compatible") in builds shown to clients?
4. **Which data source runs in production:** Google Earth Engine or Microsoft Planetary Computer. The second cloud detector is set up differently on each.
5. **Field-visit campaign (phase 3):** which crops and regions first, who collects the data, and the budget.
6. **Sharper imagery (phase 3):** is a budget available for commercial 3 m imagery for very small plots?
7. **Timeline:** target dates for each phase.

---

## Appendix A. Technical details (for the technical team)

**Satellite data**

- L2A on Earth Engine: `COPERNICUS/S2_SR_HARMONIZED`, reflectance = DN / 10,000.
- L2A on Planetary Computer: `sentinel-2-l2a`. For processing baseline 04.00 and later, reflectance = (DN - 1000) / 10,000.
- Compatibility option: L1C from `COPERNICUS/S2_HARMONIZED` (Earth Engine), or from Google's public bucket `gcp-public-data-sentinel-2` (Planetary Computer path). Clouds are masked with the scene classification (SCL) of the matching L2A pass.

**Cloud and haze screening (proposed)**

- Remove SCL classes 0, 1, 3, 8, 9, 10, 11. Flag classes 2 and 7.
- Second detector: Cloud Score+ on Earth Engine (`GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED`, mask where `cs_cdf` < 0.6). s2cloudless on the Planetary Computer path (it needs the L1C bands, which the platform can now read).
- Grow the cloud mask by 50 m.
- Haze: L2A `AOT` band (scale 0.001). Flag the pass when the field mean is above 0.3.
- Skip the pass when more than 25% of the field area is masked.

**Clean pixels (proposed)**

- A pixel counts when at least 75% of its area lies inside the field polygon. This is about the same as pulling the boundary in by 5 m.
- Fewer than 10 clean pixels gives "low confidence".
- Field polygons are snapped and checked against the Sentinel-2 10 m grid (UTM).

**Index formulas** (all on 0 to 1 reflectance)

- NDVI = (B8 - B4) / (B8 + B4)
- SAVI = 1.5 × (B8 - B4) / (B8 + B4 + 0.5)
- MSAVI2 = (2·B8 + 1 - √((2·B8 + 1)² - 8·(B8 - B4))) / 2
- EVI = 2.5 × (B8 - B4) / (B8 + 6·B4 - 7.5·B2 + 1)
- NDRE = (B8A - B5) / (B8A + B5), on the 20 m grid
- NDMI = (B8A - B11) / (B8A + B11), on the 20 m grid
- NDWI = (B3 - B8) / (B3 + B8)
- 20 m indices are computed on the 20 m grid, or resampled with nearest neighbour, never bilinear.

**Field and cell statistics**

- Median, 10th and 90th percentiles, and clean-pixel count per field and per cell.

**Phase 2**

- Smoothing: Whittaker or Savitzky-Golay over cloud-free passes; parameters to be tuned.
- View-angle correction: HLS v2 (`HLSS30` / `HLSL30`, 30 m). Used for trends only on small fields.

**Code locations**

- Satellite processing: `app/services/stac_service.py` (Planetary Computer) and `app/services/gee_service.py` (Earth Engine).
- Request option: `index_mode` in `app/models/requests.py`.
- Report text: `frontend/src/features/results/report.ts`.

**Evidence for section 3**

- Field `id_1`, Sentinel-2B pass of 24 November 2026, tile 43QDV.
- 25 pixels touch the field; 13 have their centre inside; 9 are at least 75% inside.
- Field NDVI on L2A by counting rule:
  - centre inside: 0.402
  - area-weighted, all touching pixels: 0.387
  - all touching pixels, equal weight: 0.350
  - pixels at least 90% inside: 0.442
- Same rules on L1C: 0.271, 0.263, 0.242 and 0.294.

---

## Appendix B. Glossary

| Term | Meaning |
| --- | --- |
| Sentinel-2 | European Space Agency satellites that photograph every field every few days |
| L1C | Sentinel-2 image as seen from space, with the haze of the atmosphere still in it |
| L2A | Sentinel-2 image with the effect of the atmosphere removed |
| Pixel | One square of the satellite image; 10 m × 10 m for the main Sentinel-2 bands |
| Reflectance | The share of sunlight a surface reflects, from 0 (none) to 1 (all) |
| Cloud map (SCL) | The pixel-by-pixel map of cloud, shadow, water and soil that comes with L2A |
| Haze (AOT) | How much dust and haze was in the air when the image was taken |
| Median | The middle value when all values are put in order |
| HLS | Harmonized Landsat and Sentinel-2: a combined, angle-corrected image product |
| Reference platform | The third-party crop monitoring platform our results were compared with |
