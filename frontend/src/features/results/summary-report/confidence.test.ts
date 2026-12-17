import { describe, expect, it } from 'vitest';
import { SATELLITE_LIMIT, buildConfidence } from './confidence';
import { createFieldContext } from './field-data';
import { buildFindings } from './findings';
import { buildZones } from './zones';
import { HEALTHY, makeInput } from './satellite-test-support';

type Options = Parameters<typeof makeInput>[0];

function confidenceOf(options: Options = {}) {
  const ctx = createFieldContext(makeInput(options));
  return buildConfidence(ctx, buildFindings(ctx, buildZones(ctx).zones).facts);
}

/** The columns from `from` on have no NDVI (hidden by cloud). */
const cloudFrom =
  (from: number) =>
  (_row: number, col: number): { ndvi: undefined } | undefined =>
    col >= from ? { ndvi: undefined } : undefined;

describe('confidence', () => {
  it('is High for one clear, recent picture with no cloud', () => {
    const confidence = confidenceOf();
    expect(confidence.level).toBe('High');
    expect(confidence.line).toBe(
      'Confidence: High. One clear picture from 10 Feb (6 days old); 0% hidden by cloud.',
    );
    expect(confidence.limit).toBe(SATELLITE_LIMIT);
  });

  it('always carries the sentence about what the satellite cannot see', () => {
    expect(confidenceOf({ base: { ...HEALTHY, ndvi: undefined } }).limit).toBe(
      'The satellite sees leaf colour and soil wetness only; it cannot see pests, disease or a nutrient shortage before the leaf changes.',
    );
  });

  it('is lowered one step when more than a fifth of the field is hidden by cloud', () => {
    const confidence = confidenceOf({ metrics: cloudFrom(7) });
    expect(confidence.level).toBe('Medium');
    expect(confidence.line).toBe(
      'Confidence: Medium. One clear picture from 10 Feb (6 days old); 30% hidden by cloud.',
    );
    // Exactly at the line (20%) is not over it.
    expect(confidenceOf({ metrics: cloudFrom(8) }).level).toBe('High');
  });

  it('is Low when more than half of the field is hidden by cloud', () => {
    const confidence = confidenceOf({ metrics: cloudFrom(4) });
    expect(confidence.level).toBe('Low');
    expect(confidence.line).toContain('60% hidden by cloud');
    expect(confidence.line).toContain('Most of the field is hidden.');
  });

  it('is lowered for a picture older than 30 days', () => {
    const old = confidenceOf({
      input: {
        imagery: { image_date: '2023-12-20', optical_date: '2023-12-20', radar_date: '2023-12-20' },
      },
    });
    expect(old.level).toBe('Medium');
    expect(old.line).toContain('One clear picture from 20 Dec 2023 (58 days old)');
    expect(old.line).toContain('The picture is old.');
    // Exactly 30 days is not older than 30.
    const thirty = confidenceOf({
      input: { imagery: { image_date: '2024-01-17', optical_date: '2024-01-17' } },
    });
    expect(thirty.level).toBe('High');
  });

  it('is lowered when the picture is an average of passes, and does not print a cloud share for it', () => {
    // The backend reports an average of passes as `imagery: null`.
    for (const imagery of [null, { image_date: null, optical_date: null }]) {
      const confidence = confidenceOf({ input: { imagery } });
      expect(confidence.level).toBe('Medium');
      expect(confidence.line).toBe(
        'Confidence: Medium. Average of up to 12 pictures, 1 Jan to 15 Feb.',
      );
      expect(confidence.line).not.toContain('cloud');
    }
  });

  it('names the part of an average that had no clear picture at all', () => {
    const confidence = confidenceOf({
      metrics: cloudFrom(9),
      input: { imagery: null },
    });
    expect(confidence.line).toContain('10% of the field had no clear picture');
  });

  it('adds up: an average of passes with cloud is Low', () => {
    const confidence = confidenceOf({
      metrics: cloudFrom(7),
      input: { imagery: { image_date: null, optical_date: null } },
    });
    expect(confidence.level).toBe('Low');
  });

  it('is Low when a pass was asked for but none was found', () => {
    const missing = confidenceOf({
      base: { ...HEALTHY, ndvi: undefined },
      input: { imagery: { image_date: '2024-02-10', optical_date: null } },
    });
    expect(missing.level).toBe('Low');
  });

  it('is Low with no usable optical picture, and says the dated pass was hidden by cloud', () => {
    const confidence = confidenceOf({ base: { ...HEALTHY, ndvi: undefined } });
    expect(confidence.level).toBe('Low');
    expect(confidence.line).toBe(
      'Confidence: Low. No usable picture (the 10 Feb pass was hidden by cloud).',
    );
    // No pass at all.
    expect(
      confidenceOf({ base: { ...HEALTHY, ndvi: undefined }, input: { imagery: null } }).line,
    ).toBe('Confidence: Low. No usable picture.');
  });

  it('says a picture was taken today, or one day ago', () => {
    const today = confidenceOf({
      input: { imagery: { image_date: '2024-02-16', optical_date: '2024-02-16' } },
    });
    expect(today.line).toContain('(taken today)');
    const yesterday = confidenceOf({
      input: { imagery: { image_date: '2024-02-15', optical_date: '2024-02-15' } },
    });
    expect(yesterday.line).toContain('(1 day old)');
  });

  it('is lowered for a field under 0.5 ha and capped at Medium for any tiny field', () => {
    // 2 cells of about 0.17 ha.
    const small = confidenceOf({ rows: 1, cols: 2, cellSize: 0.0004 });
    expect(small.level).toBe('Medium');
    expect(small.line).toContain('The field is very small.');
    expect(small.line).toContain('Edge squares mix field and surroundings.');
    // 3 cells of about 0.27 ha: not under 0.5 ha in each step, but tiny.
    const tiny = confidenceOf({ rows: 1, cols: 3, cellSize: 0.0005 });
    expect(tiny.level).toBe('Medium');
    expect(tiny.line).not.toContain('very small');
    expect(tiny.line).toContain('Edge squares mix field and surroundings.');
  });

  it('is lowered when an item is mostly Bad and nothing cross-checks it', () => {
    const unchecked = confidenceOf({
      base: { ...HEALTHY, ndvi: 0.15, ndvi_anomaly_z: undefined, ndvi_anomaly: undefined },
      input: { history: null },
    });
    expect(unchecked.level).toBe('Medium');
    expect(unchecked.line).toContain('Low readings everywhere, with nothing to compare them with.');

    // The comparison with usual is the cross-check: no step down.
    const checked = confidenceOf({ base: { ...HEALTHY, ndvi: 0.15 } });
    expect(checked.level).toBe('High');
  });
});
