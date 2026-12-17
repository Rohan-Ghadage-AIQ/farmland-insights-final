/**
 * Shared render helpers and fakes for the workspace composition layer's component tests
 * (WorkspaceContext, SetupSlot, MapSlot, InspectorSlot). Import this module only from
 * `*.test.ts(x)` files, never from app code.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, type RenderResult } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { expect, vi } from 'vitest';
import { session } from '@/lib/session';
import type { FarmFeatureCollection } from '@/domain';
import type { MapActions } from '@/features/map';
import { createThemeStorage, ThemeProvider } from '../theme';
import { createMemoryStorage } from '../test-utils';
import { useWorkspace, WorkspaceProvider, type WorkspaceProviderProps } from './WorkspaceContext';

type ProviderOptions = Omit<WorkspaceProviderProps, 'children'>;

/** A fresh QueryClient per test: `useAnalysisFlow` needs a provider, with no retries. */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
}

/** A small, valid field boundary, well under the grid-size warning thresholds. */
export function sampleFarm(): FarmFeatureCollection {
  const d = 0.001;
  const x = 77;
  const y = 28;
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [x, y],
              [x + d, y],
              [x + d, y + d],
              [x, y + d],
              [x, y],
            ],
          ],
        },
        properties: {},
      },
    ],
  };
}

/** Every `MapActions` method as a `vi.fn()`, so tests can assert on calls without a real map. */
export function fakeMapActions(overrides: Partial<MapActions> = {}): MapActions {
  return {
    fitBounds: vi.fn(),
    setData: vi.fn(() => true),
    setFeatureState: vi.fn(),
    removeFeatureState: vi.fn(),
    clearFeatureState: vi.fn(),
    setPaint: vi.fn(),
    resize: vi.fn(),
    flyTo: vi.fn(),
    project: vi.fn(([lng, lat]: [number, number]) => ({ x: lng, y: lat })),
    unproject: vi.fn(({ x, y }: { x: number; y: number }): [number, number] => [x, y]),
    onMove: vi.fn(() => () => undefined),
    exportPng: vi.fn(() => 'data:image/png;base64,fake'),
    capturePng: vi.fn(() => Promise.resolve('data:image/png;base64,fake')),
    installOverlay: vi.fn(() => false),
    onStyleReady: vi.fn(() => () => undefined),
    hasImageLayer: vi.fn(() => false),
    addImageLayer: vi.fn(),
    removeImageLayer: vi.fn(),
    onLayerEvent: vi.fn(() => () => undefined),
    ...overrides,
  };
}

/** Renders `ui` inside a real `WorkspaceProvider`, with only the query client it needs. */
export function renderInWorkspace(
  ui: ReactNode,
  client: QueryClient = createTestQueryClient(),
  providerOptions: ProviderOptions = {},
): RenderResult {
  return render(
    <QueryClientProvider client={client}>
      <WorkspaceProvider {...providerOptions}>{ui}</WorkspaceProvider>
    </QueryClientProvider>,
  );
}

/** As `renderInWorkspace`, plus an isolated `ThemeProvider` for slots (e.g. `MapSlot`) using it. */
export function renderInWorkspaceWithTheme(
  ui: ReactNode,
  client: QueryClient = createTestQueryClient(),
): RenderResult {
  const storage = createThemeStorage(() => createMemoryStorage());
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider storage={storage}>
        <WorkspaceProvider>{ui}</WorkspaceProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

/** A valid `/analyze` body with `cellCount` cells, echoing the pass so the run is not rejected. */
export function analysisBody(cellCount = 2) {
  return {
    type: 'FeatureCollection',
    features: Array.from({ length: cellCount }, (_, index) => ({
      type: 'Feature',
      id: index,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
      properties: {
        grid_id: index,
        raw_metrics: { ndvi: 0.5 },
        cpi_scores: {
          Structural: 0.5,
          Chlorophyll: 0.5,
          Water_Drought: 0.5,
          Environmental: 0.5,
          Agro_Meteo: 0.5,
        },
        advisories: {},
      },
    })),
    imagery: { image_date: '2026-01-01', optical_date: '2026-01-01', radar_date: null },
  };
}

/** Signs a test user in, so `/analyze` requests carry a token. Pair with `session.signOut()`. */
export function signInTestUser(): void {
  session.setSession({
    user_id: 'u_1',
    email: 'farmer@example.com',
    access_token: 'tok-abc',
    expires_in_minutes: 480,
  });
}

/**
 * Three buttons that drive the real analysis flow from a test: "Fill form" (field plus every setup
 * step), "Submit" and "Cancel run". Also shows the flow's status as text in `data-testid="flow-status"`.
 */
export function RunControls() {
  const { flow, setFarm } = useWorkspace();
  return (
    <div>
      <span data-testid="flow-status">{flow.state.status}</span>
      <span data-testid="can-submit">{flow.canSubmit ? 'yes' : 'no'}</span>
      <button
        type="button"
        onClick={() => {
          setFarm(sampleFarm());
          flow.form.setValue('crop', 'Wheat', { shouldValidate: true });
          flow.form.setValue('startDate', '2026-10-01', { shouldValidate: true });
          flow.form.setValue('endDate', '2026-10-30', { shouldValidate: true });
          flow.form.setValue('gridSize', 50, { shouldValidate: true });
        }}
      >
        Fill form
      </button>
      <button
        type="button"
        onClick={() => {
          void flow.submit();
        }}
      >
        Submit
      </button>
      <button type="button" onClick={flow.cancel}>
        Cancel run
      </button>
    </div>
  );
}

/** Fills the form through `RunControls`, waits until it is valid, and presses Submit. */
export async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Fill form' }));
  await waitFor(() => {
    expect(screen.getByTestId('can-submit')).toHaveTextContent('yes');
  });
  await user.click(screen.getByRole('button', { name: 'Submit' }));
}
