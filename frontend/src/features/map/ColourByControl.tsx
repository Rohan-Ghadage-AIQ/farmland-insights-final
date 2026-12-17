import { useId } from 'react';
import { ChevronDownIcon } from '@/components/ui';
import { Legend } from './Legend';
import { LayerSwitcher, type LayerSwitcherProps } from './LayerSwitcher';
import type { LegendModel } from './legend-model';
import { useFloatingPanel } from './panel-defaults';

export interface ColourByControlProps extends Omit<LayerSwitcherProps, 'embedded'> {
  /** The key for what the map shows now, attached directly under the picker. */
  readonly legend: LegendModel;
  /** Whether the picker starts open. Defaults to open; small screens pass false. */
  readonly defaultOpen?: boolean;
}

/**
 * "What to colour the map by": the picker (score or raw measurement, and which one) and its colour
 * key in a single box, so the key is always next to the choice it explains. The picker folds away
 * to leave just the key, which keeps small screens clear.
 */
export function ColourByControl({
  clusters,
  metrics,
  value,
  onChange,
  legend,
  defaultOpen = true,
}: ColourByControlProps) {
  const [open, setOpen] = useFloatingPanel('colour-by', defaultOpen);
  const bodyId = useId();
  return (
    <section
      aria-label="Colour the map by"
      className="bg-surface text-fg border-border rounded-panel shadow-float w-[min(15rem,calc(100cqw-1.5rem))] border text-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          setOpen(!open);
        }}
        className="hover:bg-surface-muted rounded-panel flex min-h-8 w-full items-center justify-between gap-2 px-3 py-1.5 text-left font-medium"
      >
        <span>What to colour the map by</span>
        <ChevronDownIcon
          className={open ? 'text-fg-muted shrink-0 rotate-180' : 'text-fg-muted shrink-0'}
          size={16}
        />
      </button>
      {open ? (
        <div id={bodyId} className="border-border border-t px-3 py-2.5">
          <LayerSwitcher
            embedded
            clusters={clusters}
            metrics={metrics}
            value={value}
            onChange={onChange}
          />
        </div>
      ) : null}
      <div className="border-border border-t px-3 py-2.5">
        <Legend embedded model={legend} />
      </div>
    </section>
  );
}
