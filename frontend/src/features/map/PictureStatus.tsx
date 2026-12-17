export interface PictureStatusProps {
  /** Names of the pictures that are on, with the date each was taken (null when unknown). */
  readonly pictures: readonly { readonly label: string; readonly date: string | null }[];
  /** True while the grid is faded or hidden, so the cells are hard to see. */
  readonly gridFaded: boolean;
  readonly onShowGrid: () => void;
  readonly onHidePictures: () => void;
}

/**
 * A short note on the map while a picture is showing: which picture and its date, and one button
 * to bring the grid back (the grid fades by itself when a picture is switched on). The live region
 * is always present, so a screen reader announces the note when it appears.
 */
export function PictureStatus({
  pictures,
  gridFaded,
  onShowGrid,
  onHidePictures,
}: PictureStatusProps) {
  return (
    <div
      aria-live="polite"
      data-testid="picture-status"
      className={pictures.length === 0 ? 'sr-only' : 'pointer-events-auto'}
    >
      {pictures.length === 0 ? null : (
        <div className="bg-surface text-fg border-border rounded-panel shadow-float flex w-[min(15rem,calc(100cqw-1.5rem))] flex-col gap-1.5 border p-2.5 text-xs">
          <p>
            <span className="font-medium">Showing: </span>
            {pictures
              .map(({ label, date }) => (date === null ? label : `${label}, taken ${date}`))
              .join('; ')}
          </p>
          {gridFaded ? (
            <p className="text-fg-muted">The grid is faded so the picture shows through.</p>
          ) : null}
          <div className="flex flex-wrap gap-1.5">
            {gridFaded ? (
              <button
                type="button"
                onClick={onShowGrid}
                className="bg-accent text-accent-fg min-h-7 rounded-control px-2.5 py-1 font-medium"
              >
                Show grid again
              </button>
            ) : null}
            <button
              type="button"
              onClick={onHidePictures}
              className="border-border-strong hover:bg-surface-muted min-h-7 rounded-control border px-2.5 py-1"
            >
              Hide picture
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
