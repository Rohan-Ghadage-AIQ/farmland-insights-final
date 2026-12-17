import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import { SpinnerIcon } from '@/components/ui';
import { env } from '@/lib/env';
import {
  availableBasemaps,
  resolveBasemapStyle,
  type BasemapConfig,
  type BasemapKind,
} from './basemap';
import { CoordinatePin } from './CoordinatePin';
import { CoordinateSearch } from './CoordinateSearch';
import type { Coordinates } from './coordinates';
import { LayerPanel } from './LayerPanel';
import { LayerVisibilitySync } from './LayerVisibilitySync';
import { DEFAULT_LAYER_STATE, type MapLayerState } from './layer-visibility';
import { MapContext } from './map-context';
import { createMapController } from './map-controller';
import { usePaletteMode } from './palette-store';
import { LAYER_PANEL_OPEN_FROM, LAYER_PANEL_OPEN_MIN_HEIGHT, startsOpen } from './panel-defaults';
import { PictureLegend } from './PictureLegend';
import { PictureOverlay } from './PictureOverlay';
import { PictureStatus } from './PictureStatus';
import {
  NO_PICTURES_VISIBLE,
  PICTURE_LABELS,
  PICTURE_LAYER_IDS,
  buildPictureLegend,
  formatPictureDate,
  type PictureLayer,
} from './picture-layers';
import type { Bounds, Theme } from './types';

// Roughly the Indian subcontinent: where the backend's crop catalogue is relevant.
const DEFAULT_CENTER = [79, 22] as const;
const DEFAULT_ZOOM = 4;

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface MapViewProps {
  readonly theme: Theme;
  /** `[west, south, east, north]` of the field. The map fits to it when it changes. */
  readonly fieldBounds?: Bounds | null;
  /** Defaults to the VITE_MAP_* environment configuration. */
  readonly basemapConfig?: BasemapConfig;
  /**
   * The analysis's picture layers (`response.layers`). Each one gets a switch in the layer panel
   * and is drawn on the map when switched on.
   */
  readonly pictureLayers?: readonly PictureLayer[];
  readonly className?: string;
  /** Drawing tools, placed top left (inside the map's context, since they need the map). */
  readonly toolbar?: ReactNode;
  /** The colour picker and legend, placed bottom left above the scale bar. */
  readonly legendSlot?: ReactNode;
  /** Rendered inside the map's context, once the map exists. Use `useMapActions()` in them. */
  readonly children?: ReactNode;
}

const NO_PICTURES: readonly PictureLayer[] = [];

const envBasemapConfig: BasemapConfig = {
  styleUrl: env.mapStyleUrl,
  satelliteUrl: env.mapStyleSatelliteUrl,
  apiKey: env.mapApiKey,
};

/**
 * Owns the MapLibre instance. Everything else talks to it through `useMapActions()`.
 * Load it with `React.lazy` (see MapViewLazy) so MapLibre stays out of the initial bundle.
 */
export function MapView({
  theme,
  fieldBounds = null,
  basemapConfig = envBasemapConfig,
  pictureLayers = NO_PICTURES,
  className,
  toolbar,
  legendSlot,
  children,
}: MapViewProps) {
  const [controller] = useState(createMapController);
  const context = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const containerRef = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState<BasemapKind>('streets');
  const [layerState, setLayerState] = useState<MapLayerState>(DEFAULT_LAYER_STATE);
  const [pin, setPin] = useState<Coordinates | null>(null);
  const [paletteMode, setPaletteMode] = usePaletteMode();
  const picturesOn = PICTURE_LAYER_IDS.filter(
    (id) => layerState.pictures[id] && pictureLayers.some((layer) => layer.id === id),
  ).map((id) => ({
    label: PICTURE_LABELS[id],
    date: formatPictureDate(pictureLayers.find((layer) => layer.id === id)?.date),
  }));
  const pictureDates = Object.fromEntries(pictureLayers.map((layer) => [layer.id, layer.date]));
  const demLegend = (() => {
    const dem = pictureLayers.find((layer) => layer.id === 'dem');
    return dem === undefined || !layerState.pictures.dem ? null : buildPictureLegend(dem);
  })();

  const { styleUrl, satelliteUrl, apiKey } = basemapConfig;
  const style = useMemo(
    () => resolveBasemapStyle({ config: { styleUrl, satelliteUrl, apiKey }, kind, theme }),
    [styleUrl, satelliteUrl, apiKey, kind, theme],
  );
  const basemaps = availableBasemaps();

  // The style the map was created with, and the one last applied; a ref so changing it is not a render.
  const appliedStyle = useRef(style);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return undefined;
    return controller.attach(container, {
      style: appliedStyle.current,
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
    });
  }, [controller]);

  useEffect(() => {
    if (appliedStyle.current === style) return;
    appliedStyle.current = style;
    controller.setStyle(style);
  }, [controller, style]);

  useEffect(() => {
    const container = containerRef.current;
    if (context === null || container === null || typeof ResizeObserver === 'undefined')
      return undefined;
    const observer = new ResizeObserver(() => {
      context.actions.resize();
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
    };
  }, [context]);

  const [west, south, east, north] = fieldBounds ?? [];
  useEffect(() => {
    if (
      context === null ||
      west === undefined ||
      south === undefined ||
      east === undefined ||
      north === undefined
    ) {
      return;
    }
    context.actions.fitBounds([west, south, east, north], { animate: !prefersReducedMotion() });
  }, [context, west, south, east, north]);

  const fitToField = (): void => {
    if (context === null || fieldBounds === null) return;
    context.actions.fitBounds(fieldBounds, { animate: !prefersReducedMotion() });
  };

  const goToCoordinates = (target: Coordinates): void => {
    if (context === null) return;
    context.actions.flyTo([target.lon, target.lat], { animate: !prefersReducedMotion() });
    setPin(target);
  };

  return (
    <section
      aria-label="Map"
      className={`@container group/map relative h-full w-full ${className ?? ''}`}
    >
      {/* Sized by height, not inset: maplibre-gl.css forces `position: relative` on this element. */}
      <div ref={containerRef} className="h-full w-full" />

      {context === null ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 z-10 grid place-items-center"
        >
          <p className="bg-surface text-fg border-border rounded-panel shadow-float flex items-center gap-2 border px-3 py-2 text-sm">
            <SpinnerIcon />
            Loading map…
          </p>
        </div>
      ) : null}

      {/* Top left: drawing tools. Kept clear of the zoom and view buttons on the right. */}
      <div className="pointer-events-none absolute top-3 right-14 left-3 z-10 flex flex-col items-start gap-2 @lg:right-36">
        {context === null || toolbar === undefined ? null : (
          <div className="pointer-events-auto max-w-full">
            <MapContext value={context}>{toolbar}</MapContext>
          </div>
        )}
      </div>

      {/* Top right, under the zoom buttons: fit to field, then the map options. */}
      <div className="pointer-events-none absolute top-[4.75rem] right-[10px] z-10 flex flex-col items-end gap-2">
        <button
          type="button"
          onClick={fitToField}
          disabled={fieldBounds === null}
          title="Zoom the map to your field"
          className="bg-surface text-fg border-border-strong hover:bg-surface-muted pointer-events-auto flex min-h-8 min-w-8 items-center justify-center gap-1.5 rounded-control border px-1.5 text-sm font-medium shadow-float disabled:opacity-50 @lg:px-2.5"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" />
            <rect x="9" y="9" width="6" height="6" rx="1" />
          </svg>
          <span className="sr-only @lg:not-sr-only">Fit to field</span>
        </button>
        <div className="pointer-events-auto">
          <LayerPanel
            state={layerState}
            onChange={setLayerState}
            basemaps={basemaps}
            basemapKind={kind}
            pictureLayers={pictureLayers.map((layer) => layer.id)}
            pictureDates={pictureDates}
            paletteMode={paletteMode}
            onPaletteModeChange={setPaletteMode}
            defaultOpen={startsOpen(LAYER_PANEL_OPEN_FROM, LAYER_PANEL_OPEN_MIN_HEIGHT)}
            extra={<CoordinateSearch embedded onGo={goToCoordinates} disabled={context === null} />}
            onBasemapChange={(next) => {
              setKind(next);
              // Choosing a basemap means you want to see it.
              setLayerState((current) => ({ ...current, basemap: true }));
            }}
          />
        </div>
      </div>

      {/* Bottom left, above the scale bar: which picture is showing, terrain key, colour key. */}
      <div className="pointer-events-none absolute bottom-9 left-2.5 z-10 flex max-h-[calc(100%-6rem)] flex-col items-start gap-2 overflow-y-auto max-sm:group-has-[[data-layer-panel-open=true]]/map:hidden">
        <PictureStatus
          pictures={picturesOn}
          gridFaded={!layerState.grid || layerState.gridOpacity < 1}
          onShowGrid={() => {
            setLayerState((current) => ({ ...current, grid: true, gridOpacity: 1 }));
          }}
          onHidePictures={() => {
            setLayerState((current) => ({ ...current, pictures: NO_PICTURES_VISIBLE }));
          }}
        />
        {demLegend === null ? null : (
          <div className="pointer-events-auto">
            <PictureLegend model={demLegend} paletteMode={paletteMode} />
          </div>
        )}
        {legendSlot === undefined ? null : <div className="pointer-events-auto">{legendSlot}</div>}
      </div>

      {context === null ? null : (
        <MapContext value={context}>
          <LayerVisibilitySync state={layerState} />
          <PictureOverlay
            layers={pictureLayers}
            visible={layerState.pictures}
            opacity={layerState.pictureOpacity}
          />
          {pin === null ? null : (
            <CoordinatePin
              coordinates={pin}
              onClear={() => {
                setPin(null);
              }}
            />
          )}
          {children}
        </MapContext>
      )}
    </section>
  );
}
