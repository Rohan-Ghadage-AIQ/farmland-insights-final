import { describe, expect, it } from 'vitest';
import type { FarmAnalysisRequest, FarmFeatureCollection } from '@/domain';
import type { SummaryModel } from '../summary-report/model';
import { exampleGeometry, exampleSummaryModel } from '../summary-report/fixtures';
import type { FieldMaps } from './layers';
import { acresText, buildFieldMaps } from './layers';
import type { LayerInput } from '../report-html';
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
  shortWhere,
  statusOfBand,
  NO_CROP_PICTURE,
} from './build';
import {
  buildFarmerReport,
  farmerReportFilename,
  farmViewBounds,
  locationTextFromFarm,
  renderFarmerHtml,
} from './index';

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
  soil: null,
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
      expect(a.what.split(' ').length).toBeLessThanOrEqual(12);
      expect(a.what).not.toMatch(/\b(and|or|the|to|of|in|how|well)$/i);
    }
  });

  it('keeps no actions when none are due and draws no nothing-urgent line', () => {
    const m = buildFarmerModel(
      withModel({ doFirst: [], thisWeek: [], nothingUrgentText: 'Nothing urgent.' }),
    );
    expect(m.actions).toEqual([]);
    expect(render(withModel({ doFirst: [], thisWeek: [] }))).not.toContain('Nothing urgent');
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
      'Spray early morning only, in calm dry weather. Best days: Mon, Tue, Wed.',
    ]);
    expect(m.weather.days[4]).toEqual({
      label: 'Sat 5 Dec',
      high: 30,
      low: 19,
      rainMm: 12,
      windy: true,
    });
  });

  it('lists at most three irrigate days', () => {
    const m = buildFarmerModel(
      withModel({
        weather: {
          ...base.weather,
          irrigationLine: 'Mon 30 Nov, Tue 1 Dec, Wed 2 Dec, Thu 3 Dec',
          sprayLine: null,
        },
      }),
    );
    expect(m.weather.advice).toContain('Irrigate only if soil is dry: Mon, Tue or Wed.');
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
    const spray = m.weather.advice.find((a) => a.startsWith('Spray early morning only')) ?? '';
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
    const spray = m.weather.advice.find((a) => a.startsWith('Spray early morning only')) ?? '';
    expect(spray).toMatch(new RegExp(`Best days: ${first.slice(0, 3)}\\.$`));
  });

  it('gives no rain total when some days have no rain data', () => {
    const days = base.weather.days.map((d, i) => ({ ...d, rainMm: i === 0 ? 0 : null }));
    const m = buildFarmerModel(withModel({ weather: { ...base.weather, days, nextRainMm: 0 } }));
    expect(m.weather.advice.join(' ')).not.toMatch(/rain this week|No rain expected/i);
  });

  it('never leaves an action empty when it is only a dose', () => {
    expect(shortAction('50 kg urea per acre.')).toBe('Ask KVK for the right feed amount.');
  });

  it('rewrites MAD percentages, strips other percentages and rounds decimals in shortAction', () => {
    expect(shortAction("Irrigate when 50% of the soil's usable water is used.")).toBe(
      'Irrigate when much usable soil water is used',
    );
    expect(shortAction('Check soil when moisture falls under 30% level today.')).toBe(
      'Check soil when moisture falls under level today',
    );
    const decimal = shortAction('Check soil at 2.5 cm depth today.');
    expect(decimal).toBe('Check soil at 3 cm depth today');
    expect(decimal).not.toMatch(/\d\.\d|%/);
  });

  it('caps shortAction at 12 words, including the comma head', () => {
    const capped = shortAction(
      'Walk around the whole field slowly and check each corner for dry pale plants.',
    );
    expect(capped).toBe('Walk around the whole field slowly and check each corner for dry');
    expect(capped.split(' ')).toHaveLength(12);
    expect(
      shortAction(
        'Walk slowly around the north-east part, then check every plant for yellowing or damage today.',
      ),
    ).toBe('Walk slowly around the north-east part');
    const longHead = shortAction(
      'Walk slowly around the whole big field and check every single corner carefully, then water dry plants.',
    );
    expect(longHead).toBe('Walk slowly around the whole big field and check every single corner');
    expect(longHead.split(' ')).toHaveLength(12);
  });

  it('strips cell counts from shortWhere', () => {
    expect(shortWhere('whole field (all 8121 cells)')).toBe('Whole field');
    expect(shortWhere('812 of 8121 cells')).toBe('Some parts');
    expect(shortWhere('About 812 of 8121 cells, mostly the north-east part')).toBe(
      'North-east part',
    );
    for (const where of ['whole field (all 8121 cells)', '812 of 8121 cells']) {
      expect(shortWhere(where)).not.toMatch(/cells/i);
    }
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
    expect(pages(html)).toHaveLength(5);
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

  it('has exactly five A4 pages', () => {
    expect(pages(html)).toHaveLength(5);
    expect(pages(render(young))).toHaveLength(5);
    expect(html).toContain('size: A4');
  });

  it('has no Remember box with the KVK and Kisan Centre reminders', () => {
    expect(html).not.toContain('Ask KVK, or call Kisan Centre 1800-180-1551. Free, 6 am to 10 pm.');
    expect(html).not.toContain('1800-180-1551');
    expect(html).not.toContain('It cannot name a disease or pest.');
    expect(html).not.toContain('The satellite shows where to look. Your eyes decide.');
  });

  it('uses no index names, decimals or percentages in the text', () => {
    for (const page of [html, render(young)]) {
      const text = textOf(page);
      expect(text).not.toMatch(/\b(NDVI|NDRE|NDMI|SAVI|EVI)\b/);
      expect(text).not.toMatch(/%/);
      // The area in hectares is the only decimal allowed; temperatures and mm are whole numbers.
      const withoutArea = text.replace(/\(\d+\.\d ha\)/g, '');
      expect(withoutArea).not.toMatch(/\d\.\d/);
      expect(text).not.toMatch(/\b(priority|why)\b/i);
    }
  });

  it('draws the crop health and water maps with acres per colour and no thresholds', () => {
    // Page-1 farm-boundary map plus the health and water overlay maps; the soil map is missing here.
    expect(html.match(/<svg/g)?.length).toBe(3);
    const text = textOf(html);
    expect(text).toMatch(/Crop health[\s\S]*Healthy[\s\S]*23 acres/);
    expect(text).toMatch(/Water[\s\S]*Dry: needs water[\s\S]*2 acres/);
    expect(html).not.toContain('0.6 or more');
  });

  it('shows three traffic-light boxes at the top', () => {
    const text = textOf(html);
    expect(text).toMatch(/Crop health[\s\S]*Water[\s\S]*Enough water[\s\S]*Weather/);
  });

  it('shows the not-seen notes without maps, still with five pages', () => {
    const none = render(base, { health: null, soil: null, water: null, change: null });
    expect(none).toContain('class="missing"');
    expect(none).toContain('Satellite could not check soil wetness clearly. Check by hand.');
    expect(none).toContain('Satellite could not see leaf water clearly.');
    // Only page 1's farm-boundary map is drawn; pages 2-4 have no picture map.
    expect(none.match(/<svg/g)?.length).toBe(1);
    expect(pages(none)).toHaveLength(5);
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
    expect(acresText(0.5, 5)).toBe('3 acres');
    expect(acresText(0.14, 10)).toBe('1 acre');
    expect(acresText(0.15, 10)).toBe('2 acres');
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

  it('builds health, soil, water and change maps with shares that add up', () => {
    const maps = buildFieldMaps(input, false, [], 10);
    for (const map of [maps.health, maps.soil, maps.water, maps.change]) {
      expect(map).not.toBeNull();
      const total = (map?.legend ?? []).reduce((sum, l) => sum + l.share, 0);
      expect(total).toBeCloseTo(1);
    }
    expect(maps.health?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(10 / 70);
    // Water is leaf water (NDMI): first 20 cells at -0.2 are class c.
    expect(maps.water?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(20 / 70);
    // Soil is radar RSM: first 35 cells at 0.1 are dry (c), the rest at 0.7 are wet (a).
    expect(maps.soil?.legend.find((l) => l.cls === 'a')?.share).toBeCloseTo(35 / 70);
    expect(maps.soil?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(35 / 70);
    expect(maps.change?.legend.find((l) => l.cls === 'c')?.word).toBe('Worse than usual');
  });

  // Split expectation (was: one water map switched to radar for a young crop): soil now
  // carries the radar reading on its own page, and water stays NDMI leaf water even for
  // a young crop, with the bare-soil caveat in its note.
  it('uses radar soil wetness and NDMI leaf water for a young crop', () => {
    const maps = buildFieldMaps(input, true, [], 10);
    expect(maps.soil?.id).toBe('soil');
    expect(maps.soil?.source).toBe('radar');
    expect(maps.soil?.title).toBe('Soil moisture');
    expect(maps.soil?.question).toBe('Where is the soil dry?');
    expect(maps.soil?.note).toBe(
      'Wetness compared with this field in past years. Only a guide - check by hand.',
    );
    expect(maps.soil?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(35 / 70);
    expect(maps.soil?.legend.map((l) => l.word)).toEqual(['Wet soil', 'Medium soil', 'Dry soil']);
    expect(maps.water?.source).toBe('optical');
    expect(maps.water?.note).toBe(
      'Water in the leaves. On a young crop this also shows bare soil.',
    );
    expect(maps.water?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(20 / 70);
    expect(maps.water?.legend.find((l) => l.cls === 'b')?.word).toBe('Some parts drying');
    expect(maps.health?.legend.map((l) => l.word)).toEqual([
      'Thicker crop',
      'Some weak parts',
      'Thinner crop',
    ]);
    expect(maps.health?.note).toContain('Young crop: thin cover is normal now.');
  });

  it('puts the wettest soil in class a and the most leaf water in class a', () => {
    const remapped = cells.map((cell, i) => ({
      ...cell,
      properties: {
        ...cell.properties,
        raw_metrics: {
          ...cell.properties.raw_metrics,
          // RSM: 40 cells wet (0.7), 1 cell exactly on the 0.6 cut (medium: neutral
          // bands need strictly above 0.6 to be wet), 9 medium (0.45), 20 dry (0.1).
          rsm: i < 40 ? 0.7 : i === 40 ? 0.6 : i < 50 ? 0.45 : 0.1,
          // NDMI: 35 cells with most leaf water (0.5), 15 medium (0.3), 20 dry (-0.2).
          ndmi: i < 35 ? 0.5 : i < 50 ? 0.3 : -0.2,
        },
      },
    }));
    const maps = buildFieldMaps({ ...input, cells: remapped }, false, [], 10);
    expect(maps.soil?.legend.map((l) => l.word)).toEqual(['Wet soil', 'Medium soil', 'Dry soil']);
    expect(maps.soil?.legend.find((l) => l.cls === 'a')?.share).toBeCloseTo(40 / 70);
    expect(maps.soil?.legend.find((l) => l.cls === 'b')?.share).toBeCloseTo(10 / 70);
    expect(maps.soil?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(20 / 70);
    expect(maps.water?.legend.map((l) => l.word)).toEqual([
      'Leaves have water',
      'Some parts drying',
      'Leaves look dry',
    ]);
    expect(maps.water?.legend.find((l) => l.cls === 'a')?.share).toBeCloseTo(35 / 70);
    expect(maps.water?.legend.find((l) => l.cls === 'b')?.share).toBeCloseTo(15 / 70);
    expect(maps.water?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(20 / 70);
    expect(maps.water?.title).toBe('Water in crop');
    expect(maps.water?.question).toBe('Does my crop need water?');
    expect(maps.water?.note).toBe(
      'Water in the crop leaves. Thin or yellow crop can also look dry.',
    );
  });

  it('leaves soil out when radar is unavailable, but keeps NDMI water', () => {
    const maps = buildFieldMaps(
      {
        ...input,
        radar: { reference_passes: 0, reference_months: 0, confidence: 'unavailable' },
      },
      true,
      [],
      10,
    );
    expect(maps.soil).toBeNull();
    expect(maps.water).not.toBeNull();
    expect(maps.water?.source).toBe('optical');
    expect(maps.water?.legend.find((l) => l.cls === 'c')?.share).toBeCloseTo(20 / 70);
  });

  it('leaves water out below NDMI coverage, but keeps radar soil', () => {
    // NDMI on only 3 of 70 cells: under the 20% not-available coverage cut-off.
    const sparse = cells.map((cell, i) => ({
      ...cell,
      properties: {
        ...cell.properties,
        raw_metrics: {
          ndvi: cell.properties.raw_metrics.ndvi,
          ...(i < 3 ? { ndmi: cell.properties.raw_metrics.ndmi } : null),
          rsm: cell.properties.raw_metrics.rsm,
          ndvi_anomaly_z: cell.properties.raw_metrics.ndvi_anomaly_z,
        },
      },
    }));
    const maps = buildFieldMaps({ ...input, cells: sparse }, false, [], 10);
    expect(maps.water).toBeNull();
    expect(maps.soil).not.toBeNull();
    expect(maps.soil?.legend.find((l) => l.cls === 'a')?.share).toBeCloseTo(35 / 70);
  });

  it('leaves out a map without enough values', () => {
    const bare = buildFieldMaps({ ...input, cells: exampleGeometry.cells }, false, [], 10);
    expect(bare).toEqual({ health: null, soil: null, water: null, change: null });
  });

  it('renders a full report from the input', () => {
    const html = buildFarmerReport({ ...input, request: null });
    // Page-1 farm-boundary map plus health, soil and water overlay pages; change is no page.
    expect(html.match(/<svg/g)?.length).toBe(4);
    expect(pages(html)).toHaveLength(5);
    expect(html).toContain('Soil moisture');
    expect(html).not.toContain('Better or worse than usual?');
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
    expect(t.line).toBe('11 acres look dry. Rain coming: wait, then check.');
    for (const sentence of t.line.split('. ')) {
      expect(sentence.split(/\s+/).filter((w) => w !== '').length).toBeLessThanOrEqual(12);
    }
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
    expect(frostLine(week(0, 3))).toBe('Frost risk on Mon. Light evening watering protects crop.');
    expect(frostLine(week(0, 8))).toBeNull();
    const threeColdDays: FarmerWeather = {
      available: true,
      days: ['Mon 1 Dec', 'Tue 2 Dec', 'Wed 3 Dec'].map((label) => ({
        label,
        high: 20,
        low: 3,
        rainMm: 0,
        windy: false,
      })),
      advice: [],
      unavailableText: '',
    };
    const frost = frostLine(threeColdDays) ?? '';
    expect(frost).toBe('Frost risk on Mon, Tue or Wed. Light evening watering protects crop.');
    for (const line of [frostLine(week(0, 3)) ?? '', frost]) {
      for (const sentence of line.split('. ')) {
        expect(sentence.split(/\s+/).filter((w) => w !== '').length).toBeLessThanOrEqual(12);
      }
    }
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
    expect(pages(out)).toHaveLength(5);
    expect(out).not.toContain('1800-180-1551');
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
      'farmland-farmer-report-2024-01-01_to_2024-02-15.pdf',
    );
    expect(farmerReportFilename(null, new Date('2024-02-16T09:30:00Z'))).toBe(
      'farmland-farmer-report-2024-02-16.pdf',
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

  it('explains the missing crop health map on the health page', () => {
    const html = renderFarmerHtml(buildFarmerModel(exampleSummaryModel, unseen), {
      geometry: exampleGeometry,
    });
    expect(html).toContain('class="missing"');
    expect(html).toContain('No clear crop picture this time');
  });

  it('keeps the crop word and shows no crop note when the health map is there', () => {
    const m = buildFarmerModel(exampleSummaryModel, MAPS);
    expect(m.cropUnseen).toBe(false);
    expect(m.tiles.find((t) => t.id === 'crop')?.word).not.toBe('No clear picture');
    expect(renderFarmerHtml(m, { geometry: exampleGeometry })).not.toContain(NO_CROP_PICTURE);
  });
});

describe('page insights and top action (5-page farmer report)', () => {
  const RICH_MAPS: FieldMaps = {
    health: fakeMap('health', [0.6, 0.3, 0.1]),
    soil: fakeMap('soil', [0.5, 0.3, 0.2]),
    water: fakeMap('water', [0.5, 0.3, 0.2]),
    change: fakeMap('change', [0.2, 0.3, 0.5]),
  };
  const wordCount = (line: string): number => line.split(/\s+/).filter((w) => w !== '').length;

  it('gives up to 3 plain lines per page for a rich fixture', () => {
    const m = buildFarmerModel(base, RICH_MAPS);
    const pages = [m.pageInsights.health, m.pageInsights.soil, m.pageInsights.water];
    for (const lines of pages) {
      expect(lines.length).toBeGreaterThanOrEqual(1);
      expect(lines.length).toBeLessThanOrEqual(3);
      for (const line of lines) {
        expect(wordCount(line)).toBeLessThanOrEqual(12);
        expect(line).not.toMatch(/\b(NDVI|NDRE|NDMI|SAVI|EVI|radar|cells?|score)\b/i);
        expect(line).not.toMatch(/%|\d\.\d/);
      }
    }
    expect(m.pageInsights.health).toEqual([
      'Some parts of your field need a look.',
      'Walk North-east part first: look for yellow or thin crop.',
      'This part is weaker than usual for this time.',
    ]);
    expect(m.pageInsights.soil).toEqual([
      '8 acres of soil look dry.',
      'Press soil from finger depth: if it crumbles, water.',
      'Water only marked parts, after the soil check.',
    ]);
    expect(m.pageInsights.water).toEqual([
      'Crop leaves look dry in some parts.',
      'Water only the marked parts, if soil is also dry.',
    ]);
  });

  it('excludes the change map from the pages', () => {
    const m = buildFarmerModel(base, RICH_MAPS);
    expect(m.maps.map((map) => map.id)).toEqual(['health', 'soil', 'water']);
  });

  it('tells the farmer to check soil by hand when there is no soil map', () => {
    const m = buildFarmerModel(base, { ...RICH_MAPS, soil: null });
    expect(m.pageInsights.soil).toEqual([
      'Satellite could not check soil wetness clearly.',
      'Press soil with your hand before watering.',
    ]);
  });

  it('says the soil has enough water when no part looks dry', () => {
    const m = buildFarmerModel(base, {
      ...RICH_MAPS,
      soil: fakeMap('soil', [0.9, 0.08, 0.02]),
    });
    expect(m.pageInsights.soil).toEqual([
      'Soil has enough water.',
      'Press soil from finger depth: if it crumbles, water.',
    ]);
  });

  it('adds the bare-soil caveat for a young crop on the water page', () => {
    const m = buildFarmerModel(young, RICH_MAPS);
    expect(m.pageInsights.water).toEqual([
      'Crop leaves look dry in some parts.',
      'Water only the marked parts, if soil is also dry.',
      'Young crop: bare soil can also look dry.',
    ]);
    expect(m.pageInsights.health[0]).toMatch(/young/i);
  });

  it('says leaves have enough water when the finding and map agree', () => {
    const wet = withModel({
      findings: base.findings.map((f) =>
        f.id === 'water'
          ? { ...f, rated: { word: 'Good', symbol: '✓', band: 'good' as const } }
          : f,
      ),
    });
    const m = buildFarmerModel(wet, {
      ...RICH_MAPS,
      water: fakeMap('water', [0.9, 0.08, 0.02]),
    });
    expect(m.pageInsights.water).toEqual(['Crop leaves have enough water.']);
  });

  it('says leaf water could not be seen when there is no water map', () => {
    const m = buildFarmerModel(base, { ...RICH_MAPS, water: null });
    expect(m.pageInsights.water).toEqual(['Satellite could not see leaf water clearly.']);
  });

  it('sets topAction to the first action, and null when there are none', () => {
    const m = buildFarmerModel(base, RICH_MAPS);
    expect(m.topAction).not.toBeNull();
    expect(m.topAction).toBe(m.actions[0]);
    const none = buildFarmerModel(
      withModel({
        doFirst: [],
        thisWeek: [],
        header: { ...base.header, stageText: null },
      }),
      MAPS,
    );
    expect(none.actions).toEqual([]);
    expect(none.topAction).toBeNull();
  });
});

describe('next check line and P1 terrain basemap', () => {
  const wordCount = (line: string): number => line.split(/\s+/).filter((w) => w !== '').length;

  it('uses the next-check date in exact long form', () => {
    const m = buildFarmerModel(
      withModel({
        nextCheck: {
          date: '2026-12-08',
          text: 'Next check: on or after Tue 8 Dec, or 3 to 5 days after irrigation or heavy rain.',
        },
      }),
    );
    expect(m.nextCheckText).toBe('Next check: 8 Dec 2026');
  });

  it('reuses a short plain text within 12 words when there is no date', () => {
    const short = buildFarmerModel(
      withModel({ nextCheck: { date: null, text: 'Walk the field again next week.' } }),
    );
    expect(short.nextCheckText).toBe('Next check: Walk the field again next week.');
    const capped = buildFarmerModel(
      withModel({
        nextCheck: {
          date: null,
          text: 'Walk the field again next week and check the north-east part carefully.',
        },
      }),
    );
    expect(capped.nextCheckText).toBe('Next check: Walk the field again next week and check the');
    expect(wordCount(capped.nextCheckText ?? '')).toBeLessThanOrEqual(12);
    // A summary text already starting "Next check:" is not prefixed twice.
    const prefixed = buildFarmerModel(
      withModel({ nextCheck: { date: null, text: 'Next check: walk the field again.' } }),
    );
    expect(prefixed.nextCheckText).toBe('Next check: walk the field again.');
  });

  it('is null without a usable date or plain text', () => {
    expect(
      buildFarmerModel(withModel({ nextCheck: { date: null, text: '' } })).nextCheckText,
    ).toBeNull();
    expect(
      buildFarmerModel(withModel({ nextCheck: { date: null, text: '   ' } })).nextCheckText,
    ).toBeNull();
    expect(
      buildFarmerModel(withModel({ nextCheck: { date: null, text: 'Check the NDVI again soon.' } }))
        .nextCheckText,
    ).toBeNull();
    expect(
      buildFarmerModel(
        withModel({ nextCheck: { date: null, text: 'Check again at 2.5 cm depth soon.' } }),
      ).nextCheckText,
    ).toBeNull();
  });

  const demLayer: LayerInput = {
    id: 'dem',
    bounds: [76.99, 27.99, 77.01, 28.01],
    width: 2,
    height: 2,
    png_base64: 'AAAA',
  };
  const rgbLayer: LayerInput = {
    id: 'rgb',
    bounds: [76.99, 27.99, 77.01, 28.01],
    width: 2,
    height: 2,
    png_base64: 'BBBB',
  };
  const terrainCells = exampleGeometry.cells.map((cell, i) => ({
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
  const terrainInput = {
    cells: terrainCells,
    farm: exampleGeometry.farm,
    generatedAt: new Date('2026-12-10T00:00:00Z'),
  };

  it('draws the DEM layer as a page-1 terrain image, preferred over RGB', () => {
    const html = buildFarmerReport({ ...terrainInput, layers: [rgbLayer, demLayer] });
    expect(html).toContain('<image');
    expect(html).toContain('data:image/png;base64,AAAA');
    expect(html).not.toContain('data:image/png;base64,BBBB');
  });

  it('falls back to RGB when the DEM layer is unusable', () => {
    const html = buildFarmerReport({
      ...terrainInput,
      layers: [{ ...demLayer, bounds: [76.99, 27.99, Number.NaN, 28.01] }, rgbLayer],
    });
    expect(html).toContain('data:image/png;base64,BBBB');
  });

  it('draws no terrain image without layers', () => {
    expect(buildFarmerReport(terrainInput)).not.toContain('<image');
    expect(buildFarmerReport({ ...terrainInput, layers: [] })).not.toContain('<image');
    expect(buildFarmerReport({ ...terrainInput, layers: null })).not.toContain('<image');
  });
});

describe('farm location text and view bounds', () => {
  function squareFarm(
    west: number,
    south: number,
    east: number,
    north: number,
  ): FarmFeatureCollection {
    return {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [west, south],
                [east, south],
                [east, north],
                [west, north],
                [west, south],
              ],
            ],
          },
        },
      ],
    };
  }

  const multiFarm: FarmFeatureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            [
              [
                [0, 0],
                [2, 0],
                [2, 2],
                [0, 2],
                [0, 0],
              ],
            ],
            [
              [
                [10, 20],
                [12, 20],
                [12, 24],
                [10, 24],
                [10, 20],
              ],
            ],
          ],
        },
      },
    ],
  };

  it('formats the square farm bbox centre at 4dp with N/E', () => {
    expect(locationTextFromFarm(squareFarm(72.0, 22.49, 72.0094, 22.4972))).toBe(
      'Location: 22.4936 N, 72.0047 E',
    );
  });

  it('formats a southern/western farm with S/W', () => {
    expect(locationTextFromFarm(squareFarm(-72.0094, -22.4972, -72.0, -22.49))).toBe(
      'Location: 22.4936 S, 72.0047 W',
    );
  });

  it('spans every polygon of a multipolygon', () => {
    // Bbox over both polygons: lng 0..12, lat 0..24.
    expect(locationTextFromFarm(multiFarm)).toBe('Location: 12.0000 N, 6.0000 E');
  });

  it('is null without finite coordinates, and ignores non-finite positions', () => {
    expect(locationTextFromFarm(null)).toBeNull();
    expect(locationTextFromFarm(undefined)).toBeNull();
    expect(locationTextFromFarm({ type: 'FeatureCollection', features: [] })).toBeNull();
    expect(
      locationTextFromFarm(squareFarm(Number.NaN, Number.NaN, Number.NaN, Number.NaN)),
    ).toBeNull();
    const partlyFinite: FarmFeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [72, 22],
                [Number.NaN, 22],
                [72.02, 22.01],
                [72, 22.01],
                [72, 22],
              ],
            ],
          },
        },
      ],
    };
    expect(locationTextFromFarm(partlyFinite)).toBe('Location: 22.0050 N, 72.0100 E');
  });

  it('expands the farm bbox by 20% on each side for the view bounds', () => {
    const bounds = farmViewBounds(squareFarm(10, 20, 20, 30));
    expect(bounds?.[0]).toBeCloseTo(8);
    expect(bounds?.[1]).toBeCloseTo(18);
    expect(bounds?.[2]).toBeCloseTo(22);
    expect(bounds?.[3]).toBeCloseTo(32);
  });

  it('guards a zero span with 0.001 degrees on that axis', () => {
    const point = farmViewBounds(squareFarm(10, 20, 10, 20));
    expect(point?.[0]).toBeCloseTo(9.999);
    expect(point?.[1]).toBeCloseTo(19.999);
    expect(point?.[2]).toBeCloseTo(10.001);
    expect(point?.[3]).toBeCloseTo(20.001);
    const line = farmViewBounds(squareFarm(10, 20, 10, 30));
    expect(line?.[0]).toBeCloseTo(9.999);
    expect(line?.[1]).toBeCloseTo(18);
    expect(line?.[2]).toBeCloseTo(10.001);
    expect(line?.[3]).toBeCloseTo(32);
  });

  it('clamps the view bounds to lng [-180, 180] and lat [-90, 90]', () => {
    const eastNorth = farmViewBounds(squareFarm(179, 89, 180, 90));
    expect(eastNorth?.[0]).toBeCloseTo(178.8);
    expect(eastNorth?.[1]).toBeCloseTo(88.8);
    expect(eastNorth?.[2]).toBe(180);
    expect(eastNorth?.[3]).toBe(90);
    const westSouth = farmViewBounds(squareFarm(-180, -90, -179, -89));
    expect(westSouth?.[0]).toBe(-180);
    expect(westSouth?.[1]).toBe(-90);
    expect(westSouth?.[2]).toBeCloseTo(-178.8);
    expect(westSouth?.[3]).toBeCloseTo(-88.8);
  });

  it('has no view bounds without finite coordinates', () => {
    expect(farmViewBounds(null)).toBeNull();
    expect(farmViewBounds(undefined)).toBeNull();
    expect(farmViewBounds({ type: 'FeatureCollection', features: [] })).toBeNull();
  });

  it('carries locationText on the model, null by default', () => {
    expect(buildFarmerModel(base).locationText).toBeNull();
    expect(buildFarmerModel(base, MAPS, null, 'Location: 22.4936 N, 72.0047 E').locationText).toBe(
      'Location: 22.4936 N, 72.0047 E',
    );
  });

  it('puts the fixture farm location line in the built report html', () => {
    const html = buildFarmerReport({
      cells: exampleGeometry.cells,
      farm: exampleGeometry.farm,
      generatedAt: new Date('2026-12-10T00:00:00Z'),
    });
    // Fixture farm ring: lng 77..77.004, lat 27.9976..28.0004; centre 77.0020 E, 27.9990 N.
    expect(html).toContain('Location: 27.9990 N, 77.0020 E');
  });
});
