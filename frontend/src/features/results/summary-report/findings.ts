import { RATING_SYMBOLS } from '@/domain';
import { BAND_WORD } from '../ratings';
import { anomalyBandOf, type AnomalyBand } from '../report-pages';
import { bandLabels, bandOf, type BandRating } from '../report-indices';
import {
  ALL_BAD_SHARE,
  BARE_SOIL_NDVI,
  BAD_SHARE_LOWERS_BAND,
  DENSE_CANOPY_NDVI,
  DENSE_CROP_NDVI,
  HISTORY_MIN_YEARS,
  NDVI_LEVELS_OFF,
  NOT_AVAILABLE_BELOW_COVERAGE,
  PARTLY_HIDDEN_BELOW_COVERAGE,
  RADAR_OPTICAL_DISAGREE_SHARE,
  RELATIVELY_LOWER_SHARE,
  SAME_AREA_OVERLAP,
  TERRAIN_LOW_SPOT_M,
  TERRAIN_SLOPING_DEG,
  WET_NOTE_SHARE,
} from './config';
import {
  NEUTRAL_SYMBOLS,
  areaOf,
  bandShares,
  type BandShares,
  bandsOfIndex,
  coverageOf,
  isBelowUsual,
  lowered,
  maxOf,
  minOf,
  num,
  pct,
  plural,
  shareWhere,
  shortDate,
  snap,
  signed,
  weightedMean,
  pictureInfoOf,
  type FieldContext,
  type Reading,
} from './field-data';
import type { Finding, NotChecked, Rated } from './model';
import { LARGE_AREA_NAME, type ZoneInfo } from './zones';
import { EXPECTED_FOR_AGE, YOUNG_LEAF_TEXT, youngCropCoverText, youngCropOf } from './young-crop';

/**
 * The findings: crop vigour, how it compares with usual, water, leaf chlorophyll and (when there is
 * per-cell terrain) the shape of the ground. Each is one short plain-word paragraph from the spec's
 * templates. Every figure is area-weighted and uses only cells with a value.
 */

export interface FindingFacts {
  /** Share (0 to 1) of the vigour readings' area that is Bad, or null without vigour. */
  readonly vigourBadShare: number | null;
  readonly chlorophyllBadShare: number | null;
  readonly waterBadShare: number | null;
  /** The comparison with usual could be made (a cross-check for "all bad"). */
  readonly anomalyAvailable: boolean;
  readonly anomalyBand: AnomalyBand | null;
  /** Mean crop vigour (NDVI), or null. */
  readonly meanNdvi: number | null;
}

export interface FindingsResult {
  readonly findings: readonly Finding[];
  /** One line per part that could not be checked. */
  readonly missing: readonly NotChecked[];
  readonly facts: FindingFacts;
}

const NOT_RATED: Rated = { word: 'Not rated', symbol: '–', band: 'none' };

const ratedOf = (band: BandRating): Rated => ({
  word: BAND_WORD[band],
  symbol: RATING_SYMBOLS[band],
  band,
});

const NEUTRAL_BAND: Readonly<Record<BandRating, 'dry' | 'adequate' | 'wet'>> = {
  bad: 'dry',
  medium: 'adequate',
  good: 'wet',
};

const join = (...parts: readonly (string | null | false)[]): string =>
  parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' ');

/** Why there is no optical reading at all: a pass that cloud hid, or no pass. */
function noPicture(ctx: FieldContext): string {
  const { opticalDate } = pictureInfoOf(ctx.input);
  return opticalDate === null
    ? 'no clear satellite picture of the field in this period'
    : `the ${shortDate(opticalDate, ctx.now)} pass was hidden by cloud, so there is no usable picture`;
}

/** "only 12% of the field could be read" / the no-picture reason. */
function coverageReason(ctx: FieldContext, readings: readonly Reading[], none: string): string {
  return readings.length === 0
    ? none
    : `only ${pct(coverageOf(ctx, readings))} of the field could be read (the rest is hidden by cloud)`;
}

// ---------------------------------------------------------------------------------------------
// Compared with usual
// ---------------------------------------------------------------------------------------------

interface AnomalyOutcome {
  /** Null when the comparison is not available: the part is then listed once, in "not checked". */
  readonly finding: Finding | null;
  readonly missing: NotChecked | null;
  readonly band: AnomalyBand | null;
}

const ANOMALY_RATING: Readonly<
  Record<AnomalyBand, { word: string; symbol: string; band: Rated['band']; text: string }>
> = {
  well_below: { word: 'Well below usual', symbol: '▼▼', band: 'bad', text: 'well below' },
  below: { word: 'Below usual', symbol: '▼', band: 'medium', text: 'below' },
  normal: { word: 'Near usual', symbol: '●', band: 'good', text: 'near' },
  above: { word: 'Above usual', symbol: '▲', band: 'good', text: 'above' },
};

/** Fixed plain sentences: the server's own reason texts are never printed. */
const HISTORY_STATUS_REASON: Readonly<Record<'building' | 'not_started' | 'unavailable', string>> =
  {
    building: 'not ready yet; this field’s history is still being built.',
    not_started: 'not ready yet; this field’s history has not been set up.',
    unavailable: 'not available; no history is set up for this field.',
  };

const ANOMALY_TITLE = 'Compared with usual';
/** The same name in the findings and in "what we could not check". */
export const ANOMALY_WHAT = ANOMALY_TITLE;

function missingAnomaly(reason: string): AnomalyOutcome {
  return { finding: null, missing: { what: ANOMALY_WHAT, reason }, band: null };
}

function buildAnomaly(ctx: FieldContext): AnomalyOutcome {
  const history = ctx.input.history;
  if (history != null && history.status !== 'ready') {
    return missingAnomaly(HISTORY_STATUS_REASON[history.status]);
  }
  if (history != null && history.years_used < HISTORY_MIN_YEARS) {
    return missingAnomaly(
      `needs at least ${String(HISTORY_MIN_YEARS)} earlier years; this field has ${String(history.years_used)}.`,
    );
  }
  const z = ctx.readings('ndvi_anomaly_z');
  if (z.length === 0 || coverageOf(ctx, z) < NOT_AVAILABLE_BELOW_COVERAGE) {
    return missingAnomaly(
      z.length === 0
        ? history == null
          ? 'no comparison with past years was returned.'
          : 'no comparison could be made for this picture.'
        : `${coverageReason(ctx, z, '')}.`,
    );
  }

  const zMean = weightedMean(z);
  if (zMean === null) return missingAnomaly('no comparison could be made for this picture.');
  const differences = ctx.readings('ndvi_anomaly');
  const differenceMean = weightedMean(differences);
  const differenceOf = new Map(differences.map((r) => [r.index, r.value]));

  // "Below usual" needs both the z-score and the NDVI difference (flag F5).
  let band = anomalyBandOf(zMean);
  if ((band === 'below' || band === 'well_below') && !isBelowUsual(zMean, differenceMean)) {
    band = 'normal';
  }
  const belowShare = areaShareBelow(z, differenceOf);
  const rating = ANOMALY_RATING[band];
  const years =
    history != null && history.years_used > 0 ? ` (${plural(history.years_used, 'year')})` : '';
  const difference = differenceMean === null ? '' : ` (${signed(differenceMean)} NDVI)`;
  const partly = coverageOf(ctx, z) < PARTLY_HIDDEN_BELOW_COVERAGE;
  const sentence = join(
    `Compared with this field’s usual for these dates${years}, growth is ${rating.text} usual${difference}.`,
    belowShare > 0 && `${pct(belowShare)} of the field is below usual.`,
    partly && 'Only part of the field could be compared.',
  );
  return {
    finding: {
      id: 'vs_usual',
      title: ANOMALY_TITLE,
      sentence,
      rated: partly ? NOT_RATED : { word: rating.word, symbol: rating.symbol, band: rating.band },
      available: true,
    },
    missing: null,
    band,
  };
}

function areaShareBelow(z: readonly Reading[], differenceOf: ReadonlyMap<number, number>): number {
  const total = areaOf(z);
  if (total === 0) return 0;
  const below = z
    .filter((r) => isBelowUsual(r.value, differenceOf.get(r.index) ?? null))
    .reduce((sum, r) => sum + r.area, 0);
  return below / total;
}

// ---------------------------------------------------------------------------------------------
// Crop vigour
// ---------------------------------------------------------------------------------------------

interface VigourOutcome {
  readonly finding: Finding | null;
  readonly missing: NotChecked | null;
  readonly badShare: number | null;
  readonly mean: number | null;
}

/** One name per thing: the finding, the area score, the map and the zone flags all say "Crop cover". */
export const VIGOUR_TITLE = 'Crop cover';
/** The "could not check" line for all the optical readings (crop cover, leaf health, crop water). */
export const OPTICAL_WHAT = 'Crop cover, leaf health and crop water';

function buildVigour(
  ctx: FieldContext,
  zones: readonly ZoneInfo[],
  anomaly: AnomalyOutcome,
): VigourOutcome {
  const all = ctx.readings('ndvi');
  const coverage = coverageOf(ctx, all);
  if (all.length === 0 || coverage < NOT_AVAILABLE_BELOW_COVERAGE) {
    const reason = `${coverageReason(ctx, all, noPicture(ctx))}.`;
    return { finding: null, missing: { what: OPTICAL_WHAT, reason }, badShare: null, mean: null };
  }
  const bands = bandsOfIndex('ndvi');
  const mean = weightedMean(all);
  if (mean === null) {
    return {
      finding: null,
      missing: { what: OPTICAL_WHAT, reason: `${noPicture(ctx)}.` },
      badShare: null,
      mean: null,
    };
  }
  const shares = bandShares(all, bands);

  if (coverage < PARTLY_HIDDEN_BELOW_COVERAGE) {
    return {
      finding: {
        id: 'vigour',
        title: VIGOUR_TITLE,
        sentence: `${VIGOUR_TITLE} (NDVI ${num(mean)}) is partly hidden: only ${pct(coverage)} of the field could be read.`,
        rated: NOT_RATED,
        available: true,
      },
      missing: null,
      badShare: shares.bad,
      mean,
    };
  }

  const band = lowered(bandOf(bands, mean), shares.bad, BAD_SHARE_LOWERS_BAND);
  const young = youngCropOf(ctx.input);
  if (young !== null && band === 'bad') {
    // Low cover on a young crop is expected: no Bad rating, just the emergence check.
    return {
      finding: {
        id: 'vigour',
        title: VIGOUR_TITLE,
        sentence: `${VIGOUR_TITLE} reads low (NDVI ${num(mean)}). ${youngCropCoverText(young)}`,
        rated: EXPECTED_FOR_AGE,
        available: true,
      },
      missing: null,
      badShare: shares.bad,
      mean,
    };
  }
  const first = `${VIGOUR_TITLE} is ${BAND_WORD[band]} (NDVI ${num(mean)}).`;
  const bareSoil = bareSoilNote(ctx, mean);
  const single = all.length === 1 || ctx.cells.length === 1;

  let second: string;
  if (single) {
    second = 'The field is too small to show differences inside it.';
  } else if (shares.bad === 0) {
    const low = minOf(all);
    const high = maxOf(all);
    second =
      low !== null && high !== null
        ? `No weak areas found (lowest ${num(low)}, highest ${num(high)}).`
        : 'No weak areas found.';
    if (mean >= NDVI_LEVELS_OFF) {
      second = join(second, 'NDVI levels off in dense crops; leaf health is the better check.');
    }
  } else if (shares.bad >= ALL_BAD_SHARE) {
    second = join(
      `${VIGOUR_TITLE} looks low across the whole field.`,
      'Check whether that is expected (just sown, harvested, fallow).',
      anomaly.band === null
        ? false
        : anomaly.band === 'normal' || anomaly.band === 'above'
          ? 'Growth is near this field’s usual for the season, so it may not be a problem.'
          : 'Growth is also below this field’s usual.',
    );
  } else {
    second = `${pct(shares.bad)} of the field is Bad${mostlyIn(zones, all)}.`;
  }
  return {
    finding: {
      id: 'vigour',
      title: VIGOUR_TITLE,
      sentence: join(first, second, bareSoil, disagreement(ctx, shares)),
      rated: ratedOf(band),
      available: true,
    },
    missing: null,
    badShare: shares.bad,
    mean,
  };
}

/** ", mostly in the north-east part" when the biggest zone holds most of the Bad area. */
function mostlyIn(zones: readonly ZoneInfo[], all: readonly Reading[]): string {
  const first = zones[0];
  if (first === undefined) return '';
  const bands = bandsOfIndex('ndvi');
  const badArea = areaOf(all.filter((r) => bandOf(bands, r.value) === 'bad'));
  if (badArea === 0 || snap(areaOf(first.members) / badArea) < SAME_AREA_OVERLAP) return '';
  return first.zone.name === LARGE_AREA_NAME
    ? ', spread over a large area'
    : `, mostly in the ${first.zone.name.toLowerCase()}`;
}

/**
 * Radar says dense crop while the optical picture says bare ground (or the other way round): say so,
 * once, and send the reader to the field. Both must hold on at least `RADAR_OPTICAL_DISAGREE_SHARE`.
 */
function disagreement(ctx: FieldContext, optical: BandShares): string | false {
  const radar = ctx.readings('rvi');
  if (radar.length === 0 || coverageOf(ctx, radar) < PARTLY_HIDDEN_BELOW_COVERAGE) return false;
  const shares = bandShares(radar, bandsOfIndex('rvi'));
  const limit = RADAR_OPTICAL_DISAGREE_SHARE;
  const disagree =
    (shares.good >= limit && optical.bad >= limit) ||
    (shares.bad >= limit && optical.good >= limit);
  return disagree
    ? 'The radar and the optical picture disagree about crop cover; walk the field to see which is right.'
    : false;
}

/** When bare soil shows (low NDVI), the soil-corrected reading says more. */
function bareSoilNote(ctx: FieldContext, meanNdvi: number): string | false {
  if (meanNdvi >= BARE_SOIL_NDVI) return false;
  const msavi2 = ctx.readings('msavi2');
  const mean = weightedMean(msavi2);
  if (mean === null || coverageOf(ctx, msavi2) < PARTLY_HIDDEN_BELOW_COVERAGE) return false;
  const band = bandOf(bandsOfIndex('msavi2'), mean);
  return `Bare soil shows between the plants; allowing for the soil, crop cover reads ${BAND_WORD[band]} (${num(mean)}).`;
}

// ---------------------------------------------------------------------------------------------
// Water
// ---------------------------------------------------------------------------------------------

interface WaterOutcome {
  readonly finding: Finding | null;
  readonly missing: readonly NotChecked[];
  readonly badShare: number | null;
}

export const WATER_TITLE = 'Water';
export const SOIL_WHAT = 'Soil moisture (radar)';
export const CROP_WATER_WHAT = 'Crop water content';

/** Fixed plain sentence: the server's own radar reasons are never printed. */
function radarMissingReason(ctx: FieldContext): string {
  return ctx.input.radar == null
    ? 'no radar soil moisture was returned.'
    : 'no usable radar picture of this field for these dates.';
}

function buildWater(ctx: FieldContext, meanNdvi: number | null): WaterOutcome {
  const missing: NotChecked[] = [];
  const radar = ctx.input.radar;
  const dateOfRadar = pictureInfoOf(ctx.input).radarDate;

  // Soil moisture from radar.
  const rsm = ctx.readings('rsm');
  const rsmCoverage = coverageOf(ctx, rsm);
  let rsmSentence: string | null = null;
  let rsmRated: Rated | null = null;
  if (
    radar?.confidence === 'unavailable' ||
    rsm.length === 0 ||
    rsmCoverage < NOT_AVAILABLE_BELOW_COVERAGE
  ) {
    missing.push({
      what: SOIL_WHAT,
      reason:
        radar?.confidence === 'unavailable' || rsm.length === 0
          ? radarMissingReason(ctx)
          : `${coverageReason(ctx, rsm, '')}.`,
    });
  } else {
    const bands = bandsOfIndex('rsm');
    const mean = weightedMean(rsm);
    const where = dateOfRadar === null ? 'radar' : `radar, ${shortDate(dateOfRadar, ctx.now)}`;
    if (mean !== null && rsmCoverage < PARTLY_HIDDEN_BELOW_COVERAGE) {
      rsmSentence = `Soil moisture (${where}) is partly hidden: only ${pct(rsmCoverage)} of the field could be read.`;
    } else if (mean !== null) {
      const slot = bandOf(bands, mean);
      const word = bandLabels(bands)[slot].toLowerCase();
      const neutral = NEUTRAL_BAND[slot];
      const symbol = NEUTRAL_SYMBOLS[neutral];
      const dry = shareWhere(rsm, (v) => bandOf(bands, v) === 'bad');
      const wet = shareWhere(rsm, (v) => bandOf(bands, v) === 'good');
      rsmRated = { word: capitalWord(word), symbol, band: neutral };
      const hedge = radar?.confidence === 'low';
      rsmSentence = join(
        hedge
          ? `Soil moisture (${where}) is only a rough guide: it looks ${word} ${symbol} compared with this field’s own last two years.`
          : `Soil moisture (${where}) is ${word} ${symbol} compared with this field’s own last two years.`,
        dry > 0 && `${pct(dry)} of the field is dry.`,
        wet >= WET_NOTE_SHARE && `${pct(wet)} of the field is wet.`,
        meanNdvi !== null &&
          meanNdvi > DENSE_CROP_NDVI &&
          'A dense crop hides some of the soil signal.',
      );
    }
  }

  // Crop water content.
  const ndmi = ctx.readings('ndmi');
  const ndmiCoverage = coverageOf(ctx, ndmi);
  let ndmiSentence: string | null = null;
  let ndmiRated: Rated | null = null;
  let badShare: number | null = null;
  const ndmiMean = weightedMean(ndmi);
  if (ndmiMean === null || ndmiCoverage < NOT_AVAILABLE_BELOW_COVERAGE) {
    missing.push({
      what: CROP_WATER_WHAT,
      reason: `${coverageReason(ctx, ndmi, noPicture(ctx))}.`,
    });
  } else if (ndmiCoverage < PARTLY_HIDDEN_BELOW_COVERAGE) {
    ndmiSentence = `Crop water content (NDMI ${num(ndmiMean)}) is partly hidden: only ${pct(ndmiCoverage)} of the field could be read.`;
  } else {
    const bands = bandsOfIndex('ndmi');
    const shares = bandShares(ndmi, bands);
    badShare = shares.bad;
    const band = lowered(bandOf(bands, ndmiMean), shares.bad, BAD_SHARE_LOWERS_BAND);
    ndmiRated = ratedOf(band);
    ndmiSentence = `Crop water content (NDMI) is ${BAND_WORD[band]} ${RATING_SYMBOLS[band]}.`;
  }

  if (rsmSentence === null && ndmiSentence === null) {
    return { finding: null, missing, badShare: null };
  }
  return {
    finding: {
      id: 'water',
      title: WATER_TITLE,
      sentence: join(rsmSentence, ndmiSentence),
      rated: ndmiRated ?? rsmRated ?? NOT_RATED,
      available: true,
    },
    missing,
    badShare,
  };
}

const capitalWord = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

// ---------------------------------------------------------------------------------------------
// Leaf chlorophyll
// ---------------------------------------------------------------------------------------------

interface ChlorophyllOutcome {
  readonly finding: Finding | null;
  readonly missing: NotChecked | null;
  readonly badShare: number | null;
}

/** One name per thing: the finding and the area score both say "Leaf health". */
export const CHLOROPHYLL_TITLE = 'Leaf health';

function buildChlorophyll(
  ctx: FieldContext,
  zones: readonly ZoneInfo[],
  meanNdvi: number | null,
): ChlorophyllOutcome {
  const all = ctx.readings('ndre');
  const coverage = coverageOf(ctx, all);
  const mean = weightedMean(all);
  if (mean === null || coverage < NOT_AVAILABLE_BELOW_COVERAGE) {
    const reason = `${coverageReason(ctx, all, noPicture(ctx))}.`;
    return { finding: null, missing: { what: CHLOROPHYLL_TITLE, reason }, badShare: null };
  }
  const bands = bandsOfIndex('ndre');
  const shares = bandShares(all, bands);
  if (coverage < PARTLY_HIDDEN_BELOW_COVERAGE) {
    return {
      finding: {
        id: 'chlorophyll',
        title: CHLOROPHYLL_TITLE,
        sentence: `${CHLOROPHYLL_TITLE} (NDRE ${num(mean)}) is partly hidden: only ${pct(coverage)} of the field could be read.`,
        rated: NOT_RATED,
        available: true,
      },
      missing: null,
      badShare: shares.bad,
    };
  }

  const band = lowered(bandOf(bands, mean), shares.bad, BAD_SHARE_LOWERS_BAND);
  if (band === 'bad' && youngCropOf(ctx.input) !== null) {
    return {
      finding: {
        id: 'chlorophyll',
        title: CHLOROPHYLL_TITLE,
        sentence: `${CHLOROPHYLL_TITLE} (leaf colour) reads low (NDRE ${num(mean)}). ${YOUNG_LEAF_TEXT}`,
        rated: EXPECTED_FOR_AGE,
        available: true,
      },
      missing: null,
      badShare: shares.bad,
    };
  }
  const weak = all.filter((r) => bandOf(bands, r.value) === 'bad');
  let where: string | false = false;
  if (ctx.tiny || all.length === 1) where = false;
  else if (shares.bad === 0) where = 'No weak areas found.';
  else if (shares.bad >= ALL_BAD_SHARE) where = 'Low across the whole field.';
  else where = lowestIn(ctx, weak, zones);

  return {
    finding: {
      id: 'chlorophyll',
      title: CHLOROPHYLL_TITLE,
      sentence: join(
        `${CHLOROPHYLL_TITLE} (leaf colour) is ${BAND_WORD[band]} (NDRE ${num(mean)}).`,
        where,
        relativelyLower(ctx, meanNdvi),
      ),
      rated: ratedOf(band),
      available: true,
    },
    missing: null,
    badShare: shares.bad,
  };
}

/** "Lowest in the same area as zone A." or "Lowest in the north-east part." */
function lowestIn(
  ctx: FieldContext,
  weak: readonly Reading[],
  zones: readonly ZoneInfo[],
): string | false {
  const weakArea = areaOf(weak);
  if (weakArea === 0) return false;
  let best: { letter: string; share: number } | null = null;
  for (const { zone, members } of zones) {
    const indexes = new Set(members.map((m) => m.index));
    const overlap = snap(areaOf(weak.filter((r) => indexes.has(r.index))) / weakArea);
    if (best === null || overlap > best.share) best = { letter: zone.letter, share: overlap };
  }
  if (best !== null && best.share >= SAME_AREA_OVERLAP) {
    return `Lowest in the same area as zone ${best.letter}.`;
  }
  const region = ctx.regionOf(weak);
  return region === null ? false : `Lowest in the ${region}.`;
}

/** The unrated chlorophyll index in a dense crop: where it is relatively lower, with no rating. */
function relativelyLower(ctx: FieldContext, meanNdvi: number | null): string | false {
  if (ctx.tiny || meanNdvi === null || meanNdvi < DENSE_CANOPY_NDVI) return false;
  const cire = ctx.readings('cire');
  if (cire.length === 0 || coverageOf(ctx, cire) < PARTLY_HIDDEN_BELOW_COVERAGE) return false;
  const sorted = [...cire].sort((a, b) => a.value - b.value);
  const target = areaOf(cire) * RELATIVELY_LOWER_SHARE;
  const lowest: Reading[] = [];
  let sum = 0;
  for (const reading of sorted) {
    lowest.push(reading);
    sum += reading.area;
    if (sum >= target) break;
  }
  const region = ctx.regionOf(lowest);
  return region === null
    ? false
    : `In this dense crop, leaf health is relatively lower in the ${region}.`;
}

// ---------------------------------------------------------------------------------------------
// Terrain
// ---------------------------------------------------------------------------------------------

/** The same name in the findings and in "what we could not check". */
export const TERRAIN_TITLE = 'Slope and low spots';

function buildTerrain(ctx: FieldContext): Finding | null {
  // Only with per-cell terrain; a tiny field has too few 30 m pixels to say anything.
  if (ctx.tiny || ctx.input.terrain?.per_cell_available === false) return null;
  const relative = ctx.readings('relative_elevation_m');
  const slope = ctx.readings('slope_deg');
  if (relative.length === 0 && slope.length === 0) return null;

  const slopeMean = weightedMean(slope);
  const ground = slopeMean === null ? null : slopeMean >= TERRAIN_SLOPING_DEG ? 'sloping' : 'flat';
  const lowSpots = relative.filter((r) => r.value <= TERRAIN_LOW_SPOT_M);
  const lowShare =
    relative.length === 0 ? null : shareWhere(relative, (v) => v <= TERRAIN_LOW_SPOT_M);
  const depth = `${num(Math.abs(TERRAIN_LOW_SPOT_M), 0)} m`;

  let sentence: string;
  if (lowShare !== null && lowShare > 0) {
    const region = ctx.regionOf(lowSpots);
    sentence = `Ground is ${ground ?? 'uneven'}; ${pct(lowShare)} lies ${depth} or more below its surroundings (water may collect)${region === null ? '' : `, in the ${region}`}.`;
  } else if (lowShare === 0) {
    sentence = `Ground is ${ground ?? 'flat'}; no clear low spots.`;
  } else {
    sentence = `Ground is ${ground ?? 'flat'}.`;
  }
  return {
    id: 'terrain',
    title: TERRAIN_TITLE,
    sentence,
    rated: NOT_RATED,
    available: true,
  };
}

// ---------------------------------------------------------------------------------------------
// All findings
// ---------------------------------------------------------------------------------------------

/** Order of the spec: vigour, versus usual, water, chlorophyll, terrain. */
export function buildFindings(ctx: FieldContext, zones: readonly ZoneInfo[]): FindingsResult {
  const anomaly = buildAnomaly(ctx);
  const vigour = buildVigour(ctx, zones, anomaly);
  const water = buildWater(ctx, vigour.mean);
  const chlorophyll = buildChlorophyll(ctx, zones, vigour.mean);
  const terrain = buildTerrain(ctx);

  // A part that is not available is listed once, in "could not check", and not as a finding.
  const findings = [
    vigour.finding,
    anomaly.finding,
    water.finding,
    chlorophyll.finding,
    terrain,
  ].filter((finding): finding is Finding => finding !== null);
  // No optical picture at all: one line for crop cover, leaf health and crop water together.
  const noOptical = vigour.missing?.what === OPTICAL_WHAT;
  const missing: NotChecked[] = [
    ...(vigour.missing === null ? [] : [vigour.missing]),
    ...(anomaly.missing === null ? [] : [anomaly.missing]),
    ...water.missing.filter((line) => !(noOptical && line.what === CROP_WATER_WHAT)),
    ...(chlorophyll.missing === null || noOptical ? [] : [chlorophyll.missing]),
  ];
  return {
    findings,
    missing,
    facts: {
      vigourBadShare: vigour.badShare,
      chlorophyllBadShare: chlorophyll.badShare,
      waterBadShare: water.badShare,
      anomalyAvailable: anomaly.band !== null,
      anomalyBand: anomaly.band,
      meanNdvi: vigour.mean,
    },
  };
}
