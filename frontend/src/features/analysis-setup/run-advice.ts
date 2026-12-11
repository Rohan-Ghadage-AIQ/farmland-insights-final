import {
  CELL_WARN_THRESHOLD,
  estimateCellCount,
  GRID_SIZE_PRESETS,
  type CellWarningLevel,
} from '@/domain';

/** Beyond this many days a run takes noticeably longer, so say so before it starts. */
export const LONG_PERIOD_DAYS = 60;

/**
 * A bigger grid size that would bring the run back under the "slow" threshold, so the warning can
 * offer a one-click fix. Prefers the smallest preset that is fast enough (the most detail you can
 * keep); if none is, the biggest preset. `null` when no bigger preset exists.
 */
export function suggestGridSize(
  areaHectares: number | null,
  gridSize: number | null,
): number | null {
  if (areaHectares === null || gridSize === null) return null;
  const bigger = GRID_SIZE_PRESETS.filter((preset) => preset > gridSize);
  if (bigger.length === 0) return null;
  const fastEnough = bigger.find(
    (preset) => estimateCellCount(areaHectares, preset) <= CELL_WARN_THRESHOLD,
  );
  return fastEnough ?? bigger[bigger.length - 1] ?? null;
}

/** Plain-words warning for a big grid; `null` when the number of cells is fine. */
export function cellNoticeText(cellCount: number, level: CellWarningLevel): string | null {
  const cells = cellCount.toLocaleString();
  if (level === 'warn') {
    return `Your field would be cut into about ${cells} small squares (cells). That is a lot, so the analysis will be slow and may take several minutes.`;
  }
  if (level === 'confirm') {
    return `Your field would be cut into about ${cells} small squares (cells). That is a very large number: the analysis could take a long time, and we will ask you to confirm before it starts.`;
  }
  return null;
}

/** Plain-words warning for a long period; `null` when the period is short enough. */
export function longPeriodText(days: number | null): string | null {
  if (days === null || days <= LONG_PERIOD_DAYS) return null;
  return `${String(days)} days is a long period. The analysis may take a minute or two longer. A shorter period is faster.`;
}
