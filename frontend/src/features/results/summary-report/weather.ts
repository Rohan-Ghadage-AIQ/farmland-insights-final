import type { ForecastResponse, WeatherDay } from '@/api';
import type { ReportInput } from '../report';
import { dateLabel, hourLabel } from './forecast-facts';
import type { DayCell, WeatherSummary } from './model';

/** Cards shown: one per forecast day, at most a week. */
const MAX_DAYS = 7;
/** PROPOSAL: a day with at least this wind (km/h) is called windy. The app has no wind cut-off for this. */
const WINDY_KMH = 25;

const WARM_SEASON: ReadonlySet<string> = new Set([
  'cereals_c4_tropical',
  'cereals_paddy_rice',
  'fruits_tropical',
  'legumes_warm_season',
  'oilseeds_warm',
  'tubers_tropical',
  'vegetables_warm',
]);

export const FORECAST_UNAVAILABLE_TEXT =
  'Forecast not available, check a local forecast before irrigating or spraying.';

function total(days: readonly WeatherDay[]): number | null {
  const values = days.flatMap((d) => (d.rain_mm === null ? [] : [d.rain_mm]));
  return values.length === 0 ? null : values.reduce((sum, mm) => sum + mm, 0);
}

/** One short word for the day, the first that fits: Hot, Cold nights, Rain, Windy, Dry. */
function flagOf(day: WeatherDay, rules: Readonly<Record<string, number>>): string {
  const heat = rules.heat_warning_tmax_c ?? 38;
  const cold = rules.cold_warning_tmin_c ?? 4;
  const dryBelow = rules.irrigation_window_max_rain_mm ?? 1;
  if (day.temp_max_c !== null && day.temp_max_c >= heat) return 'Hot';
  if (day.temp_min_c !== null && day.temp_min_c <= cold) return 'Cold nights';
  if (day.rain_mm !== null && day.rain_mm >= dryBelow) return 'Rain';
  if (day.wind_max_kmh !== null && day.wind_max_kmh >= WINDY_KMH) return 'Windy';
  if (day.rain_mm !== null) return 'Dry';
  return '';
}

function dayCell(day: WeatherDay, rules: Readonly<Record<string, number>>): DayCell {
  return {
    label: dateLabel(day.date),
    tmaxC: day.temp_max_c,
    tminC: day.temp_min_c,
    rainMm: day.rain_mm,
    windKmh: day.wind_max_kmh,
    flag: flagOf(day, rules),
  };
}

/**
 * The page prints its own label ("Good days to irrigate", "Good spray hours") before these lines, so
 * the forecast's message is given without that label: the days or hours first, the conditions after.
 * A message in any other shape is returned as it is.
 */
export function withoutLabel(message: string, label: RegExp): string {
  const found = label.exec(message.trim());
  if (found === null) return message;
  const conditions = found[1] ?? '';
  const rest = (found[2] ?? '').replace(/[.]$/, '');
  return conditions === '' ? rest : `${rest} (${conditions})`;
}

const IRRIGATION_LABEL = /^Good days to irrigate (?:[(]([^)]*)[)])?:?\s*(.*)$/;
const SPRAY_LABEL = /^Good spray hours (?:[(]([^)]*)[)])?:?\s*(.*)$/;
const NO_SPRAY_LABEL = /^No good spray hours in the next (\d+) days (?:[(]([^)]*)[)])?[.]?$/;

function sprayLineOf(message: string): string {
  const none = NO_SPRAY_LABEL.exec(message.trim());
  if (none !== null) {
    const conditions = none[2] === undefined || none[2] === '' ? '' : ` (${none[2]})`;
    return `None in the next ${none[1] ?? ''} days${conditions}.`;
  }
  return withoutLabel(message, SPRAY_LABEL);
}

/** The spray line when the forecast gave none, without the page's label. */
function sprayFallback(forecast: ForecastResponse): string {
  if (forecast.spray_windows.length === 0) {
    return `None in the next ${String(forecast.forecast.length)} days.`;
  }
  const shown = forecast.spray_windows
    .slice(0, 3)
    .map((w) => `${dateLabel(w.date)} ${hourLabel(w.start_hour)} to ${hourLabel(w.end_hour)}`)
    .join('; ');
  return `${shown}.`;
}

/** Cold-night advice keeps "Protect ..." only for warm-season crops (spec section 4). */
function cropAware(message: string, rule: string, warmSeason: boolean): string {
  if (rule !== 'cold_warning' || warmSeason) return message;
  return message.replace(/\s*Protect [^.]*\.?/i, '').trim();
}

/** The compact 7-day weather strip and the past/next rain totals. */
export function buildWeather(input: ReportInput): WeatherSummary {
  const forecast = input.forecast;
  const days = forecast?.forecast ?? [];
  if (forecast == null || days.length === 0) {
    return {
      available: false,
      days: [],
      pastRainMm: forecast == null ? null : total(forecast.past),
      nextRainMm: null,
      irrigationLine: null,
      sprayLine: null,
      adviceLines: [],
      unavailableText: FORECAST_UNAVAILABLE_TEXT,
    };
  }

  const shown = days.slice(0, MAX_DAYS);
  const category = input.request?.crop_category;
  const warmSeason = category !== undefined && WARM_SEASON.has(category);
  const irrigation = forecast.advice.find((a) => a.rule === 'irrigation_window');
  const spray = forecast.advice.find((a) => a.rule === 'spray_window');
  // The two lines have their own place on the page, so they are not repeated in the list.
  const adviceLines = forecast.advice
    .filter((a) => a.rule !== 'irrigation_window' && a.rule !== 'spray_window')
    .map((a) => cropAware(a.message, a.rule, warmSeason))
    .filter((message) => message !== '');

  return {
    available: true,
    days: shown.map((day) => dayCell(day, forecast.rules)),
    pastRainMm: total(forecast.past),
    nextRainMm: total(shown),
    irrigationLine:
      irrigation === undefined ? null : withoutLabel(irrigation.message, IRRIGATION_LABEL),
    sprayLine: spray === undefined ? sprayFallback(forecast) : sprayLineOf(spray.message),
    adviceLines,
    unavailableText: null,
  };
}
