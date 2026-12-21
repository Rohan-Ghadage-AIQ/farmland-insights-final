import type { FarmFeatureCollection, GridAnalysisFeature, PaletteMode } from '@/domain';
import { escapeHtml as e, finite, safeDate, safeMapImage } from '../report-html';
import type {
  AreaScore,
  CellClass,
  DayCell,
  Finding,
  MapSpec,
  Priority,
  Rated,
  SummaryModel,
  TodoItem,
  WeatherSummary,
  Zone,
} from './model';
import { AREA_SCORE_NOTE } from './area-scores';
import type { FarmerGuide, GuideBlock } from './farmer-guide';
import { guidePages, weatherFitsPage1 } from './page-fit';
import { classFill, inkOn, summaryMapSvg } from './render-map';
import { summaryStyle } from './style';

/**
 * Lays a `SummaryModel` out as a self-contained, print-ready A4 web page (two pages, then the farmer guide). It decides no
 * wording: every sentence comes from the model, every dynamic string is escaped, and a missing part
 * becomes a grey "Not available: reason" line. See docs/summary-report-spec.md.
 */

export interface SummaryRenderOptions {
  /** The cells (and field outline) the map is drawn from: the model only carries classes by id. */
  readonly geometry?:
    | {
        readonly cells: readonly GridAnalysisFeature[];
        readonly farm?: FarmFeatureCollection | null | undefined;
        readonly paletteMode?: PaletteMode | undefined;
      }
    | undefined;
  /** Colour palette of the map and ratings; `standard` when omitted. */
  readonly paletteMode?: PaletteMode | undefined;
  /** A PNG data URL shown instead of the map when no geometry is given. Anything else is ignored. */
  readonly mapImage?: string | null | undefined;
}

const FALLBACK_DISCLAIMER =
  'This report uses satellite images and weather forecasts. It points to where to look; it does not diagnose. Walk the flagged zones first and confirm with your own eyes, soil checks or a local agronomist before spraying or applying fertiliser. Follow the label dose and local advice.';
const FALLBACK_FORECAST =
  'Forecast not available. Check a local forecast before irrigating or spraying.';
const MAX_DAYS = 7;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MAX_GAPS = 5;
const NBSP = ' ';

// ---------------------------------------------------------------------------------------------
// Small helpers

/** `20 Nov 2026` from an ISO date or date-time, or null. */
function dateText(value: string | null | undefined): string | null {
  const iso = safeDate(value?.slice(0, 10));
  if (iso === null) return null;
  const month = MONTHS[Number(iso.slice(5, 7)) - 1];
  return month === undefined
    ? null
    : `${String(Number(iso.slice(8, 10)))} ${month} ${iso.slice(0, 4)}`;
}

/** A grey line for a part that is missing; the reason is shown, never a blank or a zero. */
function naInner(reason: string): string {
  const text = reason.trim();
  if (/not available/i.test(text)) return e(text);
  return `<b>Not available:</b> ${e(text === '' ? 'no data' : text)}`;
}

function notAvailable(reason: string): string {
  return `<p class="na">${naInner(reason)}</p>`;
}

const BANDS: ReadonlySet<string> = new Set([
  'good',
  'medium',
  'bad',
  'dry',
  'adequate',
  'wet',
  'none',
]);
/** Bands without their own colour ('expected' for a young crop) use the neutral grey. */
const bandClass = (band: string): string => `b-${BANDS.has(band) ? band : 'none'}`;

/** A rating as a word and a symbol: never colour alone. */
function ratedChip(rated: Rated): string {
  return (
    `<span class="chip ${bandClass(rated.band)}"><span class="sym" aria-hidden="true">${e(rated.symbol)}</span>` +
    `${e(rated.word)}</span>`
  );
}

const PRIORITY: ReadonlyMap<string, { word: string; bars: number }> = new Map([
  ['high', { word: 'High', bars: 3 }],
  ['medium', { word: 'Medium', bars: 2 }],
  ['low', { word: 'Low', bars: 1 }],
]);

/** Priority as a word and one to three bars. */
function priorityMark(priority: Priority): string {
  const { word, bars } = PRIORITY.get(priority) ?? { word: 'Low', bars: 1 };
  const cells = [1, 2, 3].map((n) => `<i${n <= bars ? ' class="on"' : ''}></i>`).join('');
  return `<span class="prio"><span class="bars" aria-hidden="true">${cells}</span>${word}</span>`;
}

const STATUS_SYMBOL: ReadonlyMap<string, readonly [string, string]> = new Map([
  ['healthy', ['✓', 'good']],
  ['minor', ['✓', 'good']],
  ['mixed', ['!', 'medium']],
  ['attention', ['×', 'bad']],
  ['nodata', ['–', 'none']],
]);

function footer(model: SummaryModel, page: number): string {
  const generated = dateText(model.header.generatedAt);
  return (
    `<footer class="foot"><span>Summary report</span>` +
    `<span>${generated === null ? '' : `Generated ${e(generated)}`}</span><span>Page ${String(page)}</span></footer>`
  );
}

// ---------------------------------------------------------------------------------------------
// Page 1

function periodText(model: SummaryModel): string | null {
  const start = dateText(model.header.periodStart);
  const end = dateText(model.header.periodEnd);
  if (start !== null && end !== null) return `${start} to ${end}`;
  return start ?? end;
}

function areaText(model: SummaryModel): string | null {
  const { areaHa, cellCount, gridSizeM } = model.header;
  const ha = finite(areaHa);
  const grid = finite(gridSizeM);
  const parts: string[] = [];
  if (ha !== null) parts.push(`${ha.toFixed(ha < 10 ? 2 : 1)}${NBSP}ha`);
  if (cellCount > 0) {
    parts.push(
      `${String(cellCount)}${NBSP}cells${grid === null ? '' : ` of${NBSP}${String(Math.round(grid))}${NBSP}m`}`,
    );
  }
  return parts.length === 0 ? null : parts.join(', ');
}

/** The model's own words for the picture (dated, averaged, or none), else the date, else nothing. */
function satelliteFact(model: SummaryModel): string | null {
  const text = model.header.satelliteText?.trim();
  return text !== undefined && text !== '' ? text : dateText(model.header.satelliteDate);
}

/** "Sown 15 Nov 2026 · Day 25 after sowing: ..." — the sowing date and the stage, either alone. */
function stageLine(header: SummaryModel['header']): string {
  const sown = dateText(header.sowingDate ?? null);
  const stage = header.stageText?.trim() ?? '';
  const parts = [sown === null ? null : `Sown ${sown}`, stage === '' ? null : stage].filter(
    (v): v is string => v !== null,
  );
  return parts.length === 0 ? '' : `<p class="stage">${e(parts.join(' · '))}</p>`;
}

function masthead(model: SummaryModel): string {
  const { header } = model;
  const crop = [header.crop, header.cropCategory].filter((v): v is string => !!v).join(' · ');
  const fact = (label: string, value: string | null): string =>
    `<div><dt>${e(label)}</dt><dd>${value === null ? 'not available' : e(value)}</dd></div>`;
  return (
    `<header class="masthead"><h1>${e(header.title)}</h1>` +
    (crop === '' ? '' : `<p class="crop">${e(crop)}</p>`) +
    stageLine(header) +
    `<dl class="facts">${fact('Field', areaText(model))}${fact('Analysis period', periodText(model))}` +
    fact('Satellite picture', satelliteFact(model)) +
    (header.mlLine === null || header.mlLine === undefined || header.mlLine === ''
      ? ''
      : fact('ML crops', header.mlLine)) +
    fact('Forecast from', dateText(header.forecastDate)) +
    `${fact('Report made', dateText(header.generatedAt))}</dl></header>`
  );
}

function bottomLine(model: SummaryModel): string {
  const { status, statusLabel, sentences } = model.bottomLine;
  const [symbol, band] = STATUS_SYMBOL.get(status) ?? ['–', 'none'];
  const lines = sentences.length === 0 ? '' : sentences.map((s) => `<p>${e(s)}</p>`).join('');
  return (
    `<section class="sec"><h2>Bottom line</h2><div class="bottom">` +
    `<span class="status ${bandClass(band)}"><span class="sym" aria-hidden="true">${e(symbol)}</span>${e(statusLabel)}</span>` +
    `<div class="lines">${lines}</div></div></section>`
  );
}

function todoBox(item: TodoItem, number: number): string {
  return (
    `<li class="todo"><span class="no" aria-hidden="true">${String(number)}</span>` +
    `<p class="act">${e(item.action)}</p>${priorityMark(item.priority)}` +
    `<dl><div><dt>Where</dt><dd>${e(item.where)}</dd></div>` +
    `<div><dt>Why</dt><dd>${e(item.why)}</dd></div>` +
    `<div><dt>By when</dt><dd>${e(item.whenLabel)}</dd></div></dl></li>`
  );
}

function doFirst(model: SummaryModel): string {
  let body: string;
  if (model.doFirst.length > 0) {
    body = `<ol class="first">${model.doFirst.map((item, i) => todoBox(item, i + 1)).join('')}</ol>`;
  } else if (model.nothingUrgentText !== null && model.nothingUrgentText.trim() !== '') {
    body = `<p class="calm">${e(model.nothingUrgentText)}</p>`;
  } else if (model.thisWeek.length > 0) {
    body = '<p class="calm">Nothing is urgent today.</p>';
  } else {
    body = notAvailable('no actions could be worked out from this analysis.');
  }
  return `<section class="sec"><h2>Do this first</h2>${body}</section>`;
}

function thisWeek(model: SummaryModel): string {
  if (model.thisWeek.length === 0) return '';
  const offset = model.doFirst.length;
  const rows = model.thisWeek
    .map(
      (item, i) =>
        `<tr><th scope="row"><span class="n" aria-hidden="true">${String(offset + i + 1)}</span>${e(item.action)}</th>` +
        `<td>${e(item.where)}</td><td>${e(item.why)}</td><td>${e(item.whenLabel)}</td>` +
        `<td>${priorityMark(item.priority)}</td></tr>`,
    )
    .join('');
  return (
    `<section class="sec"><h2>This week and next</h2><div class="table-wrap"><table class="week">` +
    `<thead><tr><th scope="col" class="c-act">Action</th><th scope="col">Where</th><th scope="col">Why</th>` +
    `<th scope="col" class="c-when">By when</th><th scope="col" class="c-prio">Priority</th></tr></thead>` +
    `<tbody>${rows}</tbody></table></div></section>`
  );
}

function watch(model: SummaryModel): string {
  if (model.watch.length === 0) return '';
  const items = model.watch.map((w) => `<li>${e(w.text)}</li>`).join('');
  return `<section class="sec"><h2>Watch</h2><ul class="watch">${items}</ul></section>`;
}

// ---------------------------------------------------------------------------------------------
// Page 2

/** A different mark for every weather word, none of them the radar soil-moisture symbols (○ ◐ ●). */
const FLAG_GLYPH: ReadonlyMap<string, string> = new Map([
  ['dry', '☼'],
  ['rain', '☂'],
  ['hot', '▲'],
  ['cold nights', '▼'],
  ['windy', '≈'],
]);

/** The model says "Dry" for a day without rain; on the page that reads "No rain" (not the dry soil). */
const FLAG_WORD: ReadonlyMap<string, string> = new Map([['dry', 'No rain']]);

function number(value: number | null, suffix: string, decimals = 0): string {
  const v = finite(value);
  if (v === null) return '–';
  const rounded = Number(v.toFixed(decimals));
  return `${String(Object.is(rounded, -0) ? 0 : rounded)}${suffix}`;
}

function dayCard(day: DayCell): string {
  const raw = day.flag.trim();
  const flag = FLAG_WORD.get(raw.toLowerCase()) ?? raw;
  const glyph = FLAG_GLYPH.get(raw.toLowerCase());
  const rain = finite(day.rainMm);
  const rainText = number(day.rainMm, ' mm', rain !== null && rain < 10 ? 1 : 0).replace(
    '.0 ',
    ' ',
  );
  const bar =
    rain === null
      ? ''
      : `<span class="rainbar" aria-hidden="true"><i style="width:${String(Math.round(Math.min(100, (rain / 20) * 100)))}%"></i></span>`;
  return (
    `<li class="day"><h3>${e(day.label)}</h3>` +
    `<span class="flag">${glyph === undefined ? '' : `<span aria-hidden="true">${glyph} </span>`}${e(flag)}</span>` +
    `<span class="temps"><span class="hi"><span class="sr">High </span>${number(day.tmaxC, '°')}</span>` +
    `<span class="lo"><span class="sr"> Low </span>/ ${number(day.tminC, '°C')}</span></span>` +
    `<span class="rain">Rain ${rainText}</span>${bar}` +
    `<span class="wind">Wind ${number(day.windKmh, ' km/h')}</span></li>`
  );
}

function weatherSection(weather: WeatherSummary, compact: boolean): string {
  const title = '<h2>Weather in the next 7 days</h2>';
  if (!weather.available || weather.days.length === 0) {
    return `<section class="sec">${title}${notAvailable(weather.unavailableText ?? FALLBACK_FORECAST)}</section>`;
  }
  const key = '<p class="cap wx-key">Each day: high / low temperature, rain and wind.</p>';
  const strip = `${key}<ul class="days">${weather.days.slice(0, MAX_DAYS).map(dayCard).join('')}</ul>`;
  const lines: string[] = [];
  const past = finite(weather.pastRainMm);
  const next = finite(weather.nextRainMm);
  if (past !== null || next !== null) {
    lines.push(
      `<p><b>Rain:</b> ${past === null ? '' : `${number(past, ' mm', 1)} in the last 5 days`}` +
        `${past !== null && next !== null ? ', ' : ''}${next === null ? '' : `${number(next, ' mm', 1)} expected in the next 7`}.</p>`,
    );
  }
  if (weather.irrigationLine !== null) {
    lines.push(`<p><b>Good days to irrigate:</b> ${e(weather.irrigationLine)}</p>`);
  }
  if (weather.sprayLine !== null) {
    lines.push(`<p><b>Good hours to spray:</b> ${e(weather.sprayLine)}</p>`);
  }
  for (const advice of weather.adviceLines) lines.push(`<p>${e(advice)}</p>`);
  return `<section class="sec${compact ? ' wx-compact' : ''}">${title}${strip}${lines.length === 0 ? '' : `<div class="wx-lines">${lines.join('')}</div>`}</section>`;
}

function scoreRow(score: AreaScore): string {
  const value = finite(Number.parseFloat(score.scoreText));
  const width = value === null ? null : Math.round(Math.min(1, Math.max(0, value)) * 100);
  const meter =
    width === null
      ? ''
      : `<div class="meter"><span class="track" aria-hidden="true"><i style="width:${String(width)}%"></i></span>` +
        `<span class="val">${e(score.scoreText)}</span></div>`;
  return (
    `<li class="${bandClass(score.rated.band)}"><span class="nm">${e(score.name)}` +
    `${score.isFieldWide ? '<sup>*</sup>' : ''}</span>${ratedChip(score.rated)}${meter}</li>`
  );
}

function findingItem(finding: Finding): string {
  return `<li>${ratedChip(finding.rated)}<b>${e(finding.title)}.</b> ${e(finding.sentence)}</li>`;
}

const legendClassOk = (cls: string): cls is CellClass =>
  cls === 'good' || cls === 'medium' || cls === 'bad' || cls === 'nodata';

function legendList(map: MapSpec, mode: PaletteMode): string {
  if (map.legend.length === 0) return '';
  const items = map.legend
    .filter((entry) => legendClassOk(entry.cls))
    .map((entry) => {
      const fill = classFill(entry.cls, map.layer, mode);
      return (
        `<li><span class="sw" style="background:${fill};color:${inkOn(fill)}" aria-hidden="true">${e(entry.symbol)}</span>` +
        `${e(entry.label)}</li>`
      );
    })
    .join('');
  return `<ul class="legend" aria-label="Map key">${items}</ul>`;
}

function zoneTable(map: MapSpec): string {
  if (map.zones.length === 0) {
    return map.scatteredNote === null ? '' : `<p class="cap">${e(map.scatteredNote)}</p>`;
  }
  const row = (zone: Zone): string => {
    const ha = finite(zone.areaHa);
    const size = `${ha === null ? '' : `${ha.toFixed(ha < 10 ? 2 : 1)} ha, `}${String(Math.round(zone.sharePct))}%`;
    const flags = zone.flags.map((flag) => `<span class="fl">${e(flag)}</span>`).join('');
    return (
      `<tr><th scope="row"><span class="let">${e(zone.letter)}</span> ${e(zone.name)}</th>` +
      `<td>${e(size)}</td><td>${flags}</td></tr>`
    );
  };
  const note =
    map.scatteredNote === null ? '' : `<tr><td colspan="3">${e(map.scatteredNote)}</td></tr>`;
  return (
    `<table class="zones"><caption class="sr">Weak zones on the map</caption><thead><tr><th scope="col">Zone</th>` +
    `<th scope="col">Size</th><th scope="col">What is low there</th></tr></thead>` +
    `<tbody>${map.zones.map(row).join('')}${note}</tbody></table>`
  );
}

function mapColumn(model: SummaryModel, options: SummaryRenderOptions, mode: PaletteMode): string {
  const { map } = model;
  if (map.layer === 'none') return notAvailable('the field map could not be drawn.');
  const svg = summaryMapSvg(map, options.geometry, mode);
  const image = svg === null ? safeMapImage(options.mapImage) : null;
  if (svg === null && image === null) return notAvailable('the field map could not be drawn.');
  const picture =
    svg ?? `<img class="map-img" src="${image ?? ''}" alt="Map of the field. ${e(map.caption)}">`;
  return (
    `<figure>${picture}${map.caption === '' ? '' : `<figcaption class="cap">${e(map.caption)}</figcaption>`}</figure>` +
    `${legendList(map, mode)}${zoneTable(map)}`
  );
}

function fieldSection(
  model: SummaryModel,
  options: SummaryRenderOptions,
  mode: PaletteMode,
): string {
  const scores =
    model.areaScores.length === 0
      ? notAvailable('no area scores could be worked out.')
      : `<ul class="scores">${model.areaScores.map(scoreRow).join('')}</ul>` +
        `<p class="scores-note">${e(AREA_SCORE_NOTE)}${
          model.areaScores.some((score) => score.isFieldWide)
            ? ' * Same across the whole farm.'
            : ''
        }</p>`;
  // A part that could not be checked is listed once, under "What we could not check", not here.
  const shown = model.findings.filter((finding) => finding.available && finding.sentence !== '');
  const findings =
    shown.length === 0
      ? notAvailable('no field findings could be worked out.')
      : `<ul class="finds">${shown.map(findingItem).join('')}</ul>`;
  return (
    `<section class="sec flow"><h2>How the field is doing</h2><div class="field">` +
    `<div>${scores}${findings}</div><div>${mapColumn(model, options, mode)}</div></div></section>`
  );
}

function gapsSection(model: SummaryModel): string {
  const hidden = model.notChecked.length - MAX_GAPS;
  const more =
    hidden > 0
      ? `<li class="more">and ${String(hidden)} more thing${hidden === 1 ? '' : 's'} we could not check</li>`
      : '';
  const body =
    model.notChecked.length === 0
      ? '<p class="na">Nothing was left out of this check.</p>'
      : `<ul class="gaps">${model.notChecked
          .slice(0, MAX_GAPS)
          .map((item) => `<li><b>${e(item.what)}:</b> ${e(item.reason)}</li>`)
          .join('')}${more}</ul>`;
  return `<section class="sec"><h2>What we could not check</h2>${body}</section>`;
}

function confidenceSection(model: SummaryModel): string {
  const { confidence, methodNote } = model;
  const rated: Rated =
    confidence.level === 'High'
      ? { word: 'High', symbol: '✓', band: 'good' }
      : confidence.level === 'Medium'
        ? { word: 'Medium', symbol: '!', band: 'medium' }
        : { word: 'Low', symbol: '×', band: 'bad' };
  const line = confidence.line.trim() === '' ? `Confidence: ${confidence.level}.` : confidence.line;
  return (
    `<section class="sec conf"><h2>How sure are we</h2><div class="conf-body"><div>` +
    `<p><span class="chip ${bandClass(rated.band)}"><span class="sym" aria-hidden="true">${e(rated.symbol)}</span>${e(rated.word)}</span> ${e(line)}</p>` +
    (confidence.limit === '' ? '' : `<p class="lim">${e(confidence.limit)}</p>`) +
    (methodNote === null || methodNote === '' ? '' : `<p class="method">${e(methodNote)}</p>`) +
    `</div><div>${disclaimerBox(model)}</div></div></section>`
  );
}

function nextSection(model: SummaryModel): string {
  const { date, text } = model.nextCheck;
  const when = dateText(date);
  const body =
    text.trim() !== ''
      ? `<p>${e(text)}</p>`
      : when !== null
        ? `<p class="when">Next check: on or after ${e(when)}.</p>`
        : notAvailable('no date for the next check.');
  return `<section class="sec next"><h2>Next check</h2>${body}</section>`;
}

function glossarySection(model: SummaryModel): string {
  if (model.glossary.length === 0) return '';
  const entries = model.glossary
    .map((g) => `<div><dt>${e(g.term)}</dt><dd>${e(g.meaning)}</dd></div>`)
    .join('');
  return `<section class="small-print"><h2>Words used</h2><dl class="gloss">${entries}</dl></section>`;
}

function disclaimerBox(model: SummaryModel): string {
  const text = model.disclaimer.trim() === '' ? FALLBACK_DISCLAIMER : model.disclaimer;
  return `<p class="disc"><strong>Please note.</strong> ${e(text)}</p>`;
}

function guideBlocks(blocks: readonly GuideBlock[]): string {
  let html = '';
  let open: 'ul' | 'ol' | null = null;
  for (const block of blocks) {
    if (block.list !== open) {
      if (open !== null) html += `</${open}>`;
      if (block.list !== null) html += `<${block.list} class="g-${block.list}">`;
      open = block.list;
    }
    const lead =
      block.lead === null ? '' : `<b>${e(block.lead)}</b>${block.text === '' ? '' : ' '}`;
    html +=
      block.list === null ? `<p>${lead}${e(block.text)}</p>` : `<li>${lead}${e(block.text)}</li>`;
  }
  return open === null ? html : `${html}</${open}>`;
}

/** The farmer guide on its own sheets, numbered on from `firstPage`. */
function guidePagesHtml(model: SummaryModel, guide: FarmerGuide, firstPage: number): string {
  const pages = guidePages(guide);
  return pages
    .map((sections, i) => {
      const page = firstPage + i;
      const title = i === 0 ? `<h1 class="g-title">${e(guide.title)}</h1>` : '';
      const body = sections
        .map(
          (s) =>
            `<section class="sec guide"><h2>${e(s.heading)}</h2>${guideBlocks(s.blocks)}</section>`,
        )
        .join('');
      const closing =
        i === pages.length - 1 ? `<p class="disc g-close">${e(guide.closing)}</p>` : '';
      return (
        `<section class="page page-break" id="page-${String(page)}" aria-label="Page ${String(page)}: how to read this report">` +
        `${title}${body}${closing}${footer(model, page)}</section>`
      );
    })
    .join('');
}

function pageTitle(model: SummaryModel): string {
  const { header } = model;
  return [header.title, header.crop, periodText(model)]
    .filter((v): v is string => v !== null && v !== '')
    .join(' - ');
}

/** The whole page as one self-contained HTML string (inline CSS and SVG, no external files). */
export function renderSummaryHtml(model: SummaryModel, options: SummaryRenderOptions = {}): string {
  const mode: PaletteMode = options.paletteMode ?? options.geometry?.paletteMode ?? 'standard';
  const weatherOnPage1 = weatherFitsPage1(model);
  const page1 =
    `<section class="page" id="page-1" aria-label="Page 1: what to do">` +
    `${masthead(model)}${bottomLine(model)}${doFirst(model)}${thisWeek(model)}${watch(model)}` +
    `${weatherOnPage1 ? weatherSection(model.weather, false) : ''}${footer(model, 1)}</section>`;
  const page2 =
    `<section class="page page-break" id="page-2" aria-label="Page 2: how the field is doing">` +
    `${weatherOnPage1 ? '' : weatherSection(model.weather, true)}${fieldSection(model, options, mode)}` +
    `<div class="duo">${gapsSection(model)}${nextSection(model)}</div>${confidenceSection(model)}` +
    `${glossarySection(model)}${footer(model, 2)}</section>`;
  const guide = model.guide == null ? '' : guidePagesHtml(model, model.guide, 3);
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light">` +
    `<title>${e(pageTitle(model))}</title><style>${summaryStyle(mode)}</style></head>` +
    `<body><main>${page1}${page2}${guide}</main></body></html>`
  );
}
