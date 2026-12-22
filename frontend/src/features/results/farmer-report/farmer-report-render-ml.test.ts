import { describe, expect, it } from 'vitest';
import type { MlClusterResult } from '@/api';
import type { FarmFeatureCollection } from '@/domain';
import { cropBaseOverlaySvg } from '../report-map';
import { exampleGeometry } from '../summary-report/fixtures';
import type { FarmerAction, FarmerMap, FarmerReportModel } from './model';
import { renderFarmerHtml } from './render';

/**
 * The fixture carries the `ml` section and `remember` lines through an
 * `as unknown as FarmerReportModel` cast, so it also compiles against a model.ts without
 * those fields. The renderer draws the ML crop legend (but never the comparison line)
 * and no Remember box.
 */
interface MlCropFixture {
  readonly crop: string;
  readonly color: string;
  readonly farms: number;
  readonly acres: string | null;
}

interface MlFixture {
  readonly fields: number;
  readonly crops: readonly MlCropFixture[];
  readonly otherNote: boolean;
  readonly compareLine: string | null;
}

const COMPARE_LINE = 'You chose Cotton for checking. Satellite found Wheat in most parts.';

const ML_SECTION: MlFixture = {
  fields: 44,
  crops: [
    { crop: 'Wheat', color: '#f2d13c', farms: 28, acres: 'about 98 acres' },
    { crop: 'Cotton', color: '#b8a888', farms: 10, acres: 'about 79 acres' },
    { crop: 'Other', color: '#8a968d', farms: 6, acres: 'about 54 acres' },
  ],
  otherNote: true,
  compareLine: COMPARE_LINE,
};

/**
 * A minimal farmer report model (no maps, no actions, no forecast) plus the given ML section,
 * next-check line and location line.
 */
function farmerModel(
  ml: MlFixture | null,
  nextCheckText: string | null = null,
  locationText: string | null = null,
): FarmerReportModel {
  return {
    tiles: [
      {
        id: 'crop',
        title: 'Crop health',
        word: 'Good',
        tone: 'good',
        line: 'Your field looks good.',
      },
      {
        id: 'water',
        title: 'Water',
        word: 'Enough water',
        tone: 'good',
        line: 'No irrigation needed now.',
      },
      {
        id: 'weather',
        title: 'Weather',
        word: 'No forecast',
        tone: 'grey',
        line: 'No weather forecast.',
      },
    ],
    cropUnseen: false,
    maps: [],
    header: {
      title: 'My Field',
      crop: 'Wheat',
      area: '38 acres (15.4 ha)',
      sown: null,
      cropAge: null,
      picture: '10 Dec 2026',
      reportDate: '11 Dec 2026',
    },
    status: { word: 'Good', tone: 'good' },
    sentences: ['Your field looks good.'],
    youngCrop: false,
    actions: [],
    topAction: null,
    pageInsights: { health: [], soil: [], water: [] },
    nothingUrgentText: 'Nothing urgent this week.',
    weather: {
      available: false,
      days: [],
      advice: [],
      unavailableText: 'No weather forecast for this field.',
    },
    remember: [
      'The satellite shows where to look. Your eyes decide.',
      'It cannot name a disease or pest.',
      'Ask KVK, or call Kisan Centre 1800-180-1551. Free, 6 am to 10 pm.',
    ],
    nextCheckText,
    locationText,
    ml,
  } as unknown as FarmerReportModel;
}

/** One square ML field polygon at the given corner, carrying the given properties. */
function squareField(
  x: number,
  y: number,
  properties: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const s = 0.01;
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, y],
          [x + s, y],
          [x + s, y + s],
          [x, y + s],
          [x, y],
        ],
      ],
    },
    properties,
  };
}

const ML_RESULT: MlClusterResult = {
  seasonWindow: { start: '2025-09-01', end: '2026-04-30', periods: 24 },
  membersUsed: [],
  modelKind: null,
  clusters: [],
  crops: [],
  predictions: [],
  geojson: {
    type: 'FeatureCollection',
    features: [
      squareField(77.0, 28.0, { crop: 'Wheat', cropColor: '#f2d13c' }),
      squareField(77.02, 28.0, { crop: 'Cotton', cropColor: '#b8a888' }),
      squareField(77.04, 28.0, { crop: 'Other', cropColor: '#8a968d' }),
    ],
  },
};

/** A terrain raster larger than the ML fields, as the DEM/RGB layer passed by the caller. */
const TERRAIN: {
  readonly href: string;
  readonly bounds: readonly [number, number, number, number];
} = {
  href: 'data:image/png;base64,terrain',
  bounds: [76.9, 27.9, 77.15, 28.1],
};

function pages(html: string): Element[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('.page')];
}

/** A one-class picture map fixture for the health / soil / water pages. */
function pictureMap(id: FarmerMap['id'], title: string, fill: string): FarmerMap {
  return {
    id,
    source: 'optical',
    title,
    question: 'Where?',
    cells: { '1': 'a' },
    legend: [{ cls: 'a', word: 'Good part', fill, share: 1, acres: '38 acres' }],
    unseenAcres: null,
    markers: [],
    note: 'Note.',
  };
}

describe('farmer report structure (ML crop map on page 1, no comparison line, no Remember)', () => {
  const FIRST_ACTION: FarmerAction = {
    icon: 'walk',
    what: 'Walk the field and check the low corner.',
    where: 'Whole field',
    byWhen: 'Today',
    priority: 'medium',
  };
  const SECOND_ACTION: FarmerAction = {
    icon: 'water',
    what: 'Check the drain near the gate.',
    where: 'Near the gate',
    byWhen: 'By Sat 12 Dec',
    priority: 'low',
  };

  function modelWithMaps(ml: MlFixture | null = ML_SECTION): FarmerReportModel {
    return {
      ...farmerModel(ml),
      maps: [
        pictureMap('health', 'Crop health', '#1a9850'),
        pictureMap('soil', 'Soil moisture', '#1b4f8a'),
        pictureMap('water', 'Water in crop', '#2f6fa8'),
      ],
    };
  }

  it('restores the ML crop map on page 1 under the header and tiles, with no actions or today maps', () => {
    const model: FarmerReportModel = {
      ...modelWithMaps(),
      actions: [FIRST_ACTION, SECOND_ACTION],
      topAction: FIRST_ACTION,
    };
    const html = renderFarmerHtml(model, {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
      terrain: TERRAIN,
    });
    const pg = pages(html);
    expect(pg).toHaveLength(5);

    // Header and tiles, with the landed "Last clear photo:" wording and no crop in the title.
    expect(pg[0]?.innerHTML).toContain('<h1>My Field</h1>');
    expect(pg[0]?.textContent).toContain('Last clear photo: 10 Dec 2026');
    expect(pg[0]?.textContent).not.toContain('Satellite picture:');
    expect(pg[0]?.textContent).toContain('Your field looks good.');
    expect(pg[0]?.textContent).toContain('Enough water');
    expect(html.indexOf('<h1>My Field</h1>')).toBeLessThan(html.indexOf('What is growing where'));
    expect(html.indexOf('Your field looks good.')).toBeLessThan(
      html.indexOf('What is growing where'),
    );

    // The ML crop map: intro in parts, coloured fields over terrain, thick outline, captions.
    expect(pg[0]?.textContent).toContain('The satellite split your farm into 44 parts.');
    expect(pg[0]?.innerHTML).toContain('card ml-card');
    expect(pg[0]?.innerHTML).toContain('<svg');
    expect(pg[0]?.innerHTML).toContain('fill-opacity="0.35"');
    expect(pg[0]?.innerHTML).toContain('<image');
    expect(pg[0]?.textContent).toContain('Thick dark line shows your whole farm.');
    expect(pg[0]?.textContent).toContain(
      'Ground shading shows high and low land. Low parts may collect water.',
    );
    expect(pg[0]?.innerHTML).not.toContain('Dark line shows your farm boundary.');
    // The height-limited ml-card rule keeps map plus legend on one page (no clipped rows).
    expect(html).toContain(
      '.card.ml-card svg { width: auto; height: 74mm; max-width: 100%; margin: 0 auto; }',
    );

    // Crop legend with satellite names, parts/acres, Other last; Other note follows it.
    expect(pg[0]?.textContent).toContain('Wheat');
    expect(pg[0]?.textContent).toContain('28 parts · about 98 acres');
    expect(pg[0]?.textContent).toContain('Cotton');
    expect(pg[0]?.textContent).toContain('10 parts · about 79 acres');
    expect(pg[0]?.textContent).toContain('Other');
    expect(pg[0]?.textContent).toContain('6 parts · about 54 acres');
    const page1Text = pg[0]?.textContent ?? '';
    expect(page1Text.indexOf('Wheat')).toBeLessThan(page1Text.indexOf('Cotton'));
    expect(page1Text.indexOf('Cotton')).toBeLessThan(page1Text.indexOf('Other'));
    expect(page1Text).toContain('Other means a rare crop the satellite cannot name clearly.');

    // No comparison line (even though the fixture model carries one), no actions/today maps.
    expect(html).not.toContain('You chose');
    expect(html).not.toContain(COMPARE_LINE);
    expect(pg[0]?.textContent).not.toContain('Your field today');
    expect(pg[0]?.textContent).not.toContain('What to do this week');
    expect(pg[0]?.textContent).not.toContain(FIRST_ACTION.what);
    expect(pg[0]?.textContent).not.toContain(SECOND_ACTION.what);
    expect(pg[0]?.innerHTML).not.toContain('card map-health');
    expect(pg[0]?.innerHTML).not.toContain('card map-water');
    expect(html.indexOf('What is growing where')).toBeLessThan(html.indexOf('Weather next 7 days'));

    expect(pg[1]?.textContent).toContain('Crop health');
    expect(pg[2]?.textContent).toContain('Soil moisture');
    expect(pg[3]?.textContent).toContain('Water in crop');
    expect(pg[4]?.textContent).toContain('Weather next 7 days');
  });

  it('shows satellite crop names only in the page 1 legend, never the comparison line', () => {
    const single: MlFixture = {
      fields: 1,
      crops: [{ crop: 'Wheat', color: '#f2d13c', farms: 1, acres: null }],
      otherNote: false,
      compareLine: null,
    };
    // With an ML section the legend names the crops (Other last, Other note when flagged);
    // the setup-crop comparison line is never drawn, whatever the model carries.
    for (const model of [
      modelWithMaps(),
      modelWithMaps({ ...ML_SECTION, otherNote: false, compareLine: null }),
      modelWithMaps({ ...ML_SECTION, otherNote: false, compareLine: '' }),
    ]) {
      const html = renderFarmerHtml(model, { mlResult: ML_RESULT, geometry: exampleGeometry });
      expect(html).toContain('What is growing where');
      expect(html).toContain('Wheat');
      expect(html).toContain('Cotton');
      expect(html).not.toContain('Maize');
      expect(html).not.toContain('Gram');
      expect(html).not.toContain('Sorghum');
      expect(html).not.toContain(COMPARE_LINE);
      expect(html).not.toContain('You chose');
      expect(pages(html)).toHaveLength(5);
    }
    // The "Other" note appears only when the model flags it.
    expect(
      renderFarmerHtml(modelWithMaps(), { mlResult: ML_RESULT, geometry: exampleGeometry }),
    ).toContain('Other means');
    expect(
      renderFarmerHtml(modelWithMaps({ ...ML_SECTION, otherNote: false, compareLine: null }), {
        mlResult: ML_RESULT,
        geometry: exampleGeometry,
      }),
    ).not.toContain('Other means');
    // A single identified part reads in the singular, with no acres column when unknown.
    const oneHtml = renderFarmerHtml(modelWithMaps(single), {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
    });
    expect(oneHtml).toContain('The satellite split your farm into 1 part.');
    expect(oneHtml).toContain('1 part');
    expect(oneHtml).not.toContain('Other means');

    // Without an ML section page 1 is the farm-boundary fallback: no crop list or names.
    const noMl = renderFarmerHtml(modelWithMaps(null), {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
    });
    expect(noMl).not.toContain('What is growing where');
    expect(noMl).not.toContain('Wheat');
    expect(noMl).not.toContain('Cotton');
    expect(noMl).not.toContain('You chose');
    expect(pages(noMl)).toHaveLength(5);
  });

  it('still has five pages with not-seen texts when maps are missing, with the ML block on page 1', () => {
    const html = renderFarmerHtml(farmerModel(ML_SECTION), {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
    });
    expect(pages(html)).toHaveLength(5);
    const pg = pages(html);
    expect(pg[0]?.textContent).toContain('My Field');
    expect(pg[0]?.textContent).not.toContain('My Field: Wheat');
    expect(pg[0]?.textContent).not.toContain('Nothing urgent this week.');
    expect(pg[0]?.innerHTML).not.toContain('Your field today');
    expect(pg[0]?.innerHTML).toContain('What is growing where');
    expect(pg[0]?.innerHTML).toContain('card ml-card');
    expect(pg[1]?.textContent).toContain('No clear crop picture this time');
    expect(pg[2]?.textContent).toContain('Satellite could not check soil wetness clearly.');
    expect(pg[3]?.textContent).toContain('Satellite could not see leaf water clearly.');
    expect(pg[4]?.textContent).toContain('Weather next 7 days');
  });

  it('shows the location line on page 1 when the model carries one, in ML and fallback modes', () => {
    const location = 'Location: 22.4936 N, 72.0047 E';
    const withMl = renderFarmerHtml(farmerModel(ML_SECTION, null, location), {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
      terrain: TERRAIN,
    });
    expect(pages(withMl)[0]?.innerHTML).toContain(`<p class="note">${location}</p>`);
    expect(pages(withMl)[0]?.textContent).toContain(location);
    expect(pages(withMl)[1]?.textContent).not.toContain(location);
    expect(pages(withMl)[4]?.textContent).not.toContain(location);

    // No location on the model (null) draws no such line anywhere.
    const noLocation = renderFarmerHtml(farmerModel(ML_SECTION), {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
    });
    expect(noLocation).not.toContain('Location:');

    // The no-ML fallback still carries the location line, over the boundary card.
    const fallback = renderFarmerHtml(farmerModel(null, null, location), {
      geometry: exampleGeometry,
      terrain: TERRAIN,
    });
    const fallbackPage1 = pages(fallback)[0];
    expect(fallbackPage1?.innerHTML).toContain(`<p class="note">${location}</p>`);
    expect(fallbackPage1?.innerHTML).toContain('farm-boundary-card');
    expect(fallbackPage1?.innerHTML).toContain('<image');
    expect(fallbackPage1?.textContent).toContain('Thick dark line shows your whole farm.');
    expect(fallbackPage1?.textContent).toContain(
      'Ground shading shows high and low land. Low parts may collect water.',
    );
    expect(fallbackPage1?.textContent).not.toContain('What is growing where');
    expect(fallbackPage1?.textContent).not.toContain('Wheat');
  });

  it('draws the ML crop map on page 1 and pages 2-4 over the ML crop colours when an ML result is present', () => {
    const html = renderFarmerHtml(modelWithMaps(), {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
    });
    const pg = pages(html);
    expect(pg).toHaveLength(5);
    // Crop basemap underneath at 0.35 opacity, analysis cells on top at 0.8 on pages 2-4.
    expect(html).toContain('fill-opacity="0.35"');
    expect(html).toContain('fill-opacity="0.8"');
    expect(html.indexOf('fill="#f2d13c" fill-opacity="0.35"')).toBeLessThan(
      html.indexOf('fill="#1a9850" fill-opacity="0.8"'),
    );
    expect(pg[0]?.innerHTML).toContain('fill="#f2d13c" fill-opacity="0.35"');
    expect(pg[0]?.innerHTML).toContain('card ml-card');
    expect(pg[1]?.innerHTML).toContain('fill="#f2d13c" fill-opacity="0.35"');
    expect(pg[1]?.innerHTML).toContain(
      'stroke="#0e2a30" stroke-width="2.2" stroke-linejoin="round"',
    );
    expect(pg[1]?.textContent).toContain('Crop health');
    expect(pg[2]?.textContent).toContain('Soil moisture');
    expect(pg[3]?.textContent).toContain('Water in crop');
    // Without an ML result the picture pages fall back to plain cell maps (no basemap opacity).
    const plain = renderFarmerHtml(
      { ...farmerModel(null), maps: [pictureMap('health', 'Crop health', '#1a9850')] },
      { geometry: exampleGeometry },
    );
    expect(pages(plain)[1]?.innerHTML).not.toContain('fill-opacity="0.35"');
    expect(pages(plain)[0]?.innerHTML).not.toContain('fill-opacity="0.35"');
  });

  it('shows the how-to-read note on the picture pages only, not on page 1 and not without maps', () => {
    const withMap: FarmerReportModel = {
      ...farmerModel(null),
      maps: [pictureMap('health', 'Crop health', '#1a9850')],
    };
    const html = renderFarmerHtml(withMap, { geometry: exampleGeometry });
    const pg = pages(html);
    expect(pg[0]?.innerHTML).not.toContain('Dark line shows your farm boundary.');
    expect(pg[1]?.innerHTML).toContain(
      '<p class="note">Dark line shows your farm boundary. Grey stripes mean the satellite could not see that part.</p>',
    );

    const withoutMap = renderFarmerHtml(farmerModel(null), { geometry: exampleGeometry });
    expect(withoutMap).not.toContain('Dark line shows your farm boundary.');
  });

  it('draws terrain shading on page 1 only, with its caption, when a terrain raster is passed', () => {
    const model: FarmerReportModel = {
      ...modelWithMaps(),
      actions: [FIRST_ACTION],
      topAction: FIRST_ACTION,
    };
    const html = renderFarmerHtml(model, {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
      terrain: TERRAIN,
    });
    const pg = pages(html);
    expect(pg).toHaveLength(5);
    expect(pg[0]?.innerHTML).toContain('<image');
    expect(pg[0]?.textContent).toContain(
      'Ground shading shows high and low land. Low parts may collect water.',
    );
    for (const page of pg.slice(1)) {
      expect(page.innerHTML).not.toContain('<image');
      expect(page.textContent).not.toContain('Ground shading shows high and low land.');
    }
    // Without a terrain raster the ML map draws no background and no terrain caption.
    const noTerrain = renderFarmerHtml(modelWithMaps(), {
      mlResult: ML_RESULT,
      geometry: exampleGeometry,
    });
    expect(noTerrain).not.toContain('<image');
    expect(noTerrain).not.toContain('Ground shading shows high and low land.');
    expect(noTerrain).toContain('Thick dark line shows your whole farm.');
  });

  it('renders the frost line on the weather page when present, and leaves it out when not', () => {
    const frost = 'Frost risk on Mon. Light evening watering protects crop.';
    const model: FarmerReportModel = {
      ...farmerModel(ML_SECTION),
      weather: {
        available: true,
        days: [{ label: 'Mon 14 Dec', high: 20, low: 3, rainMm: 0, windy: false }],
        advice: [],
        frost,
        unavailableText: '',
      },
    };
    const html = renderFarmerHtml(model, { mlResult: ML_RESULT });
    expect(html).toContain(`<p class="frost">${frost}</p>`);
    expect(pages(html)[4]?.innerHTML).toContain('class="frost"');
    expect(renderFarmerHtml(farmerModel(ML_SECTION), { mlResult: ML_RESULT })).not.toContain(
      'class="frost"',
    );
  });

  it('renders up to three insight lines on each picture page', () => {
    const model: FarmerReportModel = {
      ...farmerModel(ML_SECTION),
      pageInsights: {
        health: ['Health line one.', 'Health line two.', 'Health line three.', 'Health line four.'],
        soil: ['Soil line one.'],
        water: ['Water line one.', 'Water line two.'],
      },
    };
    const pg = pages(renderFarmerHtml(model, { mlResult: ML_RESULT }));
    expect(pg[1]?.textContent).toContain('Health line one.');
    expect(pg[1]?.textContent).toContain('Health line three.');
    expect(pg[1]?.textContent).not.toContain('Health line four.');
    expect(pg[2]?.textContent).toContain('Soil line one.');
    expect(pg[3]?.textContent).toContain('Water line one.');
    expect(pg[3]?.textContent).toContain('Water line two.');
  });

  it('shows only the field title, without the crop, in the heading and the page title', () => {
    const html = renderFarmerHtml(farmerModel(ML_SECTION), { mlResult: ML_RESULT });
    expect(html).toContain('<h1>My Field</h1>');
    expect(html).not.toContain('My Field: Wheat');
    expect(html).toContain('<title>Farmer report: My Field</title>');
    expect(html).not.toContain('<title>Farmer report: Wheat</title>');
  });

  it('renders the next-check line on page 5, with no Remember box anywhere', () => {
    const text = 'Next check: check the low corner after the next rain.';
    const html = renderFarmerHtml(farmerModel(null, text), {});
    expect(html).toContain(`<p class="note">${text}</p>`);
    const page5 = pages(html)[4]?.textContent ?? '';
    expect(page5.indexOf(text)).toBeGreaterThan(page5.indexOf('Weather next 7 days'));
    expect(pages(html)).toHaveLength(5);
    // The model's remember lines (including the phone number) are never drawn.
    expect(html).not.toContain('Remember');
    expect(html).not.toContain('1800-180-1551');
    expect(html).not.toContain('The satellite shows where to look. Your eyes decide.');
    expect(html).not.toContain('class="remember"');

    // Absent when null (the default fixture) and when empty.
    expect(renderFarmerHtml(farmerModel(null), {})).not.toContain(text);
    expect(renderFarmerHtml(farmerModel(null, ''), {})).not.toContain('<p class="note"></p>');

    // A legacy model built before the field existed (no nextCheckText key) also draws none.
    const legacy: Record<string, unknown> = { ...farmerModel(null, text) };
    delete legacy.nextCheckText;
    expect(renderFarmerHtml(legacy as unknown as FarmerReportModel, {})).not.toContain(text);
  });
});

describe('cropBaseOverlaySvg', () => {
  const OVERSIZED_FARM: FarmFeatureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [76.9, 27.9],
              [77.15, 27.9],
              [77.15, 28.1],
              [76.9, 28.1],
              [76.9, 27.9],
            ],
          ],
        },
      },
    ],
  };

  it('layers crop fields under cells with a thick outline and north arrow, fitting an oversized farm', () => {
    const svg = cropBaseOverlaySvg({
      mlFeatures: [
        ...ML_RESULT.geojson.features,
        { type: 'Feature', geometry: { type: 'Point', coordinates: [77, 28] }, properties: {} },
        { type: 'Feature', geometry: null, properties: {} },
      ],
      mlFillOf: (feature) => {
        const p = feature.properties as Readonly<Record<string, unknown>> | undefined;
        return typeof p?.cropColor === 'string' ? p.cropColor : null;
      },
      cells: exampleGeometry.cells,
      cellFillOf: () => '#1a9850',
      farm: OVERSIZED_FARM,
      label: 'Map "quoted" <tag>',
    });
    expect(svg).not.toBeNull();
    const markup = svg ?? '';
    expect(markup).toContain('fill="#f2d13c" fill-opacity="0.35"');
    expect(markup).toContain('fill="#1a9850" fill-opacity="0.8"');
    expect(markup.indexOf('fill-opacity="0.35"')).toBeLessThan(
      markup.indexOf('fill-opacity="0.8"'),
    );
    expect(markup).toContain('stroke="#0e2a30" stroke-width="2.2" stroke-linejoin="round"');
    expect(markup.indexOf('stroke-width="2.2"')).toBeGreaterThan(
      markup.indexOf('fill-opacity="0.8"'),
    );
    expect(markup).toContain('>N</text>');
    // The label is plain text, escaped by the helper.
    expect(markup).toContain('aria-label="Map &quot;quoted&quot; &lt;tag&gt;"');
    expect(markup).not.toContain('<tag>');
    // The oversized farm outline is folded into the bounds: every coordinate fits the viewBox.
    const outlinePath = /<path d="([^"]+)" fill="none" stroke="#0e2a30" stroke-width="2\.2"/.exec(
      markup,
    );
    expect(outlinePath).not.toBeNull();
    const coords = (outlinePath?.[1] ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(coords.length).toBeGreaterThan(0);
    for (let i = 0; i + 1 < coords.length; i += 2) {
      expect(coords[i]).toBeGreaterThanOrEqual(0);
      expect(coords[i]).toBeLessThanOrEqual(360);
      expect(coords[i + 1]).toBeGreaterThanOrEqual(0);
      expect(coords[i + 1]).toBeLessThanOrEqual(260);
    }
  });

  it('falls back to the no-data fill for a non-hex cell fill', () => {
    const svg = cropBaseOverlaySvg({
      cells: exampleGeometry.cells,
      cellFillOf: () => 'red;stroke:url(x)',
      label: 'Cells',
    });
    expect(svg).toContain('fill="#d5dfdf" fill-opacity="0.8"');
    expect(svg).not.toContain('fill="red');
  });

  it('draws the farm boundary only with no ML features and no cells, and null with nothing', () => {
    const svg = cropBaseOverlaySvg({ farm: OVERSIZED_FARM, label: 'Boundary' });
    expect(svg).toContain('stroke-width="2.2"');
    expect(svg).not.toContain('fill-opacity="0.8"');
    expect(cropBaseOverlaySvg({ label: 'Nothing' })).toBeNull();
  });

  it('draws a background first at 0.55 opacity, escaping its href and fitting oversized bounds', () => {
    const svg = cropBaseOverlaySvg({
      mlFeatures: ML_RESULT.geojson.features,
      mlFillOf: (feature) => {
        const p = feature.properties as Readonly<Record<string, unknown>> | undefined;
        return typeof p?.cropColor === 'string' ? p.cropColor : null;
      },
      label: 'Terrain under crops',
      // Oversized relative to the ML fields and carrying a quote: the bounds must be folded
      // into the fit (else the image overflows the viewBox) and the href attribute-escaped.
      background: {
        href: 'data:image/png;base64,terra"in',
        bounds: [76.9, 27.9, 77.15, 28.1],
      },
    });
    expect(svg).not.toBeNull();
    const markup = svg ?? '';
    expect(markup).toContain('<image href="data:image/png;base64,terra&quot;in"');
    expect(markup).not.toContain('terra"in');
    expect(markup).toContain('preserveAspectRatio="none" opacity="0.55"');
    // The background is the first element drawn, before the ML paths group.
    expect(markup.indexOf('<image')).toBeGreaterThan(-1);
    expect(markup.indexOf('<image')).toBeLessThan(markup.indexOf('<g fill-rule="evenodd">'));
    expect(markup.indexOf('<image')).toBeLessThan(markup.indexOf('fill="#f2d13c"'));
    const rect =
      /<image[^>]*\bx="(-?\d+(?:\.\d+)?)" y="(-?\d+(?:\.\d+)?)" width="(-?\d+(?:\.\d+)?)" height="(-?\d+(?:\.\d+)?)"/.exec(
        markup,
      );
    expect(rect).not.toBeNull();
    const [x, y, width, height] = (rect?.slice(1) ?? []).map(Number);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    expect(x ?? 0).toBeLessThanOrEqual(360);
    expect(y ?? 0).toBeLessThanOrEqual(260);
    expect((x ?? 0) + (width ?? 0)).toBeLessThanOrEqual(360);
    expect((y ?? 0) + (height ?? 0)).toBeLessThanOrEqual(260);
  });

  it('draws a background on its own, and ignores one with unusable bounds', () => {
    const only = cropBaseOverlaySvg({
      label: 'Terrain only',
      background: { href: 'data:image/png;base64,terrain', bounds: [77, 28, 77.01, 28.01] },
    });
    expect(only).toContain('<image href="data:image/png;base64,terrain"');
    expect(only).not.toContain('fill-opacity="0.35"');

    for (const bounds of [
      [Number.NaN, 28, 77.1, 28.1],
      [77.1, 28.1, 77, 28],
    ] as const) {
      const svg = cropBaseOverlaySvg({
        mlFeatures: ML_RESULT.geojson.features,
        mlFillOf: () => '#f2d13c',
        label: 'ML',
        background: { href: 'data:image/png;base64,terrain', bounds },
      });
      expect(svg).toContain('fill="#f2d13c"');
      expect(svg).not.toContain('<image');
    }
  });

  it('crops an oversized background to viewBounds: image rect exceeds the viewBox, farm outline inside', () => {
    // A farm exactly filling the view bounds; the terrain raster is far larger than both.
    const farm: FarmFeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [77.0, 28.0],
                [77.05, 28.0],
                [77.05, 28.02],
                [77.0, 28.02],
                [77.0, 28.0],
              ],
            ],
          },
        },
      ],
    };
    const svg = cropBaseOverlaySvg({
      mlFeatures: ML_RESULT.geojson.features,
      mlFillOf: (feature) => {
        const p = feature.properties as Readonly<Record<string, unknown>> | undefined;
        return typeof p?.cropColor === 'string' ? p.cropColor : null;
      },
      farm,
      background: { href: 'data:image/png;base64,terrain', bounds: [76.9, 27.9, 77.15, 28.1] },
      viewBounds: [77.0, 28.0, 77.05, 28.02],
      label: 'Cropped terrain',
    });
    expect(svg).not.toBeNull();
    const markup = svg ?? '';
    expect(markup).toContain('viewBox="0 0 360 260"');
    // The image rect is computed from the full background bounds, so it overflows the
    // viewBox on at least one side (the SVG clips it).
    const rect =
      /<image[^>]*\bx="(-?\d+(?:\.\d+)?)" y="(-?\d+(?:\.\d+)?)" width="(-?\d+(?:\.\d+)?)" height="(-?\d+(?:\.\d+)?)"/.exec(
        markup,
      );
    expect(rect).not.toBeNull();
    const [x, y, width, height] = (rect?.slice(1) ?? []).map(Number);
    const exceeds =
      (x ?? 0) < 0 ||
      (y ?? 0) < 0 ||
      (x ?? 0) + (width ?? 0) > 360 ||
      (y ?? 0) + (height ?? 0) > 260;
    expect(exceeds).toBe(true);
    // The farm outline fits the viewBounds projection, so every coordinate stays inside.
    const outlinePath = /<path d="([^"]+)" fill="none" stroke="#0e2a30" stroke-width="2\.2"/.exec(
      markup,
    );
    expect(outlinePath).not.toBeNull();
    const coords = (outlinePath?.[1] ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(coords.length).toBeGreaterThan(0);
    for (let i = 0; i + 1 < coords.length; i += 2) {
      expect(coords[i]).toBeGreaterThanOrEqual(0);
      expect(coords[i]).toBeLessThanOrEqual(360);
      expect(coords[i + 1]).toBeGreaterThanOrEqual(0);
      expect(coords[i + 1]).toBeLessThanOrEqual(260);
    }

    // Invalid viewBounds (non-finite, reversed, or not four numbers) are ignored: the
    // union fit then keeps the oversized background inside the viewBox as before.
    for (const viewBounds of [
      [Number.NaN, 28.0, 77.05, 28.02],
      [77.05, 28.02, 77.0, 28.0],
      [77.0, 28.0],
    ] as const) {
      const ignored = cropBaseOverlaySvg({
        mlFeatures: ML_RESULT.geojson.features,
        mlFillOf: () => '#f2d13c',
        farm,
        background: { href: 'data:image/png;base64,terrain', bounds: [76.9, 27.9, 77.15, 28.1] },
        viewBounds: viewBounds as readonly [number, number, number, number],
        label: 'Ignored viewBounds',
      });
      const ignoredMarkup = ignored ?? '';
      const ignoredRect =
        /<image[^>]*\bx="(-?\d+(?:\.\d+)?)" y="(-?\d+(?:\.\d+)?)" width="(-?\d+(?:\.\d+)?)" height="(-?\d+(?:\.\d+)?)"/.exec(
          ignoredMarkup,
        );
      expect(ignoredRect).not.toBeNull();
      const [ix, iy, iw, ih] = (ignoredRect?.slice(1) ?? []).map(Number);
      expect(ix).toBeGreaterThanOrEqual(0);
      expect(iy).toBeGreaterThanOrEqual(0);
      expect((ix ?? 0) + (iw ?? 0)).toBeLessThanOrEqual(360);
      expect((iy ?? 0) + (ih ?? 0)).toBeLessThanOrEqual(260);
    }
  });
});
