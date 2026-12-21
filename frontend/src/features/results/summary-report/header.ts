import { cropCategoryLabel, findCrop, parseCropCategoryKey, summarizeStage } from '@/domain';
import { mlCropSummaries, mlFieldCount } from '../ml-crops';
import { safeDate } from '../report-html';
import {
  opticalUsable,
  pictureInfoOf,
  satellitePictureText,
  type FieldContext,
} from './field-data';
import type { SummaryHeader } from './model';

/** The strip at the top: crop, area, dates and grid size. */

export const SUMMARY_TITLE = 'Summary and action report';

export interface CropNames {
  readonly crop: string | null;
  readonly category: string | null;
}

/**
 * "Wheat (Gehu)" and "Cereals (C3, temperate)" from a crop name or a category key. The app sends
 * only the category key, so the crop itself is then unknown (null) and only the category is named;
 * a crop name (English or local, as the API also accepts) gives both.
 */
export function cropNames(given: string): CropNames {
  const text = given.trim();
  if (text === '') return { crop: null, category: null };
  const crop = findCrop(text);
  if (crop !== null) {
    const local = crop.desi.trim();
    return {
      crop:
        local === '' || local.toLowerCase() === crop.english.toLowerCase()
          ? crop.english
          : `${crop.english} (${local})`,
      category: cropCategoryLabel(crop.category),
    };
  }
  const key = parseCropCategoryKey(text);
  if (key !== null) return { crop: null, category: cropCategoryLabel(key) };
  return { crop: text, category: null };
}

/** The forecast's own date (when it was made), as YYYY-MM-DD. */
function forecastDateOf(ctx: FieldContext): string | null {
  const generated = ctx.input.forecast?.generated_at;
  return typeof generated === 'string' ? safeDate(generated.slice(0, 10)) : null;
}

/** One short line on the crop stage, only when the run carried stage fields. */
function stageTextOf(ctx: FieldContext): string | null {
  const { stage, request } = ctx.input;
  if (stage === undefined || stage === null) return null;
  const sowingGiven = request == null ? undefined : Boolean(request.sowing_date);
  return summarizeStage({ ...stage, stage_note: null }, sowingGiven)?.line ?? null;
}

/** The sowing date, or null when it is missing, invalid or after the analysis period (a typo). */
function sowingDateOf(sowing: string | null | undefined, end: string | undefined): string | null {
  const sown = safeDate(sowing);
  const last = safeDate(end);
  return sown !== null && last !== null && sown > last ? null : sown;
}

/**
 * One line on the ML crop identification ("ML crop identification: 12 fields · crops:
 * Sorghum (5), Gram (4)"), or null when the panel never ran it (no ML result, or no crop
 * identified in it).
 */
function mlLineOf(ctx: FieldContext): string | null {
  const ml = ctx.input.mlResult;
  if (ml === undefined || ml === null) return null;
  const crops = mlCropSummaries(ml);
  if (crops.length === 0) return null;
  const fields = mlFieldCount(ml);
  const cropList = crops.map((crop) => `${crop.crop} (${String(crop.farms)})`).join(', ');
  return `ML crop identification: ${String(fields)} fields · crops: ${cropList}`;
}

export function buildHeader(ctx: FieldContext): SummaryHeader {
  const request = ctx.input.request;
  const fromRequest = cropNames(request?.crop_category ?? '');
  const fromForm = cropNames(ctx.input.cropName ?? '');
  // The picked crop names the field only when it is in the crop group the result was run with.
  const { crop, category } =
    fromForm.crop !== null &&
    fromForm.category !== null &&
    fromForm.category === fromRequest.category
      ? fromForm
      : fromRequest;
  const gridSize = request?.grid_size;
  return {
    title: SUMMARY_TITLE,
    crop,
    cropCategory: category,
    areaHa: ctx.fieldHa === null ? null : Math.round(ctx.fieldHa * 100) / 100,
    cellCount: ctx.cells.length,
    gridSizeM: typeof gridSize === 'number' && Number.isFinite(gridSize) ? gridSize : null,
    periodStart: safeDate(request?.start_date),
    periodEnd: safeDate(request?.end_date),
    sowingDate: sowingDateOf(request?.sowing_date, request?.end_date),
    // Null for an average of passes and for a pass that cloud hid completely (see `satellitePictureText`).
    satelliteDate: opticalUsable(ctx) ? pictureInfoOf(ctx.input).opticalDate : null,
    // Words for the "Satellite picture" fact: the pass and its age, an average, or no usable picture.
    satelliteText: satellitePictureText(ctx),
    forecastDate: forecastDateOf(ctx),
    stageText: stageTextOf(ctx),
    mlLine: mlLineOf(ctx),
    generatedAt: ctx.input.generatedAt.toISOString(),
  };
}
