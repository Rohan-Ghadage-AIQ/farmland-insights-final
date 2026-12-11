/**
 * Builds realistic analysis inputs for the satellite-facts tests (findings, zones, map, confidence).
 * Import only from `*.test.ts` files, never from app code.
 */
import type { ForecastResponse } from '@/api';
import type {
  CpiScores,
  FarmAnalysisRequest,
  FarmFeatureCollection,
  GridAnalysisFeature,
} from '@/domain';
import type { ReportInput } from '../report';
import { makeCell } from '../test-support';

export const GENERATED = new Date('2024-02-16T09:30:00Z');

export const REQUEST: FarmAnalysisRequest = {
  farm_geojson: { type: 'FeatureCollection', features: [] },
  start_date: '2024-01-01',
  end_date: '2024-02-15',
  crop_category: 'cereals_c3_temperate',
  grid_size: 100,
  include_crop_type: true,
};

/** One cell's metrics; a key set to `undefined` is left out (that cell has no value for it). */
export type CellMetrics = Readonly<Record<string, number | undefined>>;

/** What a healthy cell reads: good vigour, good chlorophyll, adequate water, near usual. */
export const HEALTHY: CellMetrics = {
  ndvi: 0.72,
  ndre: 0.45,
  ndmi: 0.45,
  rsm: 0.5,
  ndvi_anomaly_z: 0.1,
  ndvi_anomaly: 0.01,
  t2m: 24,
  rh: 60,
  precip: 3,
};

export interface FieldOptions {
  readonly rows?: number;
  readonly cols?: number;
  /** Side of a cell in degrees. 0.001 is about 1.1 ha at 28 degrees north. */
  readonly cellSize?: number;
  /** Metrics of the cell at (row, col); row 0 is the northmost band. Merged over `HEALTHY`. */
  readonly metrics?: (row: number, col: number) => CellMetrics | undefined;
  readonly base?: CellMetrics;
  /** Area scores of the cell at (row, col); the rest read 0.5. */
  readonly cpi?: (row: number, col: number) => Partial<CpiScores> | undefined;
  readonly input?: Partial<ReportInput>;
}

function clean(metrics: CellMetrics): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(metrics)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** An outline around all cells. */
export function outlineOf(cells: readonly GridAnalysisFeature[]): FarmFeatureCollection {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const cell of cells) {
    if (cell.geometry.type !== 'Polygon') continue;
    for (const [x = 0, y = 0] of cell.geometry.coordinates.flat()) {
      west = Math.min(west, x);
      east = Math.max(east, x);
      south = Math.min(south, y);
      north = Math.max(north, y);
    }
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [west, south],
              [east, south],
              [east, north],
              [west, north],
              [west, south],
            ],
          ],
        },
        properties: {},
      },
    ],
  };
}

export function makeCells(options: FieldOptions = {}): GridAnalysisFeature[] {
  const { rows = 10, cols = 10, cellSize = 0.001, base = HEALTHY } = options;
  const cells: GridAnalysisFeature[] = [];
  let id = 1;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const metrics = clean({ ...base, ...options.metrics?.(row, col) });
      cells.push(
        makeCell(id, {
          metrics,
          ...(options.cpi === undefined ? {} : { cpi: options.cpi(row, col) ?? {} }),
          cellSize,
          origin: [77 + col * cellSize, 28 - row * cellSize],
        }),
      );
      id += 1;
    }
  }
  return cells;
}

/** A full, healthy input: one clear picture, radar, history; no forecast, no terrain. */
export function makeInput(options: FieldOptions = {}): ReportInput {
  const cells = makeCells(options);
  return {
    cells,
    request: REQUEST,
    farm: outlineOf(cells),
    imagery: { image_date: '2024-02-10', optical_date: '2024-02-10', radar_date: '2024-02-09' },
    radar: {
      date: '2024-02-09',
      reference_passes: 24,
      reference_months: 24,
      confidence: 'normal',
      reasons: [],
    },
    history: {
      status: 'ready',
      years_used: 3,
      observations: 9,
      window_days: 15,
      baseline_ndvi: 0.7,
      baseline_sd: 0.05,
      reasons: [],
    },
    generatedAt: GENERATED,
    ...options.input,
  };
}

/** A forecast with the given days; enough for the parts that only check it is there. */
export function makeForecast(days = 7): ForecastResponse {
  return {
    latitude: 28,
    longitude: 77,
    timezone: 'Asia/Kolkata',
    generated_at: '2024-02-16T06:00:00Z',
    forecast: Array.from({ length: days }, (_, i) => ({
      date: `2024-02-${String(16 + i)}`,
      temp_min_c: 10,
      temp_max_c: 25,
      rain_mm: 0,
      rain_probability_max: 10,
      humidity_mean_pct: 50,
      wind_max_kmh: 8,
      wind_gust_max_kmh: 15,
      et0_mm: 3,
      soil_moisture_m3m3: 0.3,
      weather_code: 1,
      summary: 'Mainly clear',
    })),
    past: [],
    advice: [],
    spray_windows: [],
    rules: {},
  };
}

/** Sets the cells of a row/column box (inclusive) to `metrics`, else healthy. */
export function box(
  rowFrom: number,
  rowTo: number,
  colFrom: number,
  colTo: number,
  metrics: CellMetrics,
): (row: number, col: number) => CellMetrics | undefined {
  return (row, col) =>
    row >= rowFrom && row <= rowTo && col >= colFrom && col <= colTo ? metrics : undefined;
}

/** Combines several box functions; later ones win. */
export function layers(
  ...parts: readonly ((row: number, col: number) => CellMetrics | undefined)[]
): (row: number, col: number) => CellMetrics | undefined {
  return (row, col) => {
    let merged: CellMetrics | undefined;
    for (const part of parts) {
      const found = part(row, col);
      if (found !== undefined) merged = { ...merged, ...found };
    }
    return merged;
  };
}
