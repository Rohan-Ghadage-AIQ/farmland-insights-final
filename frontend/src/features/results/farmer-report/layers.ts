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
 * The three picture maps of the farmer report: crop health, water and "compared with past years".
 * Each cell gets one of three plain classes; the share of the field in each class is given in acres.
 */

/** z-score of NDVI against the field's own past years from which a cell reads "better" or "worse". */
const CHANGE_Z = 1;

const YOUNG_FILLS = { a: '#1b7a3a', b: '#7fbf7b', c: '#d9f0d3' } as const;
const WATER_FILLS = { a: '#2f6fa8', b: '#f2b25c', c: '#b4441b' } as const;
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

/** "27 acres", "2.5 acres", "less than 1 acre"; null without a field size. */
export function acresText(share: number, fieldAcres: number | null): string | null {
  if (fieldAcres === null || !Number.isFinite(fieldAcres) || fieldAcres <= 0) return null;
  const acres = share * fieldAcres;
  if (acres <= 0) return '0 acres';
  if (acres < 1) return 'less than 1 acre';
  const shown = acres < 5 ? Math.round(acres * 2) / 2 : Math.round(acres);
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
    ? { a: 'Thicker crop', b: 'Medium', c: 'Thinner crop' }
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

function waterMap(ctx: FieldContext, young: boolean, fieldAcres: number | null): FarmerMap | null {
  const ndmi = ctx.readings('ndmi');
  const rsm = ctx.readings('rsm');
  const radarOk =
    ctx.input.radar?.confidence !== 'unavailable' &&
    coverageOf(ctx, rsm) >= NOT_AVAILABLE_BELOW_COVERAGE;
  const ndmiOk = coverageOf(ctx, ndmi) >= NOT_AVAILABLE_BELOW_COVERAGE;
  // A young crop does not cover the soil: leaf water (NDMI) then reads "dry" everywhere. Radar sees the soil.
  const useRadar = radarOk && (young || !ndmiOk);
  if (!useRadar && !ndmiOk) return null;
  const key = useRadar ? 'rsm' : 'ndmi';
  const bands = bandsOfIndex(key);
  const { cells, shares } = classMap(
    useRadar ? rsm : ndmi,
    (v) => {
      const b = bandOf(bands, v);
      return b === 'good' ? 'a' : b === 'medium' ? 'b' : 'c';
    },
    ctx.totalArea,
  );
  return {
    id: 'water',
    source: useRadar ? 'radar' : 'optical',
    title: 'Water',
    question: 'Where does my field need water?',
    cells,
    legend: legendOf(
      { a: 'Good moisture', b: 'Medium', c: 'Looks dry: check soil' },
      WATER_FILLS,
      shares,
      fieldAcres,
    ),
    unseenAcres: acresText(1 - shares.a - shares.b - shares.c, fieldAcres),
    markers: [],
    note: useRadar
      ? 'Soil surface wetness from radar: a rough guide. Confirm by hand.'
      : young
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
  readonly water: FarmerMap | null;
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
    water: waterMap(ctx, young, fieldAcres),
    change: changeMap(ctx, mode, fieldAcres),
  };
}
