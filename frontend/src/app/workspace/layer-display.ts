import { RATING_SYMBOLS, clusterLabel, formatNumber, getMetric, type PaletteMode } from '@/domain';
import type { LayerModel, LayerSpec, LegendInput, Theme, TooltipRow } from '@/features/map';
import { RATING_LABEL, ratingOf, type Rating } from '@/features/results';

/** A value for one cell on the active layer, as `GridOverlay`'s hover event carries it. */
export interface HoverCellValue {
  readonly gridId: string | number;
  readonly value: number | null;
  readonly noData: boolean;
}

export interface LayerDisplay {
  readonly title: string;
  readonly unit: string | null;
  /** Decimal places the legend and tooltip should use for this layer's values. */
  readonly decimals: number;
  /** `farm`: the same value in every cell. CPI layers are always per-cell. */
  readonly scope: 'cell' | 'farm';
}

/** CPI scores are always shown to 2 decimals, unitless, varying per cell (spec 2.5, 3.4). */
const CPI_DECIMALS = 2;

/**
 * What a map layer is called and how its values should read, from the domain's own cluster and
 * metric dictionaries. The single place the map slot, its legend and its hover tooltip agree on
 * a layer's title, unit, precision and scope.
 */
export function describeLayer(layer: LayerSpec): LayerDisplay {
  if (layer.kind === 'cpi') {
    return {
      title: clusterLabel(layer.cluster),
      unit: null,
      decimals: CPI_DECIMALS,
      scope: 'cell',
    };
  }
  const meta = getMetric(layer.metric);
  return { title: meta.label, unit: meta.unit, decimals: meta.decimals, scope: meta.scope };
}

/** The symbol that goes with a rating, so a rating is never shown by colour alone. */
export function ratingSymbol(rating: Rating): string {
  if (rating === 'good') return RATING_SYMBOLS.good;
  if (rating === 'fair') return RATING_SYMBOLS.medium;
  if (rating === 'attention') return RATING_SYMBOLS.bad;
  return '–';
}

/** A rating in words with its symbol, for example "✓ Good". */
export function ratingText(rating: Rating): string {
  return `${ratingSymbol(rating)} ${RATING_LABEL[rating]}`;
}

/** Builds the `Legend`'s model input from the active layer and its already-computed `LayerModel`. */
export function buildLegendInput(
  layer: LayerSpec,
  model: LayerModel,
  theme: Theme,
  paletteMode: PaletteMode = 'standard',
): LegendInput {
  const display = describeLayer(layer);
  return {
    title: display.title,
    unit: display.unit,
    scale: model.scale,
    domain: model.domain,
    noDataCount: model.data.noDataCount,
    theme,
    decimals: display.decimals,
    scope: display.scope,
    // Scores read from "needs attention" to "healthy"; a raw measurement is just low to high.
    lowLabel: layer.kind === 'cpi' ? 'Needs attention' : 'Lower',
    highLabel: layer.kind === 'cpi' ? 'Healthy' : 'Higher',
    // Left out for the standard palette, so the input is exactly what it always was.
    ...(paletteMode === 'standard' ? {} : { paletteMode }),
  };
}

export interface BuildHoverRowsOptions {
  readonly layer: LayerSpec;
  readonly gridId: string | number;
  readonly cellValue: HoverCellValue;
}

/** The hover tooltip's title and rows (spec 3.4: "grid id, the current layer's value"). */
export function buildHoverRows({ layer, gridId, cellValue }: BuildHoverRowsOptions): {
  readonly title: string;
  readonly rows: readonly TooltipRow[];
} {
  const display = describeLayer(layer);
  const value = cellValue.noData || cellValue.value === null ? null : cellValue.value;
  return {
    title: `Cell ${String(gridId)}`,
    rows: [
      {
        label: display.title,
        value: value === null ? null : formatNumber(value, display.decimals),
        // `exactOptionalPropertyTypes` forbids `unit: undefined`; omit the key entirely instead.
        ...(display.unit === null ? {} : { unit: display.unit }),
      },
      // A score also reads in words with a symbol, so it never depends on colour.
      ...(layer.kind === 'cpi' && value !== null
        ? [{ label: 'Rating', value: ratingText(ratingOf(value)) }]
        : []),
    ],
  };
}
