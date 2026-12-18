/**
 * The one-page multi-farm cluster report: clusters by crop with their farm and
 * area totals, for the latest complete Rabi window. Built from the
 * POST /api/v1/ml/cluster-geojson result; everything from the server goes
 * through escapeHtml.
 */

import type { MlClusterResult } from '@/api';
import { escapeHtml } from '../results/report-html';

export interface ClusterReportInput {
  readonly result: MlClusterResult;
  readonly generatedAt: Date;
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
@media print{body{background:#fff}.page{border:none;margin:0}}
`;

/** Builds the one-page crop-cluster HTML for a multi-farm identification. */
export function buildClusterReport(input: ClusterReportInput): string {
  const { result } = input;
  const clusters = result.clusters;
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

  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>Crop identification — farm clusters</title>` +
    `<style>${CSS}</style></head><body>` +
    `<main class="page">` +
    `<h1>Crop identification — farm clusters</h1>` +
    `<p class="season">${escapeHtml(seasonLine)}</p>` +
    `<p class="totals">${String(totalFarms)} farms · ${totalHa.toFixed(1)} ha</p>` +
    `<table>` +
    `<thead><tr><th></th><th>Cluster</th><th>Crop</th><th class="num">Farms</th>` +
    `<th class="num">Area ha</th><th class="num">Agreement</th><th class="num">Mean confidence</th></tr></thead>` +
    `<tbody>${rows}</tbody>` +
    `</table>` +
    `<p class="foot">Method: hybrid — ensemble + signature clusters, latest complete Rabi window.</p>` +
    `</main></body></html>`
  );
}
