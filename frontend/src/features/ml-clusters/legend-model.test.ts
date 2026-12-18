import { describe, expect, it } from 'vitest';
import {
  groupClustersByCrop,
  isAllSelected,
  toggleAllCrops,
  toggleCrop,
  type ClusterSummary,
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
