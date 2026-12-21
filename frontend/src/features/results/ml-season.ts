/**
 * The Rabi season the ML delineation/identification runs over, derived from the analysis period.
 *
 * A Rabi season runs 1 September to 30 April. The season is anchored on the END date of the
 * analysis period:
 *  - an end date in September..December belongs to the season that starts that September
 *    (Sep of the end year .. Apr of the next year);
 *  - any other end date (January..August) belongs to the season that started the previous
 *    September. January..April ends fall inside that season; May..August ends fall after it,
 *    so they get the most recently completed season (Sep of the previous year .. Apr of the
 *    end year) rather than a growing season that has not started yet.
 *
 * Latest completed imagery only: the crop model needs signatures for the FULL 24-period
 * season, so a candidate season whose 30 April has not arrived yet (e.g. an analysis ending
 * in December 2026 maps to Sep 2026..Apr 2027, most of which is still in the future) is
 * stepped back year by year until its end is not after today. The ML therefore always runs
 * over the latest COMPLETED Rabi imagery available — never partial or future imagery.
 *
 * The start date is only a fallback anchor: when the end date is not a plain `YYYY-MM-DD`
 * date the season is derived from the start date instead, and when neither parses the
 * 2025-09-01..2026-04-30 season the ML endpoints default to is returned (also capped).
 */

export interface RabiSeason {
  readonly seasonStart: string;
  readonly seasonEnd: string;
}

/** The season the ML endpoints fall back to when no window is sent (see `endpoints.ts`). */
export const DEFAULT_RABI_SEASON: RabiSeason = {
  seasonStart: '2025-09-01',
  seasonEnd: '2026-04-30',
};

const ISO_YEAR_MONTH = /^(\d{4})-(\d{2})-(\d{2})$/;

function padYear(year: number): string {
  return String(year).padStart(4, '0');
}

function seasonFromStartYear(startYear: number): RabiSeason {
  return {
    seasonStart: `${padYear(startYear)}-09-01`,
    seasonEnd: `${padYear(startYear + 1)}-04-30`,
  };
}

/** Local today as `YYYY-MM-DD` (not UTC-shifted like `toISOString()`). */
function localTodayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${padYear(now.getFullYear())}-${month}-${day}`;
}

/**
 * Step a season back until it has finished by `todayIso` (ISO strings compare
 * lexicographically). Guards against an absurd parsed year looping forever.
 */
function capAtCompletedSeason(season: RabiSeason, todayIso: string): RabiSeason {
  let startYear = Number(season.seasonStart.slice(0, 4));
  let capped = season;
  for (let guard = 0; guard < 10 && capped.seasonEnd > todayIso; guard += 1) {
    startYear -= 1;
    capped = seasonFromStartYear(startYear);
  }
  return capped;
}

/** Parse an anchor date's year/month, or null when it is not a usable `YYYY-MM-DD`. */
function anchorYearMonth(anchor: string): { year: number; month: number } | null {
  const match = ISO_YEAR_MONTH.exec(anchor);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || month < 1 || month > 12) return null;
  return { year, month };
}

/** The Sep..Apr season for a `YYYY-MM-DD` anchor date, or null when the date does not parse. */
function seasonForAnchor(anchor: string): RabiSeason | null {
  const parsed = anchorYearMonth(anchor);
  if (parsed === null) return null;
  // Sep..Dec starts a season this year; Jan..Aug belongs to the season started last September.
  const startYear = parsed.month >= 9 ? parsed.year : parsed.year - 1;
  return seasonFromStartYear(startYear);
}

/**
 * The Rabi season for an analysis period. `endDate` decides the season (see the module note);
 * `startDate` is only consulted when `endDate` does not parse, and the default 2025-26 season
 * is returned when neither does. The result is always capped at the latest season completed
 * by `todayIso` (defaults to the local today) — latest completed Rabi imagery only.
 */
export function rabiSeasonForPeriod(
  startDate: string,
  endDate: string,
  todayIso: string = localTodayIso(),
): RabiSeason {
  const today = anchorYearMonth(todayIso) === null ? localTodayIso() : todayIso;
  const candidate = seasonForAnchor(endDate) ??
    seasonForAnchor(startDate) ?? { ...DEFAULT_RABI_SEASON };
  return capAtCompletedSeason(candidate, today);
}
