import { Suspense, useEffect, useState } from 'react';
import { farmBbox, getMetric, gridIdOf } from '@/domain';
import { RunningOverlay } from '@/features/analysis-setup';
import {
  buildLegendModel,
  COLOUR_PICKER_OPEN_FROM,
  COLOUR_PICKER_OPEN_MIN_HEIGHT,
  ColourByControl,
  DrawControlLazy,
  getClusterOptions,
  getEmptyLayerModel,
  getLayerModel,
  getMetricOptions,
  GridOverlay,
  HoverTooltip,
  MapViewLazy,
  startsOpen,
  toLayerSpec,
  useMapActions,
  usePaletteMode,
  type LngLat,
} from '@/features/map';
import { SpinnerIcon } from '@/components/ui';
import { useTheme } from '../theme';
import { CellPopup } from './CellPopup';
import { buildHoverRows, buildLegendInput } from './layer-display';
import { useWorkspace } from './WorkspaceContext';

/** Shown while the map code downloads. */
function MapFallback() {
  return (
    <div
      role="status"
      className="bg-surface-muted text-fg-muted flex h-full w-full items-center justify-center gap-2 p-6 text-sm"
    >
      <SpinnerIcon />
      Loading map…
    </div>
  );
}

/** Where an empty map's user is: no field yet, a field with unfinished setup, or ready to run. */
type PromptStage = 'no-field' | 'incomplete' | 'ready';

const PROMPT_TEXT: Record<PromptStage, string> = {
  'no-field': 'Draw your field, or load the sample field.',
  incomplete: 'Your field is ready. Finish the setup steps, then press Analyze.',
  ready: 'Everything is set. Press Analyze to see your results.',
};

/**
 * A quiet hint on an empty map. It is rendered inside the map's bottom-left stack (through
 * `legendSlot`), directly above the colour key, so it can never sit on top of the drawing tools,
 * the zoom and layer controls at the top, the colour key itself or the map attribution: the map
 * lays that stack out and keeps it clear of them. It never takes pointer events from the map, and
 * on a narrow map it wraps inside a gutter rather than running off the edge.
 */
function MapPrompt({ stage }: { readonly stage: PromptStage }) {
  return (
    <p
      role="status"
      data-testid="map-prompt"
      className="bg-surface/90 text-fg border-border rounded-panel pointer-events-none max-w-[min(20rem,calc(100cqw-1.5rem))] border px-3 py-2 text-sm shadow-float"
    >
      {PROMPT_TEXT[stage]}
    </p>
  );
}

/**
 * Renders nothing: lives inside `<MapView>` only to push its `useMapActions()` up into the
 * workspace context, so the inspector slot (a sibling, outside the map's React context) can
 * export a PNG (see ARCHITECTURE.md: results and map are sibling AppShell slots).
 */
function MapActionsBridge() {
  const actions = useMapActions();
  const { setMapActions } = useWorkspace();
  useEffect(() => {
    setMapActions(actions);
    return () => {
      setMapActions(null);
    };
  }, [actions, setMapActions]);
  return null;
}

/**
 * The map slot (spec 3.2-3.4): the basemap and farm/grid overlay, drawing, the layer switcher and
 * legend, the hover tooltip, and the non-blocking running overlay. Code-split through
 * `MapViewLazy`/`DrawControlLazy` so MapLibre and Terra Draw stay out of the initial bundle.
 */
export function MapSlot() {
  const { theme } = useTheme();
  const {
    farm,
    setFarm,
    flow,
    response: sharedResponse,
    selection,
    layer,
    setLayer,
    hover,
    setHover,
    mapActions,
  } = useWorkspace();
  // The cell whose details popup is open, and where on the map it was clicked.
  const [popup, setPopup] = useState<{ readonly id: string; readonly lngLat: LngLat } | null>(null);
  const [paletteMode] = usePaletteMode();
  const locked = flow.state.status === 'running';
  // `undefined` (no result yet, or no `<MapView>`-less fallback needed) reads as `null` here:
  // `GridOverlay` and `getLayerModel` use `null` for "nothing to show".
  const response = sharedResponse ?? null;

  const clusters = getClusterOptions();
  const metrics = getMetricOptions();
  const layerSpec = toLayerSpec(layer, clusters);
  const layerModel =
    response === null
      ? getEmptyLayerModel(theme, paletteMode)
      : getLayerModel(response, layerSpec, theme, paletteMode);
  const activeCluster = layer.kind === 'cpi' ? layer.cluster : getMetric(layer.metric).cluster;
  const legendModel = buildLegendModel(buildLegendInput(layerSpec, layerModel, theme, paletteMode));
  const bounds = farm === null ? null : farmBbox(farm);
  // The popup only shows while its cell is still the selected one (closing it, or selecting
  // elsewhere, hides it), and only for a cell that exists in the result on screen.
  const popupCell =
    popup !== null && selection.selectedId === popup.id && response !== null
      ? response.features.find((cell) => String(gridIdOf(cell)) === popup.id)
      : undefined;

  return (
    <div className="relative h-full w-full">
      <Suspense fallback={<MapFallback />}>
        <MapViewLazy
          theme={theme}
          fieldBounds={bounds}
          {...(response?.layers === undefined ? {} : { pictureLayers: response.layers })}
          toolbar={
            <Suspense fallback={null}>
              <DrawControlLazy
                inline
                value={farm}
                onChange={(next) => {
                  if (next !== null) setFarm(next);
                }}
                disabled={locked}
              />
            </Suspense>
          }
          legendSlot={
            <>
              {/* Only on an empty map: never while results are showing (including the kept ones
                  after a cancel or a failed run) and never while a run is in progress. */}
              {locked || response !== null ? null : (
                <MapPrompt
                  stage={farm === null ? 'no-field' : flow.canSubmit ? 'ready' : 'incomplete'}
                />
              )}
              <ColourByControl
                clusters={clusters}
                metrics={metrics}
                value={layer}
                onChange={setLayer}
                legend={legendModel}
                defaultOpen={startsOpen(COLOUR_PICKER_OPEN_FROM, COLOUR_PICKER_OPEN_MIN_HEIGHT)}
              />
            </>
          }
        >
          <MapActionsBridge />
          <GridOverlay
            response={response}
            layer={layerSpec}
            theme={theme}
            paletteMode={paletteMode}
            farm={farm}
            selectedId={selection.selectedId}
            highlightIds={selection.highlightIds}
            onHover={setHover}
            onSelect={(id, point) => {
              selection.select(String(id));
              if (mapActions !== null) {
                setPopup({ id: String(id), lngLat: mapActions.unproject(point) });
              }
            }}
          />
          {popup === null || popupCell === undefined ? null : (
            <CellPopup
              cell={popupCell}
              lngLat={popup.lngLat}
              activeCluster={activeCluster}
              onClose={() => {
                selection.select(null);
              }}
            />
          )}
          {hover === null || (popupCell !== undefined && String(hover.id) === popup?.id) ? null : (
            <HoverTooltip
              point={hover.point}
              container={null}
              {...buildHoverRows({ layer: layerSpec, gridId: hover.id, cellValue: hover.cell })}
            />
          )}
        </MapViewLazy>
      </Suspense>

      {flow.state.status === 'running' ? (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
          <div className="pointer-events-auto">
            <RunningOverlay startedAt={flow.state.startedAt} onCancel={flow.cancel} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
