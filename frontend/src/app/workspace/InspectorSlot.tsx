import { useState } from 'react';
import { userMessage } from '@/api';
import { clusterLabel, farmBbox, getMetric } from '@/domain';
import { Button, Dialog, InfoIcon } from '@/components/ui';
import { type AnalysisFlowState } from '@/features/analysis-setup';
import { HistoryPanel } from '@/features/history';
import { AnalysisNotes, ForecastPanel, useForecast } from '@/features/forecast';
import {
  buildLegendModel,
  getClusterOptions,
  getLayerModel,
  toLayerSpec,
  usePaletteMode,
} from '@/features/map';
import { ResultsPanel, CropTypeCard, type ReportSource, type ResultsStatus } from '@/features/results';
import { useTheme } from '../theme';
import { buildLegendInput } from './layer-display';
import { useWorkspace } from './WorkspaceContext';

function statusFor(flowStatus: AnalysisFlowState['status'], hasResults: boolean): ResultsStatus {
  if (flowStatus === 'success') return 'success';
  if (flowStatus === 'running') return 'loading';
  // A failed run is reported here too, in short, with the last good results kept below it. The
  // setup panel's AnalysisErrorPanel still holds the full explanation (spec 2.6). With nothing
  // to keep, the inspector just waits ('idle') rather than repeating the error a second time.
  if (flowStatus === 'error') return hasResults ? 'error' : 'idle';
  // A deliberate cancel is not a failure: the previous results simply stay as they were.
  return flowStatus === 'cancelled' && hasResults ? 'success' : 'idle';
}

/**
 * The inspector (spec 3.4): farm summary or cell detail, backed by the shared analysis flow and
 * cell selection. Exports a PNG of the map once `MapActionsBridge` (in the map slot) has supplied
 * `mapActions` through the workspace context; results and map are sibling slots (ARCHITECTURE.md).
 * Also hosts session history (spec 3.4, Phase 7): a dialog listing the last 10 runs, and the
 * banner shown while one of them is on screen instead of the live result.
 */
export function InspectorSlot() {
  const {
    flow,
    farm,
    layer,
    response,
    request,
    cells,
    selection,
    mapActions,
    historyEntries,
    isHistoryLoading,
    historyView,
    openHistoryEntry,
    closeHistoryView,
    clearHistory,
  } = useWorkspace();
  const { state } = flow;
  const { theme } = useTheme();
  const [paletteMode] = usePaletteMode();
  // Its own request, so it does not wait for (or re-run with) the satellite analysis.
  const forecast = useForecast(farm);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Showing a saved run makes the inspector look "done" even if the live flow never ran, or
  // failed, or is still running (drawing or running a new analysis automatically returns to live,
  // see WorkspaceContext): it is a completed result either way.
  // After a failed or cancelled run the workspace keeps the last good `response`/`cells`, so they
  // stay on screen below the error note (or, for a cancel, with no note at all).
  const hasResults = response !== undefined;
  const status: ResultsStatus =
    historyView !== null ? 'success' : statusFor(state.status, hasResults);
  const stale = historyView === null && state.status === 'success' && state.isStale;
  // A bound wrapper, not `mapActions.exportPng` directly: extracting a method as a value risks
  // losing its `this` binding (`@typescript-eslint/unbound-method`).
  const exportMapPng = mapActions === null ? undefined : () => mapActions.exportPng();

  // The HTML report: the inputs the shown result came from, and a capture of the whole farm
  // (boundary, basemap and grid) once the map has finished drawing.
  const bounds = farm === null ? undefined : farmBbox(farm);
  // The same colour key the map shows, so the report can explain the colours in its map image.
  const layerSpec = toLayerSpec(layer, getClusterOptions());
  const legendModel =
    response === undefined
      ? null
      : buildLegendModel(
          buildLegendInput(
            layerSpec,
            getLayerModel(response, layerSpec, theme, paletteMode),
            theme,
            paletteMode,
          ),
        );
  const report: ReportSource = {
    legend:
      legendModel === null
        ? null
        : {
            title: legendModel.title,
            unit: legendModel.unit,
            gradient: legendModel.gradient,
            min: legendModel.min,
            max: legendModel.max,
          },
    request,
    farm,
    captureMap:
      mapActions === null
        ? undefined
        : () => mapActions.capturePng(bounds === undefined ? {} : { bounds }),
    mapCaption: `Farm boundary and analysis grid on the basemap. Layer shown: ${
      layer.kind === 'cpi'
        ? `${clusterLabel(layer.cluster)} (CPI score)`
        : getMetric(layer.metric).fullName
    }.`,
  };

  // What the report export adds beyond the results: the forecast on screen and the colour scheme.
  // Passed as a spread because `ResultsPanel` forwards them to `ExportControls`'s new optional
  // `forecast` and `paletteMode` props (see the hand-off notes).
  const reportExtras = { forecast: forecast.data, paletteMode };

  return (
    <div className="flex flex-col gap-5 p-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-fg">Results</h2>
          <Button
            variant="secondary"
            size="sm"
            aria-haspopup="dialog"
            aria-expanded={historyOpen}
            aria-label={
              historyEntries.length === 0
                ? 'History'
                : `History, ${String(historyEntries.length)} saved ${historyEntries.length === 1 ? 'run' : 'runs'}`
            }
            onClick={() => {
              setHistoryOpen(true);
            }}
          >
            History
            {historyEntries.length === 0 ? null : (
              <span aria-hidden="true" className="text-fg-muted tabular-nums">
                {historyEntries.length}
              </span>
            )}
          </Button>
        </div>

        {historyView === null ? null : (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface-muted px-3 py-2 text-base"
          >
            <span className="flex items-start gap-2">
              <InfoIcon className="mt-0.5 shrink-0" />
              Viewing a saved run. Run a new analysis for current results.
            </span>
            <Button variant="secondary" size="sm" onClick={closeHistoryView}>
              Back to current
            </Button>
          </div>
        )}
      </div>

      <ResultsPanel
        {...reportExtras}
        status={status}
        cells={cells}
        stale={stale}
        selection={selection}
        {...(state.status === 'error'
          ? {
              error: {
                title: 'The analysis did not finish',
                message: `${userMessage(state.error)} Your previous results are still shown below.`,
              },
              onRetry: () => {
                void flow.submit();
              },
            }
          : {})}
        {...(response === undefined ? {} : { response })}
        {...(exportMapPng === undefined ? {} : { exportMapPng })}
        report={report}
      />

      {response === undefined ? null : <CropTypeCard cropType={response.crop_type} />}

      {response === undefined ? null : <AnalysisNotes response={response} farm={farm} />}

      <ForecastPanel forecast={forecast} />

      <Dialog open={historyOpen} onOpenChange={setHistoryOpen} title="Session history">
        <HistoryPanel
          entries={historyEntries}
          isLoading={isHistoryLoading}
          onReopen={(entry) => {
            openHistoryEntry(entry);
            setHistoryOpen(false);
          }}
          onClear={() => {
            void clearHistory();
          }}
        />
      </Dialog>
    </div>
  );
}
