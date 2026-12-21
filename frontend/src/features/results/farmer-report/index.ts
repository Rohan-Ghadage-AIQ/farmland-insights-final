import type { FarmAnalysisRequest } from '@/domain';
import type { ReportInput } from '../report';
import { buildSummaryModel } from '../summary-report/build';
import { buildFarmerMlSection, buildFarmerModel, isYoungCrop } from './build';
import { buildFieldMaps } from './layers';
import { renderFarmerHtml } from './render';

export type { FarmerReportModel } from './model';
export { buildFarmerModel } from './build';
export { renderFarmerHtml } from './render';

/** The 2-3 page (3rd ML crop page when ML identification ran) picture "Farmer report": crop health, water and change maps, what to do, weather. Self-contained A4 HTML. */
export function buildFarmerReport(input: ReportInput): string {
  const summary = buildSummaryModel(input);
  const maps = buildFieldMaps(
    input,
    isYoungCrop(summary),
    summary.map.layer === 'ndvi' ? summary.map.zones : [],
    summary.header.areaHa,
  );
  return renderFarmerHtml(buildFarmerModel(summary, maps, buildFarmerMlSection(input.mlResult)), {
    geometry: { cells: input.cells, farm: input.farm },
    mlResult: input.mlResult ?? null,
  });
}

/** `farmland-farmer-report-2024-01-01_to_2024-02-15.pdf`, or a dated name without a request. */
export function farmerReportFilename(
  request: FarmAnalysisRequest | null | undefined,
  generatedAt: Date,
): string {
  if (request) return `farmland-farmer-report-${request.start_date}_to_${request.end_date}.pdf`;
  return `farmland-farmer-report-${generatedAt.toISOString().slice(0, 10)}.pdf`;
}
