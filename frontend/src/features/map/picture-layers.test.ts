import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PICTURE_OPACITY,
  MIN_PICTURE_OPACITY,
  PICTURE_BEFORE_LAYER_ID,
  boundsToCoordinates,
  buildPictureLegend,
  formatPictureDate,
  clampPictureOpacity,
  pictureLayerId,
  pictureUrl,
  type PictureLayer,
} from './picture-layers';
import { LAYER_IDS } from './layers';

const rgb: PictureLayer = { id: 'rgb', bounds: [74.5, 17.4, 74.6, 17.5], png_base64: 'AAAA' };
const dem: PictureLayer = {
  id: 'dem',
  bounds: [74.5, 17.4, 74.6, 17.5],
  png_base64: 'BBBB',
  legend_min: -3.4,
  legend_max: 5.26,
  legend_unit: 'm',
  description: 'Height relative to the surroundings.',
};

describe('boundsToCoordinates', () => {
  it('orders the corners as MapLibre expects: top-left, top-right, bottom-right, bottom-left', () => {
    expect(boundsToCoordinates([10, 20, 30, 40])).toEqual([
      [10, 40],
      [30, 40],
      [30, 20],
      [10, 20],
    ]);
  });
});

describe('pictureUrl and ids', () => {
  it('wraps the base64 PNG in a data URL', () => {
    expect(pictureUrl(rgb)).toBe('data:image/png;base64,AAAA');
  });

  it('gives each picture its own map id', () => {
    expect(pictureLayerId('rgb')).toBe('picture-rgb');
    expect(pictureLayerId('rgb_enhanced')).toBe('picture-rgb_enhanced');
    expect(pictureLayerId('dem')).toBe('picture-dem');
  });

  it('draws pictures below the first grid layer', () => {
    expect(PICTURE_BEFORE_LAYER_ID).toBe(LAYER_IDS.gridNoData);
  });
});

describe('clampPictureOpacity', () => {
  it('keeps the value between the minimum and 1', () => {
    expect(clampPictureOpacity(0)).toBe(MIN_PICTURE_OPACITY);
    expect(clampPictureOpacity(5)).toBe(1);
    expect(clampPictureOpacity(0.6)).toBe(0.6);
  });

  it('falls back to the default for a value that is not a number', () => {
    expect(clampPictureOpacity(Number.NaN)).toBe(DEFAULT_PICTURE_OPACITY);
  });
});

describe('buildPictureLegend', () => {
  it('gives the terrain picture a range, unit and description', () => {
    expect(buildPictureLegend(dem)).toEqual({
      title: 'Terrain (DEM)',
      min: '-3.4',
      max: '5.3',
      unit: 'm',
      description: 'Height relative to the surroundings.',
      date: null,
    });
  });

  it('gives photographs no legend', () => {
    expect(buildPictureLegend(rgb)).toBeNull();
    expect(buildPictureLegend({ ...rgb, id: 'rgb_enhanced' })).toBeNull();
  });

  it('gives no legend when the range is missing', () => {
    expect(buildPictureLegend({ ...dem, legend_min: null })).toBeNull();
    expect(buildPictureLegend({ ...dem, legend_max: undefined })).toBeNull();
  });

  it('leaves the unit and description out when they are missing', () => {
    expect(buildPictureLegend({ ...dem, legend_unit: null, description: undefined })).toMatchObject(
      {
        unit: null,
        description: null,
      },
    );
  });
});

describe('formatPictureDate', () => {
  it('writes an ISO date the way a farmer reads it', () => {
    expect(formatPictureDate('2026-11-24')).toBe('24 Nov 2026');
    expect(formatPictureDate('2026-11-24T10:30:00Z')).toBe('24 Nov 2026');
  });

  it('has nothing to say without a date, and passes text it cannot read through', () => {
    expect(formatPictureDate(null)).toBeNull();
    expect(formatPictureDate(undefined)).toBeNull();
    expect(formatPictureDate('')).toBeNull();
    expect(formatPictureDate('last week')).toBe('last week');
  });

  it('puts the date in the terrain legend', () => {
    expect(buildPictureLegend({ ...dem, date: '2026-11-24' })?.date).toBe('24 Nov 2026');
  });
});
