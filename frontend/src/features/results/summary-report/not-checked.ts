import {
  CHLOROPHYLL_TITLE,
  CROP_WATER_WHAT,
  OPTICAL_WHAT,
  SOIL_WHAT,
  TERRAIN_TITLE,
  type FindingsResult,
} from './findings';
import { cutText, type FieldContext } from './field-data';
import type { AreaScore, NotChecked } from './model';

/**
 * "What we could not check": one plain line per missing part, with the reason. Never a blank or a
 * zero. Parts that already say why in a finding (vigour, comparison with past years, water,
 * chlorophyll) come from the findings; the rest (satellite date, terrain, pictures, forecast, area
 * scores without data) are added here.
 */

/** Which "could not check" lines already explain an area score that has no data. */
const COVERED_BY_FINDING: Readonly<Record<string, readonly string[]>> = {
  'Crop cover': [OPTICAL_WHAT],
  'Leaf health': [CHLOROPHYLL_TITLE, OPTICAL_WHAT],
  Water: [SOIL_WHAT, CROP_WATER_WHAT],
};

/** At most this many lines; the rest are merged into one. */
const MAX_LINES = 5;

/** Fixed plain sentences: the server's own note on the terrain is never printed. */
function terrainLine(ctx: FieldContext): NotChecked | null {
  const terrain = ctx.input.terrain;
  if (terrain != null && !terrain.per_cell_available) {
    return {
      what: TERRAIN_TITLE,
      reason: `the field is too small (under ${cutText(terrain.min_field_area_ha)} ha) for the 30 m height data.`,
    };
  }
  const hasValues =
    ctx.readings('relative_elevation_m').length > 0 || ctx.readings('slope_deg').length > 0;
  if (ctx.tiny && hasValues) {
    return {
      what: TERRAIN_TITLE,
      reason: 'the field is too small for reliable slope and low-spot numbers.',
    };
  }
  return null;
}

function layerLines(ctx: FieldContext): NotChecked[] {
  const layers = ctx.input.layers;
  if (layers == null) return [];
  const lines: NotChecked[] = [];
  if (!layers.some((layer) => layer.id === 'rgb')) {
    lines.push({
      what: 'True colour satellite picture',
      reason: 'the server did not return one for this field.',
    });
  }
  if (
    ctx.input.terrain?.per_cell_available === true &&
    !layers.some((layer) => layer.id === 'dem')
  ) {
    lines.push({
      what: 'Terrain picture',
      reason: 'the server did not return one for this field.',
    });
  }
  return lines;
}

function forecastLine(ctx: FieldContext): NotChecked | null {
  const forecast = ctx.input.forecast;
  if (forecast != null && forecast.forecast.length > 0) return null;
  return {
    what: 'Weather forecast',
    reason: 'not available. Check a local forecast before irrigating or spraying.',
  };
}

export function buildNotChecked(
  ctx: FieldContext,
  results: FindingsResult,
  areaScores: readonly AreaScore[],
): NotChecked[] {
  const lines: NotChecked[] = [...results.missing];

  const terrain = terrainLine(ctx);
  if (terrain !== null) lines.push(terrain);

  const covered = new Set(results.missing.map((line) => line.what));
  for (const score of areaScores) {
    if (score.rated.band !== 'none') continue;
    const via = COVERED_BY_FINDING[score.name];
    if (via?.some((what) => covered.has(what)) === true) continue;
    lines.push({
      what: score.name,
      reason: 'no data for this field in this period.',
    });
  }

  lines.push(...layerLines(ctx));
  const forecast = forecastLine(ctx);
  if (forecast !== null) lines.push(forecast);

  // One line per part, and not too many.
  const seen = new Set<string>();
  const unique = lines.filter((line) => {
    if (seen.has(line.what)) return false;
    seen.add(line.what);
    return true;
  });
  if (unique.length <= MAX_LINES) return unique;
  const rest = unique.slice(MAX_LINES - 1);
  return [
    ...unique.slice(0, MAX_LINES - 1),
    { what: 'Other parts', reason: `${rest.map((line) => line.what).join(', ')}: not available.` },
  ];
}
