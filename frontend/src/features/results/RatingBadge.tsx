import type { PaletteMode } from '@/domain';
import { Badge } from '@/components/ui';
import { BAND_SYMBOL, BAND_WORD, bandTone, type ScoreBand } from './ratings';

export interface RatingBadgeProps {
  readonly band: ScoreBand;
  readonly paletteMode?: PaletteMode | undefined;
}

/** "✓ Good", "! Medium" or "× Bad": word and symbol together, so colour is never the only signal. */
export function RatingBadge({ band, paletteMode = 'standard' }: RatingBadgeProps) {
  return (
    <Badge tone={bandTone(band, paletteMode)} data-band={band}>
      <span aria-hidden="true" className="font-bold">
        {BAND_SYMBOL[band]}
      </span>
      {BAND_WORD[band]}
    </Badge>
  );
}
