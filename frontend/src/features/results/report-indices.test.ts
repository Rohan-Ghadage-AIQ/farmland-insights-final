import { describe, expect, it } from 'vitest';
import { scaleColours } from '@/domain';
import {
  REPORT_INDEX_GROUPS,
  bandLabels,
  bandOf,
  groupTitle,
  rampColours,
  scaleColour,
  type IndexBands,
  type ReportIndex,
} from './report-indices';
import { assertDefined } from './test-support';

const UP: IndexBands = { domain: [0, 1], cuts: [0.3, 0.6], higherIsBetter: true };
const DOWN: IndexBands = { domain: [-1, 1], cuts: [-0.3, 0], higherIsBetter: false };
const STANDARD = scaleColours('standard');
const COLOURBLIND = scaleColours('colourblind');

function indexOf(key: string): ReportIndex {
  const found = REPORT_INDEX_GROUPS.flatMap((g) => g.indices).find((i) => i.key === key);
  assertDefined(found, `no report index ${key}`);
  return found;
}

describe('report index bands', () => {
  it('rates values on both sides of each cut', () => {
    expect([0.29, 0.3, 0.59, 0.6].map((v) => bandOf(UP, v))).toEqual([
      'bad',
      'medium',
      'medium',
      'good',
    ]);
    expect([-0.31, -0.3, 0, 0.01].map((v) => bandOf(DOWN, v))).toEqual([
      'good',
      'good',
      'medium',
      'bad',
    ]);
  });

  it('keeps the poor end of the palette at the unhealthy end whichever way the index runs, and clamps out-of-range values', () => {
    expect(scaleColour(UP, -5, 'standard')).toBe(STANDARD[0]);
    expect(scaleColour(UP, 5, 'standard')).toBe(STANDARD.at(-1));
    expect(scaleColour(DOWN, 1, 'standard')).toBe(STANDARD[0]);
    expect(scaleColour(DOWN, -1, 'standard')).toBe(STANDARD.at(-1));
  });

  it('takes every colour from the chosen palette', () => {
    expect(scaleColour(UP, 0, 'colourblind')).toBe(COLOURBLIND[0]);
    expect(scaleColour(UP, 1, 'colourblind')).toBe(COLOURBLIND.at(-1));
    expect(rampColours(UP, 'colourblind')).toEqual(COLOURBLIND);
    expect(rampColours(DOWN, 'colourblind')).toEqual([...COLOURBLIND].reverse());
  });

  it('covers the requested sections in order, with the new indices where they belong', () => {
    expect(REPORT_INDEX_GROUPS.map((g) => [g.heading, g.indices.map((i) => i.key)])).toEqual([
      ['Radar', ['rvi', 'rsm']],
      ['Crop Health', ['ndvi', 'evi', 'savi', 'msavi2', 'ndre', 'cire']],
      ['Irrigation', ['ndwi', 'ndwi_farmonaut', 'ndmi', 'et_actual']],
    ]);
  });

  it('titles a group with the indices that have a page', () => {
    const [radar, crop, irrigation] = REPORT_INDEX_GROUPS;
    assertDefined(radar);
    assertDefined(crop);
    assertDefined(irrigation);
    expect(groupTitle(radar, radar.indices)).toBe('Radar (RVI, RSM)');
    expect(
      groupTitle(
        crop,
        crop.indices.filter((i) => i.optional !== true),
      ),
    ).toBe('Crop Health (NDVI, EVI, SAVI, NDRE)');
    expect(groupTitle(crop, crop.indices)).toBe(
      'Crop Health (NDVI, EVI, SAVI, MSAVI2, NDRE, CIre)',
    );
    expect(groupTitle(irrigation, irrigation.indices)).toBe(
      'Irrigation (NDWI, Farmonaut NDWI, NDMI, Evapotranspiration)',
    );
  });
});

describe('new indices', () => {
  it('rates RSM as dry, adequate and wet in neutral colours, wet being strictly above 0.6', () => {
    const { bands } = indexOf('rsm');
    assertDefined(bands);
    expect(bandLabels(bands)).toEqual({ bad: 'Dry', medium: 'Adequate', good: 'Wet' });
    expect(bands.cuts).toEqual([0.3, 0.6]);
    expect(bands.neutral).toBe(true);
    expect([0.29, 0.3, 0.6, 0.61].map((v) => bandOf(bands, v))).toEqual([
      'bad',
      'medium',
      'medium',
      'good',
    ]);
    // Neutral in the standard palette: sand to blue, not the red-to-green scale.
    expect(rampColours(bands, 'standard')).not.toEqual(STANDARD);
    expect(rampColours(bands, 'colourblind')).toEqual(COLOURBLIND);
  });

  it('leaves CIre unrated and both new optical pages optional', () => {
    expect(indexOf('cire').bands?.rated).toBe(false);
    expect(indexOf('cire').optional).toBe(true);
    expect(indexOf('msavi2').optional).toBe(true);
    expect(indexOf('msavi2').bands?.cuts).toEqual(indexOf('savi').bands?.cuts);
    expect(bandLabels(UP)).toEqual({ good: 'Good', medium: 'Medium', bad: 'Bad' });
  });
});
