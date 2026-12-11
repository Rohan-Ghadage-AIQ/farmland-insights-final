import type { FarmFeatureCollection, GridAnalysisFeature } from '@/domain';
import type { CellClass, DayCell, SummaryModel, TodoItem } from './model';

/**
 * A rich, made-up `SummaryModel` plus matching cell geometry, for visual checks and tests of the page
 * renderer (`renderSummaryHtml(exampleSummaryModel, { geometry: exampleGeometry })`). Not used by app
 * code. The numbers are invented; the wording follows docs/summary-report-spec.md.
 */

const ROWS = 7;
const COLS = 10;
const ORIGIN_LNG = 77;
const ORIGIN_LAT = 28;
const CELL = 0.0004;

function classAt(row: number, col: number): CellClass {
  if (row <= 2 && col >= 7) return 'bad';
  if (row >= 5 && col <= 2) return 'bad';
  if (row === 3 && (col === 4 || col === 5)) return 'nodata';
  if (row >= 3 && row <= 4 && col >= 6 && col <= 8) return 'medium';
  if (row <= 1 && col >= 5 && col <= 6) return 'medium';
  return 'good';
}

function cellFeature(row: number, col: number): GridAnalysisFeature {
  const x = ORIGIN_LNG + col * CELL;
  const y = ORIGIN_LAT - row * CELL;
  const id = row * COLS + col + 1;
  return {
    type: 'Feature',
    id,
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, y],
          [x + CELL, y],
          [x + CELL, y + CELL],
          [x, y + CELL],
          [x, y],
        ],
      ],
    },
    properties: {
      grid_id: id,
      cpi_scores: {
        Structural: 0.5,
        Chlorophyll: 0.5,
        Water_Drought: 0.5,
        Environmental: 0.5,
        Agro_Meteo: 0.5,
      },
    },
  };
}

const gridCells: GridAnalysisFeature[] = [];
const mapCells: { id: number; cls: CellClass }[] = [];
for (let row = 0; row < ROWS; row += 1) {
  for (let col = 0; col < COLS; col += 1) {
    gridCells.push(cellFeature(row, col));
    mapCells.push({ id: row * COLS + col + 1, cls: classAt(row, col) });
  }
}

const farmRing: [number, number][] = [
  [ORIGIN_LNG, ORIGIN_LAT - (ROWS - 1) * CELL],
  [ORIGIN_LNG + COLS * CELL, ORIGIN_LAT - (ROWS - 1) * CELL],
  [ORIGIN_LNG + COLS * CELL, ORIGIN_LAT + CELL],
  [ORIGIN_LNG, ORIGIN_LAT + CELL],
  [ORIGIN_LNG, ORIGIN_LAT - (ROWS - 1) * CELL],
];

const farm: FarmFeatureCollection = {
  type: 'FeatureCollection',
  features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [farmRing] } }],
};

/** The cells (70 squares on a 10 x 7 grid) and the field outline the example map is drawn from. */
export const exampleGeometry: {
  readonly cells: readonly GridAnalysisFeature[];
  readonly farm: FarmFeatureCollection;
} = { cells: gridCells, farm };

const doFirst: TodoItem[] = [
  {
    id: 'irrigate',
    category: 'irrigate',
    action: 'Irrigate the dry zones tomorrow morning, before the hot days start.',
    where: 'About 1 in 4 of the field, mostly the north-east part',
    why: 'Signs of water stress and dry soil',
    when: 'within_3_days',
    whenLabel: 'Within 3 days (by Fri 4 Dec)',
    priority: 'high',
    cellCount: 18,
    totalCells: 67,
  },
  {
    id: 'scout',
    category: 'scout',
    action: 'Walk the north-east part and look for pale or thin plants. Dig 15 cm to check soil.',
    where: 'About 1 in 7 of the field, mostly the north-east part',
    why: 'Crop cover is thin',
    when: 'today',
    whenLabel: 'Today',
    priority: 'high',
    cellCount: 9,
    totalCells: 67,
  },
  {
    id: 'spray',
    category: 'spray',
    action: 'If you need to spray, use the calm morning hours on Thursday only.',
    where: 'Whole field',
    why: 'Rain and wind make other days unsafe',
    when: 'within_3_days',
    whenLabel: 'Within 3 days (by Thu 3 Dec)',
    priority: 'medium',
    cellCount: 67,
    totalCells: 67,
  },
];

const thisWeek: TodoItem[] = [
  {
    id: 'nutrient',
    category: 'nutrient',
    action: 'Top up nitrogen on the pale leaf zone after the next rain (about 45 kg per hectare).',
    where: 'About 1 in 10 of the field, south-west part',
    why: 'Leaves look pale',
    when: 'this_week',
    whenLabel: 'This week',
    priority: 'medium',
    cellCount: 6,
    totalCells: 67,
  },
  {
    id: 'scout-sw',
    category: 'scout',
    action: 'Check the south-west corner for weeds, pests or a blocked water channel.',
    where: 'South-west part',
    why: 'Growth is below usual for the season',
    when: 'this_week',
    whenLabel: 'This week',
    priority: 'low',
    cellCount: 6,
    totalCells: 67,
  },
];

const days: DayCell[] = [
  { label: 'Tue 1 Dec', tmaxC: 29, tminC: 16, rainMm: 0, windKmh: 9, flag: 'Dry' },
  { label: 'Wed 2 Dec', tmaxC: 31, tminC: 17, rainMm: 0, windKmh: 12, flag: 'Dry' },
  { label: 'Thu 3 Dec', tmaxC: 33, tminC: 18, rainMm: 0.4, windKmh: 7, flag: 'Dry' },
  { label: 'Fri 4 Dec', tmaxC: 38, tminC: 20, rainMm: 0, windKmh: 14, flag: 'Hot' },
  { label: 'Sat 5 Dec', tmaxC: 30, tminC: 19, rainMm: 11.5, windKmh: 22, flag: 'Rain' },
  { label: 'Sun 6 Dec', tmaxC: 26, tminC: 14, rainMm: 4.2, windKmh: 18, flag: 'Rain' },
  { label: 'Mon 7 Dec', tmaxC: 25, tminC: 3, rainMm: 0, windKmh: 11, flag: 'Cold nights' },
];

/** A "mixed" field with three urgent items, a 7-day forecast, a map with two zones and all notes. */
export const exampleSummaryModel: SummaryModel = {
  header: {
    title: 'Summary and action report',
    crop: 'Wheat (Gehu)',
    cropCategory: 'Cereals, cool season',
    areaHa: 2.81,
    cellCount: 67,
    gridSizeM: 40,
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    satelliteDate: '2026-11-20',
    satelliteText: '20 Nov (11 days old)',
    forecastDate: '2026-12-01',
    generatedAt: '2026-12-01T09:30:00.000Z',
  },
  bottomLine: {
    status: 'mixed',
    statusLabel: 'Mixed',
    sentences: [
      'Parts of your field need attention: about 1 in 4 cells look weak.',
      'Start with checking the north-east part today, then irrigate by Fri 4 Dec.',
    ],
  },
  doFirst,
  thisWeek,
  nothingUrgentText: null,
  watch: [
    { text: 'Hot day on Fri 4 Dec (38 °C). Irrigate early morning or in the evening.' },
    { text: 'Heavy rain on Sat 5 Dec (about 12 mm). Hold nutrient work until after it.' },
    { text: 'Cold night on Mon 7 Dec (3 °C). The fact is shown; no action needed for wheat.' },
  ],
  weather: {
    available: true,
    days,
    pastRainMm: 3.2,
    nextRainMm: 16.1,
    irrigationLine: 'Wed 2 Dec, Thu 3 Dec (less than 1 mm of rain, light wind)',
    sprayLine: 'Thu 3 Dec 06:00 to 09:00 (wind 15 km/h or less, rain chance under 30 percent)',
    adviceLines: ['Hot spell expected on Fri 4 Dec. Irrigate early or late in the day.'],
    unavailableText: null,
  },
  findings: [
    {
      id: 'vigour',
      title: 'Crop cover',
      sentence:
        'Crop cover is Medium (NDVI 0.52). 14% of the field is Bad, mostly in the north-east.',
      rated: { word: 'Medium', symbol: '!', band: 'medium' },
      available: true,
    },
    {
      id: 'vs_usual',
      title: 'Compared with usual',
      sentence:
        'Compared with this field’s usual for these dates (3 years), growth is below usual (-0.06 NDVI).',
      rated: { word: 'Bad', symbol: '×', band: 'bad' },
      available: true,
    },
    {
      id: 'water',
      title: 'Water',
      sentence:
        'Soil moisture (radar, 18 Nov) is dry compared with this field’s own last two years. Crop water content (NDMI) is Medium.',
      rated: { word: 'Dry', symbol: '○', band: 'dry' },
      available: true,
    },
    {
      id: 'chlorophyll',
      title: 'Leaf health',
      sentence:
        'Leaf health (chlorophyll, a nitrogen sign) is Good (NDRE 0.43); lowest in the south-west.',
      rated: { word: 'Good', symbol: '✓', band: 'good' },
      available: true,
    },
  ],
  areaScores: [
    {
      name: 'Water',
      rated: { word: 'Bad', symbol: '×', band: 'bad' },
      scoreText: '0.31',
      isFieldWide: false,
    },
    {
      name: 'Crop cover',
      rated: { word: 'Medium', symbol: '!', band: 'medium' },
      scoreText: '0.52',
      isFieldWide: false,
    },
    {
      name: 'Leaf health',
      rated: { word: 'Good', symbol: '✓', band: 'good' },
      scoreText: '0.78',
      isFieldWide: false,
    },
    {
      name: 'Weather on the farm',
      rated: { word: 'Medium', symbol: '!', band: 'medium' },
      scoreText: '0.60',
      isFieldWide: true,
    },
    {
      name: 'Rain and heat',
      rated: { word: 'Not rated', symbol: '–', band: 'none' },
      scoreText: '–',
      isFieldWide: true,
    },
  ],
  map: {
    layer: 'ndvi',
    caption: 'Crop vigour (NDVI) on 20 Nov. Each square is 40 m. North is up.',
    cells: mapCells,
    legend: [
      { cls: 'good', symbol: '✓', label: 'Good (NDVI 0.6 or more)' },
      { cls: 'medium', symbol: '!', label: 'Medium (NDVI 0.3 to 0.6)' },
      { cls: 'bad', symbol: '×', label: 'Bad (NDVI under 0.3)' },
      { cls: 'nodata', symbol: '–', label: 'Hidden by cloud or no data' },
    ],
    markBadCells: true,
    zones: [
      {
        letter: 'A',
        name: 'North-east part',
        areaHa: 0.58,
        sharePct: 14,
        flags: ['Low crop cover ×', 'Dry ○', 'Below usual ×'],
        centroid: [ORIGIN_LNG + 8.5 * CELL, ORIGIN_LAT - 0.5 * CELL],
      },
      {
        letter: 'B',
        name: 'South-west part',
        areaHa: 0.39,
        sharePct: 9,
        flags: ['Low crop cover ×', 'Pale leaves !'],
        centroid: [ORIGIN_LNG + 1.5 * CELL, ORIGIN_LAT - 5 * CELL],
      },
    ],
    scatteredNote: 'Scattered spots (6% of the field)',
  },
  notChecked: [
    {
      what: 'Ground height and low spots',
      reason: 'the field is under 3 ha, so the 30 m height model is not reliable',
    },
    {
      what: 'Part of the field (6%)',
      reason: 'hidden by cloud on 20 Nov, so it is left out of every average',
    },
    {
      what: 'Growth stage',
      reason: 'the app does not know the sowing date, so advice assumes any stage',
    },
  ],
  confidence: {
    level: 'Medium',
    line: 'Confidence: Medium. One clear picture from 20 Nov (11 days old); 6% hidden by cloud.',
    limit:
      'The satellite sees leaf colour and soil wetness only. It cannot see pests, disease or a nutrient shortage before the leaf changes.',
  },
  nextCheck: {
    date: '2026-12-08',
    text: 'Next check: on or after Tue 8 Dec, or 3 to 5 days after irrigation or heavy rain.',
  },
  glossary: [
    { term: 'Satellite picture date', meaning: 'The day the satellite passed over the field.' },
    { term: 'Vigour (NDVI)', meaning: 'How green and dense the crop is, from 0 to 1.' },
    { term: 'Chlorophyll', meaning: 'Leaf green. A pale leaf can be a sign of low nitrogen.' },
    {
      term: 'Radar soil moisture',
      meaning:
        'How wet the top few centimetres of soil are, compared with this field’s last 2 years.',
    },
    {
      term: 'Usual for the season',
      meaning: 'This field’s own average on the same dates in earlier years.',
    },
    { term: 'Hidden or no data', meaning: 'Cloud or shadow covered the cell, so it is not rated.' },
    {
      term: 'Low spot and slope',
      meaning: 'Ground lower than its surroundings, where water may collect.',
    },
    { term: '✓ ! ×', meaning: 'Good, Medium and Bad. The symbol says it where colour does not.' },
  ],
  disclaimer:
    'This report uses satellite images and weather forecasts. It points to where to look; it does not diagnose. Walk the flagged zones first and confirm with your own eyes, soil checks or a local agronomist before spraying or applying fertiliser. Follow the label dose and local advice.',
  methodNote:
    'Satellite values were computed to match the reference platform, so they read lower than the usual method.',
};
