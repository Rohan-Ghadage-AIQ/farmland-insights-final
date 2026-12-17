import { describe, expect, it } from 'vitest';
import { makeCell, nth } from '../test-support';
import { buildAreaScores, unratedAreas } from './area-scores';
import { createFieldContext } from './field-data';
import { HEALTHY, box, makeInput } from './satellite-test-support';

type Options = Parameters<typeof makeInput>[0];

function scoresOf(options: Options = {}) {
  return buildAreaScores(createFieldContext(makeInput(options)));
}

const byName = (scores: ReturnType<typeof scoresOf>, name: string) => {
  const found = scores.find((s) => s.name === name);
  if (found === undefined) throw new Error(`No score ${name}`);
  return found;
};

describe('buildAreaScores', () => {
  it('has the five areas in plain names', () => {
    expect(
      scoresOf()
        .map((s) => s.name)
        .sort(),
    ).toEqual(['Crop cover', 'Leaf health', 'Rain and heat', 'Water', 'Weather on the farm']);
  });

  it('rates with the app’s score bands: under 0.40 Bad, from 0.70 Good, else Medium', () => {
    const scores = scoresOf({
      cpi: () => ({ Structural: 0.8, Chlorophyll: 0.5, Water_Drought: 0.3 }),
    });
    expect(byName(scores, 'Crop cover').rated).toEqual({ word: 'Good', symbol: '✓', band: 'good' });
    expect(byName(scores, 'Leaf health').rated).toEqual({
      word: 'Medium',
      symbol: '!',
      band: 'medium',
    });
    expect(byName(scores, 'Water').rated).toEqual({ word: 'Bad', symbol: '×', band: 'bad' });
    expect(byName(scores, 'Crop cover').scoreText).toBe('0.80');
  });

  it('marks only the two weather areas as field-wide', () => {
    const scores = scoresOf();
    expect(
      scores
        .filter((s) => s.isFieldWide)
        .map((s) => s.name)
        .sort(),
    ).toEqual(['Rain and heat', 'Weather on the farm']);
  });

  it('lists the weakest area first', () => {
    const scores = scoresOf({
      cpi: () => ({ Structural: 0.9, Chlorophyll: 0.35, Water_Drought: 0.6 }),
    });
    // The two weather areas tie at 0.50 and keep their usual order.
    expect(scores.map((s) => s.name)).toEqual([
      'Leaf health',
      'Weather on the farm',
      'Rain and heat',
      'Water',
      'Crop cover',
    ]);
  });

  it('weights by cell area', () => {
    // The big cell has 16 times the area of the small one.
    const big = makeCell(1, {
      metrics: { ndvi: 0.8 },
      cpi: { Structural: 0.9 },
      cellSize: 0.002,
      origin: [77, 28],
    });
    const small = makeCell(2, {
      metrics: { ndvi: 0.2 },
      cpi: { Structural: 0.1 },
      cellSize: 0.0005,
      origin: [77.01, 28],
    });
    const scores = buildAreaScores(
      createFieldContext(makeInput({ input: { cells: [big, small], farm: null } })),
    );
    // (16 x 0.9 + 0.1) / 17 = 0.85; unweighted would be 0.50.
    expect(byName(scores, 'Crop cover').scoreText).toBe('0.85');
  });

  it('counts only cells with data for the area, never the 0.0 written for "no data"', () => {
    const rated = makeCell(1, { metrics: { ndre: 0.5 }, cpi: { Chlorophyll: 0.8 } });
    const noData = makeCell(2, {
      metrics: { ndvi: 0.5 },
      cpi: { Chlorophyll: 0 },
      origin: [77.01, 28],
    });
    const scores = buildAreaScores(
      createFieldContext(makeInput({ input: { cells: [rated, noData], farm: null } })),
    );
    expect(byName(scores, 'Leaf health').scoreText).toBe('0.80');
  });

  it('says "Not rated" with a dash for an area with no data, never a zero', () => {
    const scores = scoresOf({ base: { ...HEALTHY, ndre: undefined } });
    const leaf = byName(scores, 'Leaf health');
    expect(leaf.rated).toEqual({ word: 'Not rated', symbol: '–', band: 'none' });
    expect(leaf.scoreText).toBe('–');
    expect(unratedAreas(scores)).toEqual(['Leaf health']);
    // Areas without data come last.
    expect(nth(scores, 4).name).toBe('Leaf health');
  });

  it('ignores cells without data inside a partly missing area', () => {
    const scores = scoresOf({
      metrics: box(0, 4, 0, 9, { ndre: undefined }),
      cpi: (row) => ({ Chlorophyll: row <= 4 ? 0 : 0.8 }),
    });
    expect(byName(scores, 'Leaf health').scoreText).toBe('0.80');
  });
});
