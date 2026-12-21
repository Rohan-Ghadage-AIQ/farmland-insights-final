import type { MlClusterResult } from '@/api';
import { safeCropColor } from '../ml-crops';
import { escapeHtml as e } from '../report-html';
import { MAP_HEIGHT, MAP_WIDTH, fieldMapSvg, mapProjector, mlFieldsSvg } from '../report-map';
import type { MapGeometry } from '../summary-report/render-map';
import type {
  ActionIcon,
  FarmerMap,
  FarmerMlSection,
  FarmerReportModel,
  FarmerTone,
} from './model';

/**
 * The picture farmer report: A4 pages. Page 1: big traffic-light boxes, the crop health and
 * water maps with acres per colour, and what to do. Optional ML page, only when the ML crop
 * section is present: small fields by crop, as a map and a list. Last page: compared with past
 * years, weather and reminders. Only fixed colours, numbers and escaped text reach the markup.
 */

export interface FarmerRenderOptions {
  readonly geometry?: MapGeometry | undefined;
  /** ML delineation result for the optional crop page's map; the page still lists crops without it. */
  readonly mlResult?: MlClusterResult | null | undefined;
}

const TONE: Readonly<Record<FarmerTone, { fill: string; soft: string }>> = {
  good: { fill: '#1a7f37', soft: '#e3f4e7' },
  amber: { fill: '#b26a00', soft: '#fff1da' },
  red: { fill: '#b42318', soft: '#fde5e2' },
  grey: { fill: '#5f6b6d', soft: '#eceff0' },
};

const TILE_ICON = { crop: '🌱', water: '💧', weather: '⛅' } as const;

const ACTION_ICON: Readonly<Record<ActionIcon, string>> = {
  water: '💧',
  drain: '🌊',
  spray: '🧴',
  feed: '🌾',
  walk: '👣',
  other: '📋',
};

const PRIORITY: Readonly<Record<'high' | 'medium' | 'low', { word: string; tone: FarmerTone }>> = {
  high: { word: 'Do first', tone: 'red' },
  medium: { word: 'Soon', tone: 'amber' },
  low: { word: 'When you can', tone: 'grey' },
};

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
.remember { border: 2px solid #10272b; border-radius: 3mm; padding: 3mm 5mm; }
.remember ol { margin: 0; padding-left: 6mm; font-size: 12pt; }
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
    h.picture === null ? null : `Satellite picture: ${h.picture}`,
    h.reportDate === null ? null : `Report: ${h.reportDate}`,
  ]
    .filter((x): x is string => x !== null)
    .join(' · ');
  return (
    `<header class="head"><h1>${e(h.crop === null ? h.title : `${h.title}: ${h.crop}`)}</h1>` +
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

function markersSvg(map: FarmerMap, geometry: MapGeometry): string {
  const project = mapProjector(geometry.cells, geometry.farm);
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

function mapSvg(map: FarmerMap, geometry: MapGeometry | undefined): string | null {
  if (geometry === undefined || geometry.cells.length === 0) return null;
  const fills = new Map(map.legend.map((l) => [l.cls, l.fill]));
  const svg = fieldMapSvg({
    cells: geometry.cells,
    farm: geometry.farm,
    fillOf: (cell) => {
      const cls = map.cells[String(cell.properties.grid_id)];
      return cls === undefined ? null : (fills.get(cls) ?? null);
    },
    label: e(`${map.title} map of the field. North is up.`),
  });
  if (svg === null) return null;
  const overlay = markersSvg(map, geometry);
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
        `<span class="amt">${e(l.acres ?? `${String(pct)}%`)}</span>` +
        `<span class="bar"><span style="width:${String(pct)}%;background:${l.fill}"></span></span></li>`
      );
    })
    .join('');
  const unseen = Math.max(0, 1 - map.legend.reduce((sum, l) => sum + l.share, 0));
  const unseenRow =
    unseen < 0.005
      ? ''
      : `<li><span class="sw nodata"></span><span>${e('Not seen (cloud)')}</span><span class="amt">${e(map.unseenAcres ?? `${String(Math.round(unseen * 100))}%`)}</span></li>`;
  return `<ul class="legend">${rows}${unseenRow}</ul>`;
}

function mapCard(map: FarmerMap, geometry: MapGeometry | undefined): string {
  const svg = mapSvg(map, geometry);
  if (svg === null) return '';
  return (
    `<article class="card map-${map.id}"><h3>${e(map.title)}</h3><p class="q">${e(map.question)}</p>` +
    `<div class="body">${svg}<div>${legendBlock(map)}<p class="note">${e(map.note)}</p></div></div></article>`
  );
}

function mapsBlock(maps: readonly FarmerMap[], geometry: MapGeometry | undefined): string {
  const cards = maps.map((m) => mapCard(m, geometry)).filter((c) => c !== '');
  if (cards.length === 0) return '';
  return `<section class="maps${cards.length === 1 ? ' one' : ''}">${cards.join('')}</section>`;
}

function actionsBlock(m: FarmerReportModel): string {
  if (m.actions.length === 0) return `<p class="calm">✅ ${e(m.nothingUrgentText)}</p>`;
  const jobs = m.actions
    .map((a) => {
      const p = PRIORITY[a.priority];
      const c = TONE[p.tone].fill;
      return (
        `<div class="job" style="border-left-color:${c}"><span class="ji" aria-hidden="true">${ACTION_ICON[a.icon]}</span>` +
        `<div><div class="what">${e(a.what)}</div><div class="where">📍 ${e(a.where)}</div></div>` +
        `<div class="when"><span class="prio" style="color:${c}">● ${e(p.word)}</span>${e(a.byWhen)}</div></div>`
      );
    })
    .join('');
  return `<div class="jobs">${jobs}</div>`;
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

function mlPageBlock(m: FarmerReportModel, options: FarmerRenderOptions): string {
  // Null (or a model built before the field existed) draws no ML page, leaving the
  // rest of the report byte-identical.
  const ml: FarmerMlSection | null = m.ml ?? null;
  if (ml === null) return '';
  const features = options.mlResult?.geojson.features ?? [];
  const svg = mlFieldsSvg(features, mlFeatureFill, e('Map of small fields by crop'));
  const mapCard = svg === null ? '' : `<article class="card">${svg}</article>`;
  const intro =
    ml.fields === 1
      ? 'The satellite split your field into 1 small field.'
      : `The satellite split your field into ${String(ml.fields)} small fields.`;
  const rows = ml.crops
    .map((row) => {
      const count = `${String(row.farms)} small field${row.farms === 1 ? '' : 's'}`;
      const right = row.acres === null || row.acres === '' ? count : `${count} · ${row.acres}`;
      return (
        `<li><span class="sw" style="background:${safeCropColor(row.color)}"></span>` +
        `<span>${e(row.crop)}</span><span class="amt">${e(right)}</span></li>`
      );
    })
    .join('');
  const note = ml.otherNote
    ? `<p class="note">${e('Other means a rare crop the satellite cannot name clearly.')}</p>`
    : '';
  return (
    `<section class="page"><section><h2>What is growing where</h2><p>${e(intro)}</p>` +
    `${mapCard}<ul class="legend">${rows}</ul>${note}</section></section>`
  );
}

const num = (n: number | null): string => (n === null ? '–' : String(n));

function weatherBlock(m: FarmerReportModel): string {
  const w = m.weather;
  if (!w.available) return `<p>${e(w.unavailableText)}</p>`;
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
    `<div class="days">${days}</div>` + (advice === '' ? '' : `<ul class="advice">${advice}</ul>`)
  );
}

/**
 * A self-contained, print-ready picture report: page 1 (status and actions), the optional ML
 * crop page, then the weather page. Two A4 pages when there is no ML section, three with one.
 */
export function renderFarmerHtml(m: FarmerReportModel, options: FarmerRenderOptions = {}): string {
  const today = m.maps.filter((x) => x.id !== 'change');
  const change = m.maps.filter((x) => x.id === 'change');
  const missing = m.cropUnseen
    ? `<p class="missing">${e('Crop health map: no clear crop picture this time (cloud, or field too small). Walk the field to check.')}</p>`
    : '';
  const todayMaps = missing + mapsBlock(today, options.geometry);
  const changeMaps = mapsBlock(change, options.geometry);
  const page1 =
    `<section class="page">${headerBlock(m)}${tilesBlock(m)}` +
    (todayMaps === '' ? '' : `<section><h2>Your field today</h2>${todayMaps}</section>`) +
    `<section><h2>What to do this week</h2>${actionsBlock(m)}</section></section>`;
  const mlPage = mlPageBlock(m, options);
  const remember = m.remember.map((line) => `<li>${e(line)}</li>`).join('');
  const page2 =
    `<section class="page">` +
    (changeMaps === ''
      ? ''
      : `<section><h2>Better or worse than usual?</h2>${changeMaps}</section>`) +
    `<section><h2>Weather next 7 days</h2>${weatherBlock(m)}</section>` +
    `<section class="remember"><h2>Remember</h2><ol>${remember}</ol></section>` +
    `<p class="foot">${e('Colours come from satellite pictures. Grey striped squares were hidden by cloud.')}</p></section>`;
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${e(`Farmer report: ${m.header.crop ?? m.header.title}`)}</title>` +
    `<style>${STYLE}</style></head><body>${page1}${mlPage}${page2}</body></html>`
  );
}
