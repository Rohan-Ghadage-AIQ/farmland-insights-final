import type { SatellitePass } from '@/api';

/** An optical pass with more of the farm under cloud than this is flagged (backend uses the same). */
export const CLEAR_SKY_MAX_CLOUD = 30;

export type SkyCondition = 'clear' | 'cloudy' | 'unknown' | 'radar-only';

export function skyCondition(pass: SatellitePass): SkyCondition {
  if (!pass.optical) return 'radar-only';
  if (pass.cloud_cover === null) return 'unknown';
  return pass.cloud_cover <= CLEAR_SKY_MAX_CLOUD ? 'clear' : 'cloudy';
}

/**
 * The pass to preselect: the newest clear optical one (it gives every index), else the newest
 * optical one whose cloud is unknown, else the newest radar pass, else the newest of any.
 * `passes` is newest first, as the API sends it.
 */
export function defaultPass(passes: readonly SatellitePass[]): SatellitePass | null {
  const order: readonly SkyCondition[] = ['clear', 'unknown', 'radar-only', 'cloudy'];
  for (const condition of order) {
    const match = passes.find((pass) => skyCondition(pass) === condition);
    if (match) return match;
  }
  return null;
}

const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "Sat, 14 Nov 2026" for `2026-11-14` (read as a calendar day, not shifted by the time zone). */
export function formatPassDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return isoDate;
  const when = new Date(Date.UTC(year, month - 1, day));
  return Number.isNaN(when.getTime()) ? isoDate : DAY_FORMAT.format(when);
}

/** One line for screen readers and the step summary: what each sensor saw on the day. */
export function describePass(pass: SatellitePass): string {
  const parts: string[] = [];
  if (pass.optical) {
    parts.push(
      pass.cloud_cover === null
        ? 'optical, cloud unknown'
        : `optical, ${String(Math.round(pass.cloud_cover))}% cloud`,
    );
  }
  if (pass.radar) parts.push('radar');
  return parts.join(' + ');
}

/** Whether the server says this day has an image usable over the field (clear optical or radar). */
export function isUsableImage(pass: SatellitePass): boolean {
  return pass.usable;
}

/** At least this share in clear view reads as plainly "clear" rather than "mostly clear". */
const FULLY_CLEAR_FRACTION = 0.9;

/**
 * A word for a usable day. Never claims more than was measured: radar days say so, and a cloud
 * figure taken over the whole scene says nothing about the field itself.
 */
export function usabilityWord(pass: SatellitePass): string {
  if (!pass.optical) return 'radar image';
  if (pass.cloud_basis === 'scene') return 'cloud checked for the whole scene';
  if (typeof pass.clear_fraction === 'number') {
    return pass.clear_fraction >= FULLY_CLEAR_FRACTION ? 'clear' : 'mostly clear';
  }
  if (pass.cloud_cover !== null && pass.cloud_cover > 10) return 'mostly clear';
  return 'clear';
}

const SHORT_DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const SHORT_DAY_YEAR = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "12 Jan" (or "12 Jan 2026") for `2026-01-12`, read as a calendar day. */
export function formatShortDay(isoDate: string, withYear = false): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return isoDate;
  const when = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(when.getTime())) return isoDate;
  return (withYear ? SHORT_DAY_YEAR : SHORT_DAY).format(when);
}

export interface ImageDateItem {
  readonly date: string;
  readonly kind: 'image' | 'sowing';
  /** "clear" or "mostly clear"; null for the sowing marker. */
  readonly quality: string | null;
  readonly beforeSowing: boolean;
  /** True on the sowing day itself (whether or not an image was taken that day). */
  readonly alsoSowing: boolean;
}

/**
 * The dates to show, oldest first: every usable image, plus the sowing day when it falls inside
 * the period. Images before the sowing date are flagged so the screen can mute them.
 */
export function imageDateItems(
  passes: readonly SatellitePass[],
  period: { readonly start: string; readonly end: string },
  sowingDate: string,
): ImageDateItem[] {
  const sowing = sowingDate !== '' ? sowingDate : null;
  const items: ImageDateItem[] = passes
    .filter((pass) => isUsableImage(pass))
    .map((pass) => ({
      date: pass.date,
      kind: 'image' as const,
      quality: usabilityWord(pass),
      beforeSowing: sowing !== null && pass.date < sowing,
      alsoSowing: sowing !== null && pass.date === sowing,
    }));
  if (
    sowing !== null &&
    sowing >= period.start &&
    sowing <= period.end &&
    !items.some((item) => item.date === sowing)
  ) {
    items.push({
      date: sowing,
      kind: 'sowing',
      quality: null,
      beforeSowing: false,
      alsoSowing: true,
    });
  }
  return items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** "12 Jan, 17 Jan and 27 Jan"; the year is added only when the dates span more than one. */
export function joinDates(dates: readonly string[]): string {
  const withYear = new Set(dates.map((date) => date.slice(0, 4))).size > 1;
  const words = dates.map((date) => formatShortDay(date, withYear));
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1] ?? ''}`;
}
