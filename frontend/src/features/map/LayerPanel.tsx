import { useId, useState, type ReactNode } from 'react';
import type { PaletteMode } from '@/domain';
import { ChevronDownIcon } from '@/components/ui';
import type { BasemapKind } from './basemap';
import { BasemapToggle } from './BasemapToggle';
import { useFloatingPanel } from './panel-defaults';
import { MIN_GRID_OPACITY, clampGridOpacity, type MapLayerState } from './layer-visibility';
import {
  MIN_PICTURE_OPACITY,
  PICTURE_HELP,
  PICTURE_LABELS,
  PICTURE_LAYER_IDS,
  clampPictureOpacity,
  formatPictureDate,
  type PictureLayerId,
} from './picture-layers';

/** Grid opacity applied when a picture is switched on, so the picture shows through the grid. */
const PICTURE_GRID_OPACITY = 0.3;

export interface LayerPanelProps {
  readonly state: MapLayerState;
  readonly onChange: (next: MapLayerState) => void;
  readonly basemaps: readonly BasemapKind[];
  readonly basemapKind: BasemapKind;
  readonly onBasemapChange: (kind: BasemapKind) => void;
  /** The picture layers the analysis returned; none when there is no analysis or no picture. */
  readonly pictureLayers?: readonly PictureLayerId[];
  /** The date each picture was taken (ISO), shown beside its name. */
  readonly pictureDates?: Readonly<Partial<Record<PictureLayerId, string | null | undefined>>>;
  /** With `onPaletteModeChange`, shows the "Colour-blind view" switch. */
  readonly paletteMode?: PaletteMode;
  readonly onPaletteModeChange?: (mode: PaletteMode) => void;
  /** Open when first shown. Defaults to open; small screens pass false to keep the map clear. */
  readonly defaultOpen?: boolean;
  /** Extra content at the top of the panel (for example "Go to a place"). */
  readonly extra?: ReactNode;
}

const ROW = 'flex min-h-6 items-center gap-2';
const CHECKBOX = 'accent-accent size-4 shrink-0';
const HEADING = 'text-fg-muted text-xs font-semibold tracking-wide uppercase';
const SLIDER_ROW = 'text-fg-muted flex items-center gap-2 pl-6 text-xs';
const HELP_BUTTON =
  'text-fg-muted hover:bg-surface-muted hover:text-fg border-border-strong inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold';

/** A "?" button that shows one plain sentence under the row. Works with touch and keyboard. */
function HelpRow({
  label,
  help,
  children,
}: {
  readonly label: string;
  readonly help: string;
  readonly children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const helpId = useId();
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{children}</div>
        <button
          type="button"
          aria-label={`What is ${label}?`}
          aria-expanded={shown}
          aria-controls={helpId}
          title={help}
          onClick={() => {
            setShown((value) => !value);
          }}
          className={HELP_BUTTON}
        >
          ?
        </button>
      </div>
      {shown ? (
        <p id={helpId} className="text-fg-muted pl-6 text-xs">
          {help}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The map's layer list, in three groups: Base map (satellite or streets), Data on the field (grid
 * cells, the pictures the analysis returned, the farm boundary) and Accessibility (colour-blind
 * view). Presentational: the caller owns the state and applies it to the map.
 */
export function LayerPanel({
  state,
  onChange,
  basemaps,
  basemapKind,
  onBasemapChange,
  pictureLayers = [],
  pictureDates = {},
  paletteMode,
  onPaletteModeChange,
  defaultOpen = true,
  extra,
}: LayerPanelProps) {
  const [open, setOpen] = useFloatingPanel('layer-panel', defaultOpen);
  const bodyId = useId();
  const paletteHintId = useId();
  const fadeHintId = useId();
  const opacityPercent = Math.round(clampGridOpacity(state.gridOpacity) * 100);
  const pictureOpacityPercent = Math.round(clampPictureOpacity(state.pictureOpacity) * 100);
  const pictures = PICTURE_LAYER_IDS.filter((id) => pictureLayers.includes(id));
  const anyPictureOn = pictures.some((id) => state.pictures[id]);
  const gridHidden = !state.grid || clampGridOpacity(state.gridOpacity) < 1;

  return (
    <section
      aria-label="Map layers"
      data-layer-panel-open={open}
      className="bg-surface text-fg border-border rounded-panel shadow-float w-[min(15rem,calc(100cqw-1.5rem))] border text-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          setOpen(!open);
        }}
        className="hover:bg-surface-muted rounded-panel flex min-h-8 w-full items-center justify-between gap-2 px-3 py-1.5 font-medium"
      >
        <span>Map options</span>
        <ChevronDownIcon
          className={open ? 'text-fg-muted rotate-180' : 'text-fg-muted'}
          size={16}
        />
      </button>

      {open ? (
        <div
          id={bodyId}
          className="border-border flex max-h-[min(24rem,55svh)] flex-col gap-3 overflow-y-auto border-t px-3 py-2.5"
        >
          {extra === undefined ? null : <div>{extra}</div>}

          <div role="group" aria-label="Base map" className="flex flex-col gap-1.5">
            <h3 className={HEADING}>Base map</h3>
            <label className={ROW}>
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={state.basemap}
                onChange={(event) => {
                  onChange({ ...state, basemap: event.target.checked });
                }}
              />
              Show base map
            </label>
            <BasemapToggle options={basemaps} value={basemapKind} onChange={onBasemapChange} />
          </div>

          <div role="group" aria-label="Data on the field" className="flex flex-col gap-1.5">
            <h3 className={HEADING}>Data on the field</h3>

            <HelpRow
              label="Grid cells"
              help="The field split into small squares, each coloured by the measure you picked."
            >
              <label className={ROW}>
                <input
                  type="checkbox"
                  className={CHECKBOX}
                  checked={state.grid}
                  onChange={(event) => {
                    onChange({ ...state, grid: event.target.checked });
                  }}
                />
                Grid cells
              </label>
            </HelpRow>
            <label className={SLIDER_ROW}>
              <span className="w-12 shrink-0">Opacity</span>
              <input
                type="range"
                aria-label="Grid opacity"
                aria-describedby={fadeHintId}
                className="accent-accent h-6 min-w-0 flex-1"
                min={Math.round(MIN_GRID_OPACITY * 100)}
                max={100}
                step={5}
                value={opacityPercent}
                disabled={!state.grid}
                onChange={(event) => {
                  onChange({ ...state, gridOpacity: Number(event.target.value) / 100 });
                }}
              />
              <span className="w-9 text-right tabular-nums">{opacityPercent}%</span>
            </label>
            <p id={fadeHintId} className="text-fg-muted pl-6 text-xs">
              The grid fades by itself when you show a picture, so the picture shows through.
            </p>
            {anyPictureOn && gridHidden ? (
              <button
                type="button"
                onClick={() => {
                  onChange({ ...state, grid: true, gridOpacity: 1 });
                }}
                className="bg-accent text-accent-fg ml-6 min-h-7 self-start rounded-control px-3 py-1 text-xs font-medium"
              >
                Show grid again
              </button>
            ) : null}

            {pictures.length === 0 ? null : (
              <div role="group" aria-label="Satellite pictures" className="flex flex-col gap-1.5">
                {pictures.map((id) => {
                  const date = formatPictureDate(pictureDates[id]);
                  return (
                    <HelpRow key={id} label={PICTURE_LABELS[id]} help={PICTURE_HELP[id]}>
                      <div className="flex flex-col">
                        <label className={ROW}>
                          <input
                            type="checkbox"
                            className={CHECKBOX}
                            checked={state.pictures[id]}
                            onChange={(event) => {
                              // The grid fill sits above the pictures, so showing one fades the grid.
                              const fade =
                                event.target.checked && state.gridOpacity > PICTURE_GRID_OPACITY;
                              onChange({
                                ...state,
                                pictures: { ...state.pictures, [id]: event.target.checked },
                                ...(fade ? { gridOpacity: PICTURE_GRID_OPACITY } : {}),
                              });
                            }}
                          />
                          {PICTURE_LABELS[id]}
                        </label>
                        {date === null ? null : (
                          <span className="text-fg-muted pl-6 text-xs">Taken {date}</span>
                        )}
                      </div>
                    </HelpRow>
                  );
                })}
                <label className={SLIDER_ROW}>
                  <span className="w-12 shrink-0">Opacity</span>
                  <input
                    type="range"
                    aria-label="Picture opacity"
                    className="accent-accent h-6 min-w-0 flex-1"
                    min={Math.round(MIN_PICTURE_OPACITY * 100)}
                    max={100}
                    step={5}
                    value={pictureOpacityPercent}
                    disabled={!anyPictureOn}
                    onChange={(event) => {
                      onChange({ ...state, pictureOpacity: Number(event.target.value) / 100 });
                    }}
                  />
                  <span className="w-9 text-right tabular-nums">{pictureOpacityPercent}%</span>
                </label>
                <p className="text-fg-muted pl-6 text-xs">
                  Pictures sit under the grid. Fade or hide the grid cells to see them.
                </p>
              </div>
            )}

            <label className={ROW}>
              <input
                type="checkbox"
                className={CHECKBOX}
                checked={state.boundary}
                onChange={(event) => {
                  onChange({ ...state, boundary: event.target.checked });
                }}
              />
              Farm boundary
            </label>
          </div>

          {paletteMode === undefined || onPaletteModeChange === undefined ? null : (
            <div role="group" aria-label="Accessibility" className="flex flex-col gap-1">
              <h3 className={HEADING}>Accessibility</h3>
              <label className={ROW}>
                <input
                  type="checkbox"
                  className={CHECKBOX}
                  aria-describedby={paletteHintId}
                  checked={paletteMode === 'colourblind'}
                  onChange={(event) => {
                    onPaletteModeChange(event.target.checked ? 'colourblind' : 'standard');
                  }}
                />
                Colour-blind view
              </label>
              <p id={paletteHintId} className="text-fg-muted pl-6 text-xs">
                Dark purple (low) to yellow (healthy) colours, with a symbol for Good, Medium and
                Bad areas.
              </p>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
