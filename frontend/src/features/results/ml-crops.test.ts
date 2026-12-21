import { describe, expect, it } from 'vitest';
import type { MlClusterResult } from '@/api';
import { mlCropSummaries, withOtherLast } from './ml-crops';

function result(overrides: Partial<MlClusterResult>): MlClusterResult {
  return {
    seasonWindow: { start: '2025-09-01', end: '2026-04-30', periods: 24 },
    membersUsed: [],
    modelKind: null,
    clusters: [],
    crops: [],
    predictions: [],
    geojson: { type: 'FeatureCollection', features: [] },
    ...overrides,
  };
}

describe('withOtherLast', () => {
  it('moves Other to the end, keeping the relative order of the rest', () => {
    const items = [{ crop: 'Other' }, { crop: 'Wheat' }, { crop: 'Gram' }, { crop: 'Other' }];
    expect(withOtherLast(items).map((i) => i.crop)).toEqual(['Wheat', 'Gram', 'Other', 'Other']);
    // Input not mutated.
    expect(items.map((i) => i.crop)).toEqual(['Other', 'Wheat', 'Gram', 'Other']);
  });

  it('leaves lists without Other unchanged', () => {
    const items = [{ crop: 'Wheat' }, { crop: 'Gram' }];
    expect(withOtherLast(items).map((i) => i.crop)).toEqual(['Wheat', 'Gram']);
  });
});

describe('mlCropSummaries', () => {
  it('lists Other last from crops[] even when it has the most farms', () => {
    const summaries = mlCropSummaries(
      result({
        crops: [
          { crop: 'Other', cropColor: '#8a968d', farms: 12, areaHa: 9.5, indices: {} },
          {
            crop: 'Wheat',
            cropColor: '#f2d13c',
            farms: 3,
            areaHa: 2.0,
            indices: { NDVI_peak: 0.8 },
          },
          { crop: 'Gram', cropColor: '#7ac74f', farms: 2, areaHa: 1.0, indices: {} },
        ],
      }),
    );
    expect(summaries.map((s) => s.crop)).toEqual(['Wheat', 'Gram', 'Other']);
    expect(summaries[2]?.farms).toBe(12);
  });

  it('lists Other last when aggregating from predictions', () => {
    const pred = (predicted: string, fieldId: string) => ({
      field_id: fieldId,
      predicted,
      confidence: 0.9,
      cluster: 'A',
      clusterCrop: null,
      color: null,
      cropColor: '#8a968d',
      top: [],
    });
    const summaries = mlCropSummaries(
      result({ predictions: [pred('Other', 'f1'), pred('Wheat', 'f2'), pred('Other', 'f3')] }),
    );
    expect(summaries.map((s) => s.crop)).toEqual(['Wheat', 'Other']);
    expect(summaries.map((s) => s.farms)).toEqual([1, 2]);
  });
});
