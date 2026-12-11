/**
 * Fixtures for the to-do list, weather, bottom-line and next-check tests. Import this module only
 * from `*.test.ts` files, never from app code.
 */
import type { ForecastAdvice, ForecastResponse, SprayWindow, WeatherDay } from '@/api';
import type { CpiScores, FarmAnalysisRequest, GridAnalysisFeature } from '@/domain';
import type { ReportInput } from '../report';
import { makeCellGrid } from '../test-support';

/** Tuesday 1 December 2026, 10:30 at the farm (Asia/Kolkata). */
export const NOW = new Date('2026-12-01T05:00:00Z');

export const TODAY = '2026-12-01';

/** `YYYY-MM-DD` for TODAY plus `n` days. */
export function day(n: number): string {
  return new Date(Date.UTC(2026, 11, 1 + n)).toISOString().slice(0, 10);
}

export function makeDay(date: string, over: Partial<WeatherDay> = {}): WeatherDay {
  return {
    date,
    temp_min_c: 15,
    temp_max_c: 30,
    rain_mm: 0,
    rain_probability_max: 10,
    humidity_mean_pct: 50,
    wind_max_kmh: 8,
    wind_gust_max_kmh: 14,
    et0_mm: 3.5,
    soil_moisture_m3m3: 0.25,
    weather_code: 1,
    summary: 'Clear',
    ...over,
  };
}

export interface ForecastOptions {
  readonly days?: readonly WeatherDay[];
  readonly past?: readonly WeatherDay[];
  readonly advice?: readonly ForecastAdvice[];
  readonly sprayWindows?: readonly SprayWindow[];
  readonly timezone?: string;
}

const RULES: Readonly<Record<string, number>> = {
  hold_irrigation_rain_mm: 10,
  hold_irrigation_hours: 48,
  irrigation_window_max_rain_mm: 1,
  irrigation_window_max_days: 3,
  spray_max_wind_kmh: 15,
  spray_max_rain_probability_pct: 30,
  spray_rain_lookahead_hours: 6,
  spray_max_temp_c: 35,
  spray_start_hour: 6,
  spray_end_hour: 19,
  spray_min_window_hours: 2,
  heat_warning_tmax_c: 38,
  cold_warning_tmin_c: 4,
};

/** A seven-day forecast starting TODAY with the five days before it as `past`. */
export function makeForecast(options: ForecastOptions = {}): ForecastResponse {
  const days = options.days ?? Array.from({ length: 7 }, (_, i) => makeDay(day(i)));
  const past =
    options.past ?? Array.from({ length: 5 }, (_, i) => makeDay(day(i - 5), { rain_mm: 1 }));
  return {
    latitude: 23.6,
    longitude: 72.4,
    timezone: options.timezone ?? 'Asia/Kolkata',
    generated_at: '2026-12-01T04:30:00Z',
    forecast: [...days],
    past: [...past],
    advice: [...(options.advice ?? [])],
    spray_windows: [...(options.sprayWindows ?? [])],
    rules: { ...RULES },
  };
}

export const holdAdvice = (dates: readonly string[]): ForecastAdvice => ({
  rule: 'hold_irrigation',
  severity: 'advice',
  message: '10 mm or more of rain is expected in the next 48 hours: hold irrigation.',
  dates: [...dates],
});

export const irrigationWindowAdvice = (dates: readonly string[]): ForecastAdvice => ({
  rule: 'irrigation_window',
  severity: 'advice',
  message: 'Good days to irrigate (less than 1 mm of rain, light wind): Wed 2 Dec, Thu 3 Dec.',
  dates: [...dates],
});

export const sprayAdvice = (dates: readonly string[]): ForecastAdvice => ({
  rule: 'spray_window',
  severity: 'info',
  message:
    dates.length === 0
      ? 'No good spray hours in the next 7 days (wind 15 km/h or less, rain chance under 30 percent, temperature 35 C or lower).'
      : 'Good spray hours (wind 15 km/h or less, rain chance under 30 percent, temperature 35 C or lower): Wed 2 Dec 6:00 to 9:00.',
  dates: [...dates],
});

export const heatAdvice = (dates: readonly string[]): ForecastAdvice => ({
  rule: 'heat_warning',
  severity: 'warning',
  message:
    'Very hot weather (38 C or more) is expected on Fri 4 Dec. Irrigate in the cooler hours and watch the crop for heat stress.',
  dates: [...dates],
});

export const coldAdvice = (dates: readonly string[]): ForecastAdvice => ({
  rule: 'cold_warning',
  severity: 'warning',
  message:
    'Cold nights (4 C or lower) are expected on Sat 5 Dec. Protect young or sensitive plants.',
  dates: [...dates],
});

export const window = (date: string, start: number, end: number): SprayWindow => ({
  date,
  start_hour: start,
  end_hour: end,
});

export interface FieldOptions {
  /** Advisory texts by metric for the cell at (row, col); row 0 is the north. */
  readonly advisories?: (row: number, col: number) => Record<string, string> | undefined;
  /** Cluster scores for the cell at (row, col); the satellite areas default to a healthy 0.8. */
  readonly cpi?: (row: number, col: number) => Partial<CpiScores> | undefined;
  /** NDVI of the cell at (row, col); 0.7 (Good) when omitted. */
  readonly ndvi?: (row: number, col: number) => number | undefined;
  /** Metrics a cell has no value for (its advisory then counts as a "no data" text). */
  readonly withoutMetric?: (row: number, col: number, metric: string) => boolean;
}

/** `rows x cols` cells north-up, each with a value for every metric it carries an advisory for. */
export function fieldCells(
  rows: number,
  cols: number,
  options: FieldOptions = {},
): GridAnalysisFeature[] {
  return makeCellGrid(rows, cols, (row, col) => {
    const advisories = options.advisories?.(row, col) ?? {};
    // The three satellite areas, plus one farm-wide weather reading for each weather area.
    const metrics: Record<string, number> = {
      ndvi: options.ndvi?.(row, col) ?? 0.7,
      ndre: 0.5,
      ndmi: 0.4,
      rsm: 0.45,
      t2m: 25,
      gdd: 120,
    };
    for (const metric of Object.keys(advisories)) metrics[metric] ??= 0.5;
    for (const metric of Object.keys(metrics)) {
      if (options.withoutMetric?.(row, col, metric) === true)
        Reflect.deleteProperty(metrics, metric);
    }
    return {
      metrics,
      advisories,
      cpi: {
        Structural: 0.8,
        Chlorophyll: 0.8,
        Water_Drought: 0.8,
        Environmental: 0.8,
        Agro_Meteo: 0.8,
        ...options.cpi?.(row, col),
      },
    };
  });
}

export const REQUEST: FarmAnalysisRequest = {
  farm_geojson: { type: 'FeatureCollection', features: [] },
  start_date: '2026-10-15',
  end_date: '2026-11-30',
  crop_category: 'cereals_c3_temperate',
  grid_size: 50,
  include_crop_type: true,
};

export function inputOf(
  cells: readonly GridAnalysisFeature[],
  extra: Partial<ReportInput> = {},
): ReportInput {
  return { cells, generatedAt: NOW, request: REQUEST, ...extra };
}
