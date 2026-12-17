/**
 * The separate ML crop report — deliberately ONE page: the crop type the ML model
 * identified for this field, its confidence, and the field's basic details from the
 * existing report. Nothing else.
 *
 * The identification comes from POST /api/v1/ml/predict-geojson run on the drawn farm
 * polygon. When that is unavailable, the crop selected in setup is shown instead and
 * the page says so. Everything from the server goes through escapeHtml.
 */

import type { MlPredictionResult } from '@/api';
import type { FarmAnalysisRequest } from '@/domain';
import { escapeHtml } from './report-html';

export interface MlReportInput {
  /** Live ML identification for this farm (POST /ml/predict-geojson), when it ran. */
  readonly prediction?: MlPredictionResult | null | undefined;
  /** Why the live identification is missing, shown in one line when it is. */
  readonly identificationError?: string | null | undefined;
  /** The crop picked in the setup form, e.g. "Sugarcane"; fallback when no live prediction. */
  readonly cropName?: string | null | undefined;
  /** The inputs the shown analysis was run with (existing report context). */
  readonly request?: FarmAnalysisRequest | null | undefined;
  /** How many grid cells the existing analysis covered. */
  readonly cellCount: number;
  readonly generatedAt: Date;
}

/** `farmland-ml-report-2024-01-01_to_2024-02-15.html`, or a dated name without a request. */
export function mlReportFilename(
  request: FarmAnalysisRequest | null | undefined,
  generatedAt: Date,
): string {
  if (request) return `farmland-ml-report-${request.start_date}_to_${request.end_date}.html`;
  return `farmland-ml-report-${generatedAt.toISOString().slice(0, 10)}.html`;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

const CSS = `
body{font-family:system-ui,Segoe UI,Arial,sans-serif;background:#f3f0e6;color:#14231b;margin:0}
.page{max-width:760px;margin:32px auto;background:#fff;border:1px solid rgba(20,35,27,.14);border-radius:14px;padding:40px 44px}
h1{font-size:15px;letter-spacing:.12em;text-transform:uppercase;color:#1f6b43;margin:0 0 6px}
.crop{font-size:56px;line-height:1.05;font-weight:800;color:#10231a;margin:8px 0 4px}
.conf{font-size:18px;color:#2a3a30;margin:0}
.conf strong{color:#1f6b43}
table{border-collapse:collapse;width:100%;font-size:14px;margin-top:18px}
th,td{padding:8px 10px;border-bottom:1px solid rgba(20,35,27,.11);text-align:left}
th{color:#69776d;font-weight:600;width:190px}
.foot{font-size:12px;color:#69776d;margin-top:22px;line-height:1.5}
@media print{body{background:#fff}.page{border:none;margin:0}}
`;

/** Builds the one-page ML crop identification HTML for this field. */
export function buildMlReport(input: MlReportInput): string {
  const { prediction, identificationError, cropName, request, cellCount, generatedAt } = input;
  const top = prediction?.predictions[0];
  const identified = top?.predicted ?? cropName ?? request?.crop_category ?? '—';
  const alternatives = (top?.top ?? [])
    .slice(1)
    .map((t) => `${t.crop} ${pct(t.prob)}`)
    .join(', ');

  const rows: readonly [string, string][] = [
    ['Crop selected in setup', cropName ?? request?.crop_category ?? '—'],
    ['Analysis period', request ? `${request.start_date} → ${request.end_date}` : '—'],
    ['Grid', request ? `${request.grid_size} m · ${cellCount} cells` : `${cellCount} cells`],
    ['Report generated', generatedAt.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'],
  ];

  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>ML Crop Identification — ${escapeHtml(identified)}</title>` +
    `<style>${CSS}</style></head><body>` +
    `<main class="page">` +
    `<h1>Farmland Insights — ML crop identification</h1>` +
    `<div class="crop">${escapeHtml(identified)}</div>` +
    (top
      ? `<p class="conf">Identified by the ML model with <strong>${pct(top.confidence)} confidence</strong></p>`
      : `<p class="conf">Crop selected in setup</p>`) +
    `<table>` +
    rows.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('') +
    `</table>` +
    `<p class="foot">` +
    (top
      ? `Crop identified by the trained Sentinel-1 + Sentinel-2 ML model for this field` +
        (alternatives ? ` (next most likely: ${escapeHtml(alternatives)})` : '') +
        `. The model was trained on Rabi-season satellite imagery (September–April) for this location.`
      : identificationError
        ? `Live ML identification was unavailable (${escapeHtml(identificationError)}), so the crop selected in setup is shown above.`
        : `Identified by the trained Sentinel-1 + Sentinel-2 ML model (Rabi season, September–April imagery).`) +
    `</p></main></body></html>`
  );
}
