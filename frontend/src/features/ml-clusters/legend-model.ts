/**
 * Pure legend logic for the crop-cluster page: grouping clusters by their identified
 * crop, grouping predictions by each farm's OWN predicted crop, the checkbox rules
 * for which crops are highlighted on the map, and evenly spaced (stride) sampling
 * of farms for previews.
 */

import type { FarmCollection, MlClusterResult } from '@/api';
import { withOtherLast } from '../results/ml-crops';

export type ClusterSummary = MlClusterResult['clusters'][number];

export type PredictionSummary = MlClusterResult['predictions'][number];

export interface CropGroup {
  readonly crop: string;
  readonly clusters: readonly ClusterSummary[];
  readonly farms: number;
  readonly areaHa: number;
}

/** Clusters grouped by identified crop, groups in first-appearance order ("Other" last). */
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
  return withOtherLast(
    [...groups.entries()].map(([crop, group]) => ({
      crop,
      clusters: group.clusters,
      farms: group.farms,
      areaHa: group.areaHa,
    })),
  );
}

export interface PredictionCropCluster {
  readonly id: string;
  readonly farms: number;
}

export interface PredictionCropGroup {
  readonly crop: string;
  readonly farms: number;
  /**
   * Colour for this crop: the first prediction's `cropColor` for the crop
   * (in predictions order), or null when that prediction has none.
   */
  readonly cropColor: string | null;
  readonly clusters: readonly PredictionCropCluster[];
}

/**
 * Predictions grouped by each farm's OWN predicted crop (`predicted`), NOT by
 * the cluster's majority crop (`clusterCrop`): a farm's own crop is stable
 * across runs, while its cluster (and the cluster's crop/colour) can change
 * with the batch. Groups are in first-appearance order of the crop in
 * `predictions`; the per-crop cluster breakdown (which clusters contain farms
 * of this crop, and how many) is likewise in first-appearance order.
 * Predictions with no cluster (null/empty) count towards the crop total but
 * add no cluster-breakdown entry. "Other" (the residual rare-crop bucket) is
 * always listed last. The input is not mutated.
 */
export function groupPredictionsByCrop(
  predictions: readonly PredictionSummary[],
): readonly PredictionCropGroup[] {
  const groups = new Map<
    string,
    {
      farms: number;
      cropColor: string | null;
      clusters: Map<string, number>;
    }
  >();
  for (const prediction of predictions) {
    const crop = prediction.predicted;
    let group = groups.get(crop);
    if (group === undefined) {
      group = {
        farms: 0,
        cropColor:
          typeof prediction.cropColor === 'string' && prediction.cropColor !== ''
            ? prediction.cropColor
            : null,
        clusters: new Map<string, number>(),
      };
      groups.set(crop, group);
    }
    group.farms += 1;
    const clusterId = prediction.cluster;
    if (typeof clusterId === 'string' && clusterId !== '') {
      group.clusters.set(clusterId, (group.clusters.get(clusterId) ?? 0) + 1);
    }
  }
  return withOtherLast(
    [...groups.entries()].map(([crop, group]) => ({
      crop,
      farms: group.farms,
      cropColor: group.cropColor,
      clusters: [...group.clusters.entries()].map(([id, farms]) => ({ id, farms })),
    })),
  );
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
