import { useState, type ReactNode } from 'react';
import {
  flattenToCsv,
  toGeoJsonString,
  type FarmAnalysisRequest,
  type FarmAnalysisResponse,
  type FarmFeatureCollection,
  type GridAnalysisFeature,
  type PaletteMode,
  type StageFields,
} from '@/domain';
import { endpoints, type ForecastResponse, type MlClusterResult, type MlHeatmap } from '@/api';
import { Button, Tooltip, useToast, type ToastTone } from '@/components/ui';
import { DisclosureSection } from './DisclosureSection';
import { downloadDataUrl, downloadText } from './download';
import { downloadReportPdf } from './download-pdf';
import { buildMlReport, mlReportFilename } from './ml-report';
import { buildHtmlReport, reportFilename, type ReportInput, type ReportLegend } from './report';
import { buildSummaryReport, summaryReportFilename } from './summary-report';
import { buildFarmerReport, farmerReportFilename } from './farmer-report';

/** What the HTML report (downloaded as a PDF) needs beyond the results themselves. */
export interface ReportSource {
  /** The inputs the shown result was computed from. */
  readonly request?: FarmAnalysisRequest | null | undefined;
  /** The crop picked in the setup form (e.g. "Wheat"); the request has only its crop group. */
  readonly cropName?: string | null | undefined;
  readonly farm?: FarmFeatureCollection | null | undefined;
  /**
   * Frames the whole farm, waits for the map to finish drawing and returns a PNG data URL
   * (`useMapActions().capturePng`). Without it the report is exported without a map image.
   */
  readonly captureMap?: (() => Promise<string>) | undefined;
  /** One line under the map image, e.g. which layer it shows. */
  readonly mapCaption?: string | undefined;
  /** The colour key for the layer shown in the map image. */
  readonly legend?: ReportLegend | null | undefined;
}

export interface ExportControlsProps {
  readonly response: FarmAnalysisResponse & StageFields;
  readonly cells: readonly GridAnalysisFeature[];
  /**
   * `useMapActions().exportPng` from the map feature, supplied by whoever composes the app.
   * Results and the map live in sibling AppShell slots (see ARCHITECTURE.md), so this component
   * cannot reach the map's React context itself; the integrator passes the function down once the
   * map exists. PNG export is disabled, with an explanation, until it is supplied.
   */
  readonly exportMapPng?: (() => string) | undefined;
  readonly report?: ReportSource | undefined;
  /** The 7-day forecast from `POST /forecast`; the report has no weather page without it. */
  readonly forecast?: ForecastResponse | null | undefined;
  /** The ML delineation result from the panel card; the reports gain their ML pages with it. */
  readonly mlResult?: MlClusterResult | null | undefined;
  /**
   * Awaits the panel's in-flight ML run, when one is running, and resolves to its result
   * (`null` when none is running, it failed, or it was superseded). Downloads await this
   * (only while `mlResult` is still null) so clicking a download mid-run waits for the
   * fresh result instead of silently omitting the ML pages. Optional: without it the
   * exports behave exactly as before.
   */
  readonly awaitMlResult?: (() => Promise<MlClusterResult | null>) | undefined;
  /** Colours of the report's colour-scale maps. Defaults to the standard palette. */
  readonly paletteMode?: PaletteMode | undefined;
  readonly filenamePrefix?: string;
}

interface Notice {
  readonly tone: ToastTone;
  readonly title: string;
  readonly description?: string;
}

const RETRY_HINT =
  'Please try again. If it keeps failing, reload the page and run the analysis again.';

/**
 * The toast service when the app provides one. Without a provider (a bare test render) it returns
 * null and the controls show the same message in place, so feedback is never lost.
 */
function useOptionalToast(): ReturnType<typeof useToast>['toast'] | null {
  try {
    // `useToast` reads one context and throws when there is no provider. It always reads the
    // context first, so the hook order is the same on every render.
    return useToast().toast;
  } catch {
    return null;
  }
}

function DownloadRow({
  descriptionId,
  description,
  children,
}: {
  readonly descriptionId: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-1">
      {children}
      <p id={descriptionId} className="text-sm text-fg-muted">
        {description}
      </p>
    </div>
  );
}

/**
 * Downloads for the analysis: two clear PDF reports, the short "Download summary (2 pages) (PDF)"
 * first and the long "Download full report (PDF)" second, and the raw files (GeoJSON, CSV, a PNG
 * of the map) folded under "Other downloads". Every download says in a message whether it worked.
 */
export function ExportControls({
  response,
  cells,
  exportMapPng,
  report,
  forecast,
  mlResult,
  awaitMlResult,
  paletteMode,
  filenamePrefix = 'farmland-analysis',
}: ExportControlsProps) {
  const hasCells = cells.length > 0;
  const [busy, setBusy] = useState(false);
  const [waitingForMl, setWaitingForMl] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [farmerBusy, setFarmerBusy] = useState(false);
  const [farmerWaitingForMl, setFarmerWaitingForMl] = useState(false);
  const [mlBusy, setMlBusy] = useState(false);
  const [mlLine, setMlLine] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<Notice | null>(null);
  const toast = useOptionalToast();

  const notify = (notice: Notice): void => {
    if (toast === null) {
      setInlineNotice(notice);
      return;
    }
    toast({
      title: notice.title,
      tone: notice.tone,
      ...(notice.description === undefined ? {} : { description: notice.description }),
    });
  };

  /** Runs one download and tells the user how it went. */
  const attempt = (what: string, filename: string, run: () => void): void => {
    setInlineNotice(null);
    try {
      run();
      notify({ tone: 'success', title: `${what} downloaded`, description: filename });
    } catch {
      notify({
        tone: 'danger',
        title: `${what} could not be downloaded`,
        description: RETRY_HINT,
      });
    }
  };

  /**
   * The ML result a download should build with: the panel-held `mlResult` when there is
   * one, otherwise the result of the ML run still in flight (awaited via `awaitMlResult`),
   * otherwise `null`. `mlResult` may be intentionally `null` after a farm/period change
   * while an old run promise still exists — that is safe to await: the panel clears its
   * run ref on the signature change, and a superseded card run resolves `null`. A rejected
   * await (a failed run surfaces its own error in the card) resolves `null` here too, so a
   * download never throws just because identification failed.
   */
  const resolveMlResult = async (): Promise<MlClusterResult | null> =>
    mlResult ?? (awaitMlResult === undefined ? null : await awaitMlResult().catch(() => null));

  /**
   * Everything the reports are built from; only the long one adds the captured map picture
   * (and, when an ML result is present, the season heatmaps fetched for it). `mlOverride`
   * is the freshly-awaited ML result for a download clicked mid-run; when given (including
   * `null`) it replaces the closure `mlResult`.
   */
  const reportInput = (
    generatedAt: Date,
    mapImage?: string | null,
    mlHeatmaps?: readonly MlHeatmap[] | null,
    mlOverride?: MlClusterResult | null,
  ): ReportInput => ({
    cells,
    request: report?.request,
    cropName: report?.cropName,
    farm: report?.farm,
    imagery: response.imagery,
    stage: {
      growth_stage: response.growth_stage,
      days_after_sowing: response.days_after_sowing,
      stage_note: response.stage_note,
    },
    ...(mapImage === undefined
      ? {}
      : { mapImage, mapCaption: report?.mapCaption, legend: report?.legend }),
    layers: response.layers,
    radar: response.radar,
    history: response.history,
    terrain: response.terrain,
    forecast,
    mlResult: mlOverride !== undefined ? mlOverride : mlResult,
    ...(mlHeatmaps === undefined ? {} : { mlHeatmaps }),
    paletteMode,
    generatedAt,
  });

  const exportReport = async (): Promise<void> => {
    setBusy(true);
    // Only label the wait when a download will actually await an in-flight run: with a
    // panel-held result (or no run plumbing at all) the existing busy labels apply.
    setWaitingForMl(mlResult == null && awaitMlResult !== undefined);
    setInlineNotice(null);
    let mapImage: string | null = null;
    let mapFailed = false;
    if (report?.captureMap !== undefined) {
      try {
        mapImage = await report.captureMap();
      } catch {
        mapFailed = true;
      }
    }
    const generatedAt = new Date();
    const filename = reportFilename(report?.request, generatedAt);
    try {
      // A download clicked while the automatic/manual ML run is still in flight waits for
      // that run first, then builds WITH its fresh result (and heatmaps fetched for it)
      // instead of silently omitting the ML pages. A failed/superseded run resolves
      // `null` here, so the report still downloads — without ML pages.
      const effectiveMl = await resolveMlResult();
      setWaitingForMl(false);
      // With an ML result, fetch its season heatmaps first (fail-soft: [] on any error, so
      // the report still downloads without heatmap pages) and only then build the HTML.
      let mlHeatmaps: readonly MlHeatmap[] = [];
      if (effectiveMl != null) {
        try {
          mlHeatmaps = (
            await endpoints.mlHeatmaps(report?.farm, {
              seasonStart: effectiveMl.seasonWindow.start,
              seasonEnd: effectiveMl.seasonWindow.end,
            })
          ).heatmaps;
        } catch {
          mlHeatmaps = [];
        }
      }
      await downloadReportPdf(
        buildHtmlReport(reportInput(generatedAt, mapImage, mlHeatmaps, effectiveMl)),
        filename,
      );
      notify(
        mapFailed
          ? {
              tone: 'warning',
              title: 'Report downloaded without the map',
              description:
                'The map image could not be captured, so the report was exported without it.',
            }
          : { tone: 'success', title: 'Report downloaded', description: filename },
      );
    } catch {
      notify({
        tone: 'danger',
        title: 'The report could not be downloaded',
        description: RETRY_HINT,
      });
    } finally {
      setWaitingForMl(false);
      setBusy(false);
    }
  };

  /** The short report draws its own map, so there is nothing to capture first. */
  const exportSummary = async (): Promise<void> => {
    setSummaryBusy(true);
    setInlineNotice(null);
    // Let the busy label show before the page is built.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    const generatedAt = new Date();
    const filename = summaryReportFilename(report?.request, generatedAt);
    try {
      // Same mid-run wait as the full report: a summary clicked while identification is
      // still running waits for it, so its ML line appears; a failed run resolves `null`
      // and the summary downloads without it.
      const effectiveMl = await resolveMlResult();
      await downloadReportPdf(
        buildSummaryReport(reportInput(generatedAt, undefined, undefined, effectiveMl)),
        filename,
      );
      notify({ tone: 'success', title: 'Summary downloaded', description: filename });
    } catch {
      notify({
        tone: 'danger',
        title: 'The summary could not be downloaded',
        description: RETRY_HINT,
      });
    } finally {
      setSummaryBusy(false);
    }
  };

  /** The farmer report draws its own simple map too, so there is nothing to capture. */
  const exportFarmer = async (): Promise<void> => {
    setFarmerBusy(true);
    // Separate from `waitingForMl` (which drives the full-report button label): only the
    // farmer button shows the wait while a download clicked mid-run awaits identification.
    setFarmerWaitingForMl(mlResult == null && awaitMlResult !== undefined);
    setInlineNotice(null);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    const generatedAt = new Date();
    const filename = farmerReportFilename(report?.request, generatedAt);
    try {
      // Same mid-run wait as the summary/full report: a farmer download clicked while
      // identification is still running waits for it, so its ML page appears; a
      // failed/superseded run resolves `null` and the report downloads without it.
      const effectiveMl = await resolveMlResult();
      setFarmerWaitingForMl(false);
      await downloadReportPdf(
        buildFarmerReport(reportInput(generatedAt, undefined, undefined, effectiveMl)),
        filename,
      );
      notify({ tone: 'success', title: 'Farmer report downloaded', description: filename });
    } catch {
      notify({
        tone: 'danger',
        title: 'The farmer report could not be downloaded',
        description: RETRY_HINT,
      });
    } finally {
      setFarmerWaitingForMl(false);
      setFarmerBusy(false);
    }
  };

  /**
   * The separate one-page ML report: runs the model on this farm polygon (Earth Engine
   * extraction + ensemble) and downloads a single page showing the identified crop.
   * If the live identification cannot run, the page shows the setup crop instead.
   */
  const exportMlReport = async (): Promise<void> => {
    setMlBusy(true);
    setMlLine(null);
    setInlineNotice(null);
    const generatedAt = new Date();
    const filename = mlReportFilename(report?.request, generatedAt);
    let prediction: Awaited<ReturnType<typeof endpoints.mlGeojson>> | null = null;
    let identificationError: string | null = null;
    const farm = report?.farm;
    if (farm && farm.features.length > 0) {
      try {
        prediction = await endpoints.mlGeojson(farm);
      } catch (err) {
        identificationError = err instanceof Error ? err.message : 'ML identification unavailable.';
      }
    } else {
      identificationError = 'no field boundary available';
    }
    try {
      await downloadReportPdf(
        buildMlReport({
          prediction,
          identificationError,
          cropName: report?.cropName,
          request: report?.request,
          cellCount: cells.length,
          generatedAt,
        }),
        filename,
      );
      const top = prediction?.predictions[0];
      if (top) {
        setMlLine(`ML identified: ${top.predicted} (${Math.round(top.confidence * 1000) / 10}%).`);
      }
      notify({
        tone: top ? 'success' : 'warning',
        title: top ? 'ML crop report downloaded' : 'ML crop report downloaded (setup crop shown)',
        description: top
          ? filename
          : 'Live ML identification could not run on the server; the page shows the crop selected in setup.',
      });
    } catch {
      notify({
        tone: 'danger',
        title: 'The ML crop report could not be downloaded',
        description: RETRY_HINT,
      });
    } finally {
      setMlBusy(false);
    }
  };

  return (
    <section aria-labelledby="downloads-heading" className="flex flex-col gap-3">
      <h3 id="downloads-heading" className="text-md font-semibold text-fg">
        Download
      </h3>

      <DownloadRow
        descriptionId="download-summary-hint"
        description="The short version: how the field is doing and what to do first. Open it, print it or send it on. Downloads as a PDF."
      >
        <Button
          variant="primary"
          size="md"
          disabled={!hasCells}
          loading={summaryBusy}
          aria-describedby="download-summary-hint"
          onClick={() => {
            void exportSummary();
          }}
        >
          {summaryBusy ? 'Preparing summary…' : 'Download summary (2 pages) (PDF)'}
        </Button>
      </DownloadRow>

      <DownloadRow
        descriptionId="download-farmer-hint"
        description="Simple farmer report: farm boundary, crops, field condition, what to do and weather. Downloads as a PDF."
      >
        <Button
          variant="secondary"
          size="md"
          disabled={!hasCells}
          loading={farmerBusy}
          aria-describedby="download-farmer-hint"
          onClick={() => {
            void exportFarmer();
          }}
        >
          {farmerWaitingForMl
            ? 'Waiting for crop identification…'
            : farmerBusy
              ? 'Preparing farmer report…'
              : 'Download farmer report (PDF)'}
        </Button>
      </DownloadRow>

      <DownloadRow
        descriptionId="download-report-hint"
        description="Every detail: all scores, every index, every cell and the pictures. Many pages. Downloads as a PDF; with ML heatmaps it may take a few minutes."
      >
        <Button
          variant="secondary"
          size="md"
          disabled={!hasCells}
          loading={busy}
          aria-describedby="download-report-hint"
          onClick={() => {
            void exportReport();
          }}
        >
          {waitingForMl
            ? 'Waiting for crop identification…'
            : busy
              ? mlResult != null
                ? 'Preparing report… (heatmaps may take a few minutes)'
                : 'Preparing report…'
              : 'Download full report (PDF)'}
        </Button>
      </DownloadRow>

      <DownloadRow
        descriptionId="download-ml-report-hint"
        description="One page: the crop type identified by the ML model for this field, with its confidence. Downloads as a PDF."
      >
        <Button
          variant="secondary"
          size="md"
          disabled={!hasCells || mlBusy}
          loading={mlBusy}
          aria-describedby="download-ml-report-hint"
          onClick={() => {
            void exportMlReport();
          }}
        >
          {mlBusy ? 'Preparing ML report…' : 'Download ML crop report (PDF)'}
        </Button>
        <Button
          variant="secondary"
          size="md"
          onClick={() => {
            window.open('/ml-clusters', '_blank', 'noopener');
          }}
        >
          Open crop-cluster map ↗
        </Button>
        {mlLine === null ? null : (
          <span className="text-sm text-fg-muted" role="status">
            {mlLine}
          </span>
        )}
      </DownloadRow>

      <DisclosureSection title="Other downloads" headingLevel={4}>
        <DownloadRow
          descriptionId="download-geojson-hint"
          description="The field and every cell with its scores, for mapping software (GIS)."
        >
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasCells}
            aria-describedby="download-geojson-hint"
            onClick={() => {
              attempt('Map data', `${filenamePrefix}.geojson`, () => {
                downloadText(
                  toGeoJsonString(response),
                  `${filenamePrefix}.geojson`,
                  'application/geo+json',
                );
              });
            }}
          >
            Download map data (GeoJSON)
          </Button>
        </DownloadRow>
        <DownloadRow
          descriptionId="download-csv-hint"
          description="One row per cell with its scores and readings, for Excel or Google Sheets."
        >
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasCells}
            aria-describedby="download-csv-hint"
            onClick={() => {
              attempt('Table', `${filenamePrefix}.csv`, () => {
                downloadText(flattenToCsv(cells), `${filenamePrefix}.csv`, 'text/csv');
              });
            }}
          >
            Download table (CSV)
          </Button>
        </DownloadRow>
        <DownloadRow
          descriptionId="download-png-hint"
          description={
            exportMapPng === undefined
              ? 'The map has not loaded yet, so its picture is not ready.'
              : 'A picture of the map as you see it now.'
          }
        >
          <Tooltip content={exportMapPng === undefined ? 'The map has not loaded yet.' : null}>
            <Button
              variant="secondary"
              size="sm"
              disabled={exportMapPng === undefined}
              aria-describedby="download-png-hint"
              onClick={() => {
                if (exportMapPng === undefined) return;
                attempt('Map picture', `${filenamePrefix}.png`, () => {
                  downloadDataUrl(exportMapPng(), `${filenamePrefix}.png`);
                });
              }}
            >
              Download map picture (PNG)
            </Button>
          </Tooltip>
        </DownloadRow>
      </DisclosureSection>

      {inlineNotice === null ? null : (
        <p
          role={inlineNotice.tone === 'danger' ? 'alert' : 'status'}
          className={
            inlineNotice.tone === 'danger'
              ? 'text-sm text-danger'
              : inlineNotice.tone === 'warning'
                ? 'text-sm text-warning'
                : 'text-sm text-fg-muted'
          }
        >
          {inlineNotice.title}
          {inlineNotice.description === undefined ? '' : `. ${inlineNotice.description}`}
        </p>
      )}
    </section>
  );
}
