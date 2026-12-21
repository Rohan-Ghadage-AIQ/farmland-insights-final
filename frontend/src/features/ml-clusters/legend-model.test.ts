import { describe, expect, it } from 'vitest';
import type { FarmCollection } from '@/api';
import {
  groupClustersByCrop,
  groupPredictionsByCrop,
  isAllSelected,
  strideSampleFeatures,
  toggleAllCrops,
  toggleCrop,
  type ClusterSummary,
  type PredictionSummary,
} from './legend-model';

function cluster(id: string, crop: string, farms: number, areaHa: number): ClusterSummary {
  return {
    id,
    crop,
    color: '#7aa7d9',
    farms,
    areaHa,
    agreementShare: 0.6,
    meanConfidence: 0.55,
    indices: {},
  };
}

describe('groupClustersByCrop', () => {
  it('groups clusters by crop in first-appearance order with totals', () => {
    const groups = groupClustersByCrop([
      cluster('A', 'Cotton', 99, 253.76),
      cluster('B', 'Gram', 72, 154.06),
      cluster('C', 'Sorghum', 67, 141.29),
      cluster('D', 'Sorghum', 48, 94.17),
      cluster('E', 'Other', 35, 66.08),
      cluster('F', 'Sorghum', 34, 65.36),
    ]);
    expect(groups.map((g) => g.crop)).toEqual(['Cotton', 'Gram', 'Sorghum', 'Other']);
    const sorghum = groups[2];
    expect(sorghum?.clusters.map((c) => c.id)).toEqual(['C', 'D', 'F']);
    expect(sorghum?.farms).toBe(67 + 48 + 34);
    expect(sorghum?.areaHa).toBeCloseTo(141.29 + 94.17 + 65.36, 5);
  });

  it('returns an empty list for no clusters', () => {
    expect(groupClustersByCrop([])).toEqual([]);
  });
});

function prediction(
  predicted: string,
  cluster: string | null,
  cropColor: string | null,
  clusterCrop: string | null = null,
): PredictionSummary {
  return {
    field_id: 'f1',
    predicted,
    confidence: 0.9,
    cluster,
    clusterCrop,
    color: '#cluster-color',
    cropColor,
    top: [],
  };
}

// Group order is first-appearance in `predictions` (not farms-descending):
// the backend order is preserved, keeping the legend stable for a given result.
describe('groupPredictionsByCrop', () => {
  it("groups by each farm's OWN predicted crop, ignoring clusterCrop, with cluster breakdowns", () => {
    const groups = groupPredictionsByCrop([
      prediction('Wheat', 'A', '#111111', 'Wheat'),
      // Own crop is Gram even though its cluster's crop is Wheat: must not
      // be grouped under Wheat (that is the batch-dependent behaviour).
      prediction('Gram', 'A', '#222222', 'Wheat'),
      prediction('Wheat', 'A', '#111111', 'Wheat'),
      prediction('Wheat', 'B', '#111111', 'Wheat'),
      prediction('Gram', 'B', '#222222', 'Wheat'),
      prediction('Sorghum', null, null, 'Sorghum'),
    ]);

    expect(groups.map((g) => g.crop)).toEqual(['Wheat', 'Gram', 'Sorghum']);
    expect(groups.map((g) => g.farms)).toEqual([3, 2, 1]);
    expect(groups[0]?.clusters).toEqual([
      { id: 'A', farms: 2 },
      { id: 'B', farms: 1 },
    ]);
    expect(groups[1]?.clusters).toEqual([
      { id: 'A', farms: 1 },
      { id: 'B', farms: 1 },
    ]);
    // A farm with no cluster counts towards its crop but has no breakdown entry.
    expect(groups[2]?.clusters).toEqual([]);
    expect(groups.map((g) => g.cropColor)).toEqual(['#111111', '#222222', null]);
  });

  it('keeps first-appearance order even when a later crop has more farms', () => {
    const groups = groupPredictionsByCrop([
      prediction('Wheat', 'A', '#111111'),
      prediction('Gram', 'A', '#222222'),
      prediction('Gram', 'A', '#222222'),
      prediction('Gram', 'A', '#222222'),
    ]);
    expect(groups.map((g) => g.crop)).toEqual(['Wheat', 'Gram']);
    expect(groups.map((g) => g.farms)).toEqual([1, 3]);
  });

  it('always lists Other (the residual rare-crop bucket) last, even when it appears first', () => {
    const groups = groupPredictionsByCrop([
      prediction('Other', 'A', '#8a968d'),
      prediction('Other', 'A', '#8a968d'),
      prediction('Other', 'A', '#8a968d'),
      prediction('Wheat', 'B', '#111111'),
      prediction('Gram', 'C', '#222222'),
    ]);
    expect(groups.map((g) => g.crop)).toEqual(['Wheat', 'Gram', 'Other']);
    expect(groups.map((g) => g.farms)).toEqual([1, 1, 3]);
  });

  it("takes cropColor from the crop's first prediction (null/empty there means null)", () => {
    const groups = groupPredictionsByCrop([
      prediction('Wheat', 'A', '#aaaaaa'),
      prediction('Wheat', 'A', '#bbbbbb'),
      prediction('Gram', 'A', ''),
      prediction('Gram', 'A', '#222222'),
    ]);
    expect(groups[0]?.cropColor).toBe('#aaaaaa');
    expect(groups[1]?.cropColor).toBeNull();
  });

  it('returns an empty list for no predictions', () => {
    expect(groupPredictionsByCrop([])).toEqual([]);
  });
});

describe('toggleCrop', () => {
  it('checks an unchecked crop and unchecks a checked one', () => {
    expect(toggleCrop(new Set(), 'Wheat')).toEqual(new Set(['Wheat']));
    expect(toggleCrop(new Set(['Wheat']), 'Wheat')).toEqual(new Set());
  });

  it('toggles only the named crop and does not mutate the input', () => {
    const selected = new Set(['Wheat', 'Gram']);
    expect(toggleCrop(selected, 'Gram')).toEqual(new Set(['Wheat']));
    expect(toggleCrop(selected, 'Sorghum')).toEqual(new Set(['Wheat', 'Gram', 'Sorghum']));
    expect(selected).toEqual(new Set(['Wheat', 'Gram']));
  });
});

describe('toggleAllCrops / isAllSelected', () => {
  const allCrops = ['Wheat', 'Gram', 'Sorghum'];

  it('reports all-selected only when every crop is checked', () => {
    expect(isAllSelected(new Set(allCrops), allCrops)).toBe(true);
    expect(isAllSelected(new Set(['Wheat']), allCrops)).toBe(false);
    expect(isAllSelected(new Set(), allCrops)).toBe(false);
    expect(isAllSelected(new Set(), [])).toBe(false);
  });

  it('selects all crops from a partial or empty selection', () => {
    expect(toggleAllCrops(new Set(['Wheat']), allCrops)).toEqual(new Set(allCrops));
    expect(toggleAllCrops(new Set(), allCrops)).toEqual(new Set(allCrops));
  });

  it('clears all crops when every crop is already selected', () => {
    expect(toggleAllCrops(new Set(allCrops), allCrops)).toEqual(new Set());
  });
});

function farmCollection(count: number): FarmCollection {
  return {
    type: 'FeatureCollection',
    features: Array.from({ length: count }, (_, index) => ({
      type: 'Feature',
      properties: { index },
    })),
  };
}

describe('strideSampleFeatures', () => {
  it('picks endpoints with even spacing: 451 farms sampled to 50', () => {
    const collection = farmCollection(451);
    const sampled = strideSampleFeatures(collection, 50);
    const indices = sampled.features.map((feature) => collection.features.indexOf(feature));

    expect(sampled.features).toHaveLength(50);
    expect(new Set(indices).size).toBe(50);
    expect(indices[0]).toBe(0);
    expect(indices[indices.length - 1]).toBe(450);
    expect(
      indices.every((value, i) => i === 0 || value > (indices[i - 1] ?? Number.NEGATIVE_INFINITY)),
    ).toBe(true);
    // Even spacing between the endpoints, rounded.
    expect(indices).toEqual(Array.from({ length: 50 }, (_, i) => Math.round((i * 450) / 49)));
    expect(collection.features).toHaveLength(451);
  });

  it('returns the collection unchanged when limit is null or at/above the count', () => {
    const collection = farmCollection(10);
    expect(strideSampleFeatures(collection, null)).toBe(collection);
    expect(strideSampleFeatures(collection, 10)).toBe(collection);
    expect(strideSampleFeatures(collection, 500)).toBe(collection);
  });

  it('returns the first feature for a limit of 1', () => {
    const collection = farmCollection(451);
    const sampled = strideSampleFeatures(collection, 1);
    expect(sampled.features).toEqual([collection.features[0]]);
  });

  it('returns no features for a limit of 0 or less', () => {
    const collection = farmCollection(10);
    expect(strideSampleFeatures(collection, 0).features).toEqual([]);
    expect(strideSampleFeatures(collection, -5).features).toEqual([]);
    expect(collection.features).toHaveLength(10);
  });

  it('picks both endpoints for a limit of 2', () => {
    const collection = farmCollection(100);
    expect(strideSampleFeatures(collection, 2).features).toEqual([
      collection.features[0],
      collection.features[99],
    ]);
  });
});
