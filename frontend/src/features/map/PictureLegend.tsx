import type { PaletteMode } from '@/domain';
import type { PictureLegendModel } from './picture-layers';

export interface PictureLegendProps {
  readonly model: PictureLegendModel;
  /** Kept for callers; the terrain picture is a fixed PNG and does not follow the palette switch. */
  readonly paletteMode?: PaletteMode;
}

/**
 * The ramp the backend paints the terrain picture with (cividis, a colour-vision-safe sequential
 * ramp), ten steps from low to high. It is fixed, so the legend must not follow the palette switch.
 */
const TERRAIN_RAMP: readonly string[] = [
  '#00224e',
  '#123570',
  '#3b496c',
  '#575d6d',
  '#707173',
  '#8a8678',
  '#a59c74',
  '#c3b369',
  '#e1cc55',
  '#fee838',
];
const rampGradient = (): string => `linear-gradient(to right, ${TERRAIN_RAMP.join(', ')})`;

/** The terrain picture's key: the height range it covers, relative to the surroundings. */
export function PictureLegend({ model }: PictureLegendProps) {
  const unit = model.unit === null ? '' : ` ${model.unit}`;
  return (
    <div
      role="group"
      aria-label={`Legend: ${model.title}`}
      className="bg-surface text-fg border-border rounded-panel shadow-float w-[min(14rem,calc(100cqw-1.5rem))] border p-3 text-sm"
    >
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
        style={{ backgroundImage: rampGradient() }}
      />
      <div className="mt-1 flex justify-between text-xs font-medium">
        <span>Lower ground</span>
        <span>Higher ground</span>
      </div>
      <div className="text-fg-muted mt-0.5 flex justify-between text-xs">
        <span>{`${model.min}${unit}`}</span>
        <span>{`${model.max}${unit}`}</span>
      </div>
      {model.description === null ? null : (
        <p className="text-fg-muted mt-2 text-xs">{model.description}</p>
      )}
      {model.date === null ? null : (
        <p className="text-fg-muted mt-1 text-xs">Picture taken {model.date}</p>
      )}
    </div>
  );
}
