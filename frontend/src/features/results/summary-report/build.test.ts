import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportInput } from '../report';
import type { TodoItem } from './model';
import { nth } from '../test-support';
import {
  GENERATED,
  HEALTHY,
  REQUEST,
  box,
  layers,
  makeForecast,
  makeInput,
} from './satellite-test-support';

// The to-do, weather, bottom-line and next-check modules are another developer's. They are replaced
// here so these tests check how the model is assembled, whatever those modules say.
const mocks = vi.hoisted(() => ({
  plan: {
    doFirst: [] as readonly TodoItem[],
    thisWeek: [] as readonly TodoItem[],
    nothingUrgentText: 'Nothing urgent.',
    watch: [{ text: 'Cold nights ahead.' }] as readonly { text: string }[],
  },
  weather: {
    available: false,
    days: [],
    pastRainMm: null,
    nextRainMm: null,
    irrigationLine: null,
    sprayLine: null,
    adviceLines: [],
    unavailableText: 'Forecast not available.',
  },
  bottomLine: {
    status: 'healthy',
    statusLabel: 'Healthy',
    sentences: ['All good.'],
  },
  nextCheck: { date: '2024-02-26', text: 'Next check: on or after 26 Feb.' },
  buildTodoPlan: vi.fn(),
  buildWeather: vi.fn(),
  buildBottomLine: vi.fn(),
  buildNextCheck: vi.fn(),
}));

vi.mock('./todo', () => ({ buildTodoPlan: mocks.buildTodoPlan }));
vi.mock('./weather', () => ({ buildWeather: mocks.buildWeather }));
vi.mock('./bottom-line', () => ({ buildBottomLine: mocks.buildBottomLine }));
vi.mock('./next-check', () => ({ buildNextCheck: mocks.buildNextCheck }));

const { buildSummaryModel, REFERENCE_METHOD_NOTE } = await import('./build');

beforeEach(() => {
  mocks.buildTodoPlan.mockReset().mockReturnValue(mocks.plan);
  mocks.buildWeather.mockReset().mockReturnValue(mocks.weather);
  mocks.buildBottomLine.mockReset().mockReturnValue(mocks.bottomLine);
  mocks.buildNextCheck.mockReset().mockReturnValue(mocks.nextCheck);
});

type Options = Parameters<typeof makeInput>[0];
const modelOf = (options: Options = {}) => buildSummaryModel(makeInput(options));
const NE = box(0, 2, 7, 9, { ndvi: 0.2 });

describe('buildSummaryModel: assembly', () => {
  it('calls the other modules with the agreed signatures and passes their results through', () => {
    const input = makeInput({ metrics: NE });
    const model = buildSummaryModel(input);

    expect(mocks.buildTodoPlan).toHaveBeenCalledExactlyOnceWith(input, input.generatedAt);
    expect(mocks.buildWeather).toHaveBeenCalledExactlyOnceWith(input);
    // The bottom line quotes the same re-check date as the "Next check" box.
    expect(mocks.buildBottomLine).toHaveBeenCalledExactlyOnceWith(
      input,
      mocks.plan,
      mocks.nextCheck.date,
    );
    expect(mocks.buildNextCheck).toHaveBeenCalledExactlyOnceWith(
      input,
      model.confidence,
      input.generatedAt,
    );

    expect(model.doFirst).toBe(mocks.plan.doFirst);
    expect(model.thisWeek).toBe(mocks.plan.thisWeek);
    expect(model.nothingUrgentText).toBe('Nothing urgent.');
    expect(model.watch).toBe(mocks.plan.watch);
    expect(model.weather).toBe(mocks.weather);
    expect(model.bottomLine).toBe(mocks.bottomLine);
    expect(model.nextCheck).toBe(mocks.nextCheck);
  });

  it('fills every part of the model from the analysis', () => {
    const model = modelOf({ metrics: NE });
    expect(model.header.title).toBe('Summary and action report');
    expect(model.header.cropCategory).toBe('Cereals (C3, temperate)');
    expect(model.findings.map((f) => f.id)).toEqual(['vigour', 'vs_usual', 'water', 'chlorophyll']);
    expect(model.areaScores).toHaveLength(5);
    expect(model.map.layer).toBe('ndvi');
    expect(model.map.zones).toHaveLength(1);
    expect(model.confidence.level).toBe('High');
    expect(model.glossary).toHaveLength(8);
    expect(model.disclaimer).toContain('it does not diagnose');
    expect(model.notChecked.map((n) => n.what)).toEqual(['Weather forecast']);
    expect(model.methodNote).toBeNull();
  });

  it('does not change the input', () => {
    const input = makeInput({ metrics: NE });
    const before = JSON.stringify(input);
    buildSummaryModel(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('is deterministic', () => {
    const input = makeInput({ metrics: NE });
    expect(buildSummaryModel(input)).toEqual(buildSummaryModel(input));
  });

  it('uses the zone letter in the vigour and chlorophyll sentences', () => {
    const model = modelOf({ metrics: layers(NE, box(0, 2, 7, 9, { ndre: 0.1 })) });
    expect(model.map.zones[0]?.letter).toBe('A');
    const chlorophyll = model.findings.find((f) => f.id === 'chlorophyll');
    expect(chlorophyll?.sentence).toContain('same area as zone A');
  });

  it('puts the forecast date in the header and drops the missing-forecast line', () => {
    const model = modelOf({ input: { forecast: makeForecast() } });
    expect(model.header.forecastDate).toBe('2024-02-16');
    expect(model.notChecked).toEqual([]);
  });
});

describe('the method note', () => {
  it('is set, without the other platform’s name, when the reference method was used', () => {
    const model = modelOf({
      input: { request: { ...REQUEST, index_mode: 'farmonaut' } },
    });
    expect(model.methodNote).toBe(
      'These values come from a method that reads a little lower than most other apps, so compare with this report only.',
    );
    expect(model.methodNote).toBe(REFERENCE_METHOD_NOTE);
    expect(JSON.stringify(model)).not.toMatch(/farmonaut/i);
    // Plain words: no jargon.
    expect(model.methodNote).not.toMatch(/top-of-atmosphere|SAVI|NDVI|reflectance/i);
  });

  it('is not set for the standard method, or with no request', () => {
    expect(
      modelOf({ input: { request: { ...REQUEST, index_mode: 'standard' } } }).methodNote,
    ).toBeNull();
    expect(modelOf({ input: { request: { ...REQUEST, index_mode: null } } }).methodNote).toBeNull();
    expect(modelOf({ input: { request: null } }).methodNote).toBeNull();
  });

  it('does not show SAVI in the findings or the map', () => {
    const model = modelOf({
      base: { ...HEALTHY, savi: 0.9, msavi2: 0.4 },
      input: { request: { ...REQUEST, index_mode: 'farmonaut' } },
    });
    const text = JSON.stringify([model.findings, model.map, model.areaScores, model.glossary]);
    expect(text).not.toMatch(/SAVI/);
  });
});

describe('edge cases (spec section 5)', () => {
  it('tiny field: no zone table, no terrain, confidence capped at Medium', () => {
    const model = modelOf({
      rows: 1,
      cols: 3,
      cellSize: 0.0005,
      metrics: (_, col) =>
        col === 0 ? { ndvi: 0.2, relative_elevation_m: -3, slope_deg: 1 } : undefined,
      input: {
        terrain: {
          field_area_ha: 0.8,
          min_field_area_ha: 1,
          per_cell_available: true,
          dem_resolution_m: 30,
          source: 'x',
        },
      },
    });
    expect(model.map.zones).toEqual([]);
    expect(model.map.scatteredNote).toBeNull();
    expect(model.findings.map((f) => f.id)).not.toContain('terrain');
    expect(model.confidence.level).toBe('Medium');
    expect(model.confidence.line).toContain('Edge squares mix field and surroundings.');
    // The map is still the cell classes, for the outline in one or two colours.
    expect(model.map.cells.map((c) => c.cls)).toEqual(['bad', 'good', 'good']);
  });

  it('single cell: says the field is too small to show differences', () => {
    const model = modelOf({ rows: 1, cols: 1 });
    expect(model.findings[0]?.sentence).toContain(
      'The field is too small to show differences inside it.',
    );
    expect(model.map.zones).toEqual([]);
    expect(model.confidence.level).toBe('Medium');
  });

  it('no-data cells: grey on the map and left out of every figure', () => {
    const model = modelOf({
      metrics: layers(box(0, 0, 0, 4, { ndvi: undefined, ndre: undefined, ndmi: undefined })),
    });
    expect(model.map.cells.filter((c) => c.cls === 'nodata')).toHaveLength(5);
    expect(model.findings[0]?.sentence).toContain('(NDVI 0.72)');
    expect(model.findings[0]?.sentence).toContain('No weak areas found');
    expect(model.confidence.line).toContain('5% hidden by cloud');
  });

  it('all good: no weak areas, no zone table, high confidence', () => {
    const model = modelOf();
    expect(model.map.zones).toEqual([]);
    expect(model.map.scatteredNote).toBeNull();
    expect(model.findings[0]?.sentence).toContain('No weak areas found');
    expect(model.confidence.level).toBe('High');
  });

  it('all bad: no zone list, a plain question, cross-checked with the comparison with usual', () => {
    const model = modelOf({ base: { ...HEALTHY, ndvi: 0.15 } });
    expect(model.map.zones).toEqual([]);
    expect(model.map.cells.every((c) => c.cls === 'bad')).toBe(true);
    const vigour = nth(model.findings, 0);
    expect(vigour.sentence).toContain('Crop cover looks low across the whole field.');
    expect(vigour.sentence).toContain('so it may not be a problem');
    expect(vigour.rated.word).toBe('Bad');
  });

  it('all bad with nothing to compare it with: confidence is lowered a step', () => {
    const model = modelOf({
      base: { ...HEALTHY, ndvi: 0.15, ndvi_anomaly_z: undefined, ndvi_anomaly: undefined },
      input: { history: null },
    });
    expect(model.confidence.level).toBe('Medium');
  });

  it('partly missing items: each missing part is one plain line with a fixed reason, listed once', () => {
    const model = modelOf({
      base: { ...HEALTHY, rsm: undefined, ndvi_anomaly_z: undefined, ndvi_anomaly: undefined },
      input: {
        radar: { reference_passes: 0, reference_months: 0, confidence: 'unavailable' },
        history: { status: 'building', years_used: 0, observations: 0, window_days: 15 },
      },
    });
    expect(model.notChecked).toEqual([
      {
        what: 'Compared with usual',
        reason: 'not ready yet; this field’s history is still being built.',
      },
      {
        what: 'Soil moisture (radar)',
        reason: 'no usable radar picture of this field for these dates.',
      },
      {
        what: 'Weather forecast',
        reason: 'not available. Check a local forecast before irrigating or spraying.',
      },
    ]);
    // Not also a finding: each unavailable part appears once on the page.
    expect(model.findings.map((f) => f.id)).toEqual(['vigour', 'water', 'chlorophyll']);
    expect(model.findings.every((f) => f.available)).toBe(true);
  });

  it('growth below usual but vigour Good: both are shown, not merged', () => {
    const model = modelOf({
      base: { ...HEALTHY, ndvi: 0.75, ndvi_anomaly_z: -1.7, ndvi_anomaly: -0.1 },
    });
    expect(model.findings.find((f) => f.id === 'vigour')?.rated.word).toBe('Good');
    expect(model.findings.find((f) => f.id === 'vs_usual')?.rated.word).toBe('Below usual');
  });

  it('no optical picture: the map falls back to radar, confidence is Low, one line says why', () => {
    const model = modelOf({
      base: { ...HEALTHY, ndvi: undefined, ndre: undefined, ndmi: undefined },
      input: { forecast: makeForecast() },
    });
    expect(model.map.layer).toBe('rsm');
    expect(model.confidence.level).toBe('Low');
    expect(model.confidence.line).toBe(
      'Confidence: Low. No usable picture (the 10 Feb pass was hidden by cloud).',
    );
    // The header shows no date for a pass that cloud hid completely.
    expect(model.header.satelliteDate).toBeNull();
    expect(model.findings.map((f) => f.id)).toEqual(['vs_usual', 'water']);
    expect(model.notChecked).toEqual([
      {
        what: 'Crop cover, leaf health and crop water',
        reason: 'the 10 Feb pass was hidden by cloud, so there is no usable picture.',
      },
    ]);
    // The bars say which scores rest on radar only.
    const bars = Object.fromEntries(model.areaScores.map((s) => [s.name, s.scoreText]));
    expect(bars['Crop cover']).toBe('0.50 (radar only)');
    expect(bars.Water).toBe('0.50 (radar and weather only)');
    expect(bars['Leaf health']).toBe('–');
    expect(bars['Rain and heat']).toBe('0.50');
  });

  it('an average of passes (no image date): no single date, no cloud share, not Low by itself', () => {
    const model = modelOf({ input: { imagery: null } });
    expect(model.header.satelliteDate).toBeNull();
    expect(model.confidence.level).toBe('Medium');
    expect(model.confidence.line).toBe(
      'Confidence: Medium. Average of up to 12 pictures, 1 Jan to 15 Feb.',
    );
    expect(model.map.caption).toContain('average of up to 12 satellite pictures');
  });

  it('no cells at all: a model that says there is nothing to show, without throwing', () => {
    const input: ReportInput = {
      cells: [],
      request: REQUEST,
      generatedAt: GENERATED,
    };
    const model = buildSummaryModel(input);
    expect(model.map.layer).toBe('none');
    expect(model.findings).toEqual([]);
    expect(model.areaScores.every((s) => s.rated.band === 'none')).toBe(true);
    expect(model.confidence.level).toBe('Low');
    expect(model.header.cellCount).toBe(0);
    expect(model.glossary).toHaveLength(8);
    expect(model.disclaimer).not.toBe('');
  });

  it('a large field stays fast and drops the Bad marks', () => {
    const started = performance.now();
    const model = modelOf({
      rows: 50,
      cols: 60,
      metrics: layers(box(0, 11, 0, 14, { ndvi: 0.2 }), box(30, 40, 30, 45, { ndvi: 0.25 })),
    });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(model.map.cells).toHaveLength(3000);
    expect(model.map.markBadCells).toBe(false);
    expect(model.map.zones.length).toBeGreaterThanOrEqual(2);
  });
});

describe('names agree', () => {
  it('uses one name per thing in the findings, the bars, the map and the zones', () => {
    const model = modelOf({
      metrics: box(0, 2, 7, 9, { ndvi: 0.2, ndre: 0.1 }),
      input: { forecast: makeForecast() },
    });
    const titles = Object.fromEntries(model.findings.map((f) => [f.id, f.title]));
    expect(titles).toEqual({
      vigour: 'Crop cover',
      vs_usual: 'Compared with usual',
      water: 'Water',
      chlorophyll: 'Leaf health',
    });
    const bars = model.areaScores.map((s) => s.name);
    expect(bars).toEqual(expect.arrayContaining(['Crop cover', 'Leaf health', 'Water']));
    expect(model.map.zones[0]?.flags).toEqual(['Low crop cover ×', 'Low leaf health ×']);
    expect(model.map.caption).toContain('Crop cover');
    expect(model.glossary.map((g) => g.term)).toEqual(
      expect.arrayContaining(['Crop cover (NDVI)', 'Leaf health (NDRE)', 'Slope and low spots']),
    );
    // The old names are gone (the glossary meanings and the guide may say "pale leaves" in prose).
    const names = { ...model, guide: null, glossary: model.glossary.map((g) => g.term) };
    expect(JSON.stringify(names)).not.toMatch(
      /Crop vigour|Leaf chlorophyll|Pale leaves|Ground shape/,
    );
  });

  it('each unavailable part appears once on the page, never as a finding and a line', () => {
    const model = modelOf({
      input: {
        history: {
          status: 'unavailable',
          years_used: 0,
          observations: 0,
          window_days: 0,
          reasons: ['No history database is configured (set DATABASE_URI).'],
        },
        forecast: makeForecast(),
      },
    });
    expect(model.findings.map((f) => f.id)).not.toContain('vs_usual');
    expect(model.notChecked.filter((n) => n.what === 'Compared with usual')).toHaveLength(1);
    expect(JSON.stringify(model)).not.toMatch(/DATABASE_URI/);
  });

  it('a bar and a finding can differ by a step: the bars have their own note', async () => {
    const { AREA_SCORE_NOTE } = await import('./area-scores');
    expect(AREA_SCORE_NOTE).toContain('Overall score');
    expect(AREA_SCORE_NOTE).toContain('findings');
  });
});

describe('plain words', () => {
  it('uses no jargon and never names the other platform anywhere in the model', () => {
    const models = [
      modelOf({ metrics: NE }),
      modelOf({ base: { ...HEALTHY, ndvi: 0.15 } }),
      modelOf({ input: { request: { ...REQUEST, index_mode: 'farmonaut' } } }),
    ];
    for (const model of models) {
      const text = JSON.stringify({
        findings: model.findings,
        areaScores: model.areaScores,
        map: model.map,
        notChecked: model.notChecked,
        confidence: model.confidence,
        glossary: model.glossary,
        methodNote: model.methodNote,
      });
      expect(text).not.toMatch(/farmonaut|\bdB\b|orbit|percentile|z-score|sigma/i);
    }
  });
});
