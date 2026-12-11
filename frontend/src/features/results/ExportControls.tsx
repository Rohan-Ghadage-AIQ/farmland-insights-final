import { useState, type ReactNode } from 'react';
import {
  flattenToCsv,
  toGeoJsonString,
  type FarmAnalysisRequest,
  type FarmAnalysisResponse,
  type FarmFeatureCollection,
  type GridAnalysisFeature,
  type PaletteMode,
} from '@/domain';
import type { ForecastResponse } from '@/api';
import { Button, Tooltip, useToast, type ToastTone } from '@/components/ui';
import { DisclosureSection } from './DisclosureSection';
import { downloadDataUrl, downloadText } from './download';
import { buildHtmlReport, reportFilename, type ReportInput, type ReportLegend } from './report';
import { buildSummaryReport, summaryReportFilename } from './summary-report';

/** What the HTML report needs beyond the results themselves. */
export interface ReportSource {
  /** The inputs the shown result was computed from. */
  readonly request?: FarmAnalysisRequest | null | undefined;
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
  readonly response: FarmAnalysisResponse;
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
 * Downloads for the analysis: two clear reports, the short "Download summary (2 pages)" first and
 * the long "Download full report" second, and the raw files (GeoJSON, CSV, a PNG of the map) folded
 * under "Other downloads". Every download says in a message whether it worked.
 */
export function ExportControls({
  response,
  cells,
  exportMapPng,
  report,
  forecast,
  paletteMode,
  filenamePrefix = 'farmland-analysis',
}: ExportControlsProps) {
  const hasCells = cells.length > 0;
  const [busy, setBusy] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState(false);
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

  /** Everything both reports are built from; only the long one adds the captured map picture. */
  const reportInput = (generatedAt: Date, mapImage?: string | null): ReportInput => ({
    cells,
    request: report?.request,
    farm: report?.farm,
    imagery: response.imagery,
    ...(mapImage === undefined
      ? {}
      : { mapImage, mapCaption: report?.mapCaption, legend: report?.legend }),
    layers: response.layers,
    radar: response.radar,
    history: response.history,
    terrain: response.terrain,
    cropType: response.crop_type,
    cropTypeReason: response.crop_type_reason,
    forecast,
    paletteMode,
    generatedAt,
  });

  const exportReport = async (): Promise<void> => {
    setBusy(true);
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
      downloadText(buildHtmlReport(reportInput(generatedAt, mapImage)), filename, 'text/html');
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
      downloadText(buildSummaryReport(reportInput(generatedAt)), filename, 'text/html');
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

  return (
    <section aria-labelledby="downloads-heading" className="flex flex-col gap-3">
      <h3 id="downloads-heading" className="text-md font-semibold text-fg">
        Download
      </h3>

      <DownloadRow
        descriptionId="download-summary-hint"
        description="The short version: how the field is doing and what to do first. Open it, print it or send it on."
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
          {summaryBusy ? 'Preparing summary…' : 'Download summary (2 pages)'}
        </Button>
      </DownloadRow>

      <DownloadRow
        descriptionId="download-report-hint"
        description="Every detail: all scores, every index, every cell and the pictures. Many pages."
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
          {busy ? 'Preparing report…' : 'Download full report'}
        </Button>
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
