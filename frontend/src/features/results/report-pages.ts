import { NO_VALUE, formatNumber, scaleColours, type PaletteMode } from '@/domain';
import type { FarmFeatureCollection, GridAnalysisFeature } from '@/domain';
import { fieldMapSvg } from './report-map';
import {
  ARCS,
  escapeHtml,
  finite,
  pngDataUrl,
  safeDate,
  type HistoryInput,
  type LayerInput,
  type TerrainInput,
} from './report-html';

/**
 * Report pages that are not one of the standard index pages: the satellite pictures, the terrain
 * page and the NDVI anomaly page. Each builder returns null when it has nothing to show, so the
 * report simply leaves the page out. Server text is escaped, dates and pictures are validated.
 */

/** One cell's value for a metric, with the cell's area (square metres) as its weight. */
export interface PageReading {
  readonly cell: GridAnalysisFeature;
  readonly value: number;
  readonly area: number;
}

export interface PageEnv {
  readonly cells: readonly GridAnalysisFeature[];
  readonly farm: FarmFeatureCollection | null | undefined;
  readonly mode: PaletteMode;
  /** Values of one metric per cell, from the report's shared reader. */
  readonly readings: (key: string) => readonly PageReading[];
  /** `1,200 m²` / `0.14 ha` */
  readonly formatArea: (squareMetres: number) => string;
}

const minus = (text: string): string => text.replace('-', '−');
const fmt = (value: number, decimals = 2): string => minus(formatNumber(value, decimals));

const fmtOrDash = (value: number | null | undefined): string => {
  const v = finite(value);
  return v === null ? NO_VALUE : fmt(v);
};

const mean = (values: readonly number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

/** Ten colours as a bar, with value ticks under it. */
function rampBar(colours: readonly string[], ticks: readonly string[]): string {
  return (
    '<div class="scale" aria-hidden="true"><div class="ramp">' +
    colours.map((c) => `<i style="background:${c}"></i>`).join('') +
    `</div><div class="ticks">${ticks.map((t) => `<span>${escapeHtml(t)}</span>`).join('')}</div></div>`
  );
}

interface MapDomain {
  readonly min: number;
  readonly max: number;
}

/** A colour for a value on a scale of ten equal classes, from the chosen palette. */
function colourOn({ min, max }: MapDomain, mode: PaletteMode, value: number): string {
  const colours = scaleColours(mode);
  const t = max === min ? 0.5 : Math.min(1, Math.max(0, (value - min) / (max - min)));
  return colours[Math.min(colours.length - 1, Math.floor(t * colours.length))] ?? '#cccccc';
}

function mapOf(
  env: PageEnv,
  readings: readonly PageReading[],
  domain: MapDomain,
  label: string,
): string {
  const byCell = new Map(readings.map((r) => [r.cell, r.value]));
  return (
    fieldMapSvg({
      cells: env.cells,
      farm: env.farm,
      fillOf: (cell) => {
        const value = byCell.get(cell);
        return value === undefined ? null : colourOn(domain, env.mode, value);
      },
      label: escapeHtml(label),
    }) ?? '<div class="empty">No field outline to draw.</div>'
  );
}

// ---------------------------------------------------------------------------------------------
// Pictures: true colour and enhanced true colour
// ---------------------------------------------------------------------------------------------

export const PICTURES_PAGE_ID = 'pictures';

const ENHANCED_EXPLANATION =
  'Enhanced true colour (ETCI): the same picture with each colour band stretched between its 2nd and 98th percentile, so differences on the land stand out. Colours are exaggerated, not natural.';

function pictureFigure(layer: LayerInput, title: string, explanation: string): string | null {
  const src = pngDataUrl(layer.png_base64);
  if (src === null) return null;
  const date = safeDate(layer.date);
  const when = date === null ? 'Date not recorded' : `Satellite pass of ${date}`;
  return (
    `<figure class="card" style="margin:0"><p class="eyebrow">${escapeHtml(title)}</p>` +
    `<img class="photo" src="${src}" alt="${escapeHtml(`${title} satellite picture of the field and its surroundings`)}">` +
    `<figcaption class="muted" style="font-size:11px;margin-top:6px"><b>${escapeHtml(when)}.</b> ${escapeHtml(explanation)}</figcaption></figure>`
  );
}

/** The RGB and enhanced RGB pictures, or null when the response has neither. */
export function picturesBody(layers: readonly LayerInput[] | null | undefined): string | null {
  const rgb = layers?.find((layer) => layer.id === 'rgb');
  const enhanced = layers?.find((layer) => layer.id === 'rgb_enhanced');
  const figures = [
    rgb === undefined
      ? null
      : pictureFigure(
          rgb,
          'True colour (RGB)',
          'The satellite picture as the eye would see it, with clouds left visible. It covers the field and a margin around it.',
        ),
    enhanced === undefined
      ? null
      : pictureFigure(enhanced, 'Enhanced true colour (ETCI)', ENHANCED_EXPLANATION),
  ].filter((figure): figure is string => figure !== null);
  if (figures.length === 0) return null;
  return (
    `<h2 class="band" id="${PICTURES_PAGE_ID}">Satellite pictures${ARCS}</h2>` +
    '<p class="lead">Look at the field before reading any number: a low index over a field that looks green points to a problem with the data, not the crop.</p>' +
    `<div class="row2" style="grid-template-columns:1fr 1fr">${figures.join('')}</div>`
  );
}

// ---------------------------------------------------------------------------------------------
// Terrain
// ---------------------------------------------------------------------------------------------

export const TERRAIN_PAGE_ID = 'terrain';

interface TerrainMap {
  readonly key: string;
  readonly title: string;
  readonly unit: string;
  readonly explain: string;
}

const TERRAIN_MAPS: readonly TerrainMap[] = [
  {
    key: 'elevation_m',
    title: 'Elevation',
    unit: 'm',
    explain: 'Height of the ground above sea level.',
  },
  { key: 'slope_deg', title: 'Slope', unit: 'degrees', explain: 'How steeply the ground falls.' },
  {
    key: 'relative_elevation_m',
    title: 'Relative elevation',
    unit: 'm',
    explain:
      'Height above the average of the 300 m around. Negative values are low spots where water collects.',
  },
];

// The backend colours the DEM picture with the colour-blind safe cividis ramp whatever the palette.
const DEM_GRADIENT =
  'linear-gradient(to right, #00204d 0%, #31446b 20%, #666970 40%, #958f78 60%, #cbba69 80%, #ffea46 100%)';

function demCard(dem: LayerInput | undefined): string {
  const src = dem === undefined ? null : pngDataUrl(dem.png_base64);
  if (dem === undefined || src === null) {
    return '<div class="card"><div class="empty"><b>No terrain picture</b>The elevation picture could not be made for this field.</div></div>';
  }
  const min = finite(dem.legend_min);
  const max = finite(dem.legend_max);
  const unit = dem.legend_unit ?? '';
  const legend =
    min === null || max === null
      ? ''
      : `<div class="legend"><strong>Height relative to the surroundings${unit === '' ? '' : ` (${escapeHtml(unit)})`}</strong>` +
        `<div class="legend-bar"><span>${escapeHtml(fmt(min, 1))}</span><i style="background-image:${DEM_GRADIENT}"></i><span>${escapeHtml(fmt(max, 1))}</span></div></div>`;
  const date = safeDate(dem.date);
  return (
    '<figure class="card" style="margin:0"><p class="eyebrow">Terrain around the field</p>' +
    `<img class="photo" src="${src}" alt="Terrain picture of the field and its surroundings, coloured by relative height">` +
    legend +
    `<figcaption class="muted" style="font-size:11px;margin-top:6px">Lower than the surroundings is cool-coloured, higher is warm. Shaded so slopes show.${date === null ? '' : ` Elevation model of ${escapeHtml(date)}.`}</figcaption></figure>`
  );
}

function terrainInfoCard(terrain: TerrainInput | null | undefined): string {
  if (terrain == null) {
    return '<div class="card soft"><p class="eyebrow">About this picture</p><p class="muted">The elevation data is a 30 m surface model: trees and buildings are included, absolute height is good to a few metres, and low spots shallower than 1 to 2 metres cannot be found.</p></div>';
  }
  const area = formatNumber(terrain.field_area_ha, 2);
  const minimum = formatNumber(terrain.min_field_area_ha, 1);
  const note =
    (terrain.note ?? '') === '' ? '' : `<p><strong>${escapeHtml(terrain.note ?? '')}</strong></p>`;
  const verdict = terrain.per_cell_available
    ? `<p>The field is ${escapeHtml(area)} ha, so elevation, slope and relative elevation are given for every cell.</p>`
    : `<p>The field is ${escapeHtml(area)} ha, below the ${escapeHtml(minimum)} ha needed for per-cell terrain numbers. Only the surroundings picture is shown, because a 30 m map on a small plot would give numbers that look exact but are not.</p>`;
  return (
    '<div class="card soft"><p class="eyebrow">About the terrain data</p>' +
    verdict +
    note +
    `<p class="muted">Source: ${escapeHtml(terrain.source)}, ${escapeHtml(formatNumber(terrain.dem_resolution_m, 0))} m pixels. It is a surface model: trees and buildings are included, absolute height is good to a few metres, and low spots shallower than 1 to 2 metres cannot be found.</p></div>`
  );
}

function terrainMapCard(env: PageEnv, spec: TerrainMap, readings: readonly PageReading[]): string {
  const values = readings.map((r) => r.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  // Relative elevation is centred on zero so that "lower than around" and "higher" read evenly.
  const reach = Math.max(Math.abs(min), Math.abs(max));
  const domain: MapDomain =
    spec.key === 'relative_elevation_m' ? { min: -reach, max: reach } : { min, max };
  const colours = scaleColours(env.mode);
  const ticks = [domain.min, (domain.min + domain.max) / 2, domain.max].map((v) => fmt(v, 1));
  return (
    `<div class="card map-card"><p class="eyebrow">${escapeHtml(spec.title)} (${escapeHtml(spec.unit)})</p>` +
    mapOf(env, readings, domain, `${spec.title} map of the field`) +
    rampBar(colours, ticks) +
    `<div class="pass"><span>${escapeHtml(spec.explain)}</span><span>Lowest <b>${escapeHtml(fmt(min, 1))}</b>, average <b>${escapeHtml(fmt(mean(values), 1))}</b>, highest <b>${escapeHtml(fmt(max, 1))}</b> ${escapeHtml(spec.unit)}</span></div></div>`
  );
}

/** The terrain page, or null without a DEM picture, terrain info or per-cell values. */
export function terrainBody(
  env: PageEnv,
  layers: readonly LayerInput[] | null | undefined,
  terrain: TerrainInput | null | undefined,
): string | null {
  const dem = layers?.find((layer) => layer.id === 'dem');
  const maps =
    terrain?.per_cell_available === false
      ? []
      : TERRAIN_MAPS.flatMap((spec) => {
          const readings = env.readings(spec.key);
          return readings.length === 0 ? [] : [terrainMapCard(env, spec, readings)];
        });
  if (dem === undefined && terrain == null && maps.length === 0) return null;
  return (
    `<h2 class="band" id="${TERRAIN_PAGE_ID}">Terrain${ARCS}</h2>` +
    '<p class="lead">The shape of the ground: water collects in low spots, which flood and stay wet, and drains off slopes, which dry out. It helps explain patchy fields.</p>' +
    `<div class="row2" style="grid-template-columns:1fr 1fr">${demCard(dem)}${terrainInfoCard(terrain)}</div>` +
    (maps.length > 0
      ? `<div class="row2" style="grid-template-columns:1fr 1fr">${maps.join('')}</div>`
      : '')
  );
}

// ---------------------------------------------------------------------------------------------
// NDVI anomaly
// ---------------------------------------------------------------------------------------------

export const ANOMALY_PAGE_ID = 'ndvi-anomaly';

export type AnomalyBand = 'well_below' | 'below' | 'normal' | 'above';

/** z <= -2 well below, <= -1 below, within ±1 normal, >= 1 above this field's usual. */
export function anomalyBandOf(z: number): AnomalyBand {
  if (z <= -2) return 'well_below';
  if (z <= -1) return 'below';
  return z < 1 ? 'normal' : 'above';
}

const ANOMALY_BANDS: readonly {
  readonly band: AnomalyBand;
  readonly label: string;
  readonly symbol: string;
  readonly range: string;
  /** A z-score inside the band, to take the swatch colour from the same scale as the map. */
  readonly sample: number;
}[] = [
  { band: 'well_below', label: 'Well below usual', symbol: '▼▼', range: 'z ≤ −2', sample: -2.5 },
  { band: 'below', label: 'Below usual', symbol: '▼', range: '−2 < z ≤ −1', sample: -1.5 },
  { band: 'normal', label: 'Near usual', symbol: '●', range: '−1 < z < 1', sample: 0 },
  { band: 'above', label: 'Above usual', symbol: '▲', range: 'z ≥ 1', sample: 2 },
];

const Z_DOMAIN: MapDomain = { min: -3, max: 3 };
const DIFFERENCE_DOMAIN: MapDomain = { min: -0.3, max: 0.3 };
export const DEFAULT_ASSUMPTION =
  'Assumes the same crop was grown in this field in earlier years. If the crop changed, the comparison is misleading.';

/** Plain words for the average z of the field. */
function verdictOf(z: number): string {
  const band = ANOMALY_BANDS.find((entry) => entry.band === anomalyBandOf(z));
  const text = {
    well_below: 'well below',
    below: 'below',
    normal: 'near',
    above: 'above',
  }[band?.band ?? 'normal'];
  return `${text} this field’s usual`;
}

function anomalyNotice(title: string, body: string, reasons: readonly string[]): string {
  const why =
    reasons.length === 0
      ? ''
      : `<ul class="guide">${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`;
  return `<div class="empty"><b>${escapeHtml(title)}</b>${escapeHtml(body)}${why}</div>`;
}

const NOT_READY_TEXT: Readonly<Record<HistoryInput['status'], string>> = {
  ready: 'The field’s history is ready, but no NDVI anomaly could be worked out for this pass.',
  building:
    'The field’s earlier NDVI readings are still being collected in the background. Run the analysis again later to see how this field compares with its usual.',
  not_started:
    'The field’s earlier NDVI readings have not been collected yet. They are built once in the background, and the comparison appears on a later analysis.',
  unavailable:
    'The history store could not be reached, so no comparison with earlier years is possible.',
};

function historyCard(history: HistoryInput | null | undefined): string {
  if (history == null) {
    return `<div class="card soft"><p class="eyebrow">What this rests on</p><p class="muted">${escapeHtml(DEFAULT_ASSUMPTION)}</p></div>`;
  }
  const rows: [string, string][] = [
    ['Years compared', String(history.years_used)],
    ['Observations', String(history.observations)],
    ['Window', `±${String(history.window_days)} days around the same date`],
    ['Usual NDVI for these dates', fmtOrDash(history.baseline_ndvi)],
    ['Spread between years', fmtOrDash(history.baseline_sd)],
  ];
  const low =
    history.years_used < 3
      ? '<p><strong>Low confidence:</strong> fewer than 3 years of history.</p>'
      : '';
  return (
    '<div class="card soft"><p class="eyebrow">What this rests on</p>' +
    `<table><tbody>${rows.map(([k, v]) => `<tr><td class="muted">${escapeHtml(k)}</td><td class="num strong">${escapeHtml(v)}</td></tr>`).join('')}</tbody></table>` +
    low +
    `<p class="muted">${escapeHtml(history.assumption ?? DEFAULT_ASSUMPTION)}</p></div>`
  );
}

function bandShares(env: PageEnv, readings: readonly PageReading[]): string {
  const totals = new Map<AnomalyBand, number>();
  let total = 0;
  for (const { value, area } of readings) {
    const weight = area > 0 ? area : 1e-9;
    const band = anomalyBandOf(value);
    totals.set(band, (totals.get(band) ?? 0) + weight);
    total += weight;
  }
  const colours = ANOMALY_BANDS.map((entry) => colourOn(Z_DOMAIN, env.mode, entry.sample));
  const rows = ANOMALY_BANDS.map((entry, i) => {
    const part = totals.get(entry.band) ?? 0;
    const share = total === 0 ? 0 : (part / total) * 100;
    return (
      `<tr><td><span class="swatch" style="background:${colours[i] ?? '#ccc'}"></span>` +
      `<span aria-hidden="true">${entry.symbol}</span> ${escapeHtml(entry.label)}<small>${escapeHtml(entry.range)}</small></td>` +
      `<td class="num strong">${String(Math.round(share))}%</td><td class="num muted">${escapeHtml(env.formatArea(part < 1e-6 ? 0 : part))}</td></tr>`
    );
  }).join('');
  return `<div class="card"><p class="eyebrow">Field area</p><table><tbody>${rows}</tbody></table></div>`;
}

/**
 * The NDVI anomaly page. With history that is not ready it says so plainly instead of drawing a map.
 * Returns null when there is neither history information nor an anomaly value to show.
 */
export function anomalyBody(env: PageEnv, history: HistoryInput | null | undefined): string | null {
  const z = env.readings('ndvi_anomaly_z');
  const difference = env.readings('ndvi_anomaly');
  if (history == null && z.length === 0 && difference.length === 0) return null;

  const heading =
    `<h2 class="band" id="${ANOMALY_PAGE_ID}">NDVI anomaly${ARCS}</h2>` +
    '<p class="lead">How this pass’s NDVI compares with what this same field usually shows on the same dates in earlier years. A negative number means the field is behind its usual. It helps only if a similar crop was sown at a similar time in those years.</p>';

  const status = history?.status ?? 'ready';
  if (status !== 'ready') {
    return (
      heading +
      anomalyNotice('History is not ready', NOT_READY_TEXT[status], history?.reasons ?? []) +
      `<div class="row2" style="margin-top:12px">${historyCard(history)}<div></div></div>`
    );
  }
  if (z.length === 0 && difference.length === 0) {
    return (
      heading +
      anomalyNotice('No anomaly for this pass', NOT_READY_TEXT.ready, history?.reasons ?? []) +
      `<div class="row2" style="margin-top:12px">${historyCard(history)}<div></div></div>`
    );
  }

  const colours = scaleColours(env.mode);
  const zMean = z.length > 0 ? mean(z.map((r) => r.value)) : null;
  const diffMean = difference.length > 0 ? mean(difference.map((r) => r.value)) : null;
  const summary =
    '<div class="card value-card"><p class="eyebrow">Field average</p>' +
    (zMean === null
      ? ''
      : `<span class="big">${escapeHtml(fmt(zMean))} <small style="display:inline">σ</small></span><span>${escapeHtml(verdictOf(zMean))}</span>`) +
    (diffMean === null
      ? ''
      : `<small>NDVI difference ${escapeHtml(diffMean > 0 ? '+' : '')}${escapeHtml(fmt(diffMean))} from the usual</small>`) +
    '</div>';

  const maps: string[] = [];
  if (difference.length > 0) {
    maps.push(
      '<div class="card map-card"><p class="eyebrow">Difference from usual (NDVI)</p>' +
        mapOf(env, difference, DIFFERENCE_DOMAIN, 'NDVI difference from usual, map of the field') +
        rampBar(colours, [fmt(DIFFERENCE_DOMAIN.min), '0.00', `+${fmt(DIFFERENCE_DOMAIN.max)}`]) +
        '<div class="pass"><span>Today’s NDVI minus the field’s average for these dates. Negative is behind its usual.</span></div></div>',
    );
  }
  if (z.length > 0) {
    maps.push(
      '<div class="card map-card"><p class="eyebrow">Compared with the spread between years (z)</p>' +
        mapOf(env, z, Z_DOMAIN, 'NDVI anomaly z-score, map of the field') +
        rampBar(colours, ['−3', '−1.5', '0', '+1.5', '+3']) +
        '<div class="pass"><span>Below −1 is below this field’s usual, below −2 well below, within ±1 normal, above +1 above.</span></div></div>',
    );
  }
  return (
    heading +
    `<div class="row2" style="grid-template-columns:1fr 1fr">${maps.join('')}</div>` +
    `<div class="row2" style="grid-template-columns:1fr 1fr">${summary}${z.length > 0 ? bandShares(env, z) : '<div></div>'}</div>` +
    `<div class="row2" style="grid-template-columns:1fr">${historyCard(history)}</div>`
  );
}
