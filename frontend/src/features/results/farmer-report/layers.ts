import type { PaletteMode } from '@/domain';
import type { ReportInput } from '../report';
import { bandOf } from '../report-indices';
import { NOT_AVAILABLE_BELOW_COVERAGE } from '../summary-report/config';
import {
  bandsOfIndex,
  coverageOf,
  createFieldContext,
  type FieldContext,
  type Reading,
} from '../summary-report/field-data';
import type { Zone } from '../summary-report/model';
import { ratingColours } from '../summary-report/style';
import type { FarmerMap, MapClass } from './model';

/**
 * The picture maps of the farmer report: crop health (NDVI), soil moisture (radar RSM),
 * water in the crop leaves (NDMI) and "compared with past years" (kept for compatibility,
 * no longer a farmer page). Each cell gets one of three plain classes; the share of the
 * field in each class is given in acres.
 *
 * Physical split (verified in `report-indices.ts` / `summary-report/findings.ts`):
 * NDVI = leaf greenness/cover, NDMI = water held in the leaves, RSM = relative wetness
 * of the top soil from Sentinel-1 radar (0 driest / 1 wettest this field in two years,
 * not an absolute volumetric reading). Leaf water and soil wetness are different
 * questions, so they are separate maps now instead of one "water" map switching source.
 */

/** z-score of NDVI against the field's own past years from which a cell reads "better" or "worse". */
const CHANGE_Z = 1;

const YOUNG_FILLS = { a: '#1b7a3a', b: '#7fbf7b', c: '#d9f0d3' } as const;
const WATER_FILLS = { a: '#2f6fa8', b: '#f2b25c', c: '#b4441b' } as const;
/**
 * Neutral sand-to-blue for soil (report-indices NEUTRAL_STANDARD ends): wettest is dark
 * blue, driest is sand brown. Deliberately not traffic-light red/green: a wetter soil is
 * a state, not "better" (waterlogging harms too; see `RSM` in report-indices.ts).
 */
const SOIL_FILLS = { a: '#1b4f8a', b: '#d6e6ec', c: '#8c510a' } as const;
const SAME_FILL = '#e6dfc8';

type Classify = (value: number) => MapClass;

/**
 * Class of every seen cell, and the share of the WHOLE field (all cells, seen or not) in each class,
 * so acres never count cloud-covered land as seen.
 */
function classMap(
  readings: readonly Reading[],
  classify: Classify,
  fieldArea: number,
): {
  cells: Record<string, MapClass>;
  shares: Record<MapClass, number>;
} {
  const cells: Record<string, MapClass> = {};
  const area: Record<MapClass, number> = { a: 0, b: 0, c: 0 };
  for (const r of readings) {
    const cls = classify(r.value);
    cells[String(r.cell.properties.grid_id)] = cls;
    area[cls] += r.area;
  }
  const total = Math.max(fieldArea, area.a + area.b + area.c);
  const share = (v: number): number => (total === 0 ? 0 : v / total);
  return { cells, shares: { a: share(area.a), b: share(area.b), c: share(area.c) } };
}

/** "27 acres", "1 acre", "less than 1 acre"; null without a field size. */
export function acresText(share: number, fieldAcres: number | null): string | null {
  if (fieldAcres === null || !Number.isFinite(fieldAcres) || fieldAcres <= 0) return null;
  const acres = share * fieldAcres;
  if (acres <= 0) return '0 acres';
  if (acres < 1) return 'less than 1 acre';
  const shown = Math.max(1, Math.round(acres));
  return `${String(shown)} ${shown === 1 ? 'acre' : 'acres'}`;
}

function legendOf(
  words: Readonly<Record<MapClass, string>>,
  fills: Readonly<Record<MapClass, string>>,
  shares: Readonly<Record<MapClass, number>>,
  fieldAcres: number | null,
): FarmerMap['legend'] {
  return (['a', 'b', 'c'] as const).map((cls) => ({
    cls,
    word: words[cls],
    fill: fills[cls],
    share: shares[cls],
    acres: acresText(shares[cls], fieldAcres),
  }));
}

function healthMap(
  ctx: FieldContext,
  young: boolean,
  zones: readonly Zone[],
  mode: PaletteMode,
  fieldAcres: number | null,
): FarmerMap | null {
  const ndvi = ctx.readings('ndvi');
  if (coverageOf(ctx, ndvi) < NOT_AVAILABLE_BELOW_COVERAGE) return null;
  const bands = bandsOfIndex('ndvi');
  const { cells, shares } = classMap(
    ndvi,
    (v) => {
      const b = bandOf(bands, v);
      return b === 'good' ? 'a' : b === 'medium' ? 'b' : 'c';
    },
    ctx.totalArea,
  );
  const c = ratingColours(mode);
  const fills = young ? YOUNG_FILLS : { a: c.good, b: c.medium, c: c.bad };
  const words = young
    ? { a: 'Thicker crop', b: 'Some weak parts', c: 'Thinner crop' }
    : { a: 'Healthy', b: 'Watch', c: 'Weak' };
  return {
    id: 'health',
    source: 'optical',
    title: 'Crop health',
    question: 'Where is my crop strong or weak?',
    cells,
    legend: legendOf(words, fills, shares, fieldAcres),
    unseenAcres: acresText(1 - shares.a - shares.b - shares.c, fieldAcres),
    markers: zones.slice(0, 3).map((z) => ({ text: z.letter, centroid: z.centroid })),
    note: young
      ? 'Young crop: thin cover is normal now. Look at the lightest parts first.'
      : zones.length > 0
        ? 'Letters mark the parts to walk first.'
        : 'Walk the lightest parts first.',
  };
}

/**
 * Soil moisture from radar (RSM) only. Band direction verified in `report-indices.ts`:
 * RSM cuts [0.3, 0.6], higherIsBetter, labels {bad: 'Dry', medium: 'Adequate', good: 'Wet'}
 * and `bandOf` puts values above 0.6 in `good` (strictly, neutral index) - so `good`
 * is the wettest band and maps to class `a`. `summary-report/findings.ts` reads the
 * same bands as wet = `good`, dry = `bad`. RSM is relative to this field's own past
 * two years (5th-95th percentile), never an absolute water amount.
 */
function soilMap(ctx: FieldContext, fieldAcres: number | null): FarmerMap | null {
  const rsm = ctx.readings('rsm');
  const radarOk =
    ctx.input.radar?.confidence !== 'unavailable' &&
    coverageOf(ctx, rsm) >= NOT_AVAILABLE_BELOW_COVERAGE;
  if (!radarOk) return null;
  const bands = bandsOfIndex('rsm');
  const { cells, shares } = classMap(
    rsm,
    (v) => {
      const b = bandOf(bands, v);
      return b === 'good' ? 'a' : b === 'medium' ? 'b' : 'c';
    },
    ctx.totalArea,
  );
  return {
    id: 'soil',
    source: 'radar',
    title: 'Soil moisture',
    question: 'Where is the soil dry?',
    cells,
    legend: legendOf(
      { a: 'Wet soil', b: 'Medium soil', c: 'Dry soil' },
      SOIL_FILLS,
      shares,
      fieldAcres,
    ),
    unseenAcres: acresText(1 - shares.a - shares.b - shares.c, fieldAcres),
    markers: [],
    note: 'Wetness compared with this field in past years. Only a guide - check by hand.',
  };
}

/**
 * Water in the crop leaves (NDMI) only. Band direction verified in `report-indices.ts`:
 * NDMI cuts [0.2, 0.4], higherIsBetter, so `good` (>= 0.4) is the most leaf water and
 * maps to class `a`. NDMI also falls when the crop is thin/yellow or barely covering
 * bare soil (young crop), hence the caveat in the note - it is never silently replaced
 * by radar any more; radar questions belong to the soil page above.
 */
function waterMap(ctx: FieldContext, young: boolean, fieldAcres: number | null): FarmerMap | null {
  const ndmi = ctx.readings('ndmi');
  if (coverageOf(ctx, ndmi) < NOT_AVAILABLE_BELOW_COVERAGE) return null;
  const bands = bandsOfIndex('ndmi');
  const { cells, shares } = classMap(
    ndmi,
    (v) => {
      const b = bandOf(bands, v);
      return b === 'good' ? 'a' : b === 'medium' ? 'b' : 'c';
    },
    ctx.totalArea,
  );
  return {
    id: 'water',
    source: 'optical',
    title: 'Water in crop',
    question: 'Does my crop need water?',
    cells,
    legend: legendOf(
      { a: 'Leaves have water', b: 'Some parts drying', c: 'Leaves look dry' },
      WATER_FILLS,
      shares,
      fieldAcres,
    ),
    unseenAcres: acresText(1 - shares.a - shares.b - shares.c, fieldAcres),
    markers: [],
    note: young
      ? 'Water in the leaves. On a young crop this also shows bare soil.'
      : 'Water in the crop leaves. Thin or yellow crop can also look dry.',
  };
}

function changeMap(
  ctx: FieldContext,
  mode: PaletteMode,
  fieldAcres: number | null,
): FarmerMap | null {
  const z = ctx.readings('ndvi_anomaly_z');
  if (coverageOf(ctx, z) < NOT_AVAILABLE_BELOW_COVERAGE) return null;
  const { cells, shares } = classMap(
    z,
    (v) => (v >= CHANGE_Z ? 'a' : v <= -CHANGE_Z ? 'c' : 'b'),
    ctx.totalArea,
  );
  const c = ratingColours(mode);
  return {
    id: 'change',
    source: 'optical',
    title: 'Compared with past years',
    question: 'Is my crop better or worse than usual for this time?',
    cells,
    legend: legendOf(
      { a: 'Better than usual', b: 'Same as usual', c: 'Worse than usual' },
      { a: c.good, b: SAME_FILL, c: c.bad },
      shares,
      fieldAcres,
    ),
    unseenAcres: acresText(1 - shares.a - shares.b - shares.c, fieldAcres),
    markers: [],
    note: 'Compared with this same field in past years, at the same time of year.',
  };
}

export interface FieldMaps {
  readonly health: FarmerMap | null;
  /** Radar soil moisture (RSM); null when radar is unavailable or covers too little. */
  readonly soil: FarmerMap | null;
  /** Leaf water (NDMI) only; null when NDMI covers less than `NOT_AVAILABLE_BELOW_COVERAGE`. */
  readonly water: FarmerMap | null;
  /** Kept for compatibility; excluded from the farmer pages by `buildFarmerModel`. */
  readonly change: FarmerMap | null;
}

export function buildFieldMaps(
  input: ReportInput,
  young: boolean,
  zones: readonly Zone[],
  fieldHa: number | null,
): FieldMaps {
  const ctx = createFieldContext(input);
  const mode = input.paletteMode ?? 'standard';
  const fieldAcres = fieldHa === null ? null : fieldHa * 2.47;
  return {
    health: healthMap(ctx, young, zones, mode, fieldAcres),
    soil: soilMap(ctx, fieldAcres),
    water: waterMap(ctx, young, fieldAcres),
    change: changeMap(ctx, mode, fieldAcres),
  };
}
