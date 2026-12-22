import type { MlClusterResult } from '@/api';
import { safeCropColor } from '../ml-crops';
import { escapeHtml as e } from '../report-html';
import {
  MAP_HEIGHT,
  MAP_WIDTH,
  cropBaseOverlaySvg,
  fieldMapSvg,
  mapProjector,
} from '../report-map';
import type { MapGeometry } from '../summary-report/render-map';
import type { FarmerMap, FarmerMlSection, FarmerReportModel, FarmerTone } from './model';

/**
 * The picture farmer report: five A4 pages. Page 1: header facts, the big traffic-light
 * boxes, then the ML crop map ("What is growing where": coloured delineated fields with the
 * thick farm boundary over terrain shading, crop-name legend, captions and the location
 * line; no comparison line, no top-action preview). Without an ML section, page 1 shows the
 * farm-boundary card over the terrain instead, with no crop list. Pages 2-4: crop health,
 * soil moisture and water in the crop, each drawn over the ML crop-type fields (colours
 * only, no labels; or plain over the farm boundary when there is no ML result) with acres
 * per colour and plain insight lines. Page 5: weather next 7 days. There is no Remember
 * box. Only fixed colours, numbers and escaped text reach the markup.
 */

export interface FarmerRenderOptions {
  readonly geometry?: MapGeometry | undefined;
  /**
   * ML delineation result: its field colours draw the page 1 crop map and underlay the
   * page 2-4 maps. Crop names on page 1 come from `model.ml` legend rows, never from the
   * GeoJSON feature properties.
   */
  readonly mlResult?: MlClusterResult | null | undefined;
  /**
   * Optional ground-shading raster (DEM picture, else RGB) drawn under the page 1 map at
   * 0.55 opacity; the how-to-read caption is shown only when one is present.
   */
  readonly terrain?: {
    readonly href: string;
    readonly bounds: readonly [number, number, number, number];
  } | null;
  /**
   * Optional projection bounds for the page 1 map (`[minLng, minLat, maxLng, maxLat]`):
   * valid values crop an oversized terrain raster to exactly these bounds (see
   * `cropBaseOverlaySvg`); invalid or null values keep the union fit.
   */
  readonly viewBounds?: readonly [number, number, number, number] | null;
}

const TONE: Readonly<Record<FarmerTone, { fill: string; soft: string }>> = {
  good: { fill: '#1a7f37', soft: '#e3f4e7' },
  amber: { fill: '#b26a00', soft: '#fff1da' },
  red: { fill: '#b42318', soft: '#fde5e2' },
  grey: { fill: '#5f6b6d', soft: '#eceff0' },
};

const TILE_ICON = { crop: '🌱', water: '💧', weather: '⛅' } as const;

const STYLE = `
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #e9eeee; color: #10272b;
  font-family: "Segoe UI", Arial, "Noto Sans", "Segoe UI Emoji", sans-serif; font-size: 12pt; line-height: 1.3; }
.page { width: 210mm; height: 297mm; overflow: hidden; margin: 0 auto 8mm; padding: 11mm 12mm;
  background: #fff; page-break-after: always; break-after: page; display: flex; flex-direction: column; gap: 5mm; }
.page:last-child { page-break-after: auto; break-after: auto; }
h2 { font-size: 15pt; margin: 0 0 2.5mm; }
.head { background: #0f5132; color: #fff; border-radius: 3mm; padding: 4mm 6mm; }
.head h1 { font-size: 21pt; margin: 0; }
.head p { margin: 1mm 0 0; font-size: 11.5pt; }
.tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; }
.tile { border-radius: 3mm; padding: 3mm 4mm; border: 2px solid; }
.tile .t { font-size: 11pt; font-weight: 700; text-transform: uppercase; letter-spacing: .3px; }
.tile .w { font-size: 17pt; font-weight: 800; margin: 1mm 0; display: flex; align-items: center; gap: 2mm; }
.tile .w .dot { width: 5mm; height: 5mm; border-radius: 50%; display: inline-block; flex: none; }
.tile .l { font-size: 10.5pt; }
.icon { font-size: 15pt; }
.missing { margin: 0 0 3mm; padding: 2.5mm 3.5mm; border: 1px dashed #9aa8a8; border-radius: 3mm; color: #3d4f52; font-size: 10.5pt; }
.maps { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; }
.maps.one { grid-template-columns: 1fr; }
.card { border: 1px solid #c5d0d0; border-radius: 3mm; padding: 3mm; }
.card h3 { margin: 0; font-size: 14pt; }
.card .q { margin: 0 0 2mm; font-size: 10.5pt; color: #4b6166; }
.card svg { width: 100%; height: auto; display: block; }
.card.ml-card svg { width: auto; height: 74mm; max-width: 100%; margin: 0 auto; }
.maps.one .body { display: flex; gap: 5mm; align-items: center; }
.maps.one svg { width: 105mm; flex: none; }
.legend { list-style: none; margin: 2mm 0 0; padding: 0; }
.legend li { display: grid; grid-template-columns: 6mm 1fr auto; column-gap: 2mm; align-items: center; margin-bottom: 1.3mm; font-size: 11pt; }
.sw { width: 6mm; height: 4.5mm; border: 1px solid #10272b; display: inline-block; }
.sw.nodata { background: repeating-linear-gradient(45deg, #d5dfdf 0 2px, #9aa7a8 2px 4px); }
.bar { grid-column: 2 / 4; height: 2mm; background: #eef2f2; border-radius: 1mm; overflow: hidden; }
.bar span { display: block; height: 100%; }
.amt { font-weight: 700; }
.note { font-size: 9.5pt; color: #4b6166; margin: 1.5mm 0 0; }
.insights p { margin: 2mm 0 0; font-size: 11.5pt; }
.jobs { display: flex; flex-direction: column; gap: 2.5mm; }
.job { display: grid; grid-template-columns: 12mm 1fr auto; gap: 3mm; align-items: center;
  border-left: 6px solid; border-radius: 2mm; padding: 2.5mm 3mm; background: #f6f9f9; }
.job .ji { font-size: 22pt; text-align: center; }
.job .what { font-weight: 700; font-size: 12.5pt; }
.job .where { font-size: 10.5pt; color: #4b6166; }
.job .when { text-align: right; font-weight: 800; font-size: 11pt; }
.job .prio { display: block; font-size: 9.5pt; font-weight: 700; }
.calm { background: #e3f4e7; border-radius: 2mm; padding: 3mm 4mm; font-size: 13pt; font-weight: 700; margin: 0; }
.days { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2mm; }
.day { border: 1px solid #c5d0d0; border-radius: 2mm; text-align: center; padding: 2mm 1mm; font-size: 10.5pt; }
.day.rain { background: #e6f0fa; border-color: #2f6fa8; }
.day .d { font-weight: 700; }
.day .i { font-size: 20pt; display: block; margin: 1mm 0; }
ul.advice { margin: 3mm 0 0; padding-left: 6mm; font-size: 12pt; }
ul.advice li { margin-bottom: 1.5mm; }
.frost { margin: 3mm 0 0; padding: 2.5mm 4mm; border-radius: 2mm; background: #e6f0fa; border-left: 6px solid #2f6fa8; font-weight: 700; }
.foot { margin-top: auto; font-size: 9pt; color: #4b6166; }
@media print { html, body { background: #fff; } .page { margin: 0; } }
`;

const r1 = (v: number): string => (Math.round(v * 10) / 10).toString();

function headerBlock(m: FarmerReportModel): string {
  const h = m.header;
  const line1 = [h.area, h.sown === null ? null : `Sown ${h.sown}`, h.cropAge]
    .filter((x): x is string => x !== null)
    .join(' · ');
  const line2 = [
    h.picture === null ? null : `Last clear photo: ${h.picture}`,
    h.reportDate === null ? null : `Report: ${h.reportDate}`,
  ]
    .filter((x): x is string => x !== null)
    .join(' · ');
  return (
    `<header class="head"><h1>${e(h.title)}</h1>` +
    (line1 === '' ? '' : `<p>${e(line1)}</p>`) +
    (line2 === '' ? '' : `<p>${e(line2)}</p>`) +
    `</header>`
  );
}

function tilesBlock(m: FarmerReportModel): string {
  const tiles = m.tiles
    .map((t) => {
      const c = TONE[t.tone];
      return (
        `<div class="tile tone-${t.tone}" style="border-color:${c.fill};background:${c.soft}">` +
        `<div class="t"><span class="icon" aria-hidden="true">${TILE_ICON[t.id]}</span> ${e(t.title)}</div>` +
        `<div class="w" style="color:${c.fill}"><span class="dot" style="background:${c.fill}"></span>${e(t.word)}</div>` +
        `<div class="l">${e(t.line)}</div></div>`
      );
    })
    .join('');
  return `<section class="tiles" aria-label="Field at a glance">${tiles}</section>`;
}

type Project = (longitude: number, latitude: number) => readonly [number, number];

function markersOn(map: FarmerMap, project: Project | null): string {
  if (project === null) return '';
  return map.markers
    .map(({ text, centroid: [lng, lat] }) => {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return '';
      const [px, py] = project(lng, lat);
      const x = Math.min(MAP_WIDTH - 14, Math.max(14, px));
      const y = Math.min(MAP_HEIGHT - 14, Math.max(14, py));
      return (
        `<circle cx="${r1(x)}" cy="${r1(y)}" r="11" fill="#ffffff" stroke="#10272b" stroke-width="2"/>` +
        `<text x="${r1(x)}" y="${r1(y)}" font-size="13" font-weight="800" fill="#10272b" text-anchor="middle" dominant-baseline="central">${e(text.slice(0, 2))}</text>`
      );
    })
    .join('');
}

/**
 * The map for one picture page. With ML crop fields it is drawn over the crop-type basemap
 * (`cropBaseOverlaySvg`: crop colours underneath, this page's cell colours on top, thick farm
 * outline over everything); without them it is the plain cell map (`fieldMapSvg`).
 */
function mapSvg(
  map: FarmerMap,
  geometry: MapGeometry | undefined,
  mlFeatures: readonly Readonly<Record<string, unknown>>[],
): string | null {
  if (geometry === undefined || geometry.cells.length === 0) return null;
  const fills = new Map(map.legend.map((l) => [l.cls, l.fill]));
  const cellFillOf = (cell: MapGeometry['cells'][number]): string | null => {
    const cls = map.cells[String(cell.properties.grid_id)];
    return cls === undefined ? null : (fills.get(cls) ?? null);
  };
  if (mlFeatures.length > 0) {
    const svg = cropBaseOverlaySvg({
      mlFeatures,
      mlFillOf: mlFeatureFill,
      cells: geometry.cells,
      cellFillOf,
      farm: geometry.farm,
      label: `${map.title} map of the field over the crop fields. North is up.`,
      markers: (project) => markersOn(map, project),
    });
    if (svg !== null) return svg;
  }
  const svg = fieldMapSvg({
    cells: geometry.cells,
    farm: geometry.farm,
    fillOf: cellFillOf,
    label: e(`${map.title} map of the field. North is up.`),
  });
  if (svg === null) return null;
  const overlay = markersOn(map, mapProjector(geometry.cells, geometry.farm));
  return overlay === ''
    ? svg
    : svg.replace(/<\/svg>$/, `<g aria-hidden="true">${overlay}</g></svg>`);
}

function legendBlock(map: FarmerMap): string {
  const rows = map.legend
    .map((l) => {
      const pct = Math.round(l.share * 100);
      return (
        `<li><span class="sw" style="background:${l.fill}"></span><span>${e(l.word)}</span>` +
        `<span class="amt">${e(l.acres ?? 'part of field')}</span>` +
        `<span class="bar"><span style="width:${String(pct)}%;background:${l.fill}"></span></span></li>`
      );
    })
    .join('');
  const unseen = Math.max(0, 1 - map.legend.reduce((sum, l) => sum + l.share, 0));
  const unseenRow =
    unseen < 0.005
      ? ''
      : `<li><span class="sw nodata"></span><span>${e('Not seen (cloud)')}</span><span class="amt">${e(map.unseenAcres ?? 'some part')}</span></li>`;
  return `<ul class="legend">${rows}${unseenRow}</ul>`;
}

type PicturePageId = 'health' | 'soil' | 'water';

const PAGE_TITLES: Readonly<Record<PicturePageId, string>> = {
  health: 'Crop health',
  soil: 'Soil moisture',
  water: 'Water in crop',
};

const PAGE_MISSING: Readonly<Record<PicturePageId, string>> = {
  health: 'No clear crop picture this time (cloud, or field too small). Walk the field to check.',
  soil: 'Satellite could not check soil wetness clearly. Check by hand.',
  water: 'Satellite could not see leaf water clearly.',
};

/** Up to 3 plain insight lines for a picture page, each its own paragraph. */
function insightsBlock(lines: readonly string[] | undefined): string {
  const shown = (lines ?? []).filter((line) => line !== '').slice(0, 3);
  if (shown.length === 0) return '';
  return `<div class="insights">${shown.map((line) => `<p>${e(line)}</p>`).join('')}</div>`;
}

/**
 * One picture page (health, soil or water): its title and question, the map with its legend
 * and the how-to-read note, and the page's insight lines. When the map could not be drawn the
 * page still answers in words: the not-seen text plus any insight lines.
 */
function picturePage(
  id: PicturePageId,
  map: FarmerMap | undefined,
  geometry: MapGeometry | undefined,
  mlFeatures: readonly Readonly<Record<string, unknown>>[],
  insights: readonly string[] | undefined,
): string {
  const title = map?.title ?? PAGE_TITLES[id];
  const insightsHtml = insightsBlock(insights);
  if (map === undefined) {
    return (
      `<section class="page"><section><h2>${e(title)}</h2>` +
      `<p class="missing">${e(PAGE_MISSING[id])}</p>${insightsHtml}</section></section>`
    );
  }
  const svg = mapSvg(map, geometry, mlFeatures);
  const mapHtml =
    svg === null
      ? `<p class="missing">${e(PAGE_MISSING[id])}</p>`
      : `<section class="maps one"><article class="card map-${map.id}">` +
        `<p class="q">${e(map.question)}</p>` +
        `<div class="body">${svg}<div>${legendBlock(map)}<p class="note">${e(map.note)}</p></div></div></article>` +
        '<p class="note">Dark line shows your farm boundary. Grey stripes mean the satellite could not see that part.</p></section>';
  return `<section class="page"><section><h2>${e(title)}</h2>${mapHtml}${insightsHtml}</section></section>`;
}

/** The farm's location line (e.g. "Location: 22.4936 N, 72.0047 E"), or '' when none. */
function locationLine(m: FarmerReportModel): string {
  const text: string | null = m.locationText ?? null;
  return text === null || text === '' ? '' : `<p class="note">${e(text)}</p>`;
}

/**
 * Page 1's crop legend: a swatch, the satellite crop name and its part count and acres
 * ("28 parts · about 98 acres"), in model order (already "Other" last). No comparison
 * line is ever drawn from the ML section.
 */
function mlLegendBlock(ml: FarmerMlSection): string {
  const rows = ml.crops
    .map((row) => {
      const count = `${String(row.farms)} ${row.farms === 1 ? 'part' : 'parts'}`;
      const right = row.acres === null || row.acres === '' ? count : `${count} · ${row.acres}`;
      return (
        `<li><span class="sw" style="background:${safeCropColor(row.color)}"></span>` +
        `<span>${e(row.crop)}</span><span class="amt">${e(right)}</span></li>`
      );
    })
    .join('');
  return `<ul class="legend">${rows}</ul>`;
}

/**
 * Page 1 without an ML section: the whole-farm boundary over the terrain shading (when
 * given), with the same captions and location line as the ML map, and no crop list.
 * Only the location line remains when no map can be drawn.
 */
function farmBoundaryCard(m: FarmerReportModel, options: FarmerRenderOptions): string {
  const terrain = options.terrain ?? null;
  const svg = cropBaseOverlaySvg({
    farm: options.geometry?.farm ?? null,
    background: terrain,
    viewBounds: options.viewBounds ?? null,
    label: 'Map of your whole farm. North is up.',
  });
  const location = locationLine(m);
  if (svg === null) return location;
  const terrainCaption =
    terrain === null
      ? ''
      : `<p class="note">${e('Ground shading shows high and low land. Low parts may collect water.')}</p>`;
  return (
    `<article class="card farm-boundary-card">${svg}` +
    `<p class="note">${e('Thick dark line shows your whole farm.')}</p>` +
    terrainCaption +
    location +
    `</article>`
  );
}

/**
 * Page 1's ML crop block (or the farm-boundary fallback when there is no ML section):
 * "What is growing where", the parts intro, the coloured delineated fields over the
 * terrain with the thick farm boundary, the captions and location line, then the
 * crop-name legend and the "Other" note. `ml.compareLine` is deliberately never
 * rendered, and there is no top-action preview or status sentence on page 1.
 */
function mlBlock(m: FarmerReportModel, options: FarmerRenderOptions): string {
  // Null (or a model built before the field existed) falls back to the boundary card.
  const ml: FarmerMlSection | null = m.ml ?? null;
  if (ml === null) return farmBoundaryCard(m, options);
  const features = options.mlResult?.geojson.features ?? [];
  const terrain = options.terrain ?? null;
  const svg = cropBaseOverlaySvg({
    mlFeatures: features,
    mlFillOf: mlFeatureFill,
    farm: options.geometry?.farm ?? null,
    background: terrain,
    viewBounds: options.viewBounds ?? null,
    label: 'Map of small fields by crop. North is up.',
  });
  const mapCard = svg === null ? '' : `<article class="card ml-card">${svg}</article>`;
  const intro =
    ml.fields === 1
      ? 'The satellite split your farm into 1 part.'
      : `The satellite split your farm into ${String(ml.fields)} parts.`;
  const captions =
    svg === null
      ? ''
      : `<p class="note">${e('Thick dark line shows your whole farm.')}</p>` +
        (terrain === null
          ? ''
          : `<p class="note">${e('Ground shading shows high and low land. Low parts may collect water.')}</p>`);
  const otherNote = ml.otherNote
    ? `<p class="note">${e('Other means a rare crop the satellite cannot name clearly.')}</p>`
    : '';
  return (
    `<section><h2>What is growing where</h2><p>${e(intro)}</p>` +
    `${mapCard}${captions}${locationLine(m)}${mlLegendBlock(ml)}${otherNote}</section>`
  );
}

const ML_HEX_FILL = /^#[0-9A-Fa-f]{3,8}$/;

/** A field's fill: its `cropColor` hex when present, else its `crop`, else null (no-data fill). */
function mlFeatureFill(feature: Readonly<Record<string, unknown>>): string | null {
  const properties: unknown = feature.properties;
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties))
    return null;
  const p = properties as Readonly<Record<string, unknown>>;
  const cropColor = p.cropColor;
  if (typeof cropColor === 'string' && ML_HEX_FILL.test(cropColor)) return cropColor;
  const crop = p.crop;
  return typeof crop === 'string' && crop !== '' ? crop : null;
}

const num = (n: number | null): string => (n === null ? '–' : String(n));

function weatherBlock(m: FarmerReportModel): string {
  const w = m.weather;
  const frost = w.frost ? `<p class="frost">${e(w.frost)}</p>` : '';
  if (!w.available) return `<p>${e(w.unavailableText)}</p>${frost}`;
  const days = w.days
    .map((d) => {
      const rainy = d.rainMm !== null && d.rainMm >= 1;
      const icon = rainy ? '🌧' : d.windy ? '💨' : '☀️';
      const rain = d.rainMm === null ? '' : rainy ? `${String(d.rainMm)} mm` : 'No rain';
      return (
        `<div class="day${rainy ? ' rain' : ''}"><div class="d">${e(d.label)}</div>` +
        `<span class="i" aria-hidden="true">${icon}</span>${e(`${num(d.high)}° / ${num(d.low)}°`)}` +
        `<br>${e(rain)}${d.windy ? '<br>Windy' : ''}</div>`
      );
    })
    .join('');
  const advice = w.advice.map((line) => `<li>${e(line)}</li>`).join('');
  return (
    `<div class="days">${days}</div>` +
    (advice === '' ? '' : `<ul class="advice">${advice}</ul>`) +
    frost
  );
}

/**
 * A self-contained, print-ready picture report in five A4 pages: (1) header facts, traffic
 * lights and the ML crop map (or the farm-boundary card without an ML section);
 * (2) crop health, (3) soil moisture and (4) water in the crop, each over the ML crop-type
 * fields (colours only, or the plain farm boundary without an ML result) with plain insight
 * lines; (5) weather. Satellite crop names appear only in the page 1 legend; there is no
 * setup-crop comparison line and no Remember box. The "change" map is no longer a page:
 * its insight lives in the health lines.
 */
export function renderFarmerHtml(m: FarmerReportModel, options: FarmerRenderOptions = {}): string {
  const mlFeatures = options.mlResult?.geojson.features ?? [];
  const mapOf = (id: PicturePageId): FarmerMap | undefined => m.maps.find((x) => x.id === id);
  const insights = m.pageInsights;
  const page1 = `<section class="page">${headerBlock(m)}${tilesBlock(m)}${mlBlock(m, options)}</section>`;
  const healthPage = picturePage(
    'health',
    mapOf('health'),
    options.geometry,
    mlFeatures,
    insights.health,
  );
  const soilPage = picturePage('soil', mapOf('soil'), options.geometry, mlFeatures, insights.soil);
  const waterPage = picturePage(
    'water',
    mapOf('water'),
    options.geometry,
    mlFeatures,
    insights.water,
  );
  // Null/empty (or a model built before the field existed) draws no next-check line.
  const nextCheckText: string | null = m.nextCheckText ?? null;
  const nextCheck =
    nextCheckText === null || nextCheckText === '' ? '' : `<p class="note">${e(nextCheckText)}</p>`;
  const weatherPage =
    `<section class="page">` +
    `<section><h2>Weather next 7 days</h2>${weatherBlock(m)}</section>` +
    nextCheck +
    `<p class="foot">${e('Colours come from satellite pictures. Grey striped squares were hidden by cloud.')}</p></section>`;
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${e(`Farmer report: ${m.header.title}`)}</title>` +
    `<style>${STYLE}</style></head><body>${page1}${healthPage}${soilPage}${waterPage}${weatherPage}</body></html>`
  );
}
