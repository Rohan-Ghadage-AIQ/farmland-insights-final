import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import '@/components/ui/test-support';
import type * as ResultsFeature from '@/features/results';
import type { ResultsPanelProps } from '@/features/results';
import { paletteStore } from '@/features/map';
import { sampleForecast } from '@/features/forecast/test-support';
import { makeCell } from '@/features/results/test-support';
import { server } from '@/test/msw/server';
import { useWorkspace } from './WorkspaceContext';
import { session } from '@/lib/session';
import {
  analysisBody,
  fakeMapActions,
  fillAndSubmit,
  renderInWorkspaceWithTheme,
  RunControls,
  sampleFarm,
  signInTestUser,
} from './test-support';
import { InspectorSlot } from './InspectorSlot';

let lastProps: ResultsPanelProps | null = null;

vi.mock('@/features/results', async (importOriginal) => {
  const actual = await importOriginal<typeof ResultsFeature>();
  return {
    ...actual,
    ResultsPanel: (props: ResultsPanelProps) => {
      lastProps = props;
      return <div data-testid="results-panel">{props.status}</div>;
    },
  };
});

describe('InspectorSlot', () => {
  it('shows "idle" before any analysis has been submitted', () => {
    renderInWorkspaceWithTheme(<InspectorSlot />);
    expect(lastProps?.status).toBe('idle');
    expect(lastProps?.response).toBeUndefined();
    expect(lastProps?.stale).toBe(false);
  });

  it('has a History button that says whether its dialog is open', async () => {
    renderInWorkspaceWithTheme(<InspectorSlot />);
    const button = screen.getByRole('button', { name: 'History' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'Session history' })).toBeInTheDocument();
  });

  it('passes the shared cells and selection through to ResultsPanel', () => {
    renderInWorkspaceWithTheme(<InspectorSlot />);
    expect(lastProps?.cells).toEqual([]);
    expect(lastProps?.selection).toBeDefined();
  });

  it('has no exportMapPng until the map slot has supplied actions', () => {
    renderInWorkspaceWithTheme(<InspectorSlot />);
    expect(lastProps?.exportMapPng).toBeUndefined();
  });

  it('offers exportMapPng, bound to the shared map actions, once the map slot supplies them', () => {
    // A standalone spy, not read back off `actions` (an interface-typed object): reading a
    // method off it would trip `@typescript-eslint/unbound-method`, same as `InspectorSlot`'s
    // own `exportMapPng` wrapper exists to avoid.
    const exportPng = vi.fn(() => 'data:image/png;base64,fake');
    const actions = fakeMapActions({ exportPng });

    function InstallMapActions() {
      const { setMapActions } = useWorkspace();
      useEffect(() => {
        setMapActions(actions);
      }, [setMapActions]);
      return null;
    }

    renderInWorkspaceWithTheme(
      <>
        <InstallMapActions />
        <InspectorSlot />
      </>,
    );

    expect(lastProps?.exportMapPng).toBeInstanceOf(Function);
    lastProps?.exportMapPng?.();
    expect(exportPng).toHaveBeenCalledTimes(1);
  });

  describe('forecast, notes and report extras', () => {
    function OpenSavedRun({ withNotes = false }: { readonly withNotes?: boolean }) {
      const { openHistoryEntry } = useWorkspace();
      useEffect(() => {
        openHistoryEntry({
          id: 'run-1',
          savedAt: 1,
          request: {
            farm_geojson: sampleFarm(),
            start_date: '2024-01-01',
            end_date: '2024-01-07',
            crop_category: 'cereals_c3_temperate',
            grid_size: 50,
            include_crop_type: true,
          },
          response: {
            type: 'FeatureCollection',
            features: [makeCell('7', { metrics: { ndvi: 0.31 } })],
            ...(withNotes
              ? {
                  radar: {
                    date: '2024-01-05',
                    orbit: 12,
                    reference_passes: 25,
                    reference_months: 24,
                    confidence: 'normal' as const,
                  },
                }
              : {}),
          },
        });
      }, [openHistoryEntry, withNotes]);
      return null;
    }

    it('asks for a field in the forecast panel until there is one', () => {
      renderInWorkspaceWithTheme(<InspectorSlot />);
      expect(screen.getByRole('heading', { name: 'Weather forecast' })).toBeInTheDocument();
      expect(screen.getByText('No field yet')).toBeInTheDocument();
    });

    it('loads and shows the forecast once a field exists, without needing an analysis', async () => {
      server.use(http.post('*/api/v1/forecast', () => HttpResponse.json(sampleForecast())));
      function SetFarm() {
        const { setFarm } = useWorkspace();
        useEffect(() => {
          setFarm(sampleFarm());
        }, [setFarm]);
        return null;
      }
      renderInWorkspaceWithTheme(
        <>
          <SetFarm />
          <InspectorSlot />
        </>,
      );
      const strip = await screen.findByRole('group', { name: 'Next 7 days' });
      expect(within(strip).getAllByRole('listitem')).toHaveLength(7);
      expect(screen.getByRole('list', { name: 'Forecast advice' })).toBeInTheDocument();
      expect(lastProps?.status).toBe('idle');
    });

    it('shows a forecast failure as a message and leaves the results alone', async () => {
      server.use(
        http.post('*/api/v1/forecast', () =>
          HttpResponse.json({ detail: 'No weather service today.' }, { status: 400 }),
        ),
      );
      function SetFarm() {
        const { setFarm } = useWorkspace();
        useEffect(() => {
          setFarm(sampleFarm());
        }, [setFarm]);
        return null;
      }
      renderInWorkspaceWithTheme(
        <>
          <SetFarm />
          <InspectorSlot />
        </>,
      );
      expect(await screen.findByText('No weather service today.')).toBeInTheDocument();
      expect(screen.getByTestId('results-panel')).toBeInTheDocument();
    });

    it('shows no analysis notes before a result exists', () => {
      renderInWorkspaceWithTheme(<InspectorSlot />);
      expect(
        screen.queryByRole('heading', { name: 'About these results' }),
      ).not.toBeInTheDocument();
    });

    it('shows the radar note from the result on screen', async () => {
      server.use(http.post('*/api/v1/forecast', () => HttpResponse.json(sampleForecast())));
      renderInWorkspaceWithTheme(
        <>
          <OpenSavedRun withNotes />
          <InspectorSlot />
        </>,
      );
      await userEvent.click(await screen.findByRole('button', { name: /about these results/i }));
      const note = await screen.findByRole('region', { name: 'Radar soil moisture' });
      expect(note).toHaveTextContent('orbit 12');
      await waitFor(() => {
        expect(screen.getByRole('group', { name: 'Next 7 days' })).toBeInTheDocument();
      });
    });

    it('passes the forecast and the colour scheme on for the report export', async () => {
      paletteStore.set('colourblind');
      server.use(http.post('*/api/v1/forecast', () => HttpResponse.json(sampleForecast())));
      renderInWorkspaceWithTheme(
        <>
          <OpenSavedRun />
          <InspectorSlot />
        </>,
      );
      await screen.findByRole('group', { name: 'Next 7 days' });
      // ResultsPanel forwards these to ExportControls' optional `forecast` and `paletteMode` props.
      const extras = lastProps as unknown as { forecast: unknown; paletteMode: unknown };
      expect(extras.paletteMode).toBe('colourblind');
      expect(extras.forecast).toMatchObject({ timezone: 'Asia/Kolkata' });
      paletteStore.set('standard');
    });

    it('passes no forecast and the standard palette before anything loaded', () => {
      paletteStore.set('standard');
      renderInWorkspaceWithTheme(<InspectorSlot />);
      const extras = lastProps as unknown as { forecast: unknown; paletteMode: unknown };
      expect(extras.forecast).toBeNull();
      expect(extras.paletteMode).toBe('standard');
    });
  });

  describe('a second run that does not produce results', () => {
    /** Runs once to success, then runs again; `second` decides how that second run ends. */
    async function runThenRunAgain(second: 'hang' | 'fail') {
      signInTestUser();
      let calls = 0;
      server.use(
        http.post('*/api/v1/forecast', () => HttpResponse.json(sampleForecast())),
        http.post('*/api/v1/analyze', () => {
          calls += 1;
          if (calls === 1) return HttpResponse.json(analysisBody(2));
          return second === 'hang'
            ? delay('infinite')
            : HttpResponse.json({ detail: 'boom' }, { status: 500 });
        }),
      );
      const user = userEvent.setup();
      renderInWorkspaceWithTheme(
        <>
          <RunControls />
          <InspectorSlot />
        </>,
      );
      await fillAndSubmit(user);
      await waitFor(() => {
        expect(lastProps?.status).toBe('success');
      });
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      return user;
    }

    it('shows a cancel as a calm return to the previous results, never as an error', async () => {
      const user = await runThenRunAgain('hang');
      await waitFor(() => {
        expect(lastProps?.status).toBe('loading');
      });
      await user.click(screen.getByRole('button', { name: 'Cancel run' }));
      await waitFor(() => {
        expect(screen.getByTestId('flow-status')).toHaveTextContent('cancelled');
      });
      expect(lastProps?.status).toBe('success');
      expect(lastProps?.error).toBeUndefined();
      expect(lastProps?.onRetry).toBeUndefined();
      expect(lastProps?.cells).toHaveLength(2);
      expect(lastProps?.response).toBeDefined();
      session.signOut();
    });

    it('keeps reporting a real failure as an error, with the previous results below it', async () => {
      await runThenRunAgain('fail');
      await waitFor(() => {
        expect(lastProps?.status).toBe('error');
      });
      expect(lastProps?.error?.title).toBe('The analysis did not finish');
      expect(lastProps?.onRetry).toBeInstanceOf(Function);
      expect(lastProps?.cells).toHaveLength(2);
      session.signOut();
    });

    it('stays idle (no error) when the very first run is cancelled', async () => {
      signInTestUser();
      server.use(
        http.post('*/api/v1/forecast', () => HttpResponse.json(sampleForecast())),
        http.post('*/api/v1/analyze', () => delay('infinite')),
      );
      const user = userEvent.setup();
      renderInWorkspaceWithTheme(
        <>
          <RunControls />
          <InspectorSlot />
        </>,
      );
      await fillAndSubmit(user);
      await waitFor(() => {
        expect(lastProps?.status).toBe('loading');
      });
      await user.click(screen.getByRole('button', { name: 'Cancel run' }));
      await waitFor(() => {
        expect(screen.getByTestId('flow-status')).toHaveTextContent('cancelled');
      });
      expect(lastProps?.status).toBe('idle');
      expect(lastProps?.error).toBeUndefined();
      session.signOut();
    });
  });
});
