import {
  ATTENTION_THRESHOLD,
  CLUSTER_KEYS,
  NO_VALUE,
  areaAcres,
  areaHectares,
  cellsNeedingAttention,
  clusterLabel,
  clusterScore,
  cropCategoryLabel,
  farmBbox,
  farmClusterStats,
  formatAcres,
  formatCount,
  formatHectares,
  formatMetricValue,
  formatNumber,
  getMetric,
  gridIdOf,
  groupAdvisories,
  hasMetricValue,
  isMetricKey,
  METRIC_KEYS,
  RATING_SYMBOLS,
  topAdvisories,
  type AdvisoryItem,
  type ClusterKey,
  type FarmAnalysisRequest,
  type StageFields,
  type FarmFeatureCollection,
  type GridAnalysisFeature,
  type PaletteMode,
} from '@/domain';
import type { ForecastResponse, MlClusterResult, MlHeatmap } from '@/api';
import { FORECAST_PAGE_ID, PAST_WEATHER_ID, forecastBody } from './report-forecast';
import {
  ARCS,
  MARK,
  PNG_PREFIX,
  escapeHtml,
  pngDataUrl,
  safeDate,
  safeMapImage,
  type HistoryInput,
  type LayerInput,
  type RadarInput,
  type TerrainInput,
} from './report-html';
import {
  REPORT_INDEX_GROUPS,
  bandLabels,
  bandOf,
  groupTitle,
  rampColours,
  scaleClass,
  scaleColour,
  type BandRating,
  type IndexBands,
  type ReportIndex,
  type ReportIndexGroup,
} from './report-indices';
import {
  mlCropSummaries,
  mlFieldCount,
  safeCropColor,
  withOtherLast,
  type MlCropSummary,
} from './ml-crops';
import { fieldMapSvg, mlFieldsSvg } from './report-map';
import {
  ANOMALY_PAGE_ID,
  PICTURES_PAGE_ID,
  TERRAIN_PAGE_ID,
  anomalyBody,
  picturesBody,
  terrainBody,
  type PageEnv,
} from './report-pages';
import { REPORT_STYLE } from './report-style';

export { escapeHtml };

/** The colour bar for the map layer shown in the image (from the map's own legend). */
export interface ReportLegend {
  readonly title: string;
  readonly unit: string | null;
  /** A CSS `linear-gradient(...)` value. Anything that is not one is ignored. */
  readonly gradient: string;
  readonly min: string;
  readonly max: string;
}

export interface ReportImagery {
  readonly image_date?: string | null | undefined;
  readonly optical_date?: string | null | undefined;
  readonly radar_date?: string | null | undefined;
}

export interface ReportInput {
  readonly cells: readonly GridAnalysisFeature[];
  /** The inputs the analysis was run with. Omitted sections are simply left out. */
  readonly request?: FarmAnalysisRequest | null | undefined;
  /**
   * The crop picked in the setup form, e.g. "Wheat". The request carries only the crop group, so
   * without this the reports can name only the group ("Cereals"). Ignored when it does not belong
   * to the request's crop group (a stale form or a history run).
   */
  readonly cropName?: string | null | undefined;
  readonly farm?: FarmFeatureCollection | null | undefined;
  /** Which satellite passes the indices came from (the analysis response's `imagery`). */
  readonly imagery?: ReportImagery | null | undefined;
  /** Growth stage from the analysis response; the summary report shows one short line from it. */
  readonly stage?: StageFields | null | undefined;
  /** A PNG data URL of the map (farm boundary, basemap and grid). Anything else is ignored. */
  readonly mapImage?: string | null | undefined;
  /** One line under the map image, e.g. which layer is shown. */
  readonly mapCaption?: string | undefined;
  /** Colour key for the layer shown in the map image. */
  readonly legend?: ReportLegend | null | undefined;
  /** Picture layers from the analysis response (RGB, enhanced RGB, DEM). Pages are left out without them. */
  readonly layers?: readonly LayerInput[] | null | undefined;
  /** What the radar soil moisture rests on (the analysis response's `radar`). */
  readonly radar?: RadarInput | null | undefined;
  /** State of the field's NDVI history (the analysis response's `history`). */
  readonly history?: HistoryInput | null | undefined;
  /** Whether per-cell terrain numbers are given (the analysis response's `terrain`). */
  readonly terrain?: TerrainInput | null | undefined;
  /** The 7-day forecast and past 5 days from `POST /forecast`; the weather page is left out without it. */
  readonly forecast?: ForecastResponse | null | undefined;
  /** Colours of every colour-scale map; `standard` when omitted. */
  readonly paletteMode?: PaletteMode | undefined;
  /**
   * The ML delineation + crop-identification result, when the user ran it in the panel. The
   * ML pages come first in the full report — immediately after the cover, before every other
   * content page — only when this is present; reports without it are unchanged.
   */
  readonly mlResult?: MlClusterResult | null | undefined;
  /**
   * Per-index season heatmaps for the ML pages (from `POST /api/v1/ml/heatmaps`), one page
   * each right after the ML indices page. Absent or empty leaves the report with no heatmap
   * pages; the ML pages and everything else are unchanged.
   */
  readonly mlHeatmaps?: readonly MlHeatmap[] | null | undefined;
  readonly generatedAt: Date;
}

/** Scores at or above this read as "Good". A reading aid for this report, not a backend value. */
export const GOOD_SCORE = 0.7;

export type Rating = 'good' | 'fair' | 'attention' | 'none';

/**
 * One vocabulary everywhere (map popup, inspector, report): Good / Medium / Bad, the words that go
 * with the symbols and the API. "Needs attention" and "Healthy" only name the ends of a colour scale.
 */
export const RATING_LABEL: Readonly<Record<Rating, string>> = {
  good: 'Good',
  fair: 'Medium',
  attention: 'Bad',
  none: 'No data',
};

const BAND_ICON: Readonly<Record<BandRating, string>> = RATING_SYMBOLS;
/** Symbols for a neutral index (dry, adequate, wet): no tick or cross, because none is better. */
const NEUTRAL_ICON: Readonly<Record<BandRating, string>> = { bad: '○', medium: '◐', good: '●' };

/** Plain-language meaning of each score area. */
const CLUSTER_MEANING: Readonly<Record<ClusterKey, string>> = {
  Structural:
    'How dense and vigorous the crop canopy is, from optical and radar satellite indices.',
  Chlorophyll:
    'How green and healthy the leaves are, a sign of leaf chlorophyll and nutrient status.',
  Water_Drought:
    'How much moisture the crop and soil have, and how stressed the crop is by drought.',
  Environmental: 'Temperature, humidity and soil conditions on the farm.',
  Agro_Meteo: 'Rainfall, heat build-up and water loss over the analysis period.',
};

export function ratingOf(score: number | null): Rating {
  if (score === null) return 'none';
  if (score < ATTENTION_THRESHOLD) return 'attention';
  return score < GOOD_SCORE ? 'fair' : 'good';
}

const GRADIENT_COLOR = String.raw`(?:#[0-9A-Fa-f]{3,8}|rgba?\(\s*\d{1,3}(?:\.\d+)?%?(?:\s*,\s*\d{1,3}(?:\.\d+)?%?){2}(?:\s*,\s*[01]?(?:\.\d+)?)?\s*\))`;
const GRADIENT_STOP = String.raw`${GRADIENT_COLOR}(?:\s+\d{1,3}%)?`;
const GRADIENT_PATTERN = new RegExp(
  String.raw`^linear-gradient\((?:to (?:right|left|top|bottom)|\d{1,3}deg),\s*${GRADIENT_STOP}(?:,\s*${GRADIENT_STOP})*\)$`,
);

/** Only a plain `linear-gradient(direction, colour stops...)` may reach a `style` attribute. */
function safeGradient(value: string): string | null {
  return GRADIENT_PATTERN.test(value) ? value : null;
}

/** `farmland-report-2024-01-01_to_2024-02-15.pdf`, or a dated name without a request. */
export function reportFilename(
  request: FarmAnalysisRequest | null | undefined,
  generatedAt: Date,
): string {
  if (request) return `farmland-report-${request.start_date}_to_${request.end_date}.pdf`;
  return `farmland-report-${generatedAt.toISOString().slice(0, 10)}.pdf`;
}

function percent(part: number, total: number): string {
  return total === 0 ? NO_VALUE : `${String(Math.round((part / total) * 100))}%`;
}

const score2 = (value: number | null): string =>
  value === null ? NO_VALUE : formatNumber(value, 2);

/** Known metrics in dictionary order, then unknown ones alphabetically (same rule as the CSV). */
function orderedMetricKeys(cells: readonly GridAnalysisFeature[]): string[] {
  const present = new Set<string>();
  for (const cell of cells) {
    for (const key of Object.keys(cell.properties.raw_metrics ?? {})) present.add(key);
  }
  const known = METRIC_KEYS.filter((key) => present.has(key));
  const unknown = [...present].filter((key) => !isMetricKey(key)).sort();
  return [...known, ...unknown];
}

function metricValues(cells: readonly GridAnalysisFeature[], key: string): number[] {
  return cells.flatMap((cell) => {
    const value = cell.properties.raw_metrics?.[key];
    return hasMetricValue(cell, key) && value !== undefined ? [value] : [];
  });
}

function withUnit(key: string, value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return NO_VALUE;
  return isMetricKey(key) ? formatMetricValue(key, value) : formatNumber(value, 2);
}

function cellText(key: string, value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return NO_VALUE;
  return formatNumber(value, isMetricKey(key) ? getMetric(key).decimals : 2);
}

function metricLabel(key: string): string {
  return isMetricKey(key) ? getMetric(key).label : key;
}

const DESCRIPTIVE_UNITS: readonly string[] = ['0–100', '0 or 1', 'ratio'];

function metricHeading(key: string): string {
  if (!isMetricKey(key)) return key;
  const { label, unit } = getMetric(key);
  return unit === null || DESCRIPTIVE_UNITS.includes(unit) ? label : `${label} (${unit})`;
}

const td = (value: string, className = ''): string =>
  `<td${className === '' ? '' : ` class="${className}"`}>${escapeHtml(value)}</td>`;
const th = (value: string, className = ''): string =>
  `<th${className === '' ? '' : ` class="${className}"`}>${escapeHtml(value)}</th>`;
const chip = (rating: Rating): string =>
  `<span class="chip ${rating}">${escapeHtml(RATING_LABEL[rating])}</span>`;
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** The symbol and word for a band slot, so colour is never the only signal. */
function bandText(bands: IndexBands, rating: BandRating): string {
  const icon = bands.neutral === true ? NEUTRAL_ICON[rating] : BAND_ICON[rating];
  return `${icon} ${bandLabels(bands)[rating]}`;
}

/** Marks the neutral colouring of an index (dry, adequate, wet) in the stylesheet. */
const neutralClass = (bands: IndexBands): string => (bands.neutral === true ? ' neu' : '');

// ---------------------------------------------------------------------------------------------
// Shared context
// ---------------------------------------------------------------------------------------------

interface Context {
  readonly input: ReportInput;
  readonly cells: readonly GridAnalysisFeature[];
  /** Area of each cell in square metres, in `cells` order. */
  readonly areas: readonly number[];
  readonly advisories: ReturnType<typeof groupAdvisories>;
  readonly opticalDate: string | null;
  readonly radarDate: string | null;
  readonly period: string | null;
  readonly mode: PaletteMode;
}

function cellArea(cell: GridAnalysisFeature): number {
  const squareMetres =
    areaHectares({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: cell.geometry, properties: {} }],
    }) * 10_000;
  return Number.isFinite(squareMetres) && squareMetres > 0 ? squareMetres : 0;
}

function formatArea(squareMetres: number): string {
  if (squareMetres >= 10_000) return `${formatNumber(squareMetres / 10_000, 2)} ha`;
  return `${formatCount(Math.round(squareMetres))} m²`;
}

const NDVI_BANDS = REPORT_INDEX_GROUPS.flatMap((group) => group.indices).find(
  (index) => index.key === 'ndvi',
)?.bands;

function passLine(ctx: Context, index: ReportIndex): string {
  if (index.sensor === 'weather') {
    return ctx.period === null
      ? 'Weather data for the farm location'
      : `Weather data, ${escapeHtml(ctx.period)}`;
  }
  const date = index.sensor === 'radar' ? ctx.radarDate : ctx.opticalDate;
  const source = index.sensor === 'radar' ? 'Sentinel-1 radar' : 'Sentinel-2 optical';
  if (date !== null) return `<b>${source}</b> pass of ${date}`;
  if (ctx.input.imagery?.image_date) return `<b>${source}</b>: no pass in the period`;
  return `<b>${source}</b>, every pass ${ctx.period === null ? 'in the period' : `from ${escapeHtml(ctx.period)}`} combined`;
}

// ---------------------------------------------------------------------------------------------
// Index pages
// ---------------------------------------------------------------------------------------------

function fmtValue(value: number): string {
  return formatNumber(value, 2).replace('-', '−');
}

/** A band boundary without trailing zeros: 0.3, −0.25, 0. */
function fmtCut(value: number): string {
  return String(Number(value.toFixed(2))).replace('-', '−');
}

function bandRanges(bands: IndexBands): Record<BandRating, string> {
  const low = fmtCut(bands.cuts[0]);
  const high = fmtCut(bands.cuts[1]);
  return bands.higherIsBetter
    ? {
        good: `${bands.neutral === true ? '>' : '≥'} ${high}`,
        medium: `${low} – ${high}`,
        bad: `< ${low}`,
      }
    : { good: `≤ ${low}`, medium: `${low} – ${high}`, bad: `> ${high}` };
}

function scaleHtml(bands: IndexBands, mode: PaletteMode): string {
  const [min, max] = bands.domain;
  const at = (value: number): number => ((value - min) / (max - min)) * 100;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => fmtValue(min + t * (max - min)));
  const ramp = `<div class="ramp">${rampColours(bands, mode)
    .map((c) => `<i style="background:${c}"></i>`)
    .join(
      '',
    )}</div><div class="ticks">${ticks.map((t) => `<span>${t}</span>`).join('')}</div></div>`;
  if (bands.rated === false) return `<div class="scale" aria-hidden="true">${ramp}`;
  const lowCut = at(bands.cuts[0]);
  const highCut = at(bands.cuts[1]);
  const left = bands.higherIsBetter ? 'bad' : 'good';
  const right = bands.higherIsBetter ? 'good' : 'bad';
  const bracket = (cls: string, from: number, to: number): string =>
    `<span class="${cls}${neutralClass(bands)}" style="left:${from.toFixed(1)}%;width:${Math.max(0, to - from - 1).toFixed(1)}%"></span>`;
  return (
    '<div class="scale" aria-hidden="true"><div class="brackets">' +
    bracket(left, 0, lowCut) +
    bracket('medium', lowCut + 1, highCut) +
    bracket(right, highCut + 1, 100) +
    `</div>${ramp}`
  );
}

function scaleCard(
  index: ReportIndex,
  bands: IndexBands,
  mean: number | null,
  mode: PaletteMode,
): string {
  const rated = bands.rated !== false;
  const ranges = bandRanges(bands);
  const rating = mean === null || !rated ? null : bandOf(bands, mean);
  const band = (r: BandRating): string =>
    `<div class="${r}${neutralClass(bands)}"><span class="dot">${bands.neutral === true ? NEUTRAL_ICON[r] : BAND_ICON[r]}</span>${escapeHtml(bandLabels(bands)[r])}<b>${ranges[r]}</b></div>`;
  return (
    '<div class="card"><p class="eyebrow">Analysis scale</p>' +
    `<p class="scale-name">${escapeHtml(index.short)}</p>` +
    `<p class="scale-tag">${escapeHtml(index.tagline)}<small>${escapeHtml(index.hint)}</small></p>` +
    scaleHtml(bands, mode) +
    (rated
      ? `<div class="bands">${band('good')}${band('medium')}${band('bad')}</div>`
      : '<p class="muted" style="margin:12px 0 0;font-size:11px">No Good, Medium or Bad rating until the limits have been calibrated by crop.</p>') +
    `<div class="avg"><span>Average of the field’s cells</span><span><b>${mean === null ? NO_VALUE : fmtValue(mean)}</b> ` +
    (rating === null
      ? ''
      : `<span class="chip ${rating}${neutralClass(bands)}">${escapeHtml(bandText(bands, rating))}</span>`) +
    '</span></div></div>'
  );
}

interface Reading {
  readonly cell: GridAnalysisFeature;
  readonly value: number;
  readonly area: number;
}

function readingsOf(ctx: Context, key: string): Reading[] {
  return ctx.cells.flatMap((cell, i) => {
    const value = cell.properties.raw_metrics?.[key];
    return hasMetricValue(cell, key) && value !== undefined && Number.isFinite(value)
      ? [{ cell, value, area: ctx.areas[i] ?? 0 }]
      : [];
  });
}

function areaCard(
  index: ReportIndex,
  bands: IndexBands,
  readings: readonly Reading[],
  mode: PaletteMode,
): string {
  const totals: Record<BandRating, number> = { good: 0, medium: 0, bad: 0 };
  const colours = rampColours(bands, mode);
  const bins = colours.map(() => 0);
  let total = 0;
  for (const { value, area } of readings) {
    // Cells of zero area (degenerate edge slivers) still count once, so a tiny farm is not empty.
    const weight = area > 0 ? area : 1e-9;
    totals[bandOf(bands, value)] += weight;
    const bin = scaleClass(bands, value);
    bins[bin] = (bins[bin] ?? 0) + weight;
    total += weight;
  }
  const share = (part: number): number => (total === 0 ? 0 : (part / total) * 100);
  const rated = bands.rated !== false;
  const order: readonly BandRating[] = ['good', 'medium', 'bad'];
  const nc = neutralClass(bands);
  const names = bandLabels(bands);
  const split = order
    .map((r) => `<i class="${r}${nc}" style="width:${share(totals[r]).toFixed(1)}%"></i>`)
    .join('');
  const stats = order
    .map(
      (r) =>
        `<div class="${r}${nc}"><span>${bands.neutral === true ? NEUTRAL_ICON[r] : BAND_ICON[r]} ${escapeHtml(names[r])}</span><b>${String(Math.round(share(totals[r])))}%</b>${escapeHtml(formatArea(totals[r] < 1e-6 ? 0 : totals[r]))}</div>`,
    )
    .join('');
  const tallest = Math.max(...bins, 0);
  const hist = bins
    .map((weight, i) => {
      const pct = share(weight);
      const height = tallest === 0 ? 0 : (weight / tallest) * 100;
      if (height === 0) return '<div></div>';
      return `<div style="height:${height.toFixed(1)}%;background:${colours[i] ?? '#ccc'}">${pct >= 0.5 ? `<em>${String(Math.round(pct))}%</em>` : ''}</div>`;
    })
    .join('');
  const [min, max] = bands.domain;
  const bandSplit = rated
    ? `<div class="split" role="img" aria-label="Share of the field in each band: ${escapeHtml(order.map((r) => names[r]).join(', '))}">${split}</div><div class="shares">${stats}</div>`
    : '';
  return (
    `<div class="card"><p class="eyebrow">${escapeHtml(index.short)} · Field area</p>` +
    bandSplit +
    `<div class="hist" role="img" aria-label="Share of the field in each value range">${hist}</div>` +
    `<div class="ticks"><span>${fmtValue(min)}</span><span>${fmtValue((min + max) / 2)}</span><span>${fmtValue(max)}</span></div></div>`
  );
}

function adviceCard(ctx: Context, key: string, rated = true): string {
  if (!rated) {
    return '<div class="card soft todo"><p class="eyebrow">What to do</p><p class="muted">No advice yet: this index is shown for information until its limits are calibrated by crop.</p></div>';
  }
  const items = [...ctx.advisories.clusters.flatMap((g) => g.items), ...ctx.advisories.other]
    .filter((item) => item.metric === key)
    .slice(0, 3);
  const body =
    items.length === 0
      ? '<p class="muted">No specific action for this index on this pass.</p>'
      : `<ul>${items
          .map(
            (item) =>
              `<li>${escapeHtml(item.text)} <span class="muted">(${percent(item.cellCount, item.totalCells)} of the field)</span></li>`,
          )
          .join('')}</ul>`;
  return `<div class="card soft todo"><p class="eyebrow">What to do</p>${body}</div>`;
}

const FARMONAUT_METHOD_NOTE =
  'Computed with the Farmonaut-compatible method: from Sentinel-2 L1C top-of-atmosphere reflectance, without atmospheric correction, so values read lower than surface-reflectance values. Each cell is the area-weighted mean of every pixel that touches it.';
const FARMONAUT_SAVI_NOTE =
  'As in Farmonaut, L = 0.5 is applied to the 0–10 000 values rather than to reflectance, which makes SAVI about 1.5 × NDVI.';

function usesFarmonautMethod(ctx: Context): boolean {
  return ctx.input.request?.index_mode === 'farmonaut';
}

function background(index: ReportIndex, ctx: Context): string {
  const notes =
    index.sensor === 'optical' && usesFarmonautMethod(ctx)
      ? [FARMONAUT_METHOD_NOTE, ...(index.key === 'savi' ? [FARMONAUT_SAVI_NOTE] : [])]
      : [];
  const extra = notes.map((note) => `<p class="muted">${escapeHtml(note)}</p>`).join('');
  return `<div class="background"><p class="eyebrow">Scientific background</p><p>${escapeHtml(index.background)}</p>${extra}</div>`;
}

/** Reasons from the server, as a short list. Escaped here. */
function reasonList(reasons: readonly string[], inline = true): string {
  return reasons.length === 0
    ? ''
    : `<ul class="guide"${inline ? ' style="text-align:left;display:inline-block;margin-top:6px"' : ''}>${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`;
}

function noDataCard(index: ReportIndex, ctx: Context): string {
  if (index.key === 'rsm') {
    const reasons = ctx.input.radar?.reasons ?? [];
    return `<div class="empty"><b>No RSM data for this field</b>There is no usable radar data for this field and pass.${reasonList(reasons)}</div>`;
  }
  const why =
    index.sensor === 'optical' && ctx.opticalDate === null && ctx.input.imagery?.image_date
      ? 'There was no Sentinel-2 pass in the period.'
      : index.sensor === 'radar' && ctx.radarDate === null && ctx.input.imagery?.image_date
        ? 'There was no Sentinel-1 pass in the period.'
        : 'The pass may have been cloudy over the field, or the satellite source returned no value.';
  return `<div class="empty"><b>No ${escapeHtml(index.short)} data for this field</b>${escapeHtml(why)}</div>`;
}

const CONFIDENCE_TEXT: Readonly<Record<RadarInput['confidence'], string>> = {
  normal: 'Normal',
  low: 'Low',
  unavailable: 'Not available',
};

/** The radar pass and reference behind RSM, with the confidence and what lowers it. */
function radarCard(radar: RadarInput | null | undefined): string {
  if (radar == null) return '<div></div>';
  const date = safeDate(radar.date);
  const rows: [string, string][] = [
    ['Radar pass used', date ?? NO_VALUE],
    ['Orbit track', radar.orbit == null ? NO_VALUE : String(radar.orbit)],
    ['Reference passes', formatCount(radar.reference_passes)],
    ['Reference length', `${formatCount(radar.reference_months)} months`],
    ['Confidence', CONFIDENCE_TEXT[radar.confidence]],
  ];
  const lowered =
    radar.confidence === 'low'
      ? '<p><strong>Low confidence:</strong> the scale is less solid than usual.</p>'
      : '';
  return (
    '<div class="card soft"><p class="eyebrow">What RSM rests on</p>' +
    `<table><tbody>${rows.map(([k, v]) => `<tr><td class="muted">${escapeHtml(k)}</td><td class="num strong">${escapeHtml(v)}</td></tr>`).join('')}</tbody></table>` +
    lowered +
    reasonList(radar.reasons ?? [], false) +
    '<p class="muted">Reference passes are the radar images from one orbit track that set the field’s own driest and wettest reading.</p></div>'
  );
}

function indexId(index: ReportIndex): string {
  return `index-${index.key.replaceAll('_', '-')}`;
}

/** The index descriptions name the poor and healthy colours of the standard palette; say the colour-blind ones instead. */
function inPalette(text: string, mode: PaletteMode): string {
  if (mode !== 'colourblind') return text;
  return text
    .replace(/\bRed (areas|patches|zones)\b/g, 'Dark purple $1')
    .replace(/\bRed marks\b/g, 'Dark purple marks')
    .replace(/\bgreen areas\b/g, 'yellow areas');
}

function indexTitle(index: ReportIndex): string {
  return index.bands === undefined ? index.name : `${index.short} (${index.name})`;
}

function indexBody(index: ReportIndex, ctx: Context): string {
  const heading = `<h3 class="idx">${escapeHtml(indexTitle(index))}</h3><p class="lead">${escapeHtml(inPalette(index.about, ctx.mode))}</p>`;
  const readings = readingsOf(ctx, index.key);
  const pass = `<div class="pass"><span>${passLine(ctx, index)}</span><span>${formatCount(readings.length)} of ${formatCount(ctx.cells.length)} cells with data</span></div>`;
  const radar = index.key === 'rsm' ? radarCard(ctx.input.radar) : '<div></div>';

  if (readings.length === 0) {
    return (
      `${heading}${noDataCard(index, ctx)}<div class="pass" style="margin:8px 0 12px"><span>${passLine(ctx, index)}</span></div>` +
      `<div class="row2">${adviceCard(ctx, index.key, index.bands?.rated !== false)}${radar}</div>${background(index, ctx)}`
    );
  }
  const mean = readings.reduce((sum, r) => sum + r.value, 0) / readings.length;
  const { bands } = index;

  if (bands === undefined) {
    // Farm-wide weather value: one number, no map.
    const unit = isMetricKey(index.key) ? (getMetric(index.key).unit ?? '') : '';
    const perDay =
      unit === 'mm/h' ? `<small>≈ ${formatNumber(mean * 24, 1)} mm per day</small>` : '';
    const note = isMetricKey(index.key) ? getMetric(index.key).note : undefined;
    return (
      heading +
      '<div class="row2"><div class="card value-card"><p class="eyebrow">Field value</p>' +
      `<span class="big">${escapeHtml(formatNumber(mean, 2))} <small style="display:inline">${escapeHtml(unit)}</small></span>${perDay}` +
      `<div class="pass" style="margin-top:8px"><span>${passLine(ctx, index)}</span></div>` +
      (note === undefined ? '' : `<small>${escapeHtml(note)}</small>`) +
      `</div>${adviceCard(ctx, index.key)}</div>${background(index, ctx)}`
    );
  }

  const byCell = new Map(readings.map((r) => [r.cell, r.value]));
  const map = fieldMapSvg({
    cells: ctx.cells,
    farm: ctx.input.farm,
    fillOf: (cell) => {
      const value = byCell.get(cell);
      return value === undefined ? null : scaleColour(bands, value, ctx.mode);
    },
    label: escapeHtml(`${index.short} map of the field`),
  });
  return (
    heading +
    `<div class="row2"><div class="card map-card">${map ?? '<div class="empty">No field outline to draw.</div>'}${pass}</div>` +
    `${scaleCard(index, bands, mean, ctx.mode)}</div>` +
    `<div class="row2">${areaCard(index, bands, readings, ctx.mode)}${index.key === 'rsm' ? `<div>${adviceCard(ctx, index.key)}<div style="height:12px"></div>${radar}</div>` : adviceCard(ctx, index.key, bands.rated !== false)}</div>` +
    background(index, ctx)
  );
}

// ---------------------------------------------------------------------------------------------
// Summary, actions, parameters and cells
// ---------------------------------------------------------------------------------------------

function summaryBody(ctx: Context, stats: ReturnType<typeof farmClusterStats>): string {
  const { cells } = ctx;
  const parts: string[] = ['<h2 class="band">Field summary' + ARCS + '</h2>'];
  if (cells.length === 0) {
    parts.push('<p class="muted">There are no grid cells in this analysis.</p>');
    return parts.join('');
  }
  const attention = cellsNeedingAttention(cells);
  const ranked = CLUSTER_KEYS.flatMap((cluster) => {
    const mean = stats[cluster].mean;
    return mean === null ? [] : [{ cluster, mean }];
  }).sort((a, b) => a.mean - b.mean);
  const weakest = ranked[0];
  const strongest = ranked.at(-1);
  const tiles: string[] = [
    `<div class="tile ${attention.count === 0 ? 'good' : 'attention'}"><span class="big">${percent(attention.count, attention.total)}</span>` +
      `<span>of the field needs attention</span><small>${formatCount(attention.count)} of ${formatCount(attention.total)} cells score below ${formatNumber(ATTENTION_THRESHOLD, 2)} in at least one area</small></div>`,
  ];
  if (weakest !== undefined && strongest !== undefined) {
    tiles.push(
      `<div class="tile ${ratingOf(weakest.mean)}"><span class="big">${escapeHtml(clusterLabel(weakest.cluster))}</span>` +
        `<span>is the weakest area</span><small>Average score ${score2(weakest.mean)}</small></div>`,
      `<div class="tile ${ratingOf(strongest.mean)}"><span class="big">${escapeHtml(clusterLabel(strongest.cluster))}</span>` +
        `<span>is the strongest area</span><small>Average score ${score2(strongest.mean)}</small></div>`,
    );
  }
  parts.push(`<div class="tiles">${tiles.join('')}</div>`);

  const top = topAdvisories(ctx.advisories, 3);
  if (top.length > 0) {
    parts.push(
      `<div class="card soft todo" style="margin-bottom:14px"><p class="eyebrow">Most widespread actions</p><ol style="margin:0;padding-left:18px">${top
        .map(
          (item) =>
            `<li><strong>${escapeHtml(metricLabel(item.metric))}:</strong> ${escapeHtml(item.text)} <span class="muted">(${percent(item.cellCount, item.totalCells)} of the field)</span></li>`,
        )
        .join('')}</ol></div>`,
    );
  }

  parts.push(`<h3 class="idx" id="scores">Scores by area</h3>${scoreRows(stats)}`);
  parts.push(mapFigure(ctx.input));
  parts.push(
    '<div class="background" style="margin-top:14px"><p class="eyebrow">How to read this report</p><ul class="guide">' +
      '<li>The field is split into small square <strong>grid cells</strong>; each value is the average of the satellite or weather data inside that cell.</li>' +
      `<li>Area scores run from 0 to 1, <strong>higher is better</strong>: ${chip('good')} ${formatNumber(GOOD_SCORE, 2)} or more, ${chip('fair')} ${formatNumber(ATTENTION_THRESHOLD, 2)} to ${formatNumber(GOOD_SCORE, 2)}, ${chip('attention')} below ${formatNumber(ATTENTION_THRESHOLD, 2)}.</li>` +
      (ctx.mode === 'colourblind'
        ? '<li>Each index page colours the field from <strong>dark purple (poor)</strong> to <strong>yellow (healthy)</strong>, a palette that stays readable with colour-vision differences, and splits it into Good, Medium and Bad. Each band also has its own symbol, so colour is never the only signal. These bands are a reading aid, not an official standard.</li>'
        : `<li>Each index page colours the field from <strong>red (poor)</strong> to <strong>green (healthy)</strong> and splits it into Good, Medium and Bad. Each band also has its own symbol (${BAND_ICON.good} Good, ${BAND_ICON.medium} Medium, ${BAND_ICON.bad} Bad), so colour is never the only signal. These bands are a reading aid, not an official standard.</li>`) +
      '<li>Radar soil moisture (RSM) is different: dry, adequate and wet describe the soil, not good or bad, and use their own colours.</li>' +
      `<li>A dash (${NO_VALUE}) means there was no data for that value.</li></ul></div>`,
  );
  return parts.join('');
}

function scoreRows(stats: ReturnType<typeof farmClusterStats>): string {
  return CLUSTER_KEYS.map((cluster) => {
    const s = stats[cluster];
    const rating = ratingOf(s.mean);
    const width = s.mean === null ? 0 : Math.max(0, Math.min(100, Math.round(s.mean * 100)));
    const range =
      s.min === null || s.max === null
        ? 'No data'
        : `Lowest cell ${score2(s.min)}, highest ${score2(s.max)}`;
    return (
      `<div class="score-row"><div><strong>${escapeHtml(clusterLabel(cluster))}</strong>` +
      `<small>${escapeHtml(CLUSTER_MEANING[cluster])}</small></div>` +
      `<div class="score-bar" role="img" aria-label="${escapeHtml(clusterLabel(cluster))} score ${score2(s.mean)} of 1">` +
      `<span class="fill ${rating}" style="width:${String(width)}%"></span></div>` +
      `<div class="score-value"><strong>${score2(s.mean)}</strong>${chip(rating)}` +
      `<small>${escapeHtml(range)} · ${formatCount(s.cellsWithData)} of ${formatCount(s.totalCells)} cells</small></div></div>`
    );
  }).join('');
}

function mapFigure(input: ReportInput): string {
  const image = safeMapImage(input.mapImage);
  if (image === null) return '';
  const caption =
    input.mapCaption ?? 'Farm boundary and analysis grid on the basemap, as shown in the app.';
  const { legend } = input;
  const gradient = legend ? safeGradient(legend.gradient) : null;
  const unit = legend?.unit ?? '';
  const legendHtml =
    legend && gradient !== null
      ? `<div class="legend"><strong>${escapeHtml(legend.title)}${unit === '' ? '' : ` (${escapeHtml(unit)})`}</strong>` +
        `<div class="legend-bar"><span>${escapeHtml(legend.min)}</span><i style="background-image:${gradient}"></i><span>${escapeHtml(legend.max)}</span></div></div>`
      : '';
  return (
    '<h3 class="idx" id="map">Field map</h3><figure style="margin:0">' +
    `<img class="photo" src="${image}" alt="Map of the farm boundary and analysis grid">` +
    `<figcaption class="muted" style="font-size:11px;margin-top:6px">${escapeHtml(caption)}</figcaption></figure>${legendHtml}`
  );
}

function advisoryList(items: readonly AdvisoryItem[]): string {
  return `<ul>${items
    .map(
      (item) =>
        `<li><strong>${escapeHtml(metricLabel(item.metric))}:</strong> ${escapeHtml(item.text)} ` +
        `<span class="muted">${percent(item.cellCount, item.totalCells)} of the field (${formatCount(item.cellCount)} cells)</span></li>`,
    )
    .join('')}</ul>`;
}

function actionsBody(ctx: Context): string {
  const grouped = ctx.advisories;
  const blocks = grouped.clusters
    .filter((group) => group.items.length > 0)
    .map(
      (group) => `<h3>${escapeHtml(clusterLabel(group.cluster))}</h3>${advisoryList(group.items)}`,
    );
  if (grouped.other.length > 0) blocks.push(`<h3>Other</h3>${advisoryList(grouped.other)}`);
  const missing = grouped.noData.length;
  const note =
    missing > 0
      ? `<p class="muted">${formatCount(missing)} advice text(s) were left out because the parameter had no value for those cells.</p>`
      : '';
  const body =
    blocks.length === 0 ? '<p class="muted">No recommended actions.</p>' : blocks.join('');
  return `<h2 class="band">Recommended actions${ARCS}</h2><p class="muted">Grouped by area, most widespread first.</p><div class="actions">${body}</div>${note}`;
}

interface ParameterGroup {
  readonly title: string;
  readonly cluster: ClusterKey | null;
  readonly keys: readonly string[];
}

function parameterGroups(keys: readonly string[]): ParameterGroup[] {
  const groups: ParameterGroup[] = CLUSTER_KEYS.map((cluster) => ({
    title: clusterLabel(cluster),
    cluster,
    keys: keys.filter((key) => isMetricKey(key) && getMetric(key).cluster === cluster),
  }));
  groups.push({
    title: 'Other parameters',
    cluster: null,
    keys: keys.filter((key) => !isMetricKey(key)),
  });
  return groups.filter((group) => group.keys.length > 0);
}

function parameterRow(cells: readonly GridAnalysisFeature[], key: string): string {
  const values = metricValues(cells, key);
  const meta = isMetricKey(key) ? getMetric(key) : null;
  const has = values.length > 0;
  const mean = has ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
  const name =
    `<strong>${escapeHtml(metricLabel(key))}</strong>` +
    (meta === null ? '' : `<small>${escapeHtml(meta.fullName)}</small>`) +
    (meta?.note === undefined ? '' : `<small>${escapeHtml(meta.note)}</small>`);
  const range =
    meta?.scope === 'farm'
      ? '<td class="num muted" colspan="2">Same for the whole farm</td>'
      : td(withUnit(key, has ? Math.min(...values) : undefined), 'num') +
        td(withUnit(key, has ? Math.max(...values) : undefined), 'num');
  return `<tr><td>${name}</td>${td(withUnit(key, mean), 'num strong')}${range}${td(formatCount(values.length), 'num')}</tr>`;
}

function parametersBody(cells: readonly GridAnalysisFeature[], keys: readonly string[]): string {
  const body =
    keys.length === 0
      ? '<p class="muted">No parameter values in this analysis.</p>'
      : `<div class="xscroll"><table class="params"><thead><tr>${th('Parameter')}${th('Average of cells', 'num')}${th('Lowest cell', 'num')}${th('Highest cell', 'num')}${th('Cells', 'num')}</tr></thead><tbody>${parameterGroups(
          keys,
        )
          .map(
            (group) =>
              `<tr class="group"><th colspan="5">${escapeHtml(group.title)}</th></tr>` +
              group.keys.map((key) => parameterRow(cells, key)).join(''),
          )
          .join('')}</tbody></table></div>`;
  return `<h2 class="band">All parameters${ARCS}</h2><p class="muted">Every parameter the analysis returned: the average of the cells, and the lowest and highest cell.</p>${body}`;
}

function cellAdvisories(cell: GridAnalysisFeature, keys: readonly string[]): string {
  return Object.entries(cell.properties.advisories ?? {})
    .filter(([metric]) => keys.includes(metric) && hasMetricValue(cell, metric))
    .map(([metric, text]) => `${metricLabel(metric)}: ${text}`)
    .join(' | ');
}

function cellTable(cells: readonly GridAnalysisFeature[], group: ParameterGroup): string {
  const { cluster, keys } = group;
  const head =
    th('Cell') +
    (cluster === null ? '' : th('Score', 'num')) +
    keys.map((key) => th(metricHeading(key), 'num')).join('') +
    th('Advice');
  const rows = cells
    .map((cell) => {
      const raw = cell.properties.raw_metrics ?? {};
      const score = cluster === null ? null : clusterScore(cell, cluster);
      return (
        `<tr>${td(String(gridIdOf(cell)))}` +
        (cluster === null ? '' : td(score2(score), `num score ${ratingOf(score)}`)) +
        keys.map((key) => td(cellText(key, raw[key]), 'num')).join('') +
        `${td(cellAdvisories(cell, keys), 'wrap')}</tr>`
      );
    })
    .join('');
  return `<div class="scroll"><table class="cells"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function cellsBody(cells: readonly GridAnalysisFeature[], keys: readonly string[]): string {
  // Short lists open by default; long ones stay collapsed so the report is easy to scroll.
  const open = cells.length <= 100 ? ' open' : '';
  const blocks = parameterGroups(keys).map(
    (group) =>
      `<details${open}><summary>${escapeHtml(group.title)} <span class="muted">${formatCount(cells.length)} cells, ${formatCount(group.keys.length)} parameters</span></summary>` +
      `${cellTable(cells, group)}</details>`,
  );
  return (
    `<h2 class="band">Cell-by-cell data${ARCS}</h2>` +
    '<p class="muted">Every value for every grid cell, one table per area. Click a heading to open or close it; only open tables appear when printing.</p>' +
    blocks.join('')
  );
}

function notesHtml(keys: readonly string[], hasMap: boolean, hasTerrain: boolean): string {
  const notes: string[] = [];
  for (const key of keys) {
    if (!isMetricKey(key)) continue;
    const meta = getMetric(key);
    if (meta.scaleUnverified) {
      notes.push(
        `${meta.label}: its scale does not match the advice thresholds, so treat its advice with care.`,
      );
    }
  }
  if (hasMap) {
    notes.push(
      'Map imagery: OpenStreetMap contributors (Streets) or Esri, Maxar, Earthstar Geographics and the GIS User Community (Satellite and Hybrid), depending on the basemap selected.',
    );
  }
  notes.push(
    'Satellite data: Copernicus Sentinel-2 (optical) and Sentinel-1 (radar), European Space Agency. Weather: Open-Meteo.',
  );
  if (hasTerrain) {
    notes.push('Elevation: Copernicus DEM GLO-30, European Space Agency (a surface model).');
  }
  return `<ul class="notes">${notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`;
}

// ---------------------------------------------------------------------------------------------
// ML crop identification pages
// ---------------------------------------------------------------------------------------------

const ML_MAP_PAGE_ID = 'ml-map';
const ML_INDICES_PAGE_ID = 'ml-indices';
const ML_MAP_TITLE = 'Crop identification — delineated fields';
const ML_INDICES_TITLE = 'Crop identification — indices';

function isLooseRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function looseString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * The fill for one delineated field: its own `cropColor` property when the server sent one,
 * else its prediction's colour, else its crop's colour (the legend aggregation). Only plain
 * hex colours pass `safeCropColor`; anything else becomes the fallback grey downstream.
 */
function mlFillOf(
  ml: MlClusterResult,
  crops: readonly MlCropSummary[],
  feature: Record<string, unknown>,
): string | null {
  const properties = isLooseRecord(feature.properties) ? feature.properties : {};
  const own = looseString(properties.cropColor);
  if (own !== null) return safeCropColor(own);
  const fieldId =
    looseString(properties.field_id) ??
    (typeof feature.id === 'string' || typeof feature.id === 'number' ? String(feature.id) : null);
  const prediction =
    fieldId === null ? undefined : ml.predictions.find((entry) => entry.field_id === fieldId);
  if (prediction !== undefined) {
    if (prediction.cropColor !== null && prediction.cropColor !== '')
      return safeCropColor(prediction.cropColor);
    const cropSummary = crops.find((crop) => crop.crop === prediction.predicted);
    return cropSummary === undefined ? null : safeCropColor(cropSummary.cropColor);
  }
  const predicted = looseString(properties.predicted) ?? looseString(properties.crop);
  if (predicted === null) return null;
  const cropSummary = crops.find((crop) => crop.crop === predicted);
  return cropSummary === undefined ? null : safeCropColor(cropSummary.cropColor);
}

function mlCountsLine(ml: MlClusterResult, crops: readonly MlCropSummary[]): string {
  const start = safeDate(ml.seasonWindow.start);
  const end = safeDate(ml.seasonWindow.end);
  const season = start !== null && end !== null ? ` over the Rabi season ${start} to ${end}` : '';
  return (
    `${String(mlFieldCount(ml))} fields delineated · ${String(crops.length)} crops · ` +
    `${String(ml.clusters.length)} clusters${season}.`
  );
}

function mlLegendHtml(crops: readonly MlCropSummary[]): string {
  if (crops.length === 0) return '';
  const items = crops
    .map((crop) => {
      const area =
        crop.areaHa !== null && Number.isFinite(crop.areaHa)
          ? ` · ${formatNumber(crop.areaHa, 1)} ha`
          : '';
      return (
        `<li><span class="swatch" style="background:${safeCropColor(crop.cropColor)}"></span>` +
        `${escapeHtml(crop.crop)} (${String(crop.farms)} ${crop.farms === 1 ? 'field' : 'fields'}${area})</li>`
      );
    })
    .join('');
  return `<ul class="guide" aria-label="Crops">${items}</ul>`;
}

function mlMapBody(ml: MlClusterResult): string {
  const crops = mlCropSummaries(ml);
  const svg = mlFieldsSvg(
    ml.geojson.features,
    (feature) => mlFillOf(ml, crops, feature),
    escapeHtml('ML delineated fields coloured by identified crop'),
  );
  return (
    `<h2 class="band">${escapeHtml(ML_MAP_TITLE)}${ARCS}</h2>` +
    `<p class="lead">${escapeHtml(mlCountsLine(ml, crops))}</p>` +
    `<div class="card map-card">${svg ?? '<div class="empty">No delineated field boundaries to draw.</div>'}</div>` +
    mlLegendHtml(crops)
  );
}

/** Preferred display order for the season indices; any other keys follow alphabetically. */
const ML_INDEX_ORDER = [
  'NDVI_peak',
  'NDVI_mean',
  'EVI_mean',
  'NDMI_mean',
  'NDRE_mean',
  'SAVI_mean',
  'GNDVI_mean',
  'VV_mean',
  'VH_mean',
] as const;

function mlPct(value: number): string {
  return Number.isFinite(value) ? `${String(Math.round(value * 100))}%` : NO_VALUE;
}

function mlClustersTable(ml: MlClusterResult): string {
  if (ml.clusters.length === 0) return '<p class="muted">No clusters in this result.</p>';
  const rows = withOtherLast(ml.clusters)
    .map(
      (cluster) =>
        `<tr>${td(cluster.id)}${td(cluster.crop)}${td(String(cluster.farms), 'num')}` +
        td(Number.isFinite(cluster.areaHa) ? formatNumber(cluster.areaHa, 1) : NO_VALUE, 'num') +
        `${td(mlPct(cluster.agreementShare), 'num')}${td(mlPct(cluster.meanConfidence), 'num')}</tr>`,
    )
    .join('');
  return (
    '<div class="xscroll"><table><thead><tr>' +
    `${th('Cluster')}${th('Crop')}${th('Farms', 'num')}${th('Area ha', 'num')}` +
    `${th('Agreement', 'num')}${th('Mean conf.', 'num')}` +
    `</tr></thead><tbody>${rows}</tbody></table></div>`
  );
}

/** Every index key any crop carries: the known season indices first, the rest alphabetically. */
function mlIndexKeys(crops: readonly MlCropSummary[]): string[] {
  const present = new Set<string>();
  for (const crop of crops) for (const key of Object.keys(crop.indices)) present.add(key);
  const known = ML_INDEX_ORDER.filter((key) => present.has(key));
  const rest = [...present]
    .filter((key) => !(ML_INDEX_ORDER as readonly string[]).includes(key))
    .sort();
  return [...known, ...rest];
}

function mlCropIndicesTable(crops: readonly MlCropSummary[]): string {
  const keys = mlIndexKeys(crops);
  if (keys.length === 0 || crops.length === 0) return '';
  const head = th('Index') + crops.map((crop) => th(crop.crop, 'num')).join('');
  const rows = keys
    .map((key) => {
      const cells = crops
        .map((crop) => {
          const value = crop.indices[key];
          return td(
            value !== null && value !== undefined && Number.isFinite(value) ? fmtValue(value) : '—',
            'num',
          );
        })
        .join('');
      return `<tr>${th(key)}${cells}</tr>`;
    })
    .join('');
  return (
    '<h3 class="idx">Season indices by crop</h3>' +
    `<div class="xscroll"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`
  );
}

function mlIndicesBody(ml: MlClusterResult): string {
  const crops = mlCropSummaries(ml);
  return (
    `<h2 class="band">${escapeHtml(ML_INDICES_TITLE)}${ARCS}</h2>` +
    `<p class="lead">${escapeHtml(mlCountsLine(ml, crops))}</p>` +
    '<h3 class="idx">Clusters</h3>' +
    mlClustersTable(ml) +
    mlCropIndicesTable(crops) +
    '<p class="muted" style="margin-top:12px">Method: ML delineation and crop identification ' +
    'over the Rabi season from Sentinel-1 and Sentinel-2 season signatures (ensemble, one ' +
    'cluster per identified crop). “Other” is the training-time bucket for rare crops ' +
    '(fewer than 30 labelled fields each) and is always listed last. Per-crop indices are season summaries from the model result; a dash means ' +
    'the result carried no value for that crop and index.</p>'
  );
}

// ---------------------------------------------------------------------------------------------
// ML season heatmap pages
// ---------------------------------------------------------------------------------------------

function mlHeatmapTitle(heatmap: MlHeatmap): string {
  const name = heatmap.index.trim() === '' ? 'Heatmap' : heatmap.index;
  return `${name} — season heatmap`;
}

/** A stable, unique page id for one heatmap (`ml-heatmap-ndvi`, `-2` on a clash). */
function mlHeatmapPageId(heatmap: MlHeatmap, ordinal: number, used: Set<string>): string {
  const slug = heatmap.index
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  const base = `ml-heatmap-${slug === '' ? String(ordinal + 1) : slug}`;
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(id);
  return id;
}

/**
 * The heatmap PNG as an `<img src>`, or null. Accepts a PNG data URL (validated like
 * `safeMapImage`) or the backend's plain base64, which gains the `data:` prefix here.
 */
function safeHeatmapImage(png: string | null | undefined): string | null {
  if (typeof png !== 'string') return null;
  const value = png.trim();
  if (value === '') return null;
  if (value.startsWith(PNG_PREFIX)) return safeMapImage(value);
  if (value.startsWith('data:')) return null;
  return /^[A-Za-z0-9+/=]+$/.test(value) ? pngDataUrl(value) : null;
}

function mlHeatmapStat(value: number | null): string {
  return value !== null && Number.isFinite(value) ? fmtValue(value) : '—';
}

/** `Season 2025-09-01 to 2026-04-30` from the ML result's window; '' when it carries neither date. */
function mlHeatmapSeasonLine(ml: MlClusterResult | null | undefined): string {
  if (ml == null) return '';
  const fallback = (raw: string): string => {
    const trimmed = raw.trim();
    return safeDate(trimmed) ?? trimmed;
  };
  const start = fallback(ml.seasonWindow.start);
  const end = fallback(ml.seasonWindow.end);
  if (start !== '' && end !== '') return `Season ${start} to ${end}`;
  if (start !== '') return `Season from ${start}`;
  if (end !== '') return `Season to ${end}`;
  return '';
}

function mlHeatmapBody(heatmap: MlHeatmap, ml: MlClusterResult | null | undefined): string {
  const title = mlHeatmapTitle(heatmap);
  const image = safeHeatmapImage(heatmap.png);
  const label = heatmap.index.trim() === '' ? 'Season' : heatmap.index;
  const imageHtml =
    image === null
      ? '<div class="empty">No heatmap image for this index.</div>'
      : `<img class="photo" src="${escapeHtml(image)}" alt="${escapeHtml(`${label} season heatmap`)}">`;
  const season = mlHeatmapSeasonLine(ml);
  const seasonHtml = season === '' ? '' : `<p class="lead">${escapeHtml(season)}</p>`;
  const stats =
    `Mean ${mlHeatmapStat(heatmap.mean)} · Min ${mlHeatmapStat(heatmap.vmin)} · ` +
    `Max ${mlHeatmapStat(heatmap.vmax)}`;
  return (
    `<h2 class="band">${escapeHtml(title)}${ARCS}</h2>` +
    seasonHtml +
    `<p class="muted">${escapeHtml(stats)}</p>` +
    `<div class="card map-card">${imageHtml}</div>`
  );
}

// ---------------------------------------------------------------------------------------------
// Cover
// ---------------------------------------------------------------------------------------------

interface TocEntry {
  readonly title: string;
  readonly id: string;
  readonly page: number;
  readonly subs: readonly { readonly title: string; readonly id: string; readonly page: number }[];
}

function coverHtml(ctx: Context, generated: string, toc: readonly TocEntry[]): string {
  const { request, farm, imagery } = ctx.input;
  const imageDate = safeDate(imagery?.image_date);
  const satelliteText =
    imageDate ?? (ctx.period === null ? 'Not recorded' : 'All passes in the period');

  const heroMap =
    ctx.cells.length > 0
      ? fieldMapSvg({
          cells: ctx.cells,
          farm,
          fillOf: (cell) => {
            const ndvi = cell.properties.raw_metrics?.ndvi;
            return hasMetricValue(cell, 'ndvi') && ndvi !== undefined && NDVI_BANDS !== undefined
              ? scaleColour(NDVI_BANDS, ndvi, ctx.mode)
              : '#8fd6e2';
          },
          label: 'Field outline coloured by NDVI',
          north: false,
        })
      : null;

  const details: [string, string, string][] = [];
  if (request) details.push(['Crop', cropCategoryLabel(request.crop_category), '']);
  if (farm) {
    const ha = areaHectares(farm);
    details.push([
      'Field area',
      `${formatCount(Math.round(ha * 10_000))} m² (approx.)`,
      `${formatHectares(ha)} · ${formatAcres(areaAcres(farm))}`,
    ]);
    const [minX, minY, maxX, maxY] = farmBbox(farm);
    if ([minX, minY, maxX, maxY].every(Number.isFinite)) {
      details.push([
        'Field location',
        `Latitude ${formatNumber((minY + maxY) / 2, 4)}`,
        `Longitude ${formatNumber((minX + maxX) / 2, 4)}`,
      ]);
    }
  }
  if (ctx.period !== null) details.push(['Period', ctx.period, '']);
  if (request) {
    details.push([
      'Grid',
      `${formatCount(ctx.cells.length)} cells`,
      `${formatCount(request.grid_size)} m cell size`,
    ]);
  } else {
    details.push(['Grid cells', formatCount(ctx.cells.length), '']);
  }
  if (ctx.opticalDate !== null || ctx.radarDate !== null) {
    details.push([
      'Satellite passes used',
      `Optical ${ctx.opticalDate ?? NO_VALUE}`,
      `Radar ${ctx.radarDate ?? NO_VALUE}`,
    ]);
  }
  if (usesFarmonautMethod(ctx)) {
    details.push([
      'Index method',
      'Farmonaut-compatible',
      'Sentinel-2 L1C, top of atmosphere; SAVI ≈ 1.5 × NDVI',
    ]);
  }

  const detailCards = details
    .map(
      ([label, value, extra]) =>
        `<div class="card"><span class="mark">${MARK}</span><dl style="margin:0"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>${extra === '' ? '' : `<dd class="muted" style="font-weight:400;font-size:11px">${escapeHtml(extra)}</dd>`}</dl></div>`,
    )
    .join('');

  const rows = toc
    .map(
      (entry, i) =>
        `<tr class="main"><td>${String(i + 1)}</td><td><a href="#${entry.id}">${escapeHtml(entry.title)}</a></td><td>${String(entry.page)}</td></tr>` +
        entry.subs
          .map(
            (sub) =>
              `<tr class="sub"><td></td><td><a href="#${sub.id}">${escapeHtml(sub.title)}</a></td><td>${String(sub.page)}</td></tr>`,
          )
          .join(''),
    )
    .join('');

  return (
    `<div class="brand"><span class="mark">${MARK}</span><div><b>Farmland Insights</b><small>Satellite-based crop health monitoring</small></div></div>` +
    `<div class="hero">${ARCS}<div>` +
    '<h1>Field Report</h1>' +
    '<p>Satellite monitoring results for one of your fields: radar, crop health and irrigation indices for the chosen satellite pass, with the actions they suggest.</p>' +
    '<div class="pills">' +
    `<div class="pill"><span class="mark">${MARK}</span><div><small>Report generation date</small><b>${escapeHtml(generated.slice(0, 10))}</b></div></div>` +
    `<div class="pill"><span class="mark">${MARK}</span><div><small>Satellite image date</small><b>${escapeHtml(satelliteText)}</b></div></div>` +
    `</div></div><div class="hero-art">${heroMap ?? ''}</div></div>` +
    `<p class="section-label">Field details</p><div class="details">${detailCards}</div>` +
    `<p class="section-label">Contents</p><table class="toc"><thead><tr><th>Serial no.</th><th>Title</th><th>Page no.</th></tr></thead><tbody>${rows}</tbody></table>` +
    `<p class="muted" style="font-size:11px;margin-top:10px">Generated ${escapeHtml(generated)} UTC</p>`
  );
}

// ---------------------------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------------------------

interface Page {
  readonly id: string;
  readonly html: string;
}

/** The indices of a group that get a page: optional ones need at least one cell with a value. */
function pagesOfGroup(group: ReportIndexGroup, ctx: Context): readonly ReportIndex[] {
  return group.indices.filter(
    (index) => index.optional !== true || readingsOf(ctx, index.key).length > 0,
  );
}

function groupPages(
  group: ReportIndexGroup,
  indices: readonly ReportIndex[],
  ctx: Context,
): Page[] {
  return indices.map((index, i) => ({
    id: indexId(index),
    html:
      (i === 0
        ? `<h2 class="band" id="${group.id}">${escapeHtml(groupTitle(group, indices))}${ARCS}</h2>`
        : '') + `<div id="${indexId(index)}-body">${indexBody(index, ctx)}</div>`,
  }));
}

function pageHead(number: number, total: number): string {
  const progress = total <= 1 ? 100 : (number / total) * 100;
  return `<div class="page-head" aria-hidden="true"><span class="mark">${MARK}</span><span class="progress"><i style="width:${progress.toFixed(0)}%"></i></span><span class="pno">${pad2(number)}</span></div>`;
}

/**
 * A self-contained HTML report laid out as A4 pages: a cover with the field details and contents,
 * then — when an ML result is present — the ML delineated-fields map, the ML indices and one
 * page per ML season heatmap, and after those the field summary, one page per satellite index
 * (radar, crop health, irrigation), the recommended actions, and every parameter and cell
 * value as an appendix. Without an ML result the order is exactly that appendix sequence.
 */
export function buildHtmlReport(input: ReportInput): string {
  const { cells, request } = input;
  const keys = orderedMetricKeys(cells);
  const hasMap = safeMapImage(input.mapImage) !== null;
  const generated = input.generatedAt.toISOString().replace('T', ' ').slice(0, 19);
  const stats = farmClusterStats(cells);
  const ctx: Context = {
    input,
    cells,
    areas: cells.map(cellArea),
    advisories: groupAdvisories(cells),
    opticalDate: safeDate(input.imagery?.optical_date),
    radarDate: safeDate(input.imagery?.radar_date),
    period: request ? `${request.start_date} to ${request.end_date}` : null,
    mode: input.paletteMode ?? 'standard',
  };
  const env: PageEnv = {
    cells,
    farm: input.farm,
    mode: ctx.mode,
    readings: (key) => readingsOf(ctx, key),
    formatArea,
  };

  // ML pages come first, immediately after the cover: delineated-fields map, indices, then
  // one page per season heatmap. Page numbers (and the contents below) are derived from this
  // list, so they follow the new order automatically.
  const heatmaps = input.mlHeatmaps ?? [];
  const usedHeatmapIds = new Set<string>();
  const heatmapPages = heatmaps.map((heatmap, ordinal) => ({
    id: mlHeatmapPageId(heatmap, ordinal, usedHeatmapIds),
    title: mlHeatmapTitle(heatmap),
    heatmap,
  }));
  const pages: Page[] = [];
  if (input.mlResult != null) {
    pages.push({ id: ML_MAP_PAGE_ID, html: mlMapBody(input.mlResult) });
    pages.push({ id: ML_INDICES_PAGE_ID, html: mlIndicesBody(input.mlResult) });
  }
  for (const heatmapPage of heatmapPages) {
    pages.push({
      id: heatmapPage.id,
      html: mlHeatmapBody(heatmapPage.heatmap, input.mlResult),
    });
  }
  pages.push({ id: 'summary', html: summaryBody(ctx, stats) });
  const subsOf = new Map<string, readonly { title: string; id: string }[]>();
  const titleOf = new Map<string, string>();
  const addExtra = (id: string, title: string, html: string | null): void => {
    if (html === null) return;
    pages.push({ id, html });
    titleOf.set(id, title);
  };

  addExtra(PICTURES_PAGE_ID, 'Satellite pictures', picturesBody(input.layers));

  const groupStart = new Map<string, number>();
  const groupIndices = new Map<string, readonly ReportIndex[]>();
  for (const group of REPORT_INDEX_GROUPS) {
    const indices = pagesOfGroup(group, ctx);
    groupIndices.set(group.id, indices);
    groupStart.set(group.id, pages.length);
    pages.push(...groupPages(group, indices, ctx));
    // The anomaly compares NDVI with earlier years, so it follows the crop-health pages.
    if (group.id === 'crop-health') {
      addExtra(
        ANOMALY_PAGE_ID,
        'NDVI anomaly (compared with earlier years)',
        anomalyBody(env, input.history),
      );
      addExtra(
        TERRAIN_PAGE_ID,
        'Terrain (elevation and low spots)',
        terrainBody(env, input.layers, input.terrain),
      );
    }
  }
  addExtra(FORECAST_PAGE_ID, 'Weather forecast', forecastBody(input.forecast));
  if ((input.forecast?.past.length ?? 0) > 0) {
    subsOf.set(FORECAST_PAGE_ID, [{ title: 'Past 5 days', id: PAST_WEATHER_ID }]);
  }
  pages.push({ id: 'actions', html: actionsBody(ctx) });
  pages.push({ id: 'parameters', html: parametersBody(cells, keys) });
  if (cells.length > 0) pages.push({ id: 'cells', html: cellsBody(cells, keys) });

  // The cover is page 1, so body page i is number i + 2.
  const numberOf = (id: string): number => pages.findIndex((page) => page.id === id) + 2;
  const extra = (id: string): TocEntry[] => {
    const title = titleOf.get(id);
    if (title === undefined) return [];
    const page = numberOf(id);
    return [{ title, id, page, subs: (subsOf.get(id) ?? []).map((sub) => ({ ...sub, page })) }];
  };
  const toc: TocEntry[] = [
    ...(input.mlResult == null
      ? []
      : [
          { title: ML_MAP_TITLE, id: ML_MAP_PAGE_ID, page: numberOf(ML_MAP_PAGE_ID), subs: [] },
          {
            title: ML_INDICES_TITLE,
            id: ML_INDICES_PAGE_ID,
            page: numberOf(ML_INDICES_PAGE_ID),
            subs: [],
          },
        ]),
    ...heatmapPages.map((heatmapPage) => ({
      title: heatmapPage.title,
      id: heatmapPage.id,
      page: numberOf(heatmapPage.id),
      subs: [],
    })),
    {
      title: 'Field summary',
      id: 'summary',
      page: numberOf('summary'),
      subs: [
        { title: 'Scores by area', id: 'scores', page: numberOf('summary') },
        ...(hasMap ? [{ title: 'Field map', id: 'map', page: numberOf('summary') }] : []),
      ],
    },
    ...extra(PICTURES_PAGE_ID),
    ...REPORT_INDEX_GROUPS.flatMap((group): TocEntry[] => {
      const indices = groupIndices.get(group.id) ?? [];
      return [
        {
          title: groupTitle(group, indices),
          id: group.id,
          page: (groupStart.get(group.id) ?? 0) + 2,
          subs: indices.map((index) => ({
            title: indexTitle(index),
            id: indexId(index),
            page: numberOf(indexId(index)),
          })),
        },
        ...(group.id === 'crop-health'
          ? [...extra(ANOMALY_PAGE_ID), ...extra(TERRAIN_PAGE_ID)]
          : []),
      ];
    }),
    ...extra(FORECAST_PAGE_ID),
    { title: 'Recommended actions', id: 'actions', page: numberOf('actions'), subs: [] },
    { title: 'All parameters', id: 'parameters', page: numberOf('parameters'), subs: [] },
    ...(cells.length > 0
      ? [{ title: 'Cell-by-cell data', id: 'cells', page: numberOf('cells'), subs: [] }]
      : []),
  ];

  const total = pages.length + 1;
  const hasTerrain = pages.some((page) => page.id === TERRAIN_PAGE_ID);
  const body = pages
    .map(
      (page, i) =>
        `<section class="page" id="${page.id}">${pageHead(i + 2, total)}${page.html}` +
        (i === pages.length - 1
          ? `<div class="closing">Keep monitoring your field</div>${notesHtml(keys, hasMap, hasTerrain)}<footer>Generated by Farmland Insights. Values are model outputs for guidance, not measurements.</footer>`
          : '') +
        '</section>',
    )
    .join('\n');

  return [
    '<!doctype html>',
    `<html lang="en"${ctx.mode === 'colourblind' ? ' class="cb"' : ''}><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Farmland Insights report</title>',
    `<style>${REPORT_STYLE}</style></head><body><main>`,
    `<section class="page" id="cover">${coverHtml(ctx, generated, toc)}</section>`,
    body,
    '</main></body></html>',
  ].join('\n');
}
