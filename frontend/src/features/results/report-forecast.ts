import { NO_VALUE, formatNumber } from '@/domain';
import type { ForecastAdvice, ForecastResponse, SprayWindow, WeatherDay } from '@/api';
import { ARCS, escapeHtml, finite, safeDate } from './report-html';

/**
 * The weather page: the 7-day table, the advice that follows from it, the hours that suit spraying,
 * and small charts of the past five days. Charts are inline SVG built from numbers and fixed colours
 * only, so the report stays one file and nothing from the server reaches an attribute unescaped.
 * The chart colours are the Okabe-Ito set, which stays readable with red-green colour-vision
 * differences, and the second line of a pair is dashed so colour is never the only signal.
 */

export const FORECAST_PAGE_ID = 'forecast';
export const PAST_WEATHER_ID = 'forecast-past';

const SEVERITY_LABEL: Readonly<Record<ForecastAdvice['severity'], string>> = {
  warning: '▲ Warning',
  advice: '● Advice',
  info: 'i Info',
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** `Tue 2026-11-27` for a calendar date, or the text itself (escaped) when it is not one. */
function dayLabel(date: string): string {
  const iso = safeDate(date);
  if (iso === null) return escapeHtml(date);
  const weekday = WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()];
  return weekday === undefined ? iso : `${weekday} ${iso}`;
}

const num = (value: number | null, decimals: number): string => {
  const v = finite(value);
  return v === null ? NO_VALUE : formatNumber(v, decimals);
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

function dayRow(day: WeatherDay): string {
  const gust = finite(day.wind_gust_max_kmh);
  return (
    `<tr><td class="strong">${dayLabel(day.date)}</td><td>${escapeHtml(day.summary)}</td>` +
    `<td class="num">${num(day.temp_min_c, 1)}</td><td class="num">${num(day.temp_max_c, 1)}</td>` +
    `<td class="num">${num(day.rain_mm, 1)}</td><td class="num">${num(day.rain_probability_max, 0)}</td>` +
    `<td class="num">${num(day.wind_max_kmh, 0)}${gust === null ? '' : `<small>gusts ${formatNumber(gust, 0)}</small>`}</td>` +
    `<td class="num">${num(day.et0_mm, 1)}</td></tr>`
  );
}

function dayTable(days: readonly WeatherDay[]): string {
  const head = [
    'Date',
    'Weather',
    'Min °C',
    'Max °C',
    'Rain mm',
    'Rain chance %',
    'Wind km/h',
    'ET mm',
  ]
    .map((label, i) => `<th${i >= 2 ? ' class="num"' : ''}>${escapeHtml(label)}</th>`)
    .join('');
  return `<div class="xscroll"><table class="forecast-days"><thead><tr>${head}</tr></thead><tbody>${days.map(dayRow).join('')}</tbody></table></div>`;
}

function adviceList(advice: readonly ForecastAdvice[]): string {
  if (advice.length === 0) {
    return '<p class="muted">No irrigation, spraying or weather advice for these days.</p>';
  }
  const items = advice
    .map((item) => {
      const dates = item.dates.map((d) => escapeHtml(safeDate(d) ?? d)).join(', ');
      return (
        `<li class="adv ${item.severity}"><span class="tag">${escapeHtml(SEVERITY_LABEL[item.severity])}</span> ` +
        `${escapeHtml(item.message)}${dates === '' ? '' : ` <span class="muted">(${dates})</span>`}</li>`
      );
    })
    .join('');
  return `<ul class="adv-list">${items}</ul>`;
}

const hour = (h: number): string => `${pad2(h === 24 ? 24 : h)}:00`;

function sprayList(windows: readonly SprayWindow[]): string {
  if (windows.length === 0) {
    return '<p class="muted">No hour in the next 7 days meets the spraying rules (light wind, low rain chance, moderate heat).</p>';
  }
  const byDate = new Map<string, string[]>();
  for (const w of windows) {
    byDate.set(w.date, [
      ...(byDate.get(w.date) ?? []),
      `${hour(w.start_hour)}–${hour(w.end_hour)}`,
    ]);
  }
  const rows = [...byDate.entries()]
    .map(
      ([date, spans]) =>
        `<li><strong>${dayLabel(date)}</strong> ${escapeHtml(spans.join(', '))}</li>`,
    )
    .join('');
  return `<ul class="spray-list">${rows}</ul><small>Local time at the farm. Good hours: wind, rain chance and heat all within the spraying limits.</small>`;
}

// ---------------------------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------------------------

const W = 240;
const H = 120;
const PAD_L = 30;
const PAD_R = 14;
const PAD_T = 8;
const PAD_B = 20;

interface Series {
  readonly name: string;
  readonly values: readonly (number | null)[];
  readonly colour: string;
  readonly dashed?: boolean;
}

interface ChartSpec {
  readonly title: string;
  readonly unit: string;
  readonly kind: 'bars' | 'lines';
  readonly series: readonly Series[];
  /** Bars and rain-like values start at zero; lines fit their own range. */
  readonly zeroBased?: boolean;
}

const r1 = (v: number): string => String(Math.round(v * 10) / 10);

/** `11-27` from a `YYYY-MM-DD` date. */
const shortDate = (date: string): string => {
  const iso = safeDate(date);
  return iso === null ? '' : iso.slice(5);
};

function chart(spec: ChartSpec, dates: readonly string[]): string {
  const all = spec.series.flatMap((s) => s.values.flatMap((v) => finite(v) ?? []));
  const heading = `<figcaption><b>${escapeHtml(spec.title)}</b> <span class="muted">${escapeHtml(spec.unit)}</span></figcaption>`;
  if (all.length === 0) {
    return `<figure class="chart">${heading}<div class="empty">No data</div></figure>`;
  }
  let lo = spec.zeroBased === true ? Math.min(0, ...all) : Math.min(...all);
  let hi = Math.max(...all);
  if (hi - lo < 1e-9) {
    hi = lo + 1;
    if (spec.zeroBased !== true) lo -= 1;
  }
  const n = dates.length;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const x = (i: number): number => PAD_L + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number): number => PAD_T + (1 - (v - lo) / (hi - lo)) * plotH;
  const slot = plotW / Math.max(n, 1);

  const grid = [lo, (lo + hi) / 2, hi]
    .map(
      (v) =>
        `<line x1="${String(PAD_L)}" x2="${String(W - PAD_R)}" y1="${r1(y(v))}" y2="${r1(y(v))}" stroke="#e3ecec" stroke-width="1"/>` +
        `<text x="${String(PAD_L - 4)}" y="${r1(y(v) + 3)}" text-anchor="end" font-size="8" fill="#536a6f">${escapeHtml(formatNumber(v, hi - lo >= 10 ? 0 : 1))}</text>`,
    )
    .join('');
  const labels = dates
    .map((d, i) =>
      i % Math.max(1, Math.ceil(n / 6)) === 0
        ? `<text x="${r1(x(i))}" y="${String(H - 6)}" text-anchor="middle" font-size="8" fill="#536a6f">${escapeHtml(shortDate(d))}</text>`
        : '',
    )
    .join('');

  let marks = '';
  for (const s of spec.series) {
    if (spec.kind === 'bars') {
      s.values.forEach((raw, i) => {
        const v = finite(raw);
        if (v === null) return;
        const top = y(Math.max(v, 0));
        const bottom = y(Math.max(lo, 0));
        const barW = Math.max(2, slot * 0.6);
        marks += `<rect x="${r1(x(i) - barW / 2)}" y="${r1(top)}" width="${r1(barW)}" height="${r1(Math.max(bottom - top, v > 0 ? 1 : 0))}" fill="${s.colour}"/>`;
      });
      continue;
    }
    // A missing day breaks the line instead of being joined across.
    let run: string[] = [];
    const flush = (): void => {
      if (run.length > 1) {
        marks += `<polyline points="${run.join(' ')}" fill="none" stroke="${s.colour}" stroke-width="1.6"${s.dashed === true ? ' stroke-dasharray="4 3"' : ''}/>`;
      }
      run = [];
    };
    s.values.forEach((raw, i) => {
      const v = finite(raw);
      if (v === null) {
        flush();
        return;
      }
      run.push(`${r1(x(i))},${r1(y(v))}`);
      marks += `<circle cx="${r1(x(i))}" cy="${r1(y(v))}" r="2" fill="${s.colour}"/>`;
    });
    flush();
  }

  const summary = spec.series
    .map(
      (s) =>
        `${s.name}: ${s.values.map((v) => (finite(v) === null ? 'no data' : formatNumber(finite(v) ?? 0, 1))).join(', ')}`,
    )
    .join('; ');
  const legend =
    spec.series.length > 1
      ? `<div class="pass">${spec.series.map((s) => `<span><b style="color:${s.colour}">${s.dashed === true ? '- - -' : '———'}</b> ${escapeHtml(s.name)}</span>`).join('')}</div>`
      : '';
  return (
    `<figure class="chart">${heading}` +
    `<svg viewBox="0 0 ${String(W)} ${String(H)}" role="img" aria-label="${escapeHtml(`${spec.title}, past 5 days (${spec.unit}). ${summary}`)}">${grid}${marks}${labels}</svg>${legend}</figure>`
  );
}

function pastCharts(past: readonly WeatherDay[]): string {
  const dates = past.map((d) => d.date);
  const pick = (f: (d: WeatherDay) => number | null): (number | null)[] => past.map(f);
  const specs: ChartSpec[] = [
    {
      title: 'Rain',
      unit: 'mm',
      kind: 'bars',
      zeroBased: true,
      series: [{ name: 'Rain', values: pick((d) => d.rain_mm), colour: '#0072b2' }],
    },
    {
      title: 'Temperature',
      unit: '°C',
      kind: 'lines',
      series: [
        { name: 'Highest', values: pick((d) => d.temp_max_c), colour: '#d55e00' },
        { name: 'Lowest', values: pick((d) => d.temp_min_c), colour: '#0072b2', dashed: true },
      ],
    },
    {
      title: 'Humidity',
      unit: '%',
      kind: 'lines',
      series: [{ name: 'Humidity', values: pick((d) => d.humidity_mean_pct), colour: '#009e73' }],
    },
    {
      title: 'Wind',
      unit: 'km/h',
      kind: 'lines',
      series: [{ name: 'Highest wind', values: pick((d) => d.wind_max_kmh), colour: '#7a4aa0' }],
    },
    {
      title: 'Water demand (ET)',
      unit: 'mm',
      kind: 'lines',
      series: [{ name: 'ET', values: pick((d) => d.et0_mm), colour: '#b8860b' }],
    },
    {
      title: 'Soil moisture',
      unit: 'm³/m³',
      kind: 'lines',
      series: [
        { name: 'Soil moisture', values: pick((d) => d.soil_moisture_m3m3), colour: '#56b4e9' },
      ],
    },
  ];
  return `<div class="charts">${specs.map((spec) => chart(spec, dates)).join('')}</div>`;
}

/** Whether a forecast has anything to put on a page. */
export function hasForecastContent(forecast: ForecastResponse | null | undefined): boolean {
  return forecast != null && (forecast.forecast.length > 0 || forecast.past.length > 0);
}

/** The whole forecast page body (title band included), or null when there is nothing to show. */
export function forecastBody(forecast: ForecastResponse | null | undefined): string | null {
  if (forecast == null || !hasForecastContent(forecast)) return null;
  const place = `${formatNumber(forecast.latitude, 3)}, ${formatNumber(forecast.longitude, 3)}`;
  const parts: string[] = [
    `<h2 class="band" id="${FORECAST_PAGE_ID}">Weather forecast${ARCS}</h2>`,
    `<p class="muted">At the farm location (${escapeHtml(place)}), times in ${escapeHtml(forecast.timezone)}. Weather: Open-Meteo.</p>`,
  ];
  if (forecast.forecast.length > 0) {
    parts.push(
      `<h3 class="idx">Next ${String(forecast.forecast.length)} days</h3>${dayTable(forecast.forecast)}`,
      `<div class="row2"><div class="card soft todo"><p class="eyebrow">Advice</p>${adviceList(forecast.advice)}</div>` +
        `<div class="card"><p class="eyebrow">Good hours to spray</p>${sprayList(forecast.spray_windows)}</div></div>`,
    );
  }
  parts.push(
    `<h3 class="idx" id="${PAST_WEATHER_ID}">Past ${String(forecast.past.length || 5)} days</h3>`,
    forecast.past.length > 0
      ? pastCharts(forecast.past)
      : '<p class="muted">No weather for the past days.</p>',
  );
  return parts.join('');
}
