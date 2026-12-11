/**
 * Small helpers every part of the report shares. Anything that comes from the server (text, dates,
 * pictures) goes through one of these before it reaches the markup.
 */

import type { CropCategory, CropTypeInfo, HistoryInfo, ImageLayer, RadarInfo, TerrainInfo } from '@/api';

/**
 * The response pieces the report reads, with the fields that have a default optional. The parsed API
 * types and the generated ones (where a default makes a field optional) are both assignable to these.
 */
export type LayerInput = Pick<ImageLayer, 'id' | 'bounds' | 'width' | 'height' | 'png_base64'> &
  Partial<Pick<ImageLayer, 'date' | 'legend_min' | 'legend_max' | 'legend_unit' | 'description'>>;
export type RadarInput = Pick<RadarInfo, 'reference_passes' | 'reference_months' | 'confidence'> &
  Partial<Pick<RadarInfo, 'date' | 'orbit' | 'reasons'>>;
export type HistoryInput = Pick<
  HistoryInfo,
  'status' | 'years_used' | 'observations' | 'window_days'
> &
  Partial<
    Pick<HistoryInfo, 'field_key' | 'baseline_ndvi' | 'baseline_sd' | 'assumption' | 'reasons'>
  >;
export type TerrainInput = Pick<
  TerrainInfo,
  'field_area_ha' | 'min_field_area_ha' | 'per_cell_available' | 'dem_resolution_m' | 'source'
> &
  Partial<Pick<TerrainInfo, 'note'>>;

/** One candidate crop class; `crop_category` is null (or absent) for the model's 'Other' class. */
export interface CropProbabilityInput {
  readonly crop: string;
  readonly crop_category?: CropCategory | null;
  readonly probability: number;
}

/** The crop-type prediction the report reads (the analysis response's `crop_type`). */
export type CropTypeInput = Pick<
  CropTypeInfo,
  'predicted_crop' | 'confidence' | 'season_window_start' | 'season_window_end'
> &
  Partial<Pick<CropTypeInfo, 'predicted_crop_category' | 'notes'>> & {
    /** Candidate classes, highest first. */
    readonly probabilities?: readonly CropProbabilityInput[];
  };

/** Escapes text for HTML element content and double-quoted attribute values. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const PNG_PREFIX = 'data:image/png;base64,';

/** Only a well-formed PNG data URL may become an `<img src>`; anything else is dropped. */
export function safeMapImage(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.startsWith(PNG_PREFIX)) return null;
  return /^[A-Za-z0-9+/=]*$/.test(value.slice(PNG_PREFIX.length)) ? value : null;
}

/** A PNG from the API's base64 field as a data URL, or null when it is not plain base64. */
export function pngDataUrl(base64: string): string | null {
  return base64 !== '' ? safeMapImage(`${PNG_PREFIX}${base64}`) : null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A date from the API, or null; only `YYYY-MM-DD` reaches the page. */
export function safeDate(value: string | null | undefined): string | null {
  return typeof value === 'string' && ISO_DATE.test(value) ? value : null;
}

/** A finite number, or null. Keeps NaN and Infinity out of markup and arithmetic. */
export function finite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export const MARK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20c0-8 6-14 16-16-1 10-7 16-15 16"/><path d="M4 20l8-8"/></svg>';

export const ARCS =
  '<svg class="arcs" viewBox="0 0 200 200" fill="none" stroke="#8fd6e2" stroke-width="0.8" aria-hidden="true">' +
  '<circle cx="100" cy="100" r="40" opacity=".55"/><circle cx="100" cy="100" r="62" opacity=".4"/>' +
  '<circle cx="100" cy="100" r="84" opacity=".28"/><circle cx="100" cy="100" r="99" opacity=".16"/></svg>';
