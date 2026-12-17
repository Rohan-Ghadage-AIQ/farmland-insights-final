import { describe, expect, it } from 'vitest';
import type { ForecastResponse } from '@/api';
import { RATING_SYMBOLS, scaleColours } from '@/domain';
import { anomalyBandOf } from './report-pages';
import { buildHtmlReport, type ReportInput } from './report';
import { makeCell } from './test-support';

const GENERATED = new Date('2026-11-25T09:30:00Z');
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const BOUNDS: [number, number, number, number] = [74.5, 17.48, 74.55, 17.5];

function layer(id: 'rgb' | 'rgb_enhanced' | 'dem', extra: Record<string, unknown> = {}) {
  return {
    id,
    date: '2026-11-24',
    bounds: BOUNDS,
    width: 1,
    height: 1,
    png_base64: PNG_B64,
    ...extra,
  } as const;
}

const XSS = '<script>alert(1)</script>';

/** Two cells with every new metric. */
const CELLS = [
  makeCell('1', {
    metrics: {
      ndvi: 0.31,
      savi: 0.3,
      msavi2: 0.27,
      ndre: 0.2,
      cire: 1.4,
      rsm: 0.21,
      ndvi_anomaly: -0.12,
      ndvi_anomaly_z: -1.8,
      elevation_m: 512.4,
      slope_deg: 2.1,
      relative_elevation_m: -0.8,
    },
    origin: [74.5, 17.48],
  }),
  makeCell('2', {
    metrics: {
      ndvi: 0.55,
      savi: 0.5,
      msavi2: 0.45,
      ndre: 0.4,
      cire: 3.2,
      rsm: 0.72,
      ndvi_anomaly: 0.05,
      ndvi_anomaly_z: 0.6,
      elevation_m: 514.9,
      slope_deg: 3.5,
      relative_elevation_m: 1.1,
    },
    origin: [74.501, 17.48],
  }),
];

const OLD_CELLS = [
  makeCell('1', { metrics: { ndvi: 0.31, savi: 0.3, ndre: 0.2 } }),
  makeCell('2', { metrics: { ndvi: 0.55, savi: 0.5, ndre: 0.4 } }),
];

function day(date: string, extra: Record<string, unknown> = {}) {
  return {
    date,
    temp_min_c: 17.2,
    temp_max_c: 31.4,
    rain_mm: 2.5,
    rain_probability_max: 40,
    humidity_mean_pct: 62,
    wind_max_kmh: 14,
    wind_gust_max_kmh: 26,
    et0_mm: 4.6,
    soil_moisture_m3m3: 0.21,
    weather_code: 2,
    summary: 'Partly cloudy',
    ...extra,
  };
}

const FORECAST: ForecastResponse = {
  latitude: 17.488,
  longitude: 74.534,
  timezone: 'Asia/Kolkata',
  generated_at: '2026-11-25T09:00:00+05:30',
  forecast: ['26', '27', '28', '29', '30']
    .map((d) => day(`2026-11-${d}`))
    .concat([day('2026-12-01', { summary: XSS }), day('2026-12-02')]),
  past: ['20', '21', '22', '23', '24'].map((d) => day(`2026-11-${d}`)),
  advice: [
    {
      rule: 'heat_warning',
      severity: 'warning',
      message: `Hot day ahead ${XSS}`,
      dates: ['2026-11-28'],
    },
    {
      rule: 'irrigation_window',
      severity: 'advice',
      message: 'Irrigate on the dry days.',
      dates: [],
    },
    { rule: 'spray_window', severity: 'info', message: 'Spray in the early morning.', dates: [] },
  ],
  spray_windows: [
    { date: '2026-11-26', start_hour: 6, end_hour: 9 },
    { date: '2026-11-26', start_hour: 17, end_hour: 19 },
  ],
  rules: {},
};

const RADAR = {
  date: '2026-11-24',
  orbit: 136,
  reference_passes: 56,
  reference_months: 24,
  confidence: 'low' as const,
  reasons: ['Dense canopy (NDVI above 0.6) weakens the soil signal.'],
};

const HISTORY_READY = {
  status: 'ready' as const,
  field_key: 'abc',
  years_used: 4,
  observations: 96,
  window_days: 15,
  baseline_ndvi: 0.52,
  baseline_sd: 0.07,
  assumption: 'Assumes the same crop was grown in this field in earlier years.',
  reasons: [],
};

const TERRAIN_OK = {
  field_area_ha: 12.5,
  min_field_area_ha: 1,
  per_cell_available: true,
  dem_resolution_m: 30,
  source: 'Copernicus DEM GLO-30 (surface model)',
  note: null,
};

const FULL_INPUT: ReportInput = {
  cells: CELLS,
  imagery: { image_date: '2026-11-24', optical_date: '2026-11-24', radar_date: '2026-11-24' },
  layers: [
    layer('rgb'),
    layer('rgb_enhanced'),
    layer('dem', { legend_min: -3, legend_max: 3, legend_unit: 'm' }),
  ],
  radar: RADAR,
  history: HISTORY_READY,
  terrain: TERRAIN_OK,
  forecast: FORECAST,
  generatedAt: GENERATED,
};

const FULL = buildHtmlReport(FULL_INPUT);
const BARE = buildHtmlReport({ cells: OLD_CELLS, generatedAt: GENERATED });

function pageOf(html: string, id: string): string {
  const start = html.indexOf(`<section class="page" id="${id}">`);
  if (start < 0) return '';
  const end = html.indexOf('</section>', start);
  return html.slice(start, end < 0 ? undefined : end + '</section>'.length);
}

const pageIds = (html: string): (string | undefined)[] =>
  [...html.matchAll(/<section class="page" id="([^"]+)">/g)].map((m) => m[1]);

describe('page order and graceful degradation', () => {
  it('adds every new page in reading order when the data is there', () => {
    expect(pageIds(FULL)).toEqual([
      'cover',
      'summary',
      'pictures',
      'index-rvi',
      'index-rsm',
      'index-ndvi',
      'index-evi',
      'index-savi',
      'index-msavi2',
      'index-ndre',
      'index-cire',
      'ndvi-anomaly',
      'terrain',
      'index-ndwi',
      'index-ndwi-farmonaut',
      'index-ndmi',
      'index-et-actual',
      'forecast',
      'actions',
      'parameters',
      'cells',
    ]);
  });

  it('leaves every new page out when the data is absent', () => {
    expect(pageIds(BARE)).toEqual([
      'cover',
      'summary',
      'index-rvi',
      'index-rsm',
      'index-ndvi',
      'index-evi',
      'index-savi',
      'index-ndre',
      'index-ndwi',
      'index-ndwi-farmonaut',
      'index-ndmi',
      'index-et-actual',
      'actions',
      'parameters',
      'cells',
    ]);
    expect(pageOf(BARE, 'index-ndvi')).toContain(
      '<h2 class="band" id="crop-health">Crop Health (NDVI, EVI, SAVI, NDRE)',
    );
    expect(BARE).not.toContain('MSAVI2');
    expect(BARE).not.toContain('CIre');
    expect(BARE).not.toContain('History is not ready');
  });

  it('keeps the contents, page numbers and progress consistent with and without the new pages', () => {
    for (const html of [FULL, BARE]) {
      const cover = pageOf(html, 'cover');
      const rows = [...cover.matchAll(/href="#([^"]+)">[^<]*<\/a><\/td><td>(\d+)<\/td>/g)];
      expect(rows.length).toBeGreaterThan(8);
      for (const [, id, page] of rows) {
        // The section that holds the anchor must carry the number the contents gives.
        const section = html
          .split('<section ')
          .slice(1)
          .find((chunk) => chunk.includes(`id="${id ?? ''}"`));
        expect(section, `section for ${id ?? ''}`).toBeDefined();
        expect(section).toContain(`<span class="pno">${String(page).padStart(2, '0')}</span>`);
      }
      const total = pageIds(html).length;
      expect(html).toContain(`<span class="pno">${String(total).padStart(2, '0')}</span>`);
      // The last page's progress bar is full.
      expect(pageOf(html, 'cells')).toContain('<i style="width:100%">');
    }
    const cover = pageOf(FULL, 'cover');
    expect(cover).toContain('Satellite pictures');
    expect(cover).toContain('NDVI anomaly (compared with earlier years)');
    expect(cover).toContain('Terrain (elevation and low spots)');
    expect(cover).toContain('Weather forecast');
    expect(cover).toContain('Crop Health (NDVI, EVI, SAVI, MSAVI2, NDRE, CIre)');
    expect(cover).toContain('MSAVI2 (Modified Soil Adjusted Vegetation Index)');
    expect(cover).toContain('CIre (Red-edge Chlorophyll Index)');
  });
});

describe('MSAVI2 and CIre', () => {
  it('puts MSAVI2 after SAVI with its map and the SAVI limits', () => {
    const page = pageOf(FULL, 'index-msavi2');
    expect(page).toContain('MSAVI2 (Modified Soil Adjusted Vegetation Index)');
    expect(page).toContain('<svg class="field-map"');
    expect(page).toContain('Good<b>≥ 0.5</b>');
    expect(page).toContain('not part of any area score');
    expect(FULL.indexOf('id="index-msavi2"')).toBeGreaterThan(FULL.indexOf('id="index-savi"'));
    expect(FULL.indexOf('id="index-msavi2"')).toBeLessThan(FULL.indexOf('id="index-ndre"'));
  });

  it('shows CIre after NDRE with its map and value but no rating', () => {
    const page = pageOf(FULL, 'index-cire');
    expect(FULL.indexOf('id="index-cire"')).toBeGreaterThan(FULL.indexOf('id="index-ndre"'));
    expect(page).toContain('<svg class="field-map"');
    expect(page).toContain('<b>2.30</b>');
    expect(page).toContain(
      'No Good, Medium or Bad rating until the limits have been calibrated by crop',
    );
    expect(page).not.toMatch(/class="chip (good|medium|bad)/);
    expect(page).not.toContain('class="bands"');
    expect(page).not.toContain('class="split"');
    expect(page).toContain('No advice yet');
  });
});

describe('RSM page', () => {
  const rsm = pageOf(FULL, 'index-rsm');

  it('names the bands dry, adequate and wet with their limits, not good or bad', () => {
    expect(rsm).toContain('Dry<b>< 0.3</b>');
    expect(rsm).toContain('Adequate<b>0.3 – 0.6</b>');
    expect(rsm).toContain('Wet<b>> 0.6</b>');
    expect(rsm).not.toContain('Good<b>');
    expect(rsm).not.toContain('Bad<b>');
    expect(rsm).not.toMatch(/class="chip (good|medium|bad)"/);
    // Neutral colours, and a symbol that is not a tick or a cross.
    expect(rsm).toContain('class="chip medium neu"');
    expect(rsm).toContain('◐ Adequate');
    expect(rsm).toContain('○ Dry');
    expect(rsm).toContain('● Wet');
    expect(rsm).not.toContain(RATING_SYMBOLS.good);
    expect(rsm).toContain('a wetter soil is not always better');
  });

  it('shows the radar pass, orbit, reference and confidence with the reasons', () => {
    expect(rsm).toContain('Radar pass used');
    expect(rsm).toContain('2026-11-24');
    expect(rsm).toContain('136');
    expect(rsm).toContain('56');
    expect(rsm).toContain('24 months');
    expect(rsm).toContain('Low');
    expect(rsm).toContain('Dense canopy (NDVI above 0.6) weakens the soil signal.');
  });

  it('says there is no radar data, with the reasons, and no longer blames Earth Engine', () => {
    const html = buildHtmlReport({
      cells: OLD_CELLS,
      radar: {
        date: null,
        orbit: null,
        reference_passes: 0,
        reference_months: 24,
        confidence: 'unavailable',
        reasons: ['No Sentinel-1 pass within 3 days.', XSS],
      },
      generatedAt: GENERATED,
    });
    const page = pageOf(html, 'index-rsm');
    expect(page).toContain('No RSM data for this field');
    expect(page).toContain('no usable radar data for this field and pass');
    expect(page).toContain('No Sentinel-1 pass within 3 days.');
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(page).not.toContain('<script>');
    expect(html).not.toContain('Earth Engine');
    expect(BARE).not.toContain('Earth Engine');
  });

  it('keeps the standard palette off the RSM map', () => {
    // 0.21 is the third class, 0.72 the eighth.
    expect(rsm).toContain('fill="#d0a85f"');
    expect(rsm).toContain('fill="#6fa8cf"');
    expect(rsm).not.toContain('fill="#a50026"');
  });
});

describe('NDVI anomaly page', () => {
  const page = pageOf(FULL, 'ndvi-anomaly');

  it('classifies a z-score into the four bands', () => {
    expect([-3, -2, -1.99, -1, -0.99, 0, 0.99, 1, 2.5].map(anomalyBandOf)).toEqual([
      'well_below',
      'well_below',
      'below',
      'below',
      'normal',
      'normal',
      'normal',
      'above',
      'above',
    ]);
  });

  it('shows the difference and z maps with the plain-words bands and the field average', () => {
    expect(page).toContain('aria-label="NDVI difference from usual, map of the field"');
    expect(page).toContain('aria-label="NDVI anomaly z-score, map of the field"');
    for (const label of ['Well below usual', 'Below usual', 'Near usual', 'Above usual']) {
      expect(page).toContain(label);
    }
    // Mean z is (-1.8 + 0.6) / 2 = -0.6, near usual; each cell is half the area.
    expect(page).toContain('near this field’s usual');
    expect(page).toContain('50%');
  });

  it('shows what the comparison rests on, including the assumption', () => {
    expect(page).toContain('Years compared');
    expect(page).toContain('>4<');
    expect(page).toContain('>96<');
    expect(page).toContain('0.52');
    expect(page).toContain('0.07');
    expect(page).toContain('±15 days');
    expect(page).toContain('Assumes the same crop was grown in this field in earlier years.');
    expect(page).not.toContain('Low confidence');
  });

  it('flags low confidence with fewer than 3 years', () => {
    const html = buildHtmlReport({
      cells: CELLS,
      history: { ...HISTORY_READY, years_used: 2 },
      generatedAt: GENERATED,
    });
    expect(pageOf(html, 'ndvi-anomaly')).toContain('Low confidence');
  });

  it.each(['building', 'not_started', 'unavailable'] as const)(
    'says History is not ready instead of drawing a map when the status is %s',
    (status) => {
      const html = buildHtmlReport({
        cells: CELLS,
        history: {
          status,
          years_used: 0,
          observations: 0,
          window_days: 15,
          reasons: ['Needs 3 years of passes', XSS],
        },
        generatedAt: GENERATED,
      });
      const notReady = pageOf(html, 'ndvi-anomaly');
      expect(notReady).toContain('History is not ready');
      expect(notReady).not.toContain('<svg class="field-map"');
      expect(notReady).toContain('Needs 3 years of passes');
      expect(notReady).toContain('&lt;script&gt;');
      expect(notReady).not.toContain('<script>');
    },
  );

  it('is left out without history information and without values', () => {
    expect(pageIds(BARE)).not.toContain('ndvi-anomaly');
  });

  it('draws the anomaly maps from the chosen palette', () => {
    const colourblind = buildHtmlReport({ ...FULL_INPUT, paletteMode: 'colourblind' });
    const cb = pageOf(colourblind, 'ndvi-anomaly');
    expect(cb).toContain(`fill="${scaleColours('colourblind')[3] ?? ''}"`);
    expect(page).toContain(`fill="${scaleColours('standard')[3] ?? ''}"`);
  });
});

describe('satellite pictures', () => {
  const pictures = pageOf(FULL, 'pictures');

  it('embeds RGB and enhanced RGB with the date and a one-line explanation of enhanced', () => {
    expect(pictures).toContain(`<img class="photo" src="data:image/png;base64,${PNG_B64}"`);
    expect((pictures.match(/<img /g) ?? []).length).toBe(2);
    expect(pictures).toContain('True colour (RGB)');
    expect(pictures).toContain('Enhanced true colour (ETCI)');
    expect(pictures).toContain('Satellite pass of 2026-11-24');
    expect(pictures).toContain('stretched between its 2nd and 98th percentile');
  });

  it('shows only the pictures it has and drops anything that is not plain base64', () => {
    const one = buildHtmlReport({
      cells: CELLS,
      layers: [layer('rgb'), layer('rgb_enhanced', { png_base64: '" onerror="alert(1)' })],
      generatedAt: GENERATED,
    });
    const page = pageOf(one, 'pictures');
    expect((page.match(/<img /g) ?? []).length).toBe(1);
    expect(page).not.toContain('onerror');
    const none = buildHtmlReport({
      cells: CELLS,
      layers: [layer('dem')],
      generatedAt: GENERATED,
    });
    expect(pageIds(none)).not.toContain('pictures');
  });
});

describe('terrain page', () => {
  const terrain = pageOf(FULL, 'terrain');

  it('shows the DEM picture with its legend, the terrain note and per-cell maps', () => {
    expect(terrain).toContain('Terrain picture of the field and its surroundings');
    expect(terrain).toContain('<span>−3.0</span><i style="background-image:linear-gradient(');
    expect(terrain).toContain('Height relative to the surroundings (m)');
    expect(terrain).toContain('12.50 ha');
    expect(terrain).toContain('Copernicus DEM GLO-30');
    expect(terrain).toContain('aria-label="Elevation map of the field"');
    expect(terrain).toContain('aria-label="Slope map of the field"');
    expect(terrain).toContain('aria-label="Relative elevation map of the field"');
    expect(terrain).toContain('Lowest <b>512.4</b>');
  });

  it('shows the note, not numbers, when the field is too small', () => {
    const html = buildHtmlReport({
      cells: CELLS,
      layers: [layer('dem', { legend_min: -2, legend_max: 2, legend_unit: 'm' })],
      terrain: {
        ...TERRAIN_OK,
        field_area_ha: 0.14,
        per_cell_available: false,
        note: `Terrain numbers need a field of at least 1 ha. ${XSS}`,
      },
      generatedAt: GENERATED,
    });
    const page = pageOf(html, 'terrain');
    expect(page).toContain('Terrain numbers need a field of at least 1 ha.');
    expect(page).toContain('&lt;script&gt;');
    expect(page).toContain('below the 1.0 ha needed for per-cell terrain numbers');
    expect(page).toContain('<img class="photo"');
    expect(page).not.toContain('map of the field');
    expect(page).not.toContain('Lowest <b>');
  });

  it('is left out without a picture, terrain information or values', () => {
    expect(pageIds(BARE)).not.toContain('terrain');
  });
});

describe('forecast page', () => {
  const page = pageOf(FULL, 'forecast');

  it('shows the 7-day table with every column', () => {
    for (const heading of [
      'Date',
      'Weather',
      'Min °C',
      'Max °C',
      'Rain mm',
      'Rain chance %',
      'Wind km/h',
      'ET mm',
    ]) {
      expect(page).toContain(`>${heading}</th>`);
    }
    expect((page.match(/<tr><td class="strong">/g) ?? []).length).toBe(7);
    expect(page).toContain('Thu 2026-11-26');
    expect(page).toContain(
      '<td class="num">17.2</td><td class="num">31.4</td><td class="num">2.5</td><td class="num">40</td>',
    );
    expect(page).toContain('Partly cloudy');
    expect(page).toContain('gusts 26');
  });

  it('lists the advice with its severity as a word and a symbol, and the spray windows', () => {
    expect(page).toContain('class="adv warning"');
    expect(page).toContain('▲ Warning');
    expect(page).toContain('● Advice');
    expect(page).toContain('i Info');
    expect(page).toContain('(2026-11-28)');
    expect(page).toContain('Thu 2026-11-26');
    expect(page).toContain('06:00–09:00, 17:00–19:00');
  });

  it('draws the past five days as six small charts of inline SVG', () => {
    expect(page).toContain('id="forecast-past"');
    expect((page.match(/<figure class="chart">/g) ?? []).length).toBe(6);
    for (const title of [
      'Rain',
      'Temperature',
      'Humidity',
      'Wind',
      'Water demand (ET)',
      'Soil moisture',
    ]) {
      expect(page).toContain(`<b>${title}</b>`);
    }
    // Rain is bars, temperature two lines (one dashed), the rest one line each.
    expect((page.match(/<rect /g) ?? []).length).toBe(5);
    expect((page.match(/<polyline /g) ?? []).length).toBe(2 + 4);
    expect(page).toContain('stroke-dasharray');
    expect(page).toContain('aria-label="Rain, past 5 days (mm).');
    expect(page).not.toContain('<img');
    expect(page).not.toContain('<script');
  });

  it('breaks a chart line at a missing day and says so when a chart has no data', () => {
    const past = ['20', '21', '22', '23', '24'].map((d) =>
      day(`2026-11-${d}`, d === '22' ? { humidity_mean_pct: null } : { soil_moisture_m3m3: null }),
    );
    const html = buildHtmlReport({
      cells: CELLS,
      forecast: { ...FORECAST, past },
      generatedAt: GENERATED,
    });
    const forecast = pageOf(html, 'forecast');
    // Soil moisture has a value on one day only: no line can be drawn, and the others still are.
    expect(forecast).toContain('no data');
    expect(forecast).toContain('<circle');
  });

  it('escapes text that comes from the server', () => {
    expect(page).toContain('Hot day ahead &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(page).not.toContain('<script>');
    expect(FULL).not.toContain('<script>alert');
  });

  it('shows only the past graphs when there is no forecast, and nothing when both are empty', () => {
    const pastOnly = buildHtmlReport({
      cells: CELLS,
      forecast: { ...FORECAST, forecast: [], advice: [], spray_windows: [] },
      generatedAt: GENERATED,
    });
    const onlyPast = pageOf(pastOnly, 'forecast');
    expect(onlyPast).toContain('forecast-past');
    expect(onlyPast).not.toContain('<table class="forecast-days">');
    const empty = buildHtmlReport({
      cells: CELLS,
      forecast: { ...FORECAST, forecast: [], past: [] },
      generatedAt: GENERATED,
    });
    expect(pageIds(empty)).not.toContain('forecast');
    expect(
      pageIds(buildHtmlReport({ cells: CELLS, forecast: null, generatedAt: GENERATED })),
    ).not.toContain('forecast');
  });

  it('says so when there is no advice and no spraying hour', () => {
    const html = buildHtmlReport({
      cells: CELLS,
      forecast: { ...FORECAST, advice: [], spray_windows: [] },
      generatedAt: GENERATED,
    });
    const quiet = pageOf(html, 'forecast');
    expect(quiet).toContain('No irrigation, spraying or weather advice');
    expect(quiet).toContain('No hour in the next 7 days meets the spraying rules');
  });
});

describe('colour-blind palette', () => {
  const standard = scaleColours('standard');
  const colourblind = scaleColours('colourblind');
  const cb = buildHtmlReport({ ...FULL_INPUT, paletteMode: 'colourblind' });

  it('takes the map, ramp and histogram colours from the chosen palette', () => {
    const ndviCb = pageOf(cb, 'index-ndvi');
    const ndviStd = pageOf(FULL, 'index-ndvi');
    for (const colour of colourblind) expect(ndviCb).toContain(`background:${colour}`);
    for (const colour of standard) expect(ndviStd).toContain(`background:${colour}`);
    // 0.31 falls in the 4th class and 0.55 in the 6th.
    expect(ndviCb).toContain(`fill="${colourblind[3] ?? ''}"`);
    expect(ndviCb).toContain(`fill="${colourblind[5] ?? ''}"`);
    expect(ndviCb).toContain(`height:100.0%;background:${colourblind[3] ?? ''}`);
    expect(ndviCb).not.toContain('fill="#fdae61"');
    expect(ndviStd).toContain('fill="#fdae61"');
  });

  it('colours the cover map and marks the page for the stylesheet', () => {
    expect(pageOf(cb, 'cover')).toContain(`fill="${colourblind[3] ?? ''}"`);
    expect(cb).toContain('<html lang="en" class="cb">');
    expect(FULL).toContain('<html lang="en">');
    expect(pageOf(cb, 'summary')).toContain('dark purple (poor)');
    expect(pageOf(FULL, 'summary')).toContain('red (poor)');
  });

  it('never leaves the old red-to-green ramp in the colour-scale pages', () => {
    for (const id of ['index-ndvi', 'index-savi', 'index-ndmi', 'index-ndwi']) {
      const page = pageOf(cb, id);
      expect(page).not.toContain('#a50026');
      expect(page).not.toContain('#006837');
    }
    // The text follows the palette too.
    expect(pageOf(cb, 'index-ndvi')).toContain('Dark purple patches');
  });

  it('keeps a symbol next to every Good, Medium and Bad chip and band, so colour is never the only signal', () => {
    for (const html of [FULL, cb]) {
      const ndvi = pageOf(html, 'index-ndvi');
      expect(ndvi).toContain(`<span class="dot">${RATING_SYMBOLS.good}</span>Good`);
      expect(ndvi).toContain(`<span class="dot">${RATING_SYMBOLS.medium}</span>Medium`);
      expect(ndvi).toContain(`<span class="dot">${RATING_SYMBOLS.bad}</span>Bad`);
      expect(ndvi).toContain(`<span class="chip medium">${RATING_SYMBOLS.medium} Medium</span>`);
      expect(ndvi).toContain(`<span>${RATING_SYMBOLS.bad} Bad</span>`);
    }
  });

  it('switches the chip colours of the stylesheet', () => {
    expect(cb).toContain('html.cb{');
    expect(cb).toContain('--mid:');
  });
});

describe('untrusted text on the new pages', () => {
  it('never lets server text become markup', () => {
    const html = buildHtmlReport({
      ...FULL_INPUT,
      radar: { ...RADAR, reasons: [XSS] },
      history: { ...HISTORY_READY, assumption: XSS },
      terrain: { ...TERRAIN_OK, note: XSS, source: XSS },
      forecast: { ...FORECAST, timezone: XSS },
    });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
