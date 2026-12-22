import type { FarmAnalysisRequest, FarmFeatureCollection } from '@/domain';
import type { ReportInput } from '../report';
import { pngDataUrl } from '../report-html';
import { buildSummaryModel } from '../summary-report/build';
import { buildFarmerMlSection, buildFarmerModel, isYoungCrop } from './build';
import { buildFieldMaps } from './layers';
import { renderFarmerHtml } from './render';

export type { FarmerReportModel } from './model';
export { buildFarmerModel } from './build';
export { renderFarmerHtml } from './render';

/** `[west, south, east, north]` terrain image bounds, or null when the value is not 4 finite numbers. */
function terrainBounds(bounds: unknown): readonly [number, number, number, number] | null {
  if (!Array.isArray(bounds) || bounds.length !== 4) return null;
  const numbers = bounds.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (numbers.length !== 4) return null;
  const [west, south, east, north] = numbers;
  if (west === undefined || south === undefined || east === undefined || north === undefined)
    return null;
  return [west, south, east, north];
}

/**
 * The DEM picture layer as a terrain basemap for page 1 (else the RGB layer), or null when
 * neither layer has a usable PNG and bounds. A layer whose PNG or bounds is unusable falls
 * through to the next candidate.
 */
function terrainFromLayers(
  layers: ReportInput['layers'],
): { readonly href: string; readonly bounds: readonly [number, number, number, number] } | null {
  if (layers === null || layers === undefined) return null;
  for (const id of ['dem', 'rgb'] as const) {
    const layer = layers.find((l) => l.id === id);
    if (layer === undefined) continue;
    const rawPng: unknown = layer.png_base64;
    const href = typeof rawPng === 'string' ? pngDataUrl(rawPng) : null;
    if (href === null) continue;
    const bounds = terrainBounds(layer.bounds);
    if (bounds === null) continue;
    return { href, bounds };
  }
  return null;
}

/**
 * `[west, south, east, north]` over every finite ring coordinate of the farm, walking the
 * Polygon/MultiPolygon coordinates generically (a number pair is a position; anything else is
 * recursed into). Non-finite positions are ignored. Null when the farm has no finite coordinates.
 */
function farmBboxOf(
  farm: FarmFeatureCollection | null | undefined,
): readonly [number, number, number, number] | null {
  if (farm === null || farm === undefined || !Array.isArray(farm.features)) return null;
  type Bbox = readonly [number, number, number, number];
  const merged = (a: Bbox | null, b: Bbox | null): Bbox | null => {
    if (a === null) return b;
    if (b === null) return a;
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  };
  const visit = (value: unknown): Bbox | null => {
    if (!Array.isArray(value)) return null;
    const items = value as readonly unknown[];
    const first: unknown = items[0];
    const second: unknown = items[1];
    if (typeof first === 'number' && typeof second === 'number') {
      return Number.isFinite(first) && Number.isFinite(second)
        ? [first, second, first, second]
        : null;
    }
    let acc: Bbox | null = null;
    for (const item of items) acc = merged(acc, visit(item));
    return acc;
  };
  let bbox: Bbox | null = null;
  for (const feature of farm.features) {
    const geometry: unknown = feature.geometry;
    if (typeof geometry !== 'object' || geometry === null) continue;
    bbox = merged(bbox, visit((geometry as { readonly coordinates?: unknown }).coordinates));
  }
  return bbox;
}

/**
 * The plain location line for page 1's map: the farm bbox centre as
 * "Location: 22.4936 N, 72.0047 E" (4 decimal places, about 11 m, copy-pasteable into phone
 * maps), or null when the farm has no finite coordinates.
 */
export function locationTextFromFarm(
  farm: FarmFeatureCollection | null | undefined,
): string | null {
  const bbox = farmBboxOf(farm);
  if (bbox === null) return null;
  const [west, south, east, north] = bbox;
  const lat = (south + north) / 2;
  const lng = (west + east) / 2;
  return `Location: ${Math.abs(lat).toFixed(4)} ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(4)} ${lng >= 0 ? 'E' : 'W'}`;
}

/**
 * The farm bbox expanded by 20% of its width/height on each side, for cropping page 1's terrain
 * basemap around the farm. A zero width or height expands by 0.001 degrees on that axis instead.
 * Clamped to lng [-180, 180] and lat [-90, 90]; null when the farm has no finite coordinates.
 */
export function farmViewBounds(
  farm: FarmFeatureCollection | null | undefined,
): readonly [number, number, number, number] | null {
  const bbox = farmBboxOf(farm);
  if (bbox === null) return null;
  const [west, south, east, north] = bbox;
  const width = east - west;
  const height = north - south;
  const padLng = width === 0 ? 0.001 : width * 0.2;
  const padLat = height === 0 ? 0.001 : height * 0.2;
  const clampLng = (value: number): number => Math.min(180, Math.max(-180, value));
  const clampLat = (value: number): number => Math.min(90, Math.max(-90, value));
  return [
    clampLng(west - padLng),
    clampLat(south - padLat),
    clampLng(east + padLng),
    clampLat(north + padLat),
  ];
}

/** The 5-page picture "Farmer report": page 1 farm boundary over a terrain basemap (DEM picture, else RGB) cropped around the farm (`viewBounds`, the farm bbox expanded by 20% a side), with the plain farm location line and crop, page 2 crop health, page 3 soil moisture, page 4 water and drought, page 5 weather (plus an ML crop page when ML identification ran). Self-contained A4 HTML. */
export function buildFarmerReport(input: ReportInput): string {
  const summary = buildSummaryModel(input);
  const maps = buildFieldMaps(
    input,
    isYoungCrop(summary),
    summary.map.layer === 'ndvi' ? summary.map.zones : [],
    summary.header.areaHa,
  );
  return renderFarmerHtml(
    buildFarmerModel(
      summary,
      maps,
      buildFarmerMlSection(input.mlResult, input.cropName ?? null),
      locationTextFromFarm(input.farm),
    ),
    {
      geometry: { cells: input.cells, farm: input.farm },
      mlResult: input.mlResult ?? null,
      terrain: terrainFromLayers(input.layers) ?? null,
      viewBounds: farmViewBounds(input.farm),
    },
  );
}

/** `farmland-farmer-report-2024-01-01_to_2024-02-15.pdf`, or a dated name without a request. */
export function farmerReportFilename(
  request: FarmAnalysisRequest | null | undefined,
  generatedAt: Date,
): string {
  if (request) return `farmland-farmer-report-${request.start_date}_to_${request.end_date}.pdf`;
  return `farmland-farmer-report-${generatedAt.toISOString().slice(0, 10)}.pdf`;
}
