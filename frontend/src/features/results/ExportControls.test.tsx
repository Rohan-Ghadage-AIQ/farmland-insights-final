import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForecastResponse } from '@/api';
import type { FarmAnalysisRequest, FarmAnalysisResponse } from '@/domain';
import '@/components/ui/test-support';
import { ToastProvider } from '@/components/ui';
import { ExportControls } from './ExportControls';
import { makeCell } from './test-support';

const cells = [makeCell(1, { metrics: { ndvi: 0.6 } })];
const response: FarmAnalysisResponse = { type: 'FeatureCollection', features: cells };

async function openOtherDownloads(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: /other downloads/i }));
}

describe('ExportControls', () => {
  let clickSpy: ReturnType<typeof vi.fn<() => void>>;
  let createObjectUrl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clickSpy = vi.fn<() => void>();
    createObjectUrl = vi.fn(() => 'blob:fake-url');
    vi.stubGlobal('URL', { ...URL, createObjectURL: createObjectUrl, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      clickSpy();
    });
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
    const summary = screen.getByRole('button', { name: 'Download summary (2 pages)' });
    const full = screen.getByRole('button', { name: 'Download full report' });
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

  describe('HTML report', () => {
    const REQUEST: FarmAnalysisRequest = {
      farm_geojson: { type: 'FeatureCollection', features: [] },
      start_date: '2024-01-01',
      end_date: '2024-02-15',
      crop_category: 'cereals_c3_temperate',
      grid_size: 50,
    };

    it('downloads an HTML report that embeds the captured map and every cell value', async () => {
      const user = userEvent.setup();
      const captureMap = vi.fn(() => Promise.resolve('data:image/png;base64,iVBORw0KGgo='));
      render(
        <ExportControls
          response={response}
          cells={cells}
          report={{ request: REQUEST, captureMap, mapCaption: 'Layer shown: NDVI.' }}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Download full report' }));

      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      expect(captureMap).toHaveBeenCalledTimes(1);
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      expect(blob.type).toBe('text/html');
      const html = await blob.text();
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
      await user.click(screen.getByRole('button', { name: 'Download full report' }));

      expect(await screen.findByRole('status')).toHaveTextContent(/without the map/i);
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      expect(await blob.text()).not.toContain('<img');
    });

    it('exports without a map image when no capture function is supplied', async () => {
      const user = userEvent.setup();
      render(<ExportControls response={response} cells={cells} />);
      await user.click(screen.getByRole('button', { name: 'Download full report' }));
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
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
      await user.click(screen.getByRole('button', { name: 'Download full report' }));
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      const html = await blob.text();
      expect(html).toContain('id="forecast"');
      expect(html).toContain('Mainly clear');
      expect(html).toContain('id="pictures"');
      expect(html).toContain('<html lang="en" class="cb">');
    });

    it('is disabled when there are no cells', () => {
      render(<ExportControls response={response} cells={[]} />);
      expect(screen.getByRole('button', { name: 'Download full report' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });
  });

  describe('farmer report', () => {
    it('sits after the summary, describes itself and downloads a 2-page HTML file', async () => {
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
      const summary = screen.getByRole('button', { name: 'Download summary (2 pages)' });
      const farmer = screen.getByRole('button', { name: 'Download farmer report' });
      expect(
        summary.compareDocumentPosition(farmer) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(farmer).toHaveAccessibleDescription(
        'Simple 2-page report for the farmer: field condition, what to do, weather.',
      );
      await user.click(farmer);
      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      expect(blob.type).toBe('text/html');
      const html = await blob.text();
      expect(html.match(/class="page"/g)).toHaveLength(2);
      expect(html).toContain('1800-180-1551');
      expect(html).toContain('<h1>My Field: Wheat</h1>');
      expect(anchors).toEqual(['farmland-farmer-report-2024-01-01_to_2024-02-15.html']);
      expect(await screen.findByText('Farmer report downloaded')).toBeInTheDocument();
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

    it('downloads an HTML summary with the summary filename and does not capture the map', async () => {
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
      await user.click(screen.getByRole('button', { name: 'Download summary (2 pages)' }));

      await vi.waitFor(() => {
        expect(createObjectUrl).toHaveBeenCalledTimes(1);
      });
      expect(captureMap).not.toHaveBeenCalled();
      const [blob] = createObjectUrl.mock.calls[0] as [Blob];
      expect(blob.type).toBe('text/html');
      expect(await blob.text()).toContain('<html');
      expect(anchors).toEqual(['farmland-summary-2024-01-01_to_2024-02-15.html']);
      expect(await screen.findByText('Summary downloaded')).toBeInTheDocument();
      expect(
        screen.getByText('farmland-summary-2024-01-01_to_2024-02-15.html'),
      ).toBeInTheDocument();
    });

    it('says so, and stays usable, when the summary cannot be downloaded', async () => {
      const user = userEvent.setup();
      createObjectUrl.mockImplementation(() => {
        throw new Error('blocked');
      });
      render(<ExportControls response={response} cells={cells} />);
      await user.click(screen.getByRole('button', { name: 'Download summary (2 pages)' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The summary could not be downloaded',
      );
      expect(
        screen.getByRole('button', { name: 'Download summary (2 pages)' }),
      ).not.toHaveAttribute('aria-disabled');
      expect(screen.getByRole('button', { name: 'Download full report' })).not.toHaveAttribute(
        'aria-disabled',
      );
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
      await user.click(screen.getByRole('button', { name: 'Download full report' }));
      expect(screen.getByRole('button', { name: 'Preparing report…' })).toBeInTheDocument();
      // The summary keeps its own label and still works meanwhile.
      await user.click(screen.getByRole('button', { name: 'Download summary (2 pages)' }));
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
      expect(screen.getByRole('button', { name: 'Download summary (2 pages)' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });
  });
});
