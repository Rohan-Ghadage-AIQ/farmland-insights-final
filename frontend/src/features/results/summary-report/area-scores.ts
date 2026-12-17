import { RATING_SYMBOLS, clusterScore, type ClusterKey } from '@/domain';
import { BAND_WORD, bandOf } from '../ratings';
import { VIGOUR_TITLE, CHLOROPHYLL_TITLE, WATER_TITLE } from './findings';
import { num, opticalUsable, type FieldContext } from './field-data';
import type { AreaScore, Rated } from './model';
import { EXPECTED_FOR_AGE, youngCropOf } from './young-crop';

/**
 * The five area scores in plain names, as Good / Medium / Bad with the app's own score bands
 * (0.40 and 0.70, `ratings.ts`). The mean is area-weighted and uses only cells that have data for the
 * area, never the 0.0 the backend writes for "no data". The two weather areas are the same in every
 * cell: they are marked field-wide.
 */

/** Areas whose low score is expected on a young crop (thin canopy, unreliable leaf colour). */
const YOUNG_EXPECTED: ReadonlySet<ClusterKey> = new Set(['Structural', 'Chlorophyll']);

const AREAS: readonly { key: ClusterKey; name: string; fieldWide: boolean }[] = [
  { key: 'Structural', name: VIGOUR_TITLE, fieldWide: false },
  { key: 'Chlorophyll', name: CHLOROPHYLL_TITLE, fieldWide: false },
  { key: 'Water_Drought', name: WATER_TITLE, fieldWide: false },
  { key: 'Environmental', name: 'Weather on the farm', fieldWide: true },
  { key: 'Agro_Meteo', name: 'Rain and heat', fieldWide: true },
];

const NOT_RATED: Rated = { word: 'Not rated', symbol: '–', band: 'none' };

/**
 * For the heading of the area bars: they are the app's overall score of each area (all its readings
 * together, including radar and weather), while the findings beside them use the one most direct
 * reading, so a bar and a finding can differ by a step without either being wrong.
 */
export const AREA_SCORE_NOTE =
  'Overall score of each area from all its readings together. The findings use the most direct reading, so they can differ.';

/** Said next to a score that has no optical picture behind it. */
const NO_OPTICAL_NOTE: Readonly<Record<string, string>> = {
  [VIGOUR_TITLE]: 'radar only',
  [WATER_TITLE]: 'radar and weather only',
};

export function buildAreaScores(ctx: FieldContext): AreaScore[] {
  const optical = opticalUsable(ctx);
  const young = youngCropOf(ctx.input) !== null;
  const scores = AREAS.map((area, order) => {
    let weighted = 0;
    let weights = 0;
    ctx.cells.forEach((cell, index) => {
      const score = clusterScore(cell, area.key);
      if (score === null || !Number.isFinite(score)) return;
      const weight = ctx.areas[index] ?? 0;
      weighted += score * weight;
      weights += weight;
    });
    const mean = weights === 0 ? null : weighted / weights;
    const band = bandOf(mean);
    const rated: Rated =
      band === null
        ? NOT_RATED
        : band === 'bad' && young && YOUNG_EXPECTED.has(area.key)
          ? EXPECTED_FOR_AGE
          : { word: BAND_WORD[band], symbol: RATING_SYMBOLS[band], band };
    const score: AreaScore = {
      name: area.name,
      rated,
      scoreText:
        mean === null
          ? '–'
          : optical || NO_OPTICAL_NOTE[area.name] === undefined
            ? num(mean)
            : `${num(mean)} (${NO_OPTICAL_NOTE[area.name] ?? ''})`,
      isFieldWide: area.fieldWide,
    };
    return { score, mean, order };
  });
  // Weakest first; areas without data last.
  return scores
    .sort((a, b) => {
      if (a.mean === null && b.mean === null) return a.order - b.order;
      if (a.mean === null) return 1;
      if (b.mean === null) return -1;
      return a.mean - b.mean || a.order - b.order;
    })
    .map((entry) => entry.score);
}

/** The area names that have no score at all (used by the "could not check" lines). */
export function unratedAreas(scores: readonly AreaScore[]): readonly string[] {
  return scores.filter((s) => s.rated.band === 'none').map((s) => s.name);
}
