import { describe, expect, it } from 'vitest';
import type { FarmAnalysisRequest } from '@/domain';
import type { SummaryModel } from '../summary-report/model';
import { exampleGeometry, exampleSummaryModel } from '../summary-report/fixtures';
import type { FieldMaps } from './layers';
import { acresText, buildFieldMaps } from './layers';
import type { FarmerMap, FarmerWeather } from './model';
import {
  buildFarmerModel,
  criAction,
  frostLine,
  waterTile,
  capWords,
  MAX_PLACE_WORDS,
  oneDoFirst,
  shortAction,
  statusOfBand,
  NO_CROP_PICTURE,
} from './build';
import { buildFarmerReport, farmerReportFilename, renderFarmerHtml } from './index';

const base = exampleSummaryModel;

function withModel(patch: Partial<SummaryModel>): SummaryModel {
  return { ...base, ...patch };
}

const young: SummaryModel = withModel({
  bottomLine: { status: 'attention', statusLabel: 'Needs attention', sentences: ['x'] },
  findings: base.findings.map((f) =>
    f.id === 'vigour'
      ? { ...f, rated: { word: 'Expected for crop age', symbol: '–', band: 'expected' } }
      : f,
  ),
  header: { ...base.header, stageText: 'Day 25 after sowing: establishment' },
});

/** A picture map from the fixture's map classes (good / medium / bad -> a / b / c). */
function fakeMap(id: FarmerMap['id'], shares: [number, number, number]): FarmerMap {
  const cells: Record<string, 'a' | 'b' | 'c'> = {};
  for (const c of base.map.cells) {
    if (c.cls === 'good') cells[String(c.id)] = 'a';
    else if (c.cls === 'medium') cells[String(c.id)] = 'b';
    else if (c.cls === 'bad') cells[String(c.id)] = 'c';
  }
  return {
    id,
    source: 'optical',
    unseenAcres: null,
    title: id === 'water' ? 'Water' : 'Crop health',
    question: 'Where?',
    cells,
    legend: (['a', 'b', 'c'] as const).map((cls, i) => ({
      cls,
      word:
        id === 'water'
          ? (['Enough water', 'Getting dry', 'Dry: needs water'][i] ?? '')
          : (['Healthy', 'Watch', 'Weak'][i] ?? ''),
      fill: ['#1a9850', '#fdae61', '#a50026'][i] ?? '#000000',
      share: shares[i] ?? 0,
      acres: acresText(shares[i] ?? 0, 38),
    })),
    markers: base.map.zones.map((z) => ({ text: z.letter, centroid: z.centroid })),
    note: 'Note.',
  };
}

const MAPS: FieldMaps = {
  health: fakeMap('health', [0.6, 0.3, 0.1]),
  water: fakeMap('water', [0.8, 0.15, 0.05]),
  change: null,
};

function render(model: SummaryModel, maps: FieldMaps = MAPS): string {
  return renderFarmerHtml(buildFarmerModel(model, maps), { geometry: exampleGeometry });
}

/** Visible text: tags, the style block and the title stripped. */
function textOf(html: string): string {
  return html
    .replace(/<style>[\s\S]*?<\/style>/, '')
    .replace(/<title>[\s\S]*?<\/title>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ');
}

function pages(html: string): Element[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('.page')];
}

describe('farmer report model', () => {
  it('maps every band to the three farmer words', () => {
    expect(statusOfBand('good').word).toBe('Good');
    expect(statusOfBand('adequate').word).toBe('Good');
    expect(statusOfBand('expected')).toEqual({ word: 'Good for crop age', tone: 'good' });
    expect(statusOfBand('medium').word).toBe('Needs a look');
    for (const band of ['bad', 'dry', 'wet'] as const)
      expect(statusOfBand(band).word).toBe('Check now');
    expect(statusOfBand('none')).toEqual({ word: 'No clear picture', tone: 'grey' });
    expect(statusOfBand('nodata').tone).toBe('grey');
  });

  it('maps the field status and the header', () => {
    const m = buildFarmerModel(base);
    expect(m.status.word).toBe('Needs a look');
    expect(m.header.crop).toBe('Wheat');
    expect(m.header.area).toBe('7 acres (2.8 ha)');
    expect(m.header.picture).toBe('20 Nov 2026');
    expect(m.header.reportDate).toBe('1 Dec 2026');
    expect(m.youngCrop).toBe(false);
  });

  it('shows "Good for crop age" for a young crop that is not clearly weak', () => {
    const ok = withModel({ ...young, bottomLine: { ...young.bottomLine, status: 'mixed' } });
    const m = buildFarmerModel(ok);
    expect(m.status.word).toBe('Good for crop age');
    expect(m.sentences[0]).toMatch(/your crop is young/i);
  });

  it('says "Needs a look", never "Check now", for a young crop with weak parts', () => {
    const m = buildFarmerModel(young);
    expect(m.status.word).toBe('Needs a look');
    expect(m.sentences[0]).toMatch(/your crop is young/i);
    expect(m.youngCrop).toBe(true);
    expect(m.header.cropAge).toBe('Day 25 after sowing');
    expect(render(young)).not.toContain('Check now');
  });

  it('uses the latest clear picture date for a composite', () => {
    const m = buildFarmerModel(
      withModel({ header: { ...base.header, satelliteDate: null, periodEnd: '2026-12-10' } }),
    );
    expect(m.header.picture).toBe('10 Dec 2026 (latest clear picture)');
  });

  it('keeps the doFirst/thisWeek order and caps actions at 3, in short words', () => {
    const m = buildFarmerModel(base);
    expect(m.actions).toHaveLength(3);
    expect(m.actions.map((a) => a.priority)).toEqual(['high', 'medium', 'medium']);
    expect(m.actions[0]).toEqual({
      icon: 'water',
      what: 'Irrigate the dry zones tomorrow morning, before the hot days start',
      where: 'North-east part',
      byWhen: 'By Fri 4 Dec',
      priority: 'high',
    });
    expect(m.actions[1]?.byWhen).toBe('Today');
    for (const a of m.actions) {
      expect(a.what.split(' ').length).toBeLessThanOrEqual(14);
      expect(a.what).not.toMatch(/\b(and|or|the|to|of|in|how|well)$/i);
    }
  });

  it('shows the nothing-urgent line when there are no actions', () => {
    const m = buildFarmerModel(
      withModel({ doFirst: [], thisWeek: [], nothingUrgentText: 'Nothing urgent.' }),
    );
    expect(m.actions).toEqual([]);
    expect(render(withModel({ doFirst: [], thisWeek: [] }))).toContain('Nothing urgent');
  });

  it('drops fertiliser doses from an action', () => {
    const [item] = base.thisWeek;
    if (item === undefined) throw new Error('fixture has no item');
    const m = buildFarmerModel(withModel({ doFirst: [item], thisWeek: [] }));
    expect(m.actions[0]?.what).not.toMatch(/kg|\d/);
  });

  it('caps weather advice at 3 lines, with day names only', () => {
    const m = buildFarmerModel(
      withModel({
        weather: {
          ...base.weather,
          adviceLines: ['a', 'b', 'c', 'd'],
          sprayLine: 'Mon 30 Nov, Tue 1 Dec, Wed 2 Dec, Thu 3 Dec 06:00 to 09:00',
        },
      }),
    );
    expect(m.weather.advice).toEqual([
      'Rain this week: about 16 mm in total.',
      'Irrigate only if soil is dry: Wed or Thu.',
      'If you must spray: early morning, no wind, no rain for 6 hours after. Best days: Mon, Tue, Wed.',
    ]);
    expect(m.weather.days[4]).toEqual({
      label: 'Sat 5 Dec',
      high: 30,
      low: 19,
      rainMm: 12,
      windy: true,
    });
  });

  it('never suggests spraying on a day with rain forecast', () => {
    const days = base.weather.days.map((d, i) => ({ ...d, rainMm: i === 0 ? 4 : 0 }));
    const rainyLabel = days[0]?.label.slice(0, 3) ?? '';
    const m = buildFarmerModel(
      withModel({
        weather: {
          ...base.weather,
          days,
          sprayLine: days
            .slice(0, 4)
            .map((d) => d.label)
            .join(', '),
        },
      }),
    );
    const spray = m.weather.advice.find((a) => a.startsWith('If you must spray')) ?? '';
    expect(spray).not.toContain(rainyLabel);
    expect(spray.match(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/g)).toHaveLength(3);
  });

  it('matches spray days by date, not by weekday name alone', () => {
    const days = base.weather.days.map((d, i) => ({ ...d, rainMm: i === 0 ? 4 : 0 }));
    const first = days[0]?.label ?? '';
    const m = buildFarmerModel(
      withModel({
        weather: {
          ...base.weather,
          days,
          // the same weekday a week later is dry; a weekday inside brackets is not a day
          sprayLine: `${first.slice(0, 3)} 99 Dec (no rain ${days[1]?.label.slice(0, 3) ?? ''})`,
        },
      }),
    );
    const spray = m.weather.advice.find((a) => a.startsWith('If you must spray')) ?? '';
    expect(spray).toMatch(new RegExp(`Best days: ${first.slice(0, 3)}\\.$`));
  });

  it('gives no rain total when some days have no rain data', () => {
    const days = base.weather.days.map((d, i) => ({ ...d, rainMm: i === 0 ? 0 : null }));
    const m = buildFarmerModel(withModel({ weather: { ...base.weather, days, nextRainMm: 0 } }));
    expect(m.weather.advice.join(' ')).not.toMatch(/rain this week|No rain expected/i);
  });

  it('never leaves an action empty when it is only a dose', () => {
    expect(shortAction('50 kg urea per acre.')).not.toBe('');
  });

  it('caps long place names', () => {
    expect(capWords('a b c d e f g h i j', MAX_PLACE_WORDS).split(' ')).toHaveLength(
      MAX_PLACE_WORDS,
    );
  });

  it('leaves out the report date when there is none', () => {
    const html = renderFarmerHtml(
      { ...buildFarmerModel(base), header: { ...buildFarmerModel(base).header, reportDate: null } },
      { geometry: exampleGeometry },
    );
    expect(html).not.toContain('Report:');
  });

  it('shows the sowing date in the header when it was given', () => {
    const sown = withModel({ header: { ...base.header, sowingDate: '2026-11-15' } });
    expect(buildFarmerModel(sown).header.sown).toBe('15 Nov 2026');
    expect(render(sown)).toContain('Sown 15 Nov 2026');
    // Next to the sowing date the age reads in days, so "sow" is not said twice.
    const sownYoung = withModel({ header: { ...young.header, sowingDate: '2026-11-15' } });
    expect(buildFarmerModel(sownYoung).header.cropAge).toBe('Crop 25 days old');
    const notGiven = withModel({ header: { ...base.header, sowingDate: null } });
    expect(buildFarmerModel(notGiven).header.sown).toBeNull();
    expect(render(notGiven)).not.toContain('Sown');
  });

  it('marks only one job "Do first"', () => {
    const urgent = oneDoFirst([
      { icon: 'walk', what: 'a', where: 'x', byWhen: 'Today', priority: 'high' },
      { icon: 'walk', what: 'b', where: 'x', byWhen: 'Today', priority: 'high' },
      { icon: 'walk', what: 'c', where: 'x', byWhen: 'Today', priority: 'low' },
    ]);
    expect(urgent.map((a) => a.priority)).toEqual(['high', 'medium', 'low']);
  });

  it('shows the unavailable text when there is no forecast', () => {
    const model = withModel({
      weather: {
        available: false,
        days: [],
        pastRainMm: null,
        nextRainMm: null,
        irrigationLine: null,
        sprayLine: null,
        adviceLines: [],
        unavailableText: 'No forecast for this field.',
      },
    });
    const m = buildFarmerModel(model);
    expect(m.weather.available).toBe(false);
    expect(m.weather.advice).toEqual([]);
    const html = render(model);
    expect(html).toContain('No forecast for this field.');
    expect(html).not.toContain('class="days"');
    expect(pages(html)).toHaveLength(2);
  });

  it('leaves out the crop age when there is no sowing date', () => {
    const m = buildFarmerModel(withModel({ header: { ...base.header, stageText: null } }));
    expect(m.header.cropAge).toBeNull();
    expect(render(withModel({ header: { ...base.header, stageText: null } }))).not.toContain(
      'after sowing',
    );
  });
});

describe('farmer report page', () => {
  const html = render(base);

  it('has exactly two A4 pages', () => {
    expect(pages(html)).toHaveLength(2);
    expect(pages(render(young))).toHaveLength(2);
    expect(html).toContain('size: A4');
  });

  it('carries the fixed reminders with the KVK and the Kisan Call Centre number', () => {
    expect(html).toContain('KVK');
    expect(html).toContain('1800-180-1551');
    expect(html).toContain('It cannot name a disease or pest.');
  });

  it('uses no index names, decimals or percentages in the text', () => {
    for (const page of [html, render(young)]) {
      const text = textOf(page);
      expect(text).not.toMatch(/\b(NDVI|NDRE|NDMI|SAVI|EVI)\b/);
      expect(text).not.toMatch(/%/);
      // The area in hectares is the only decimal allowed; temperatures and mm are whole numbers.
      const withoutArea = text.replace(/\(\d+\.\d ha\)/g, '').replace(/\d\.5 acres/g, '');
      expect(withoutArea).not.toMatch(/\d\.\d/);
      expect(text).not.toMatch(/\b(priority|why)\b/i);
    }
  });

  it('draws the crop health and water maps with acres per colour and no thresholds', () => {
    expect(html.match(/<svg/g)?.length).toBe(2);
    const text = textOf(html);
    expect(text).toMatch(/Your field today[\s\S]*Crop health[\s\S]*Healthy[\s\S]*23 acres/);
    expect(text).toMatch(/Water[\s\S]*Dry: needs water[\s\S]*2 acres/);
    expect(html).not.toContain('0.6 or more');
  });

  it('shows three traffic-light boxes at the top', () => {
    const text = textOf(html);
    expect(text).toMatch(/Crop health[\s\S]*Water[\s\S]*Enough water[\s\S]*Weather/);
  });

  it('shows only the no-crop-picture note without maps and still has two pages', () => {
    const none = render(base, { health: null, water: null, change: null });
    expect(none).toContain('class="missing"');
    expect(none).not.toContain('<svg');
    expect(pages(none)).toHaveLength(2);
    expect(textOf(none)).toContain('Not seen');
  });
});

describe('water box', () => {
  const dryWeek: FarmerWeather = {
    available: true,
    days: [0, 0, 0].map((i) => ({
      label: `Mon ${String(i + 1)} Dec`,
      high: 25,
      low: 10,
      rainMm: 0,
      windy: false,
    })),
    advice: [],
    unavailableText: '',
  };
  const wetWeek: FarmerWeather = {
    ...dryWeek,
    days: dryWeek.days.map((d) => ({ ...d, rainMm: 8 })),
  };

  it('is red with the dry acres when a quarter of the field is dry', () => {
    const t = waterTile(fakeMap('water', [0.5, 0.2, 0.3]), dryWeek);
    expect(t.word).toBe('Some parts dry');
    expect(t.tone).toBe('red');
    expect(t.line).toContain('11 acres');
  });

  it('says wait when good rain comes in 3 days', () => {
    expect(waterTile(fakeMap('water', [0.5, 0.2, 0.3]), wetWeek).word).toBe('Rain coming');
  });

  it('is amber while drying and green with enough water', () => {
    expect(waterTile(fakeMap('water', [0.4, 0.5, 0.05]), dryWeek).word).toBe('Check soil');
    expect(waterTile(fakeMap('water', [0.9, 0.1, 0]), dryWeek).tone).toBe('good');
    expect(waterTile(null, dryWeek).tone).toBe('grey');
  });

  it('adds an irrigation job when the field needs water and none is planned', () => {
    const noJobs = withModel({ doFirst: [], thisWeek: [] });
    const m = buildFarmerModel(noJobs, { ...MAPS, water: fakeMap('water', [0.5, 0.2, 0.3]) });
    expect(m.actions[0]?.icon).toBe('water');
    expect(m.actions[0]?.priority).toBe('high');
  });

  it('gives acres in plain amounts', () => {
    expect(acresText(0.3, 38)).toBe('11 acres');
    expect(acresText(0.1, 38)).toBe('4 acres');
    expect(acresText(0.01, 38)).toBe('less than 1 acre');
    expect(acresText(0.5, null)).toBeNull();
  });
});

describe('field maps from cell values', () => {
  const cells = exampleGeometry.cells.map((cell, i) => ({
    ...cell,
    properties: {
      ...cell.properties,
      raw_metrics: {
        ndvi: i < 10 ? 0.2 : 0.7,
        ndmi: i < 20 ? -0.2 : 0.3,
        rsm: i < 35 ? 0.1 : 0.7,
        ndvi_anomaly_z: i < 7 ? -2 : 0,
      },
    },
  }));
  const input = {
    cells,
    farm: exampleGeometry.farm,
    generatedAt: new Date('2026-12-10T00:00:00Z'),
  };

  it('builds health, water and change maps with shares that add up', () => {
    const maps = buildFieldMaps(input, false, [], 10);
    for (const map of [maps.health, maps.water, maps.change]) {
      expect(map).not.toBeNull();
      const total = (map?.legend ?? []).reduce((sum, l) => sum + l.share, 0);
      expect(total).toBeCloseTo(1);
    }
    expect(maps.health?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(10 / 70);
    expect(maps.water?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(20 / 70);
    expect(maps.change?.legend.find((l) => l.cls === 'c')?.word).toBe('Worse than usual');
  });

  it('uses radar soil wetness and greens for a young crop', () => {
    const maps = buildFieldMaps(input, true, [], 10);
    expect(maps.water?.note).toMatch(/radar/i);
    expect(maps.water?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(35 / 70);
    expect(maps.health?.legend.map((l) => l.word)).toEqual([
      'Thicker crop',
      'Medium',
      'Thinner crop',
    ]);
    expect(maps.health?.note).toContain('Young crop: thin cover is normal now.');
  });

  it('leaves out a map without enough values', () => {
    const bare = buildFieldMaps({ ...input, cells: exampleGeometry.cells }, false, [], 10);
    expect(bare).toEqual({ health: null, water: null, change: null });
  });

  it('renders a full report from the input', () => {
    const html = buildFarmerReport({ ...input, request: null });
    expect(html.match(/<svg/g)?.length).toBe(3);
    expect(pages(html)).toHaveLength(2);
    expect(html).toContain('Better or worse than usual?');
  });
});

describe('review fixes', () => {
  const week = (rain: number, low = 10): FarmerWeather => ({
    available: true,
    days: [1, 2, 3].map((i) => ({
      label: `Mon ${String(i)} Dec`,
      high: 20,
      low,
      rainMm: rain,
      windy: false,
    })),
    advice: [],
    unavailableText: '',
  });

  it('never turns red from radar alone', () => {
    const radar = { ...fakeMap('water', [0.4, 0.2, 0.4]), source: 'radar' as const };
    expect(waterTile(radar, week(0)).tone).toBe('amber');
  });

  it('is grey when cloud hid most of the field', () => {
    expect(waterTile(fakeMap('water', [0.1, 0.1, 0.3]), week(0)).word).toBe('Partly seen');
  });

  it('keeps the dry amount when rain is coming', () => {
    const t = waterTile(fakeMap('water', [0.5, 0.2, 0.3]), week(5));
    expect(t.word).toBe('Rain coming');
    expect(t.line).toContain('11 acres');
  });

  it('asks for the first wheat irrigation at 18 to 30 days, unless rain is due', () => {
    expect(criAction('Wheat', 25, week(0))?.what).toMatch(
      /First irrigation is due \(crop 25 days old\)/,
    );
    expect(criAction('Wheat', 40, week(0))).toBeNull();
    expect(criAction('Rice', 25, week(0))).toBeNull();
    expect(criAction('Wheat', 25, week(5))).toBeNull();
  });

  it('puts the first irrigation first and drops repeated water jobs', () => {
    const wheat = withModel({
      header: { ...base.header, stageText: 'Day 25 after sowing: tillering' },
    });
    const m = buildFarmerModel(wheat, MAPS);
    expect(m.actions[0]?.what).toMatch(/First irrigation/);
    expect(m.actions.filter((a) => a.icon === 'water')).toHaveLength(1);
  });

  it('warns about frost on cold nights', () => {
    expect(frostLine(week(0, 3))).toMatch(/^Frost risk on Mon/);
    expect(frostLine(week(0, 8))).toBeNull();
  });

  it("adds the irrigation job after the model's own urgent jobs", () => {
    const m = buildFarmerModel(
      withModel({
        header: { ...base.header, stageText: null },
        thisWeek: [],
        doFirst: base.doFirst.filter((t) => t.category !== 'irrigate'),
      }),
      { ...MAPS, water: fakeMap('water', [0.5, 0.2, 0.3]) },
    );
    const water = m.actions.findIndex((a) => a.icon === 'water');
    expect(water).toBeGreaterThan(-1);
    expect(m.actions.filter((a) => a.priority === 'high')).toHaveLength(1);
  });
});

describe('buildFarmerReport', () => {
  it('builds a page from a bare report input without throwing', () => {
    const out = buildFarmerReport({ cells: [], generatedAt: new Date('2024-02-16T09:30:00Z') });
    expect(pages(out)).toHaveLength(2);
    expect(out).toContain('1800-180-1551');
  });

  it('names the file after the analysis period', () => {
    const request: FarmAnalysisRequest = {
      farm_geojson: { type: 'FeatureCollection', features: [] },
      start_date: '2024-01-01',
      end_date: '2024-02-15',
      crop_category: 'cereals_c3_temperate',
      grid_size: 50,
    };
    expect(farmerReportFilename(request, new Date())).toBe(
      'farmland-farmer-report-2024-01-01_to_2024-02-15.html',
    );
    expect(farmerReportFilename(null, new Date('2024-02-16T09:30:00Z'))).toBe(
      'farmland-farmer-report-2024-02-16.html',
    );
  });
});

describe('no crop picture', () => {
  const unseen: FieldMaps = { ...MAPS, health: null };

  it('says "No clear picture" in the crop box when the health map is missing', () => {
    const m = buildFarmerModel(exampleSummaryModel, unseen);
    const crop = m.tiles.find((t) => t.id === 'crop');
    expect(crop?.word).toBe('No clear picture');
    expect(crop?.tone).toBe('grey');
    expect(crop?.line).toBe(NO_CROP_PICTURE);
    expect(m.cropUnseen).toBe(true);
  });

  it('explains the missing crop health map on page 1', () => {
    const html = renderFarmerHtml(buildFarmerModel(exampleSummaryModel, unseen), {
      geometry: exampleGeometry,
    });
    expect(html).toContain('class="missing"');
    expect(html).toContain('no clear crop picture this time');
  });

  it('keeps the crop word and shows no note when the health map is there', () => {
    const m = buildFarmerModel(exampleSummaryModel, MAPS);
    expect(m.cropUnseen).toBe(false);
    expect(m.tiles.find((t) => t.id === 'crop')?.word).not.toBe('No clear picture');
    expect(renderFarmerHtml(m, { geometry: exampleGeometry })).not.toContain('class="missing"');
  });
});
