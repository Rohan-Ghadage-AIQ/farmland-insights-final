import { useEffect, useRef, useState } from 'react';
import type { GridAnalysisFeature, PaletteMode } from '@/domain';
import { Badge, CloseIcon } from '@/components/ui';
import { useMapActions, usePaletteMode, type LngLat } from '@/features/map';
import { RATING_LABEL, RatingBadge, bandOfRating, type Rating } from '@/features/results';
import { buildCellDetails } from './cell-details';

export interface CellPopupProps {
  readonly cell: GridAnalysisFeature;
  /** Where the cell was clicked. The popup stays attached to this spot as the map moves. */
  readonly lngLat: LngLat;
  readonly onClose: () => void;
  /** The score area the map is coloured by now; it is listed first and marked. */
  readonly activeCluster?: string | undefined;
}

/** The rating as the inspector shows it: "✓ Good", "! Medium" or "× Bad". */
function PopupRating({
  rating,
  paletteMode,
}: {
  readonly rating: Rating | null;
  readonly paletteMode: PaletteMode;
}) {
  if (rating === null) return null;
  const band = bandOfRating(rating);
  if (band === null) {
    return (
      <Badge tone="neutral">
        <span aria-hidden="true">{'–'}</span> {RATING_LABEL.none}
      </Badge>
    );
  }
  return <RatingBadge band={band} paletteMode={paletteMode} />;
}

const WIDTH = 288;
const MAX_HEIGHT = 336;
const GAP = 12;
const EDGE = 8;

/**
 * Details for the clicked grid cell, drawn on the map next to the click: first each area's score
 * and rating (the area on the map first), then the advice, and the individual measurements behind
 * the scores folded away until asked for. Takes keyboard focus when it opens, closes with Escape or
 * its close button, and hands focus back. Must sit inside `<MapView>`.
 */
export function CellPopup({ cell, lngLat, onClose, activeCluster }: CellPopupProps) {
  const actions = useMapActions();
  const [paletteMode] = usePaletteMode();
  const [point, setPoint] = useState(() => actions.project(lngLat));
  const dialogRef = useRef<HTMLDivElement>(null);
  const details = buildCellDetails(cell);

  useEffect(() => {
    const update = (): void => {
      setPoint(actions.project(lngLat));
    };
    update();
    return actions.onMove(update);
  }, [actions, lngLat]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // Move focus into the popup so a keyboard user can read it, and give it back on close.
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
  }, [details.id]);

  const scored = details.groups.filter((group) => group.rating !== null);
  const ordered = [
    ...scored.filter((group) => group.key === activeCluster),
    ...scored.filter((group) => group.key !== activeCluster),
  ];
  const measured = details.groups.filter((group) => group.rows.length > 0);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
      aria-label={`Details for cell ${details.id}`}
      className="bg-surface text-fg border-border rounded-panel shadow-float absolute z-30 flex flex-col border text-sm focus:outline-none focus-visible:outline-2 focus-visible:outline-ring"
      style={{
        width: `min(${String(WIDTH)}px, calc(100% - ${String(EDGE * 2)}px))`,
        maxHeight: MAX_HEIGHT,
        // Beside the click, but never past the map edge (the box is a fixed size).
        left: `clamp(${String(EDGE)}px, ${String(point.x + GAP)}px, calc(100% - ${String(WIDTH + EDGE)}px))`,
        top: `clamp(${String(EDGE)}px, ${String(point.y + GAP)}px, calc(100% - ${String(MAX_HEIGHT + EDGE)}px))`,
      }}
    >
      <div className="border-border flex items-center justify-between gap-2 border-b px-3 py-1.5">
        <h3 className="font-semibold">Grid cell {details.id}</h3>
        <button
          type="button"
          aria-label="Close cell details"
          onClick={onClose}
          className="text-fg-muted hover:bg-surface-muted hover:text-fg rounded-control inline-flex size-7 items-center justify-center"
        >
          <CloseIcon size={16} />
        </button>
      </div>

      <div className="flex flex-col gap-3 overflow-y-auto px-3 py-2">
        <ul aria-label="Scores" className="flex flex-col gap-1.5">
          {ordered.map((group) => (
            <li key={group.key} className="flex items-center justify-between gap-2">
              <span className="min-w-0">
                <span className="font-medium">{group.title}</span>
                {group.key === activeCluster ? (
                  <span className="text-fg-muted block text-xs">Shown on the map</span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <span className="tabular-nums">{group.score}</span>
                <PopupRating rating={group.rating} paletteMode={paletteMode} />
              </span>
            </li>
          ))}
        </ul>

        {details.advice.length === 0 ? null : (
          <section aria-label="Advice">
            <h4 className="font-medium">Advice for this cell</h4>
            <ul className="mt-1 flex list-disc flex-col gap-1 pl-4">
              {details.advice.map((item) => (
                <li key={`${item.label}:${item.text}`}>
                  <span className="font-medium">{item.label}:</span> {item.text}
                </li>
              ))}
            </ul>
          </section>
        )}

        {measured.length === 0 ? null : (
          <details>
            <summary className="text-accent min-h-6 cursor-pointer font-medium">
              Measurements behind the scores
            </summary>
            <div className="mt-1 flex flex-col gap-2">
              {measured.map((group) => (
                <section key={group.key} aria-label={`${group.title} measurements`}>
                  <h4 className="font-medium">{group.title}</h4>
                  <dl className="text-fg-muted mt-0.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5">
                    {group.rows.map((row) => (
                      <div key={row.label} className="contents">
                        <dt>{row.label}</dt>
                        <dd className="text-fg text-right tabular-nums">{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
