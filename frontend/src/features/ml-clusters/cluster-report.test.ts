import { describe, expect, it } from 'vitest';
import type { MlClusterResult } from '@/api';
import { buildClusterReport, clusterReportFilename } from './cluster-report';

const CLUSTER_A: MlClusterResult['clusters'][number] = {
  id: 'A',
  crop: 'Wheat',
  color: '#7aa7d9',
  farms: 123,
  areaHa: 456.7,
  agreementShare: 0.82,
  meanConfidence: 0.71,
};

const RESULT: MlClusterResult = {
  seasonWindow: { start: '2025-09-01', end: '2026-04-30', periods: 24 },
  membersUsed: ['field', 'cnn', 'pxgb'],
  modelKind: 'hybrid',
  clusters: [
    CLUSTER_A,
    {
      id: 'B',
      crop: 'Barley',
      color: '#d9a441',
      farms: 45,
      areaHa: 123.4,
      agreementShare: 0.64,
      meanConfidence: 0.58,
    },
  ],
  predictions: [
    {
      field_id: 'F1',
      predicted: 'Wheat',
      confidence: 0.81,
      cluster: 'A',
      clusterCrop: 'Wheat',
      color: '#7aa7d9',
      top: [{ crop: 'Wheat', prob: 0.81 }],
    },
  ],
  geojson: { type: 'FeatureCollection', features: [] },
};

const GENERATED_AT = new Date('2026-12-17T00:00:00Z');

describe('buildClusterReport', () => {
  it('shows the clusters, colours and totals on one page', () => {
    const html = buildClusterReport({ result: RESULT, generatedAt: GENERATED_AT });
    expect(html).toContain('Crop identification — farm clusters');
    expect(html).toContain('2025-09-01');
    expect(html).toContain('2026-04-30');
    // Totals are the cluster sums: 123 + 45 farms, 456.7 + 123.4 ha.
    expect(html).toContain('168 farms');
    expect(html).toContain('580.1 ha');
    expect(html).toContain('#7aa7d9');
    expect(html).toContain('Cluster A');
    expect(html).toContain('Wheat');
    expect(html).toContain('123');
    expect(html).toContain('456.7');
    expect(html).toContain('82%');
    expect(html).toContain('71%');
    expect(html).toContain('Barley');
    expect(html).toContain('hybrid');
    expect(html).toContain('signature clusters');
    expect((html.match(/<main/g) ?? []).length).toBe(1);
  });

  it('escapes malicious server text', () => {
    const malicious = '<img src=x onerror=alert(1)>';
    const html = buildClusterReport({
      result: {
        ...RESULT,
        clusters: [{ ...CLUSTER_A, crop: malicious }],
      },
      generatedAt: GENERATED_AT,
    });
    expect(html).not.toContain(malicious);
    expect(html).toContain('&lt;img');
  });

  it('names the file from the generation date', () => {
    expect(clusterReportFilename(GENERATED_AT)).toBe('farmland-ml-clusters-2026-12-17.html');
  });
});
