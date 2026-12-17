import { ATTENTION_THRESHOLD, RATING_SYMBOLS, type PaletteMode } from '@/domain';
import type { BadgeTone } from '@/components/ui';
import { GOOD_SCORE, type Rating } from './report';

/** The three plain-word bands a 0..1 score falls into. */
export type ScoreBand = 'good' | 'medium' | 'bad';

export const BAND_WORD: Readonly<Record<ScoreBand, string>> = {
  good: 'Good',
  medium: 'Medium',
  bad: 'Bad',
};

/** A tick, an exclamation mark and a cross: the symbol says it even where colour does not. */
export const BAND_SYMBOL: Readonly<Record<ScoreBand, string>> = RATING_SYMBOLS;

/** Below 0.40 is Bad, from 0.70 is Good, in between is Medium. `null` means "no data". */
export function bandOf(score: number | null): ScoreBand | null {
  if (score === null || !Number.isFinite(score)) return null;
  if (score < ATTENTION_THRESHOLD) return 'bad';
  return score < GOOD_SCORE ? 'medium' : 'good';
}

/**
 * Badge colours per band. The colour-blind palette setting swaps red and green for blue and
 * orange, which stay apart for every kind of colour-vision difference.
 */
export function bandTone(band: ScoreBand, mode: PaletteMode = 'standard'): BadgeTone {
  if (mode === 'colourblind') {
    return band === 'good' ? 'accent' : band === 'medium' ? 'neutral' : 'warning';
  }
  return band === 'good' ? 'success' : band === 'medium' ? 'warning' : 'danger';
}

/** The report's rating ("fair", "attention") as a band; `null` for "no data". */
export function bandOfRating(rating: Rating): ScoreBand | null {
  if (rating === 'good') return 'good';
  if (rating === 'fair') return 'medium';
  if (rating === 'attention') return 'bad';
  return null;
}
