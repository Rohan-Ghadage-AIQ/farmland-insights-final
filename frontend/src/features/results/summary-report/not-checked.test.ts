import { describe, expect, it } from 'vitest';
import { buildAreaScores } from './area-scores';
import { createFieldContext } from './field-data';
import { buildFindings } from './findings';
import { buildNotChecked } from './not-checked';
import type { NotChecked } from './model';
import { HEALTHY, makeForecast, makeInput } from './satellite-test-support';
import { buildZones } from './zones';

type Options = Parameters<typeof makeInput>[0];

function linesOf(options: Options = {}): NotChecked[] {
  const ctx = createFieldContext(makeInput(options));
  const found = buildFindings(ctx, buildZones(ctx).zones);
  return buildNotChecked(ctx, found, buildAreaScores(ctx));
}

const FORECAST = { forecast: makeForecast() };
const whats = (lines: readonly NotChecked[]): string[] => lines.map((l) => l.what);

const TERRAIN_SMALL = {
  field_area_ha: 0.7248,
  min_field_area_ha: 1,
  per_cell_available: false,
  dem_resolution_m: 29.6,
  source: 'Copernicus DEM GLO-30 (surface model)',
  note: 'This field covers about 8.3 elevation pixels (each about 30 m); terrain numbers need a field of at least 1 ha, so none are given. The picture shows the surroundings. Heights come from a surface model (trees and buildings included, good to a few metres), so height differences under about 1 to 2 m are not reliable.',
};

describe('buildNotChecked', () => {
  it('has nothing to list for a complete analysis with a forecast', () => {
    expect(linesOf({ input: FORECAST })).toEqual([]);
  });

  it('lists a missing forecast with what to do instead', () => {
    expect(linesOf()).toEqual([
      {
        what: 'Weather forecast',
        reason: 'not available. Check a local forecast before irrigating or spraying.',
      },
    ]);
    const empty = linesOf({ input: { forecast: { ...makeForecast(), forecast: [] } } });
    expect(whats(empty)).toEqual(['Weather forecast']);
  });

  it('lists one line for all optical parts when the pass was hidden by cloud', () => {
    const lines = linesOf({
      input: FORECAST,
      base: { ...HEALTHY, ndvi: undefined, ndre: undefined, ndmi: undefined },
    });
    expect(lines).toEqual([
      {
        what: 'Crop cover, leaf health and crop water',
        reason: 'the 10 Feb pass was hidden by cloud, so there is no usable picture.',
      },
    ]);
  });

  it('never prints the server’s radar reasons, only a fixed plain sentence', () => {
    const lines = linesOf({
      input: {
        ...FORECAST,
        radar: {
          reference_passes: 2,
          reference_months: 3,
          confidence: 'unavailable',
          reasons: ['Not enough earlier radar passes yet.', 'Backscatter spread under 1 dB'],
        },
      },
    });
    expect(lines).toEqual([
      {
        what: 'Soil moisture (radar)',
        reason: 'no usable radar picture of this field for these dates.',
      },
    ]);
  });

  it('lists the history status and the missing years with fixed sentences', () => {
    const building = linesOf({
      input: {
        ...FORECAST,
        history: { status: 'building', years_used: 0, observations: 0, window_days: 15 },
      },
    });
    expect(building).toEqual([
      {
        what: 'Compared with usual',
        reason: 'not ready yet; this field’s history is still being built.',
      },
    ]);
    const young = linesOf({
      input: {
        ...FORECAST,
        history: { status: 'ready', years_used: 1, observations: 2, window_days: 15 },
      },
    });
    expect(young[0]?.reason).toBe('needs at least 3 earlier years; this field has 1.');
  });

  it('prints the real backend history text nowhere', () => {
    const lines = linesOf({
      input: {
        ...FORECAST,
        history: {
          status: 'unavailable',
          field_key: null,
          years_used: 0,
          observations: 0,
          window_days: 0,
          baseline_ndvi: null,
          baseline_sd: null,
          assumption: null,
          reasons: ['No history database is configured (set DATABASE_URI).'],
        },
      },
    });
    expect(lines).toEqual([
      {
        what: 'Compared with usual',
        reason: 'not available; no history is set up for this field.',
      },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/DATABASE|configured/);
  });

  it('says in a fixed sentence that the field is too small for height data, never the backend note', () => {
    const lines = linesOf({ input: { ...FORECAST, terrain: TERRAIN_SMALL } });
    expect(lines).toEqual([
      {
        what: 'Slope and low spots',
        reason: 'the field is too small (under 1 ha) for the 30 m height data.',
      },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/picture|surface model/);
  });

  it('says ground numbers were left out for a tiny field that has them', () => {
    const lines = linesOf({
      rows: 1,
      cols: 3,
      base: { ...HEALTHY, relative_elevation_m: 0, slope_deg: 1 },
      input: FORECAST,
    });
    expect(lines).toContainEqual({
      what: 'Slope and low spots',
      reason: 'the field is too small for reliable slope and low-spot numbers.',
    });
  });

  it('lists a missing picture only when the server sent layers without it', () => {
    expect(whats(linesOf({ input: FORECAST }))).not.toContain('True colour satellite picture');
    const lines = linesOf({ input: { ...FORECAST, layers: [] } });
    expect(whats(lines)).toEqual(['True colour satellite picture']);
    const withPicture = linesOf({
      input: {
        ...FORECAST,
        layers: [{ id: 'rgb', bounds: [0, 0, 1, 1], width: 1, height: 1, png_base64: 'AAAA' }],
      },
    });
    expect(withPicture).toEqual([]);
  });

  it('lists a part that is missing from the cells, under the same name as the findings', () => {
    const lines = linesOf({
      input: FORECAST,
      base: { ...HEALTHY, ndre: undefined, ndmi: undefined, rsm: undefined },
    });
    expect(whats(lines)).toEqual(['Soil moisture (radar)', 'Crop water content', 'Leaf health']);
    // Never a blank, never a zero.
    for (const line of lines) {
      expect(line.reason.trim()).not.toBe('');
      expect(line.reason).not.toMatch(/^0/);
    }
  });

  it('lists a weather area that has no data, and does not repeat a part already listed', () => {
    const lines = linesOf({
      input: FORECAST,
      base: { ...HEALTHY, t2m: undefined, rh: undefined, ndre: undefined },
    });
    expect(whats(lines)).toEqual(['Leaf health', 'Weather on the farm']);
  });

  it('lists every part once', () => {
    const lines = linesOf({ base: { ...HEALTHY, ndvi: undefined } });
    expect(new Set(whats(lines)).size).toBe(lines.length);
  });

  it('keeps lines short and few: at most 5 lines of 25 words', () => {
    const lines = linesOf({
      base: {
        ...HEALTHY,
        ndvi: undefined,
        rsm: undefined,
        t2m: undefined,
        rh: undefined,
        precip: undefined,
      },
      input: {
        radar: null,
        history: { status: 'building', years_used: 0, observations: 0, window_days: 15 },
        terrain: TERRAIN_SMALL,
        layers: [],
      },
    });
    expect(lines.length).toBeLessThanOrEqual(5);
    for (const line of lines) {
      expect(`${line.what}: ${line.reason}`.split(/\s+/).length).toBeLessThanOrEqual(25);
    }
    // What does not fit is merged into the last line, not dropped.
    expect(lines.at(-1)?.what).toBe('Other parts');
  });
});
