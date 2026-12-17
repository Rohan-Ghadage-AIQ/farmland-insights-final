import type { ReportInput } from '../report';
import type { Rated } from './model';

/**
 * A young crop (just sown, still establishing) shows low crop cover and leaf readings because there
 * is little canopy yet, not because something is wrong. When the report knows the crop is young it
 * says so instead of rating those readings Bad.
 */

/**
 * Up to this many days after sowing the crop counts as young. Provisional: to be confirmed by an
 * agronomist review (it may need to differ per crop).
 */
export const YOUNG_CROP_MAX_DAYS = 40;

export interface YoungCrop {
  /** Days after sowing, or null when only the growth stage ("establishment") is known. */
  readonly day: number | null;
}

/** The young-crop facts, or null when the crop is not known to be young (including no stage at all). */
export function youngCropOf(input: ReportInput): YoungCrop | null {
  const stage = input.stage;
  if (stage === undefined || stage === null) return null;
  const days = stage.days_after_sowing;
  const knownDay = typeof days === 'number' && Number.isFinite(days) && days >= 0 ? days : null;
  if (knownDay !== null && knownDay <= YOUNG_CROP_MAX_DAYS) return { day: knownDay };
  if (stage.growth_stage?.trim().toLowerCase() === 'establishment') return { day: knownDay };
  return null;
}

/** The neutral rating shown instead of Bad for crop cover and leaf health on a young crop. */
export const EXPECTED_FOR_AGE: Rated = {
  word: 'Expected for crop age',
  symbol: '–',
  band: 'expected',
};

/** "Day 25 after sowing" or "Young crop". */
export function youngLead(young: YoungCrop): string {
  return young.day === null ? 'Young crop' : `Day ${String(young.day)} after sowing`;
}

export function youngCropCoverText(young: YoungCrop): string {
  return `${youngLead(young)}: low crop cover is normal for a young crop. Walk the field to check the crop has come up evenly; patchy or missing rows need a look.`;
}

export const YOUNG_LEAF_TEXT = 'On a young, thin crop leaf colour readings are not reliable yet.';

/** Bottom-line sentence: "Young crop (day 25): low readings are expected. Check the crop has come up evenly." */
export function youngBottomLine(young: YoungCrop): string {
  const day = young.day === null ? '' : ` (day ${String(young.day)})`;
  return `Young crop${day}: low readings are expected. Check the crop has come up evenly.`;
}
