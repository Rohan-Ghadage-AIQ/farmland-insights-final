import { RATING_SYMBOLS } from '@/domain';
import { bandLabels, bandOf, type BandRating, type IndexBands } from '../report-indices';
import { COMPOSITE_MAX_SCENES, MARK_BAD_CELLS_MAX, NOT_AVAILABLE_BELOW_COVERAGE } from './config';
import {
  NEUTRAL_SYMBOLS,
  bandsOfIndex,
  coverageOf,
  cutText,
  pictureInfoOf,
  shortDate,
  type FieldContext,
} from './field-data';
import type { CellClass, MapLegendEntry, MapSpec } from './model';
import type { ZonesResult } from './zones';

/**
 * The map's content: which layer is drawn, the class of every cell (from the same Good / Medium / Bad
 * bands as the findings), the legend, and the zones. The page renderer only paints it.
 * Fallback chain: crop vigour (NDVI), then radar soil moisture, then no map.
 */

function ndviLegend(bands: IndexBands): MapLegendEntry[] {
  const [low, high] = bands.cuts;
  return [
    { cls: 'good', symbol: RATING_SYMBOLS.good, label: `Good (NDVI ${cutText(high)} or more)` },
    {
      cls: 'medium',
      symbol: RATING_SYMBOLS.medium,
      label: `Medium (NDVI ${cutText(low)} to ${cutText(high)})`,
    },
    { cls: 'bad', symbol: RATING_SYMBOLS.bad, label: `Bad (NDVI below ${cutText(low)})` },
    { cls: 'nodata', symbol: '', label: 'Hidden by cloud or no data' },
  ];
}

function rsmLegend(bands: IndexBands): MapLegendEntry[] {
  const [low, high] = bands.cuts;
  const labels = bandLabels(bands);
  return [
    { cls: 'good', symbol: NEUTRAL_SYMBOLS.wet, label: `${labels.good} (above ${cutText(high)})` },
    {
      cls: 'medium',
      symbol: NEUTRAL_SYMBOLS.adequate,
      label: `${labels.medium} (${cutText(low)} to ${cutText(high)})`,
    },
    { cls: 'bad', symbol: NEUTRAL_SYMBOLS.dry, label: `${labels.bad} (below ${cutText(low)})` },
    { cls: 'nodata', symbol: '', label: 'No data' },
  ];
}

const CLASS_OF: Readonly<Record<BandRating, CellClass>> = {
  good: 'good',
  medium: 'medium',
  bad: 'bad',
};

function captionFor(ctx: FieldContext, layer: 'ndvi' | 'rsm'): string {
  const { opticalDate, radarDate, composite } = pictureInfoOf(ctx.input);
  const request = ctx.input.request;
  const size = request?.grid_size;
  const squares =
    size === undefined ? 'Each square is one grid cell.' : `Each square is ${String(size)} m.`;
  let what: string;
  if (layer === 'rsm') {
    what =
      `No clear optical picture, so soil moisture from radar is shown` +
      (radarDate === null ? '.' : ` (${shortDate(radarDate, ctx.now)}).`);
  } else if (opticalDate !== null) {
    what = `Crop cover (NDVI) from the satellite pass of ${shortDate(opticalDate, ctx.now)}.`;
  } else if (composite) {
    what = `Crop cover (NDVI), average of up to ${String(COMPOSITE_MAX_SCENES)} satellite pictures${request === undefined || request === null ? '' : ` from ${shortDate(request.start_date, ctx.now)} to ${shortDate(request.end_date, ctx.now)}`}.`;
  } else {
    what = 'Crop cover (NDVI); the satellite pass date is not known.';
  }
  return `${what} ${squares} North is up.`;
}

const EMPTY_MAP: MapSpec = {
  layer: 'none',
  caption: '',
  cells: [],
  legend: [],
  markBadCells: false,
  zones: [],
  scatteredNote: null,
};

export function buildMapSpec(ctx: FieldContext, zoneResult: ZonesResult): MapSpec {
  const ndvi = ctx.readings('ndvi');
  const rsm = ctx.readings('rsm');
  const radarUnavailable = ctx.input.radar?.confidence === 'unavailable';

  let layer: 'ndvi' | 'rsm' | 'none' = 'none';
  if (coverageOf(ctx, ndvi) >= NOT_AVAILABLE_BELOW_COVERAGE) layer = 'ndvi';
  else if (!radarUnavailable && coverageOf(ctx, rsm) >= NOT_AVAILABLE_BELOW_COVERAGE) layer = 'rsm';
  if (layer === 'none') return EMPTY_MAP;

  const readings = layer === 'ndvi' ? ndvi : rsm;
  const bands = bandsOfIndex(layer);
  const byIndex = new Map(readings.map((r) => [r.index, r.value]));
  const cells = ctx.cells.map((cell, index) => {
    const value = byIndex.get(index);
    const cls: CellClass = value === undefined ? 'nodata' : CLASS_OF[bandOf(bands, value)];
    return { id: cell.properties.grid_id, cls };
  });

  const showZones = layer === 'ndvi';
  return {
    layer,
    caption: captionFor(ctx, layer),
    cells,
    legend: layer === 'ndvi' ? ndviLegend(bands) : rsmLegend(bands),
    markBadCells: layer === 'ndvi' && ctx.cells.length <= MARK_BAD_CELLS_MAX,
    zones: showZones ? zoneResult.zones.map((z) => z.zone) : [],
    scatteredNote: showZones ? zoneResult.scatteredNote : null,
  };
}
