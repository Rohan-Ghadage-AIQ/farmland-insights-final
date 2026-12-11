import type { LegendModel } from './legend-model';

export interface LegendProps {
  readonly model: LegendModel;
  /** Drops the box (border, shadow, width) so the legend can sit inside another panel. */
  readonly embedded?: boolean;
}

/** Hatch swatch that mirrors the map's no-data pattern (a diagonal stripe, transparent between). */
const hatch = (color: string): string =>
  `repeating-linear-gradient(135deg, ${color} 0 2px, transparent 2px 6px)`;

const BOXED = 'bg-surface text-fg border-border rounded-panel shadow-float w-56 border p-3 text-sm';
const EMBEDDED = 'text-fg text-sm';

/**
 * Presentational legend: a continuous colour bar labelled in words at both ends (for example
 * "Needs attention" to "Healthy") and in numbers, with notes and the no-data entry.
 */
export function Legend({ model, embedded = false }: LegendProps) {
  const { noData, colourBlind, lowLabel = null, highLabel = null } = model;
  const hasWords = lowLabel !== null || highLabel !== null;
  return (
    <div role="group" aria-label={`Legend: ${model.title}`} className={embedded ? EMBEDDED : BOXED}>
      <p className="font-medium">
        {model.title}
        {model.unit === null ? null : (
          <span className="text-fg-muted ml-1 font-normal">{model.unit}</span>
        )}
      </p>

      <div
        data-legend-bar
        aria-hidden="true"
        className="border-border mt-2 h-3 w-full rounded-control border"
        style={{ backgroundImage: model.gradient }}
      />
      {hasWords ? (
        <div
          data-testid="legend-words"
          className="mt-1 flex justify-between gap-2 text-xs font-medium"
        >
          <span>{lowLabel}</span>
          <span className="text-right">{highLabel}</span>
        </div>
      ) : null}
      <div className="text-fg-muted mt-0.5 flex justify-between text-xs">
        <span>{model.min}</span>
        {model.midpoint === null ? null : (
          <span data-testid="legend-midpoint">{model.midpoint}</span>
        )}
        <span>{model.max}</span>
      </div>

      {model.clippedNote === null ? null : (
        <p className="text-fg-muted mt-2 text-xs">{model.clippedNote}</p>
      )}
      {model.flatNote === null ? null : (
        <p className="text-fg-muted mt-2 text-xs">{model.flatNote}</p>
      )}

      {colourBlind === null ? null : (
        <div data-testid="legend-colour-blind" className="mt-2 text-xs">
          <p className="text-fg-muted">{colourBlind.note}</p>
          <ul aria-label="Area symbols" className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
            {colourBlind.symbols.map(({ label, symbol }) => (
              <li key={label}>
                <span aria-hidden="true" className="mr-1 font-semibold">
                  {symbol}
                </span>
                {label}
              </li>
            ))}
          </ul>
        </div>
      )}

      {noData === null ? null : (
        <div className="mt-2 flex items-center gap-2 text-xs">
          <span
            data-testid="legend-no-data-swatch"
            aria-hidden="true"
            className="border-border h-3 w-6 shrink-0 rounded-control border"
            style={{ backgroundImage: hatch(noData.color) }}
          />
          <span>{noData.label}</span>
          <span className="text-fg-muted">{`${String(noData.count)} ${noData.count === 1 ? 'cell' : 'cells'}`}</span>
        </div>
      )}
    </div>
  );
}
