import { useController, type Control } from 'react-hook-form';
import { Button, NumberField, Slider } from '@/components/ui';
import { cellWarningLevel, estimateCellCount, GRID_SIZE_PRESETS } from '@/domain';
import { Notice } from './Notice';
import { cellNoticeText, suggestGridSize } from './run-advice';
import type { AnalysisSetupFormValues } from './schema';

export interface GridSizeFieldProps {
  readonly control: Control<AnalysisSetupFormValues>;
  readonly disabled?: boolean;
  /** Field area, for the live cell-count estimate. `null` until a field boundary exists. */
  readonly areaHectares: number | null;
}

const SLIDER_MIN = 10;
const SLIDER_MAX = 200;

function estimateMessage(areaHectares: number | null, gridSize: number | null): string {
  if (areaHectares === null) return 'Add your field to see how many cells this makes.';
  if (gridSize === null) return '';
  const count = estimateCellCount(areaHectares, gridSize);
  return `About ${count.toLocaleString()} ${count === 1 ? 'cell' : 'cells'} in your field.`;
}

/** Spec 3.3 step 4: grid size with presets, a slider, and a live cell-count estimate. */
export function GridSizeField({ control, disabled = false, areaHectares }: GridSizeFieldProps) {
  const {
    field,
    fieldState: { error },
  } = useController({ control, name: 'gridSize' });
  const gridSize = field.value;
  const count =
    areaHectares !== null && gridSize !== null ? estimateCellCount(areaHectares, gridSize) : 0;
  const level = areaHectares !== null && gridSize !== null ? cellWarningLevel(count) : 'ok';
  const notice = cellNoticeText(count, level);
  const suggestion = suggestGridSize(areaHectares, gridSize);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-fg-muted">
        Your field is cut into small squares called cells, and each cell gets its own score. Smaller
        cells show more detail but take longer to analyse.
      </p>
      <div role="group" aria-label="Common grid sizes" className="flex flex-wrap gap-1.5">
        {GRID_SIZE_PRESETS.map((preset) => (
          <Button
            key={preset}
            variant="secondary"
            size="sm"
            aria-pressed={gridSize === preset}
            className="aria-pressed:border-accent aria-pressed:bg-accent-subtle aria-pressed:text-accent"
            disabled={disabled}
            onClick={() => {
              field.onChange(preset);
            }}
          >
            {preset} m
          </Button>
        ))}
      </div>
      <Slider
        label="Grid size"
        value={
          gridSize === null ? SLIDER_MIN : Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, gridSize))
        }
        onValueChange={(value) => {
          field.onChange(value);
        }}
        min={SLIDER_MIN}
        max={SLIDER_MAX}
        step={5}
        formatValue={(value) => `${String(value)} m`}
        disabled={disabled}
      />
      <NumberField
        label="Grid size"
        value={gridSize}
        onValueChange={field.onChange}
        min={1}
        integer
        unit="m"
        error={error?.message}
        disabled={disabled}
      />
      <div aria-live="polite" className="flex flex-col gap-3">
        <p className="text-sm font-medium text-fg">{estimateMessage(areaHectares, gridSize)}</p>
        {notice === null ? null : (
          <Notice
            action={
              suggestion === null ? undefined : (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    field.onChange(suggestion);
                  }}
                >
                  Use {suggestion} m instead
                </Button>
              )
            }
          >
            {notice}
          </Notice>
        )}
      </div>
    </div>
  );
}
