import { describe, expect, it } from 'vitest';
import { bandOf, bandTone } from './ratings';
import { priorityOf, summarizeFarm } from './summary';
import { makeCell } from './test-support';

const low = (id: number) => makeCell(id, { metrics: { ndvi: 0.1 }, cpi: { Structural: 0.2 } });
const fine = (id: number) => makeCell(id, { metrics: { ndvi: 0.9 }, cpi: { Structural: 0.9 } });

describe('summarizeFarm', () => {
  it('says most of the field needs attention when nearly every cell scores low', () => {
    const cells = [low(1), low(2), low(3), fine(4)];
    const summary = summarizeFarm(cells);
    expect(summary.status).toBe('attention');
    expect(summary.headline).toBe(
      'Most of your field needs attention: 3 of 4 cells have a low score in at least one area.',
    );
  });

  it('says parts of the field need attention for a middling share', () => {
    const summary = summarizeFarm([low(1), fine(2)]);
    expect(summary.status).toBe('mixed');
    expect(summary.headline).toMatch(
      /^Parts of your field need attention: 1 of 2 cells ha(s|ve) a low score in at least one area/,
    );
  });

  it('calls out a few spots when only a small share is low', () => {
    const cells = [low(1), ...[2, 3, 4, 5, 6].map(fine)];
    const summary = summarizeFarm(cells);
    expect(summary.status).toBe('minor');
    expect(summary.headline).toContain('1 of 6 cells has a low score in at least one area');
  });

  it('says the field is healthy when nothing scores low', () => {
    const summary = summarizeFarm([fine(1), fine(2)]);
    expect(summary.status).toBe('healthy');
    expect(summary.headline).toBe('Your field looks healthy: none of its 2 cells has a low score.');
  });

  it('does not invent a verdict without any data', () => {
    expect(summarizeFarm([]).status).toBe('nodata');
    expect(summarizeFarm([makeCell(1)]).headline).toMatch(/not enough satellite data/i);
  });

  it('finds the weakest area by its average score', () => {
    const summary = summarizeFarm([low(1), low(2)]);
    expect(summary.weakest).toMatchObject({ cluster: 'Structural', band: 'bad' });
  });
});

describe('priorityOf', () => {
  it('ranks an action by how much of the field it applies to', () => {
    expect(priorityOf({ cellCount: 50, totalCells: 100 })).toBe('high');
    expect(priorityOf({ cellCount: 20, totalCells: 100 })).toBe('medium');
    expect(priorityOf({ cellCount: 19, totalCells: 100 })).toBe('low');
    expect(priorityOf({ cellCount: 0, totalCells: 0 })).toBe('low');
  });
});

describe('ratings', () => {
  it('bands a score: below 0.40 Bad, from 0.70 Good, otherwise Medium', () => {
    expect(bandOf(0.39)).toBe('bad');
    expect(bandOf(0.4)).toBe('medium');
    expect(bandOf(0.69)).toBe('medium');
    expect(bandOf(0.7)).toBe('good');
    expect(bandOf(null)).toBeNull();
  });

  it('uses blue and orange instead of green and red in the colour-blind palette', () => {
    expect(bandTone('good', 'standard')).toBe('success');
    expect(bandTone('bad', 'standard')).toBe('danger');
    expect(bandTone('good', 'colourblind')).toBe('accent');
    expect(bandTone('bad', 'colourblind')).toBe('warning');
  });
});
