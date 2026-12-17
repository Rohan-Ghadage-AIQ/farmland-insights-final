import { describe, expect, it } from 'vitest';
import type { MlPredictionResult } from '@/api';
import type { FarmAnalysisRequest } from '@/domain';
import { buildMlReport, mlReportFilename } from './ml-report';

const PREDICTION: MlPredictionResult = {
  modelKind: 'ensemble',
  membersUsed: ['field', 'cnn', 'pxgb'],
  summary: {},
  predictions: [
    {
      field_id: 'F1',
      predicted: 'Sugarcane',
      confidence: 0.7526,
      top: [
        { crop: 'Sugarcane', prob: 0.7526 },
        { crop: 'Gram', prob: 0.1031 },
        { crop: 'Cotton', prob: 0.054 },
      ],
    },
  ],
};

const REQUEST = {
  start_date: '2026-12-01',
  end_date: '2026-12-14',
  crop_category: 'cereals_c4_tropical',
  grid_size: 10,
} as unknown as FarmAnalysisRequest;

describe('buildMlReport', () => {
  it('is a single page showing only the identified crop', () => {
    const html = buildMlReport({
      prediction: PREDICTION,
      cropName: 'Sugarcane',
      request: REQUEST,
      cellCount: 24,
      generatedAt: new Date('2026-12-17T00:00:00Z'),
    });
    expect(html).toContain('Sugarcane');
    expect(html).toContain('75.3% confidence');
    expect(html).toContain('Gram 10.3%');
    expect(html).toContain('2026-12-01');
    // No metrics / confusion / demo clutter on the one-pager.
    expect(html).not.toContain('Confusion');
    expect(html).not.toContain('held-out');
    expect(html).not.toContain('Test accuracy');
    expect((html.match(/<section|<main/g) ?? []).length).toBe(1);
  });

  it('falls back to the setup crop and escapes text when prediction is unavailable', () => {
    const html = buildMlReport({
      prediction: null,
      identificationError: '<script>alert(1)</script>',
      cropName: '<img src=x onerror=alert(1)>',
      cellCount: 1,
      generatedAt: new Date('2026-12-17T00:00:00Z'),
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('Live ML identification was unavailable');
  });

  it('names the file from the request period', () => {
    expect(mlReportFilename(REQUEST, new Date('2026-12-17T00:00:00Z'))).toBe(
      'farmland-ml-report-2026-12-01_to_2026-12-14.html',
    );
    expect(mlReportFilename(null, new Date('2026-12-17T00:00:00Z'))).toBe(
      'farmland-ml-report-2026-12-17.html',
    );
  });
});
