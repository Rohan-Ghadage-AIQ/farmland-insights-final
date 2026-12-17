import { describe, expect, it } from 'vitest';
import type { Confidence } from './model';
import { OLD_PICTURE_DAYS, buildNextCheck } from './next-check';
import {
  NOW,
  day,
  fieldCells,
  heatAdvice,
  holdAdvice,
  inputOf,
  irrigationWindowAdvice,
  makeForecast,
} from './todo-test-support';

const confidence = (level: Confidence['level']): Confidence => ({
  level,
  line: `Confidence: ${level}.`,
  limit: 'Satellite sees leaf colour and soil wetness only.',
});

/** A clear picture from this many days before NOW (1 Dec). */
const pictureAgo = (days: number): { optical_date: string } => ({ optical_date: day(-days) });

const watered = fieldCells(4, 5, {
  advisories: (row) => (row <= 2 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {}),
});

describe('buildNextCheck: the usual 7 to 10 days', () => {
  it('is 7 days out, with the reason, when nothing is pending and the picture is clear and fresh', () => {
    const input = inputOf(fieldCells(4, 5), { imagery: pictureAgo(3) });
    const next = buildNextCheck(input, confidence('High'), NOW);
    expect(next.date).toBe('2026-12-08');
    expect(next.text).toBe(
      'Next check: on or after Tue 8 Dec. Run this report again in 7 to 10 days, about two satellite passes.',
    );
  });

  it('works without any picture date', () => {
    const next = buildNextCheck(inputOf(fieldCells(4, 5)), confidence('High'), NOW);
    expect(next.date).toBe('2026-12-08');
  });

  it('counts from `now`, in the farm time zone', () => {
    const forecast = makeForecast();
    const late = new Date('2026-12-01T20:00:00Z'); // already 2 Dec at the farm
    const next = buildNextCheck(inputOf(fieldCells(4, 5), { forecast }), confidence('High'), late);
    expect(next.date).toBe('2026-12-09');
  });
});

describe('buildNextCheck: after a job', () => {
  it('is 3 to 5 days after irrigation, spraying or feeding', () => {
    const forecast = makeForecast({
      advice: [irrigationWindowAdvice([day(0)]), heatAdvice([day(2)])],
    });
    // The irrigation is due today (first good day is today and a hot day follows): 4 days later.
    // The usual 3-day floor does not apply because 4 days is more than 3.
    const next = buildNextCheck(
      inputOf(watered, { forecast, imagery: pictureAgo(2) }),
      confidence('High'),
      NOW,
    );
    expect(next.date).toBe('2026-12-05');
    expect(next.text).toContain('Next check: on or after Sat 5 Dec.');
    expect(next.text).toContain('3 to 5 days after the irrigation, spraying or feeding');
    expect(next.text).not.toContain('7 to 10 days');
  });

  it('is never later than 10 days out and never sooner than 3', () => {
    const wait = fieldCells(4, 5, {
      advisories: (row, col) =>
        row <= 1 && col >= 2 ? { ndre: 'Apply 15 lb/ac N to low zones' } : {},
    });
    const next = buildNextCheck(inputOf(wait, { imagery: pictureAgo(2) }), confidence('High'), NOW);
    // A feed this week (5 days) + 4 = 9 days out.
    expect(next.date).toBe('2026-12-10');
  });

  it('does not count a "check by hand" or a "hold" as a job', () => {
    const hold = makeForecast({ advice: [holdAdvice([day(0)])] });
    const next = buildNextCheck(inputOf(watered, { forecast: hold }), confidence('High'), NOW);
    // The irrigation is held; the rain day is the event: 4 days after it (but not before 3 days out).
    expect(next.date).toBe('2026-12-05');
    expect(next.text).toContain('3 to 5 days after the rain');
    expect(next.text).not.toContain('irrigation, spraying or feeding');
  });

  it('waits 3 to 5 days after heavy rain even without any job', () => {
    const forecast = makeForecast({ advice: [holdAdvice([day(1), day(2)])] });
    const next = buildNextCheck(inputOf(fieldCells(4, 5), { forecast }), confidence('High'), NOW);
    expect(next.date).toBe('2026-12-07');
    expect(next.text).toContain('after the rain');
  });

  it('ignores jobs that can wait two weeks', () => {
    const low = fieldCells(4, 5, {
      advisories: (row, col) =>
        row === 0 && col === 0 ? { ndmi: 'Irrigate 25mm to rescue wilted zones' } : {},
    });
    const next = buildNextCheck(inputOf(low), confidence('High'), NOW);
    expect(next.date).toBe('2026-12-08');
    expect(next.text).not.toContain('3 to 5 days');
  });
});

describe('buildNextCheck: after the next clear pass', () => {
  it('names the next pass when much of the field was hidden by cloud', () => {
    // 40% of the cells have no vegetation reading: cloud. Last picture 20 Nov; passes every 5 days.
    const cloudy = fieldCells(4, 5, {
      withoutMetric: (row, _c, metric) => metric === 'ndvi' && row < 2,
    });
    const next = buildNextCheck(
      inputOf(cloudy, { imagery: { optical_date: '2026-11-20' } }),
      confidence('Medium'),
      NOW,
    );
    // 20 Nov + 5 days x 3 = 5 Dec is the first pass on or after 2 Dec.
    expect(next.date).toBe('2026-12-05');
    expect(next.text).toBe(
      'Next check: on or after Sat 5 Dec. Much of the field was hidden by cloud, so run this report again after the next clear satellite pass.',
    );
  });

  it('does not call a field cloudy at 20% or less', () => {
    const slight = fieldCells(4, 5, {
      withoutMetric: (row, col, metric) => metric === 'ndvi' && row === 0 && col < 4,
    });
    const next = buildNextCheck(
      inputOf(slight, { imagery: pictureAgo(3) }),
      confidence('High'),
      NOW,
    );
    expect(next.date).toBe('2026-12-08');
  });

  it('does it when the picture is more than 10 days old, and says how old', () => {
    const next = buildNextCheck(
      inputOf(fieldCells(4, 5), { imagery: pictureAgo(15) }),
      confidence('Medium'),
      NOW,
    );
    // 16 Nov + 20 days = 6 Dec (the first pass on or after 2 Dec).
    expect(next.date).toBe('2026-12-06');
    expect(next.text).toBe(
      'Next check: on or after Sun 6 Dec. The last picture is 15 days old, so run this report again after the next clear satellite pass.',
    );
  });

  it('leaves a picture of exactly 10 days alone', () => {
    expect(OLD_PICTURE_DAYS).toBe(10);
    const next = buildNextCheck(
      inputOf(fieldCells(4, 5), { imagery: pictureAgo(10) }),
      confidence('High'),
      NOW,
    );
    expect(next.date).toBe('2026-12-08');
  });

  it('uses the Confidence passed in: Low means wait for a clear pass', () => {
    const next = buildNextCheck(
      inputOf(fieldCells(4, 5), { imagery: pictureAgo(2) }),
      confidence('Low'),
      NOW,
    );
    // 29 Nov + 5 = 4 Dec is the first pass on or after 2 Dec.
    expect(next.date).toBe('2026-12-04');
    expect(next.text).toContain(
      'Confidence is low, so run this report again after the next clear satellite pass.',
    );
  });

  it('takes the picture date from image_date when there is no optical date', () => {
    const next = buildNextCheck(
      inputOf(fieldCells(4, 5), { imagery: { image_date: '2026-11-10' } }),
      confidence('Medium'),
      NOW,
    );
    expect(next.text).toContain('21 days old');
  });

  it('tries tomorrow when it does not know the last picture date', () => {
    const cloudy = fieldCells(4, 5, {
      withoutMetric: (row, _c, metric) => metric === 'ndvi' && row < 2,
    });
    const next = buildNextCheck(inputOf(cloudy), confidence('Low'), NOW);
    expect(next.date).toBe('2026-12-02');
  });

  it('keeps the response wait when a job is also due', () => {
    const next = buildNextCheck(
      inputOf(watered, { imagery: pictureAgo(15) }),
      confidence('Medium'),
      NOW,
    );
    // The job (within 3 days) + 3 = 7 Dec at the earliest; passes from 16 Nov: 6 Dec, 11 Dec.
    expect(next.date).toBe('2026-12-11');
    expect(next.text).toContain('15 days old');
    expect(next.text).toContain('3 to 5 days after the irrigation, spraying or feeding');
  });
});

describe('buildNextCheck: safety', () => {
  it('always starts with the date sentence and names a date', () => {
    const inputs = [
      inputOf([]),
      inputOf(fieldCells(1, 1)),
      inputOf(watered),
      inputOf(watered, { forecast: makeForecast({ advice: [holdAdvice([day(0)])] }) }),
    ];
    for (const input of inputs) {
      const next = buildNextCheck(input, confidence('High'), NOW);
      expect(next.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(next.text).toMatch(/^Next check: on or after [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}\./);
    }
  });

  it('never names the other platform and keeps sentences under 20 words', () => {
    const next = buildNextCheck(
      inputOf(watered, { imagery: pictureAgo(15) }),
      confidence('Low'),
      NOW,
    );
    expect(next.text.toLowerCase()).not.toContain('farmonaut');
    for (const sentence of next.text.split('. ')) {
      expect(sentence.split(/\s+/).length).toBeLessThan(20);
    }
  });

  it('is deterministic', () => {
    const input = inputOf(watered, { imagery: pictureAgo(15) });
    expect(buildNextCheck(input, confidence('Low'), NOW)).toEqual(
      buildNextCheck(input, confidence('Low'), NOW),
    );
  });
});

describe('buildNextCheck: no usable picture (cloud-masked pass, real analysis)', () => {
  const noOptical = fieldCells(4, 5, { withoutMetric: (_r, _c, metric) => metric === 'ndvi' });

  it('says there is no usable picture, not that the last picture is old, and names the next clear pass', () => {
    // The pass of 14 Nov was hidden by cloud: 17 days old, but not a "picture".
    const next = buildNextCheck(
      inputOf(noOptical, { imagery: { optical_date: '2026-11-14' } }),
      confidence('Low'),
      NOW,
    );
    expect(next.text).toBe(
      'Next check: on or after Fri 4 Dec. There is no usable satellite picture, so run this report again after the next clear satellite pass.',
    );
    expect(next.text).not.toMatch(/days old/);
    // Passes every 5 days from 14 Nov: 19, 24, 29 Nov, 4 Dec.
    expect(next.date).toBe('2026-12-04');
  });

  it('also does it when Confidence is not Low', () => {
    const next = buildNextCheck(
      inputOf(noOptical, { imagery: { optical_date: '2026-11-14' } }),
      confidence('Medium'),
      NOW,
    );
    expect(next.text).toContain('no usable satellite picture');
    expect(next.text).not.toMatch(/days old/);
  });

  it('works without any picture date: tomorrow', () => {
    const next = buildNextCheck(inputOf(noOptical), confidence('Low'), NOW);
    expect(next.date).toBe('2026-12-02');
  });
});
