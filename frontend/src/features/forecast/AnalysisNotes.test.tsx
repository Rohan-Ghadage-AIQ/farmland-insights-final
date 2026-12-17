import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import '@/components/ui/test-support';
import type { FarmAnalysisResponse, FarmFeatureCollection } from '@/domain';
import { server } from '@/test/msw/server';
import { AnalysisNotes } from './AnalysisNotes';

type Notes = Pick<FarmAnalysisResponse, 'radar' | 'history' | 'terrain'>;

const farm: FarmFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [74.5, 17.4],
            [74.501, 17.4],
            [74.501, 17.401],
            [74.5, 17.401],
            [74.5, 17.4],
          ],
        ],
      },
      properties: {},
    },
  ],
};

/** Renders the notes and unfolds "About these results", unless `open` is false. */
function show(response: Notes, withFarm: FarmFeatureCollection | null = farm, open = true) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const result = render(
    <QueryClientProvider client={client}>
      <AnalysisNotes response={response} farm={withFarm} />
    </QueryClientProvider>,
  );
  const about = screen.queryByRole('button', { name: /about these results/i });
  if (open && about?.getAttribute('aria-expanded') === 'false') fireEvent.click(about);
  return result;
}

const radar: NonNullable<Notes['radar']> = {
  date: '2026-11-22',
  orbit: 107,
  reference_passes: 28,
  reference_months: 24,
  confidence: 'low',
  reasons: ['Dense crop cover can hide the soil from the radar.'],
};

const history = (
  overrides: Partial<NonNullable<Notes['history']>> = {},
): NonNullable<Notes['history']> => ({
  status: 'ready',
  field_key: 'abc',
  years_used: 4,
  observations: 9,
  window_days: 15,
  baseline_ndvi: 0.52,
  baseline_sd: 0.06,
  assumption: 'This assumes the same crop was grown in earlier years.',
  reasons: [],
  ...overrides,
});

describe('AnalysisNotes', () => {
  it('shows nothing when the analysis has no radar, history or terrain note', () => {
    const { container } = show({ radar: null, history: null, terrain: null });
    expect(container).toBeEmptyDOMElement();
  });

  describe('radar note', () => {
    it('gives the pass date, orbit, reference passes and confidence with its reasons', () => {
      show({ radar, history: null, terrain: null });
      const note = screen.getByRole('region', { name: 'Radar soil moisture' });
      expect(within(note).getByText('Low confidence')).toBeInTheDocument();
      expect(within(note).getByText('Radar pass of Sun 22 Nov, orbit 107.')).toBeInTheDocument();
      expect(
        within(note).getByText(/28 earlier passes over the last 24 months/),
      ).toBeInTheDocument();
      expect(within(note).getByText(/dense crop cover/i)).toBeInTheDocument();
    });

    it('says so when no radar pass was used', () => {
      show({
        radar: {
          ...radar,
          date: null,
          orbit: null,
          reference_passes: 0,
          confidence: 'unavailable',
        },
        history: null,
        terrain: null,
      });
      expect(screen.getByText('No radar pass was used.')).toBeInTheDocument();
      expect(screen.getByText('Not available')).toBeInTheDocument();
      expect(screen.getByText(/no earlier passes to compare with/i)).toBeInTheDocument();
    });
  });

  describe('terrain note', () => {
    it('shows the note when per-cell terrain is not available', () => {
      show({
        radar: null,
        history: null,
        terrain: {
          field_area_ha: 0.14,
          min_field_area_ha: 1,
          per_cell_available: false,
          dem_resolution_m: 30,
          source: 'Copernicus DEM GLO-30',
          note: 'Field too small for per-cell terrain numbers.',
        },
      });
      expect(screen.getByText('Field too small for per-cell terrain numbers.')).toBeInTheDocument();
    });

    it('explains itself when the server sent no note', () => {
      show({
        radar: null,
        history: null,
        terrain: {
          field_area_ha: 0.14,
          min_field_area_ha: 1,
          per_cell_available: false,
          dem_resolution_m: 30,
          source: 'x',
          note: null,
        },
      });
      expect(screen.getByText(/0\.14 ha, below the 1 ha needed/)).toBeInTheDocument();
    });

    it('says nothing about terrain when per-cell numbers are available', () => {
      show({
        radar,
        history: null,
        terrain: {
          field_area_ha: 2,
          min_field_area_ha: 1,
          per_cell_available: true,
          dem_resolution_m: 30,
          source: 'x',
          note: null,
        },
      });
      expect(screen.queryByRole('region', { name: 'Terrain' })).not.toBeInTheDocument();
    });
  });

  describe('NDVI history', () => {
    it('shows status, years used, the usual NDVI and the same-crop assumption when ready', () => {
      show({ radar: null, history: history(), terrain: null });
      const note = screen.getByRole('region', { name: 'NDVI anomaly' });
      expect(within(note).getByText('Ready')).toBeInTheDocument();
      expect(within(note).getByText(/4 earlier years/)).toBeInTheDocument();
      expect(
        within(note).getByText(/usual NDVI for these dates is 0\.52, with a spread of 0\.06/),
      ).toBeInTheDocument();
      expect(within(note).getByText(/same crop was grown/)).toBeInTheDocument();
      expect(
        within(note).queryByRole('button', { name: /build history|check progress/i }),
      ).not.toBeInTheDocument();
    });

    it('offers to build the history when it has not been started', () => {
      show({
        radar: null,
        history: history({ status: 'not_started', years_used: 0, baseline_ndvi: null }),
        terrain: null,
      });
      expect(screen.getByText('Not started')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Build history' })).toBeEnabled();
    });

    it('queues the build, shows "Queued", then refreshes the status', async () => {
      let buildBody: unknown = null;
      server.use(
        http.post('*/api/v1/history/build', async ({ request }) => {
          buildBody = await request.json();
          return HttpResponse.json({
            field_key: 'abc',
            status: 'queued',
            message: 'Queued. This takes a few minutes.',
          });
        }),
        http.post('*/api/v1/history/status', () =>
          HttpResponse.json({
            status: 'ready',
            field_key: 'abc',
            years_used: 3,
            observations: 7,
            window_days: 15,
            baseline_ndvi: 0.48,
            baseline_sd: 0.05,
            assumption: 'Same crop assumed.',
            reasons: [],
          }),
        ),
      );
      show({
        radar: null,
        history: history({ status: 'not_started', years_used: 0, baseline_ndvi: null }),
        terrain: null,
      });

      await userEvent.click(screen.getByRole('button', { name: 'Build history' }));
      await waitFor(() => {
        expect(screen.getByText('Queued')).toBeInTheDocument();
      });
      expect(screen.getByText('Queued. This takes a few minutes.')).toBeInTheDocument();
      expect(buildBody).toMatchObject({ farm_geojson: { type: 'FeatureCollection' } });
      expect(screen.queryByRole('button', { name: 'Build history' })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Check progress' }));
      await waitFor(() => {
        expect(screen.getByText('Ready')).toBeInTheDocument();
      });
      expect(screen.getByText(/3 earlier years/)).toBeInTheDocument();
      expect(screen.queryByText('Queued')).not.toBeInTheDocument();
    });

    it('shows a failed build as a message and keeps the button', async () => {
      server.use(
        http.post('*/api/v1/history/build', () =>
          HttpResponse.json({ detail: 'The history store is not reachable.' }, { status: 400 }),
        ),
      );
      show({
        radar: null,
        history: history({ status: 'not_started', years_used: 0 }),
        terrain: null,
      });
      await userEvent.click(screen.getByRole('button', { name: 'Build history' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The history store is not reachable.',
      );
      expect(screen.getByRole('button', { name: 'Build history' })).toBeEnabled();
    });

    it('shows the message when the server says the history cannot be built', async () => {
      server.use(
        http.post('*/api/v1/history/build', () =>
          HttpResponse.json({
            field_key: 'abc',
            status: 'unavailable',
            message: 'The history store is switched off.',
          }),
        ),
      );
      show({
        radar: null,
        history: history({ status: 'not_started', years_used: 0 }),
        terrain: null,
      });
      await userEvent.click(screen.getByRole('button', { name: 'Build history' }));
      expect(await screen.findByText('The history store is switched off.')).toBeInTheDocument();
      expect(screen.queryByText('Queued')).not.toBeInTheDocument();
    });

    it('cannot build without a field', () => {
      show({ radar: null, history: history({ status: 'not_started' }), terrain: null }, null);
      expect(screen.getByRole('button', { name: 'Build history' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });

    it('lets the user check progress while the history is being built', () => {
      show({ radar: null, history: history({ status: 'building' }), terrain: null });
      expect(screen.getByText('Being built')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Check progress' })).toBeInTheDocument();
    });

    it('explains when the anomaly is unavailable', () => {
      show({
        radar: null,
        history: history({ status: 'unavailable', reasons: ['Too few clear passes.'] }),
        terrain: null,
      });
      expect(screen.getByText(/could not be worked out/i)).toBeInTheDocument();
      expect(screen.getByText('Too few clear passes.')).toBeInTheDocument();
    });
  });
});

describe('AnalysisNotes layout', () => {
  it('shows the radar confidence as a word and a symbol, on the closed heading too', () => {
    show({ radar: { ...radar, confidence: 'normal' }, history: null, terrain: null });
    const heading = screen.getByRole('button', { name: /about these results/i });
    expect(heading).toHaveTextContent('Radar: normal confidence');
    // The chevron and the status symbol.
    expect(heading.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);
  });

  it('starts folded when radar confidence is normal, and open when it needs a look', () => {
    const { unmount } = show(
      { radar: { ...radar, confidence: 'normal' }, history: null, terrain: null },
      farm,
      false,
    );
    expect(screen.getByRole('button', { name: /about these results/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    unmount();
    show({ radar, history: null, terrain: null }); // low confidence
    expect(screen.getByRole('button', { name: /about these results/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('says in plain words what a low confidence means', () => {
    show({ radar, history: null, terrain: null });
    expect(screen.getByText('Use this reading with care.')).toBeInTheDocument();
  });

  it('flags a small field with a word and a symbol', () => {
    show({
      radar: null,
      history: null,
      terrain: {
        field_area_ha: 0.14,
        min_field_area_ha: 1,
        per_cell_available: false,
        dem_resolution_m: 30,
        source: 'x',
        note: null,
      },
    });
    expect(screen.getByText('Small field')).toBeInTheDocument();
  });
});
