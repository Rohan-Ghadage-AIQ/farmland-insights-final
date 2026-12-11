import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import '@/components/ui/test-support';
import type * as MapFeature from '@/features/map';
import type {
  DrawControlProps,
  ColourByControlProps,
  GridOverlayProps,
  MapActions,
  MapViewProps,
} from '@/features/map';
import type * as AnalysisSetupFeature from '@/features/analysis-setup';
import { paletteStore } from '@/features/map';
import type { FarmAnalysisResponse } from '@/domain';
import { useWorkspace } from './WorkspaceContext';
import { makeCell } from '@/features/results/test-support';
import { session } from '@/lib/session';
import { server } from '@/test/msw/server';
import {
  analysisBody,
  fakeMapActions,
  fillAndSubmit,
  renderInWorkspaceWithTheme,
  RunControls,
  sampleFarm,
  signInTestUser,
} from './test-support';
import { MapSlot } from './MapSlot';

type ImageLayerResponse = NonNullable<FarmAnalysisResponse['layers']>[number];

let lastMapViewProps: MapViewProps | null = null;
let lastDrawControlProps: DrawControlProps | null = null;
let lastGridOverlayProps: GridOverlayProps | null = null;
let lastColourByProps: ColourByControlProps | null = null;
const unproject = vi.fn(({ x, y }: { x: number; y: number }): [number, number] => [x, y]);
const actions: MapActions = fakeMapActions({ unproject });

vi.mock('@/features/map', async (importOriginal) => {
  const actual = await importOriginal<typeof MapFeature>();
  return {
    ...actual,
    MapViewLazy: (props: MapViewProps) => {
      lastMapViewProps = props;
      return (
        <div data-testid="map-view">
          {props.toolbar}
          {props.legendSlot}
          {props.children}
        </div>
      );
    },
    DrawControlLazy: (props: DrawControlProps) => {
      lastDrawControlProps = props;
      return <div data-testid="draw-control" />;
    },
    GridOverlay: (props: GridOverlayProps) => {
      lastGridOverlayProps = props;
      return <div data-testid="grid-overlay" />;
    },
    ColourByControl: (props: ColourByControlProps) => {
      lastColourByProps = props;
      return <div data-testid="colour-by" />;
    },
    HoverTooltip: () => <div data-testid="hover-tooltip" />,
    useMapActions: () => actions,
  };
});

vi.mock('@/features/analysis-setup', async (importOriginal) => {
  const actual = await importOriginal<typeof AnalysisSetupFeature>();
  return {
    ...actual,
    RunningOverlay: () => <div data-testid="running-overlay" />,
  };
});

function HoverProbe() {
  const { hover } = useWorkspace();
  return (
    <span data-testid="hover">{hover === null ? 'no-hover' : `cell:${String(hover.id)}`}</span>
  );
}

function MapActionsProbe() {
  const { mapActions } = useWorkspace();
  return <span data-testid="probe-actions">{mapActions === null ? 'none' : 'present'}</span>;
}

/** Shows a saved run, which gives the workspace a result (and the farm) without calling the API. */
function OpenSavedRun({ layers }: { readonly layers?: ImageLayerResponse[] } = {}) {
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
        features: [
          makeCell('7', { metrics: { ndvi: 0.31 }, cpi: { Structural: 0.3 } }),
          makeCell('8', { metrics: { ndvi: 0.6 }, cpi: { Structural: 0.7 } }),
        ],
        ...(layers === undefined ? {} : { layers }),
      },
    });
  }, [openHistoryEntry, layers]);
  return null;
}

function SetFarmOnMount() {
  const { setFarm } = useWorkspace();
  useEffect(() => {
    setFarm(sampleFarm());
  }, [setFarm]);
  return null;
}

describe('MapSlot', () => {
  it('fits the map to no bounds until a farm exists', () => {
    renderInWorkspaceWithTheme(<MapSlot />);
    expect(lastMapViewProps?.fieldBounds).toBeNull();
  });

  it("fits the map to the farm's bounding box once one exists", () => {
    renderInWorkspaceWithTheme(
      <>
        <SetFarmOnMount />
        <MapSlot />
      </>,
    );
    expect(lastMapViewProps?.fieldBounds).not.toBeNull();
    expect(lastMapViewProps?.fieldBounds).toHaveLength(4);
  });

  it('forwards the shared farm and locked state to the draw control', () => {
    renderInWorkspaceWithTheme(<MapSlot />);
    expect(lastDrawControlProps?.value).toBeNull();
    expect(lastDrawControlProps?.disabled).toBe(false);
  });

  it('ignores a null drawing (an in-progress edit), never clearing the shared farm', () => {
    renderInWorkspaceWithTheme(
      <>
        <SetFarmOnMount />
        <MapSlot />
      </>,
    );
    act(() => {
      lastDrawControlProps?.onChange?.(null);
    });
    // The farm is unchanged: still non-null, so the map still has bounds.
    expect(lastMapViewProps?.fieldBounds).not.toBeNull();
  });

  it('shares the hover state set by the grid overlay with the rest of the workspace', () => {
    renderInWorkspaceWithTheme(
      <>
        <MapSlot />
        <HoverProbe />
      </>,
    );
    expect(screen.getByTestId('hover')).toHaveTextContent('no-hover');

    act(() => {
      lastGridOverlayProps?.onHover?.({
        id: '7',
        point: { x: 1, y: 2 },
        cell: { gridId: '7', value: null, noData: true },
      });
    });

    expect(screen.getByTestId('hover')).toHaveTextContent('cell:7');
  });

  it("shares the layer switcher's change with the rest of the workspace", () => {
    renderInWorkspaceWithTheme(<MapSlot />);
    expect(lastColourByProps?.value).toEqual({ kind: 'cpi', cluster: 'Structural' });

    act(() => {
      lastColourByProps?.onChange({ kind: 'cpi', cluster: 'Chlorophyll' });
    });

    expect(lastColourByProps?.value).toEqual({ kind: 'cpi', cluster: 'Chlorophyll' });
  });

  it('pushes the map actions bridge actions up into the shared workspace context', () => {
    renderInWorkspaceWithTheme(
      <>
        <MapSlot />
        <MapActionsProbe />
      </>,
    );
    expect(screen.getByTestId('probe-actions')).toHaveTextContent('present');
  });

  it('hands the colour control the legend, with the ends labelled in words', () => {
    renderInWorkspaceWithTheme(<MapSlot />);
    expect(lastColourByProps?.legend.lowLabel).toBe('Needs attention');
    expect(lastColourByProps?.legend.highLabel).toBe('Healthy');
  });

  describe('empty map prompts', () => {
    it('invites the user to draw a field or load the sample when there is no field', () => {
      renderInWorkspaceWithTheme(<MapSlot />);
      expect(screen.getByTestId('map-prompt')).toHaveTextContent(
        'Draw your field, or load the sample field.',
      );
    });

    it('asks for the rest of the setup when there is a field but the setup is incomplete', () => {
      renderInWorkspaceWithTheme(
        <>
          <SetFarmOnMount />
          <MapSlot />
        </>,
      );
      expect(screen.getByTestId('map-prompt')).toHaveTextContent(
        'Your field is ready. Finish the setup steps, then press Analyze.',
      );
    });

    it('says everything is set once the field and every setup step are complete', async () => {
      const user = userEvent.setup();
      renderInWorkspaceWithTheme(
        <>
          <RunControls />
          <MapSlot />
        </>,
      );
      await user.click(screen.getByRole('button', { name: 'Fill form' }));
      await waitFor(() => {
        expect(screen.getByTestId('map-prompt')).toHaveTextContent(
          'Everything is set. Press Analyze to see your results.',
        );
      });
    });

    it('is a quiet note that never takes pointer events from the map', () => {
      renderInWorkspaceWithTheme(<MapSlot />);
      expect(screen.getByTestId('map-prompt')).toHaveClass('pointer-events-none');
    });

    it('sits in the legend stack of the map, above the colour key, clear of the controls', () => {
      renderInWorkspaceWithTheme(<MapSlot />);
      const prompt = screen.getByTestId('map-prompt');
      const colourBy = screen.getByTestId('colour-by');
      expect(prompt.parentElement).toBe(colourBy.parentElement);
      expect(
        prompt.compareDocumentPosition(colourBy) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('goes away once there is a result', () => {
      renderInWorkspaceWithTheme(
        <>
          <OpenSavedRun />
          <MapSlot />
        </>,
      );
      expect(screen.queryByTestId('map-prompt')).not.toBeInTheDocument();
    });

    it('is not shown while an analysis is running', async () => {
      signInTestUser();
      server.use(http.post('*/api/v1/analyze', () => delay('infinite')));
      const user = userEvent.setup();
      renderInWorkspaceWithTheme(
        <>
          <RunControls />
          <MapSlot />
        </>,
      );
      await fillAndSubmit(user);
      await waitFor(() => {
        expect(screen.getByTestId('running-overlay')).toBeInTheDocument();
      });
      expect(screen.queryByTestId('map-prompt')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel run' }));
      session.signOut();
    });
  });

  describe('after a cancelled or failed run', () => {
    /** The first run succeeds; the second one hangs until cancelled, or fails. */
    async function runThenRunAgain(second: 'hang' | 'fail') {
      signInTestUser();
      let calls = 0;
      server.use(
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
          <MapSlot />
        </>,
      );
      await fillAndSubmit(user);
      await waitFor(() => {
        expect(lastGridOverlayProps?.response?.features).toHaveLength(2);
      });
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      return user;
    }

    it('keeps the previous grid on the map, and no hint, when the new run is cancelled', async () => {
      const user = await runThenRunAgain('hang');
      await waitFor(() => {
        expect(screen.getByTestId('flow-status')).toHaveTextContent('running');
      });
      await user.click(screen.getByRole('button', { name: 'Cancel run' }));
      await waitFor(() => {
        expect(screen.getByTestId('flow-status')).toHaveTextContent('cancelled');
      });
      expect(lastGridOverlayProps?.response?.features).toHaveLength(2);
      expect(screen.queryByTestId('map-prompt')).not.toBeInTheDocument();
      session.signOut();
    });

    it('keeps the previous grid on the map when the new run fails', async () => {
      await runThenRunAgain('fail');
      await waitFor(() => {
        expect(screen.getByTestId('flow-status')).toHaveTextContent('error');
      });
      expect(lastGridOverlayProps?.response?.features).toHaveLength(2);
      expect(screen.queryByTestId('map-prompt')).not.toBeInTheDocument();
      session.signOut();
    });

    it('shows the hint again if the very first run is cancelled (nothing to keep)', async () => {
      signInTestUser();
      server.use(http.post('*/api/v1/analyze', () => delay('infinite')));
      const user = userEvent.setup();
      renderInWorkspaceWithTheme(
        <>
          <RunControls />
          <MapSlot />
        </>,
      );
      await fillAndSubmit(user);
      await waitFor(() => {
        expect(screen.getByTestId('flow-status')).toHaveTextContent('running');
      });
      await user.click(screen.getByRole('button', { name: 'Cancel run' }));
      await waitFor(() => {
        expect(screen.getByTestId('flow-status')).toHaveTextContent('cancelled');
      });
      expect(lastGridOverlayProps?.response).toBeNull();
      expect(screen.getByTestId('map-prompt')).toHaveTextContent(/press Analyze/i);
      session.signOut();
    });
  });

  it('shows no running overlay while idle', () => {
    renderInWorkspaceWithTheme(<MapSlot />);
    expect(screen.queryByTestId('running-overlay')).not.toBeInTheDocument();
  });

  describe('picture layers and palette', () => {
    const rgb: ImageLayerResponse = {
      id: 'rgb',
      date: '2026-11-24',
      bounds: [74.5, 17.4, 74.6, 17.5],
      width: 10,
      height: 10,
      png_base64: 'AAAA',
    };

    it('gives the map no pictures before an analysis exists', () => {
      renderInWorkspaceWithTheme(<MapSlot />);
      expect(lastMapViewProps?.pictureLayers).toBeUndefined();
    });

    it("hands the result's picture layers to the map", () => {
      const layers = [rgb];
      renderInWorkspaceWithTheme(
        <>
          <OpenSavedRun layers={layers} />
          <MapSlot />
        </>,
      );
      expect(lastMapViewProps?.pictureLayers).toEqual(layers);
    });

    it('colours the grid with the standard palette by default', () => {
      paletteStore.set('standard');
      renderInWorkspaceWithTheme(<MapSlot />);
      expect(lastGridOverlayProps?.paletteMode).toBe('standard');
    });

    it('follows the colour-blind switch', () => {
      paletteStore.set('standard');
      renderInWorkspaceWithTheme(<MapSlot />);
      act(() => {
        paletteStore.set('colourblind');
      });
      expect(lastGridOverlayProps?.paletteMode).toBe('colourblind');
      act(() => {
        paletteStore.set('standard');
      });
    });
  });

  describe('cell details popup', () => {
    const mountWithResult = () =>
      renderInWorkspaceWithTheme(
        <>
          <OpenSavedRun />
          <MapSlot />
        </>,
      );

    it('opens beside the clicked cell, showing its details', () => {
      mountWithResult();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      act(() => {
        lastGridOverlayProps?.onSelect?.('7', { x: 120, y: 80 });
      });

      const dialog = screen.getByRole('dialog', { name: 'Details for cell 7' });
      expect(dialog).toHaveTextContent('Bad');
      expect(unproject).toHaveBeenCalledWith({ x: 120, y: 80 });
    });

    it('moves to another cell when a different one is clicked', () => {
      mountWithResult();
      act(() => {
        lastGridOverlayProps?.onSelect?.('7', { x: 1, y: 1 });
      });
      act(() => {
        lastGridOverlayProps?.onSelect?.('8', { x: 2, y: 2 });
      });
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      expect(screen.getByRole('dialog', { name: 'Details for cell 8' })).toBeInTheDocument();
    });

    it('closes from its close button and clears the selection', () => {
      mountWithResult();
      act(() => {
        lastGridOverlayProps?.onSelect?.('7', { x: 1, y: 1 });
      });
      act(() => {
        screen.getByRole('button', { name: 'Close cell details' }).click();
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(lastGridOverlayProps?.selectedId).toBeNull();
    });

    it('does not open for a cell that is not in the result', () => {
      mountWithResult();
      act(() => {
        lastGridOverlayProps?.onSelect?.('999', { x: 1, y: 1 });
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
