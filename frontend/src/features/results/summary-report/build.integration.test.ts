import { describe, expect, it } from 'vitest';
import { buildSummaryModel } from './build';
import { HEALTHY, REQUEST, box, makeForecast, makeInput } from './satellite-test-support';

// No mocks: the satellite facts and the to-do, weather, bottom-line and next-check modules together.
describe('buildSummaryModel with the real modules', () => {
  it('builds a complete model for a realistic field with a forecast', () => {
    const input = makeInput({
      base: { ...HEALTHY, rsm: 0.45 },
      metrics: box(0, 2, 7, 9, { ndvi: 0.2, ndre: 0.1, rsm: 0.1 }),
      input: { forecast: makeForecast(), request: { ...REQUEST, index_mode: 'farmonaut' } },
    });
    const model = buildSummaryModel(input);

    // The satellite facts built here.
    expect(model.header.cropCategory).toBe('Cereals (C3, temperate)');
    expect(model.findings.map((f) => f.id)).toEqual(['vigour', 'vs_usual', 'water', 'chlorophyll']);
    expect(model.map.zones).toHaveLength(1);
    expect(model.map.zones[0]?.flags).toEqual(['Low crop cover ×', 'Dry ○', 'Low leaf health ×']);
    expect(model.methodNote).toContain('reads a little lower');

    // The parts from the other modules are at least well formed.
    expect(typeof model.bottomLine.statusLabel).toBe('string');
    expect(Array.isArray(model.doFirst)).toBe(true);
    expect(Array.isArray(model.thisWeek)).toBe(true);
    expect(typeof model.nextCheck.text).toBe('string');
    expect(model.weather.days).toBeInstanceOf(Array);
    expect(JSON.stringify(model)).not.toMatch(/farmonaut/i);
  });

  it('does not throw for a field with nothing in it', () => {
    expect(() =>
      buildSummaryModel({ cells: [], generatedAt: new Date('2024-02-16T09:30:00Z') }),
    ).not.toThrow();
  });
});
