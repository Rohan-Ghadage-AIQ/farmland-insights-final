import { describe, expect, it } from 'vitest';
import type { IsoDate } from '@/domain';
import { createAnalysisSetupSchema, defaultAnalysisSetupValues } from './schema';

const TODAY = '2026-11-04' as IsoDate;

function parse(values: unknown) {
  return createAnalysisSetupSchema(TODAY).safeParse(values);
}

describe('createAnalysisSetupSchema', () => {
  it('accepts a fully valid set of values', () => {
    const result = parse({
      crop: 'Wheat',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(true);
  });

  it('accepts a desi crop name', () => {
    const result = parse({
      crop: 'Gehu',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(true);
  });

  it('rejects a blank crop', () => {
    const result = parse({
      crop: '',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'crop')).toBe(true);
    }
  });

  it('rejects a crop that is not in the catalogue', () => {
    const result = parse({
      crop: 'Not a real crop',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
  });

  it('rejects blank dates', () => {
    const result = parse({
      crop: 'Wheat',
      startDate: '',
      endDate: '',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path.join('.'));
      expect(paths).toContain('startDate');
      expect(paths).toContain('endDate');
    }
  });

  it('rejects a start date after the end date', () => {
    const result = parse({
      crop: 'Wheat',
      startDate: '2026-10-30',
      endDate: '2026-10-01',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
  });

  it('rejects an end date beyond today + 16 days', () => {
    const result = parse({
      crop: 'Wheat',
      startDate: '2026-10-01',
      endDate: '2026-11-25',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'endDate')).toBe(true);
    }
  });

  it('rejects a missing grid size', () => {
    const result = parse({
      crop: 'Wheat',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: null,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
  });

  it('rejects a non-integer grid size', () => {
    const result = parse({
      crop: 'Wheat',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: 12.5,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
  });

  it('rejects a grid size of zero or less', () => {
    const result = parse({
      crop: 'Wheat',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: 0,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });

    expect(result.success).toBe(false);
  });
});

describe('defaultAnalysisSetupValues', () => {
  it('starts blank with the default grid size', () => {
    expect(defaultAnalysisSetupValues()).toEqual({
      crop: '',
      startDate: '',
      endDate: '',
      gridSize: 50,
      imageDate: '',
      indexMode: 'standard',
      sowingDate: '',
    });
  });
});

describe('index method', () => {
  it('accepts the Farmonaut method and rejects an unknown one', () => {
    const valid = {
      crop: 'Wheat',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
      gridSize: 50,
      imageDate: '',
      sowingDate: '',
    };
    expect(parse({ ...valid, indexMode: 'farmonaut' }).success).toBe(true);
    expect(parse({ ...valid, indexMode: 'sentinel-hub' }).success).toBe(false);
  });
});

describe('sowing date validation', () => {
  const base = {
    crop: 'Wheat',
    startDate: '2026-10-01',
    endDate: '2026-10-30',
    gridSize: 50,
    imageDate: '',
    indexMode: 'standard',
  };
  const messageFor = (sowingDate: string): string | undefined => {
    const result = parse({ ...base, sowingDate });
    if (result.success) return undefined;
    return result.error.issues.find((issue) => issue.path[0] === 'sowingDate')?.message;
  };

  it('is optional', () => {
    expect(parse({ ...base, sowingDate: '' }).success).toBe(true);
    expect(defaultAnalysisSetupValues().sowingDate).toBe('');
  });

  it('accepts a date before the period start, up to 400 days before the end', () => {
    expect(parse({ ...base, sowingDate: '2026-09-01' }).success).toBe(true);
  });

  it('explains each problem in plain words', () => {
    expect(messageFor('2026-11-02')).toMatch(/on or before the end date/);
    expect(messageFor('2026-11-30')).toMatch(/cannot be in the future/);
    expect(messageFor('2025-01-01')).toMatch(/more than 400 days/);
  });
});
