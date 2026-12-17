import { describe, expect, it } from 'vitest';
import { nth } from '../test-support';
import { exampleGeometry, exampleSummaryModel } from './fixtures';
import type { Rated, SummaryModel } from './model';
import { weatherFitsPage1 } from './page-fit';
import { renderSummaryHtml } from './render';

const options = { geometry: exampleGeometry };
const full = renderSummaryHtml(exampleSummaryModel, options);

const EMPTY: SummaryModel = {
  header: {
    title: 'Summary and action report',
    crop: null,
    cropCategory: null,
    areaHa: null,
    cellCount: 0,
    gridSizeM: null,
    periodStart: null,
    periodEnd: null,
    satelliteDate: null,
    forecastDate: null,
    generatedAt: '2026-12-01T09:30:00.000Z',
  },
  bottomLine: { status: 'nodata', statusLabel: 'Not enough data', sentences: [] },
  doFirst: [],
  thisWeek: [],
  nothingUrgentText: null,
  watch: [],
  weather: {
    available: false,
    days: [],
    pastRainMm: null,
    nextRainMm: null,
    irrigationLine: null,
    sprayLine: null,
    adviceLines: [],
    unavailableText: null,
  },
  findings: [],
  areaScores: [],
  map: {
    layer: 'none',
    caption: '',
    cells: [],
    legend: [],
    markBadCells: false,
    zones: [],
    scatteredNote: null,
  },
  notChecked: [],
  confidence: { level: 'Low', line: '', limit: '' },
  nextCheck: { date: null, text: '' },
  glossary: [],
  disclaimer: '',
  methodNote: null,
};

const healthy: SummaryModel = {
  ...exampleSummaryModel,
  bottomLine: {
    status: 'healthy',
    statusLabel: 'Healthy',
    sentences: ['Your field looks healthy.', 'Nothing urgent; keep walking the field.'],
  },
  doFirst: [],
  thisWeek: [],
  nothingUrgentText: 'Nothing urgent. Keep walking the field and re-check on 8 Dec.',
  watch: [],
  map: { ...exampleSummaryModel.map, zones: [], scatteredNote: null },
};

const attention: SummaryModel = {
  ...exampleSummaryModel,
  bottomLine: {
    status: 'attention',
    statusLabel: 'Needs attention',
    sentences: ['Most of your field needs attention.'],
  },
};

const noForecast: SummaryModel = {
  ...exampleSummaryModel,
  weather: {
    ...EMPTY.weather,
    unavailableText:
      'Forecast not available. Check a local forecast before irrigating or spraying.',
  },
};

const tiny: SummaryModel = {
  ...exampleSummaryModel,
  header: { ...exampleSummaryModel.header, areaHa: 0.3, cellCount: 3 },
  doFirst: exampleSummaryModel.doFirst.map((item) => ({ ...item, cellCount: 1, totalCells: 3 })),
  map: {
    ...exampleSummaryModel.map,
    cells: exampleSummaryModel.map.cells.slice(0, 3),
    zones: [],
    scatteredNote: null,
    markBadCells: false,
  },
};

const NAMES = [
  'Bottom line',
  'Do this first',
  'This week and next',
  'Watch',
  'Weather in the next 7 days',
  'How the field is doing',
  'What we could not check',
  'How sure are we',
  'Next check',
];

const text = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/, '');
const headings = (html: string, level: number): string[] =>
  [
    ...text(html).matchAll(
      new RegExp(`<h${String(level)}[^>]*>([\\s\\S]*?)</h${String(level)}>`, 'g'),
    ),
  ].map((m) =>
    (m[1] ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );

describe('renderSummaryHtml: the full example', () => {
  it('is a self-contained html document with a title naming the crop and dates', () => {
    expect(full.startsWith('<!doctype html><html lang="en">')).toBe(true);
    expect(full).toContain('<meta charset="utf-8">');
    expect(full).toContain(
      '<title>Summary and action report - Wheat (Gehu) - 1 Nov 2026 to 30 Nov 2026</title>',
    );
  });

  it('has every section', () => {
    const h2 = headings(full, 2);
    for (const name of NAMES) expect(h2).toContain(name);
    expect(h2).toContain('Words used');
    expect(full).toContain('class="disc"');
    expect(full).toContain('Generated 1 Dec 2026');
    expect(full).toContain('Page 1');
    expect(full).toContain('Page 2');
  });

  it('shows the header facts', () => {
    expect(full).toContain('2.81 ha, 67 cells of 40 m');
    expect(full).toContain('20 Nov (11 days old)');
    expect(full).toContain('Cereals, cool season');
  });

  it('shows the status as a word and a symbol', () => {
    expect(full).toMatch(
      /<span class="status b-medium"><span class="sym" aria-hidden="true">!<\/span>Mixed<\/span>/,
    );
  });

  it('boxes the first items with priority as a word and bars, numbered from 1', () => {
    expect(full.match(/<li class="todo">/g)).toHaveLength(3);
    expect(full).toContain('Irrigate the dry zones tomorrow morning');
    expect(full).toContain(
      '<span class="bars" aria-hidden="true"><i class="on"></i><i class="on"></i><i class="on"></i></span>High',
    );
    expect(full).toContain('<i class="on"></i><i class="on"></i><i></i></span>Medium');
    expect(full).toContain('<i class="on"></i><i></i><i></i></span>Low');
  });

  it('puts the later items in a table that continues the numbering', () => {
    expect(full).toContain('<table class="week">');
    expect(full.match(/<tr><th scope="row"><span class="n" aria-hidden="true">/g)).toHaveLength(2);
    expect(full).toContain('aria-hidden="true">4</span>Top up nitrogen');
    expect(full).toContain('aria-hidden="true">5</span>Check the south-west corner');
  });

  it('draws seven weather cards and the rain and advice lines', () => {
    expect(full.match(/<li class="day">/g)).toHaveLength(7);
    expect(full).toContain('Good days to irrigate:');
    expect(full).toContain('Good hours to spray:');
    expect(full).toContain('3.2 mm in the last 5 days, 16.1 mm expected in the next 7');
    expect(full).toContain('Cold nights');
  });

  it('shows five area scores with word and symbol', () => {
    expect(/<ul class="scores">[\s\S]*?<\/ul>/.exec(full)?.[0].match(/<li class=/g)).toHaveLength(
      5,
    );
    expect(full).toMatch(/<span class="sym" aria-hidden="true">×<\/span>Bad/);
    expect(full).toMatch(/<span class="sym" aria-hidden="true">○<\/span>Dry/);
    expect(full).toContain('* Same across the whole farm.');
    expect(full).toContain('Overall score of each area');
  });

  it('draws the map with zone letters, bad-cell marks, legend and the zone table', () => {
    const svg = /<svg class="field-map"[\s\S]*?<\/svg>/.exec(full)?.[0] ?? '';
    expect(svg).toContain('role="img"');
    expect(svg).toContain('aria-label="Map of the field.');
    expect(svg).toContain('<title>Map of the field.');
    expect(svg.match(/<path d=/g)?.length).toBeGreaterThan(70);
    expect(svg.match(/dominant-baseline="central">×<\/text>/g)).toHaveLength(15);
    expect(svg).toContain('>A</text>');
    expect(svg).toContain('>B</text>');
    expect(full).toContain('aria-label="Map key"');
    expect(full).toContain('Hidden by cloud or no data');
    expect(full).toContain('<table class="zones">');
    expect(full).toContain('North-east part');
    expect(full).toContain('Scattered spots (6% of the field)');
    expect(full).toContain('0.58 ha, 14%');
  });

  it('uses the palette colours of the chosen mode', () => {
    expect(full).toContain('--good:#66bd63');
    expect(full).toContain('--bad:#a50026');
    const cb = renderSummaryHtml(exampleSummaryModel, {
      geometry: exampleGeometry,
      paletteMode: 'colourblind',
    });
    expect(cb).toContain('--good:#6ece58');
    expect(cb).toContain('--bad:#440154');
    expect(cb).toContain('fill="#440154"');
    expect(cb).not.toContain('fill="#a50026"');
  });

  it('lists findings, gaps, confidence, next check, glossary and disclaimer', () => {
    expect(full).toContain('Crop cover is Medium (NDVI 0.52)');
    // A part that could not be checked is listed once, under "What we could not check".
    expect(full).not.toContain('Terrain');
    expect(full).toContain('Ground height and low spots:');
    expect(full).toContain('Confidence: Medium. One clear picture from 20 Nov');
    expect(full).toContain('cannot see pests, disease');
    expect(full).toContain('Next check: on or after Tue 8 Dec');
    expect(full).toContain('<dt>Vigour (NDVI)</dt>');
    expect(full).toContain('it does not diagnose');
    expect(full).toContain('reference platform');
  });
});

describe('renderSummaryHtml: print and page structure', () => {
  it('declares A4 with 12 mm margins and a forced break before page 2', () => {
    expect(full).toContain('@page{size:A4;margin:12mm}');
    expect(full).toContain('@media print{');
    expect(full).toContain('break-before:page');
    expect(full).toContain('<section class="page page-break" id="page-2"');
    expect(full.match(/<section class="page( |")/g)).toHaveLength(2);
    expect(full).toContain('break-inside:avoid');
  });

  it('keeps boxes and table rows together', () => {
    expect(full).toContain('.todo{');
    expect(full).toMatch(/\.todo\{[^}]*break-inside:avoid/);
    expect(full).toContain('tr{break-inside:avoid}');
  });

  it('is light and print oriented: no dark scheme rule', () => {
    expect(full).toContain('color-scheme:light');
    expect(full).not.toContain('prefers-color-scheme');
  });
});

describe('renderSummaryHtml: accessibility basics', () => {
  it('has one h1 and h2 sections, no skipped levels', () => {
    expect(headings(full, 1)).toEqual(['Summary and action report']);
    const order = [...text(full).matchAll(/<h([1-6])[ >]/g)].map((m) => Number(m[1]));
    expect(order[0]).toBe(1);
    for (let i = 1; i < order.length; i += 1) {
      expect((order[i] ?? 0) - (order[i - 1] ?? 0)).toBeLessThanOrEqual(1);
    }
  });

  it('uses header, main, footer, ordered list and table headers with scope', () => {
    expect(full).toContain('<header class="masthead">');
    expect(full).toContain('<main>');
    expect(full.match(/<footer class="foot">/g)).toHaveLength(2);
    expect(full).toContain('<ol class="first">');
    expect(full).toContain('<th scope="col" class="c-act">Action</th>');
    expect(full).toContain('<th scope="col" class="c-prio">Priority</th>');
    expect(full).toContain('<th scope="row">');
    expect(full).not.toMatch(/<th>/);
  });

  it('gives every svg a role and a label', () => {
    for (const svg of full.match(/<svg[^>]*>/g) ?? []) {
      expect(svg).toContain('role="img"');
      expect(svg).toContain('aria-label=');
    }
  });

  it('marks decorative symbols and bars as hidden from screen readers', () => {
    expect(full).toContain('<span class="no" aria-hidden="true">1</span>');
    expect(full).toContain('class="rainbar" aria-hidden="true"');
  });
});

describe('renderSummaryHtml: safety', () => {
  const evil = '<script>alert(1)</script>';
  // A band the type does not allow, as bad data from outside could carry it.
  const unknownBand = 'x' as unknown as Rated['band'];
  const hostile: SummaryModel = {
    ...exampleSummaryModel,
    header: { ...exampleSummaryModel.header, title: evil, crop: `${evil} & "x"` },
    bottomLine: { status: 'mixed', statusLabel: evil, sentences: [evil] },
    doFirst: [
      {
        ...nth(exampleSummaryModel.doFirst, 0),
        action: evil,
        where: evil,
        why: evil,
        whenLabel: evil,
      },
    ],
    thisWeek: [{ ...nth(exampleSummaryModel.thisWeek, 0), action: evil }],
    watch: [{ text: evil }],
    weather: {
      ...exampleSummaryModel.weather,
      days: [{ label: evil, tmaxC: 1, tminC: 0, rainMm: 0, windKmh: 1, flag: evil }],
      irrigationLine: evil,
      sprayLine: evil,
      adviceLines: [evil],
    },
    findings: [
      {
        id: 'vigour',
        title: evil,
        sentence: evil,
        rated: { word: evil, symbol: evil, band: 'good' },
        available: true,
      },
    ],
    areaScores: [
      {
        name: evil,
        rated: { word: evil, symbol: evil, band: unknownBand },
        scoreText: evil,
        isFieldWide: true,
      },
    ],
    map: {
      ...exampleSummaryModel.map,
      caption: evil,
      legend: [{ cls: 'good', symbol: evil, label: evil }],
      zones: [
        {
          letter: evil,
          name: evil,
          areaHa: 1,
          sharePct: 5,
          flags: [evil],
          centroid: [77.001, 27.999],
        },
      ],
      scatteredNote: evil,
    },
    notChecked: [{ what: evil, reason: evil }],
    confidence: { level: 'High', line: evil, limit: evil },
    nextCheck: { date: null, text: evil },
    glossary: [{ term: evil, meaning: evil }],
    disclaimer: evil,
    methodNote: evil,
  };
  const html = renderSummaryHtml(hostile, options);

  it('escapes every dynamic string', () => {
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&amp; &quot;x&quot;');
    expect(html).not.toContain('<script');
  });

  it('falls back to the neutral band for an unknown band', () => {
    expect(html).toContain('class="chip b-none"');
  });

  it('ignores a map image that is not a PNG data url', () => {
    const bad = renderSummaryHtml(exampleSummaryModel, {
      mapImage: 'javascript:alert(1)',
    });
    expect(bad).not.toContain('javascript:');
    expect(bad).toContain('Not available:');
    const good = renderSummaryHtml(exampleSummaryModel, { mapImage: 'data:image/png;base64,AAAA' });
    expect(good).toContain('<img class="map-img" src="data:image/png;base64,AAAA"');
  });
});

describe('renderSummaryHtml: nothing external, no platform name', () => {
  const variants: [string, SummaryModel][] = [
    ['full', exampleSummaryModel],
    ['healthy', healthy],
    ['attention', attention],
    ['no forecast', noForecast],
    ['tiny', tiny],
    ['empty', EMPTY],
  ];

  it.each(variants)('%s: has no external url and never says Farmonaut', (_name, model) => {
    const html = renderSummaryHtml(model, options);
    const urls = html.match(/https?:\/\/[^\s"'<>)]*/g) ?? [];
    expect(urls.filter((u) => u !== 'http://www.w3.org/2000/svg')).toEqual([]);
    expect(html).not.toMatch(/farmonaut/i);
    expect(html).not.toMatch(/<(script|link|iframe)\b/i);
    expect(html).not.toContain('@import');
    expect(html).not.toMatch(/src="(?!data:image\/png)/);
  });
});

describe('renderSummaryHtml: missing and special cases', () => {
  it('healthy and nothing urgent: replaces the boxes and leaves the table out', () => {
    const html = renderSummaryHtml(healthy, options);
    expect(html).toContain(
      '<p class="calm">Nothing urgent. Keep walking the field and re-check on 8 Dec.</p>',
    );
    expect(html).not.toContain('<ol class="first">');
    expect(html).not.toContain('<table class="week">');
    expect(html).not.toContain('>Watch</h2>');
    expect(html).not.toContain('<table class="zones">');
    expect(html).toMatch(/<span class="status b-good">.*Healthy/);
  });

  it('needs attention: red-end chip with a cross', () => {
    const html = renderSummaryHtml(attention, options);
    expect(html).toMatch(
      /<span class="status b-bad"><span class="sym" aria-hidden="true">×<\/span>Needs attention/,
    );
  });

  it('no forecast: says so in a grey line instead of the strip', () => {
    const html = renderSummaryHtml(noForecast, options);
    expect(html).not.toContain('<ul class="days">');
    expect(html).toContain(
      '<p class="na">Forecast not available. Check a local forecast before irrigating or spraying.</p>',
    );
    const none = renderSummaryHtml(
      { ...noForecast, weather: { ...noForecast.weather, unavailableText: null } },
      options,
    );
    expect(none).toContain('Check a local forecast before irrigating or spraying.');
  });

  it('tiny field: shows cell counts and no zone table', () => {
    const html = renderSummaryHtml(tiny, options);
    expect(html).not.toContain('1 of 3 cells');
    expect(html).not.toContain('<table class="zones">');
    expect(html).not.toContain('dominant-baseline="central">×</text>');
  });

  it('no map layer: the map block is replaced by a grey line', () => {
    const html = renderSummaryHtml(
      { ...exampleSummaryModel, map: { ...exampleSummaryModel.map, layer: 'none' } },
      options,
    );
    expect(html).not.toContain('<svg class="field-map"');
    expect(html).toContain('<b>Not available:</b> the field map could not be drawn.');
  });

  it('no geometry: the map is replaced by a grey line', () => {
    const html = renderSummaryHtml(exampleSummaryModel);
    expect(html).not.toContain('<svg class="field-map"');
    expect(html).toContain('the field map could not be drawn');
  });

  it('rsm layer: neutral colours, not the good-to-bad ones', () => {
    const html = renderSummaryHtml(
      {
        ...exampleSummaryModel,
        map: {
          ...exampleSummaryModel.map,
          layer: 'rsm',
          legend: [
            { cls: 'bad', symbol: '○', label: 'Dry' },
            { cls: 'medium', symbol: '◐', label: 'Adequate' },
            { cls: 'good', symbol: '●', label: 'Wet' },
          ],
        },
      },
      options,
    );
    expect(html).toContain('fill="#8c5a1a"');
    expect(html).toContain('fill="#2f6fa8"');
    expect(html).toContain('>Dry</li>');
  });

  it('all sections missing: still two pages, with grey lines and the disclaimer', () => {
    const html = renderSummaryHtml(EMPTY);
    expect(html.match(/<section class="page( |")/g)).toHaveLength(2);
    expect(html).toContain('Not enough data');
    expect(html).toContain(
      '<b>Not available:</b> no actions could be worked out from this analysis.',
    );
    expect(html).toContain('Forecast not available.');
    expect(html).toContain('<b>Not available:</b> no area scores could be worked out.');
    expect(html).toContain('<b>Not available:</b> no field findings could be worked out.');
    expect(html).toContain('the field map could not be drawn');
    expect(html).toContain('Nothing was left out of this check.');
    expect(html).toContain('Confidence: Low.');
    expect(html).toContain('<b>Not available:</b> no date for the next check.');
    expect(html).toContain('it does not diagnose');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('<td>0</td>');
  });

  it('a long to-do list adds rows instead of clipping', () => {
    const base = nth(exampleSummaryModel.thisWeek, 0);
    const many = Array.from({ length: 9 }, (_, i) => ({ ...base, id: `x${String(i)}` }));
    const html = renderSummaryHtml({ ...exampleSummaryModel, thisWeek: many }, options);
    expect(html.match(/<span class="n" aria-hidden="true">/g)).toHaveLength(9);
    expect(html).not.toMatch(/overflow:hidden;max-height/);
  });

  it('shows at most seven weather cards', () => {
    const day = nth(exampleSummaryModel.weather.days, 0);
    const days = Array.from({ length: 10 }, () => day);
    const html = renderSummaryHtml(
      { ...exampleSummaryModel, weather: { ...exampleSummaryModel.weather, days } },
      options,
    );
    expect(html.match(/<li class="day">/g)).toHaveLength(7);
  });
});

describe('renderSummaryHtml: flow and wording', () => {
  it('names the satellite picture with the model text, else the date', () => {
    expect(full).toContain('<dd>20 Nov (11 days old)</dd>');
    const noText = renderSummaryHtml(
      { ...exampleSummaryModel, header: { ...exampleSummaryModel.header, satelliteText: null } },
      options,
    );
    expect(noText).toContain('<dd>20 Nov 2026</dd>');
    const none = renderSummaryHtml(
      {
        ...exampleSummaryModel,
        header: { ...exampleSummaryModel.header, satelliteText: null, satelliteDate: null },
      },
      options,
    );
    expect(none).toContain('<dt>Satellite picture</dt><dd>not available</dd>');
  });

  it('says No rain for a dry day, with a glyph that is not a soil-moisture symbol', () => {
    expect(full).toContain('No rain');
    expect(full).toContain('<span aria-hidden="true">☼ </span>No rain');
    expect(full).toContain('Each day: high / low temperature, rain and wind.');
    expect(full).toContain('<span class="lo"><span class="sr"> Low </span>/ 16°C</span>');
  });

  it('skips findings that are not available instead of printing a second Not available line', () => {
    const html = renderSummaryHtml(
      {
        ...exampleSummaryModel,
        findings: [
          ...exampleSummaryModel.findings,
          {
            id: 'terrain',
            title: 'Slope and low spots',
            sentence: '',
            rated: { word: 'Not rated', symbol: '–', band: 'none' },
            available: false,
          },
        ],
      },
      options,
    );
    expect(html).not.toContain('Slope and low spots');
  });

  it('caps the things not checked at five and says how many more', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ what: `Part ${String(i)}`, reason: 'x' }));
    const html = renderSummaryHtml({ ...exampleSummaryModel, notChecked: many }, options);
    expect(html).toContain('Part 4');
    expect(html).not.toContain('Part 5');
    expect(html).toContain('and 3 more things we could not check');
  });

  it('puts the disclaimer inside How sure are we, once', () => {
    const conf = /<section class="sec conf">[\s\S]*?<\/section>/.exec(full)?.[0] ?? '';
    expect(conf).toContain('class="disc"');
    expect(full.match(/class="disc"/g)).toHaveLength(1);
  });

  it('keeps the weather strip on page 1 when there is room, else on page 2', () => {
    expect(weatherFitsPage1(healthy)).toBe(true);
    const onPage1 = renderSummaryHtml(healthy, options);
    const p1 = onPage1.slice(onPage1.indexOf('id="page-1"'), onPage1.indexOf('id="page-2"'));
    expect(p1).toContain('<ul class="days">');
    const longText = 'x'.repeat(240);
    const long = {
      ...exampleSummaryModel,
      thisWeek: Array.from({ length: 9 }, () => ({
        ...nth(exampleSummaryModel.thisWeek, 0),
        action: longText,
      })),
    };
    expect(weatherFitsPage1(long)).toBe(false);
    const onPage2 = renderSummaryHtml(long, options);
    const q2 = onPage2.slice(onPage2.indexOf('id="page-2"'));
    expect(q2).toContain('<ul class="days">');
    expect(q2).toContain('wx-compact');
    expect(onPage2.slice(0, onPage2.indexOf('id="page-2"'))).not.toContain('<ul class="days">');
  });

  it('uses non-breaking spaces in the field fact', () => {
    expect(full).not.toContain('2.81 ha');
  });
});
