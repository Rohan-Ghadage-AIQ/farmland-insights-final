import { describe, expect, it } from 'vitest';
import { RATING_SYMBOLS } from '@/domain';
import { BAND_SYMBOL, BAND_WORD, bandOf, bandOfRating } from './ratings';
import { RATING_LABEL, ratingOf } from './report';

describe('rating vocabulary', () => {
  it('uses Good / Medium / Bad everywhere: the inspector words and the report and popup labels agree', () => {
    expect(RATING_LABEL.good).toBe(BAND_WORD.good);
    expect(RATING_LABEL.fair).toBe(BAND_WORD.medium);
    expect(RATING_LABEL.attention).toBe(BAND_WORD.bad);
    expect(Object.values(BAND_WORD)).toEqual(['Good', 'Medium', 'Bad']);
    expect(BAND_SYMBOL).toEqual(RATING_SYMBOLS);
  });

  it('maps every report rating to the matching band, and no data to none', () => {
    for (const score of [0, 0.2, 0.39, 0.4, 0.55, 0.69, 0.7, 1]) {
      expect(bandOfRating(ratingOf(score))).toBe(bandOf(score));
    }
    expect(bandOfRating('none')).toBeNull();
  });
});
