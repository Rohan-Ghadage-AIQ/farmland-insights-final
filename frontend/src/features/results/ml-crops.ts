/**
 * Per-crop summaries of an ML delineation/identification result, shared by the panel card and
 * the HTML report so both name the same crops with the same colours.
 *
 * Newer servers send a `crops[]` array (farms, area and season indices per crop); older
 * payloads have none, so the summaries are aggregated from `predictions` instead (each
 * prediction's own predicted crop and `cropColor`), which mirrors the crop page's legend.
 *
 * "Other" (see `OTHER_CROP`) is a residual bucket, not an identified crop, so it is
 * always listed last wherever crops are listed.
 */

import type { MlClusterResult } from '@/api';

export type MlCropIndices = Readonly<Record<string, number | null>>;

export interface MlCropSummary {
  readonly crop: string;
  readonly cropColor: string | null;
  readonly farms: number;
  /** Total area in hectares when the server reported it per crop; null when only aggregated. */
  readonly areaHa: number | null;
  /** Season indices per crop (e.g. `NDVI_peak`); empty when aggregated from predictions. */
  readonly indices: MlCropIndices;
}

/** Grey used wherever a crop has no usable colour of its own. */
export const ML_FALLBACK_COLOR = '#8a968d';

/**
 * The residual training-time class: every crop type with fewer than 30 labelled
 * training fields was merged into "Other" (see `ml_data/croptype/labels.py`), so a
 * farm predicted "Other" is a rare/unfamiliar crop the model cannot distinguish
 * further. It is never a specifically identified crop and always lists last.
 */
export const OTHER_CROP = 'Other';

/**
 * Stable partition keeping the given order but moving "Other" entries to the end.
 * Applied defensively on top of the server's (already Other-last) ordering so older
 * payloads and alternate producers list it last too. Input is not mutated.
 */
export function withOtherLast<T extends { readonly crop: string }>(
  items: readonly T[],
): readonly T[] {
  return [
    ...items.filter((item) => item.crop !== OTHER_CROP),
    ...items.filter((item) => item.crop === OTHER_CROP),
  ];
}

const HEX_COLOR = /^#[0-9A-Fa-f]{3,8}$/;

/**
 * A colour safe to put in an SVG `fill` or a React style: a plain hex colour passes through,
 * anything else (empty, named, or hostile text from the server) becomes the fallback grey.
 */
export function safeCropColor(value: string | null | undefined): string {
  return value !== null && value !== undefined && HEX_COLOR.test(value) ? value : ML_FALLBACK_COLOR;
}

function numberOrNull(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) ? value : null;
}

/**
 * One summary per identified crop, in server order when `crops[]` is present, otherwise in
 * first-appearance order of the predicted crop in `predictions` — with "Other" always last.
 */
export function mlCropSummaries(result: MlClusterResult): readonly MlCropSummary[] {
  if (result.crops.length > 0) {
    return withOtherLast(
      result.crops.map((crop) => ({
        crop: crop.crop,
        cropColor: crop.cropColor === null || crop.cropColor === '' ? null : crop.cropColor,
        farms: crop.farms,
        areaHa: numberOrNull(crop.areaHa),
        indices: crop.indices,
      })),
    );
  }
  const groups = new Map<string, { farms: number; cropColor: string | null }>();
  for (const prediction of result.predictions) {
    const crop = prediction.predicted;
    if (crop === '') continue;
    const group = groups.get(crop);
    if (group === undefined) {
      groups.set(crop, {
        farms: 1,
        cropColor:
          prediction.cropColor === null || prediction.cropColor === ''
            ? null
            : prediction.cropColor,
      });
    } else {
      group.farms += 1;
      group.cropColor ??= prediction.cropColor;
    }
  }
  return withOtherLast(
    [...groups.entries()].map(([crop, group]) => ({
      crop,
      cropColor: group.cropColor,
      farms: group.farms,
      areaHa: null,
      indices: {},
    })),
  );
}

/**
 * The value of a season index for a crop, trying the server's key styles (`NDVI_peak`,
 * `ndvi_peak`) in order. Null when the index is absent or not a finite number.
 */
export function mlIndexValue(indices: MlCropIndices, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = indices[key];
    if (value !== null && value !== undefined && Number.isFinite(value)) return value;
  }
  return null;
}

/** How many fields a result delineated: the GeoJSON features, or the predictions as a fallback. */
export function mlFieldCount(result: MlClusterResult): number {
  return result.geojson.features.length > 0
    ? result.geojson.features.length
    : result.predictions.length;
}
