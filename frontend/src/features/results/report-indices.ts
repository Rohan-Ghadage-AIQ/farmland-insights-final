import { scaleColours, type MetricKey, type PaletteMode } from '@/domain';

/**
 * The satellite indices the report gives a page each, grouped the way an agronomist reads them:
 * radar, crop health, irrigation. The Good / Medium / Bad bands are a reading aid for the report,
 * not crop-specific thresholds (those drive the advice text, which comes from the backend).
 */

export type IndexSensor = 'radar' | 'optical' | 'weather';

export type BandRating = 'good' | 'medium' | 'bad';

export interface IndexBands {
  /** Value range the colour scale covers; values outside it take the end colour. */
  readonly domain: readonly [number, number];
  /** Boundary between Bad and Medium, and between Medium and Good, in scale order. */
  readonly cuts: readonly [number, number];
  /** False when lower values are the healthy end (NDWI: positive means standing water). */
  readonly higherIsBetter: boolean;
  /**
   * Own words for the three bands, keyed by the slot they fill (`bad` is the low end of the scale when
   * higher is better). Without them the bands read Good / Medium / Bad.
   */
  readonly labels?: Readonly<Record<BandRating, string>>;
  /**
   * The index describes a state, not a quality (soil moisture: a wetter soil is not always better), so
   * the map, chips and legend use neutral colours instead of the good-to-bad ones, and the top band
   * starts strictly above the upper cut.
   */
  readonly neutral?: boolean;
  /** False when the limits are not calibrated yet: the map and value are shown without any rating. */
  readonly rated?: boolean;
}

export interface ReportIndex {
  readonly key: MetricKey;
  /** Abbreviation shown large on the scale card. */
  readonly short: string;
  readonly name: string;
  /** What the index tells the farmer, in two or three words. */
  readonly tagline: string;
  /** A second, smaller line under the tagline. */
  readonly hint: string;
  readonly sensor: IndexSensor;
  /** What the map shows and when to look at it. */
  readonly about: string;
  /** How it is measured. */
  readonly background: string;
  /** Absent for farm-wide values, which have no map or bands. */
  readonly bands?: IndexBands;
  /** Name used in a section title when `short` is too terse (evapotranspiration). */
  readonly listName?: string;
  /** The page is left out when no cell has a value (indices that older servers do not return). */
  readonly optional?: boolean;
}

export interface ReportIndexGroup {
  readonly id: string;
  /** Section name; the index names are appended by `groupTitle`. */
  readonly heading: string;
  readonly indices: readonly ReportIndex[];
}

/** `Crop Health (NDVI, EVI, SAVI)`: the heading with the indices that actually have a page. */
export function groupTitle(group: ReportIndexGroup, indices: readonly ReportIndex[]): string {
  return `${group.heading} (${indices.map((index) => index.listName ?? index.short).join(', ')})`;
}

/** What the report calls each Good / Medium / Bad slot of an index. */
export function bandLabels(bands: IndexBands): Readonly<Record<BandRating, string>> {
  return bands.labels ?? { good: 'Good', medium: 'Medium', bad: 'Bad' };
}

const UNIT: IndexBands['domain'] = [0, 1];

const RVI: ReportIndex = {
  key: 'rvi',
  short: 'RVI',
  name: 'Radar Vegetation Index',
  tagline: 'Crop health (radar)',
  hint: 'Works through heavy cloud',
  sensor: 'radar',
  about:
    'Radar map of how much crop is standing in the field. Red areas have little biomass or bare soil; green areas have a dense, growing canopy. Use it when clouds hide the optical images.',
  background:
    'Sentinel-1 sends microwaves to the ground and records the echo in two polarisations, VV and VH. Leaves and stems scatter the signal in random directions, which strengthens the cross-polarised VH echo. RVI = 4·VH / (VV + VH) is close to 0 over smooth bare soil and rises as the crop grows, levelling off once the canopy closes. Microwaves pass through cloud, so RVI is available in any weather.',
  bands: { domain: UNIT, cuts: [0.3, 0.6], higherIsBetter: true },
};

const RSM: ReportIndex = {
  key: 'rsm',
  short: 'RSM',
  name: 'Radar Soil Moisture',
  tagline: 'Soil moisture (radar)',
  hint: 'Works through heavy cloud',
  sensor: 'radar',
  about:
    'Relative wetness of the top few centimetres of soil: 0 is the driest and 1 the wettest this field has been over the past two years. Dry, adequate and wet describe the state of the soil, not good or bad: a wetter soil is not always better, because waterlogging harms crops too.',
  background:
    'Wet soil reflects more radar energy than dry soil. For each cell, RSM averages the Sentinel-1 VV echo over the cell’s clean pixels, converts it to decibels and places it between the cell’s own driest (5th percentile) and wettest (95th percentile) reading over the previous 24 months, from one satellite orbit track, a method known as change detection. It is relative to the field, not a volumetric measurement; it is left empty when the wet-to-dry spread is under 1 dB, and a dense canopy weakens the soil signal.',
  bands: {
    domain: UNIT,
    cuts: [0.3, 0.6],
    higherIsBetter: true,
    labels: { bad: 'Dry', medium: 'Adequate', good: 'Wet' },
    neutral: true,
  },
};

const NDVI: ReportIndex = {
  key: 'ndvi',
  short: 'NDVI',
  name: 'Normalized Difference Vegetation Index',
  tagline: 'Crop vigour',
  hint: 'Best from early growth to mid-season',
  sensor: 'optical',
  about:
    'Colour map of how green and vigorous the crop is. Red patches are growing less than the rest of the field and are worth a visit. NDVI stops changing once the canopy is very dense; use EVI or NDRE then.',
  background:
    'Healthy leaves absorb red light for photosynthesis and strongly reflect near-infrared (NIR) light. NDVI = (NIR − Red) / (NIR + Red) turns that contrast into a number from −1 to 1: bare soil reads about 0.1–0.2 and a dense, healthy crop above 0.6. It is computed from Sentinel-2 at 10 m resolution.',
  bands: { domain: UNIT, cuts: [0.3, 0.6], higherIsBetter: true },
};

const EVI: ReportIndex = {
  key: 'evi',
  short: 'EVI',
  name: 'Enhanced Vegetation Index',
  tagline: 'Vigour in dense canopy',
  hint: 'Best later in the season',
  sensor: 'optical',
  about:
    'Like NDVI, but it keeps telling healthy and stressed areas apart when the canopy is thick. Use it later in the season, once NDVI is high everywhere.',
  background:
    'EVI = 2.5·(NIR − Red) / (NIR + 6·Red − 7.5·Blue + 1). The blue band corrects for haze and dust in the air, and the extra terms damp the soil background, so EVI saturates far less than NDVI over dense crops.',
  bands: { domain: UNIT, cuts: [0.2, 0.5], higherIsBetter: true },
};

const SAVI: ReportIndex = {
  key: 'savi',
  short: 'SAVI',
  name: 'Soil Adjusted Vegetation Index',
  tagline: 'Vigour on sparse cover',
  hint: 'Best early, or in widely spaced crops',
  sensor: 'optical',
  about:
    'Vegetation map that corrects for bright soil showing between the plants. Use it early in the season or for row crops and orchards where much of the ground is still bare.',
  background:
    'When plants cover little of the ground, the soil’s brightness distorts NDVI. SAVI = 1.5·(NIR − Red) / (NIR + Red + 0.5) adds a soil-brightness correction (L = 0.5), so sparse stands on light and dark soils read comparably.',
  bands: { domain: UNIT, cuts: [0.25, 0.5], higherIsBetter: true },
};

const MSAVI2: ReportIndex = {
  key: 'msavi2',
  short: 'MSAVI2',
  name: 'Modified Soil Adjusted Vegetation Index',
  tagline: 'Vigour on young crops',
  hint: 'Works out its own soil correction',
  sensor: 'optical',
  about:
    'Vegetation map for young or widely spaced crops, where much bare soil shows between the plants. It adjusts for the soil by itself, so no fixed correction has to be guessed. Red areas are growing less than the rest of the field.',
  background:
    'SAVI uses a fixed soil correction. MSAVI2 = (2·NIR + 1 − √((2·NIR + 1)² − 8·(NIR − Red))) / 2 (Sentinel-2 B08 and B04) lets the correction follow how much ground the crop covers, so it stays steady from bare soil to a closed canopy. The Good, Medium and Bad limits start from the SAVI limits and have not yet been checked against field data. MSAVI2 is shown for information and is not part of any area score.',
  bands: { domain: UNIT, cuts: [0.25, 0.5], higherIsBetter: true },
  optional: true,
};

const NDRE: ReportIndex = {
  key: 'ndre',
  short: 'NDRE',
  name: 'Normalized Difference Red Edge',
  tagline: 'Leaf colour',
  hint: 'Best mid- to late-season',
  sensor: 'optical',
  about:
    'Shows leaf colour: deep green or pale. Pale leaves can come from water, disease, crop age or nutrient shortage, so check with a soil test or Soil Health Card before adding any fertiliser. It stays informative after NDVI has levelled off.',
  background:
    'The red-edge band sits where leaf reflectance climbs steeply from red to near-infrared, and that slope shifts with chlorophyll content. NDRE = (NIR − RedEdge) / (NIR + RedEdge) reads deeper into the canopy than NDVI and saturates later, so it still shows differences in leaf colour in thick crops. A low value does not by itself say which nutrient, if any, is short.',
  bands: { domain: UNIT, cuts: [0.2, 0.4], higherIsBetter: true },
};

const CIRE: ReportIndex = {
  key: 'cire',
  short: 'CIre',
  name: 'Red-edge Chlorophyll Index',
  tagline: 'Chlorophyll in dense crops',
  hint: 'No rating until calibrated by crop',
  sensor: 'optical',
  about:
    'Chlorophyll map for dense crops such as sugarcane, where NDVI no longer changes. Higher values mean greener leaves; pale leaves can come from water, disease, crop age or nutrient shortage. It is shown as a map and a value only: there is no Good, Medium or Bad rating until the limits have been calibrated for each crop with field data.',
  background:
    'CIre = B07 / B05 − 1, from the Sentinel-2 red-edge bands at 20 m resolution. It keeps rising with chlorophyll after NDVI has levelled off. Fields too narrow for clean 20 m pixels use the share-weighted pixels that touch each cell, which makes the value less certain. CIre is shown for information and is not part of any area score.',
  // The cuts are never shown: without a calibration there is no rating, only the colour scale.
  bands: { domain: [0, 5], cuts: [1, 2], higherIsBetter: true, rated: false },
  optional: true,
};

const NDWI: ReportIndex = {
  key: 'ndwi',
  short: 'NDWI',
  name: 'Normalized Difference Water Index',
  tagline: 'Standing water',
  hint: 'Lower is normal; near 0 or above is water',
  sensor: 'optical',
  about:
    'Highlights standing water and waterlogged patches. Crop and dry soil read well below 0; values near or above 0 mean water on the surface, for example after heavy rain or over-irrigation. Red marks those wet patches.',
  background:
    'Open water absorbs near-infrared light almost completely but still reflects some green light. NDWI = (Green − NIR) / (Green + NIR), from Sentinel-2, is therefore positive over water and negative over vegetation and soil, which makes it the quickest way to spot ponding and drainage problems. For the water held inside the crop, see NDMI.',
  bands: { domain: [-1, 1], cuts: [-0.3, 0], higherIsBetter: false },
};

const FARMONAUT_NDWI: ReportIndex = {
  key: 'ndwi_farmonaut',
  short: 'Farmonaut NDWI',
  name: 'Normalized Difference Water Index, crop water',
  tagline: 'Water in the crop',
  hint: 'Higher is wetter; the NDWI Farmonaut reports',
  sensor: 'optical',
  about:
    'Water held in the crop canopy, computed the way Farmonaut computes its NDWI so the two reports can be compared directly. Red areas hold less water than the rest of the field. This is a different index from the NDWI above, which looks for standing water.',
  background:
    'Farmonaut NDWI = (NIR − SWIR2) / (NIR + SWIR2), from Sentinel-2 bands B8 (842 nm) and B12 (2190 nm). Leaf water absorbs the short-wave infrared, so wetter crops read higher. B12 is a 20 m band, resampled onto the 10 m grid.',
  bands: { domain: UNIT, cuts: [0.4, 0.7], higherIsBetter: true },
};

const NDMI: ReportIndex = {
  key: 'ndmi',
  short: 'NDMI',
  name: 'Normalized Difference Moisture Index',
  tagline: 'Crop water content',
  hint: 'Also changes with crop thickness',
  sensor: 'optical',
  about:
    'How much water the leaves seem to hold; it also changes with crop thickness. Red areas may be thin, young or short of water, so check the soil and the leaves there before deciding.',
  background:
    'Water in leaves absorbs short-wave infrared (SWIR) light, while near-infrared is reflected by the leaf structure whatever its water content. NDMI = (NIR − SWIR) / (NIR + SWIR) isolates the water signal, so it tends to fall as plants dry out, but a thinner crop also reads lower.',
  bands: { domain: [-0.2, 0.8], cuts: [0.2, 0.4], higherIsBetter: true },
};

const ET: ReportIndex = {
  key: 'et_actual',
  short: 'ET',
  listName: 'Evapotranspiration',
  name: 'Evapotranspiration',
  tagline: 'Water loss to the air',
  hint: 'Same for the whole field (weather data)',
  sensor: 'weather',
  about:
    'How much water leaves the field through evaporation from the soil and transpiration by the crop. High water loss together with low NDMI is a signal to irrigate; when NDWI and NDMI look normal it needs no action.',
  background:
    'Evapotranspiration (ET) combines soil evaporation and plant transpiration. It comes from weather data for the farm’s location, averaged over the report period, so it is one value for the whole field. Irrigation should roughly replace the water ET removes.',
};

export const REPORT_INDEX_GROUPS: readonly ReportIndexGroup[] = [
  { id: 'radar', heading: 'Radar', indices: [RVI, RSM] },
  {
    id: 'crop-health',
    heading: 'Crop Health',
    indices: [NDVI, EVI, SAVI, MSAVI2, NDRE, CIRE],
  },
  { id: 'irrigation', heading: 'Irrigation', indices: [NDWI, FARMONAUT_NDWI, NDMI, ET] },
];

/** Good / Medium / Bad for a value, following the index's direction. */
export function bandOf(bands: IndexBands, value: number): BandRating {
  const [low, high] = bands.cuts;
  if (bands.higherIsBetter) {
    // A neutral index keeps a value exactly on the upper cut in the middle band (wet is above 0.6).
    if (bands.neutral === true ? value > high : value >= high) return 'good';
    return value >= low ? 'medium' : 'bad';
  }
  if (value <= low) return 'good';
  return value <= high ? 'medium' : 'bad';
}

/**
 * Ten sand-to-blue classes for neutral indices (dry to wet) in the standard palette. The colour-blind
 * palette is already a plain dark-to-light scale with no good-or-bad reading, so it is used as it is.
 */
const NEUTRAL_STANDARD: readonly string[] = [
  '#8c510a',
  '#b07a35',
  '#d0a85f',
  '#e3cf9b',
  '#efe6c8',
  '#d6e6ec',
  '#a8cde0',
  '#6fa8cf',
  '#3b7fb8',
  '#1b4f8a',
];

/** The ten class colours of an index's map and legend, left to right along its scale. */
export function rampColours(bands: IndexBands, mode: PaletteMode): readonly string[] {
  if (bands.neutral === true && mode === 'standard') return NEUTRAL_STANDARD;
  const colours = scaleColours(mode);
  // The poor end of the palette is the unhealthy end, whichever way the index runs.
  return bands.higherIsBetter || bands.neutral === true ? colours : [...colours].reverse();
}

/** Which of the ten classes a value falls in (0 = left end of the scale). */
export function scaleClass(bands: IndexBands, value: number): number {
  const [min, max] = bands.domain;
  const t = Math.min(1, Math.max(0, (value - min) / (max - min)));
  return Math.min(NEUTRAL_STANDARD.length - 1, Math.floor(t * NEUTRAL_STANDARD.length));
}

/** The colour for a value, from the chosen palette. */
export function scaleColour(bands: IndexBands, value: number, mode: PaletteMode): string {
  return rampColours(bands, mode)[scaleClass(bands, value)] ?? '#cccccc';
}
