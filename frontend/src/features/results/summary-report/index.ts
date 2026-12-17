import type { FarmAnalysisRequest } from '@/domain';
import type { ReportInput } from '../report';
import { buildSummaryModel } from './build';
import { renderSummaryHtml } from './render';

export type { SummaryModel } from './model';
export { buildSummaryModel } from './build';
export { renderSummaryHtml } from './render';

/** The short "Summary and action report": a self-contained, print-ready A4 web page. */
export function buildSummaryReport(input: ReportInput): string {
  return renderSummaryHtml(buildSummaryModel(input), {
    geometry: { cells: input.cells, farm: input.farm, paletteMode: input.paletteMode },
  });
}

/** `farmland-summary-2024-01-01_to_2024-02-15.html`, or a dated name without a request. */
export function summaryReportFilename(
  request: FarmAnalysisRequest | null | undefined,
  generatedAt: Date,
): string {
  if (request) return `farmland-summary-${request.start_date}_to_${request.end_date}.html`;
  return `farmland-summary-${generatedAt.toISOString().slice(0, 10)}.html`;
}
