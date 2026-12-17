import { NO_VALUE, areaHectares, formatNumber, hasMetricValue } from '@/domain';
import type { GridAnalysisFeature } from '@/domain';
import type { ReportInput } from '../report';
import { safeDate } from '../report-html';
import { REPORT_INDEX_GROUPS, bandOf, type BandRating, type IndexBands } from '../report-indices';
import {
  BELOW_USUAL_DIFFERENCE,
  BELOW_USUAL_Z,
  COMPOSITE_MAX_SCENES,
  NOT_AVAILABLE_BELOW_COVERAGE,
} from './config';
import { bboxOf, centroidOf, regionName, type Bbox } from './geometry';

/**
 * What the content engine reads from the analysis: one value per cell with the cell's area as its
 * weight. Every figure of the short report is weighted by area (cells are clipped to the field, so
 * edge cells are smaller) and counts only cells that really have a value, never the 0.0 cluster score
 * the backend writes for "no data".
 */

/** One cell's value for a metric, with the cell's area (square metres) as its weight. */
export interface Reading {
  readonly cell: GridAnalysisFeature;
  readonly index: number;
  readonly value: number;
  readonly area: number;
}

export interface FieldContext {
  readonly input: ReportInput;
  readonly cells: readonly GridAnalysisFeature[];
  /** Area of each cell in square metres, in `cells` order. Always above zero. */
  readonly areas: readonly number[];
  /** Area of all cells in square metres. */
  readonly totalArea: number;
  /** Area of the whole field in hectares (the outline when given, else the cells). */
  readonly fieldHa: number | null;
  /** Fewer than 1 ha, or three cells or fewer. */
  readonly tiny: boolean;
  readonly now: Date;
  /** The bounding box of all cells, or null when it cannot be worked out. */
  readonly bbox: Bbox | null;
  /** The values of one metric per cell that has one. Cached. */
  readonly readings: (key: string) => readonly Reading[];
  /** Area-weighted centre [lng, lat] of some cells, or null. */
  readonly centreOf: (members: readonly Reading[]) => readonly [number, number] | null;
  /** Where those cells sit in a 3x3 split of the field, as a plain name ("north-east part"), or null. */
  readonly regionOf: (members: readonly Reading[]) => string | null;
}

/** Symbols for the radar soil moisture words: neutral, because a wetter soil is not always better. */
export const NEUTRAL_SYMBOLS = { dry: '○', adequate: '◐', wet: '●' } as const;

const SQUARE_METRES_PER_HECTARE = 10_000;

function cellAreaM2(cell: GridAnalysisFeature): number {
  const squareMetres =
    areaHectares({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: cell.geometry, properties: {} }],
    }) * SQUARE_METRES_PER_HECTARE;
  return Number.isFinite(squareMetres) && squareMetres > 0 ? squareMetres : 0;
}

/** Areas with every zero or broken area replaced, so a weight is never zero. */
function areasOf(cells: readonly GridAnalysisFeature[]): number[] {
  const raw = cells.map(cellAreaM2);
  const positive = raw.filter((area) => area > 0);
  const fallback =
    positive.length === 0 ? 1 : positive.reduce((sum, area) => sum + area, 0) / positive.length;
  return raw.map((area) => (area > 0 ? area : fallback));
}

export function createFieldContext(input: ReportInput): FieldContext {
  const cells = input.cells;
  const areas = areasOf(cells);
  const totalArea = areas.reduce((sum, area) => sum + area, 0);
  const farmHa =
    input.farm != null && input.farm.features.length > 0 ? areaHectares(input.farm) : null;
  const fieldHa =
    farmHa !== null && Number.isFinite(farmHa) && farmHa > 0
      ? farmHa
      : cells.length === 0
        ? null
        : totalArea / SQUARE_METRES_PER_HECTARE;
  const tiny = cells.length > 0 && (cells.length <= 3 || (fieldHa !== null && fieldHa < 1));
  const bbox = cells.length === 0 ? null : bboxOf(cells);

  const cache = new Map<string, readonly Reading[]>();
  const readings = (key: string): readonly Reading[] => {
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const found = cells.flatMap((cell, index): Reading[] => {
      const value = cell.properties.raw_metrics?.[key];
      return hasMetricValue(cell, key) && value !== undefined && Number.isFinite(value)
        ? [{ cell, index, value, area: areas[index] ?? 0 }]
        : [];
    });
    cache.set(key, found);
    return found;
  };

  const centres = new Map<number, readonly [number, number] | null>();
  const centreOfReading = (reading: Reading): readonly [number, number] | null => {
    if (!centres.has(reading.index)) centres.set(reading.index, centroidOf(reading.cell));
    return centres.get(reading.index) ?? null;
  };
  const centreOf = (members: readonly Reading[]): readonly [number, number] | null => {
    let sumX = 0;
    let sumY = 0;
    let sumW = 0;
    for (const member of members) {
      const centre = centreOfReading(member);
      if (centre === null) continue;
      sumX += centre[0] * member.area;
      sumY += centre[1] * member.area;
      sumW += member.area;
    }
    return sumW === 0 ? null : [sumX / sumW, sumY / sumW];
  };
  const regionOf = (members: readonly Reading[]): string | null => {
    const centre = centreOf(members);
    return bbox === null || centre === null ? null : regionName(centre, bbox);
  };

  return {
    input,
    cells,
    areas,
    totalArea,
    fieldHa,
    tiny,
    now: input.generatedAt,
    bbox,
    readings,
    centreOf,
    regionOf,
  };
}

// ---------------------------------------------------------------------------------------------
// Weighted figures
// ---------------------------------------------------------------------------------------------

/**
 * Rounds a share to nine decimals, so "exactly 20%" is not 0.2000000000000001 and the cut-offs
 * (`>`, `>=`) behave at their boundary.
 */
export const snap = (share: number): number => Math.round(share * 1e9) / 1e9;

export const areaOf = (readings: readonly Reading[]): number =>
  readings.reduce((sum, r) => sum + r.area, 0);

/** The area-weighted mean, or null without readings. */
export function weightedMean(readings: readonly Reading[]): number | null {
  const area = areaOf(readings);
  if (readings.length === 0 || area === 0) return null;
  return readings.reduce((sum, r) => sum + r.value * r.area, 0) / area;
}

/** The share (0 to 1) of the readings' area where `test` holds. */
export function shareWhere(readings: readonly Reading[], test: (value: number) => boolean): number {
  const area = areaOf(readings);
  if (area === 0) return 0;
  return snap(readings.filter((r) => test(r.value)).reduce((sum, r) => sum + r.area, 0) / area);
}

export interface BandShares {
  readonly good: number;
  readonly medium: number;
  readonly bad: number;
}

/** Shares (0 to 1) of the mapped area per Good / Medium / Bad band. */
export function bandShares(readings: readonly Reading[], bands: IndexBands): BandShares {
  return {
    good: shareWhere(readings, (v) => bandOf(bands, v) === 'good'),
    medium: shareWhere(readings, (v) => bandOf(bands, v) === 'medium'),
    bad: shareWhere(readings, (v) => bandOf(bands, v) === 'bad'),
  };
}

export function minOf(readings: readonly Reading[]): number | null {
  return readings.length === 0 ? null : Math.min(...readings.map((r) => r.value));
}

export function maxOf(readings: readonly Reading[]): number | null {
  return readings.length === 0 ? null : Math.max(...readings.map((r) => r.value));
}

/** How much of the field a reading set covers (0 to 1). */
export function coverageOf(ctx: FieldContext, readings: readonly Reading[]): number {
  return ctx.totalArea === 0 ? 0 : snap(Math.min(1, areaOf(readings) / ctx.totalArea));
}

/** The band of the mean, lowered one step when `badShare` is at or over the cut-off. */
export function lowered(band: BandRating, badShare: number, cutoff: number): BandRating {
  if (badShare < cutoff) return band;
  return band === 'good' ? 'medium' : 'bad';
}

/** The bands of an index of the report, by metric key. */
export function bandsOfIndex(key: string): IndexBands {
  const found = REPORT_INDEX_GROUPS.flatMap((group) => group.indices).find(
    (index) => index.key === key,
  )?.bands;
  if (found === undefined) throw new Error(`No bands for index ${key}`);
  return found;
}

/**
 * "Below usual" for a z-score and an NDVI difference (flag F5): both must agree. Without a
 * difference the z-score alone decides.
 */
export function isBelowUsual(z: number, difference: number | null): boolean {
  return z <= BELOW_USUAL_Z && (difference === null || difference <= BELOW_USUAL_DIFFERENCE);
}

// ---------------------------------------------------------------------------------------------
// Satellite dates
// ---------------------------------------------------------------------------------------------

export interface PictureInfo {
  /** The Sentinel-2 pass the indices come from (YYYY-MM-DD), or null. */
  readonly opticalDate: string | null;
  /** The Sentinel-1 pass of the soil moisture, or null. */
  readonly radarDate: string | null;
  /** No single pass was chosen: the backend averaged up to 12 pictures of the period (`imagery` is null). */
  readonly composite: boolean;
}

export function pictureInfoOf(input: ReportInput): PictureInfo {
  const imagery = input.imagery;
  const opticalDate = safeDate(imagery?.optical_date);
  const radarDate = safeDate(input.radar?.date) ?? safeDate(imagery?.radar_date);
  // No single pass was asked for and none is named: the backend averaged the period's pictures. It
  // reports this as `imagery: null` (or with both dates empty).
  const composite = opticalDate === null && (imagery?.image_date ?? null) === null;
  return { opticalDate, radarDate, composite };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;

function utcDay(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (match === null) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(time) ? time : null;
}

/** Whole days from the ISO date to `now` (UTC dates), or null. Never negative. */
export function ageInDays(iso: string, now: Date): number | null {
  const then = utcDay(iso);
  if (then === null) return null;
  const today = utcDay(now.toISOString());
  if (today === null) return null;
  return Math.max(0, Math.round((today - then) / DAY_MS));
}

/** "20 Nov", with the year when it is not the report's year: "20 Nov 2025". */
export function shortDate(iso: string, now: Date): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (match === null) return iso;
  const month = MONTHS[Number(match[2]) - 1];
  if (month === undefined) return iso;
  const day = String(Number(match[3]));
  return Number(match[1]) === now.getUTCFullYear()
    ? `${day} ${month}`
    : `${day} ${month} ${match[1] ?? ''}`;
}

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

/** A number with a real minus sign. */
export function num(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return NO_VALUE;
  return formatNumber(value, decimals).replace('-', '−');
}

/** A band limit without trailing zeros: 0.3, 0.6, -0.25. */
export const cutText = (value: number): string => String(Number(value.toFixed(2)));

/** `+0.04` / `−0.08` */
export function signed(value: number, decimals = 2): string {
  const text = num(value, decimals);
  return value > 0 && text !== NO_VALUE && !text.startsWith('0.00') ? `+${text}` : text;
}

/** A share (0 to 1) as "12%"; a tiny share reads "<1%", an almost full one ">99%". */
export function pct(share: number): string {
  const rounded = Math.round(share * 100);
  if (share > 0 && rounded === 0) return '<1%';
  if (share < 1 && rounded === 100) return '>99%';
  return `${String(rounded)}%`;
}

export function capitalise(text: string): string {
  return text === '' ? text : text.charAt(0).toUpperCase() + text.slice(1);
}

/** `1 day` / `3 days` */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

// ---------------------------------------------------------------------------------------------
// The optical picture
// ---------------------------------------------------------------------------------------------

/**
 * Whether enough of the field has a crop-cover (NDVI) reading to call the optical picture usable.
 * False for a pass that was fully hidden by cloud, even though the pass has a date.
 */
export function opticalUsable(ctx: FieldContext): boolean {
  return coverageOf(ctx, ctx.readings('ndvi')) >= NOT_AVAILABLE_BELOW_COVERAGE;
}

export interface NdviBandShares extends BandShares {
  /** How much of the field has an NDVI reading (0 to 1). */
  readonly coverage: number;
}

/**
 * The share (0 to 1) of the mapped area in each crop-cover (NDVI) band: Good from 0.6, Medium from
 * 0.3, Bad below 0.3 (the index bands of the report). Area-weighted and only cells with a value, so
 * the three shares add up to 1. Null when the optical picture is not usable (see `opticalUsable`).
 * Read-only helper for the other parts of the report (bottom line), so they agree with the findings.
 */
export function ndviBandShares(ctx: FieldContext): NdviBandShares | null {
  if (!opticalUsable(ctx)) return null;
  const readings = ctx.readings('ndvi');
  return { ...bandShares(readings, bandsOfIndex('ndvi')), coverage: coverageOf(ctx, readings) };
}

/**
 * What the header says for "Satellite picture": the pass and its age, "average of up to 12 pictures"
 * with the period, or "no usable picture" (a pass that cloud hid completely has no usable picture).
 */
export function satellitePictureText(ctx: FieldContext): string {
  const { opticalDate, composite } = pictureInfoOf(ctx.input);
  const request = ctx.input.request;
  const period =
    request == null
      ? ''
      : `, ${shortDate(request.start_date, ctx.now)} to ${shortDate(request.end_date, ctx.now)}`;
  if (!opticalUsable(ctx)) {
    return opticalDate === null
      ? 'no usable picture'
      : `no usable picture (the ${shortDate(opticalDate, ctx.now)} pass was hidden by cloud)`;
  }
  if (opticalDate !== null) {
    const age = ageInDays(opticalDate, ctx.now);
    return `${shortDate(opticalDate, ctx.now)}${age === null ? '' : ` (${plural(age, 'day')} old)`}`;
  }
  return composite
    ? `average of up to ${String(COMPOSITE_MAX_SCENES)} pictures${period}`
    : 'date not known';
}
