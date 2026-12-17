import { describe, expect, it } from 'vitest';
import type { ReportInput } from '../report';
import { STAND_CHECK_TEXT } from './advice-text';
import { buildSummaryModel } from './build';
import { makeInput } from './satellite-test-support';
import { YOUNG_CROP_MAX_DAYS, youngCropOf } from './young-crop';

/** A thin crop: low NDVI and NDRE everywhere, low cover and leaf scores, water fine. */
const LOW = { ndvi: 0.21, ndre: 0.14 };
const LOW_CPI = { Structural: 0.2, Chlorophyll: 0.25, Water_Drought: 0.6 };

function thinField(stage: ReportInput['stage']): ReportInput {
  return makeInput({ metrics: () => LOW, cpi: () => LOW_CPI, input: { stage } });
}

const day = (days: number, growth = 'vegetative'): ReportInput['stage'] => ({
  growth_stage: growth,
  days_after_sowing: days,
  stage_note: null,
});

const finding = (input: ReportInput, id: string) =>
  buildSummaryModel(input).findings.find((f) => f.id === id);

describe('youngCropOf', () => {
  it('is young up to YOUNG_CROP_MAX_DAYS, or in the establishment stage', () => {
    expect(YOUNG_CROP_MAX_DAYS).toBe(40);
    expect(youngCropOf(thinField(day(25)))).toEqual({ day: 25 });
    expect(youngCropOf(thinField(day(40)))).toEqual({ day: 40 });
    expect(youngCropOf(thinField(day(41)))).toBeNull();
    expect(
      youngCropOf(
        thinField({ growth_stage: 'establishment', days_after_sowing: null, stage_note: null }),
      ),
    ).toEqual({ day: null });
    expect(youngCropOf(thinField(null))).toBeNull();
    expect(youngCropOf(thinField(undefined))).toBeNull();
  });
});

describe('summary report on a young crop (day 25)', () => {
  const input = thinField(day(25));
  const model = buildSummaryModel(input);

  it('rates crop cover and leaf health as expected for crop age, not Bad', () => {
    const vigour = finding(input, 'vigour');
    expect(vigour?.rated.word).toBe('Expected for crop age');
    expect(vigour?.rated.band).toBe('expected');
    expect(vigour?.sentence).toBe(
      'Crop cover reads low (NDVI 0.21). Day 25 after sowing: low crop cover is normal for a young crop. Walk the field to check the crop has come up evenly; patchy or missing rows need a look.',
    );
    const leaf = finding(input, 'chlorophyll');
    expect(leaf?.rated.word).toBe('Expected for crop age');
    expect(leaf?.sentence).toBe(
      'Leaf health (leaf colour) reads low (NDRE 0.14). On a young, thin crop leaf colour readings are not reliable yet.',
    );
  });

  it('keeps the area-score numbers but shows the neutral label for cover and leaf health', () => {
    const cover = model.areaScores.find((s) => s.name === 'Crop cover');
    const leaf = model.areaScores.find((s) => s.name === 'Leaf health');
    expect(cover?.scoreText).toBe('0.20');
    expect(cover?.rated.word).toBe('Expected for crop age');
    expect(leaf?.rated.word).toBe('Expected for crop age');
    expect(model.notChecked.map((n) => n.what)).not.toContain('Crop cover');
  });

  it('does not say "Needs attention" for weak cover alone', () => {
    expect(model.bottomLine.status).not.toBe('attention');
    expect(model.bottomLine.statusLabel).toBe('Young crop');
    expect(model.bottomLine.sentences[0]).toBe(
      'Young crop (day 25): low readings are expected. Check the crop has come up evenly.',
    );
    expect(model.bottomLine.sentences.join(' ')).not.toMatch(/weak crop cover/);
  });

  it('keeps the stand check at Medium priority, once', () => {
    const items = [...model.doFirst, ...model.thisWeek];
    const stand = items.filter((i) => i.action.startsWith(STAND_CHECK_TEXT));
    expect(stand).toHaveLength(1);
    expect(stand[0]?.priority).toBe('medium');
    expect(items.filter((i) => i.why === 'crop cover is thin')).toHaveLength(0);
  });

  it('still lets dry water readings drive the bottom line', () => {
    const dry = makeInput({
      metrics: () => LOW,
      cpi: () => ({ ...LOW_CPI, Water_Drought: 0.1 }),
      input: { stage: day(25) },
    });
    expect(buildSummaryModel(dry).bottomLine.status).toBe('attention');
  });
});

describe('summary report on an older crop or without a stage', () => {
  it.each([
    ['day 60', day(60)],
    ['no stage', null],
  ])('rates low cover and leaf health Bad (%s)', (_name, stage) => {
    const input = thinField(stage);
    const model = buildSummaryModel(input);
    expect(finding(input, 'vigour')?.rated.word).toBe('Bad');
    expect(finding(input, 'chlorophyll')?.rated.word).toBe('Bad');
    expect(model.areaScores.find((s) => s.name === 'Crop cover')?.rated.word).toBe('Bad');
    expect(model.bottomLine.statusLabel).toBe('Needs attention');
    expect(model.bottomLine.sentences[0]).toMatch(/weak crop cover/);
  });
});
