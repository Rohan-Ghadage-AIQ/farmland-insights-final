import type { PaletteMode } from '@/domain';
import {
  cpiDomain,
  divergingDomain,
  divergingMidpoint,
  getColorScale,
  metricDomain,
  type ColorScale,
  type ValueDomain,
} from './color-scales';
import { getGridLayerData, layerKey, type GridLayerData } from './grid-source';
import type { AnalysisResponse, LayerSpec, Theme } from './types';

/** Everything needed to paint and explain one layer: its data, colour scale and value domain. */
export interface LayerModel {
  readonly data: GridLayerData;
  readonly scale: ColorScale;
  readonly domain: ValueDomain;
}

const NO_VALUES: ValueDomain = {
  min: 0,
  max: 0,
  observedMin: 0,
  observedMax: 0,
  clipped: false,
  flat: true,
};

function build(
  response: AnalysisResponse,
  layer: LayerSpec,
  theme: Theme,
  mode: PaletteMode,
): LayerModel {
  const data = getGridLayerData(response, layer);
  if (layer.kind === 'cpi') {
    return { data, scale: getColorScale('cpi', theme, mode), domain: cpiDomain() };
  }
  const midpoint = divergingMidpoint(layer.metric);
  if (midpoint !== undefined) {
    return {
      data,
      scale: getColorScale('diverging', theme, mode),
      domain: divergingDomain(data.values, midpoint) ?? { ...NO_VALUES, midpoint },
    };
  }
  return {
    data,
    scale: getColorScale('metric', theme, mode),
    domain: metricDomain(data.values) ?? NO_VALUES,
  };
}

const EMPTY_DATA: GridLayerData = {
  geojson: { type: 'FeatureCollection', features: [] },
  values: [],
  cellCount: 0,
  noDataCount: 0,
  byId: new Map(),
};

const emptyModels: Partial<Record<string, LayerModel>> = {};

/** The model before any analysis exists: no cells, CPI scale. Stable per theme and palette. */
export function getEmptyLayerModel(theme: Theme, mode: PaletteMode = 'standard'): LayerModel {
  return (emptyModels[`${theme}|${mode}`] ??= {
    data: EMPTY_DATA,
    scale: getColorScale('cpi', theme, mode),
    domain: cpiDomain(),
  });
}

const cache = new WeakMap<AnalysisResponse, Map<string, LayerModel>>();

/** Memoised by response, layer, theme and palette: hover and selection never come through here. */
export function getLayerModel(
  response: AnalysisResponse,
  layer: LayerSpec,
  theme: Theme,
  mode: PaletteMode = 'standard',
): LayerModel {
  // The standard key stays as it was, so nothing changes for callers that never pass a palette.
  const key =
    mode === 'standard' ? `${layerKey(layer)}|${theme}` : `${layerKey(layer)}|${theme}|${mode}`;
  let perResponse = cache.get(response);
  if (perResponse === undefined) {
    perResponse = new Map();
    cache.set(response, perResponse);
  }
  let model = perResponse.get(key);
  if (model === undefined) {
    model = build(response, layer, theme, mode);
    perResponse.set(key, model);
  }
  return model;
}
