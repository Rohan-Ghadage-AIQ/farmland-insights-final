/**
 * Pure legend logic for the crop-cluster page: grouping clusters by their identified
 * crop, and the checkbox rules for which crops are highlighted on the map.
 */

import type { MlClusterResult } from '@/api';

export type ClusterSummary = MlClusterResult['clusters'][number];

export interface CropGroup {
  readonly crop: string;
  readonly clusters: readonly ClusterSummary[];
  readonly farms: number;
  readonly areaHa: number;
}

/** Clusters grouped by identified crop, groups in first-appearance order. */
export function groupClustersByCrop(clusters: readonly ClusterSummary[]): readonly CropGroup[] {
  const groups = new Map<string, { clusters: ClusterSummary[]; farms: number; areaHa: number }>();
  for (const cluster of clusters) {
    const existing = groups.get(cluster.crop);
    if (existing === undefined) {
      groups.set(cluster.crop, {
        clusters: [cluster],
        farms: cluster.farms,
        areaHa: cluster.areaHa,
      });
    } else {
      existing.clusters.push(cluster);
      existing.farms += cluster.farms;
      existing.areaHa += cluster.areaHa;
    }
  }
  return [...groups.entries()].map(([crop, group]) => ({
    crop,
    clusters: group.clusters,
    farms: group.farms,
    areaHa: group.areaHa,
  }));
}

/** Toggle one crop in the highlighted set, leaving other crops untouched. */
export function toggleCrop(selected: ReadonlySet<string>, crop: string): Set<string> {
  const next = new Set(selected);
  if (next.has(crop)) {
    next.delete(crop);
  } else {
    next.add(crop);
  }
  return next;
}

/** True when there is at least one crop and every crop is highlighted. */
export function isAllSelected(selected: ReadonlySet<string>, allCrops: readonly string[]): boolean {
  return allCrops.length > 0 && allCrops.every((crop) => selected.has(crop));
}

/** Select-all checkbox: clears everything when all crops are on, otherwise selects all. */
export function toggleAllCrops(
  selected: ReadonlySet<string>,
  allCrops: readonly string[],
): Set<string> {
  return isAllSelected(selected, allCrops) ? new Set<string>() : new Set(allCrops);
}
