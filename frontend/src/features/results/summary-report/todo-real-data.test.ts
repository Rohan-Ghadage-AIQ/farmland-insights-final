import { describe, expect, it } from 'vitest';
import type { TodoItem } from './model';
import { assertDefined, nth } from '../test-support';
import { buildTodoPlan, type TodoPlan } from './todo';
import {
  NOW,
  day,
  fieldCells,
  holdAdvice,
  inputOf,
  irrigationWindowAdvice,
  makeForecast,
  sprayAdvice,
  window,
} from './todo-test-support';

/**
 * Cases found by running the short report on real analysis data (a 108 ha field of 460 cells, a
 * 0.73 ha field of 4 cells, a cloudy pass). The fixtures are small versions of the same situations.
 */

const all = (plan: TodoPlan): TodoItem[] => [...plan.doFirst, ...plan.thisWeek];
const byCategory = (plan: TodoPlan, category: string): TodoItem | undefined =>
  all(plan).find((item) => item.category === category);
const must = (plan: TodoPlan, category: string): TodoItem => {
  const item = byCategory(plan, category);
  assertDefined(item, `no ${category} item in the plan`);
  return item;
};
const northEast = (row: number, col: number): boolean => row <= 1 && col >= 2;

describe('water and wet spots never contradict (real data: 71 of 83 wet cells were told to water)', () => {
  // 20 cells. Everyone is told "Increase watering cycles"; 4 cells in the north-west corner are wet.
  const wetCorner = (row: number, col: number): boolean => row === 0 && col <= 3;
  const cells = (wet: (row: number, col: number) => boolean = wetCorner) =>
    fieldCells(4, 5, {
      advisories: (row, col) => ({
        ndmi: 'Increase watering cycles',
        ...(wet(row, col) ? { rsm: 'Soil is wet; hold irrigation and check drainage' } : {}),
      }),
    });

  it('takes the wet cells out of the irrigation set and says so, with the item number', () => {
    const plan = buildTodoPlan(inputOf(cells()), NOW);
    const water = must(plan, 'irrigate');
    const wet = must(plan, 'drain');
    expect(water.cellCount).toBe(16);
    expect(water.totalCells).toBe(20);
    const number = all(plan).indexOf(wet) + 1;
    expect(water.action).toBe(
      `Water more often than now, except the wet spots (item ${String(number)})`,
    );
    expect(wet.cellCount).toBe(4);
  });

  it('tells where the wet spots are, and gives them at least "this week"', () => {
    const wet = must(buildTodoPlan(inputOf(cells()), NOW), 'drain');
    expect(wet.action).toBe('Hold irrigation and check drainage on the wet spots');
    expect(wet.where).toBe('about 1 in 5 of the field, all in the northern part');
    expect(wet.priority).toBe('medium');
    expect(wet.when).toBe('this_week');
    expect(wet.whenLabel).toBe('This week');
  });

  it('lifts a Low wet-spot item from "next 2 weeks" to "this week" while the rest is told to water', () => {
    const few = cells((row, col) => row === 0 && col <= 2); // 3 of 20 = 15%: Low priority
    const wet = must(buildTodoPlan(inputOf(few), NOW), 'drain');
    expect(wet.priority).toBe('low');
    expect(wet.when).toBe('this_week');
  });

  it('tells no cell both to water and to hold water', () => {
    const plan = buildTodoPlan(inputOf(cells()), NOW);
    expect(must(plan, 'irrigate').cellCount + must(plan, 'drain').cellCount).toBe(20);
  });

  it('keeps "next 2 weeks" for wet spots only when nothing is told to water', () => {
    const only = fieldCells(4, 5, {
      advisories: (row, col) =>
        row === 0 && col <= 2 ? { rsm: 'Soil is wet; hold irrigation and check drainage' } : {},
    });
    const wet = must(buildTodoPlan(inputOf(only), NOW), 'drain');
    expect(wet.action).toBe('Hold irrigation and check drainage');
    expect(wet.when).toBe('next_2_weeks');
  });

  it('drops the irrigation item when every cell told to water is wet', () => {
    const inside = fieldCells(4, 5, {
      advisories: (row, col) => ({
        ...(row === 0 && col <= 1 ? { ndmi: 'Increase watering cycles' } : {}),
        ...(wetCorner(row, col) ? { rsm: 'Soil is wet; hold irrigation and check drainage' } : {}),
      }),
    });
    const plan = buildTodoPlan(inputOf(inside), NOW);
    expect(byCategory(plan, 'irrigate')).toBeUndefined();
    expect(byCategory(plan, 'drain')?.action).toBe('Hold irrigation and check drainage');
  });

  it('merges into one hand check of the soil when the overlap is large (25% of the field or more)', () => {
    const big = (row: number, col: number): boolean => row * 5 + col < 6; // 6 of 20 = 30%
    const plan = buildTodoPlan(inputOf(cells(big)), NOW);
    expect(byCategory(plan, 'drain')).toBeUndefined();
    const merged = must(plan, 'irrigate');
    expect(merged.action).toBe(
      'Check soil moisture by hand (dig 15 cm) in the flagged zones before watering',
    );
    expect(merged.why).toBe('some readings say dry and others say wet');
  });

  it('does not add the exception while irrigation is on hold for rain', () => {
    const forecast = makeForecast({ advice: [holdAdvice([day(0), day(1)])] });
    const plan = buildTodoPlan(inputOf(cells(), { forecast }), NOW);
    expect(must(plan, 'irrigate').action).not.toMatch(/except/);
    expect(must(plan, 'drain').when).toBe('today');
  });

  it('puts the exception before the best irrigation day', () => {
    const forecast = makeForecast({ advice: [irrigationWindowAdvice([day(1)])] });
    const plan = buildTodoPlan(inputOf(cells(), { forecast }), NOW);
    expect(must(plan, 'irrigate').action).toMatch(
      /^Water more often than now, except the wet spots \(item \d\), best on Wed 2 Dec$/,
    );
  });
});

describe('a mostly bare field (real data: NDVI 0.22, 0% Good, yet the first job was a foliar spray)', () => {
  const advisories = {
    evi: 'Apply micronutrient foliar',
    ndre: 'VRA 20 lb/ac N to red zones',
    savi: 'Low canopy cover; check for bare soil or poor stand',
  };
  const bare = (badCount: number) =>
    fieldCells(4, 5, {
      ndvi: (row, col) => (row * 5 + col < badCount ? 0.15 : 0.55),
      advisories: () => advisories,
    });
  const forecast = makeForecast({
    advice: [irrigationWindowAdvice([day(1)]), sprayAdvice([day(0)])],
    sprayWindows: [window(day(0), 8, 19), window(day(1), 6, 12)],
  });

  it('puts the stand check first and today, ahead of a feed or a spray that was due today', () => {
    const plan = buildTodoPlan(inputOf(bare(11), { forecast }), NOW);
    const firstItem = nth(all(plan), 0);
    expect(firstItem.category).toBe('scout');
    expect(firstItem.action).toBe('Walk the field and check how well the crop has come up');
    expect(firstItem.when).toBe('today');
    expect(firstItem.whenLabel).toBe('Today');
    // Nothing else is "today": the spray window of today is skipped.
    expect(
      all(plan)
        .slice(1)
        .every((i) => i.when !== 'today'),
    ).toBe(true);
  });

  it('words a feed and a foliar spray "after you confirm the crop is there", and sprays from tomorrow', () => {
    const plan = buildTodoPlan(inputOf(bare(11), { forecast }), NOW);
    const feeds = all(plan).filter((i) => i.category === 'nutrient');
    expect(feeds).toHaveLength(2);
    for (const item of feeds) {
      expect(item.action).toMatch(/, after you confirm the crop is there$/);
      expect(item.when).not.toBe('today');
    }
    const spray = feeds.find((i) => i.id === 'todo-foliar');
    assertDefined(spray);
    expect(spray.action).toBe(
      'Apply micronutrient foliar spray, only on Wed 2 Dec between 06:00 and 12:00, after you confirm the crop is there',
    );
  });

  it('keeps the nitrogen and the foliar feed as two separate items (nitrogen is not lost in a merge)', () => {
    const plan = buildTodoPlan(inputOf(bare(11), { forecast }), NOW);
    const feeds = all(plan).filter((i) => i.category === 'nutrient');
    expect(feeds.map((i) => i.id).sort()).toEqual(['todo-foliar', 'todo-nutrient']);
    expect(
      feeds.some((i) => i.action.startsWith('Apply 22 kg/ha nitrogen only on the weak zones')),
    ).toBe(true);
  });

  it('covers the cells with Bad crop cover in the stand check', () => {
    const item = nth(all(buildTodoPlan(inputOf(bare(11)), NOW)), 0);
    expect(item.cellCount).toBeGreaterThanOrEqual(11);
    expect(item.priority).toBe('high');
  });

  it('is not a bare field below half Bad crop cover: no forced stand check, no "after you confirm"', () => {
    const plan = buildTodoPlan(inputOf(bare(9), { forecast }), NOW);
    expect(all(plan).some((i) => i.action.includes('after you confirm'))).toBe(false);
    expect(byCategory(plan, 'scout')?.when).not.toBe('today');
  });

  it('with no forecast still puts the stand check first', () => {
    const plan = buildTodoPlan(inputOf(bare(11)), NOW);
    expect(nth(all(plan), 0).category).toBe('scout');
    expect(nth(all(plan), 0).whenLabel).toBe('Today');
  });

  it('keeps a soil feed and a foliar spray apart on a healthy field, too', () => {
    const healthy = fieldCells(4, 5, {
      advisories: (row, col) => ({
        ...(row <= 1 ? { evi: 'Apply micronutrient foliar' } : {}),
        ...(northEast(row, col) ? { ndre: 'Apply 15 lb/ac N to low zones' } : {}),
      }),
    });
    const plan = buildTodoPlan(inputOf(healthy), NOW);
    expect(all(plan).filter((i) => i.category === 'nutrient')).toHaveLength(2);
    expect(all(plan).some((i) => i.action.includes('after you confirm'))).toBe(false);
  });
});

describe('wording found in the real reports', () => {
  it('says "Today", not "Within 3 days (by <today>)", when the date is today', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => (row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
    });
    const forecast = makeForecast({ advice: [irrigationWindowAdvice([day(0), day(1)])] });
    const item = must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'irrigate');
    expect(item.when).toBe('today');
    expect(item.whenLabel).toBe('Today');

    const spray = fieldCells(4, 5, {
      advisories: (row) => (row <= 1 ? { ndvi: 'Apply fungicide prophylactically' } : {}),
    });
    const sprayForecast = makeForecast({ sprayWindows: [window(day(0), 8, 19)] });
    const sprayItem = must(
      buildTodoPlan(inputOf(spray, { forecast: sprayForecast }), NOW),
      'spray',
    );
    expect(sprayItem.whenLabel).toBe('Today');
  });

  it('never prints "by <today>" in any label', () => {
    const cells = fieldCells(4, 5, {
      advisories: () => ({
        ndmi: 'Irrigate 25mm to rescue wilted zones',
        ndvi: 'Scout every 48 hrs for Blight',
      }),
    });
    const forecast = makeForecast({ advice: [irrigationWindowAdvice([day(0)])] });
    for (const item of all(buildTodoPlan(inputOf(cells, { forecast }), NOW))) {
      expect(item.whenLabel).not.toContain('by Tue 1 Dec');
    }
  });

  it('has the counts only in "where", once: tiny field of 4 cells', () => {
    const tiny = fieldCells(2, 2, {
      advisories: () => ({
        ndre: 'Apply sulfur to fix chlorophyll lag',
        ndmi: 'Irrigate 25mm to rescue wilted zones',
      }),
    });
    const plan = buildTodoPlan(inputOf(tiny), NOW);
    expect(all(plan).length).toBeGreaterThan(0);
    for (const item of all(plan)) {
      expect(item.where).toBe('whole field (all 4 cells)');
      expect(item.action).not.toMatch(/\d+ of \d+ cells/);
    }
  });

  it('says "scout for establishment issues" as a walk to see how well the crop came up', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) =>
        row <= 1 ? { dpsvi: 'Low SAR biomass signal; scout for establishment issues' } : {},
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'scout').action).toBe(
      'Walk the field and check how well the crop has come up',
    );
  });

  it('turns "Increase watering cycles" into plain words', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => (row <= 2 ? { ndmi: 'Increase watering cycles' } : {}),
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'irrigate').action).toBe(
      'Water more often than now',
    );
  });

  it('keeps quantities the advice does have', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => (row <= 2 ? { ndmi: 'Increase irrigation volume by 20%' } : {}),
    });
    expect(must(buildTodoPlan(inputOf(cells), NOW), 'irrigate').action).toBe(
      'Increase irrigation volume by 20%',
    );
  });

  it('irrigates after the spray hours on a spray day, never inside them', () => {
    const both = fieldCells(4, 5, {
      advisories: (row) =>
        row <= 2
          ? {
              ndmi: 'Irrigate 25mm to rescue wilted zones',
              ndvi: 'Apply fungicide prophylactically',
            }
          : {},
    });
    const early = makeForecast({
      advice: [irrigationWindowAdvice([day(1)])],
      sprayWindows: [window(day(1), 6, 12)],
    });
    expect(must(buildTodoPlan(inputOf(both, { forecast: early }), NOW), 'irrigate').action).toMatch(
      /; on the spray day, irrigate after 12:00$/,
    );
    const late = makeForecast({
      advice: [irrigationWindowAdvice([day(1)])],
      sprayWindows: [window(day(1), 14, 22)],
    });
    expect(must(buildTodoPlan(inputOf(both, { forecast: late }), NOW), 'irrigate').action).toMatch(
      /; on the spray day, irrigate on another day$/,
    );
  });

  it('explains a spray window that starts "from now"', () => {
    const cells = fieldCells(4, 5, {
      advisories: (row) => (row <= 1 ? { ndvi: 'Apply fungicide prophylactically' } : {}),
    });
    const forecast = makeForecast({
      sprayWindows: [window(day(0), 6, 19), window(day(1), 6, 19)],
    });
    expect(must(buildTodoPlan(inputOf(cells, { forecast }), NOW), 'spray').action).toContain(
      'between 10:00 and 19:00 (from now on)',
    );
    const tomorrow = makeForecast({ sprayWindows: [window(day(1), 6, 19)] });
    expect(
      must(buildTodoPlan(inputOf(cells, { forecast: tomorrow }), NOW), 'spray').action,
    ).not.toContain('from now');
  });
});
