/** Small formatters shared by the forecast table, advice and charts. */

/** `Mon 24 Nov`, always read in UTC so the calendar day never shifts with the viewer's time zone. */
export function formatDay(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** `Mon`, in UTC like `formatDay`. */
export function formatWeekday(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short',
    timeZone: 'UTC',
  });
}

/** `24 Nov`, in UTC like `formatDay`. */
export function formatDayMonth(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** A whole-degree temperature such as `31°`, or an en dash when the service had no value. */
export function formatTemp(value: number | null): string {
  return value === null ? '–' : `${String(Math.round(value))}°`;
}

/** One decimal place, or an en dash when the service had no value. */
export function formatOptional(value: number | null, decimals = 1): string {
  return value === null ? '–' : value.toFixed(decimals);
}

export function formatPercent(value: number | null): string {
  return value === null ? '–' : `${String(Math.round(value))}%`;
}

/** `6` becomes `06:00`; 24 stays `24:00` for a window that runs to midnight. */
export function formatHour(hour: number): string {
  return `${String(Math.trunc(hour)).padStart(2, '0')}:00`;
}
