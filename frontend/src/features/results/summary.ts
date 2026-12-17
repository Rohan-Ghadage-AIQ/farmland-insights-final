import {
  CLUSTERS,
  cellsNeedingAttention,
  farmClusterStats,
  formatCount,
  type AdvisoryItem,
  type AttentionSummary,
  type ClusterKey,
  type GridAnalysisFeature,
} from '@/domain';
import { bandOf, type ScoreBand } from './ratings';

/** How the field as a whole is doing, from "nothing to rate" to "healthy". */
export type FarmStatus = 'nodata' | 'attention' | 'mixed' | 'minor' | 'healthy';

export interface WeakestArea {
  readonly cluster: ClusterKey;
  readonly label: string;
  readonly mean: number;
  readonly band: ScoreBand;
}

export interface FarmSummary {
  readonly status: FarmStatus;
  /** One plain sentence, e.g. "Most of your field needs attention: 438 of 440 cells have a low score in at least one area." */
  readonly headline: string;
  readonly attention: AttentionSummary;
  /** The cluster with the lowest average score, or null when no cluster has data. */
  readonly weakest: WeakestArea | null;
}

const cellsWord = (total: number): string => (total === 1 ? 'cell' : 'cells');

/** Turns the per-cell scores into the sentence a farmer reads first. */
export function summarizeFarm(cells: readonly GridAnalysisFeature[]): FarmSummary {
  const attention = cellsNeedingAttention(cells);
  const stats = farmClusterStats(cells);

  let weakest: WeakestArea | null = null;
  for (const { key, label } of CLUSTERS) {
    const mean = stats[key].mean;
    if (mean === null) continue;
    if (weakest === null || mean < weakest.mean) {
      const band = bandOf(mean);
      if (band !== null) weakest = { cluster: key, label, mean, band };
    }
  }

  if (cells.length === 0 || weakest === null) {
    return {
      status: 'nodata',
      headline: 'There is not enough satellite data to rate this field.',
      attention,
      weakest: null,
    };
  }

  const { count, total } = attention;
  const outOf = `${formatCount(count)} of ${formatCount(total)} ${cellsWord(total)}`;
  const verb = count === 1 ? 'has' : 'have';
  const lowPart = 'a low score in at least one area';
  const share = total === 0 ? 0 : count / total;

  if (count === 0) {
    return {
      status: 'healthy',
      headline: `Your field looks healthy: none of its ${formatCount(total)} ${cellsWord(total)} has a low score.`,
      attention,
      weakest,
    };
  }
  if (share >= 0.75) {
    return {
      status: 'attention',
      headline: `Most of your field needs attention: ${outOf} ${verb} ${lowPart}.`,
      attention,
      weakest,
    };
  }
  if (share >= 0.25) {
    return {
      status: 'mixed',
      headline: `Parts of your field need attention: ${outOf} ${verb} ${lowPart}.`,
      attention,
      weakest,
    };
  }
  return {
    status: 'minor',
    headline: `Most of your field looks fine, but a few spots need attention: ${outOf} ${verb} ${lowPart}.`,
    attention,
    weakest,
  };
}

export type ActionPriority = 'high' | 'medium' | 'low';

export const PRIORITY_WORD: Readonly<Record<ActionPriority, string>> = {
  high: 'High priority',
  medium: 'Medium priority',
  low: 'Low priority',
};

/** The more of the field an action applies to, the higher it ranks: half or more is high. */
export function priorityOf(item: Pick<AdvisoryItem, 'cellCount' | 'totalCells'>): ActionPriority {
  if (item.totalCells === 0) return 'low';
  const share = item.cellCount / item.totalCells;
  if (share >= 0.5) return 'high';
  return share >= 0.2 ? 'medium' : 'low';
}

/** How many of the three bars are filled for a priority (so it reads without colour). */
export const PRIORITY_BARS: Readonly<Record<ActionPriority, number>> = {
  high: 3,
  medium: 2,
  low: 1,
};
