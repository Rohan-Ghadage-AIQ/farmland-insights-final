import type { ReactNode } from 'react';
import {
  ATTENTION_THRESHOLD,
  CLUSTERS,
  farmClusterStats,
  formatCount,
  formatIndex,
  groupAdvisories,
  type StageSummary,
  topAdvisories,
  type GridAnalysisFeature,
  type GridId,
  type PaletteMode,
} from '@/domain';
import { AlertIcon, CheckIcon, EmptyState, InfoIcon, cn, type IconProps } from '@/components/ui';
import { AdvisoryList, NoDataAdvisories } from './AdvisoryList';
import { ClusterBarChart, type ClusterBarDatum } from './ClusterBarChart';
import { DisclosureSection } from './DisclosureSection';
import { RatingBadge } from './RatingBadge';
import { hasAnySatelliteMetric } from './satellite';
import { summarizeFarm, type FarmStatus } from './summary';

export interface FarmSummaryPanelProps {
  readonly cells: readonly GridAnalysisFeature[];
  /** Click-to-highlight on a recommended action. */
  readonly onHighlight?: ((cellIds: readonly GridId[]) => void) | undefined;
  /** The cells now highlighted, so the matching action card can show it is switched on. */
  readonly highlightedIds?: readonly string[] | undefined;
  /** Colours of the rating badges (standard or colour-blind). */
  readonly paletteMode?: PaletteMode | undefined;
  /** Where the crop is in its growth, calmly worded; nothing is shown when null. */
  readonly stage?: StageSummary | null | undefined;
  /** Shown between "What to do first" and the details, e.g. the download buttons. */
  readonly afterActions?: ReactNode;
}

/** How many actions get a card at the top; the rest wait in a folded list. */
const TOP_ACTIONS = 3;

const STATUS: Record<
  FarmStatus,
  { readonly word: string; readonly Icon: (props: IconProps) => ReactNode; readonly box: string }
> = {
  attention: { word: 'Needs attention', Icon: AlertIcon, box: 'border-danger bg-danger-bg' },
  mixed: { word: 'Mixed', Icon: AlertIcon, box: 'border-warning bg-warning-bg' },
  minor: { word: 'Mostly fine', Icon: CheckIcon, box: 'border-success bg-success-bg' },
  healthy: { word: 'Healthy', Icon: CheckIcon, box: 'border-success bg-success-bg' },
  nodata: { word: 'Not enough data', Icon: InfoIcon, box: 'border-border-strong bg-surface-muted' },
};

const STATUS_TEXT: Record<FarmStatus, string> = {
  attention: 'text-danger',
  mixed: 'text-warning',
  minor: 'text-success',
  healthy: 'text-success',
  nodata: 'text-fg-muted',
};

/**
 * The inspector's default view, led by one plain sentence on how the field is doing, then the few
 * actions that matter most, then the details (scores per area) folded below. See
 * docs/FRONTEND_BUILD_PROMPT.md 3.4.
 */
export function FarmSummaryPanel({
  cells,
  onHighlight,
  highlightedIds,
  paletteMode,
  stage,
  afterActions,
}: FarmSummaryPanelProps) {
  if (cells.length === 0) {
    return (
      <EmptyState
        title="No cells to summarize"
        description="Run an analysis to see the farm's CPI scores and recommended actions."
      />
    );
  }

  const stats = farmClusterStats(cells);
  const data: ClusterBarDatum[] = CLUSTERS.map(({ key, label }) => ({
    cluster: key,
    label,
    value: stats[key].mean,
    min: stats[key].min,
    max: stats[key].max,
  }));

  const summary = summarizeFarm(cells);
  const { attention, weakest } = summary;
  const percent = attention.total === 0 ? 0 : Math.round((attention.count / attention.total) * 100);
  const grouped = groupAdvisories(cells);
  const top = topAdvisories(grouped);
  const first = top.slice(0, TOP_ACTIONS);
  const rest = top.slice(TOP_ACTIONS);
  const satelliteAvailable = hasAnySatelliteMetric(cells);
  const look = STATUS[summary.status];

  return (
    <div className="flex flex-col gap-5">
      {satelliteAvailable ? null : (
        <div
          role="status"
          className="rounded-panel border border-warning bg-warning-bg p-3 text-base text-warning"
        >
          Satellite data unavailable for this run. Only farm-level weather, if any, came back.
        </div>
      )}

      <section aria-labelledby="summary-heading" className="flex flex-col gap-3">
        <h3 id="summary-heading" className="text-md font-semibold text-fg">
          Summary
        </h3>
        <div
          data-status={summary.status}
          className={cn('flex flex-col gap-2 rounded-panel border p-3', look.box)}
        >
          <p
            className={cn(
              'flex items-center gap-1.5 text-sm font-semibold',
              STATUS_TEXT[summary.status],
            )}
          >
            <look.Icon />
            {look.word}
          </p>
          <p className="text-md font-semibold text-fg">{summary.headline}</p>
          {weakest === null ? null : (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg">
              <span>
                Weakest area: <strong>{weakest.label}</strong>, average{' '}
                <span className="tabular-nums">{formatIndex(weakest.mean)}</span>
              </span>
              <RatingBadge band={weakest.band} paletteMode={paletteMode} />
            </p>
          )}
        </div>

        {stage === null || stage === undefined ? null : (
          <div data-testid="stage-note" className="flex flex-col gap-0.5">
            <p className="text-sm font-medium text-fg">{stage.line}</p>
            {stage.note === null ? null : <p className="text-sm text-fg-muted">{stage.note}</p>}
          </div>
        )}

        <div className="flex flex-col gap-1">
          <h4 className="text-base font-semibold text-fg">Cells needing attention</h4>
          <p className="text-base text-fg">
            <span className="font-semibold tabular-nums">
              {formatCount(attention.count)} of {formatCount(attention.total)} cells
            </span>{' '}
            <span className="text-fg-muted tabular-nums">({String(percent)}%)</span>
          </p>
          <p className="text-sm text-fg-muted">
            A cell is counted when at least one of its health scores is Bad, which means below{' '}
            {formatIndex(ATTENTION_THRESHOLD)} on a scale from 0 to 1.
          </p>
          <DisclosureSection title="How is this worked out?" headingLevel={5} className="mt-1">
            <p className="text-sm text-fg">
              Each cell gets five health scores from the satellite pictures: canopy structure,
              chlorophyll, water and drought, environment and agro-meteorology. Every score runs
              from 0 (worst) to 1 (best).
            </p>
            <p className="text-sm text-fg">
              A score below {formatIndex(ATTENTION_THRESHOLD)} is rated Bad. If any score a cell has
              is Bad, the cell is counted here. Areas with no data are left out, never counted as
              zero.
            </p>
            <p className="text-sm text-fg-muted">
              The {formatIndex(ATTENTION_THRESHOLD)} line is a rule of thumb chosen by this app, not
              an official standard.
            </p>
          </DisclosureSection>
        </div>
      </section>

      <section aria-labelledby="actions-heading" className="flex flex-col gap-2">
        <h3 id="actions-heading" className="text-md font-semibold text-fg">
          What to do first
        </h3>
        <AdvisoryList
          heading="Top recommended actions"
          items={first}
          onHighlight={onHighlight}
          highlightedIds={highlightedIds}
        />
        {rest.length > 0 ? (
          <DisclosureSection title={`More actions (${formatCount(rest.length)})`} headingLevel={4}>
            <AdvisoryList
              heading="More recommended actions"
              items={rest}
              onHighlight={onHighlight}
              highlightedIds={highlightedIds}
            />
          </DisclosureSection>
        ) : null}
        {grouped.noData.length > 0 ? (
          <DisclosureSection
            title={`Missing data (${formatCount(grouped.noData.length)})`}
            headingLevel={4}
          >
            <NoDataAdvisories items={grouped.noData} />
          </DisclosureSection>
        ) : null}
      </section>

      {afterActions}

      <section aria-labelledby="details-heading" className="flex flex-col gap-2">
        <h3 id="details-heading" className="text-md font-semibold text-fg">
          Details
        </h3>
        <DisclosureSection title="CPI by cluster" headingLevel={4} defaultOpen>
          <ClusterBarChart data={data} paletteMode={paletteMode} />
        </DisclosureSection>
      </section>
    </div>
  );
}
