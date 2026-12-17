import { describe, expect, it } from 'vitest';
import type { GridAnalysisFeature } from '@/domain';
import { makeCell, nth } from '../test-support';
import {
  ageInDays,
  bandShares,
  bandsOfIndex,
  capitalise,
  coverageOf,
  createFieldContext,
  isBelowUsual,
  ndviBandShares,
  num,
  opticalUsable,
  pct,
  pictureInfoOf,
  satellitePictureText,
  plural,
  shareWhere,
  shortDate,
  signed,
  snap,
  weightedMean,
} from './field-data';
import { HEALTHY, box, makeInput } from './satellite-test-support';

type Options = Parameters<typeof makeInput>[0];
const ctxOf = (options: Options = {}) => createFieldContext(makeInput(options));

describe('createFieldContext', () => {
  it('gives every cell an area above zero, even a degenerate one', () => {
    const flat: GridAnalysisFeature = {
      ...makeCell(9, { metrics: { ndvi: 0.5 } }),
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [77, 28],
            [77, 28],
            [77, 28],
            [77, 28],
          ],
        ],
      },
    };
    const ctx = createFieldContext(
      makeInput({ input: { cells: [flat, makeCell(1, { metrics: { ndvi: 0.7 } })], farm: null } }),
    );
    expect(ctx.areas.every((area) => area > 0)).toBe(true);
    expect(Number.isFinite(weightedMean(ctx.readings('ndvi')) ?? Number.NaN)).toBe(true);
  });

  it('measures the field from the outline when there is one', () => {
    const ctx = ctxOf();
    expect(ctx.fieldHa).toBeGreaterThan(108);
    expect(ctx.fieldHa).toBeLessThan(111);
    expect(ctx.totalArea / 10_000).toBeCloseTo(ctx.fieldHa ?? 0, 0);
  });

  it('calls a field tiny with three cells or fewer, or under 1 ha', () => {
    expect(ctxOf({ rows: 1, cols: 3 }).tiny).toBe(true);
    expect(ctxOf({ rows: 1, cols: 4 }).tiny).toBe(false);
    // Four cells of about 0.27 ha each: 1.1 ha, not tiny; two rows of two at 0.0004 are 0.7 ha.
    expect(ctxOf({ rows: 2, cols: 2, cellSize: 0.0005 }).tiny).toBe(false);
    expect(ctxOf({ rows: 2, cols: 2, cellSize: 0.0004 }).tiny).toBe(true);
    expect(ctxOf({ input: { cells: [], farm: null } }).tiny).toBe(false);
  });

  it('keeps only cells that really have a value', () => {
    const ctx = ctxOf({ metrics: box(0, 0, 0, 3, { ndvi: undefined }) });
    expect(ctx.readings('ndvi')).toHaveLength(96);
    expect(ctx.readings('nothing_like_this')).toHaveLength(0);
    // Cached.
    expect(ctx.readings('ndvi')).toBe(ctx.readings('ndvi'));
  });

  it('works out where cells sit in the field', () => {
    const ctx = ctxOf();
    const cells = ctx.readings('ndvi');
    const northEast = cells.filter((r) => r.index % 10 >= 7 && Math.floor(r.index / 10) <= 2);
    expect(ctx.regionOf(northEast)).toBe('north-east part');
    expect(ctx.regionOf(cells)).toBe('central part');
    expect(ctx.regionOf([])).toBeNull();
    expect(ctxOf({ input: { cells: [], farm: null } }).regionOf(cells)).toBeNull();
  });
});

describe('weighted figures', () => {
  it('weights by area', () => {
    const big = makeCell(1, { metrics: { ndvi: 0.8 }, cellSize: 0.002, origin: [77, 28] });
    const small = makeCell(2, { metrics: { ndvi: 0.2 }, cellSize: 0.0005, origin: [77.01, 28] });
    const ctx = createFieldContext(makeInput({ input: { cells: [big, small], farm: null } }));
    const readings = ctx.readings('ndvi');
    expect(weightedMean(readings)).toBeCloseTo((16 * 0.8 + 0.2) / 17, 2);
    expect(shareWhere(readings, (v) => v < 0.3)).toBeCloseTo(1 / 17, 2);
  });

  it('has no mean without readings', () => {
    expect(weightedMean([])).toBeNull();
    expect(shareWhere([], () => true)).toBe(0);
  });

  it('splits the mapped area into Good, Medium and Bad', () => {
    const ctx = ctxOf({
      metrics: (row) => ({ ndvi: row < 2 ? 0.1 : row < 5 ? 0.4 : 0.8 }),
    });
    const shares = bandShares(ctx.readings('ndvi'), bandsOfIndex('ndvi'));
    expect(shares.bad).toBeCloseTo(0.2, 3);
    expect(shares.medium).toBeCloseTo(0.3, 3);
    expect(shares.good).toBeCloseTo(0.5, 3);
  });

  it('measures how much of the field a metric covers', () => {
    const ctx = ctxOf({ metrics: (_, col) => (col >= 5 ? { ndvi: undefined } : undefined) });
    expect(coverageOf(ctx, ctx.readings('ndvi'))).toBe(0.5);
    expect(coverageOf(ctx, [])).toBe(0);
  });

  it('snaps shares so a cut-off at exactly 20% behaves', () => {
    expect(snap(0.2000000000000001)).toBe(0.2);
    expect(snap(1 / 3)).toBeCloseTo(0.333333333, 9);
  });

  it('throws for an index it has no bands for (a programming error)', () => {
    expect(() => bandsOfIndex('no_such_index')).toThrow('No bands for index no_such_index');
  });
});

describe('isBelowUsual', () => {
  it('needs z <= -1 AND a difference <= -0.05', () => {
    expect(isBelowUsual(-1, -0.05)).toBe(true);
    expect(isBelowUsual(-1.4, -0.2)).toBe(true);
    expect(isBelowUsual(-0.9, -0.2)).toBe(false);
    expect(isBelowUsual(-1.4, -0.04)).toBe(false);
  });

  it('uses the z-score alone when there is no difference', () => {
    expect(isBelowUsual(-1.4, null)).toBe(true);
    expect(isBelowUsual(-0.4, null)).toBe(false);
  });
});

describe('the satellite pictures', () => {
  it('reads the optical and radar dates, preferring the radar block’s own date', () => {
    const info = pictureInfoOf(
      makeInput({
        input: {
          imagery: {
            image_date: '2024-02-10',
            optical_date: '2024-02-10',
            radar_date: '2024-02-08',
          },
          radar: {
            reference_passes: 3,
            reference_months: 24,
            confidence: 'normal',
            date: '2024-02-09',
          },
        },
      }),
    );
    expect(info).toEqual({ opticalDate: '2024-02-10', radarDate: '2024-02-09', composite: false });
  });

  it('knows an average of passes: no pass asked for and none named (imagery is null)', () => {
    expect(pictureInfoOf(makeInput({ input: { imagery: null } })).composite).toBe(true);
    expect(
      pictureInfoOf(makeInput({ input: { imagery: { image_date: null, optical_date: null } } }))
        .composite,
    ).toBe(true);
    // A pass was asked for but none found: not an average.
    expect(
      pictureInfoOf(
        makeInput({ input: { imagery: { image_date: '2024-02-10', optical_date: null } } }),
      ).composite,
    ).toBe(false);
    // A named pass.
    expect(pictureInfoOf(makeInput()).composite).toBe(false);
  });

  it('ignores a date that is not YYYY-MM-DD', () => {
    const info = pictureInfoOf(
      makeInput({ input: { imagery: { image_date: null, optical_date: '10/02/2024' } } }),
    );
    expect(info.opticalDate).toBeNull();
  });

  it('counts whole days to the report date and never goes negative', () => {
    const now = new Date('2024-02-16T23:59:00Z');
    expect(ageInDays('2024-02-10', now)).toBe(6);
    expect(ageInDays('2024-02-16', now)).toBe(0);
    expect(ageInDays('2024-03-01', now)).toBe(0);
    expect(ageInDays('garbage', now)).toBeNull();
  });

  it('writes short dates, with the year only when it is not the report’s', () => {
    const now = new Date('2024-02-16T09:00:00Z');
    expect(shortDate('2024-02-10', now)).toBe('10 Feb');
    expect(shortDate('2024-02-01', now)).toBe('1 Feb');
    expect(shortDate('2023-12-20', now)).toBe('20 Dec 2023');
    expect(shortDate('nonsense', now)).toBe('nonsense');
  });
});

describe('text helpers', () => {
  it('writes numbers with a real minus sign', () => {
    expect(num(-0.083)).toBe('−0.08');
    expect(num(0.5)).toBe('0.50');
    expect(num(Number.NaN)).toBe('—');
    expect(signed(0.04)).toBe('+0.04');
    expect(signed(-0.08)).toBe('−0.08');
    expect(signed(0.001)).toBe('0.00');
  });

  it('writes shares as whole percentages, with the edges honest', () => {
    expect(pct(0.123)).toBe('12%');
    expect(pct(0)).toBe('0%');
    expect(pct(1)).toBe('100%');
    expect(pct(0.004)).toBe('<1%');
    expect(pct(0.996)).toBe('>99%');
  });

  it('capitalises and pluralises', () => {
    expect(capitalise('north-east part')).toBe('North-east part');
    expect(capitalise('')).toBe('');
    expect(plural(1, 'day')).toBe('1 day');
    expect(plural(6, 'day')).toBe('6 days');
  });

  it('keeps the test fixture honest', () => {
    // The healthy cell reads Good everywhere, so tests that change one value change one thing.
    expect(nth(ctxOf().readings('ndvi'), 0).value).toBe(HEALTHY.ndvi);
  });
});

describe('the optical picture', () => {
  it('is usable when at least a fifth of the field has a crop cover reading', () => {
    expect(opticalUsable(ctxOf())).toBe(true);
    expect(
      opticalUsable(ctxOf({ metrics: (_, col) => (col >= 2 ? { ndvi: undefined } : undefined) })),
    ).toBe(true);
    expect(
      opticalUsable(ctxOf({ metrics: (_, col) => (col >= 1 ? { ndvi: undefined } : undefined) })),
    ).toBe(false);
    expect(opticalUsable(ctxOf({ base: { ...HEALTHY, ndvi: undefined } }))).toBe(false);
  });

  it('gives the shares of the field in each crop cover band, adding up to 1', () => {
    const shares = ndviBandShares(
      ctxOf({ metrics: (row) => ({ ndvi: row < 2 ? 0.1 : row < 5 ? 0.4 : 0.8 }) }),
    );
    expect(shares?.bad).toBeCloseTo(0.2, 3);
    expect(shares?.medium).toBeCloseTo(0.3, 3);
    expect(shares?.good).toBeCloseTo(0.5, 3);
    expect((shares?.bad ?? 0) + (shares?.medium ?? 0) + (shares?.good ?? 0)).toBeCloseTo(1, 6);
    expect(shares?.coverage).toBe(1);
  });

  it('uses only cells with a value, and says how much of the field that is', () => {
    const shares = ndviBandShares(
      ctxOf({
        metrics: (row, col) => (col >= 5 ? { ndvi: undefined } : { ndvi: row < 5 ? 0.1 : 0.8 }),
      }),
    );
    expect(shares?.coverage).toBe(0.5);
    expect(shares?.bad).toBeCloseTo(0.5, 3);
    expect(shares?.good).toBeCloseTo(0.5, 3);
  });

  it('is null when there is no usable optical picture', () => {
    expect(ndviBandShares(ctxOf({ base: { ...HEALTHY, ndvi: undefined } }))).toBeNull();
  });

  it('says in the header words what the satellite picture is', () => {
    expect(satellitePictureText(ctxOf())).toBe('10 Feb (6 days old)');
    expect(satellitePictureText(ctxOf({ input: { imagery: null } }))).toBe(
      'average of up to 12 pictures, 1 Jan to 15 Feb',
    );
    // The pass has a date, but cloud hid the whole field.
    expect(satellitePictureText(ctxOf({ base: { ...HEALTHY, ndvi: undefined } }))).toBe(
      'no usable picture (the 10 Feb pass was hidden by cloud)',
    );
    expect(
      satellitePictureText(
        ctxOf({ base: { ...HEALTHY, ndvi: undefined }, input: { imagery: null } }),
      ),
    ).toBe('no usable picture');
  });
});
