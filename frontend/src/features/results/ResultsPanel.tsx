import { useCallback, useEffect, useRef, useState } from 'react';
import type { ForecastResponse, MlClusterResult } from '@/api';
import {
  farmClusterStats,
  gridIdOf,
  type ClusterKey,
  summarizeStage,
  type FarmAnalysisResponse,
  type StageFields,
  type GridAnalysisFeature,
  type PaletteMode,
} from '@/domain';
import {
  Badge,
  Button,
  CheckIcon,
  EmptyState,
  ErrorBanner,
  InfoIcon,
  Skeleton,
} from '@/components/ui';
import { CellDetailPanel } from './CellDetailPanel';
import { ExportControls, type ReportSource } from './ExportControls';
import { FarmSummaryPanel } from './FarmSummaryPanel';
import { MlCropCard } from './MlCropCard';
import { TableView } from './TableView';
import { useCellSelection, type UseCellSelectionResult } from './use-cell-selection';
import type { GridDirection } from './grid-navigation';

export type ResultsStatus = 'idle' | 'loading' | 'error' | 'success';

export interface ResultsError {
  readonly title: string;
  readonly message: string;
  readonly details?: unknown;
}

export interface ResultsPanelProps {
  readonly status: ResultsStatus;
  readonly cells?: readonly GridAnalysisFeature[];
  /** The analysis response; `StageFields` are the optional growth-stage extras newer servers send. */
  readonly response?: FarmAnalysisResponse & StageFields;
  readonly error?: ResultsError;
  readonly onRetry?: () => void;
  /** True once the form inputs have changed since this result was fetched (never mix the two). */
  readonly stale?: boolean;
  /** `useMapActions().exportPng`, supplied once the map exists (see ExportControls). */
  readonly exportMapPng?: () => string;
  /** Inputs and map capture for the HTML report export (see ExportControls). */
  readonly report?: ReportSource;
  /** The 7-day forecast, when loaded, so the exported report can include it. */
  readonly forecast?: ForecastResponse | null | undefined;
  /** The colour palette the report maps use (standard or colour-blind). */
  readonly paletteMode?: PaletteMode | undefined;
  /**
   * An externally-owned `useCellSelection` (e.g. from the map slot), so the selected cell and
   * highlight set are shared with the map's `GridOverlay` instead of living only in this panel.
   * Defaults to an internal one, which keeps every existing caller unchanged.
   */
  readonly selection?: UseCellSelectionResult;
}

const ARROW_DIRECTIONS: Record<string, GridDirection> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && ['INPUT', 'TEXTAREA'].includes(target.tagName);
}

/** Shaped like the results that will replace it: a summary box, two action cards, some bars. */
function LoadingPanel() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-5">
      <span className="sr-only">Analysing your field. Loading results…</span>
      <p aria-hidden="true" className="text-sm text-fg-muted">
        Analysing your field. This can take a minute or two.
      </p>
      <div
        aria-hidden="true"
        className="flex flex-col gap-3 rounded-panel border border-border p-3"
      >
        <Skeleton height={14} width="30%" />
        <Skeleton height={22} width="90%" />
        <Skeleton height={14} width="60%" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-2">
        <Skeleton height={18} width="45%" />
        <Skeleton height={76} />
        <Skeleton height={76} />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-2">
        <Skeleton height={18} width="25%" />
        <Skeleton lines={5} />
      </div>
    </div>
  );
}

const VIEW_LABELS = {
  inspector: 'View as inspector',
  table: 'View as table',
} as const;

/**
 * The inspector's root: farm summary or cell detail, a table alternative, export controls, and the
 * empty / loading / error / stale states every panel needs (spec 3.4 and 3.6). Owns the selected
 * cell and highlight set, the one state those two slots and the map slot need to share.
 */
export function ResultsPanel({
  status,
  cells = [],
  response,
  error,
  onRetry,
  stale = false,
  exportMapPng,
  report,
  forecast,
  paletteMode,
  selection: externalSelection,
}: ResultsPanelProps) {
  const [view, setView] = useState<'inspector' | 'table'>('inspector');
  // The ML delineation result, lifted so the exports below can carry it into the reports.
  // `MlCropCard` clears it (via `onResult(null)`) when the farm or period changes, and the
  // panel resets it below when a NEW analysis (farm identity or request period) arrives —
  // belt and braces, since that also covers the card being unmounted at the time (loading /
  // error branches render no downloads). Both key on the same farm+period signature the
  // card's auto-run uses, so the reset cannot fight it: it fires only when the signature
  // actually changes, before the new auto-run completes.
  const [mlResult, setMlResult] = useState<MlClusterResult | null>(null);
  // The in-flight ML run promise (registered by the card via `onRunStart`), so a report
  // download clicked while identification is still running can await that exact run and
  // then build the report with its fresh result. Cleared with the signature reset below
  // (and superseded runs resolve `null` in the card), so awaiting can never resurrect a
  // stale field's result.
  const mlRunRef = useRef<Promise<MlClusterResult | null> | null>(null);
  const registerMlRun = useCallback((run: Promise<MlClusterResult | null>) => {
    mlRunRef.current = run;
  }, []);
  const awaitMlResult = useCallback(async (): Promise<MlClusterResult | null> => {
    const run = mlRunRef.current;
    if (run === null) return null;
    try {
      return await run;
    } catch {
      return null;
    }
  }, []);
  const reportFarm = report?.farm ?? null;
  const reportPeriod = `${report?.request?.start_date ?? ''}..${report?.request?.end_date ?? ''}`;
  const [previousReportFarm, setPreviousReportFarm] = useState(reportFarm);
  const [previousReportPeriod, setPreviousReportPeriod] = useState(reportPeriod);
  if (reportFarm !== previousReportFarm || reportPeriod !== previousReportPeriod) {
    setPreviousReportFarm(reportFarm);
    setPreviousReportPeriod(reportPeriod);
    setMlResult(null);
    // eslint-disable-next-line react-hooks/refs -- this render-phase reset must clear the old run BEFORE the card's effects register the new farm's run; an effect here would run after that registration and wipe it.
    mlRunRef.current = null;
  }
  // Always called (hooks cannot be conditional); only used when the caller did not supply one.
  const internalSelection = useCellSelection(cells);
  const selection = externalSelection ?? internalSelection;

  useEffect(() => {
    if (status !== 'success') return undefined;
    const handler = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      const direction = ARROW_DIRECTIONS[event.key];
      if (direction === undefined) return;
      event.preventDefault();
      selection.move(direction);
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
    };
  }, [status, selection]);

  if (status === 'idle') {
    return (
      <EmptyState
        title="No results yet"
        icon={<InfoIcon size={24} />}
        description="Run an analysis to see the farm's CPI scores, raw metrics and recommended actions. Draw or load a field, choose a crop and dates, then press Analyze."
      />
    );
  }

  if (status === 'loading') {
    return <LoadingPanel />;
  }

  if (status === 'error') {
    const failure = (
      <ErrorBanner
        title={error?.title ?? 'Something went wrong'}
        message={error?.message ?? 'The analysis could not be completed.'}
        details={error?.details}
        {...(onRetry === undefined ? {} : { onRetry })}
      />
    );
    // A failed run must not wipe out what the user was reading: the last good results stay below.
    if (cells.length === 0) return failure;
    return (
      <div className="flex flex-col gap-4">
        {failure}
        <p role="status" className="text-sm text-fg-muted">
          Showing your previous results, from the last run that worked.
        </p>
        <FarmSummaryPanel
          cells={cells}
          onHighlight={selection.highlight}
          highlightedIds={selection.highlightIds}
          paletteMode={paletteMode}
        />
      </div>
    );
  }

  const stage =
    response === undefined
      ? null
      : summarizeStage(
          response,
          report?.request == null ? undefined : Boolean(report.request.sowing_date),
        );
  const selectedId = selection.selectedId;
  const selectedCell = cells.find((cell) => String(gridIdOf(cell)) === selectedId) ?? null;
  const ids = cells.map((cell) => String(gridIdOf(cell)));
  const selectedIndex = selectedId === null ? -1 : ids.indexOf(selectedId);
  const farmMeans: Record<ClusterKey, number | null> = Object.fromEntries(
    Object.entries(farmClusterStats(cells)).map(([key, stats]) => [key, stats.mean]),
  ) as Record<ClusterKey, number | null>;

  const downloads =
    response === undefined ? null : (
      <>
        <ExportControls
          response={response}
          cells={cells}
          exportMapPng={exportMapPng}
          report={report}
          forecast={forecast}
          mlResult={mlResult}
          awaitMlResult={awaitMlResult}
          paletteMode={paletteMode}
        />
        <MlCropCard
          farm={report?.farm ?? null}
          request={report?.request ?? null}
          result={mlResult}
          onResult={setMlResult}
          onRunStart={registerMlRun}
        />
      </>
    );

  return (
    <div className="flex flex-col gap-4">
      {stale ? (
        <div role="status" aria-live="polite" className="self-start">
          <Badge tone="warning">Inputs changed — re-run to update</Badge>
        </div>
      ) : null}

      <div
        role="group"
        aria-label="How to show the results"
        className="inline-flex gap-1 self-start rounded-control bg-surface-muted p-1"
      >
        {(['inspector', 'table'] as const).map((option) => {
          const pressed = view === option;
          return (
            <Button
              key={option}
              variant="ghost"
              size="sm"
              aria-pressed={pressed}
              className={
                pressed ? 'border border-border-strong bg-surface' : 'border border-transparent'
              }
              onClick={() => {
                setView(option);
              }}
            >
              {pressed ? <CheckIcon size={14} /> : null}
              {VIEW_LABELS[option]}
            </Button>
          );
        })}
      </div>
      <p role="status" className="sr-only">
        {view === 'table'
          ? `Showing a table of ${String(cells.length)} cells.`
          : selectedCell === null
            ? 'Showing the summary of the whole field.'
            : `Showing details for cell ${String(gridIdOf(selectedCell))}.`}
      </p>

      {view === 'table' ? (
        <div className="overflow-x-auto rounded-panel border border-border">
          <TableView
            cells={cells}
            selectedId={selectedId}
            highlightIds={selection.highlightIds}
            onSelect={(id) => {
              // Selecting a row is equivalent to clicking the cell on the map: show its detail.
              selection.select(id);
              setView('inspector');
            }}
          />
        </div>
      ) : selectedCell === null ? (
        <FarmSummaryPanel
          cells={cells}
          onHighlight={selection.highlight}
          highlightedIds={selection.highlightIds}
          paletteMode={paletteMode}
          stage={stage}
          afterActions={downloads}
        />
      ) : (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() => {
              selection.select(null);
            }}
          >
            ← Back to farm summary
          </Button>
          <CellDetailPanel
            cell={selectedCell}
            farmMeans={farmMeans}
            onPrevious={selection.previous}
            onNext={selection.next}
            hasPrevious={selectedIndex > 0}
            hasNext={selectedIndex >= 0 && selectedIndex < ids.length - 1}
            paletteMode={paletteMode}
          />
        </>
      )}

      {/* In the summary the downloads sit between the actions and the details instead. */}
      {view === 'inspector' && selectedCell === null ? null : downloads}
    </div>
  );
}
