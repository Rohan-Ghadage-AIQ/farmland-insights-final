import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/components/ui/test-support';
import { timeoutError, type MlClusterResult } from '@/api';
import type * as ApiModule from '@/api';
import type { FarmAnalysisRequest, FarmFeatureCollection } from '@/domain';
import { MlCropCard } from './MlCropCard';

const mocks = vi.hoisted(() => ({ mlDelineate: vi.fn() }));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return {
    ...actual,
    endpoints: { ...actual.endpoints, mlDelineate: mocks.mlDelineate },
  };
});

const mlDelineate = mocks.mlDelineate;

const FARM: FarmFeatureCollection = {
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

const OTHER_FARM: FarmFeatureCollection = {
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

/** ~1° × 1° — far over the 2,000 ha ML limit, so no run (auto or manual) may start. */
const HUGE_FARM: FarmFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [72.4, 23.6],
            [73.4, 23.6],
            [73.4, 24.6],
            [72.4, 24.6],
            [72.4, 23.6],
          ],
        ],
      },
      properties: {},
    },
  ],
};

const REQUEST: FarmAnalysisRequest = {
  farm_geojson: FARM,
  start_date: '2026-01-01',
  end_date: '2026-01-15',
  crop_category: 'cereals_c3_temperate',
  grid_size: 50,
};

const RESULT: MlClusterResult = {
  seasonWindow: { start: '2025-09-01', end: '2026-04-30', periods: 24 },
  membersUsed: [],
  modelKind: null,
  clusters: [
    {
      id: 'A',
      crop: 'Sorghum',
      color: '#aa0000',
      farms: 2,
      areaHa: 3.5,
      agreementShare: 1,
      meanConfidence: 0.9,
      indices: {},
    },
  ],
  crops: [
    {
      crop: 'Sorghum',
      cropColor: '#aa0000',
      farms: 2,
      areaHa: 3.5,
      indices: { NDVI_peak: 0.82, NDVI_mean: 0.61, NDMI_mean: 0.22, NDRE_mean: 0.31 },
    },
    {
      crop: 'Gram',
      cropColor: '#0000aa',
      farms: 1,
      areaHa: 1.2,
      indices: { NDVI_peak: 0.7 },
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
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [] }, properties: {} },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [] }, properties: {} },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [] }, properties: {} },
    ],
  },
};

const RUN_BUTTON = 'Delineate + identify crops in this field';
const RERUN_BUTTON = 'Re-run crop identification';
const RETRY_BUTTON = 'Retry crop identification';

describe('MlCropCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('disables the run button without a farm', () => {
    render(<MlCropCard farm={null} onResult={vi.fn()} />);
    expect(screen.getByRole('button', { name: RUN_BUTTON })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    // No farm: no auto-run either.
    expect(mlDelineate).not.toHaveBeenCalled();
  });

  // Auto-run replaced the manual click: the card now runs once on mount (it only mounts
  // after a successful analysis in the panel) and reports the result upward exactly once —
  // in particular it never reports `null` on mount, the old wipe.
  it('auto-runs once on mount over the Rabi season of the request and summarises the crops', async () => {
    const onResult = vi.fn();
    mlDelineate.mockResolvedValue(RESULT);
    const { rerender } = render(<MlCropCard farm={FARM} request={REQUEST} onResult={onResult} />);

    expect(await screen.findByText(/3 fields delineated · 2 crops · 1 clusters/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(1);
    expect(mlDelineate).toHaveBeenCalledWith(FARM, {
      seasonStart: '2025-09-01',
      seasonEnd: '2026-04-30',
      includePixels: false,
      targetFieldHa: 1,
    });
    expect(screen.getByText('Sorghum · 2 fields')).toBeVisible();
    expect(screen.getByText('Gram · 1 field')).toBeVisible();
    // The mini indices table (only with crops[]): Gram has no NDMI mean, so a dash.
    expect(screen.getByText('NDVI peak')).toBeVisible();
    expect(screen.getByText('0.82')).toBeVisible();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenLastCalledWith(RESULT);
    // With a result in hand the button is the re-run control.
    expect(screen.getByRole('button', { name: RERUN_BUTTON })).toBeVisible();

    // A plain re-render with the same farm+period must not fire the auto-run again.
    rerender(<MlCropCard farm={FARM} request={REQUEST} onResult={onResult} />);
    expect(screen.getByText(/3 fields delineated · 2 crops · 1 clusters/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('auto-runs over the default Rabi season when no request is known', async () => {
    mlDelineate.mockResolvedValue(RESULT);
    render(<MlCropCard farm={FARM} onResult={vi.fn()} />);

    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledWith(
      FARM,
      expect.objectContaining({ seasonStart: '2025-09-01', seasonEnd: '2026-04-30' }),
    );
    expect(mlDelineate).toHaveBeenCalledTimes(1);
  });

  // Failure no longer needs a click to happen, and it must not loop: the attempt is
  // recorded, re-renders do not retry, and the button becomes the manual retry.
  it('reports a timed-out auto-run in plain words, does not auto-retry, and retries manually', async () => {
    const user = userEvent.setup();
    const onResult = vi.fn();
    mlDelineate.mockRejectedValue(timeoutError(900_000));
    const { rerender } = render(<MlCropCard farm={FARM} request={REQUEST} onResult={onResult} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/took too long/i);
    expect(onResult).toHaveBeenLastCalledWith(null);
    expect(mlDelineate).toHaveBeenCalledTimes(1);

    // Re-rendering the failed card does not auto-retry; the manual button now offers Retry.
    rerender(<MlCropCard farm={FARM} request={REQUEST} onResult={onResult} />);
    expect(mlDelineate).toHaveBeenCalledTimes(1);

    mlDelineate.mockResolvedValue(RESULT);
    await user.click(screen.getByRole('button', { name: RETRY_BUTTON }));
    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(2);
    expect(onResult).toHaveBeenLastCalledWith(RESULT);
  });

  it('shows the authored ML message for a server failure instead of the generic line', async () => {
    const serverError = Object.assign(new Error('Server error 422'), {
      name: 'ApiError',
      kind: 'server',
      status: 503,
      detail:
        'Season 2026-09-01..2027-04-30 has not finished yet. Use the latest completed Rabi season 2025-09-01..2026-04-30.',
      code: undefined,
    });
    mlDelineate.mockRejectedValue(serverError);
    render(<MlCropCard farm={FARM} request={REQUEST} onResult={vi.fn()} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/has not finished yet/);
    expect(screen.getByRole('alert')).toHaveTextContent(/latest completed Rabi season/);
    expect(mlDelineate).toHaveBeenCalledTimes(1);
  });

  it('downloads the ML report from the processed result without re-running identification', async () => {
    const user = userEvent.setup();
    mlDelineate.mockResolvedValue(RESULT);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(['%PDF'], { type: 'application/pdf' })),
    });
    vi.stubGlobal('fetch', fetchMock);
    const createObjectURL = vi.fn(() => 'blob:ml-report');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    try {
      render(<MlCropCard farm={FARM} request={REQUEST} onResult={vi.fn()} />);
      // The auto-run completes here; the download then re-uses that one result.
      expect(await screen.findByText(/fields delineated/)).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Download ML report (PDF)' }));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/v1/ml/report-pdf');
      const rawBody = init.body;
      if (typeof rawBody !== 'string') throw new Error('expected a JSON string body');
      const body = JSON.parse(rawBody) as { result: unknown; includeHeatmaps: boolean };
      expect(body.result).toEqual(RESULT);
      expect(body.includeHeatmaps).toBe(false);
      // Identification ran exactly once — the download re-uses its result.
      expect(mlDelineate).toHaveBeenCalledTimes(1);
      expect(await screen.findByText('ML report downloaded.')).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // A farm change still clears the old result (and tells the parent), but now also
  // auto-runs identification for the NEW farm instead of leaving a blank card.
  it('clears the result and auto-runs for the new farm when the farm changes', async () => {
    const onResult = vi.fn();
    mlDelineate.mockResolvedValue(RESULT);
    const { rerender } = render(<MlCropCard farm={FARM} request={REQUEST} onResult={onResult} />);
    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(1);

    rerender(<MlCropCard farm={OTHER_FARM} request={REQUEST} onResult={onResult} />);

    // Cleared on the change…
    expect(screen.queryByText(/fields delineated/)).toBeNull();
    expect(onResult).toHaveBeenCalledWith(null);
    // …and auto-run for the new farm.
    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(2);
    expect(mlDelineate).toHaveBeenLastCalledWith(
      OTHER_FARM,
      expect.objectContaining({ targetFieldHa: 1 }),
    );
    expect(onResult).toHaveBeenLastCalledWith(RESULT);
  });

  // Controlled mode (the panel): the parent's result is the displayed result, so a
  // remount — the view/selection switches move this card between branches — neither
  // wipes the parent (no mount-time `onResult(null)`) nor re-runs identification.
  it('displays the controlled result across remounts without re-running or wiping it', () => {
    const onResult = vi.fn();
    mlDelineate.mockResolvedValue(RESULT);
    const props = { farm: FARM, request: REQUEST, result: RESULT, onResult };

    const first = render(<MlCropCard {...props} />);
    expect(screen.getByText(/3 fields delineated · 2 crops · 1 clusters/)).toBeVisible();
    expect(mlDelineate).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
    first.unmount();

    render(<MlCropCard {...props} />);
    expect(screen.getByText(/3 fields delineated · 2 crops · 1 clusters/)).toBeVisible();
    expect(screen.getByText('Sorghum · 2 fields')).toBeVisible();
    expect(mlDelineate).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalledWith(null);
  });

  // The button remains the manual control: re-run after success, and a selector change
  // alone never auto-reruns (it only takes effect on that manual re-run).
  it('re-runs manually after success, using the changed selector value', async () => {
    const user = userEvent.setup();
    mlDelineate.mockResolvedValue(RESULT);
    render(<MlCropCard farm={FARM} request={REQUEST} onResult={vi.fn()} />);
    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(1);

    await user.selectOptions(screen.getByLabelText('Typical field size'), '2');
    expect(mlDelineate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: RERUN_BUTTON }));
    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(mlDelineate).toHaveBeenCalledTimes(2);
    expect(mlDelineate).toHaveBeenLastCalledWith(
      FARM,
      expect.objectContaining({ targetFieldHa: 2 }),
    );
  });

  // The promise handed upward via `onRunStart` is what a mid-run report download awaits:
  // it must resolve to the identified result on success…
  it('hands the started run upward as a promise resolving to the result on success', async () => {
    let runPromise: Promise<MlClusterResult | null> | undefined;
    const onRunStart = vi.fn((run: Promise<MlClusterResult | null>) => {
      runPromise = run;
    });
    mlDelineate.mockResolvedValue(RESULT);
    render(<MlCropCard farm={FARM} request={REQUEST} onResult={vi.fn()} onRunStart={onRunStart} />);

    expect(await screen.findByText(/fields delineated/)).toBeVisible();
    expect(onRunStart).toHaveBeenCalledTimes(1);
    if (runPromise === undefined) throw new Error('expected onRunStart to receive the run');
    await expect(runPromise).resolves.toEqual(RESULT);
  });

  // …and to `null` (never a rejection) on failure, so a waiting download proceeds
  // without ML pages while the card shows the error.
  it('hands the started run upward as a promise resolving to null on failure', async () => {
    let runPromise: Promise<MlClusterResult | null> | undefined;
    const onRunStart = vi.fn((run: Promise<MlClusterResult | null>) => {
      runPromise = run;
    });
    mlDelineate.mockRejectedValue(timeoutError(900_000));
    render(<MlCropCard farm={FARM} request={REQUEST} onResult={vi.fn()} onRunStart={onRunStart} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/took too long/i);
    expect(onRunStart).toHaveBeenCalledTimes(1);
    if (runPromise === undefined) throw new Error('expected onRunStart to receive the run');
    await expect(runPromise).resolves.toBeNull();
  });

  it('does not auto-run a field over the 2,000 ha ML limit', async () => {
    mlDelineate.mockResolvedValue(RESULT);
    render(<MlCropCard farm={HUGE_FARM} request={REQUEST} onResult={vi.fn()} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/2,000 ha/);
    expect(mlDelineate).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: RUN_BUTTON })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
