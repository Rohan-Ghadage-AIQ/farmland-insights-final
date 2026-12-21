import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/components/ui/test-support';
import type { MlClusterResult } from '@/api';
import type * as ApiModule from '@/api';
import type { FarmAnalysisRequest, FarmAnalysisResponse, FarmFeatureCollection } from '@/domain';
import { ResultsPanel } from './ResultsPanel';
import { makeCellGrid } from './test-support';

const mlMocks = vi.hoisted(() => ({ mlDelineate: vi.fn(), mlHeatmaps: vi.fn() }));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return {
    ...actual,
    endpoints: {
      ...actual.endpoints,
      mlDelineate: mlMocks.mlDelineate,
      mlHeatmaps: mlMocks.mlHeatmaps,
    },
  };
});

const mlDelineate = mlMocks.mlDelineate;
const mlHeatmaps = mlMocks.mlHeatmaps;

function responseFor(cells: ReturnType<typeof makeCellGrid>): FarmAnalysisResponse {
  return { type: 'FeatureCollection', features: cells };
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
            [72.41, 23.6],
            [72.41, 23.61],
            [72.4, 23.61],
            [72.4, 23.6],
          ],
        ],
      },
      properties: {},
    },
  ],
};

const OTHER_ML_FARM: FarmFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [73.4, 24.6],
            [73.41, 24.6],
            [73.41, 24.61],
            [73.4, 24.61],
            [73.4, 24.6],
          ],
        ],
      },
      properties: {},
    },
  ],
};

const ML_REQUEST: FarmAnalysisRequest = {
  farm_geojson: ML_FARM,
  start_date: '2026-01-01',
  end_date: '2026-01-15',
  crop_category: 'cereals_c3_temperate',
  grid_size: 50,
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
  crops: [
    {
      crop: 'Sorghum',
      cropColor: '#aa0000',
      farms: 1,
      areaHa: 1,
      indices: { NDVI_peak: 0.82 },
    },
  ],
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
  geojson: {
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
        properties: { field_id: 'f1', cropColor: '#aa0000' },
      },
    ],
  },
};

/** Captures the JSON bodies posted to the report-PDF renderer; returns them as `bodies`. */
function stubRenderPdfFetch(): string[] {
  const bodies: string[] = [];
  const fetchMock = vi.fn((_input: unknown, init?: RequestInit) => {
    bodies.push(typeof init?.body === 'string' ? init.body : '');
    return Promise.resolve({
      ok: true,
      blob: () => Promise.resolve(new Blob(['%PDF'], { type: 'application/pdf' })),
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:report'),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  return bodies;
}

/** Clicks "Download full report (PDF)" and returns the HTML sent to the PDF renderer. */
async function downloadFullReportHtml(
  user: ReturnType<typeof userEvent.setup>,
  bodies: readonly string[],
): Promise<string> {
  await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));
  expect(await screen.findByText(/report downloaded/i)).toBeVisible();
  const rawBody = bodies[0];
  if (rawBody === undefined || rawBody === '') throw new Error('expected a render-pdf body');
  const body = JSON.parse(rawBody) as { html: string; filename: string };
  return body.html;
}

describe('ResultsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mlHeatmaps.mockResolvedValue({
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
    });
  });

  it('shows an idle empty state before any analysis has run', () => {
    render(<ResultsPanel status="idle" />);
    expect(screen.getByText(/run an analysis/i)).toBeInTheDocument();
  });

  it('shows a loading state with an aria-live announcement', () => {
    render(<ResultsPanel status="loading" />);
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i);
  });

  it('shows an error state with a retry button', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <ResultsPanel
        status="error"
        error={{ title: 'Analysis failed', message: 'Something went wrong.' }}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText('Analysis failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the farm summary by default on success, with no cell selected', () => {
    const cells = makeCellGrid(2, 2);
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} />);
    expect(screen.getByText('CPI by cluster')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What to do first' })).toBeInTheDocument();
  });

  it('shows a "stale" badge when the inputs changed since this result', () => {
    const cells = makeCellGrid(1, 1);
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} stale />);
    expect(screen.getByText(/inputs changed.*re-run to update/i)).toBeInTheDocument();
  });

  it('announces the "stale" badge in a polite live region, so it is never a silent change', () => {
    const cells = makeCellGrid(1, 1);
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} stale />);
    const staleText = screen.getByText(/inputs changed.*re-run to update/i);
    const liveRegion = staleText.closest('[role="status"]');
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
  });

  it('switches to cell detail when a cell is selected, and back to the summary on close', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(1, 2); // ids 1, 2
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} />);

    await user.click(screen.getByRole('button', { name: 'View as table' }));
    await user.click(screen.getByRole('row', { name: /^1 / }));

    expect(screen.getByText('Cell 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /back to farm summary/i }));
    expect(screen.getByText('CPI by cluster')).toBeInTheDocument();
  });

  it('toggles between the inspector and the table view', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(1, 2);
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} />);
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'View as table' }));
    expect(screen.getByRole('table', { name: /cells/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View as inspector' }));
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('moves the selection with the arrow keys', () => {
    const cells = makeCellGrid(2, 2); // ids 1..4
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} />);
    fireEvent.click(screen.getByRole('button', { name: 'View as table' }));
    fireEvent.click(screen.getByRole('row', { name: /^1 / }));
    expect(screen.getByText('Cell 1')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('Cell 2')).toBeInTheDocument();
  });

  it('includes the downloads once there are results, led by one "Download report"', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(1, 1);
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} />);
    expect(screen.getByRole('button', { name: 'Download full report (PDF)' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /other downloads/i }));
    expect(screen.getByRole('button', { name: /geojson/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /csv/i })).toBeInTheDocument();
  });

  it('shows which view is on, with a pressed state on the switch', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(1, 2);
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} />);
    const group = screen.getByRole('group', { name: /how to show the results/i });
    expect(within(group).getByRole('button', { name: 'View as inspector' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(group).getByRole('button', { name: 'View as table' }));
    expect(within(group).getByRole('button', { name: 'View as table' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText(/showing a table of 2 cells/i)).toBeInTheDocument();
  });

  it('shows a skeleton shaped like the results while loading, announced once', () => {
    render(<ResultsPanel status="loading" />);
    expect(screen.getByRole('status')).toHaveTextContent(/analysing your field/i);
  });

  it('keeps the previous results visible below an error', () => {
    const cells = makeCellGrid(1, 2, () => ({ metrics: { ndvi: 0.2 }, cpi: { Structural: 0.2 } }));
    render(
      <ResultsPanel
        status="error"
        cells={cells}
        response={responseFor(cells)}
        error={{ title: 'The analysis did not finish', message: 'The server was busy.' }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The analysis did not finish');
    expect(screen.getByText(/showing your previous results/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What to do first' })).toBeInTheDocument();
  });

  it('clicking a recommended action highlights the matching rows in the table view', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(1, 2, (_row, col, id) => ({
      metrics: { ndvi: 0.3 },
      advisories: col === 0 ? { ndvi: 'Routine scout for pests' } : {},
      cpi: { Structural: id === 1 ? 0.1 : 0.9 },
    }));
    render(<ResultsPanel status="success" cells={cells} response={responseFor(cells)} />);
    await user.click(screen.getByRole('button', { name: /routine scout for pests/i }));
    await user.click(screen.getByRole('button', { name: 'View as table' }));
    expect(screen.getByRole('row', { name: /^1 / })).toHaveAttribute('data-highlighted', 'true');
    expect(screen.getByRole('row', { name: /^2 / })).toHaveAttribute('data-highlighted', 'false');
  });

  // No manual step: once the analysis succeeds, ML delineation+identification runs by
  // itself and the full-report download carries the ML pages and heatmap pages.
  it('auto-runs ML after analysis success and includes ML pages in the full report download', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(2, 2);
    mlDelineate.mockResolvedValue(ML_RESULT);
    const bodies = stubRenderPdfFetch();
    try {
      render(
        <ResultsPanel
          status="success"
          cells={cells}
          response={responseFor(cells)}
          report={{ farm: ML_FARM, request: ML_REQUEST }}
        />,
      );

      expect(await screen.findByText(/fields delineated/)).toBeVisible();
      expect(mlDelineate).toHaveBeenCalledTimes(1);
      expect(mlDelineate).toHaveBeenCalledWith(
        ML_FARM,
        expect.objectContaining({
          seasonStart: '2025-09-01',
          seasonEnd: '2026-04-30',
          includePixels: false,
          targetFieldHa: 1,
        }),
      );

      const html = await downloadFullReportHtml(user, bodies);
      expect(mlHeatmaps).toHaveBeenCalledTimes(1);
      expect(html).toContain('id="ml-map"');
      expect(html).toContain('id="ml-indices"');
      expect(html).toContain('id="ml-heatmap-ndvi"');
      expect(html).toContain('Crop identification — delineated fields');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Regression for the reported bug: switching inspector/table (or selecting a cell)
  // moves the downloads fragment between branches, REMOUNTING MlCropCard. The old
  // mount effect then wiped the panel-held result with `onResult(null)`, so the next
  // full-report download silently had no ML pages. The panel-owned result must survive.
  it('keeps the ML result across view switches (card remounts) and still downloads ML pages', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(2, 2);
    mlDelineate.mockResolvedValue(ML_RESULT);
    const bodies = stubRenderPdfFetch();
    try {
      render(
        <ResultsPanel
          status="success"
          cells={cells}
          response={responseFor(cells)}
          report={{ farm: ML_FARM, request: ML_REQUEST }}
        />,
      );
      expect(await screen.findByText(/fields delineated/)).toBeVisible();
      expect(mlDelineate).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: 'View as table' }));
      expect(screen.getByText(/fields delineated/)).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'View as inspector' }));
      expect(screen.getByText(/fields delineated/)).toBeVisible();

      // Selecting a cell also moves the fragment (summary -> bottom sibling).
      await user.click(screen.getByRole('button', { name: 'View as table' }));
      await user.click(screen.getByRole('row', { name: /^1 / }));
      expect(screen.getByText(/fields delineated/)).toBeVisible();

      // One auto-run only: remounts found the controlled result and did not re-run.
      expect(mlDelineate).toHaveBeenCalledTimes(1);

      const html = await downloadFullReportHtml(user, bodies);
      expect(html).toContain('id="ml-map"');
      expect(html).toContain('id="ml-indices"');
      expect(html).toContain('id="ml-heatmap-ndvi"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The auto-run is gated on analysis success: the card mounts only in the success
  // downloads block, so a loading panel with a farm must not fire ML early.
  it('does not run ML before the analysis succeeds', async () => {
    const cells = makeCellGrid(1, 1);
    mlDelineate.mockResolvedValue(ML_RESULT);
    const { rerender } = render(
      <ResultsPanel
        status="loading"
        cells={cells}
        report={{ farm: ML_FARM, request: ML_REQUEST }}
      />,
    );
    expect(mlDelineate).not.toHaveBeenCalled();

    rerender(
      <ResultsPanel
        status="success"
        cells={cells}
        response={responseFor(cells)}
        report={{ farm: ML_FARM, request: ML_REQUEST }}
      />,
    );
    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(1);
  });

  // A new analysis (new farm identity / period) resets the panel-held ML result and
  // auto-runs identification for the new field instead of exporting the stale one.
  it('resets the ML result and auto-runs again when a new analysis arrives', async () => {
    const cells = makeCellGrid(1, 1);
    mlDelineate.mockResolvedValue(ML_RESULT);
    const { rerender } = render(
      <ResultsPanel
        status="success"
        cells={cells}
        response={responseFor(cells)}
        report={{ farm: ML_FARM, request: ML_REQUEST }}
      />,
    );
    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(1);

    rerender(
      <ResultsPanel
        status="success"
        cells={cells}
        response={responseFor(cells)}
        report={{
          farm: OTHER_ML_FARM,
          request: { ...ML_REQUEST, start_date: '2026-02-01', end_date: '2026-02-15' },
        }}
      />,
    );

    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(2);
    expect(mlDelineate).toHaveBeenLastCalledWith(
      OTHER_ML_FARM,
      expect.objectContaining({ targetFieldHa: 1 }),
    );
  });

  // "Once Analyze is clicked initially, no manual work later — just download report":
  // clicking Download while the automatic ML run is still in flight must WAIT for that
  // run, then build the report WITH its fresh result (heatmaps fetched for it) instead
  // of silently omitting the ML pages.
  it('waits for the in-flight ML run when the full report is downloaded mid-run, then includes ML pages', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(2, 2);
    let resolveMl: (result: MlClusterResult) => void = () => undefined;
    const mlPromise = new Promise<MlClusterResult>((resolve) => {
      resolveMl = resolve;
    });
    mlDelineate.mockImplementation(() => mlPromise);
    const bodies = stubRenderPdfFetch();
    try {
      render(
        <ResultsPanel
          status="success"
          cells={cells}
          response={responseFor(cells)}
          report={{ farm: ML_FARM, request: ML_REQUEST }}
        />,
      );
      // The auto-run has started but not finished: no result yet.
      await vi.waitFor(() => {
        expect(mlDelineate).toHaveBeenCalledTimes(1);
      });
      expect(screen.queryByText(/fields delineated/)).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));

      // The download waits: no render-pdf fetch and no heatmap fetch yet, and the button
      // says it is waiting for crop identification.
      expect(
        await screen.findByRole('button', { name: 'Waiting for crop identification…' }),
      ).toBeInTheDocument();
      expect(bodies).toEqual([]);
      expect(mlHeatmaps).not.toHaveBeenCalled();

      resolveMl(ML_RESULT);

      expect(await screen.findByText(/report downloaded/i)).toBeVisible();
      expect(mlHeatmaps).toHaveBeenCalledTimes(1);
      expect(mlHeatmaps).toHaveBeenCalledWith(
        ML_FARM,
        expect.objectContaining({ seasonStart: '2025-09-01', seasonEnd: '2026-04-30' }),
      );
      const rawBody = bodies[0];
      if (rawBody === undefined || rawBody === '') throw new Error('expected a render-pdf body');
      const body = JSON.parse(rawBody) as { html: string };
      expect(body.html).toContain('id="ml-map"');
      expect(body.html).toContain('id="ml-indices"');
      expect(body.html).toContain('id="ml-heatmap-ndvi"');
      expect(await screen.findByText(/fields delineated/)).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The same mid-run download when the run FAILS: the awaited promise resolves `null`,
  // so the report still downloads (without ML pages, no throw) and the card shows its error.
  it('still downloads the full report without ML pages when the waited-for ML run fails', async () => {
    const user = userEvent.setup();
    const cells = makeCellGrid(2, 2);
    let rejectMl: (err: unknown) => void = () => undefined;
    const mlPromise = new Promise<MlClusterResult>((_resolve, reject) => {
      rejectMl = reject;
    });
    mlDelineate.mockImplementation(() => mlPromise);
    const bodies = stubRenderPdfFetch();
    try {
      render(
        <ResultsPanel
          status="success"
          cells={cells}
          response={responseFor(cells)}
          report={{ farm: ML_FARM, request: ML_REQUEST }}
        />,
      );
      await vi.waitFor(() => {
        expect(mlDelineate).toHaveBeenCalledTimes(1);
      });

      await user.click(screen.getByRole('button', { name: 'Download full report (PDF)' }));
      expect(
        await screen.findByRole('button', { name: 'Waiting for crop identification…' }),
      ).toBeInTheDocument();
      expect(bodies).toEqual([]);

      rejectMl(new Error('identification exploded'));

      expect(await screen.findByText(/report downloaded/i)).toBeVisible();
      expect(await screen.findByText(/crop identification failed/i)).toBeVisible();
      expect(mlHeatmaps).not.toHaveBeenCalled();
      const rawBody = bodies[0];
      if (rawBody === undefined || rawBody === '') throw new Error('expected a render-pdf body');
      const body = JSON.parse(rawBody) as { html: string };
      expect(body.html).not.toContain('id="ml-map"');
      expect(body.html).not.toContain('id="ml-indices"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
