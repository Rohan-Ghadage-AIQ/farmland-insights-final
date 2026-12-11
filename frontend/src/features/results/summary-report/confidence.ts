import {
  ALL_BAD_SHARE,
  CLOUD_LOWERS_CONFIDENCE,
  CLOUD_MAKES_LOW,
  SMALL_FIELD_HA,
  STALE_PICTURE_DAYS,
} from './config';
import type { FindingFacts } from './findings';
import {
  ageInDays,
  capitalise,
  coverageOf,
  opticalUsable,
  satellitePictureText,
  pct,
  pictureInfoOf,
  plural,
  shortDate,
  snap,
  type FieldContext,
} from './field-data';
import type { Confidence } from './model';

/**
 * How far to trust the report. Start High; lower one step for each reason (cloud over 20% of the
 * field, a picture older than 30 days, an average of pictures instead of one pass, a field under
 * 0.5 ha, an item that is mostly Bad with nothing to cross-check it). Low when more than half of the
 * field is hidden by cloud or there is no optical picture. A tiny field is capped at Medium.
 */

export const SATELLITE_LIMIT =
  'The satellite sees leaf colour and soil wetness only; it cannot see pests, disease or a nutrient shortage before the leaf changes.';

const LEVELS: readonly Confidence['level'][] = ['High', 'Medium', 'Low'];

export function buildConfidence(ctx: FieldContext, facts: FindingFacts): Confidence {
  const { opticalDate, composite } = pictureInfoOf(ctx.input);
  const ndvi = ctx.readings('ndvi');
  const hasOptical = opticalUsable(ctx);
  const hidden = hasOptical ? snap(1 - coverageOf(ctx, ndvi)) : 1;
  const age = opticalDate === null ? null : ageInDays(opticalDate, ctx.now);
  const noDate = opticalDate === null && !composite;

  const stale = age !== null && age > STALE_PICTURE_DAYS;
  const cloudy = hasOptical && hidden > CLOUD_LOWERS_CONFIDENCE;
  const smallField = ctx.fieldHa !== null && ctx.fieldHa < SMALL_FIELD_HA;
  const mostlyBad = [facts.vigourBadShare, facts.chlorophyllBadShare, facts.waterBadShare].some(
    (share) => share !== null && share >= ALL_BAD_SHARE,
  );
  const unchecked = mostlyBad && !facts.anomalyAvailable;

  const steps = [cloudy, stale, composite && hasOptical, smallField, unchecked].filter(
    Boolean,
  ).length;
  const forcedLow = !hasOptical || noDate || hidden > CLOUD_MAKES_LOW;
  let rank = forcedLow ? 2 : Math.min(2, steps);
  // A tiny field mixes field and surroundings in every edge pixel: never fully trusted.
  if (ctx.tiny) rank = Math.max(rank, 1);
  const level = LEVELS[rank] ?? 'Low';

  // What the picture is, from the same words as the header.
  let picture: string;
  let cloud = '';
  if (!hasOptical) {
    picture = capitalise(satellitePictureText(ctx));
  } else if (opticalDate !== null) {
    picture = `One clear picture from ${shortDate(opticalDate, ctx.now)}${
      age === null ? '' : age === 0 ? ' (taken today)' : ` (${plural(age, 'day')} old)`
    }`;
    cloud = `; ${pct(hidden)} hidden by cloud`;
  } else if (composite) {
    // An average of many passes: the share of cloud is not a single figure, so only gaps are named.
    picture = capitalise(satellitePictureText(ctx));
    cloud = hidden > 0 ? `; ${pct(hidden)} of the field had no clear picture` : '';
  } else {
    picture = 'The date of the satellite picture is not known';
    cloud = `; ${pct(hidden)} hidden by cloud`;
  }

  const extras: string[] = [];
  if (stale) extras.push('The picture is old.');
  if (smallField) extras.push('The field is very small.');
  if (ctx.tiny) extras.push('Edge squares mix field and surroundings.');
  if (unchecked) extras.push('Low readings everywhere, with nothing to compare them with.');
  if (hasOptical && hidden > CLOUD_MAKES_LOW) extras.push('Most of the field is hidden.');

  return {
    level,
    line: [`Confidence: ${level}. ${picture}${cloud}.`, ...extras].join(' '),
    limit: SATELLITE_LIMIT,
  };
}
