import { describe, expect, it } from 'vitest';
import { NO_SOWING_LINE, summarizeStage } from './stage';

describe('summarizeStage', () => {
  it('words the day and the stage together', () => {
    expect(
      summarizeStage(
        { growth_stage: 'vegetative', days_after_sowing: 45, stage_note: ' Keep water steady. ' },
        true,
      ),
    ).toEqual({ line: 'Day 45 after sowing: vegetative stage', note: 'Keep water steady.' });
  });

  it('says the advice is general when no sowing date was given', () => {
    expect(
      summarizeStage({ growth_stage: null, days_after_sowing: null, stage_note: null }, false),
    ).toEqual({ line: NO_SOWING_LINE, note: null });
  });

  it('says nothing for an older server that sent no stage fields', () => {
    expect(summarizeStage({}, undefined)).toBeNull();
  });

  it('copes with a day but no stage, and a stage but no day', () => {
    expect(summarizeStage({ days_after_sowing: 3 }, true)?.line).toBe('Day 3 after sowing');
    expect(summarizeStage({ growth_stage: 'maturity' }, true)?.line).toBe('Growth stage: maturity');
  });
});
