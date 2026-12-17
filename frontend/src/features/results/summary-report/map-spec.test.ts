import { describe, expect, it } from 'vitest';
import { nth } from '../test-support';
import { createFieldContext } from './field-data';
import { buildMapSpec } from './map-spec';
import { buildZones } from './zones';
import { HEALTHY, box, layers, makeInput } from './satellite-test-support';

type Options = Parameters<typeof makeInput>[0];

function mapOf(options: Options = {}) {
  const ctx = createFieldContext(makeInput(options));
  return buildMapSpec(ctx, buildZones(ctx));
}

const NE = box(0, 2, 7, 9, { ndvi: 0.2 });

describe('the NDVI layer', () => {
  it('draws NDVI in three classes with one entry per cell, in the analysis order', () => {
    const map = mapOf({ metrics: NE });
    expect(map.layer).toBe('ndvi');
    expect(map.cells).toHaveLength(100);
    expect(map.cells.map((c) => c.id)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    // Cell 8 is row 0, column 7: in the north-east patch.
    expect(nth(map.cells, 7).cls).toBe('bad');
    expect(nth(map.cells, 0).cls).toBe('good');
    expect(map.cells.filter((c) => c.cls === 'bad')).toHaveLength(9);
  });

  it('takes the class from the same bands as the findings (0.3 and 0.6)', () => {
    const map = mapOf({
      rows: 1,
      cols: 5,
      metrics: (_, col) => ({ ndvi: [0.299, 0.3, 0.45, 0.6, 0.9][col] }),
    });
    expect(map.cells.map((c) => c.cls)).toEqual(['bad', 'medium', 'medium', 'good', 'good']);
  });

  it('draws cells without an NDVI value as no data, not as Bad', () => {
    const map = mapOf({ metrics: box(0, 0, 0, 1, { ndvi: undefined }) });
    expect(map.cells.filter((c) => c.cls === 'nodata')).toHaveLength(2);
    expect(map.cells.filter((c) => c.cls === 'bad')).toHaveLength(0);
  });

  it('has a legend with symbols and ranges, and a grey entry for hidden cells', () => {
    expect(mapOf().legend).toEqual([
      { cls: 'good', symbol: '✓', label: 'Good (NDVI 0.6 or more)' },
      { cls: 'medium', symbol: '!', label: 'Medium (NDVI 0.3 to 0.6)' },
      { cls: 'bad', symbol: '×', label: 'Bad (NDVI below 0.3)' },
      { cls: 'nodata', symbol: '', label: 'Hidden by cloud or no data' },
    ]);
  });

  it('has a caption with the pass date, the square size and north', () => {
    expect(mapOf().caption).toBe(
      'Crop cover (NDVI) from the satellite pass of 10 Feb. Each square is 100 m. North is up.',
    );
  });

  it('says so in the caption when the picture is an average of passes', () => {
    const map = mapOf({ input: { imagery: { image_date: null, optical_date: null } } });
    expect(map.caption).toBe(
      'Crop cover (NDVI), average of up to 12 satellite pictures from 1 Jan to 15 Feb. Each square is 100 m. North is up.',
    );
  });

  it('marks Bad cells only for 200 cells or fewer', () => {
    expect(mapOf({ rows: 10, cols: 20, metrics: NE }).markBadCells).toBe(true);
    expect(mapOf({ rows: 10, cols: 21, metrics: NE }).markBadCells).toBe(false);
  });

  it('carries the zones and the scattered note', () => {
    const map = mapOf({ metrics: layers(NE, box(5, 5, 0, 0, { ndvi: 0.1 })) });
    expect(map.zones.map((z) => z.letter)).toEqual(['A']);
    expect(nth(map.zones, 0).name).toBe('North-east part');
    expect(map.scatteredNote).toBe('Scattered spots (1% of the field)');
  });

  it('still draws the map when only part of the field is mapped', () => {
    const map = mapOf({ metrics: (_, col) => (col >= 4 ? { ndvi: undefined } : undefined) });
    expect(map.layer).toBe('ndvi');
    expect(map.cells.filter((c) => c.cls === 'nodata')).toHaveLength(60);
  });
});

describe('the fallbacks', () => {
  it('uses radar soil moisture when no optical picture can be used', () => {
    const map = mapOf({
      base: { ...HEALTHY, ndvi: undefined, rsm: 0.5 },
      metrics: layers(box(0, 0, 0, 0, { rsm: 0.1 }), box(0, 0, 1, 1, { rsm: 0.8 })),
    });
    expect(map.layer).toBe('rsm');
    expect(map.cells.slice(0, 3).map((c) => c.cls)).toEqual(['bad', 'good', 'medium']);
    expect(map.legend.map((l) => l.symbol)).toEqual(['●', '◐', '○', '']);
    expect(map.legend.map((l) => l.label)).toEqual([
      'Wet (above 0.6)',
      'Adequate (0.3 to 0.6)',
      'Dry (below 0.3)',
      'No data',
    ]);
    expect(map.caption).toBe(
      'No clear optical picture, so soil moisture from radar is shown (9 Feb). Each square is 100 m. North is up.',
    );
    // No Bad marks and no zones on a neutral layer.
    expect(map.markBadCells).toBe(false);
    expect(map.zones).toEqual([]);
    expect(map.scatteredNote).toBeNull();
  });

  it('uses radar when under a fifth of the field has NDVI', () => {
    const map = mapOf({ metrics: (_, col) => (col >= 1 ? { ndvi: undefined } : undefined) });
    expect(map.layer).toBe('rsm');
  });

  it('draws nothing when there is neither NDVI nor usable radar', () => {
    const none = mapOf({ base: { ...HEALTHY, ndvi: undefined, rsm: undefined } });
    expect(none).toEqual({
      layer: 'none',
      caption: '',
      cells: [],
      legend: [],
      markBadCells: false,
      zones: [],
      scatteredNote: null,
    });
    const unavailable = mapOf({
      base: { ...HEALTHY, ndvi: undefined },
      input: { radar: { reference_passes: 0, reference_months: 0, confidence: 'unavailable' } },
    });
    expect(unavailable.layer).toBe('none');
  });
});
