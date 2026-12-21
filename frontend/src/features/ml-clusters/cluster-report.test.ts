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
  indices: {
    NDVI_peak: 0.87,
    NDVI_mean: 0.61,
    EVI_mean: 0.42,
    NDMI_mean: 0.31,
    NDRE_mean: 0.24,
    SAVI_mean: 0.38,
    GNDVI_mean: 0.55,
    VV_mean: -14.5,
    VH_mean: -21.25,
  },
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
      // Partial indices with a null: the rest render as em dashes.
      indices: { NDVI_peak: 0.66, NDVI_mean: null },
    },
  ],
  crops: [],
  predictions: [
    {
      field_id: 'F1',
      predicted: 'Wheat',
      confidence: 0.81,
      cluster: 'A',
      clusterCrop: 'Wheat',
      color: '#7aa7d9',
      cropColor: '#7aa7d9',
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
    expect(html).toContain('one cluster per identified crop');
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

  it('embeds a valid PNG map capture right after the context, before the clusters', () => {
    const mapImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=';
    const html = buildClusterReport({ result: RESULT, generatedAt: GENERATED_AT, mapImage });
    expect(html).toContain(`<img src="${mapImage}"`);
    expect(html).toContain('Map — delineated/identified fields by cluster colour');
    expect(html).toContain('.map img{width:100%;max-height:300px;object-fit:cover');
    const mapIndex = html.indexOf('<img');
    expect(mapIndex).toBeGreaterThan(html.indexOf('168 farms'));
    expect(mapIndex).toBeLessThan(html.indexOf('Cluster A'));
    expect(mapIndex).toBeLessThan(html.indexOf('Spectral indices by cluster'));
  });

  it('omits the map image when it is null or not a safe PNG data URL', () => {
    for (const mapImage of [
      null,
      '"><img src=x onerror=alert(1)>',
      'data:image/png;base64,not*base64',
      'https://example.com/map.png',
    ]) {
      const html = buildClusterReport({ result: RESULT, generatedAt: GENERATED_AT, mapImage });
      expect(html).not.toContain('<img');
      expect(html).not.toContain('onerror');
      expect(html).not.toContain('Map — delineated/identified fields by cluster colour');
      expect(html).not.toContain('example.com');
    }
    // Omitting the option entirely also leaves the map out.
    expect(buildClusterReport({ result: RESULT, generatedAt: GENERATED_AT })).not.toContain('<img');
  });

  it('shows spectral indices by cluster, with em dashes for missing or null values', () => {
    const html = buildClusterReport({ result: RESULT, generatedAt: GENERATED_AT });
    expect(html).toContain('Spectral indices by cluster');
    for (const header of [
      'NDVI peak',
      'NDVI mean',
      'EVI mean',
      'NDMI mean',
      'NDRE mean',
      'SAVI mean',
      'GNDVI mean',
      'VV mean',
      'VH mean',
    ]) {
      expect(html).toContain(header);
    }
    expect(html).toContain('title="Sentinel-1 VV mean over the season (median)"');
    // Cluster A values from the fixture, formatted to two decimals.
    for (const value of [
      '0.87',
      '0.61',
      '0.42',
      '0.31',
      '0.24',
      '0.38',
      '0.55',
      '-14.50',
      '-21.25',
    ]) {
      expect(html).toContain(value);
    }
    // Cluster B: NDVI_peak present, NDVI_mean null, the rest missing.
    expect(html).toContain('0.66');
    expect(html).toContain('—');
    expect(html).toContain(
      'Spectral indices are per-cluster medians over the season from Sentinel-1 + Sentinel-2 signatures.',
    );
    expect(html).toContain('.indices{font-size:10.5px}');
    expect(html.indexOf('Spectral indices by cluster')).toBeGreaterThan(
      html.indexOf('Mean confidence'),
    );
  });

  it('escapes malicious cluster text in the indices table too', () => {
    const malicious = '<img src=x onerror=alert(1)>';
    const html = buildClusterReport({
      result: {
        ...RESULT,
        clusters: [{ ...CLUSTER_A, id: malicious, crop: malicious }],
      },
      generatedAt: GENERATED_AT,
    });
    expect(html).not.toContain(malicious);
    expect(html.match(/&lt;img/g)).toHaveLength(4);
  });

  it('names the file from the generation date', () => {
    expect(clusterReportFilename(GENERATED_AT)).toBe('farmland-ml-clusters-2026-12-17.html');
  });
});
