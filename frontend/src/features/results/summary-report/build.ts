import type { ReportInput } from '../report';
import { buildAreaScores } from './area-scores';
import { buildConfidence } from './confidence';
import { buildFarmerGuide, guideFactsOf } from './farmer-guide';
import { buildFindings } from './findings';
import { createFieldContext } from './field-data';
import { buildHeader } from './header';
import { DISCLAIMER, GLOSSARY } from './glossary';
import { buildMapSpec } from './map-spec';
import type { SummaryModel } from './model';
import { buildNotChecked } from './not-checked';
import { buildBottomLine } from './bottom-line';
import { buildNextCheck } from './next-check';
import { buildTodoPlan } from './todo';
import { buildWeather } from './weather';
import { buildZones } from './zones';

/** Said when the analysis used the reference platform's method (plain words; never name the platform). */
export const REFERENCE_METHOD_NOTE =
  'These values come from a method that reads a little lower than most other apps, so compare with this report only.';

/**
 * Turns the analysis (and forecast) into the plain-word `SummaryModel`. The satellite facts are
 * built here (area-weighted, only cells with a value); the to-do list, weather, bottom line and
 * next check come from their own modules. See docs/summary-report-spec.md.
 */
export function buildSummaryModel(input: ReportInput): SummaryModel {
  const now = input.generatedAt;
  const ctx = createFieldContext(input);

  const plan = buildTodoPlan(input, now);
  const weather = buildWeather(input);

  const zones = buildZones(ctx);
  const map = buildMapSpec(ctx, zones);
  const found = buildFindings(ctx, zones.zones);
  const areaScores = buildAreaScores(ctx);
  const confidence = buildConfidence(ctx, found.facts);
  const nextCheck = buildNextCheck(input, confidence, now);
  // The bottom line quotes the same re-check date as the "Next check" box.
  const bottomLine = buildBottomLine(input, plan, nextCheck.date);

  return {
    header: buildHeader(ctx),
    bottomLine,
    doFirst: plan.doFirst,
    thisWeek: plan.thisWeek,
    nothingUrgentText: plan.nothingUrgentText,
    watch: plan.watch,
    weather,
    findings: found.findings,
    areaScores,
    map,
    notChecked: buildNotChecked(ctx, found, areaScores),
    confidence,
    nextCheck,
    glossary: GLOSSARY,
    disclaimer: DISCLAIMER,
    methodNote: input.request?.index_mode === 'farmonaut' ? REFERENCE_METHOD_NOTE : null,
    guide: buildFarmerGuide(guideFactsOf(input)),
  };
}
