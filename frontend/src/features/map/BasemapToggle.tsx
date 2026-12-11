import type { BasemapKind } from './basemap';

const LABELS: Record<BasemapKind, string> = {
  streets: 'Streets',
  satellite: 'Satellite',
  hybrid: 'Hybrid',
};

export interface BasemapToggleProps {
  readonly options: readonly BasemapKind[];
  readonly value: BasemapKind;
  readonly onChange: (kind: BasemapKind) => void;
}

/** A small segmented control. Renders nothing when there is only one basemap to choose from. */
export function BasemapToggle({ options, value, onChange }: BasemapToggleProps) {
  if (options.length < 2) return null;
  return (
    <div
      role="group"
      aria-label="Basemap"
      className="bg-surface border-border flex overflow-hidden rounded-control border text-sm"
    >
      {options.map((kind) => (
        <button
          key={kind}
          type="button"
          aria-pressed={kind === value}
          onClick={() => {
            onChange(kind);
          }}
          className={
            kind === value
              ? 'bg-accent text-accent-fg min-h-7 flex-1 px-2 py-1 font-medium'
              : 'text-fg hover:bg-surface-muted min-h-7 flex-1 px-2 py-1'
          }
        >
          {LABELS[kind]}
        </button>
      ))}
    </div>
  );
}
