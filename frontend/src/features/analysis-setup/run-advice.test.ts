import { describe, expect, it } from 'vitest';
import { cellNoticeText, LONG_PERIOD_DAYS, longPeriodText, suggestGridSize } from './run-advice';

describe('suggestGridSize', () => {
  it('suggests the smallest bigger preset that is fast enough', () => {
    // 1100 ha: 4,400 cells at 50 m; 1,100 cells at 100 m.
    expect(suggestGridSize(1100, 50)).toBe(100);
    // 100 ha: 40,000 cells at 10 m, 10,000 at 20 m, 1,600 at 50 m.
    expect(suggestGridSize(100, 10)).toBe(50);
  });

  it('falls back to the biggest preset when none is fast enough', () => {
    expect(suggestGridSize(100_000, 50)).toBe(100);
  });

  it('suggests nothing when already at the biggest preset or without a field or size', () => {
    expect(suggestGridSize(1100, 100)).toBeNull();
    expect(suggestGridSize(null, 50)).toBeNull();
    expect(suggestGridSize(1100, null)).toBeNull();
  });
});

describe('cellNoticeText', () => {
  it('is silent when the number of cells is fine', () => {
    expect(cellNoticeText(435, 'ok')).toBeNull();
  });

  it('says it will be slow above the warning threshold', () => {
    expect(cellNoticeText(4400, 'warn')).toMatch(/about 4,400 small squares.*slow/);
  });

  it('says a confirmation is coming above the confirm threshold', () => {
    expect(cellNoticeText(12000, 'confirm')).toMatch(/very large number.*confirm/);
  });
});

describe('longPeriodText', () => {
  it('stays silent for short or unknown periods', () => {
    expect(longPeriodText(null)).toBeNull();
    expect(longPeriodText(LONG_PERIOD_DAYS)).toBeNull();
  });

  it('warns past the long-period limit', () => {
    expect(longPeriodText(LONG_PERIOD_DAYS + 1)).toMatch(/61 days is a long period/);
  });
});
