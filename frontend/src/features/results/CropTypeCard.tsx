import { formatNumber, type FarmAnalysisResponse } from '@/domain';

/** The prediction the card summarises (the analysis response's `crop_type`). */
type CropTypeInfo = NonNullable<FarmAnalysisResponse['crop_type']>;

export interface CropTypeCardProps {
  /** The crop-type prediction already held in the analysis response. */
  readonly cropType: CropTypeInfo | null | undefined;
}

/** A probability (0..1) as a one-decimal percentage, e.g. "87.3%". */
function percent(value: number): string {
  return `${formatNumber(value * 100, 1)}%`;
}

/**
 * A compact card saying the crop the model predicts, its confidence, and the next most likely
 * crop. Renders nothing when there is no prediction — the exported report carries the reason then.
 */
export function CropTypeCard({ cropType }: CropTypeCardProps) {
  if (cropType === null || cropType === undefined) return null;
  const alternative = cropType.probabilities?.[1];
  return (
    <section aria-labelledby="crop-type-heading" className="rounded-panel border border-border bg-surface p-3">
      <h3 id="crop-type-heading" className="m-0 text-md font-semibold text-fg">
        Predicted crop
      </h3>
      <p className="mt-1 text-lg font-semibold text-fg">{cropType.predicted_crop}</p>
      <p className="text-sm text-fg-muted tabular-nums">
        {percent(cropType.confidence)} confidence
        {alternative === undefined
          ? ''
          : ` · next most likely ${alternative.crop} (${percent(alternative.probability)})`}
      </p>
    </section>
  );
}
