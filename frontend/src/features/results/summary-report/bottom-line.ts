import { ATTENTION_THRESHOLD, clusterScore, type ClusterKey } from '@/domain';
import type { ReportInput } from '../report';
import { summarizeFarm, type FarmStatus } from '../summary';
import { isStandCheck, shareWords } from './advice-text';
import { ALL_BAD_SHARE, BAD_SHARE_LOWERS_BAND } from './config';
import { dateLabel } from './forecast-facts';
import type { BottomLine, TodoItem } from './model';
import { buildNextCheck } from './next-check';
import type { TodoPlan } from './todo';
import { vigourFacts, type VigourFacts } from './vigour';
import { youngBottomLine, youngCropOf } from './young-crop';

/** Spec decision 4: only the three satellite areas count. The weather areas are the same in every cell. */
const SATELLITE_CLUSTERS: readonly ClusterKey[] = ['Structural', 'Chlorophyll', 'Water_Drought'];

export const RADAR_ONLY_SENTENCE = 'Based on radar only (no usable satellite picture).';

const STATUS_LABEL: Readonly<Record<FarmStatus, string>> = {
  healthy: 'Healthy',
  minor: 'Mostly healthy, a few spots to check',
  mixed: 'Mixed',
  attention: 'Needs attention',
  nodata: 'Not enough data',
};

/** Higher is worse. "No data" is not ranked. */
type Ranked = Exclude<FarmStatus, 'nodata'>;
const RANK: readonly Ranked[] = ['healthy', 'minor', 'mixed', 'attention'];
const rankOf = (status: Ranked): number => RANK.indexOf(status);

/** Same 25% and 75% cut-offs as `summarizeFarm`, from the area-weighted share of Bad crop cover. */
function statusOfShare(share: number): Ranked {
  if (share <= 0) return 'healthy';
  if (share >= ALL_BAD_SHARE) return 'attention';
  return share >= BAD_SHARE_LOWERS_BAND ? 'mixed' : 'minor';
}

/** On a young crop low crop cover and leaf colour are expected: only water can flag a problem. */
const YOUNG_CROP_CLUSTERS: readonly ClusterKey[] = ['Water_Drought'];

/** The status of the satellite areas by their scores (same shares as `summarizeFarm`). */
function satelliteStatus(
  input: ReportInput,
  clusters: readonly ClusterKey[] = SATELLITE_CLUSTERS,
): FarmStatus {
  const cells = input.cells;
  let rated = false;
  let flagged = 0;
  for (const cell of cells) {
    let low = false;
    for (const cluster of clusters) {
      const score = clusterScore(cell, cluster);
      if (score === null) continue;
      rated = true;
      if (score < ATTENTION_THRESHOLD) low = true;
    }
    if (low) flagged += 1;
  }
  if (!rated) return 'nodata';
  if (flagged === 0) return 'healthy';
  const share = flagged / cells.length;
  return statusOfShare(share);
}

/**
 * The status chip. It follows the three satellite areas (spec decision 4), but never reads more than
 * one step worse than the crop cover the Findings show, so the chip and the sentence agree.
 */
function finalStatus(cluster: FarmStatus, vigour: VigourFacts): FarmStatus {
  if (cluster === 'nodata' || vigour.badShare === null || vigour.partlyHidden) return cluster;
  const cap = Math.min(RANK.length - 1, rankOf(statusOfShare(vigour.badShare)) + 1);
  const capped = RANK[Math.min(rankOf(cluster), cap)];
  return capped ?? cluster;
}

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** One sentence on crop cover, from the same Good/Medium/Bad shares as the Findings. */
function cropCoverSentence(vigour: VigourFacts, status: FarmStatus): string {
  const bad = vigour.badShare ?? 0;
  const who = vigour.partlyHidden ? 'the area the satellite could see' : 'your field';
  if (bad >= 0.999) return `All of ${who} has weak crop cover.`;
  if (bad <= 0) {
    return status === 'healthy'
      ? 'Your field looks healthy: no weak crop cover found.'
      : 'Crop cover looks fine, but leaf health or water readings are low in places.';
  }
  if (bad < BAD_SHARE_LOWERS_BAND) {
    return `Most of ${who} looks fine; about ${String(Math.max(1, Math.round(bad * 100)))}% has weak crop cover.`;
  }
  return `${capitalise(shareWords(bad, who))} has weak crop cover.`;
}

/** What "Start with ..." names for a job, in plain words. */
function startNoun(item: TodoItem, radarOnly: boolean): string {
  const action = item.action;
  if (isStandCheck(action)) return 'checking how well the crop has come up';
  if (/^Hold irrigation/i.test(action)) return 'holding irrigation until after the rain';
  if (/^Check soil moisture by hand/i.test(action)) return 'a hand check of the soil moisture';
  const where = radarOnly ? 'the dry and wet areas on the map' : 'the flagged zones';
  if (/^No safe spray hours/i.test(action)) return `scouting ${where}`;
  switch (item.category) {
    case 'irrigate':
      return 'irrigation';
    case 'drain':
      return 'drainage';
    case 'spray':
      return 'spraying';
    case 'nutrient':
      return 'feeding';
    case 'scout':
      return `checking ${where}`;
    case 'other':
      return 'the first job in the list';
  }
}

function startTiming(item: TodoItem): string {
  switch (item.when) {
    case 'today':
      return 'today';
    case 'within_3_days': {
      const by = /\(by ([^)]+)\)/.exec(item.whenLabel)?.[1];
      return by === undefined ? 'within 3 days' : `by ${by}`;
    }
    case 'this_week':
      return 'this week';
    case 'next_2_weeks':
      return 'within 2 weeks';
  }
}

/**
 * Status chip and one to three plain sentences (spec decision 4: satellite areas only). The
 * crop-cover figure is the one the Findings give. `nextCheckDate` (ISO) is the date the "Next
 * check" box prints; pass `buildNextCheck(...).date` so both say the same day. Without it the date
 * is worked out here the same way, with a confidence guessed from the picture.
 */
export function buildBottomLine(
  input: ReportInput,
  plan: TodoPlan,
  nextCheckDate?: string | null,
): BottomLine {
  const vigour = vigourFacts(input);
  const cluster = satelliteStatus(input);
  if (cluster === 'nodata') {
    return {
      status: 'nodata',
      statusLabel: STATUS_LABEL.nodata,
      sentences: ['There is not enough satellite data to rate this field.'],
    };
  }
  const radarOnly = vigour.unavailable;
  // A young crop with weak cover: say it is expected; only water readings can still raise the status.
  const young = youngCropOf(input);
  const youngLow = young !== null && !radarOnly && (vigour.badShare ?? 0) > 0;
  let status = finalStatus(cluster, vigour);
  let statusLabel = STATUS_LABEL[status];
  if (youngLow) {
    const water = satelliteStatus(input, YOUNG_CROP_CLUSTERS);
    status = water === 'nodata' || rankOf(water) < rankOf('minor') ? 'minor' : water;
    statusLabel = status === 'minor' ? 'Young crop' : STATUS_LABEL[status];
  }

  const sentences = [
    radarOnly
      ? RADAR_ONLY_SENTENCE
      : young !== null && youngLow
        ? youngBottomLine(young)
        : cropCoverSentence(vigour, status),
  ];

  // The app's own summary also counts the weather areas. If that alone makes it worse, say so.
  const appStatus = summarizeFarm(input.cells).status;
  if (
    !youngLow &&
    appStatus !== 'nodata' &&
    status !== 'nodata' &&
    rankOf(appStatus) > rankOf(status)
  ) {
    sentences.push(
      'The detailed report rates this lower only because of weather, not because of differences inside the field.',
    );
  }

  const first = plan.doFirst[0];
  // The young-crop sentence already asks for the emergence check.
  if (first !== undefined) {
    // The young-crop sentence already asks for the emergence check.
    if (!(youngLow && isStandCheck(first.action)))
      sentences.push(`Start with ${startNoun(first, radarOnly)} ${startTiming(first)}.`);
  } else {
    const date =
      nextCheckDate !== undefined
        ? nextCheckDate
        : buildNextCheck(
            input,
            {
              level: radarOnly || vigour.partlyHidden ? 'Low' : 'Medium',
              line: '',
              limit: '',
            },
            input.generatedAt,
          ).date;
    const recheck = date === null ? 'after the next clear satellite pass' : `on ${dateLabel(date)}`;
    const where = radarOnly ? 'the dry and wet areas on the map' : 'the flagged zones';
    sentences.push(
      status === 'healthy'
        ? `Nothing urgent; keep walking the field and re-check ${recheck}.`
        : `Nothing urgent; walk ${where} and re-check ${recheck}.`,
    );
  }
  return { status, statusLabel, sentences };
}
