import { dayCount, findCrop, parseIsoDate, type IsoDate } from '@/domain';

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

/** "27 Oct" (or "27 Oct 2025" with the year) for `2026-10-27`, read as a calendar day. */
function shortDate(iso: IsoDate, withYear: boolean): string {
  const [year, month, day] = iso.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return iso;
  const when = new Date(Date.UTC(year, month - 1, day));
  return (withYear ? SHORT_DAY_YEAR : SHORT_DAY).format(when);
}

/** "Tomato (Tamatar)": the one-line value for the collapsed Crop step. `undefined` if none. */
export function cropSummary(crop: string): string | undefined {
  const found = findCrop(crop);
  if (found === null) return undefined;
  return found.desi.toLowerCase() === found.english.toLowerCase()
    ? found.english
    : `${found.english} (${found.desi})`;
}

/**
 * "27 Oct to 27 Nov · 31 days · image 14 Nov". The year is added only when the period is not
 * entirely within the current year, so the usual case stays short.
 */
export function periodSummary(
  values: { startDate: string; endDate: string; imageDate: string },
  today: IsoDate,
): string | undefined {
  const start = parseIsoDate(values.startDate);
  const end = parseIsoDate(values.endDate);
  if (start === null || end === null || start > end) return undefined;
  const thisYear = today.slice(0, 4);
  const withYear = start.slice(0, 4) !== thisYear || end.slice(0, 4) !== thisYear;
  const days = dayCount(start, end);
  const parts = [
    `${shortDate(start, withYear)} to ${shortDate(end, withYear)}`,
    `${String(days)} ${days === 1 ? 'day' : 'days'}`,
  ];
  const image = parseIsoDate(values.imageDate);
  if (image !== null) parts.push(`image ${shortDate(image, withYear)}`);
  return parts.join(' · ');
}

/** "50 m, about 435 cells"; just "50 m" while there is no field to count cells in. */
export function gridSummary(gridSize: number | null, cellCount: number): string | undefined {
  if (gridSize === null) return undefined;
  if (cellCount <= 0) return `${String(gridSize)} m`;
  return `${String(gridSize)} m, about ${cellCount.toLocaleString()} ${cellCount === 1 ? 'cell' : 'cells'}`;
}
