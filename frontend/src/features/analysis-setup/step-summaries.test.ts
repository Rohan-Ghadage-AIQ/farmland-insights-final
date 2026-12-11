import { describe, expect, it } from 'vitest';
import type { IsoDate } from '@/domain';
import { cropSummary, gridSummary, periodSummary } from './step-summaries';

const TODAY = '2026-11-27' as IsoDate;

describe('cropSummary', () => {
  it('shows the English name with the desi name', () => {
    expect(cropSummary('Tomato')).toBe('Tomato (Tamatar)');
  });

  it('is undefined for an empty or unknown crop', () => {
    expect(cropSummary('')).toBeUndefined();
    expect(cropSummary('Dragonfruit tree')).toBeUndefined();
  });
});

describe('periodSummary', () => {
  it('writes a period inside this year without the year', () => {
    expect(
      periodSummary({ startDate: '2026-10-27', endDate: '2026-11-27', imageDate: '' }, TODAY),
    ).toBe('27 Oct to 27 Nov · 32 days');
  });

  it('adds the chosen image day', () => {
    expect(
      periodSummary(
        { startDate: '2026-10-27', endDate: '2026-11-27', imageDate: '2026-11-14' },
        TODAY,
      ),
    ).toBe('27 Oct to 27 Nov · 32 days · image 14 Nov');
  });

  it('adds the year when the period is not entirely in this year', () => {
    expect(
      periodSummary({ startDate: '2025-12-01', endDate: '2026-01-02', imageDate: '' }, TODAY),
    ).toBe('1 Dec 2025 to 2 Jan 2026 · 33 days');
  });

  it('is undefined for an incomplete or reversed period', () => {
    expect(periodSummary({ startDate: '', endDate: '', imageDate: '' }, TODAY)).toBeUndefined();
    expect(
      periodSummary({ startDate: '2026-11-05', endDate: '2026-11-01', imageDate: '' }, TODAY),
    ).toBeUndefined();
  });
});

describe('gridSummary', () => {
  it('shows the size and the number of cells', () => {
    expect(gridSummary(50, 435)).toBe('50 m, about 435 cells');
    expect(gridSummary(50, 1)).toBe('50 m, about 1 cell');
  });

  it('shows only the size while there is no field', () => {
    expect(gridSummary(50, 0)).toBe('50 m');
    expect(gridSummary(null, 0)).toBeUndefined();
  });
});
