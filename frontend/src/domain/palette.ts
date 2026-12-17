/**
 * Colour palettes for every colour-scale map (indices, RSM, DEM, anomaly). The standard palette is the
 * red-to-green one the app has always used; the colour-blind palette is viridis-like (dark purple to
 * yellow), which stays readable with red-green colour-vision differences and in greyscale.
 * The RGB pictures are photographs and have no palette.
 */

export type PaletteMode = 'standard' | 'colourblind';

export const PALETTE_MODES: readonly PaletteMode[] = ['standard', 'colourblind'];
export const DEFAULT_PALETTE_MODE: PaletteMode = 'standard';

/** Ten classes from the poor end (first) to the healthy end (last). */
const STANDARD_SCALE: readonly string[] = [
  '#a50026',
  '#d73027',
  '#f46d43',
  '#fdae61',
  '#fee08b',
  '#d9ef8b',
  '#a6d96a',
  '#66bd63',
  '#1a9850',
  '#006837',
];

/** Viridis, ten steps. Dark purple is the poor end, yellow the healthy end. */
const COLOURBLIND_SCALE: readonly string[] = [
  '#440154',
  '#482878',
  '#3e4989',
  '#31688e',
  '#26828e',
  '#1f9e89',
  '#35b779',
  '#6ece58',
  '#b5de2b',
  '#fde725',
];

export function isPaletteMode(value: unknown): value is PaletteMode {
  return typeof value === 'string' && (PALETTE_MODES as readonly string[]).includes(value);
}

/** The ten class colours for a palette, from the poor end to the healthy end. */
export function scaleColours(mode: PaletteMode = DEFAULT_PALETTE_MODE): readonly string[] {
  return mode === 'colourblind' ? COLOURBLIND_SCALE : STANDARD_SCALE;
}

/** Symbols that go next to Good / Medium / Bad so colour is never the only signal. */
export const RATING_SYMBOLS = { good: '\u2713', medium: '!', bad: '\u00d7' } as const;
