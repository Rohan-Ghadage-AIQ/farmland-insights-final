/**
 * The one-page multi-farm cluster report: clusters by crop with their farm and
 * area totals, for the latest complete Rabi window. Built from the
 * POST /api/v1/ml/cluster-geojson result; everything from the server goes
 * through escapeHtml.
 */

import type { MlClusterResult } from '@/api';
import { escapeHtml, safeMapImage } from '../results/report-html';
import { withOtherLast } from '../results/ml-crops';

export interface ClusterReportInput {
  readonly result: MlClusterResult;
  readonly generatedAt: Date;
  /** PNG data URL captured from the map, or null/omitted when no capture is available. */
  readonly mapImage?: string | null;
}

/** `farmland-ml-clusters-2026-12-17.html` */
export function clusterReportFilename(generatedAt: Date): string {
  return `farmland-ml-clusters-${generatedAt.toISOString().slice(0, 10)}.html`;
}

const FALLBACK_COLOR = '#8a968d';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2025-09-01` -> `1 Sep 2025`; anything else is shown as sent. */
function humanDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) return iso;
  const year = match[1];
  const month = MONTHS[Number(match[2]) - 1];
  const day = Number(match[3]);
  if (year === undefined || month === undefined || !Number.isFinite(day)) return iso;
  return `${String(day)} ${month} ${year}`;
}

function pct(value: number): string {
  return `${String(Math.round(value * 100))}%`;
}

/** Index columns shown in the spectral table, in display order. */
const INDEX_COLUMNS = [
  { key: 'NDVI_peak', label: 'NDVI peak', title: 'NDVI peak over the season (median)' },
  { key: 'NDVI_mean', label: 'NDVI mean', title: 'NDVI mean over the season (median)' },
  { key: 'EVI_mean', label: 'EVI mean', title: 'EVI mean over the season (median)' },
  { key: 'NDMI_mean', label: 'NDMI mean', title: 'NDMI mean over the season (median)' },
  { key: 'NDRE_mean', label: 'NDRE mean', title: 'NDRE mean over the season (median)' },
  { key: 'SAVI_mean', label: 'SAVI mean', title: 'SAVI mean over the season (median)' },
  { key: 'GNDVI_mean', label: 'GNDVI mean', title: 'GNDVI mean over the season (median)' },
  { key: 'VV_mean', label: 'VV mean', title: 'Sentinel-1 VV mean over the season (median)' },
  { key: 'VH_mean', label: 'VH mean', title: 'Sentinel-1 VH mean over the season (median)' },
] as const;

/** Missing/null/non-finite indices render as an em dash. */
function formatIndex(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—';
}

const CSS = `
body{font-family:system-ui,Segoe UI,Arial,sans-serif;background:#f3f0e6;color:#14231b;margin:0}
.page{max-width:820px;margin:32px auto;background:#fff;border:1px solid rgba(20,35,27,.14);border-radius:14px;padding:40px 44px}
h1{font-size:15px;letter-spacing:.12em;text-transform:uppercase;color:#1f6b43;margin:0 0 6px}
.season{font-size:16px;color:#2a3a30;margin:0 0 4px}
.totals{font-size:20px;font-weight:700;color:#10231a;margin:8px 0 18px}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid rgba(20,35,27,.11);text-align:left;vertical-align:middle}
thead th{color:#69776d;font-weight:600}
td.num,th.num{text-align:right}
.sw{display:inline-block;width:16px;height:16px;border-radius:4px;border:1px solid rgba(20,35,27,.25);vertical-align:middle}
.foot{font-size:12px;color:#69776d;margin-top:22px;line-height:1.5}
h2{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#1f6b43;margin:22px 0 8px}
.map{margin:0 0 18px}
.map img{width:100%;max-height:300px;object-fit:cover;display:block;border:1px solid rgba(20,35,27,.18);border-radius:8px}
.map-cap{font-size:11px;color:#69776d;margin:6px 0 0}
.table-scroll{overflow-x:auto}
.indices{font-size:10.5px}
.indices th,.indices td{padding:5px 6px;white-space:nowrap}
@page{margin:12mm}
@media print{body{background:#fff}.page{border:none;margin:0;padding:24px}.map img{max-height:220px}.table-scroll{overflow:visible}.indices{font-size:10px}}
`;

/** Builds the one-page crop-cluster HTML for a multi-farm identification. */
export function buildClusterReport(input: ClusterReportInput): string {
  const { result } = input;
  const clusters = withOtherLast(result.clusters);
  const clusterFarms = clusters.reduce((sum, cluster) => sum + cluster.farms, 0);
  const totalFarms = clusterFarms > 0 ? clusterFarms : result.predictions.length;
  const totalHa = clusters.reduce((sum, cluster) => sum + cluster.areaHa, 0);

  const seasonStart = result.seasonWindow.start === '' ? '2025-09-01' : result.seasonWindow.start;
  const seasonEnd = result.seasonWindow.end === '' ? '2026-04-30' : result.seasonWindow.end;
  const seasonLine =
    `Latest complete Rabi: ${humanDate(seasonStart)} – ${humanDate(seasonEnd)}` +
    ` (${seasonStart} to ${seasonEnd})`;

  const rows = clusters
    .map(
      (cluster) =>
        `<tr>` +
        `<td><span class="sw" style="background:${escapeHtml(cluster.color === '' ? FALLBACK_COLOR : cluster.color)}"></span></td>` +
        `<td>Cluster ${escapeHtml(cluster.id)}</td>` +
        `<td>${escapeHtml(cluster.crop)}</td>` +
        `<td class="num">${String(cluster.farms)}</td>` +
        `<td class="num">${cluster.areaHa.toFixed(1)}</td>` +
        `<td class="num">${pct(cluster.agreementShare)}</td>` +
        `<td class="num">${pct(cluster.meanConfidence)}</td>` +
        `</tr>`,
    )
    .join('');

  const safeImage = safeMapImage(input.mapImage ?? null);
  const mapSection =
    safeImage === null
      ? ''
      : `<div class="map">` +
        `<img src="${escapeHtml(safeImage)}" alt="Map — delineated/identified fields by cluster colour">` +
        `<p class="map-cap">Map — delineated/identified fields by cluster colour</p>` +
        `</div>`;

  const indexHeaders = INDEX_COLUMNS.map(
    (column) =>
      `<th class="num" title="${escapeHtml(column.title)}">${escapeHtml(column.label)}</th>`,
  ).join('');
  const indicesRows = clusters
    .map((cluster) => {
      const cells = INDEX_COLUMNS.map(
        (column) => `<td class="num">${formatIndex(cluster.indices[column.key])}</td>`,
      ).join('');
      return (
        `<tr>` +
        `<td>Cluster ${escapeHtml(cluster.id)}</td>` +
        `<td>${escapeHtml(cluster.crop)}</td>` +
        cells +
        `</tr>`
      );
    })
    .join('');

  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>Crop identification — farm clusters</title>` +
    `<style>${CSS}</style></head><body>` +
    `<main class="page">` +
    `<h1>Crop identification — farm clusters</h1>` +
    `<p class="season">${escapeHtml(seasonLine)}</p>` +
    `<p class="totals">${String(totalFarms)} farms · ${totalHa.toFixed(1)} ha</p>` +
    mapSection +
    `<table>` +
    `<thead><tr><th></th><th>Cluster</th><th>Crop</th><th class="num">Farms</th>` +
    `<th class="num">Area ha</th><th class="num">Agreement</th><th class="num">Mean confidence</th></tr></thead>` +
    `<tbody>${rows}</tbody>` +
    `</table>` +
    `<h2>Spectral indices by cluster</h2>` +
    `<div class="table-scroll"><table class="indices">` +
    `<thead><tr><th>Cluster</th><th>Crop</th>${indexHeaders}</tr></thead>` +
    `<tbody>${indicesRows}</tbody>` +
    `</table></div>` +
    `<p class="foot">Method: hybrid — ensemble, one cluster per identified crop, latest complete Rabi window. ` +
    `“Other” is the training-time bucket for rare crops (fewer than 30 labelled fields each), always listed last. ` +
    `Spectral indices are per-cluster medians over the season from Sentinel-1 + Sentinel-2 signatures.</p>` +
    `</main></body></html>`
  );
}
