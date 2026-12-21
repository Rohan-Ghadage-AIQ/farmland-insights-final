import { describe, expect, it } from 'vitest';
import type { MlClusterResult } from '@/api';
import type { FarmerReportModel } from './model';
import { renderFarmerHtml } from './render';

/**
 * The fixture carries the `ml` section through an `as unknown as FarmerReportModel` cast, so it
 * also compiles against a model.ts that predates the parallel `ml` field change.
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
}

const ML_SECTION: MlFixture = {
  fields: 44,
  crops: [
    { crop: 'Wheat', color: '#f2d13c', farms: 28, acres: 'about 98 acres' },
    { crop: 'Cotton', color: '#b8a888', farms: 10, acres: 'about 79 acres' },
    { crop: 'Other', color: '#8a968d', farms: 6, acres: 'about 54 acres' },
  ],
  otherNote: true,
};

/** A minimal farmer report model (no maps, no actions, no forecast) plus the given ML section. */
function farmerModel(ml: MlFixture | null): FarmerReportModel {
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
      'Doubt? Call your KVK or Kisan Call Centre 1800-180-1551 (free, 6 am to 10 pm).',
    ],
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

function pages(html: string): Element[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('.page')];
}

/** The ML page's slice of the document: from its heading to the weather heading. */
function mlPageSlice(html: string): string {
  const start = html.indexOf('What is growing where');
  const end = html.indexOf('Weather next 7 days');
  return html.slice(start, end === -1 ? undefined : end);
}

describe('farmer report ML crop page', () => {
  it('draws the crop page between page 1 and the weather page, with map, list and note', () => {
    const html = renderFarmerHtml(farmerModel(ML_SECTION), { mlResult: ML_RESULT });

    expect(html).toContain('What is growing where');
    expect(html).toContain('The satellite split your field into 44 small fields.');
    expect(html).toContain('Other means a rare crop the satellite cannot name clearly.');
    expect(pages(html)).toHaveLength(3);

    // The ML page comes before the weather section.
    expect(html.indexOf('What is growing where')).toBeLessThan(html.indexOf('Weather next 7 days'));

    // Crop rows in order (Other last), with their acres and swatch colours.
    const slice = mlPageSlice(html);
    const wheat = slice.indexOf('Wheat');
    const cotton = slice.indexOf('Cotton');
    const other = slice.indexOf('Other');
    expect(wheat).toBeGreaterThan(-1);
    expect(wheat).toBeLessThan(cotton);
    expect(cotton).toBeLessThan(other);
    expect(slice).toContain('28 small fields · about 98 acres');
    expect(slice).toContain('10 small fields · about 79 acres');
    expect(slice).toContain('6 small fields · about 54 acres');
    expect(slice).toContain('style="background:#f2d13c"');
    expect(slice).toContain('style="background:#b8a888"');
    expect(slice).toContain('style="background:#8a968d"');
    expect(slice.indexOf('28 small fields')).toBeLessThan(slice.indexOf('10 small fields'));
    expect(slice.indexOf('10 small fields')).toBeLessThan(slice.indexOf('6 small fields'));

    // The map is drawn with the crop colours as fills.
    expect(slice).toContain('<svg');
    expect(slice).toContain('fill="#f2d13c"');
    expect(slice).toContain('fill="#b8a888"');
    expect(slice).toContain('fill="#8a968d"');
  });

  it('leaves the report at two pages with no ML page when the ML section is null', () => {
    const html = renderFarmerHtml(farmerModel(null), { mlResult: ML_RESULT });
    expect(html).not.toContain('What is growing where');
    expect(pages(html)).toHaveLength(2);
  });

  it('omits the Other note when otherNote is false', () => {
    const html = renderFarmerHtml(farmerModel({ ...ML_SECTION, otherNote: false }), {
      mlResult: ML_RESULT,
    });
    expect(html).toContain('What is growing where');
    expect(html).not.toContain('Other means a rare crop the satellite cannot name clearly.');
    expect(pages(html)).toHaveLength(3);
  });

  it('still draws the crop list without a map when there is no ML result', () => {
    const html = renderFarmerHtml(farmerModel(ML_SECTION), { mlResult: null });
    expect(html).toContain('What is growing where');
    expect(html).toContain('28 small fields · about 98 acres');
    expect(mlPageSlice(html)).not.toContain('<svg');
    expect(pages(html)).toHaveLength(3);
  });

  it('says "1 small field" for a single field and leaves out acres when unknown', () => {
    const single: MlFixture = {
      fields: 1,
      crops: [{ crop: 'Wheat', color: '#f2d13c', farms: 1, acres: null }],
      otherNote: false,
    };
    const html = renderFarmerHtml(farmerModel(single), { mlResult: null });
    expect(html).toContain('The satellite split your field into 1 small field.');
    const slice = mlPageSlice(html);
    expect(slice).toContain('1 small field');
    expect(slice).not.toContain('1 small fields');
    expect(pages(html)).toHaveLength(3);
  });
});
