/** Growth stage wording, shared by the results panel and the summary report. */

/** Normally establishment, vegetative, reproductive or maturity; any text is shown as sent. */
export type GrowthStage = string;

export interface StageFields {
  readonly growth_stage?: GrowthStage | null | undefined;
  readonly days_after_sowing?: number | null | undefined;
  readonly stage_note?: string | null | undefined;
}

export interface StageSummary {
  /** "Day 45 after sowing: vegetative stage" or "No sowing date given, so advice is general". */
  readonly line: string;
  /** The server's own one-line note, when it sent one. */
  readonly note: string | null;
}

export const NO_SOWING_LINE = 'No sowing date given, so advice is general';

/**
 * What to say about the crop stage. `sowingGiven` is whether the run was asked with a sowing date
 * (`undefined` when unknown). Returns null when there is nothing honest to say, such as an older
 * server that sent no stage fields.
 */
export function summarizeStage(
  fields: StageFields,
  sowingGiven: boolean | undefined,
): StageSummary | null {
  const note = fields.stage_note?.trim() ? fields.stage_note.trim() : null;
  const days = fields.days_after_sowing;
  const stage = fields.growth_stage;
  if (typeof days === 'number' && days >= 0) {
    const day = `Day ${String(days)} after sowing`;
    return { line: stage ? `${day}: ${stage} stage` : day, note };
  }
  if (stage) return { line: `Growth stage: ${stage}`, note };
  if (sowingGiven === false) return { line: NO_SOWING_LINE, note };
  if (note !== null) return { line: note, note: null };
  return null;
}
