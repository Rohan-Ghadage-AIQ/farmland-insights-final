import type { ReportInput } from '../report';
import { CLOUD_LOWERS_CONFIDENCE } from './config';
import { addDays, dateLabel, daysBetween, forecastFacts } from './forecast-facts';
import type { Confidence, NextCheck, TodoCategory, When } from './model';
import { buildTodoPlan } from './todo';
import { vigourFacts } from './vigour';

/** Spec section 5: about two Sentinel-2 passes at a five-day revisit. */
export const RECHECK_MIN_DAYS = 7;
export const RECHECK_MAX_DAYS = 10;
/** After a job (water, spray, feed, drainage, rain) the response shows in 3 to 5 days. */
export const RESPONSE_MIN_DAYS = 3;
export const RESPONSE_MAX_DAYS = 5;
/** A picture older than this is "old": the next check waits for a fresh clear pass. */
export const OLD_PICTURE_DAYS = 10;
/** Days between two passes of the same satellite over the same field. */
export const REVISIT_DAYS = 5;

const JOB_CATEGORIES: ReadonlySet<TodoCategory> = new Set([
  'irrigate',
  'spray',
  'nutrient',
  'drain',
]);
/** Days from today to the job, by when it is due. Low items are not counted: they may not happen. */
const JOB_DELAY: Readonly<Record<When, number | null>> = {
  today: 0,
  within_3_days: 3,
  this_week: 5,
  next_2_weeks: null,
};

const ISO = /^\d{4}-\d{2}-\d{2}/;

function pictureDate(input: ReportInput): string | null {
  const imagery = input.imagery;
  for (const value of [imagery?.optical_date, imagery?.image_date]) {
    if (typeof value === 'string' && ISO.test(value)) return value.slice(0, 10);
  }
  return null;
}

/** The first pass of a five-day revisit on or after `target`, counted from the last picture. */
function nextPass(last: string | null, target: string): string {
  const gap = last === null ? null : daysBetween(last, target);
  if (last === null || gap === null) return target;
  const passes = Math.max(0, Math.ceil(gap / REVISIT_DAYS));
  return addDays(last, passes * REVISIT_DAYS);
}

/**
 * "Next check: on or after <date>" and why: 7 to 10 days; 3 to 5 days after irrigation, rain,
 * spraying or feeding; after the next clear pass when the picture is cloudy, old, or the
 * confidence is Low. `now` is the only clock.
 */
export function buildNextCheck(input: ReportInput, confidence: Confidence, now: Date): NextCheck {
  const facts = forecastFacts(input.forecast, now);
  const today = facts.today;
  const plan = buildTodoPlan(input, now);

  // Jobs the report asks for (not "hold" or "check by hand", which change nothing in the field yet).
  const delays = [...plan.doFirst, ...plan.thisWeek].flatMap((item) => {
    const delay = JOB_DELAY[item.when];
    const isJob =
      JOB_CATEGORIES.has(item.category) &&
      !/^(Hold irrigation|Check soil moisture|No safe spray hours)/i.test(item.action);
    return isJob && delay !== null ? [delay] : [];
  });
  const rainDay = facts.hold ? (facts.holdUntil ?? today) : null;
  const jobDay = [
    ...delays.map((delay) => addDays(today, delay)),
    ...(rainDay === null ? [] : [rainDay]),
  ]
    .sort()
    .at(-1);

  // The Findings' own reading of the field: how much of it a clear optical picture covered.
  const vigour = vigourFacts(input);
  const noPicture = vigour.unavailable;
  const picture = pictureDate(input);
  const age = picture === null ? null : daysBetween(picture, today);
  const cloudy = !noPicture && 1 - vigour.coverage > CLOUD_LOWERS_CONFIDENCE;
  const old = !noPicture && age !== null && age > OLD_PICTURE_DAYS;
  const lowConfidence = confidence.level === 'Low';
  const earliest = addDays(today, 1);
  const lastDay = addDays(today, RECHECK_MAX_DAYS);

  let date: string;
  const reasons: string[] = [];
  if (noPicture || cloudy || old || lowConfidence) {
    const floor = jobDay === undefined ? earliest : addDays(jobDay, RESPONSE_MIN_DAYS);
    date = nextPass(picture, floor > earliest ? floor : earliest);
    if (noPicture) {
      reasons.push(
        'There is no usable satellite picture, so run this report again after the next clear satellite pass.',
      );
    } else if (cloudy) {
      reasons.push(
        'Much of the field was hidden by cloud, so run this report again after the next clear satellite pass.',
      );
    } else if (old) {
      reasons.push(
        `The last picture is ${String(age)} days old, so run this report again after the next clear satellite pass.`,
      );
    } else {
      reasons.push(
        'Confidence is low, so run this report again after the next clear satellite pass.',
      );
    }
  } else if (jobDay !== undefined) {
    const target = addDays(jobDay, 4);
    const floor = addDays(today, RESPONSE_MIN_DAYS);
    date = target < floor ? floor : target > lastDay ? lastDay : target;
  } else {
    date = addDays(today, RECHECK_MIN_DAYS);
    reasons.push(
      `Run this report again in ${String(RECHECK_MIN_DAYS)} to ${String(RECHECK_MAX_DAYS)} days, about two satellite passes.`,
    );
  }

  if (jobDay !== undefined) {
    reasons.push(
      rainDay !== null && delays.length === 0
        ? `Run it again ${String(RESPONSE_MIN_DAYS)} to ${String(RESPONSE_MAX_DAYS)} days after the rain, to see the response.`
        : `Run it again ${String(RESPONSE_MIN_DAYS)} to ${String(RESPONSE_MAX_DAYS)} days after the irrigation, spraying or feeding, to see the response.`,
    );
  }

  return { date, text: [`Next check: on or after ${dateLabel(date)}.`, ...reasons].join(' ') };
}
