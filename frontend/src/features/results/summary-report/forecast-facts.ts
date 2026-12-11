import type { ForecastResponse, WeatherDay } from '@/api';

/**
 * What the to-do list, the weather strip and the next-check date need from the forecast, worked out
 * once and with an explicit clock (`now`). Dates are the farm's own calendar dates (`YYYY-MM-DD`).
 */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const DAY_MS = 86_400_000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcTime(iso: string): number | null {
  const match = ISO.exec(iso);
  if (match === null) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(time) ? time : null;
}

/** "Wed 2 Dec" for a calendar date; the text itself when it is not one. */
export function dateLabel(iso: string): string {
  const time = utcTime(iso);
  if (time === null) return iso;
  const date = new Date(time);
  const weekday = WEEKDAYS[date.getUTCDay()] ?? '';
  const month = MONTHS[date.getUTCMonth()] ?? '';
  return `${weekday} ${String(date.getUTCDate())} ${month}`;
}

/** The calendar date `days` after (or before, when negative) `iso`; `iso` itself when it is not a date. */
export function addDays(iso: string, days: number): string {
  const time = utcTime(iso);
  if (time === null) return iso;
  return new Date(time + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from one calendar date to another (`to` minus `from`), or null. */
export function daysBetween(from: string, to: string): number | null {
  const a = utcTime(from);
  const b = utcTime(to);
  return a === null || b === null ? null : Math.round((b - a) / DAY_MS);
}

/** The date and hour (0 to 23) at the farm at the moment `now`; UTC when the time zone is unknown. */
export function localClock(
  now: Date,
  timeZone: string | null | undefined,
): { date: string; hour: number } {
  if (timeZone !== null && timeZone !== undefined && timeZone !== '') {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(now);
      const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
      const date = `${get('year')}-${get('month')}-${get('day')}`;
      const hour = Number(get('hour'));
      if (ISO.test(date) && Number.isFinite(hour)) return { date, hour: hour % 24 };
    } catch {
      // An unknown time zone name: fall through to UTC.
    }
  }
  return { date: now.toISOString().slice(0, 10), hour: now.getUTCHours() };
}

/** `06:00` style hour, as the detailed report prints it. */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

export interface SpraySlot {
  readonly date: string;
  readonly startHour: number;
  readonly endHour: number;
  /** The forecast window began earlier today; this one starts at the next full hour. */
  readonly fromNow: boolean;
}

export interface ForecastFacts {
  /** True when there is at least one forecast day from today on. */
  readonly available: boolean;
  /** True when a forecast came but every day of it is already in the past. */
  readonly stale: boolean;
  readonly today: string;
  /** Hour of the day at the farm (0 to 23). */
  readonly hour: number;
  /** Forecast days from today on. */
  readonly days: readonly WeatherDay[];
  /** The forecast says to hold irrigation (heavy rain soon). */
  readonly hold: boolean;
  /** Last rainy day of the hold advice, or null when it names none. */
  readonly holdUntil: string | null;
  /** The forecast's good irrigation days from today on, oldest first. */
  readonly irrigationDates: readonly string[];
  /** Spray windows still ahead of `now`, oldest first. */
  readonly sprayWindows: readonly SpraySlot[];
  readonly heatDates: readonly string[];
  readonly coldDates: readonly string[];
  /** Rain over the forecast days from today on, mm; null when no day gives rain. */
  readonly nextRainMm: number | null;
}

const EMPTY: Omit<ForecastFacts, 'today' | 'hour'> = {
  available: false,
  stale: false,
  days: [],
  hold: false,
  holdUntil: null,
  irrigationDates: [],
  sprayWindows: [],
  heatDates: [],
  coldDates: [],
  nextRainMm: null,
};

const sorted = (dates: readonly string[]): string[] => [...new Set(dates)].sort();

/** Reads the forecast against the clock. Without a forecast everything is empty and `available` is false. */
export function forecastFacts(
  forecast: ForecastResponse | null | undefined,
  now: Date,
): ForecastFacts {
  const clock = localClock(now, forecast?.timezone);
  const base = { ...EMPTY, today: clock.date, hour: clock.hour };
  if (forecast == null || forecast.forecast.length === 0) return base;

  const days = forecast.forecast.filter((d) => d.date >= clock.date);
  if (days.length === 0) return { ...base, stale: true };

  const ahead = (dates: readonly string[]): string[] =>
    sorted(dates.filter((d) => d >= clock.date));
  const adviceFor = (rule: string): { dates: readonly string[] }[] =>
    forecast.advice.filter((a) => a.rule === rule);

  // Heavy rain: the advice names the rainy days; a stale one (all in the past) no longer holds.
  const holdAdvice = adviceFor('hold_irrigation');
  const holdDates = holdAdvice.flatMap((a) => a.dates);
  const hold = holdAdvice.length > 0 && (holdDates.length === 0 || ahead(holdDates).length > 0);
  const holdUntil = hold ? (ahead(holdDates).at(-1) ?? null) : null;

  const minHours = forecast.rules.spray_min_window_hours ?? 2;
  const sprayWindows: SpraySlot[] = [];
  for (const w of forecast.spray_windows) {
    if (w.date < clock.date) continue;
    // Today the window counts from the current hour on (the backend's own windows do the same).
    const start = w.date === clock.date ? Math.max(w.start_hour, clock.hour) : w.start_hour;
    if (w.end_hour - start < minHours) continue;
    sprayWindows.push({
      date: w.date,
      startHour: start,
      endHour: w.end_hour,
      fromNow: start > w.start_hour,
    });
  }
  sprayWindows.sort((a, b) => a.date.localeCompare(b.date) || a.startHour - b.startHour);

  const rain = days.flatMap((d) => (d.rain_mm === null ? [] : [d.rain_mm]));
  return {
    ...base,
    available: true,
    days,
    hold,
    holdUntil,
    irrigationDates: ahead(adviceFor('irrigation_window').flatMap((a) => a.dates)),
    sprayWindows,
    heatDates: ahead(adviceFor('heat_warning').flatMap((a) => a.dates)),
    coldDates: ahead(adviceFor('cold_warning').flatMap((a) => a.dates)),
    nextRainMm: rain.length === 0 ? null : rain.reduce((sum, mm) => sum + mm, 0),
  };
}
