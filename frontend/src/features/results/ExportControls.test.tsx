import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForecastResponse, MlClusterResult } from '@/api';
import type { FarmAnalysisRequest, FarmAnalysisResponse, FarmFeatureCollection } from '@/domain';
import '@/components/ui/test-support';
import { ToastProvider } from '@/components/ui';
import { ExportControls } from './ExportControls';
import { makeCell } from './test-support';

const cells = [makeCell(1, { metrics: { ndvi: 0.6 } })];
const response: FarmAnalysisResponse = { type: 'FeatureCollection', features: cells };

async function openOtherDownloads(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: /other downloads/i }));
}

const ML_FARM: FarmFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [72.4, 23.6],
            [72.405, 23.6],
            [72.405, 23.605],
            [72.4, 23.605],
            [72.4, 23.6],
          ],
        ],
      },
      properties: {},
    },
  ],
};

const ML_RESULT: MlClusterResult = {
  seasonWindow: { start: '2025-09-01', end: '2026-04-30', periods: 24 },
  membersUsed: [],
  modelKind: null,
  clusters: [
    {
      id: 'A',
      crop: 'Sorghum',
      color: '#aa0000',
      farms: 1,
      areaHa: 1,
      agreementShare: 1,
      meanConfidence: 0.9,
      indices: {},
    },
  ],
  crops: [],
  predictions: [
    {
      field_id: 'f1',
      predicted: 'Sorghum',
      confidence: 0.9,
      cluster: 'A',
      clusterCrop: 'Sorghum',
      color: '#aa0000',
      cropColor: '#aa0000',
      top: [],
    },
  ],
  geojson: ML_FARM,
};

describe('ExportControls', () => {
  let clickSpy: ReturnType<typeof vi.fn<() => void>>;
  let createObjectUrl: ReturnType<typeof vi.fn>;
  let renderPdfCalls: { html: string; filename: string }[];
  let heatmapCalls: unknown[];
  let requestedUrls: string[];
  let heatmapsFail: boolean;
  let renderPdfFail: boolean;
  let heatmapGate: Promise<void> | null;
  let releaseHeatmap: () => void;

  beforeEach(() => {
    clickSpy = vi.fn<() => void>();
    createObjectUrl = vi.fn(() => 'blob:fake-url');
    // Assign (not stubGlobal) so `new URL(...)` in the API client still works.
    Object.assign(URL, { createObjectURL: createObjectUrl, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      clickSpy();
    });
    renderPdfCalls = [];
    heatmapCalls = [];
    requestedUrls = [];
    heatmapsFail = false;
    renderPdfFail = false;
    heatmapGate = null;
    releaseHeatmap = () => undefined;
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : ((input as { url?: string }).url ?? String(input));
      requestedUrls.push(url);
      const bodyText = typeof init?.body === 'string' ? init.body : '{}';
      if (url.includes('/api/v1/ml/heatmaps')) {
        heatmapCalls.push(JSON.parse(bodyText) as unknown);
        if (heatmapGate !== null) await heatmapGate;
        if (heatmapsFail) {
          return new Response(JSON.stringify({ detail: 'heatmaps unavailable' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            heatmaps: [
              {
                index: 'NDVI',
                png: 'data:image/png;base64,iVBORw0KGgo=',
                vmin: 0.1,
                vmax: 0.9,
                mean: 0.42,
              },
            ],
            seasonWindow: { start: '2025-09-01', end: '2026-04-30' },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v1/ml/predict-geojson')) {
        return new Response(
          JSON.stringify({
            modelKind: 'ensemble',
            membersUsed: [],
            summary: {},
            predictions: [
              {
                field_id: 'F1',
                predicted: 'Sugarcane',
                confidence: 0.75,
                top: [{ crop: 'Sugarcane', prob: 0.75 }],
              },
            ],
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v1/reports/render-pdf')) {
        const body = JSON.parse(bodyText) as {
          html: string;
          filename: string;
        };
        renderPdfCalls.push(body);
        if (renderPdfFail) {
          return new Response(
            JSON.stringify({ detail: { code: 'render_failed', message: 'Render exploded' } }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('%PDF-fake', { headers: { 'Content-Type': 'application/pdf' } });
      }
      return new Response(JSON.stringify({ detail: `unexpected ${url}` }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('downloads the response as GeoJSON', async () => {
    const user = userEvent.setup();
    render(<ExportControls response={response} cells={cells} />);
    await openOtherDownloads(user);
    await user.click(screen.getByRole('button', { name: /geojson/i }));
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    const [blob] = createObjectUrl.mock.calls[0] as [Blob];
    expect(blob.type).toBe('application/geo+json');
  });

  it('downloads the flattened CSV', async () => {
    const user = userEvent.setup();
    render(<ExportControls response={response} cells={cells} />);
    await openOtherDownloads(user);
    await user.click(screen.getByRole('button', { name: /csv/i }));
    const [blob] = createObjectUrl.mock.calls[0] as [Blob];
    expect(blob.type).toBe('text/csv');
  });

  it('disables the PNG export when no map export function is supplied', async () => {
    const user = userEvent.setup();
    render(<ExportControls response={response} cells={cells} />);
    await openOtherDownloads(user);
    expect(screen.getByRole('button', { name: /png/i })).toHaveAttribute('aria-disabled', 'true');
  });

  it('exports the map PNG using the supplied function, without touching URL.createObjectURL', async () => {
    const user = userEvent.setup();
    const exportMapPng = vi.fn(() => 'data:image/png;base64,AAAA');
    render(<ExportControls response={response} cells={cells} exportMapPng={exportMapPng} />);
    await openOtherDownloads(user);
    const button = screen.getByRole('button', { name: /png/i });
    expect(button).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
    expect(exportMapPng).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(createObjectUrl).not.toHaveBeenCalled();
  });

  it('disables GeoJSON and CSV export when there are no cells', async () => {
    const user = userEvent.setup();
    render(<ExportControls response={{ type: 'FeatureCollection', features: [] }} cells={[]} />);
    await openOtherDownloads(user);
    expect(screen.getByRole('button', { name: /geojson/i })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('button', { name: /csv/i })).toHaveAttribute('aria-disabled', 'true');
  });

  it('leads with the primary summary, then the full report, and keeps the other files under "Other downloads"', async () => {
    const user = userEvent.setup();
    render(<ExportControls response={response} cells={cells} />);
    const summary = screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' });
    const full = screen.getByRole('button', { name: 'Download full report (PDF)' });
    expect(summary).toHaveAttribute('data-variant', 'primary');
    expect(full).toHaveAttribute('data-variant', 'secondary');
    expect(summary.compareDocumentPosition(full) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summary).toHaveAccessibleDescription(/how the field is doing and what to do first/i);
    expect(full).toHaveAccessibleDescription(/every detail.*many pages/i);
    expect(screen.queryByRole('button', { name: /geojson/i })).toBeNull();
    await openOtherDownloads(user);
    expect(screen.getByRole('button', { name: /geojson/i })).toBeInTheDocument();
    // Each download says in one line what it is.
    expect(screen.getByRole('button', { name: /csv/i })).toHaveAccessibleDescription(
      /excel or google sheets/i,
    );
  });

  it('confirms a finished download with a toast when the app provides one', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ExportControls response={response} cells={cells} />
      </ToastProvider>,
    );
    await openOtherDownloads(user);
    await user.click(screen.getByRole('button', { name: /csv/i }));
    expect(await screen.findByText('Table downloaded')).toBeInTheDocument();
  });

  it('says so when a download fails, and keeps the buttons usable', async () => {
    const user = userEvent.setup();
    createObjectUrl.mockImplementation(() => {
      throw new Error('blocked');
    });
    render(<ExportControls response={response} cells={cells} />);
    await openOtherDownloads(user);
    await user.click(screen.getByRole('button', { name: /csv/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be downloaded/i);
    expect(screen.getByRole('button', { name: /csv/i })).not.toHaveAttribute('aria-disabled');
  });

  describe('PDF report', () => {
    const REQUEST: FarmAnalysisRequest = {
      farm_geojson: { type: 'FeatureCollection', features: [] },
      start_date: '2024-01-01',
      end_date: '2024-02-15',
      crop_category: 'cereals_c3_temperate',
      grid_size: 50,
    };

    it('renders a PDF whose HTML embeds the captured map and every cell value, without fetching heatmaps', async () => {
      const user = userEvent.setup();
      const captureMap = vi.fn(() => Promise.resolve('data:image/png;base64,iVBORw0KGgo='));
      render(
        <ExportControls
          response={response}
          cells={cells}
          report={{ request: REQUEST, captureMap, mapCaption: 'Layer shown: NDVI.' }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));

      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      expect(captureMap).toHaveBeenCalledTimes(1);
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      expect(blob.type).toBe('application/pdf');
      // No ML result: the heatmaps endpoint is not called at all.
      expect(heatmapCalls).toEqual([]);
      expect(renderPdfCalls).toHaveLength(1);
      expect(renderPdfCalls[0]?.filename).toBe('farmland-report-2024-01-01_to_2024-02-15.pdf');
      const html = renderPdfCalls[0]?.html ?? '';
      expect(html).toContain('<img class="photo" src="data:image/png;base64,iVBORw0KGgo="');
      expect(html).toContain('Layer shown: NDVI.');
      expect(html).toContain('2024-01-01 to 2024-02-15');
      expect(html).toContain('>0.60<');
      expect(await screen.findByRole('status')).toHaveTextContent(/report downloaded/i);
    });

    it('still exports, and says the map is missing, when the capture fails', async () => {
      const user = userEvent.setup();
      render(
        <ExportControls
          response={response}
          cells={cells}
          report={{ captureMap: () => Promise.reject(new Error('tainted canvas')) }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));

      expect(await screen.findByRole('status')).toHaveTextContent(/without the map/i);
      expect(renderPdfCalls).toHaveLength(1);
      expect(renderPdfCalls[0]?.html ?? '').not.toContain('<img');
    });

    it('exports without a map image when no capture function is supplied', async () => {
      const user = userEvent.setup();
      render(<ExportControls response={response} cells={cells} />);
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      expect(renderPdfCalls[0]?.filename).toMatch(/\.pdf$/);
    });

    it('forwards the forecast, the palette and the response pictures to the report', async () => {
      const user = userEvent.setup();
      const withLayers: FarmAnalysisResponse = {
        ...response,
        layers: [
          {
            id: 'rgb',
            date: '2026-11-24',
            bounds: [74.5, 17.48, 74.55, 17.5],
            width: 1,
            height: 1,
            png_base64: 'iVBORw0KGgo=',
          },
        ],
        radar: { reference_passes: 56, reference_months: 24, confidence: 'normal' },
      };
      const forecast: ForecastResponse = {
        latitude: 17.488,
        longitude: 74.534,
        timezone: 'Asia/Kolkata',
        generated_at: '2026-11-25T09:00:00+05:30',
        forecast: [
          {
            date: '2026-11-26',
            temp_min_c: 17,
            temp_max_c: 31,
            rain_mm: 0,
            rain_probability_max: 10,
            humidity_mean_pct: 60,
            wind_max_kmh: 12,
            wind_gust_max_kmh: 20,
            et0_mm: 4.5,
            soil_moisture_m3m3: null,
            weather_code: 1,
            summary: 'Mainly clear',
          },
        ],
        past: [],
        advice: [],
        spray_windows: [],
        rules: {},
      };
      render(
        <ExportControls
          response={withLayers}
          cells={cells}
          forecast={forecast}
          paletteMode="colourblind"
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      const html = renderPdfCalls[0]?.html ?? '';
      expect(html).toContain('id="forecast"');
      expect(html).toContain('Mainly clear');
      expect(html).toContain('id="pictures"');
      expect(html).toContain('<html lang="en" class="cb">');
    });

    it('fetches heatmaps with the ML season window only when an ML result is present, and builds them into the PDF HTML', async () => {
      const user = userEvent.setup();
      render(
        <ExportControls
          response={response}
          cells={cells}
          mlResult={ML_RESULT}
          report={{ request: REQUEST, farm: ML_FARM }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));

      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      expect(heatmapCalls).toEqual([
        { geojson: ML_FARM, seasonStart: '2025-09-01', seasonEnd: '2026-04-30' },
      ]);
      const html = renderPdfCalls[0]?.html ?? '';
      expect(html).toContain('NDVI — season heatmap');
      expect(html).toContain('data:image/png;base64,iVBORw0KGgo=');
      expect(html).toContain('Mean 0.42 · Min 0.10 · Max 0.90');
      // ML heatmap page sits before the field summary in the rendered HTML.
      expect(html.indexOf('ml-heatmap-ndvi')).toBeLessThan(html.indexOf('id="summary"'));
      expect(await screen.findByRole('status')).toHaveTextContent(/report downloaded/i);
    });

    it('mentions heatmaps in the busy label while they are being fetched', async () => {
      heatmapGate = new Promise<void>((resolve) => {
        releaseHeatmap = resolve;
      });
      const user = userEvent.setup();
      render(
        <ExportControls
          response={response}
          cells={cells}
          mlResult={ML_RESULT}
          report={{ farm: ML_FARM }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));

      expect(
        await screen.findByRole('button', {
          name: 'Preparing report… (heatmaps may take a few minutes)',
        }),
      ).toBeInTheDocument();
      releaseHeatmap();
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
    });

    it('still downloads the PDF (without heatmap pages) when the heatmaps endpoint fails', async () => {
      heatmapsFail = true;
      const user = userEvent.setup();
      render(
        <ExportControls
          response={response}
          cells={cells}
          mlResult={ML_RESULT}
          report={{ farm: ML_FARM }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));

      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      expect(heatmapCalls).toHaveLength(1);
      const html = renderPdfCalls[0]?.html ?? '';
      expect(html).toContain('Crop identification — delineated fields');
      expect(html).not.toContain('NDVI — season heatmap');
      expect(renderPdfCalls[0]?.filename).toMatch(/\.pdf$/);
      expect(await screen.findByRole('status')).toHaveTextContent(/report downloaded/i);
    });

    it('is disabled when there are no cells', () => {
      render(<ExportControls response={response} cells={[]} />);
      expect(screen.getByRole('button', { name: 'Download full report (PDF)' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });
  });

  describe('farmer report', () => {
    it('sits after the summary, describes itself and downloads a 5-page PDF file', async () => {
      const user = userEvent.setup();
      const anchors: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        anchors.push(this.download);
      });
      const request: FarmAnalysisRequest = {
        farm_geojson: { type: 'FeatureCollection', features: [] },
        start_date: '2024-01-01',
        end_date: '2024-02-15',
        crop_category: 'cereals_c3_temperate',
        grid_size: 50,
      };
      render(
        <ToastProvider>
          <ExportControls
            response={response}
            cells={cells}
            report={{ request, cropName: 'Wheat' }}
          />
        </ToastProvider>,
      );
      const summary = screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' });
      const farmer = screen.getByRole('button', { name: 'Download farmer report (PDF)' });
      expect(
        summary.compareDocumentPosition(farmer) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(farmer).toHaveAccessibleDescription(
        'Simple farmer report: farm boundary, crops, field condition, what to do and weather. Downloads as a PDF.',
      );
      await user.click(farmer);
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      expect(blob.type).toBe('application/pdf');
      const html = renderPdfCalls[0]?.html ?? '';
      expect(html.match(/class="page"/g)).toHaveLength(5);
      expect(html).not.toContain('1800-180-1551');
      expect(html).not.toContain('Remember');
      expect(html).toContain('<h1>My Field</h1>');
      expect(html).toContain('<title>Farmer report: My Field</title>');
      expect(anchors).toEqual(['farmland-farmer-report-2024-01-01_to_2024-02-15.pdf']);
      expect(await screen.findByText('Farmer report downloaded')).toBeInTheDocument();
    });

    // A farmer download clicked while the ML run is still in flight waits for it (via the
    // panel's `awaitMlResult`), so the farmer report is built with the fresh result (its
    // crop map and legend on page 1, its colours underlaying pages 2-4, but never the
    // setup-crop comparison line) instead of being silently omitted; the farmer button
    // shows the wait under its own label.
    it('waits for an in-flight ML run before building the farmer report, with the crop legend and no comparison line', async () => {
      const user = userEvent.setup();
      let resolveMl: (result: MlClusterResult) => void = () => undefined;
      const mlPromise = new Promise<MlClusterResult>((resolve) => {
        resolveMl = resolve;
      });
      const awaitMlResult = vi.fn(() => mlPromise);
      const mlWithCrops: MlClusterResult = {
        ...ML_RESULT,
        crops: [
          {
            crop: 'Sorghum',
            cropColor: '#aa0000',
            farms: 1,
            areaHa: 1,
            indices: { NDVI_peak: 0.82 },
          },
        ],
      };
      const request: FarmAnalysisRequest = {
        farm_geojson: { type: 'FeatureCollection', features: [] },
        start_date: '2024-01-01',
        end_date: '2024-02-15',
        crop_category: 'cereals_c3_temperate',
        grid_size: 50,
      };
      render(
        <ExportControls
          response={response}
          cells={cells}
          mlResult={null}
          awaitMlResult={awaitMlResult}
          report={{ request, cropName: 'Wheat', farm: ML_FARM }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download farmer report (PDF)' }));

      await vi.waitFor(() => {
        expect(awaitMlResult).toHaveBeenCalledTimes(1);
      });
      expect(renderPdfCalls).toEqual([]);
      expect(
        screen.getByRole('button', { name: 'Waiting for crop identification…' }),
      ).toBeInTheDocument();
      // The full-report button keeps its own label: the farmer wait is separate.
      expect(
        screen.getByRole('button', { name: 'Download full report (PDF)' }),
      ).toBeInTheDocument();

      resolveMl(mlWithCrops);

      await vi.waitFor(() => {
        expect(renderPdfCalls).toHaveLength(1);
      });
      const html = renderPdfCalls[0]?.html ?? '';
      // Satellite crop names appear in the page 1 legend; the setup-crop comparison
      // line ("You chose …") never does, even though a setup crop was given.
      expect(html).toContain('What is growing where');
      expect(html).toContain('Sorghum');
      expect(html).not.toContain('You chose');
      expect(html).not.toContain('1800-180-1551');
      expect(html).not.toContain('Remember');
      expect(html.match(/class="page"/g)).toHaveLength(5);
      expect(await screen.findByRole('status')).toHaveTextContent(/farmer report downloaded/i);
    });
  });

  describe('summary report', () => {
    const REQUEST: FarmAnalysisRequest = {
      farm_geojson: { type: 'FeatureCollection', features: [] },
      start_date: '2024-01-01',
      end_date: '2024-02-15',
      crop_category: 'cereals_c3_temperate',
      grid_size: 50,
    };

    it('renders a PDF summary with the summary filename and does not capture the map', async () => {
      const user = userEvent.setup();
      const captureMap = vi.fn(() => Promise.resolve('data:image/png;base64,iVBORw0KGgo='));
      const anchors: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        anchors.push(this.download);
      });
      render(
        <ToastProvider>
          <ExportControls
            response={response}
            cells={cells}
            report={{ request: REQUEST, captureMap }}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' }));

      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      expect(captureMap).not.toHaveBeenCalled();
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      expect(blob.type).toBe('application/pdf');
      expect(renderPdfCalls[0]?.html ?? '').toContain('<html');
      expect(renderPdfCalls[0]?.filename).toBe('farmland-summary-2024-01-01_to_2024-02-15.pdf');
      expect(anchors).toEqual(['farmland-summary-2024-01-01_to_2024-02-15.pdf']);
      expect(await screen.findByText('Summary downloaded')).toBeInTheDocument();
      expect(screen.getByText('farmland-summary-2024-01-01_to_2024-02-15.pdf')).toBeInTheDocument();
    });

    it('says so, and stays usable, when the summary cannot be downloaded', async () => {
      const user = userEvent.setup();
      createObjectUrl.mockImplementation(() => {
        throw new Error('blocked');
      });
      render(<ExportControls response={response} cells={cells} />);
      await user.click(screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The summary could not be downloaded',
      );
      expect(
        screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' }),
      ).not.toHaveAttribute('aria-disabled');
      expect(
        screen.getByRole('button', { name: 'Download full report (PDF)' }),
      ).not.toHaveAttribute('aria-disabled');
    });

    it('does not block the full report while it is being prepared', async () => {
      const user = userEvent.setup();
      let release: (png: string) => void = () => undefined;
      const captureMap = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            release = resolve;
          }),
      );
      render(<ExportControls response={response} cells={cells} report={{ captureMap }} />);
      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));
      expect(screen.getByRole('button', { name: 'Preparing report…' })).toBeInTheDocument();
      // The summary keeps its own label and still works meanwhile.
      await user.click(screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' }));
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      release('data:image/png;base64,iVBORw0KGgo=');
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(2);
      });
    });

    it('is disabled when there are no cells', () => {
      render(<ExportControls response={response} cells={[]} />);
      expect(
        screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' }),
      ).toHaveAttribute('aria-disabled', 'true');
    });

    // A summary clicked while the ML run is still in flight waits for it (via the
    // panel's `awaitMlResult`), so the summary's ML line appears instead of being
    // silently omitted.
    it('waits for an in-flight ML run before building the summary, so its ML line appears', async () => {
      const user = userEvent.setup();
      let resolveMl: (result: MlClusterResult) => void = () => undefined;
      const mlPromise = new Promise<MlClusterResult>((resolve) => {
        resolveMl = resolve;
      });
      const awaitMlResult = vi.fn(() => mlPromise);
      const mlWithCrops: MlClusterResult = {
        ...ML_RESULT,
        crops: [
          {
            crop: 'Sorghum',
            cropColor: '#aa0000',
            farms: 1,
            areaHa: 1,
            indices: { NDVI_peak: 0.82 },
          },
        ],
      };
      render(
        <ExportControls
          response={response}
          cells={cells}
          mlResult={null}
          awaitMlResult={awaitMlResult}
          report={{ request: REQUEST }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download summary (2 pages) (PDF)' }));

      await vi.waitFor(() => {
        expect(awaitMlResult).toHaveBeenCalledTimes(1);
      });
      expect(renderPdfCalls).toEqual([]);

      resolveMl(mlWithCrops);

      await vi.waitFor(() => {
        expect(renderPdfCalls).toHaveLength(1);
      });
      expect(renderPdfCalls[0]?.html ?? '').toContain(
        'ML crop identification: 1 fields · crops: Sorghum (1)',
      );
      expect(await screen.findByRole('status')).toHaveTextContent(/summary downloaded/i);
    });
  });

  describe('ML crop (setup) report', () => {
    it('renders the one-page ML crop HTML to a PDF via render-pdf', async () => {
      const user = userEvent.setup();
      const anchors: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        anchors.push(this.download);
      });
      render(
        <ToastProvider>
          <ExportControls
            response={response}
            cells={cells}
            report={{ farm: ML_FARM, cropName: 'Sugarcane' }}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Download ML crop report (PDF)' }));

      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      // Live identification ran on the farm polygon, then the page was rendered to PDF.
      expect(requestedUrls.some((url) => url.includes('/api/v1/ml/predict-geojson'))).toBe(true);
      expect(renderPdfCalls).toHaveLength(1);
      expect(renderPdfCalls[0]?.filename).toMatch(/^farmland-ml-report-.*\.pdf$/);
      expect(renderPdfCalls[0]?.html ?? '').toContain('Sugarcane');
      expect(anchors[0]).toBe(renderPdfCalls[0]?.filename);
      expect(await screen.findByText('ML identified: Sugarcane (75%).')).toBeInTheDocument();
    });
  });
});
