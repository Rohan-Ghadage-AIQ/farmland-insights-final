import { describe, expect, it } from 'vitest';
import { summarizeFarm } from '../summary';
import { nth } from '../test-support';
import { RADAR_ONLY_SENTENCE, buildBottomLine } from './bottom-line';
import { dateLabel } from './forecast-facts';
import { buildNextCheck } from './next-check';
import { buildTodoPlan } from './todo';
import {
  NOW,
  day,
  fieldCells,
  holdAdvice,
  inputOf,
  irrigationWindowAdvice,
  makeForecast,
  type FieldOptions,
} from './todo-test-support';

const EMPTY_PLAN = { doFirst: [], thisWeek: [], nothingUrgentText: null, watch: [] } as const;

/** `n` of 20 cells (the first ones, row by row) score low on crop cover. */
const lowCover = (n: number) => (row: number, col: number) =>
  row * 5 + col < n ? { Structural: 0.2 } : undefined;
/** The same cells have a Bad NDVI, so the Findings and the bottom line see the same crop cover. */
const badNdvi = (n: number) => (row: number, col: number) => (row * 5 + col < n ? 0.2 : undefined);
const cover = (n: number): FieldOptions => ({ cpi: lowCover(n), ndvi: badNdvi(n) });

const words = (sentence: string): number => sentence.split(/\s+/).length;
const first = (cells: ReturnType<typeof fieldCells>): string[] =>
  buildBottomLine(inputOf(cells), EMPTY_PLAN).sentences.slice(0, 1);

describe('buildBottomLine: status and the crop-cover sentence', () => {
  it('is Healthy when no cell scores low and no crop cover is weak', () => {
    const input = inputOf(fieldCells(4, 5));
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.status).toBe('healthy');
    expect(line.statusLabel).toBe('Healthy');
    expect(nth(line.sentences, 0)).toBe('Your field looks healthy: no weak crop cover found.');
  });

  it('is "Mostly healthy, a few spots to check" below 25% weak crop cover', () => {
    const line = buildBottomLine(inputOf(fieldCells(4, 5, cover(4))), EMPTY_PLAN); // 20%
    expect(line.status).toBe('minor');
    expect(line.statusLabel).toBe('Mostly healthy, a few spots to check');
    expect(nth(line.sentences, 0)).toBe(
      'Most of your field looks fine; about 20% has weak crop cover.',
    );
  });

  it('is Mixed from 25% (the same cut-off as the app)', () => {
    const line = buildBottomLine(inputOf(fieldCells(4, 5, cover(6))), EMPTY_PLAN); // 30%
    expect(line.status).toBe('mixed');
    expect(nth(line.sentences, 0)).toBe('About 1 in 3 of your field has weak crop cover.');
    expect(buildBottomLine(inputOf(fieldCells(4, 5, cover(4))), EMPTY_PLAN).status).toBe('minor');
  });

  it('is Needs attention from 75%', () => {
    const line = buildBottomLine(inputOf(fieldCells(4, 5, cover(15))), EMPTY_PLAN); // 75%
    expect(line.status).toBe('attention');
    expect(line.statusLabel).toBe('Needs attention');
    expect(nth(line.sentences, 0)).toBe('About 3 in 4 of your field has weak crop cover.');
    expect(buildBottomLine(inputOf(fieldCells(4, 5, cover(14))), EMPTY_PLAN).status).toBe('mixed');
  });

  it('says "All of your field" at 100%, never "Most"', () => {
    const line = buildBottomLine(inputOf(fieldCells(4, 5, cover(20))), EMPTY_PLAN);
    expect(line.status).toBe('attention');
    expect(nth(line.sentences, 0)).toBe('All of your field has weak crop cover.');
  });

  it('says "Nearly all" from 95%', () => {
    const cells = fieldCells(10, 10, {
      cpi: (r, c) => (r * 10 + c < 96 ? { Structural: 0.2 } : undefined),
      ndvi: (r, c) => (r * 10 + c < 96 ? 0.2 : undefined),
    });
    expect(first(cells)).toEqual(['Nearly all of your field has weak crop cover.']);
  });

  it('uses the same shares as the Findings (area-weighted NDVI bands), not the cell scores', () => {
    // Every cell scores low on the 0-1 cluster score, but only 2 of 20 have a Bad NDVI (< 0.3).
    const cells = fieldCells(4, 5, {
      cpi: () => ({ Structural: 0.2 }),
      ndvi: (r, c) => (r === 0 && c < 2 ? 0.2 : 0.45),
    });
    const line = buildBottomLine(inputOf(cells), EMPTY_PLAN);
    expect(nth(line.sentences, 0)).toBe(
      'Most of your field looks fine; about 10% has weak crop cover.',
    );
    // No count of cells appears: that figure would be a second, different "bad".
    expect(line.sentences.join(' ')).not.toMatch(/\d+ of \d+ cells?/);
    // The chip never reads more than one step worse than the crop cover shown.
    expect(line.status).toBe('mixed');
  });

  it('is milder than the cluster scores when crop cover is fine, and says so', () => {
    const cells = fieldCells(4, 5, { cpi: () => ({ Structural: 0.2 }) });
    const line = buildBottomLine(inputOf(cells), EMPTY_PLAN);
    expect(line.status).toBe('minor');
    expect(nth(line.sentences, 0)).toBe(
      'Crop cover looks fine, but leaf health or water readings are low in places.',
    );
  });

  it('says "All of your field" for one weak cell, too', () => {
    const input = inputOf(
      fieldCells(1, 1, { cpi: () => ({ Water_Drought: 0.1 }), ndvi: () => 0.1 }),
    );
    expect(nth(buildBottomLine(input, EMPTY_PLAN).sentences, 0)).toBe(
      'All of your field has weak crop cover.',
    );
  });

  it('does not count a score of 0.0 where the area has no data (that is "no data")', () => {
    const input = inputOf(
      fieldCells(4, 5, {
        cpi: () => ({ Structural: 0 }),
        withoutMetric: (_r, _c, metric) => metric === 'ndvi',
      }),
    );
    expect(buildBottomLine(input, EMPTY_PLAN).status).toBe('healthy');
  });

  it('says there is not enough data, and states no status, when no satellite area has data', () => {
    const input = inputOf(
      fieldCells(2, 2, {
        advisories: () => ({ t2m: 'Maintain current irrigation' }),
        withoutMetric: (_r, _c, metric) => ['ndvi', 'ndre', 'ndmi', 'rsm'].includes(metric),
        cpi: () => ({ Environmental: 0.1 }),
      }),
    );
    const line = buildBottomLine(input, EMPTY_PLAN);
    expect(line.status).toBe('nodata');
    expect(line.statusLabel).toBe('Not enough data');
    expect(line.sentences).toEqual(['There is not enough satellite data to rate this field.']);
  });

  it('says the same for a field with no cells', () => {
    expect(buildBottomLine(inputOf([]), EMPTY_PLAN).status).toBe('nodata');
  });
});

describe('buildBottomLine: no usable optical picture', () => {
  const radarOnly = (extra: FieldOptions = {}) =>
    fieldCells(4, 5, { withoutMetric: (_r, _c, metric) => metric === 'ndvi', ...extra });

  it('says it is based on radar only, not on a crop-cover share', () => {
    const line = buildBottomLine(inputOf(radarOnly()), EMPTY_PLAN);
    expect(nth(line.sentences, 0)).toBe(RADAR_ONLY_SENTENCE);
    expect(RADAR_ONLY_SENTENCE).toBe('Based on radar only (no usable satellite picture).');
    expect(line.sentences.join(' ')).not.toMatch(/crop cover|cells/);
  });

  it('sends the farmer to the dry and wet areas on the map, not to "flagged zones"', () => {
    const line = buildBottomLine(
      inputOf(radarOnly({ cpi: (r, c) => (r * 5 + c < 6 ? { Chlorophyll: 0.2 } : undefined) })),
      EMPTY_PLAN,
    );
    expect(line.sentences.join(' ')).toContain('walk the dry and wet areas on the map');
    expect(line.sentences.join(' ')).not.toMatch(/flagged zones/);
  });

  it('names the dry and wet areas for a scouting job, too', () => {
    const cells = radarOnly({
      advisories: (row) =>
        row <= 2 ? { rvi: 'Low biomass detected; check for crop stress or bare soil' } : {},
      cpi: lowCover(6),
    });
    const input = inputOf(cells);
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.sentences.join(' ')).toMatch(
      /Start with checking the dry and wet areas on the map/,
    );
  });

  it('also applies when less than a fifth of the field was read', () => {
    const cells = fieldCells(4, 5, {
      withoutMetric: (row, col, metric) => metric === 'ndvi' && row * 5 + col >= 3,
    });
    expect(nth(buildBottomLine(inputOf(cells), EMPTY_PLAN).sentences, 0)).toBe(RADAR_ONLY_SENTENCE);
  });

  it('hedges when only part of the field was read', () => {
    const cells = fieldCells(4, 5, {
      withoutMetric: (row, col, metric) => metric === 'ndvi' && row * 5 + col >= 8,
      ndvi: () => 0.2,
      cpi: () => ({ Structural: 0.2 }),
    });
    expect(nth(buildBottomLine(inputOf(cells), EMPTY_PLAN).sentences, 0)).toBe(
      'All of the area the satellite could see has weak crop cover.',
    );
  });
});

describe('buildBottomLine: weather-driven status', () => {
  const weatherLow = () => ({ Environmental: 0.1, Agro_Meteo: 0.1 });

  it('adds one sentence when the app would say worse only because of the weather areas', () => {
    const cells = fieldCells(4, 5, { cpi: weatherLow });
    expect(summarizeFarm(cells).status).toBe('attention');
    const input = inputOf(cells);
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.status).toBe('healthy');
    expect(line.sentences).toContain(
      'The detailed report rates this lower only because of weather, not because of differences inside the field.',
    );
    // The weather sentence follows the first one.
    expect(nth(line.sentences, 0)).toMatch(/^Your field looks healthy/);
    expect(nth(line.sentences, 1)).toMatch(/only because of weather/);
  });

  it('adds it when the satellite status is milder but not healthy', () => {
    const cells = fieldCells(4, 5, {
      cpi: (row, col) => ({ ...weatherLow(), ...lowCover(5)(row, col) }),
      ndvi: badNdvi(5),
    });
    const line = buildBottomLine(inputOf(cells), EMPTY_PLAN);
    expect(line.status).toBe('mixed');
    expect(summarizeFarm(cells).status).toBe('attention');
    expect(line.sentences.join(' ')).toMatch(/only because of weather/);
  });

  it('does not add it when the satellite areas give the same status', () => {
    const cells = fieldCells(4, 5, cover(15));
    expect(summarizeFarm(cells).status).toBe('attention');
    const line = buildBottomLine(inputOf(cells), EMPTY_PLAN);
    expect(line.sentences.join(' ')).not.toMatch(/weather/);
  });

  it('does not add it when the weather areas are fine', () => {
    const line = buildBottomLine(inputOf(fieldCells(4, 5, cover(5))), EMPTY_PLAN);
    expect(line.sentences.join(' ')).not.toMatch(/weather/);
  });

  it('does not let the weather areas flag any cell', () => {
    const cells = fieldCells(4, 5, { cpi: () => ({ Environmental: 0.05, Agro_Meteo: 0.05 }) });
    expect(nth(buildBottomLine(inputOf(cells), EMPTY_PLAN).sentences, 0)).toContain(
      'looks healthy',
    );
  });
});

describe('buildBottomLine: second sentence', () => {
  it('names the most urgent job with its date', () => {
    const cells = fieldCells(4, 5, {
      ...cover(10),
      advisories: (row) => (row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
    });
    const forecast = makeForecast({ advice: [irrigationWindowAdvice([day(1)])] });
    const input = inputOf(cells, { forecast });
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.sentences).toContain('Start with irrigation by Wed 2 Dec.');
  });

  it('says "today" for a job due today (hold irrigation in the rain)', () => {
    const cells = fieldCells(4, 5, {
      ...cover(10),
      advisories: (row) => (row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
    });
    const forecast = makeForecast({ advice: [holdAdvice([day(0), day(1)])] });
    const input = inputOf(cells, { forecast });
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.sentences).toContain('Start with holding irrigation until after the rain today.');
  });

  it('says "within 3 days" when there is no forecast to date it', () => {
    const cells = fieldCells(4, 5, {
      ...cover(10),
      advisories: (row) => (row <= 2 ? { ndvi: 'Scout every 48 hrs for Blight' } : {}),
    });
    const input = inputOf(cells);
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.sentences).toContain('Start with checking the flagged zones within 3 days.');
  });

  it('says "this week" for a job that can wait to then', () => {
    const cells = fieldCells(4, 5, {
      ...cover(5),
      advisories: (row, col) =>
        row <= 1 && col >= 2 ? { ndre: 'Apply 15 lb/ac N to low zones' } : {},
    });
    const input = inputOf(cells);
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.sentences).toContain('Start with feeding this week.');
  });

  it('on a mostly bare field starts with checking the crop, never with a feed or a spray', () => {
    const cells = fieldCells(4, 5, {
      ndvi: () => 0.15,
      cpi: () => ({ Structural: 0.1 }),
      advisories: () => ({
        evi: 'Apply micronutrient foliar',
        ndre: 'Apply 15 lb/ac N to low zones',
      }),
    });
    const forecast = makeForecast({
      sprayWindows: [{ date: day(0), start_hour: 8, end_hour: 19 }],
    });
    const input = inputOf(cells, { forecast });
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.sentences).toContain('Start with checking how well the crop has come up today.');
    expect(line.sentences.join(' ')).not.toMatch(/feeding|spraying/);
  });

  it('says there is nothing urgent, with a re-check date, when the field is healthy', () => {
    const input = inputOf(fieldCells(4, 5));
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(line.sentences).toEqual([
      'Your field looks healthy: no weak crop cover found.',
      'Nothing urgent; keep walking the field and re-check on Tue 8 Dec.',
    ]);
  });

  it('sends a field that is not healthy but has no job to the flagged zones', () => {
    const input = inputOf(fieldCells(4, 5, cover(6)));
    const line = buildBottomLine(input, buildTodoPlan(input, NOW));
    expect(nth(line.sentences, 1)).toBe(
      'Nothing urgent; walk the flagged zones and re-check on Tue 8 Dec.',
    );
  });

  it('prints the re-check date it is given, so it matches the Next check box', () => {
    const input = inputOf(fieldCells(4, 5));
    const line = buildBottomLine(input, buildTodoPlan(input, NOW), '2026-12-10');
    expect(nth(line.sentences, 1)).toBe(
      'Nothing urgent; keep walking the field and re-check on Thu 10 Dec.',
    );
  });

  it('says "after the next clear satellite pass" when the next check has no date', () => {
    const input = inputOf(fieldCells(4, 5));
    const line = buildBottomLine(input, buildTodoPlan(input, NOW), null);
    expect(nth(line.sentences, 1)).toBe(
      'Nothing urgent; keep walking the field and re-check after the next clear satellite pass.',
    );
  });

  it('works out the same date as the Next check box when it is not given one', () => {
    // No picture date, no forecast: 7 days after the report.
    const input = { ...inputOf(fieldCells(4, 5)), generatedAt: new Date('2027-03-01T10:00:00Z') };
    expect(nth(buildBottomLine(input, EMPTY_PLAN).sentences, 1)).toContain(
      're-check on Mon 8 Mar.',
    );
  });

  it('prints the same re-check date as the Next check box for an old or cloudy picture', () => {
    const confidence = { level: 'Medium', line: '', limit: '' } as const;
    const old = inputOf(fieldCells(4, 5), { imagery: { optical_date: '2026-11-10' } });
    const noPicture = inputOf(fieldCells(4, 5, { withoutMetric: (_r, _c, m) => m === 'ndvi' }), {
      imagery: { optical_date: '2026-11-14' },
    });
    for (const input of [old, noPicture]) {
      const date = buildNextCheck(input, confidence, NOW).date;
      expect(date).not.toBeNull();
      const line = buildBottomLine(input, buildTodoPlan(input, NOW));
      expect(nth(line.sentences, line.sentences.length - 1)).toContain(dateLabel(date ?? ''));
    }
  });

  it('has sentences of fewer than 20 words and never names the other platform', () => {
    const cases = [
      inputOf(fieldCells(4, 5)),
      inputOf(fieldCells(4, 5, cover(4))),
      inputOf(fieldCells(4, 5, cover(10))),
      inputOf(fieldCells(4, 5, cover(18))),
      inputOf(fieldCells(4, 5, { cpi: () => ({ Environmental: 0.1 }) })),
      inputOf(fieldCells(4, 5, { withoutMetric: (_r, _c, m) => m === 'ndvi' })),
      inputOf([]),
    ];
    for (const input of cases) {
      for (const sentence of buildBottomLine(input, buildTodoPlan(input, NOW)).sentences) {
        expect(words(sentence)).toBeLessThan(20);
        expect(sentence.toLowerCase()).not.toContain('farmonaut');
      }
    }
  });
});
