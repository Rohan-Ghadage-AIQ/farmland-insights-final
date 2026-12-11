import { useController, type Control } from 'react-hook-form';
import { Button } from '@/components/ui';
import type { IndexMode } from '@/domain';
import type { AnalysisSetupFormValues } from './schema';

export interface IndexMethodFieldProps {
  readonly control: Control<AnalysisSetupFormValues>;
  readonly disabled?: boolean;
}

export const INDEX_METHOD_LABELS: Record<IndexMode, string> = {
  standard: 'Standard',
  farmonaut: 'Match Farmonaut',
};

const DESCRIPTIONS: Record<IndexMode, string> = {
  standard:
    'Recommended. Uses satellite readings with the haze of the atmosphere removed, and the textbook SAVI. Best for farm decisions.',
  farmonaut:
    'Reproduces the numbers on the reference platform, so the two reports can be compared: readings taken before atmosphere correction (NDVI reads lower), SAVI about 1.5 × NDVI, and every pixel touching a cell weighted by its share. Radar and weather are unchanged.',
};

/** How the Sentinel-2 indices are computed: the standard method, or one that matches the reference platform. */
export function IndexMethodField({ control, disabled = false }: IndexMethodFieldProps) {
  const { field } = useController({ control, name: 'indexMode' });
  const modes: readonly IndexMode[] = ['standard', 'farmonaut'];

  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="mb-1 text-sm font-semibold text-fg">Index method</legend>
      <p className="text-sm text-fg-muted">
        How the plant-health numbers are worked out. Most people keep the default.
      </p>
      <div className="flex flex-wrap gap-1">
        {modes.map((mode) => (
          <Button
            key={mode}
            variant="secondary"
            size="sm"
            aria-pressed={field.value === mode}
            className="aria-pressed:border-accent aria-pressed:bg-accent-subtle aria-pressed:text-accent"
            disabled={disabled}
            onClick={() => {
              field.onChange(mode);
            }}
          >
            {INDEX_METHOD_LABELS[mode]}
          </Button>
        ))}
      </div>
      <p className="text-sm text-fg-muted" aria-live="polite">
        {DESCRIPTIONS[field.value]}
      </p>
    </fieldset>
  );
}
