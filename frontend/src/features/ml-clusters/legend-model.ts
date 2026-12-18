/**
 * Pure legend logic for the crop-cluster page: grouping clusters by their identified
 * crop, the checkbox rules for which crops are highlighted on the map, and evenly
 * spaced (stride) sampling of farms for previews.
 */

import type { FarmCollection, MlClusterResult } from '@/api';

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

/**
 * Evenly spaced (stride) sample of a farm collection for previews: picks
 * `round(i * (n - 1) / (limit - 1))` for i in [0, limit), deduped and in
 * collection order, so a preview covers the whole area (and crop mix) rather
 * than one corner of it. The endpoints are always included; a limit of 1
 * returns the first feature. A null/non-finite limit, or a limit at or above
 * the farm count, returns the collection unchanged; a limit of 0 or less
 * returns an empty collection. The input is never mutated.
 */
export function strideSampleFeatures(
  collection: FarmCollection,
  limit: number | null | undefined,
): FarmCollection {
  if (limit === null || limit === undefined || !Number.isFinite(limit)) return collection;
  const wanted = Math.trunc(limit);
  if (wanted <= 0) return { ...collection, features: [] };
  const count = collection.features.length;
  if (wanted >= count) return collection;
  if (wanted === 1) {
    const first = collection.features[0];
    return { ...collection, features: first === undefined ? [] : [first] };
  }
  const indices = new Set<number>();
  for (let i = 0; i < wanted; i += 1) {
    indices.add(Math.round((i * (count - 1)) / (wanted - 1)));
  }
  const features = [...indices]
    .sort((a, b) => a - b)
    .flatMap((index) => {
      const feature = collection.features[index];
      return feature === undefined ? [] : [feature];
    });
  return { ...collection, features };
}
