import { getMetric, isMetricKey, formatCount, type AdvisoryItem, type GridId } from '@/domain';
import { EmptyState, cn } from '@/components/ui';
import { PriorityBadge } from './PriorityBadge';
import { priorityOf } from './summary';

export interface AdvisoryListProps {
  readonly heading: string;
  readonly items: readonly AdvisoryItem[];
  /** Advisories for metrics with no raw value: shown only here, muted, per ADR-004. */
  readonly noDataItems?: readonly AdvisoryItem[];
  /** Click-to-highlight: called with the cell ids the clicked advisory applies to. */
  readonly onHighlight?: ((cellIds: readonly GridId[]) => void) | undefined;
  /** The cells now highlighted on the map, so the matching card can show it is the one on. */
  readonly highlightedIds?: readonly string[] | undefined;
}

function sameCells(item: AdvisoryItem, highlighted: readonly string[] | undefined): boolean {
  if (highlighted === undefined || highlighted.length === 0) return false;
  return (
    highlighted.length === item.cellIds.length &&
    item.cellIds.every((id, index) => String(id) === highlighted[index])
  );
}

function isFarmLevel(item: AdvisoryItem): boolean {
  return isMetricKey(item.metric) && getMetric(item.metric).scope === 'farm';
}

const itemKey = (item: AdvisoryItem): string => `${item.metric}|${item.text}`;

function AdvisoryRow({
  item,
  muted,
  active,
  onHighlight,
}: {
  readonly item: AdvisoryItem;
  readonly muted: boolean;
  readonly active: boolean;
  readonly onHighlight?: (() => void) | undefined;
}) {
  const body = (
    <>
      {muted ? null : <PriorityBadge priority={priorityOf(item)} />}
      <p className={cn('text-base', muted ? 'text-fg-muted' : 'font-medium text-fg')}>
        {item.text}
      </p>
      <p className="text-sm text-fg-muted">
        Applies to {formatCount(item.cellCount)} of {formatCount(item.totalCells)} cells
      </p>
      {isFarmLevel(item) ? (
        <p className="text-xs text-fg-muted italic">
          Farm-level: same for every cell (weather is measured at the farm centre)
        </p>
      ) : null}
    </>
  );

  if (onHighlight === undefined) {
    return (
      <li className="flex flex-col items-start gap-1 rounded-panel border border-border bg-surface p-3">
        {body}
      </li>
    );
  }

  return (
    <li>
      <button
        type="button"
        aria-pressed={active}
        onClick={onHighlight}
        className={cn(
          'flex w-full flex-col items-start gap-1 rounded-panel border p-3 text-left hover:bg-surface-muted',
          active ? 'border-accent bg-accent-subtle' : 'border-border bg-surface',
        )}
      >
        {body}
        <span className="mt-0.5 text-sm font-medium text-accent">
          {active ? '✓ Showing these cells on the map' : 'Show these cells on the map'}
        </span>
      </button>
    </li>
  );
}

/**
 * Advisory texts grouped and de-duplicated across cells (`domain/advisories.ts`), each as a card
 * with a priority (how much of the field it applies to) and how many cells it applies to. Choosing
 * one highlights those cells on the map; choosing it again clears the highlight. Advisories whose
 * metric has no raw value never appear in the main list: they are passed separately as
 * `noDataItems` and rendered in their own muted group (ADR-004).
 */
export function AdvisoryList({
  heading,
  items,
  noDataItems = [],
  onHighlight,
  highlightedIds,
}: AdvisoryListProps) {
  return (
    <div className="flex flex-col gap-3">
      {items.length === 0 ? (
        <EmptyState
          headingLevel={4}
          title="No recommended actions"
          description="No area of the field is below the attention level, so nothing needs doing right now."
        />
      ) : (
        <ul aria-label={heading} className="flex flex-col gap-2">
          {items.map((item) => {
            const active = sameCells(item, highlightedIds);
            return (
              <AdvisoryRow
                key={itemKey(item)}
                item={item}
                muted={false}
                active={active}
                onHighlight={
                  onHighlight === undefined
                    ? undefined
                    : () => {
                        onHighlight(active ? [] : item.cellIds);
                      }
                }
              />
            );
          })}
        </ul>
      )}

      {noDataItems.length > 0 ? <NoDataAdvisories items={noDataItems} /> : null}
    </div>
  );
}

/** Advice the backend sent for readings that are missing: kept apart and muted (ADR-004). */
export function NoDataAdvisories({ items }: { readonly items: readonly AdvisoryItem[] }) {
  return (
    <div role="group" aria-label="No data" className="flex flex-col gap-2">
      <p className="text-sm text-fg-muted">
        These readings are missing for some cells, so the advice below is not based on a measured
        value.
      </p>
      <ul aria-label="Advisories with no raw value" className="flex flex-col gap-2">
        {items.map((item) => (
          <AdvisoryRow key={itemKey(item)} item={item} muted active={false} />
        ))}
      </ul>
    </div>
  );
}
