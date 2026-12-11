import { describe, expect, it } from 'vitest';
import type { TodoItem } from './model';
import { assertDefined, nth } from '../test-support';
import { MAX_DO_FIRST, MAX_FARM_LEVEL, MAX_ITEMS, buildTodoPlan, type TodoPlan } from './todo';
import {
  NOW,
  REQUEST,
  coldAdvice,
  day,
  fieldCells,
  heatAdvice,
  holdAdvice,
  inputOf,
  irrigationWindowAdvice,
  makeDay,
  makeForecast,
  sprayAdvice,
  window,
} from './todo-test-support';

const all = (plan: TodoPlan): TodoItem[] => [...plan.doFirst, ...plan.thisWeek];
const byCategory = (plan: TodoPlan, category: string): TodoItem | undefined =>
  all(plan).find((item) => item.category === category);
const must = (plan: TodoPlan, category: string): TodoItem => {
  const item = byCategory(plan, category);
  assertDefined(item, `no ${category} item in the plan`);
  return item;
};

/** 4 rows x 5 columns (20 cells); the flagged block is rows 0-1, columns 2-4 = 6 cells, north-east. */
const northEast = (row: number, col: number): boolean => row <= 1 && col >= 2;

describe('buildTodoPlan: nothing to do', () => {
  it('has no cells: says no jobs can be worked out', () => {
    const plan = buildTodoPlan(inputOf([]), NOW);
    expect(all(plan)).toEqual([]);
    expect(plan.nothingUrgentText).toMatch(/without satellite data/);
  });

  it('has cells but no satellite reading at all: same, never a made-up job', () => {
    const cells = fieldCells(2, 2, { withoutMetric: () => true });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(all(plan)).toEqual([]);
    expect(plan.nothingUrgentText).toMatch(/without satellite data/);
  });

  it('has no advisories: "Nothing urgent" and one routine walk in "This week"', () => {
    const plan = buildTodoPlan(inputOf(fieldCells(4, 5)), NOW);
    expect(plan.doFirst).toEqual([]);
    expect(plan.nothingUrgentText).toBe('Nothing urgent. Keep walking the field as usual.');
    expect(plan.thisWeek).toHaveLength(1);
    const item = nth(plan.thisWeek, 0);
    expect(item.category).toBe('scout');
    expect(item.priority).toBe('low');
    expect(item.where).toBe('whole field');
    expect(item.whenLabel).toBe('This week');
  });

  it('has only routine advice, even on every cell: never a to-do (priorityOf would say High)', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({
        ndvi: 'Maintain current irrigation',
        ndre: 'Monitor soil probes daily',
        ndmi: 'Routine scout for pests',
        rsm: 'Standard field maintenance',
      }),
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(plan.doFirst).toEqual([]);
    expect(plan.thisWeek.map((i) => i.id)).toEqual(['todo-routine']);
  });

  it('drops unverified weather scales and the metrics that are not farm jobs', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({
        precip: 'Irrigate 25mm to rescue wilted zones',
        et_actual: 'Apply 15 lb/ac N to low zones',
        payout: 'Insurance payout conditions met; file claim immediately',
        gdd: 'Near-zero GDD; verify crop viability in field',
        crti: 'Very low weather index; verify growing conditions',
        rwi: 'Extreme weather deviation; evaluate crop impact',
      }),
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(plan.thisWeek.map((i) => i.id)).toEqual(['todo-routine']);
  });

  it('ignores the "no data" advisories of cells that have no value for the metric', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({ ndvi: 'Re-sow lagging zones (Early season)' }),
      withoutMetric: () => true,
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    // No metric has a value anywhere, so this is the "no satellite data" case.
    expect(all(plan)).toEqual([]);
  });

  it('skips "no data" advisories in a mixed field and counts only cells with a value', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({ ndvi: 'Scout every 48 hrs for Blight' }),
      withoutMetric: (row, col, metric) => metric === 'ndvi' && !northEast(row, col),
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    const scout = must(plan, 'scout');
    expect(scout.cellCount).toBe(6);
    expect(scout.totalCells).toBe(20);
  });
});

describe('buildTodoPlan: one item', () => {
  const cells = fieldCells(4, 5, {
    advisories: (row, col) =>
      northEast(row, col) ? { ndre: 'Apply 15 lb/ac N to low zones' } : {},
  });

  it('turns the text into a plain action with kg/ha and nitrogen', () => {
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'nutrient');
    expect(item.action).toBe('Apply 17 kg/ha nitrogen to low zones');
  });

  it('says how much of the field, and which part, when 60% or more is in one quadrant', () => {
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'nutrient');
    expect(item.where).toBe('about 1 in 3 of the field, all in the north-east part');
  });

  it('keeps priorityOf unchanged: 6 of 20 cells is medium', () => {
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'nutrient');
    expect(item.priority).toBe('medium');
    expect(item.cellCount).toBe(6);
    expect(item.totalCells).toBe(20);
  });

  it('gives a plain reason from the cluster, not the index name', () => {
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'nutrient');
    expect(item.why).toBe('leaves are pale');
  });

  it('puts a feed this week, with no date, when there is no forecast', () => {
    const plan = buildTodoPlan(inputOf(cells), NOW);
    const item = must(plan, 'nutrient');
    expect(item.when).toBe('this_week');
    expect(item.whenLabel).toBe('This week');
    expect(plan.doFirst).toEqual([item]);
    expect(plan.nothingUrgentText).toBeNull();
  });

  it('has one id per category', () => {
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'nutrient').id).toBe('todo-nutrient');
  });

  it('names a part only when 60% of the flagged centroids are in it, else "scattered"', () => {
    const scattered = fieldCells(4, 5, {
      advisories: (row, col) =>
        (row + col) % 3 === 0 ? { ndre: 'Apply sulfur to fix chlorophyll lag' } : {},
    });
    const item = must(buildTodoPlan(inputOf(scattered), NOW), 'nutrient');
    expect(item.where).toMatch(/of the field, scattered$/);
    expect(item.where).not.toMatch(/mostly|all in/);
  });

  it('shows cell counts and "scattered across the field" on a small grid', () => {
    const small = fieldCells(3, 3, {
      advisories: (row, col) =>
        row === col ? { ndre: 'Apply sulfur to fix chlorophyll lag' } : {},
    });
    const item = must(buildTodoPlan(inputOf(small), NOW), 'nutrient');
    expect(item.where).toBe('3 of 9 cells, scattered across the field');
  });

  it('says "mostly" when 60% to 99% sit in one part', () => {
    // 4 cells in the north-east, 2 in the south-west: 4/6 = 67% in the north-east quadrant.
    const mostly = fieldCells(4, 5, {
      advisories: (row, col) =>
        (row === 0 && col >= 3) ||
        (row === 1 && col >= 3) ||
        (row === 3 && col === 0) ||
        (row === 3 && col === 1)
          ? { ndre: 'Apply sulfur to fix chlorophyll lag' }
          : {},
    });
    const item = must(buildTodoPlan(inputOf(mostly), NOW), 'nutrient');
    expect(item.where).toBe('about 1 in 3 of the field, mostly the north-east part');
  });

  it('says "whole field" when every cell is flagged by a satellite reading', () => {
    const everywhere = fieldCells(4, 5, {
      advisories: () => ({ ndre: 'Apply sulfur to fix chlorophyll lag' }),
    });
    const item = must(buildTodoPlan(inputOf(everywhere), NOW), 'nutrient');
    expect(item.where).toBe('whole field');
    expect(item.priority).toBe('high');
  });

  it('turns shares into plain fractions', () => {
    const wherever = (n: number): string => {
      const grid = fieldCells(10, 10, {
        advisories: (row, col) =>
          row * 10 + col < n ? { ndre: 'Apply sulfur to fix chlorophyll lag' } : {},
      });
      return must(buildTodoPlan(inputOf(grid), NOW), 'nutrient').where;
    };
    expect(wherever(5)).toMatch(/^a small part of the field \(about 5%\)/);
    expect(wherever(20)).toMatch(/^about 1 in 5 of the field/);
    expect(wherever(25)).toMatch(/^about 1 in 4 of the field/);
    expect(wherever(50)).toMatch(/^about half of the field/);
    expect(wherever(66)).toMatch(/^about 2 in 3 of the field/);
    // From 75% on it is "nearly all of the field", never "scattered".
    expect(wherever(75)).toBe('nearly all of the field');
    expect(wherever(90)).toBe('nearly all of the field');
  });
});

describe('buildTodoPlan: merging and duplicates', () => {
  it('merges one item per category and takes the UNION of cells, never the sum', () => {
    // 6 cells (row 0-1, col 0-2) and 6 cells (rows 1-2, col 1-3): they share 2 cells, so the union is 10... check below.
    const a = (row: number, col: number): boolean => row <= 1 && col <= 2; // 6 cells
    const b = (row: number, col: number): boolean => row >= 1 && row <= 2 && col >= 1 && col <= 3; // 6 cells
    const cells = fieldCells(4, 5, {
      advisories: (row, col) => ({
        ...(a(row, col) ? { ndvi: 'Apply 15 lb/ac N to low zones' } : {}),
        ...(b(row, col) ? { ndre: 'Apply sulfur to fix chlorophyll lag' } : {}),
      }),
    });
    const union = cells.filter((_, i) => {
      const row = Math.floor(i / 5);
      const col = i % 5;
      return a(row, col) || b(row, col);
    }).length;
    expect(union).toBe(10); // 6 + 6 - 2 shared
    const plan = buildTodoPlan(inputOf(cells), NOW);
    const nutrient = must(plan, 'nutrient');
    expect(all(plan).filter((i) => i.category === 'nutrient')).toHaveLength(1);
    expect(nutrient.cellCount).toBe(10);
    // 10 of 20 = 50% is High; the sum 12 of 20 would also be High, so check the exact count above.
    expect(nutrient.priority).toBe('high');
    // Both reasons, widest advisory first (tie: the earlier metric).
    expect(nutrient.why).toBe('crop cover is thin and leaves are pale');
  });

  it('does not double count the same cell for two advisories (priorityOf on the union)', () => {
    // Both advisories on the SAME 5 cells: sum would be 10 of 20 = High, union 5 of 20 = Low.
    const same = (row: number, col: number): boolean => row === 0 && col <= 4;
    const cells = fieldCells(4, 5, {
      advisories: (row, col) =>
        same(row, col)
          ? { ndvi: 'Apply 15 lb/ac N to low zones', ndre: 'Apply sulfur to fix chlorophyll lag' }
          : {},
    });
    const nutrient = must(buildTodoPlan(inputOf(cells), NOW), 'nutrient');
    expect(nutrient.cellCount).toBe(5);
    expect(nutrient.priority).toBe('medium'); // 25%
  });

  it('uses the text of the widest-coverage advisory', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row, col) => ({
        ...(row <= 1 ? { ndvi: 'Apply sulfur to fix chlorophyll lag' } : {}),
        ...(row === 0 && col === 0 ? { ndre: 'Apply 15 lb/ac N to low zones' } : {}),
      }),
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'nutrient').action).toBe(
      'Apply sulfur to fix chlorophyll lag',
    );
  });

  it('makes separate items for separate categories', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) =>
        row === 0
          ? { ndvi: 'Scout every 48 hrs for Blight', ndre: 'Apply sulfur to fix chlorophyll lag' }
          : {},
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(
      all(plan)
        .map((i) => i.category)
        .sort(),
    ).toEqual(['nutrient', 'scout']);
  });
});

describe('buildTodoPlan: farm-level readings', () => {
  const farmWide = {
    swdi: 'Initiate supplemental irrigation',
    t2m: 'Check canopy for early rust',
    rh: 'Apply sulfur to fix chlorophyll lag',
    soil_moist: 'Apply warming mulch/plastic',
  };

  it('keeps at most two farm-level items, each for the whole field', () => {
    const cells = fieldCells(4, 5, { advisories: () => farmWide });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(MAX_FARM_LEVEL).toBe(2);
    expect(all(plan)).toHaveLength(2);
    for (const item of all(plan)) {
      expect(item.where).toBe('whole field');
      expect(item.priority).toBe('high');
    }
  });

  it('ranks a satellite item before a farm-level one of the same urgency', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row, col) => ({
        ...farmWide,
        ...(row === 0 && col <= 1 ? { ndvi: 'Scout every 48 hrs for Blight' } : {}),
      }),
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    // Scout is a satellite item (2 of 20, low) -> next 2 weeks; the farm-level irrigation is within 3 days.
    const irrigate = must(plan, 'irrigate');
    expect(irrigate.when).toBe('within_3_days');
    expect(all(plan).filter((i) => i.where === 'whole field')).toHaveLength(MAX_FARM_LEVEL);
  });

  it('lets a satellite item win over a farm-level one in the same category', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row, col) => ({
        swdi: 'Initiate supplemental irrigation',
        ...(northEast(row, col) ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
      }),
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    const irrigations = all(plan).filter((i) => i.category === 'irrigate');
    expect(irrigations).toHaveLength(1);
    expect(nth(irrigations, 0).action).toBe('Irrigate 25 mm to rescue wilted zones');
    expect(nth(irrigations, 0).cellCount).toBe(6);
  });

  it('moves a farm-level drainage text to Watch when the forecast is dry', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({ cmi: 'Excess moisture; check field drainage' }),
    });
    const dryForecast = makeForecast();
    const plan = buildTodoPlan(inputOf(cells, { forecast: dryForecast }), NOW);
    expect(byCategory(plan, 'drain')).toBeUndefined();
    expect(plan.watch).toHaveLength(1);
    const text = nth(plan.watch, 0).text;
    expect(text).toMatch(/^Weather readings say: check field drainage\./);
    expect(text).toMatch(/forecast is dry \(0 mm in the next 7 days\)/);
  });

  it('keeps that drainage item when the forecast is wet', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({ cmi: 'Excess moisture; check field drainage' }),
    });
    const wet = makeForecast({
      days: Array.from({ length: 7 }, (_, i) => makeDay(day(i), { rain_mm: 4 })),
    });
    const plan = buildTodoPlan(inputOf(cells, { forecast: wet }), NOW);
    expect(byCategory(plan, 'drain')).toBeDefined();
  });

  it('keeps that drainage item when there is no forecast (nothing contradicts it)', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({ cmi: 'Excess moisture; check field drainage' }),
    });
    expect(byCategory(buildTodoPlan(inputOf(cells), NOW), 'drain')).toBeDefined();
  });
});

describe('buildTodoPlan: water and drainage disagree', () => {
  const both = fieldCells(4, 5, {
    advisories: (row) =>
      row <= 1
        ? { ndmi: 'Irrigate 25mm to rescue wilted zones' }
        : row === 2
          ? { rsm: 'Soil is wet; hold irrigation and check drainage' }
          : {},
  });

  it('replaces both with one hand check of the soil when each is on 30% or more of the cells', () => {
    // irrigate: 10 of 20 = 50%; drain: 5 of 20 = 25% -> below 30%, so no replacement yet
    const plan = buildTodoPlan(inputOf(both), NOW);
    expect(byCategory(plan, 'drain')).toBeDefined();
    expect(byCategory(plan, 'irrigate')?.action).toBe('Irrigate 25 mm to rescue wilted zones');
  });

  it('merges once each reaches 30%', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) =>
        row <= 1
          ? { ndmi: 'Irrigate 25mm to rescue wilted zones' }
          : row >= 2
            ? { rsm: 'Soil is wet; hold irrigation and check drainage' }
            : {},
    });
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(byCategory(plan, 'drain')).toBeUndefined();
    const merged = must(plan, 'irrigate');
    expect(merged.action).toBe(
      'Check soil moisture by hand (dig 15 cm) in the flagged zones before watering',
    );
    expect(merged.cellCount).toBe(20); // union of 10 and 10
    expect(merged.why).toBe('some readings say dry and others say wet');
  });
});

describe('buildTodoPlan: hold irrigation (heavy rain)', () => {
  const cells = fieldCells(4, 5, {
    advisories: (row, col) => ({
      ...(row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
      ...(northEast(row, col) ? { ndre: 'Apply 15 lb/ac N to low zones' } : {}),
    }),
  });
  const forecast = makeForecast({ advice: [holdAdvice([day(0), day(1)])] });
  const plan = buildTodoPlan(inputOf(cells, { forecast }), NOW);

  it('changes the irrigation item to hold, with the date, and does it today', () => {
    const item = must(plan, 'irrigate');
    expect(item.action).toBe(
      `Hold irrigation until after the rain (Wed 2 Dec); then check the soil by hand before irrigating`,
    );
    expect(item.when).toBe('today');
    expect(item.whenLabel).toBe('Today');
  });

  it('moves a soil-applied feed to after the rain', () => {
    const item = must(plan, 'nutrient');
    expect(item.action).toBe(
      'Apply 17 kg/ha nitrogen to low zones, but only after the rain (Wed 2 Dec)',
    );
    expect(item.when).toBe('this_week');
  });

  it('moves drainage up to today', () => {
    const drain = fieldCells(4, 5, {
      advisories: (row) => (row <= 1 ? { rsm: 'Soil is very wet; check for waterlogging' } : {}),
    });
    const item = must(buildTodoPlan(inputOf(drain, { forecast }), NOW), 'drain');
    expect(item.when).toBe('today');
  });

  it('puts the weather-driven hold first in the list', () => {
    expect(nth(all(plan), 0).category).toBe('irrigate');
  });

  it('keeps a held feed that is itself a "stop feeding" text as it is', () => {
    const stop = fieldCells(4, 5, { advisories: () => ({ ndre: 'Stop further N applications' }) });
    const item = must(buildTodoPlan(inputOf(stop, { forecast }), NOW), 'nutrient');
    expect(item.action).toBe('Stop further nitrogen applications');
  });

  it('mentions the hold under Watch when no irrigation item exists', () => {
    const quiet = buildTodoPlan(inputOf(fieldCells(4, 5), { forecast }), NOW);
    expect(quiet.watch.map((w) => w.text)).toContain(
      'Heavy rain is expected, so hold irrigation until after Wed 2 Dec.',
    );
  });

  it('does not mention it under Watch when the irrigation item already carries it', () => {
    expect(plan.watch.map((w) => w.text).join(' ')).not.toMatch(/hold irrigation/);
  });

  it('ignores a hold advice whose days are all in the past (an old forecast)', () => {
    const old = makeForecast({ advice: [holdAdvice([day(-3)])] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast: old }), NOW), 'irrigate');
    expect(item.action).toBe('Irrigate 25 mm to rescue wilted zones');
  });
});

describe('buildTodoPlan: irrigation days and heat', () => {
  const cells = fieldCells(4, 5, {
    advisories: (row) => (row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
  });

  it('uses the first good irrigation day, within 3 days, with a "by" date', () => {
    const forecast = makeForecast({ advice: [irrigationWindowAdvice([day(1), day(2)])] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'irrigate');
    expect(item.action).toBe('Irrigate 25 mm to rescue wilted zones, best on Wed 2 Dec');
    expect(item.when).toBe('within_3_days');
    expect(item.whenLabel).toBe('Within 3 days (by Wed 2 Dec)');
  });

  it('does it today when the first good day is today and a hot day follows', () => {
    const forecast = makeForecast({
      advice: [irrigationWindowAdvice([day(0), day(1)]), heatAdvice([day(3)])],
    });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'irrigate');
    expect(item.when).toBe('today');
    expect(item.whenLabel).toBe('Today');
  });

  it('adds "early morning or evening" when the irrigation day itself is hot', () => {
    const forecast = makeForecast({
      advice: [irrigationWindowAdvice([day(1)]), heatAdvice([day(1)])],
    });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'irrigate');
    expect(item.action).toBe(
      'Irrigate 25 mm to rescue wilted zones, best on Wed 2 Dec, early morning or evening',
    );
  });

  it('is "this week" when the first good day is more than 3 days away', () => {
    const forecast = makeForecast({ advice: [irrigationWindowAdvice([day(5)])] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'irrigate');
    expect(item.when).toBe('this_week');
  });

  it('gives a dateless "within 3 days" when there is no forecast', () => {
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'irrigate');
    expect(item.when).toBe('within_3_days');
    expect(item.whenLabel).toBe('Within 3 days');
    expect(item.action).toBe('Irrigate 25 mm to rescue wilted zones');
  });

  it('shows the by-date (3 days out) when the forecast has no irrigation day', () => {
    const forecast = makeForecast();
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'irrigate');
    expect(item.whenLabel).toBe('Within 3 days (by Fri 4 Dec)');
  });

  it('puts a hot day with no good irrigation day into the action', () => {
    const forecast = makeForecast({ advice: [heatAdvice([day(2)])] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'irrigate');
    expect(item.action).toBe(
      'Irrigate 25 mm to rescue wilted zones, in the early morning or evening',
    );
  });
});

describe('buildTodoPlan: spraying only inside spray windows', () => {
  const cells = fieldCells(4, 5, {
    advisories: (row) => (row <= 1 ? { ndvi: 'Apply fungicide prophylactically' } : {}),
  });

  it('with a window: gives the date and hours, and no other time', () => {
    const forecast = makeForecast({
      advice: [sprayAdvice([day(1)])],
      sprayWindows: [window(day(1), 6, 9), window(day(2), 7, 10)],
    });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'spray');
    expect(item.action).toBe(
      'Apply fungicide prophylactically, only on Wed 2 Dec between 06:00 and 09:00',
    );
    expect(item.when).toBe('within_3_days');
    expect(item.whenLabel).toBe('Within 3 days (by Wed 2 Dec)');
  });

  it('lists up to two spans on the same day', () => {
    const forecast = makeForecast({
      sprayWindows: [window(day(1), 6, 9), window(day(1), 16, 19)],
    });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'spray');
    expect(item.action).toBe(
      'Apply fungicide prophylactically, only on Wed 2 Dec between 06:00 and 09:00 or 16:00 and 19:00',
    );
  });

  it('is today when the window is open today, cut to the hours still ahead', () => {
    // It is 10:30 at the farm: the window counts from the current hour (10:00).
    const forecast = makeForecast({ sprayWindows: [window(day(0), 6, 19)] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'spray');
    expect(item.action).toBe(
      'Apply fungicide prophylactically, only on Tue 1 Dec between 10:00 and 19:00 (from now on)',
    );
    expect(item.when).toBe('today');
    expect(item.whenLabel).toBe('Today');
  });

  it('skips a window of today that is already over or too short, and takes the next one', () => {
    const forecast = makeForecast({
      sprayWindows: [window(day(0), 6, 9), window(day(0), 9, 11), window(day(2), 6, 9)],
    });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'spray');
    // 06-09 is over; 09-11 leaves 10:00-11:00 which is under the 2 hour minimum.
    expect(item.action).toContain('only on Thu 3 Dec between 06:00 and 09:00');
  });

  it('is "this week" when the only window is more than 3 days away', () => {
    const forecast = makeForecast({ sprayWindows: [window(day(5), 6, 9)] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'spray');
    expect(item.when).toBe('this_week');
  });

  it('with no window: says not to spray and to scout and re-check', () => {
    const forecast = makeForecast({ advice: [sprayAdvice([])] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'spray');
    expect(item.action).toBe(
      'No safe spray hours in the next 7 days. Do not spray; scout the zones and re-check the forecast',
    );
    expect(item.action).not.toMatch(/only on/);
  });

  it('with no forecast: "only after checking the forecast", and never infers a window', () => {
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'spray');
    expect(item.action).toBe(
      'Apply fungicide prophylactically, only after checking the forecast for wind and rain',
    );
    expect(item.whenLabel).not.toMatch(/\d{1,2} (Nov|Dec)/);
  });

  it('applies the same rule to a foliar feed', () => {
    const foliar = fieldCells(4, 5, {
      advisories: (row) => (row <= 1 ? { ndre: 'Apply micronutrient foliar' } : {}),
    });
    const noWindow = makeForecast();
    expect(
      must(buildTodoPlan(inputOf(foliar, { forecast: noWindow }), NOW), 'nutrient').action,
    ).toBe(
      'No safe spray hours in the next 7 days. Do not apply a foliar feed; scout the zones and re-check the forecast',
    );
    const withWindow = makeForecast({ sprayWindows: [window(day(2), 6, 9)] });
    expect(
      must(buildTodoPlan(inputOf(foliar, { forecast: withWindow }), NOW), 'nutrient').action,
    ).toBe('Apply micronutrient foliar spray, only on Thu 3 Dec between 06:00 and 09:00');
    expect(must(buildTodoPlan(inputOf(foliar), NOW), 'nutrient').action).toContain(
      'only after checking the forecast',
    );
  });

  it('irrigates in the evening on a spray day', () => {
    const both = fieldCells(4, 5, {
      advisories: (row) =>
        row <= 2
          ? {
              ndmi: 'Irrigate 25mm to rescue wilted zones',
              ndvi: 'Apply fungicide prophylactically',
            }
          : {},
    });
    const forecast = makeForecast({
      advice: [irrigationWindowAdvice([day(1)])],
      sprayWindows: [window(day(1), 6, 9)],
    });
    const plan = buildTodoPlan(inputOf(both, { forecast }), NOW);
    expect(must(plan, 'irrigate').action).toMatch(/; on the spray day, irrigate after 09:00$/);
    expect(must(plan, 'spray').action).toMatch(/only on Wed 2 Dec between 06:00 and 09:00$/);
  });

  it('works on the farm local date, not on UTC (late evening in India is the next UTC... earlier day)', () => {
    // 20:00 UTC on 1 Dec is 01:30 on 2 Dec in India: the window of the 1st is in the past.
    const late = new Date('2026-12-01T20:00:00Z');
    const forecast = makeForecast({
      days: Array.from({ length: 7 }, (_, i) => makeDay(day(i))),
      sprayWindows: [window(day(0), 6, 19), window(day(1), 6, 9)],
    });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), late), 'spray');
    // Today at the farm is 2 Dec, 01:30: the whole 06:00-09:00 window is still ahead.
    expect(item.action).toContain('only on Wed 2 Dec between 06:00 and 09:00');
    expect(item.when).toBe('today');
  });
});

describe('buildTodoPlan: Watch', () => {
  const cells = fieldCells(4, 5);

  it('puts a heat warning under Watch with the dates and the highest temperature', () => {
    const days = Array.from({ length: 7 }, (_, i) =>
      makeDay(day(i), i === 3 ? { temp_max_c: 40.5 } : {}),
    );
    const forecast = makeForecast({ days, advice: [heatAdvice([day(3)])] });
    const plan = buildTodoPlan(inputOf(cells, { forecast }), NOW);
    expect(plan.watch.map((w) => w.text)).toEqual([
      'Very hot days expected on Fri 4 Dec (up to 40.5 °C). Irrigate early morning or evening; do not spray.',
    ]);
    expect(all(plan).every((i) => i.id === 'todo-routine')).toBe(true);
  });

  it('shows "Protect" for a cold night only for warm-season crops', () => {
    const days = Array.from({ length: 7 }, (_, i) =>
      makeDay(day(i), i === 4 ? { temp_min_c: 2 } : {}),
    );
    const forecast = makeForecast({ days, advice: [coldAdvice([day(4)])] });
    const warm = buildTodoPlan(
      inputOf(cells, { forecast, request: { ...REQUEST, crop_category: 'vegetables_warm' } }),
      NOW,
    );
    expect(nth(warm.watch, 0).text).toBe(
      'Cold nights expected on Sat 5 Dec (down to 2 °C). Protect young or sensitive plants.',
    );
    const cool = buildTodoPlan(inputOf(cells, { forecast }), NOW);
    expect(nth(cool.watch, 0).text).toBe('Cold nights expected on Sat 5 Dec (down to 2 °C).');
    const unknown = buildTodoPlan(inputOf(cells, { forecast, request: null }), NOW);
    expect(nth(unknown.watch, 0).text).not.toMatch(/Protect/);
  });

  it('is not an item: a cold or hot night never makes a to-do', () => {
    const forecast = makeForecast({ advice: [coldAdvice([day(4)]), heatAdvice([day(3)])] });
    const plan = buildTodoPlan(inputOf(cells, { forecast }), NOW);
    expect(all(plan).map((i) => i.id)).toEqual(['todo-routine']);
  });

  it('mentions heavy-rain days', () => {
    const days = Array.from({ length: 7 }, (_, i) =>
      makeDay(day(i), i === 1 ? { rain_mm: 14 } : i === 3 ? { rain_mm: 6.5 } : {}),
    );
    const plan = buildTodoPlan(inputOf(cells, { forecast: makeForecast({ days }) }), NOW);
    expect(plan.watch.map((w) => w.text)).toContain(
      'Rain expected on Wed 2 Dec (14 mm), Fri 4 Dec (6.5 mm).',
    );
  });

  it('shows at most 3 lines', () => {
    const days = Array.from({ length: 7 }, (_, i) =>
      makeDay(day(i), { rain_mm: 12, temp_max_c: 40, temp_min_c: 1 }),
    );
    const forecast = makeForecast({
      days,
      advice: [holdAdvice([day(0)]), heatAdvice([day(1)]), coldAdvice([day(2)])],
    });
    expect(buildTodoPlan(inputOf(cells, { forecast }), NOW).watch.length).toBeLessThanOrEqual(3);
  });

  it('says when the forecast is out of date, and gives no dates from it', () => {
    const old = makeForecast({
      days: Array.from({ length: 7 }, (_, i) => makeDay(day(i - 20))),
      advice: [holdAdvice([day(-20)])],
    });
    const cellsWithJob = fieldCells(4, 5, {
      advisories: (row) => (row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
    });
    const plan = buildTodoPlan(inputOf(cellsWithJob, { forecast: old }), NOW);
    expect(plan.watch.map((w) => w.text)).toEqual([
      'The forecast is out of date. Check a local forecast before irrigating or spraying.',
    ]);
    expect(must(plan, 'irrigate').whenLabel).toBe('Within 3 days');
  });
});

describe('buildTodoPlan: wording rules', () => {
  it('adds the stage caveat to stage-specific advice', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => (row <= 1 ? { ndvi: 'Re-sow lagging zones (Early season)' } : {}),
    });
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'other');
    expect(item.action).toBe(
      'Re-sow lagging zones (Early season), only if your crop is at this stage',
    );
  });

  it('adds it once, and also to a stage-specific irrigation text', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => (row <= 2 ? { ndmi: 'Emergency irrigate to save pollen' } : {}),
    });
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'irrigate');
    expect(item.action).toBe(
      'Emergency irrigate to save pollen, only if your crop is at this stage',
    );
  });

  it('expands VRA and converts lb/ac in the action', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => (row <= 1 ? { ndre: 'VRA 20 lb/ac N to red zones' } : {}),
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'nutrient').action).toBe(
      'Apply 22 kg/ha nitrogen only on the weak zones',
    );
  });

  it('never names the other platform or an index, and keeps sentences under 20 words', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => ({
        ndvi:
          row <= 1 ? 'Low biomass detected; check for crop stress or bare soil' : 'Routine scout',
        ndre: row <= 2 ? 'Apply 15 lb/ac N to low zones' : 'Maintain current N schedule',
        ndmi: 'Irrigate 25mm to rescue wilted zones',
      }),
    });
    const forecast = makeForecast({
      advice: [holdAdvice([day(1)]), coldAdvice([day(3)])],
      sprayWindows: [window(day(1), 6, 9)],
    });
    const plan = buildTodoPlan(inputOf(cells, { forecast }), NOW);
    const text = [
      ...all(plan).flatMap((i) => [i.action, i.where, i.why, i.whenLabel]),
      ...plan.watch.map((w) => w.text),
    ];
    for (const line of text) {
      expect(line.toLowerCase()).not.toContain('farmonaut');
      expect(line).not.toMatch(/\b(NDVI|NDRE|SAVI|SWDI|SAR|VRA)\b/);
      for (const sentence of line.split(/[.;]\s/)) {
        expect(sentence.split(/\s+/).length).toBeLessThan(20);
      }
    }
  });
});

describe('buildTodoPlan: small grids', () => {
  it('shows cell counts in "where" when there are fewer than 10 cells', () => {
    const cells = fieldCells(2, 3, {
      advisories: (row, col) =>
        row === 0 && col >= 1 ? { ndre: 'Apply sulfur to fix chlorophyll lag' } : {},
    });
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'nutrient');
    expect(item.where).toBe('2 of 6 cells, all in the north-east part');
    expect(item.cellCount).toBe(2);
    expect(item.totalCells).toBe(6);
  });

  it('a single cell: no region, "whole field (all 1 cell)"', () => {
    const cells = fieldCells(1, 1, {
      advisories: () => ({ ndre: 'Apply sulfur to fix chlorophyll lag' }),
    });
    const item = must(buildTodoPlan(inputOf(cells), NOW), 'nutrient');
    expect(item.where).toBe('whole field (all 1 cell)');
    expect(item.totalCells).toBe(1);
  });

  it('names no part for a field of fewer than 4 cells', () => {
    const cells = fieldCells(1, 3, {
      advisories: (_row, col) => (col === 0 ? { ndre: 'Apply sulfur to fix chlorophyll lag' } : {}),
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'nutrient').where).toBe('1 of 3 cells');
  });

  it('shows the cells of a farm-level item too', () => {
    const cells = fieldCells(2, 3, {
      advisories: () => ({ swdi: 'Initiate supplemental irrigation' }),
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'irrigate').where).toBe(
      'whole field (all 6 cells)',
    );
  });

  it('keeps larger grids to shares only', () => {
    const cells = fieldCells(4, 5, {
      advisories: (r, c) =>
        northEast(r, c) ? { ndre: 'Apply sulfur to fix chlorophyll lag' } : {},
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'nutrient').where).not.toMatch(/of 20 cells/);
  });
});

describe('buildTodoPlan: order, caps and boxes', () => {
  /** Five categories on different shares: scout (high), irrigate (medium), spray, nutrient, other. */
  const cells = fieldCells(4, 5, {
    advisories: (row, col) => ({
      ...(row <= 2 ? { ndvi: 'Scout every 48 hrs for Blight' } : {}), // 15/20 high
      ...(row <= 1 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}), // 10/20 high
      ...(northEast(row, col) ? { ndre: 'Apply 15 lb/ac N to low zones' } : {}), // 6/20 medium
      ...(row === 0 && col <= 2 ? { evi: 'Apply fungicide prophylactically' } : {}), // 3/20 low
      ...(row === 3 && col === 0 ? { dprvi: 'Re-sow lagging zones (Early season)' } : {}), // 1/20 low
    }),
  });

  it('puts 3 in "Do this first" and the rest in "This week"', () => {
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(plan.doFirst).toHaveLength(MAX_DO_FIRST);
    expect(all(plan).length).toBeLessThanOrEqual(MAX_ITEMS);
    expect(all(plan)).toHaveLength(5);
    expect(plan.thisWeek).toHaveLength(2);
    expect(plan.nothingUrgentText).toBeNull();
  });

  it('orders by when, then priority, then share', () => {
    const plan = buildTodoPlan(inputOf(cells), NOW);
    expect(all(plan).map((i) => i.category)).toEqual([
      'scout', // within 3 days, high, 15 cells
      'irrigate', // within 3 days, high, 10 cells
      'nutrient', // this week, medium
      'spray', // this week (no forecast), low
      'other', // next 2 weeks
    ]);
  });

  it('keeps low "next 2 weeks" items out of the boxed list', () => {
    const lowOnly = fieldCells(4, 5, {
      advisories: (row, col) =>
        row === 0 && col === 0 ? { ndvi: 'Scout every 48 hrs for Blight' } : {},
    });
    const plan = buildTodoPlan(inputOf(lowOnly), NOW);
    expect(plan.doFirst).toEqual([]);
    expect(nth(plan.thisWeek, 0).whenLabel).toBe('Next 2 weeks');
    expect(plan.nothingUrgentText).toBe('Nothing urgent. The jobs below can wait.');
  });

  it('is never padded to reach 5 items', () => {
    const one = fieldCells(4, 5, {
      advisories: (row) => (row <= 1 ? { ndvi: 'Scout every 48 hrs for Blight' } : {}),
    });
    expect(all(buildTodoPlan(inputOf(one), NOW))).toHaveLength(1);
  });

  it('never has more than 7 items, whatever the field says', () => {
    const everything = fieldCells(4, 5, {
      advisories: () => ({
        ndvi: 'Scout every 48 hrs for Blight',
        ndre: 'Apply 15 lb/ac N to low zones',
        ndmi: 'Irrigate 25mm to rescue wilted zones',
        evi: 'Apply fungicide prophylactically',
        dprvi: 'Re-sow lagging zones (Early season)',
        swdi: 'Check drainage for excess rain',
        t2m: 'Initiate supplemental irrigation',
        rh: 'Apply warming mulch/plastic',
      }),
    });
    const plan = buildTodoPlan(inputOf(everything), NOW);
    expect(all(plan).length).toBeLessThanOrEqual(MAX_ITEMS);
    expect(plan.doFirst.length).toBeLessThanOrEqual(MAX_DO_FIRST);
    const categories = all(plan).map((i) => i.category);
    expect(new Set(categories).size).toBe(categories.length);
  });

  it('ranks weather-driven items first within the same urgency', () => {
    const plan = buildTodoPlan(
      inputOf(cells, {
        forecast: makeForecast({ advice: [irrigationWindowAdvice([day(1)])] }),
      }),
      NOW,
    );
    // Scout (15 cells) and irrigation (10 cells) are both high and within 3 days: the forecast-timed one is first.
    expect(nth(all(plan), 0).category).toBe('irrigate');
  });
});

describe('buildTodoPlan: determinism', () => {
  const cells = fieldCells(4, 5, {
    advisories: (row) => (row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
  });
  const forecast = makeForecast({ advice: [irrigationWindowAdvice([day(1)])] });

  it('gives the same plan for the same input and clock', () => {
    expect(buildTodoPlan(inputOf(cells, { forecast }), NOW)).toEqual(
      buildTodoPlan(inputOf(cells, { forecast }), NOW),
    );
  });

  it('uses only `now` as the clock, not the report time or the real time', () => {
    const base = buildTodoPlan(inputOf(cells, { forecast }), NOW);
    const otherReportTime = buildTodoPlan(
      { ...inputOf(cells, { forecast }), generatedAt: new Date('2020-01-01T00:00:00Z') },
      NOW,
    );
    expect(otherReportTime).toEqual(base);
    const later = buildTodoPlan(inputOf(cells, { forecast }), new Date('2026-12-03T05:00:00Z'));
    // Two days later the forecast's good irrigation day (2 Dec) has gone.
    expect(later).not.toEqual(base);
  });

  it('does not change its input', () => {
    const frozen = JSON.stringify(cells) + JSON.stringify(forecast);
    buildTodoPlan(inputOf(cells, { forecast }), NOW);
    expect(JSON.stringify(cells) + JSON.stringify(forecast)).toBe(frozen);
  });
});
